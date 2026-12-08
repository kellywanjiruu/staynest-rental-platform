import { Router } from "express";
import { pool } from "../config/db.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const parseDate = (value) => {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
};
const validRange = (start, end) => {
  const a = parseDate(start);
  const b = parseDate(end);
  return a && b && b > a;
};

router.get("/my", requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT b.id, b.property_id, b.check_in, b.check_out, b.total_price, b.status, b.created_at,
              p.title AS property_title, p.city, p.country
       FROM bookings b JOIN properties p ON p.id = b.property_id
       WHERE b.guest_id = $1 ORDER BY b.created_at DESC`,
      [req.user.id]
    );
    return res.json({ bookings: result.rows });
  } catch (error) {
    console.error("Failed to fetch guest bookings:", error.message);
    return res.status(500).json({ message: "Failed to fetch bookings." });
  }
});

router.get("/host", requireAuth, async (req, res) => {
  if (req.user.role !== "host") return res.status(403).json({ message: "Host account required." });
  try {
    const result = await pool.query(
      `SELECT b.id, b.property_id, b.check_in, b.check_out, b.total_price, b.status, b.created_at,
              b.guest_id, p.title AS property_title, p.city, p.country, u.full_name AS guest_name
       FROM bookings b JOIN properties p ON p.id = b.property_id
       LEFT JOIN users u ON u.id = b.guest_id
       WHERE p.host_id = $1 ORDER BY b.created_at DESC`,
      [req.user.id]
    );
    return res.json({ bookings: result.rows });
  } catch (error) {
    console.error("Failed to fetch host bookings:", error.message);
    return res.status(500).json({ message: "Failed to fetch host bookings." });
  }
});

router.patch("/:bookingId/status", requireAuth, async (req, res) => {
  const bookingId = Number(req.params.bookingId);
  const { status } = req.body || {};
  if (!Number.isSafeInteger(bookingId) || bookingId <= 0) {
    return res.status(400).json({ message: "Invalid booking id." });
  }
  if (req.user.role !== "host") return res.status(403).json({ message: "Host account required." });
  if (!["confirmed", "cancelled"].includes(status)) {
    return res.status(400).json({ message: "Status must be confirmed or cancelled." });
  }

  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query("BEGIN");
    transactionOpen = true;

    // Acquire the same property lock as booking creation before locking a booking row.
    const initial = await client.query(
      `SELECT b.property_id
       FROM bookings b JOIN properties p ON p.id = b.property_id
       WHERE b.id = $1 AND p.host_id = $2`,
      [bookingId, req.user.id]
    );
    if (!initial.rows.length) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(404).json({ message: "Booking not found for this host." });
    }

    const propertyId = Number(initial.rows[0].property_id);
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [propertyId]);
    const bookingResult = await client.query(
      `SELECT b.id, b.property_id, b.status, b.check_in, b.check_out
       FROM bookings b JOIN properties p ON p.id = b.property_id
       WHERE b.id = $1 AND p.host_id = $2 FOR UPDATE OF b`,
      [bookingId, req.user.id]
    );
    if (!bookingResult.rows.length) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(404).json({ message: "Booking not found for this host." });
    }

    const booking = bookingResult.rows[0];
    if (status === "confirmed" && booking.status !== "confirmed") {
      const conflict = await client.query(
        `SELECT 1 FROM bookings
         WHERE property_id = $1 AND id <> $2 AND status IN ('confirmed', 'pending')
         AND check_in < $4::date AND check_out > $3::date LIMIT 1`,
        [propertyId, bookingId, booking.check_in, booking.check_out]
      );
      if (conflict.rows.length) {
        await client.query("ROLLBACK");
        transactionOpen = false;
        return res.status(409).json({ message: "These dates now conflict with another active booking." });
      }
    }

    const updated = await client.query(
      "UPDATE bookings SET status = $2 WHERE id = $1 RETURNING id, status",
      [bookingId, status]
    );
    await client.query("COMMIT");
    transactionOpen = false;
    return res.json({ booking: updated.rows[0] });
  } catch (error) {
    if (transactionOpen) await client.query("ROLLBACK");
    console.error("Failed to update booking status:", error.message);
    return res.status(500).json({ message: "Failed to update booking status." });
  } finally {
    client.release();
  }
});

router.post("/", requireAuth, async (req, res) => {
  const { propertyId, checkIn, checkOut } = req.body || {};
  const numericPropertyId = Number(propertyId);
  if (!Number.isSafeInteger(numericPropertyId) || numericPropertyId <= 0) {
    return res.status(400).json({ message: "A valid propertyId is required." });
  }
  if (!validRange(checkIn, checkOut)) {
    return res.status(400).json({ message: "Use valid dates in YYYY-MM-DD format and ensure check-out is after check-in." });
  }
  const today = new Date().toISOString().slice(0, 10);
  if (checkIn < today) return res.status(400).json({ message: "Check-in must be today or a future date." });

  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query("BEGIN");
    transactionOpen = true;

    // Serialize booking and date-blocking operations for this property.
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [numericPropertyId]);

    const propertyResult = await client.query(
      "SELECT host_id, price_per_night FROM properties WHERE id = $1 FOR UPDATE",
      [numericPropertyId]
    );
    if (!propertyResult.rows.length) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(404).json({ message: "Property not found." });
    }
    const property = propertyResult.rows[0];
    if (Number(property.host_id) === req.user.id) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(403).json({ message: "You cannot book your own listing." });
    }

    const conflict = await client.query(
      `SELECT 1 FROM bookings
       WHERE property_id = $1 AND status IN ('confirmed', 'pending')
       AND check_in < $3::date AND check_out > $2::date LIMIT 1`,
      [numericPropertyId, checkIn, checkOut]
    );
    if (conflict.rows.length) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(409).json({ message: "Selected dates are no longer available." });
    }

    const blocked = await client.query(
      `SELECT 1 FROM availability
       WHERE property_id = $1 AND day >= $2::date AND day < $3::date
       AND is_available = FALSE LIMIT 1`,
      [numericPropertyId, checkIn, checkOut]
    );
    if (blocked.rows.length) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(409).json({ message: "Host has blocked one or more selected dates." });
    }

    const nightsResult = await client.query(
      "SELECT ($2::date - $1::date) AS nights",
      [checkIn, checkOut]
    );
    const nights = Number(nightsResult.rows[0].nights);
    const nightlyPrice = Number(property.price_per_night);
    if (!Number.isSafeInteger(nights) || nights <= 0 || !Number.isFinite(nightlyPrice) || nightlyPrice <= 0) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(400).json({ message: "The selected dates or property price are invalid." });
    }

    const basePrice = Math.round(nights * nightlyPrice * 100) / 100;
    const cleaningFee = 1500;
    const serviceFee = Math.round(basePrice * 0.08);
    const taxPrice = Math.round((basePrice + cleaningFee + serviceFee) * 0.16);
    const totalPrice = basePrice + cleaningFee + serviceFee + taxPrice;

    const inserted = await client.query(
      `INSERT INTO bookings (property_id, guest_id, check_in, check_out, total_price, status)
       VALUES ($1, $2, $3::date, $4::date, $5, 'confirmed')
       RETURNING id, property_id, guest_id, check_in, check_out, total_price, status, created_at`,
      [numericPropertyId, req.user.id, checkIn, checkOut, totalPrice]
    );
    await client.query("COMMIT");
    transactionOpen = false;
    return res.status(201).json({ booking: inserted.rows[0] });
  } catch (error) {
    if (transactionOpen) await client.query("ROLLBACK");
    console.error("Failed to create booking:", error.message);
    return res.status(500).json({ message: "Failed to create booking." });
  } finally {
    client.release();
  }
});

export default router;
