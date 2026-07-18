import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';

import { config } from './config.js';
import { authRouter } from './routes/auth.js';
import { tripsRouter } from './routes/trips.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);

  // credentials:true is what allows the browser to send httpOnly cookies
  // cross-origin (Vite on :5173 -> Express on :4000). It requires an explicit
  // origin list -- the wildcard '*' is rejected by browsers alongside
  // credentials, which is a common and confusing failure.
  app.use(
    cors({
      origin: config.corsOrigin,
      credentials: true,
    }),
  );

  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', async (_req, res) => {
    let python = 'unknown';
    try {
      const r = await fetch(`${config.pythonBaseUrl}/api/health`);
      python = r.ok ? 'up' : `error ${r.status}`;
    } catch {
      python = 'down';
    }
    res.json({ ok: true, service: 'express-gateway', python });
  });

  app.use('/api/auth', authRouter);
  app.use('/api', tripsRouter);

  app.use((req, res) => {
    res.status(404).json({ error: `No route for ${req.method} ${req.path}` });
  });

  // Central error handler. Without this, an async throw becomes a hung request.
  app.use((err, _req, res, _next) => {
    console.error('[api error]', err);
    const status = err.status || 500;
    res.status(status).json({
      error: config.isProd ? 'Something went wrong.' : err.message,
    });
  });

  return app;
}
