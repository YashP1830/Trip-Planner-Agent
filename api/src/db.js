import pg from 'pg';
import { config } from './config.js';

// Neon (and most hosted Postgres) require TLS. node-postgres doesn't enable it
// just because the URL says sslmode=require, so turn it on explicitly whenever
// the connection string asks for SSL or we're in production. rejectUnauthorized
// is false because Neon presents a cert node's default CA bundle doesn't chain
// to — the connection is still encrypted. Local Docker Postgres needs no SSL.
const needsSsl =
  config.isProd || /sslmode=require|neon\.tech/.test(config.databaseUrl);

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 10,
  ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}),
});

// Express owns the identity tables. The Python service owns trip_threads and
// LangGraph's checkpoint tables. Same database, clear ownership boundary.
const DDL = [
  `CREATE TABLE IF NOT EXISTS users (
     id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     email         TEXT NOT NULL,
     email_lower   TEXT NOT NULL UNIQUE,
     name          TEXT,
     password_hash TEXT NOT NULL,
     created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,

  // Refresh tokens are stored hashed, never in plaintext. If this table leaks,
  // the rows are not usable as credentials -- same reasoning as password
  // hashing. Rotation is tracked so a replayed old token can be detected.
  `CREATE TABLE IF NOT EXISTS refresh_tokens (
     id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     token_hash  TEXT NOT NULL UNIQUE,
     expires_at  TIMESTAMPTZ NOT NULL,
     revoked_at  TIMESTAMPTZ,
     created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,

  `CREATE INDEX IF NOT EXISTS refresh_tokens_user_idx
     ON refresh_tokens (user_id)`,
];

export async function initDb() {
  // gen_random_uuid() lives in pgcrypto on older Postgres; built in from 13+.
  await pool.query('CREATE EXTENSION IF NOT EXISTS pgcrypto');
  for (const stmt of DDL) {
    await pool.query(stmt);
  }
}

export async function closeDb() {
  await pool.end();
}
