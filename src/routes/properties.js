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
  const startDate = parseDate(start);
  const endDate = parseDate(end);
  return startDate && endDate && endDate > startDate;
};

router.get("/", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, title, city, country, price_per_night, cover_image_url, max_guests
       FROM properties ORDER BY created_at DESC LIMIT 24`
    );
    return res.json({ properties: result.rows });
  } catch (error) {
    console.error("Failed to fetch properties:", error.message);
    return res.status(500).json({ message: "Failed to fetch properties." });
  }
});

router.get("/host/:hostId", async (req, res) => {
  const hostId = Number(req.params.hostId);
  if (!Number.isSafeInteger(hostId) || hostId <= 0) {
    return res.status(400).json({ message: "Invalid host id." });
  }

  try {
    const result = await pool.query(
      `SELECT id, title, city, country, price_per_night, max_guests, cover_image_url
       FROM properties WHERE host_id = $1 ORDER BY created_at DESC`,
      [hostId]
    );
    return res.json({ properties: result.rows });
  } catch (error) {
    console.error("Failed to fetch host properties:", error.message);
    return res.status(500).json({ message: "Failed to fetch host properties." });
  }
});

router.post("/host/:hostId", requireAuth, async (req, res) => {
  const hostId = Number(req.params.hostId);
  const body = req.body || {};
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const city = typeof body.city === "string" ? body.city.trim() : "";
  const country = typeof body.country === "string" ? body.country.trim() : "";
  const pricePerNight = Number(body.pricePerNight);
  const maxGuests = Number(body.maxGuests);
  const coverImageUrl = typeof body.coverImageUrl === "string" ? body.coverImageUrl.trim() : "";

  if (!Number.isSafeInteger(hostId) || hostId <= 0) {
    return res.status(400).json({ message: "Invalid host id." });
  }
  if (req.user.role !== "host" || req.user.id !== hostId) {
    return res.status(403).json({ message: "Only the signed-in host can create listings." });
  }
  if (!title || !description || !city || !country) {
    return res.status(400).json({ message: "Title, description, city and country are required." });
  }
  if (title.length > 150 || description.length > 5000 || city.length > 80 || country.length > 80) {
    return res.status(400).json({ message: "One or more property fields exceed the allowed length." });
  }
  if (!Number.isFinite(pricePerNight) || pricePerNight <= 0 || pricePerNight > 10000000) {
    return res.status(400).json({ message: "Price per night must be a positive amount no greater than 10,000,000." });
  }
  if (!Number.isSafeInteger(maxGuests) || maxGuests < 1 || maxGuests > 50) {
    return res.status(400).json({ message: "Maximum guests must be a whole number between 1 and 50." });
  }
  if (coverImageUrl) {
    try {
      const imageUrl = new URL(coverImageUrl);
      if (!["http:", "https:"].includes(imageUrl.protocol)) throw new Error("Invalid protocol");
    } catch {
      return res.status(400).json({ message: "Cover image must be a valid HTTP or HTTPS URL." });
    }
  }

  try {
    const result = await pool.query(
      `INSERT INTO properties (host_id, title, description, city, country, price_per_night, max_guests, cover_image_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, title, city, country, price_per_night, max_guests, cover_image_url`,
      [hostId, title, description, city, country, pricePerNight, maxGuests, coverImageUrl || null]
    );
    return res.status(201).json({ property: result.rows[0] });
  } catch (error) {
    console.error("Failed to create property:", error.message);
    return res.status(500).json({ message: "Failed to create property." });
  }
});

router.get("/:propertyId/availability", async (req, res) => {
  const propertyId = Number(req.params.propertyId);
  const { checkIn, checkOut } = req.query;
  if (!Number.isSafeInteger(propertyId) || propertyId <= 0) {
    return res.status(400).json({ message: "Invalid property id." });
  }
  if (!validRange(checkIn, checkOut)) {
    return res.status(400).json({ message: "Use valid dates in YYYY-MM-DD format and ensure check-out is after check-in." });
  }

  try {
    const property = await pool.query("SELECT id FROM properties WHERE id = $1", [propertyId]);
    if (!property.rows.length) return res.status(404).json({ message: "Property not found." });

    const conflict = await pool.query(
      `SELECT 1 FROM bookings
       WHERE property_id = $1 AND status IN ('confirmed', 'pending')
       AND check_in < $3::date AND check_out > $2::date LIMIT 1`,
      [propertyId, checkIn, checkOut]
    );
    if (conflict.rows.length) {
      return res.json({ isAvailable: false, reason: "Already booked for selected dates." });
    }

    const blocked = await pool.query(
      `SELECT 1 FROM availability
       WHERE property_id = $1 AND day >= $2::date AND day < $3::date
       AND is_available = FALSE LIMIT 1`,
      [propertyId, checkIn, checkOut]
    );
    if (blocked.rows.length) {
      return res.json({ isAvailable: false, reason: "Host blocked one or more dates." });
    }
    return res.json({ isAvailable: true });
  } catch (error) {
    console.error("Failed to check availability:", error.message);
    return res.status(500).json({ message: "Failed to check availability." });
  }
});

router.post("/:propertyId/block-dates", requireAuth, async (req, res) => {
  const propertyId = Number(req.params.propertyId);
  const { startDate, endDate } = req.body || {};
  if (!Number.isSafeInteger(propertyId) || propertyId <= 0) {
    return res.status(400).json({ message: "Invalid property id." });
  }
  if (!validRange(startDate, endDate) || startDate < new Date().toISOString().slice(0, 10)) {
    return res.status(400).json({ message: "Choose valid future dates in YYYY-MM-DD format; end date must follow start date." });
  }

  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query("BEGIN");
    transactionOpen = true;
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [propertyId]);

    const owner = await client.query("SELECT host_id FROM properties WHERE id = $1", [propertyId]);
    if (!owner.rows.length) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(404).json({ message: "Property not found." });
    }
    if (req.user.role !== "host" || Number(owner.rows[0].host_id) !== req.user.id) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(403).json({ message: "Only the listing host can block dates." });
    }

    const booked = await client.query(
      `SELECT 1 FROM bookings WHERE property_id = $1
       AND status IN ('confirmed', 'pending')
       AND check_in < $3::date AND check_out > $2::date LIMIT 1`,
      [propertyId, startDate, endDate]
    );
    if (booked.rows.length) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(409).json({ message: "Some selected dates already have bookings and cannot be blocked." });
    }

    await client.query(
      `INSERT INTO availability (property_id, day, is_available)
       SELECT $1, day::date, FALSE
       FROM generate_series($2::date, ($3::date - INTERVAL '1 day'), INTERVAL '1 day') AS day
       ON CONFLICT (property_id, day) DO UPDATE SET is_available = FALSE`,
      [propertyId, startDate, endDate]
    );
    await client.query("COMMIT");
    transactionOpen = false;
    return res.status(201).json({ message: "Dates blocked successfully." });
  } catch (error) {
    if (transactionOpen) await client.query("ROLLBACK");
    console.error("Failed to block dates:", error.message);
    return res.status(500).json({ message: "Failed to block dates." });
  } finally {
    client.release();
  }
});

export default router;
