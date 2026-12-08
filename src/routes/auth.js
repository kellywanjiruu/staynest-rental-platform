import { Router } from "express";
import crypto from "crypto";
import { pool } from "../config/db.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();
const MIN_PASSWORD_LENGTH = 8;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const scryptAsync = (password, salt) =>
  new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (error, derivedKey) => {
      if (error) return reject(error);
      resolve(derivedKey.toString("hex"));
    });
  });

const hashPassword = async (password) => {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = await scryptAsync(password, salt);
  return `scrypt$${salt}$${hash}`;
};

const verifyPassword = async (password, storedValue) => {
  if (typeof storedValue !== "string") return false;
  const parts = storedValue.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt" || !parts[1] || !/^[a-f0-9]{128}$/i.test(parts[2])) {
    return false;
  }

  const checkHash = await scryptAsync(password, parts[1]);
  const expected = Buffer.from(parts[2], "hex");
  const actual = Buffer.from(checkHash, "hex");
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
};

const hashSessionToken = (token) =>
  crypto.createHash("sha256").update(token).digest("hex");

router.post("/register", async (req, res) => {
  const fullName = typeof req.body?.fullName === "string" ? req.body.fullName.trim() : "";
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const role = req.body?.role;

  if (!fullName || !email || !password) {
    return res.status(400).json({ message: "fullName, email and password are required." });
  }
  if (fullName.length > 120) {
    return res.status(400).json({ message: "Full name must be 120 characters or fewer." });
  }
  if (email.length > 160 || !EMAIL_PATTERN.test(email)) {
    return res.status(400).json({ message: "Enter a valid email address." });
  }
  if (password.length < MIN_PASSWORD_LENGTH || password.length > 128) {
    return res.status(400).json({ message: "Password must be between 8 and 128 characters." });
  }
  if (role !== undefined && !["guest", "host"].includes(role)) {
    return res.status(400).json({ message: "Role must be guest or host." });
  }

  try {
    const passwordHash = await hashPassword(password);
    const result = await pool.query(
      `INSERT INTO users (full_name, email, password_hash, role)
       VALUES ($1, $2, $3, $4)
       RETURNING id, full_name, email, role`,
      [fullName, email, passwordHash, role || "guest"]
    );
    return res.status(201).json({ user: result.rows[0] });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({ message: "Email is already registered." });
    }
    console.error("Register failed:", error.message);
    return res.status(500).json({ message: "Registration failed." });
  }
});

router.post("/login", async (req, res) => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!email || !password || email.length > 160 || password.length > 128) {
    return res.status(400).json({ message: "A valid email and password are required." });
  }

  try {
    const userResult = await pool.query(
      `SELECT id, full_name, email, role, password_hash
       FROM users WHERE email = $1 LIMIT 1`,
      [email]
    );
    if (userResult.rows.length === 0) {
      return res.status(401).json({ message: "Invalid credentials." });
    }

    const user = userResult.rows[0];
    const isValid = await verifyPassword(password, user.password_hash);
    if (!isValid) {
      return res.status(401).json({ message: "Invalid credentials." });
    }

    const token = crypto.randomBytes(32).toString("hex");
    const tokenHash = hashSessionToken(token);
    await pool.query(
      `INSERT INTO auth_sessions (user_id, token, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '7 days')`,
      [user.id, tokenHash]
    );

    return res.json({
      token,
      user: { id: user.id, full_name: user.full_name, email: user.email, role: user.role },
    });
  } catch (error) {
    console.error("Login failed:", error.message);
    return res.status(500).json({ message: "Login failed." });
  }
});

router.get("/me", requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT id, full_name, email, role FROM users WHERE id = $1 LIMIT 1",
      [req.user.id]
    );
    return res.json({ user: result.rows[0] || null });
  } catch (error) {
    console.error("Failed to fetch user profile:", error.message);
    return res.status(500).json({ message: "Failed to fetch user profile." });
  }
});

router.post("/logout", requireAuth, async (req, res) => {
  try {
    await pool.query("DELETE FROM auth_sessions WHERE token = $1", [req.user.tokenHash]);
    return res.json({ message: "Logged out." });
  } catch (error) {
    console.error("Logout failed:", error.message);
    return res.status(500).json({ message: "Logout failed." });
  }
});

export default router;
