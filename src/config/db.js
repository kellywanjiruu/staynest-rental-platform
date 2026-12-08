import pg from "pg";
import dotenv from "dotenv";

dotenv.config();

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required to connect to PostgreSQL.");
}

const databaseUrl = process.env.DATABASE_URL;
const isLocalDatabase = /localhost|127\.0\.0\.1/.test(new URL(databaseUrl).hostname);
const sslSetting = process.env.DATABASE_SSL;

let ssl = false;
if (sslSetting === "true") {
  ssl = {
    rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false",
  };
} else if (sslSetting === "false") {
  ssl = false;
} else if (!isLocalDatabase) {
  ssl = { rejectUnauthorized: true };
}

export const pool = new Pool({
  connectionString: databaseUrl,
  ssl,
  max: Number(process.env.PG_POOL_MAX || 10),
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000,
});
