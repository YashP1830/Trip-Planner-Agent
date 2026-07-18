import { cookieNames } from '../config.js';
import { verifyAccessToken } from './tokens.js';

/**
 * Attach req.user, or 401.
 *
 * Reads the token from the httpOnly cookie. An Authorization header is also
 * accepted so the endpoints stay testable with curl, but the browser never
 * uses it.
 */
export function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  const token =
    req.cookies?.[cookieNames.access] ||
    (header?.startsWith('Bearer ') ? header.slice(7) : null);

  if (!token) {
    return res.status(401).json({ error: 'Not authenticated', code: 'NO_TOKEN' });
  }

  try {
    const payload = verifyAccessToken(token);
    req.user = { id: payload.sub, email: payload.email, name: payload.name };
    return next();
  } catch (err) {
    // The frontend distinguishes these: TOKEN_EXPIRED triggers a silent
    // refresh-and-retry, anything else sends the user back to login.
    const code = err.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'BAD_TOKEN';
    return res.status(401).json({ error: 'Not authenticated', code });
  }
}
