import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { pool } from '../db.js';

export const REFRESH_TTL_MS = config.jwt.refreshTtlDays * 24 * 60 * 60 * 1000;

export function signAccessToken(user) {
  return jwt.sign(
    { sub: user.id, email: user.email, name: user.name },
    config.jwt.accessSecret,
    { expiresIn: config.jwt.accessTtl },
  );
}

export function verifyAccessToken(token) {
  return jwt.verify(token, config.jwt.accessSecret);
}

/** Hash before storage so a database leak yields no usable refresh tokens. */
function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export async function issueRefreshToken(userId) {
  const token = jwt.sign({ sub: userId }, config.jwt.refreshSecret, {
    expiresIn: `${config.jwt.refreshTtlDays}d`,
    jwtid: crypto.randomUUID(),
  });

  await pool.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
     VALUES ($1, $2, now() + ($3 || ' days')::interval)`,
    [userId, hashToken(token), String(config.jwt.refreshTtlDays)],
  );

  return token;
}

/**
 * Validate a refresh token against both its signature and the database.
 *
 * The signature alone is not enough: logout and rotation need to invalidate
 * tokens that are still cryptographically valid, which is only possible with
 * server-side state.
 */
export async function consumeRefreshToken(token) {
  let payload;
  try {
    payload = jwt.verify(token, config.jwt.refreshSecret);
  } catch {
    return null;
  }

  const { rows } = await pool.query(
    `SELECT id, user_id, revoked_at, expires_at
       FROM refresh_tokens
      WHERE token_hash = $1`,
    [hashToken(token)],
  );
  const row = rows[0];
  if (!row) return null;
  if (row.revoked_at) {
    // A revoked token being replayed suggests theft. Drop every session for
    // that user rather than just refusing this one request.
    await revokeAllForUser(row.user_id);
    return null;
  }
  if (new Date(row.expires_at) <= new Date()) return null;

  // Rotate: this token is single-use.
  await pool.query('UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1', [
    row.id,
  ]);

  return { userId: payload.sub };
}

export async function revokeRefreshToken(token) {
  await pool.query(
    'UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL',
    [hashToken(token)],
  );
}

export async function revokeAllForUser(userId) {
  await pool.query(
    'UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
    [userId],
  );
}
