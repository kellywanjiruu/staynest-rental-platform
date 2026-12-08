import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import fs from "fs";
import { pool } from "./config/db.js";
import propertiesRouter from "./routes/properties.js";
import bookingsRouter from "./routes/bookings.js";
import authRouter from "./routes/auth.js";

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 3000);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDirectory = path.join(__dirname, "..", "public");
const allowedOrigins = new Set([
  "https://staynest-rental-platform.vercel.app",
  "https://staynest-rental-platform.onrender.com",
  ...(process.env.CORS_ORIGINS || "").split(",").map((origin) => origin.trim()).filter(Boolean),
]);

app.disable("x-powered-by");
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) return callback(null, true);
    return callback(new Error("Origin is not allowed by CORS."));
  },
}));
app.use(express.json({ limit: "100kb" }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "DENY");
  next();
});
app.use(express.static(publicDirectory));

async function initDb() {
  const schema = fs.readFileSync(path.join(__dirname, "..", "db", "schema.sql"), "utf8");
  const seed = fs.readFileSync(path.join(__dirname, "..", "db", "seed.sql"), "utf8");
  await pool.query(schema);
  await pool.query(seed);
  await pool.query("SELECT 1");
  console.log("Database schema and demo data are ready.");
}

app.get("/api/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    return res.json({ ok: true, database: "connected" });
  } catch (error) {
    console.error("Health check failed:", error.message);
    return res.status(503).json({ ok: false, database: "unavailable" });
  }
});

app.use("/api/properties", propertiesRouter);
app.use("/api/bookings", bookingsRouter);
app.use("/api/auth", authRouter);

app.use((error, req, res, next) => {
  if (error.message === "Origin is not allowed by CORS.") {
    return res.status(403).json({ message: "This origin is not allowed." });
  }
  console.error("Unhandled request error:", error.message);
  return res.status(500).json({ message: "An unexpected server error occurred." });
});

try {
  await initDb();
  app.listen(PORT, () => console.log(`Server listening on port ${PORT}`));
} catch (error) {
  console.error("Server startup failed:", error.message);
  await pool.end();
  process.exit(1);
}
