import dotenv from 'dotenv';

dotenv.config();

function required(name) {
  const value = process.env[name];
  if (!value) {
    // Fail at boot, not at the first request. A missing JWT secret that
    // surfaces only when someone tries to log in is far worse to debug.
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export const config = {
  port: Number(process.env.PORT || 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd: process.env.NODE_ENV === 'production',

  databaseUrl:
    process.env.DATABASE_URL ||
    'postgresql://tripplanner:tripplanner@localhost:5433/tripplanner',

  // The Python agent service. Never exposed to the browser.
  pythonBaseUrl: process.env.PYTHON_BASE_URL || 'http://127.0.0.1:8000',
  internalApiKey: required('INTERNAL_API_KEY'),

  jwt: {
    accessSecret: required('JWT_ACCESS_SECRET'),
    refreshSecret: required('JWT_REFRESH_SECRET'),
    // Short access token: if one leaks, it expires fast. The refresh token is
    // long-lived but revocable, because it is stored server-side.
    accessTtl: process.env.JWT_ACCESS_TTL || '15m',
    refreshTtlDays: Number(process.env.JWT_REFRESH_TTL_DAYS || 30),
  },

  corsOrigin: (process.env.CORS_ORIGIN || 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
};

export const cookieNames = {
  access: 'tp_access',
  refresh: 'tp_refresh',
};

export function cookieOptions(maxAgeMs) {
  return {
    httpOnly: true,          // JavaScript cannot read it -- blunts XSS token theft
    secure: config.isProd,   // HTTPS only in prod; dev is plain http on localhost
    sameSite: 'lax',         // blocks the cross-site POST shape of CSRF
    path: '/',
    maxAge: maxAgeMs,
  };
}
