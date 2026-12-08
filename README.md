# StayNest – Short-Term Rental Platform

A short-term rental platform MVP built with **Node.js**, **Express**, **PostgreSQL**, and **Vanilla JavaScript**.

---

## Live demos

| Environment | URL | Notes |
|-------------|-----|-------|
| Vercel frontend | <https://staynest-rental-platform.vercel.app/> | Frontend hosted separately from the API |
| Render API and frontend | <https://staynest-rental-platform.onrender.com/> | Full-stack deployment backed by PostgreSQL |

The Vercel frontend calls the Render API. The API allows the Vercel origin by default; add any additional browser origins using `CORS_ORIGINS`.

## Features

- Property browsing, search, guest filtering, and sorting
- Guest and host registration and sign-in
- Host property listing management
- Date availability checks and host date blocking
- Guest bookings and host booking management
- PostgreSQL-backed users, properties, availability, bookings, and sessions
- Demo listings for Kenyan destinations

## Local development

### 1. Clone and install

```bash
git clone https://github.com/kellywanjiruu/staynest-rental-platform.git
cd staynest-rental-platform
npm install
```

### 2. Create the PostgreSQL database

Create the database once:

```bash
createdb staynest
```

### 3. Configure environment variables

```bash
cp .env.example .env
```

Edit `.env` and set `DATABASE_URL` to your local PostgreSQL connection, for example:

```dotenv
DATABASE_URL=postgresql://postgres:your_password@localhost:5432/staynest
```

### 4. Start the development server

```bash
npm run dev
```

On startup, the server applies `db/schema.sql` (which creates missing tables and indexes), runs the idempotent demo seed script, and checks the database connection. The server will not start if database initialization fails.

To initialize the schema and demo data manually instead, run these commands after creating the database and configuring `DATABASE_URL`:

```bash
psql "$DATABASE_URL" -f db/schema.sql
psql "$DATABASE_URL" -f db/seed.sql
```

## Demo accounts

The seed script creates these demo accounts:

| Role | Email | Password |
|------|-------|----------|
| Host | `host@staynest.dev` | `StayNestDemo2026!` |
| Guest | `guest@staynest.dev` | `StayNestDemo2026!` |

Use these credentials only on the demo application. The seed script upgrades the original plaintext demo password to a scrypt hash, but does not overwrite a password that has already been changed.

## Environment variables

| Variable | Purpose |
|----------|---------|
| `PORT` | HTTP port (defaults to `3000`) |
| `DATABASE_URL` | PostgreSQL connection string (required) |
| `DATABASE_SSL` | Set to `true` or `false` to explicitly control database TLS |
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | Defaults to `true`; do not disable certificate verification unless your provider specifically requires it |
| `CORS_ORIGINS` | Comma-separated list of additional allowed browser origins |
| `PG_POOL_MAX` | Optional PostgreSQL pool size (defaults to `10`) |

For a hosted database that requires TLS, set `DATABASE_SSL=true`. Keep certificate verification enabled where the provider supports it.

## Useful scripts

```bash
npm run dev
npm start
npm run check
```

`npm run check` performs Node.js syntax checks on the server, routes, middleware, and frontend JavaScript. GitHub Actions runs this check on pushes and pull requests to `main`.

## Security and scope

- Passwords are stored using Node.js scrypt password hashing.
- Random bearer tokens are stored as SHA-256 hashes in the database.
- Booking creation and host date blocking use a transaction-scoped property lock to prevent overlapping operations.
- The API validates user input and checks host ownership before host-only actions.
- This is an educational MVP, not a production-ready accommodation marketplace. Before real payments or public commercial use, add automated integration tests, rate limiting, email verification, password reset, payment-provider integration, audit logging, and a production security review.
