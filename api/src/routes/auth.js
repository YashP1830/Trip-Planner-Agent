import express from 'express';
// bcryptjs, not bcrypt: the native bcrypt package needs node-gyp and Visual
// Studio Build Tools to compile on Windows. This is pure JavaScript, produces
// identical hashes, and installs anywhere.
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';

import { pool } from '../db.js';
import { config, cookieNames, cookieOptions } from '../config.js';
import {
  signAccessToken,
  issueRefreshToken,
  consumeRefreshToken,
  revokeRefreshToken,
  REFRESH_TTL_MS,
} from '../auth/tokens.js';
import { requireAuth } from '../auth/middleware.js';

export const authRouter = express.Router();

const BCRYPT_ROUNDS = 12;
const ACCESS_COOKIE_MS = 15 * 60 * 1000;

// Password and token endpoints are the ones worth brute-forcing, so they get a
// tighter limit than the rest of the API.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Try again in a few minutes.' },
});

const credentials = z.object({
  email: z.string().email('Enter a valid email address').max(255),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(200, 'Password is too long'),
  name: z.string().trim().min(1).max(100).optional(),
});

function setSessionCookies(res, accessToken, refreshToken) {
  res.cookie(cookieNames.access, accessToken, cookieOptions(ACCESS_COOKIE_MS));
  res.cookie(cookieNames.refresh, refreshToken, cookieOptions(REFRESH_TTL_MS));
}

function publicUser(row) {
  return { id: row.id, email: row.email, name: row.name };
}

async function seedTravelProfile(user) {
  const res = await fetch(`${config.pythonBaseUrl}/api/profile`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'X-Internal-Key': config.internalApiKey,
      'X-User-Id': user.id,
    },
    body: JSON.stringify({ display_name: user.name }),
  });
  if (!res.ok) throw new Error(`agent service returned ${res.status}`);
}

authRouter.post('/register', authLimiter, async (req, res, next) => {
  try {
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0].message,
        field: parsed.error.issues[0].path[0],
      });
    }
    const { email, password, name } = parsed.data;
    const emailLower = email.toLowerCase();

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    let user;
    try {
      const { rows } = await pool.query(
        `INSERT INTO users (email, email_lower, name, password_hash)
         VALUES ($1, $2, $3, $4)
         RETURNING id, email, name`,
        [email, emailLower, name || email.split('@')[0], passwordHash],
      );
      user = rows[0];
    } catch (err) {
      if (err.code === '23505') {
        // Unique violation. Let the DB constraint decide rather than a
        // check-then-insert, which races under concurrent signups.
        return res.status(409).json({ error: 'That email is already registered.' });
      }
      throw err;
    }

    const accessToken = signAccessToken(user);
    const refreshToken = await issueRefreshToken(user.id);
    setSessionCookies(res, accessToken, refreshToken);

    // Seed the long-term travel profile with their name so the agent can greet
    // them properly on their very first trip. Deliberately not awaited and
    // never fatal: signup must not fail because the agent service is down.
    seedTravelProfile(user).catch((err) =>
      console.warn('[auth] could not seed travel profile:', err.message),
    );

    return res.status(201).json({ user: publicUser(user) });
  } catch (err) {
    return next(err);
  }
});

authRouter.post('/login', authLimiter, async (req, res, next) => {
  try {
    const parsed = credentials.pick({ email: true, password: true }).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }
    const { email, password } = parsed.data;

    const { rows } = await pool.query(
      'SELECT id, email, name, password_hash FROM users WHERE email_lower = $1',
      [email.toLowerCase()],
    );
    const user = rows[0];

    // Always run a comparison, even when the user does not exist, so response
    // time doesn't reveal which emails are registered.
    const dummyHash = '$2b$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidinv';
    const ok = await bcrypt.compare(password, user?.password_hash || dummyHash);

    if (!user || !ok) {
      return res.status(401).json({ error: 'Incorrect email or password.' });
    }

    const accessToken = signAccessToken(user);
    const refreshToken = await issueRefreshToken(user.id);
    setSessionCookies(res, accessToken, refreshToken);

    return res.json({ user: publicUser(user) });
  } catch (err) {
    return next(err);
  }
});

authRouter.post('/refresh', authLimiter, async (req, res, next) => {
  try {
    const token = req.cookies?.[cookieNames.refresh];
    if (!token) {
      return res.status(401).json({ error: 'No refresh token.' });
    }

    const result = await consumeRefreshToken(token);
    if (!result) {
      res.clearCookie(cookieNames.access, cookieOptions(0));
      res.clearCookie(cookieNames.refresh, cookieOptions(0));
      return res.status(401).json({ error: 'Session expired. Please sign in again.' });
    }

    const { rows } = await pool.query(
      'SELECT id, email, name FROM users WHERE id = $1',
      [result.userId],
    );
    const user = rows[0];
    if (!user) return res.status(401).json({ error: 'Account no longer exists.' });

    const accessToken = signAccessToken(user);
    const refreshToken = await issueRefreshToken(user.id);
    setSessionCookies(res, accessToken, refreshToken);

    return res.json({ user: publicUser(user) });
  } catch (err) {
    return next(err);
  }
});

authRouter.post('/logout', async (req, res, next) => {
  try {
    const token = req.cookies?.[cookieNames.refresh];
    if (token) await revokeRefreshToken(token);
    res.clearCookie(cookieNames.access, cookieOptions(0));
    res.clearCookie(cookieNames.refresh, cookieOptions(0));
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

/** Who am I? The frontend calls this on boot to restore a session. */
authRouter.get('/me', requireAuth, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      'SELECT id, email, name, created_at FROM users WHERE id = $1',
      [req.user.id],
    );
    if (!rows[0]) return res.status(401).json({ error: 'Account no longer exists.' });
    return res.json({ user: { ...publicUser(rows[0]), created_at: rows[0].created_at } });
  } catch (err) {
    return next(err);
  }
});
