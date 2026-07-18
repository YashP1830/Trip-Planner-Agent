import express from 'express';
import { config } from '../config.js';
import { requireAuth } from '../auth/middleware.js';

export const tripsRouter = express.Router();

// Everything below this line requires a valid session. The Python service is
// bound to localhost and demands the internal key, so this is the only door in.
tripsRouter.use(requireAuth);

function internalHeaders(req, extra = {}) {
  return {
    'X-Internal-Key': config.internalApiKey,
    // Python trusts this header for identity. It comes from the verified JWT,
    // never from anything the client sent.
    'X-User-Id': req.user.id,
    ...extra,
  };
}

/**
 * Forward a request to Python and stream the SSE response straight through.
 *
 * The important part is that nothing here buffers. If the proxy accumulated the
 * body and forwarded it on completion, the agent trace and token streaming
 * would still "work" -- the user would just get the entire run in one burst at
 * the end, which defeats the point of HITL feedback. So: headers are flushed
 * immediately, chunks are written as they arrive, and compression is explicitly
 * refused (a compressor would coalesce frames into its own buffer).
 */
async function proxyStream(req, res, path) {
  const controller = new AbortController();
  // If the user closes the tab mid-run, stop pulling from Python too.
  res.on('close', () => controller.abort());

  let upstream;
  try {
    upstream = await fetch(`${config.pythonBaseUrl}${path}`, {
      method: 'POST',
      headers: internalHeaders(req, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(req.body),
      signal: controller.signal,
    });
  } catch (err) {
    if (controller.signal.aborted) return;
    return res.status(502).json({
      error: 'The planning service is unreachable. Is the Python backend running?',
      detail: err.message,
    });
  }

  if (!upstream.ok) {
    let detail = {};
    try {
      detail = await upstream.json();
    } catch {
      /* non-JSON error body */
    }
    return res.status(upstream.status).json({
      error: detail.detail || 'The planning service rejected the request.',
    });
  }

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // tells nginx not to buffer either
  res.flushHeaders();

  const reader = upstream.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
      // Node may hold small writes; flush if a compression middleware added one.
      res.flush?.();
    }
  } catch (err) {
    if (!controller.signal.aborted) {
      res.write(
        `event: error\ndata: ${JSON.stringify({ message: err.message })}\n\n`,
      );
    }
  } finally {
    res.end();
  }
}

async function proxyJson(req, res, path, method = 'GET', body = null) {
  try {
    const upstream = await fetch(`${config.pythonBaseUrl}${path}`, {
      method,
      headers: internalHeaders(
        req,
        body ? { 'Content-Type': 'application/json' } : {},
      ),
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await upstream.text();
    res.status(upstream.status);
    res.setHeader('Content-Type', 'application/json');
    return res.send(text || '{}');
  } catch (err) {
    return res.status(502).json({
      error: 'The planning service is unreachable.',
      detail: err.message,
    });
  }
}

tripsRouter.post('/trip/start', (req, res) =>
  proxyStream(req, res, '/api/trip/start'));

tripsRouter.post('/trip/continue', (req, res) =>
  proxyStream(req, res, '/api/trip/continue'));

tripsRouter.get('/threads', (req, res) => {
  const limit = Number(req.query.limit) || 50;
  return proxyJson(req, res, `/api/threads?limit=${limit}`);
});

tripsRouter.get('/threads/:id', (req, res) =>
  proxyJson(req, res, `/api/threads/${encodeURIComponent(req.params.id)}`));

tripsRouter.delete('/threads/:id', (req, res) =>
  proxyJson(req, res, `/api/threads/${encodeURIComponent(req.params.id)}`, 'DELETE'));

// ---- long-term memory ----
// Scoped by X-User-Id exactly like threads, so one account can never read or
// modify another's travel profile.
tripsRouter.get('/profile', (req, res) => proxyJson(req, res, '/api/profile'));

tripsRouter.patch('/profile', (req, res) =>
  proxyJson(req, res, '/api/profile', 'PATCH', req.body || {}));

tripsRouter.delete('/profile/learned', (req, res) =>
  proxyJson(req, res, '/api/profile/learned', 'DELETE'));

tripsRouter.get('/profile/history', (req, res) =>
  proxyJson(req, res, '/api/profile/history'));
