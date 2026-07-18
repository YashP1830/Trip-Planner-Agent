/**
 * Verifies the Express SSE proxy relays frames INCREMENTALLY.
 *
 * This is the failure mode that silently ruins the UX: a proxy that buffers
 * still delivers every byte correctly, so a naive "did I get the right data?"
 * test passes while the user actually sees nothing until the run finishes.
 * So we assert on TIMING, not just content.
 *
 * Runs against a fake Python service; no Postgres and no API keys needed.
 */
import http from 'node:http';
import assert from 'node:assert';

process.env.INTERNAL_API_KEY = 'test-internal-key';
process.env.JWT_ACCESS_SECRET = 'test-access-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.PYTHON_BASE_URL = 'http://127.0.0.1:8799';

const { default: express } = await import('express');
const { default: jwt } = await import('jsonwebtoken');

// ---- fake Python service: emits 4 SSE frames, 150ms apart ----
const FRAME_GAP_MS = 150;
let receivedHeaders = null;

const python = http.createServer((req, res) => {
  receivedHeaders = req.headers;

  if (req.url.startsWith('/api/threads')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ threads: [], _seen_user: req.headers['x-user-id'] }));
  }

  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const frames = [
    'event: node\ndata: {"id":"router"}\n\n',
    'event: token\ndata: "Planning"\n\n',
    'event: interrupt\ndata: {"step":"hitl_budget_prompt"}\n\n',
    'event: state\ndata: {"_status":"awaiting_input"}\n\n',
  ];
  let i = 0;
  const tick = setInterval(() => {
    if (i >= frames.length) {
      clearInterval(tick);
      return res.end();
    }
    res.write(frames[i++]);
  }, FRAME_GAP_MS);
});

await new Promise((r) => python.listen(8799, r));

// ---- the real gateway ----
const { createApp } = await import(
  '/sessions/admiring-intelligent-bohr/mnt/TripPlnnerAgent/api/src/app.js'
);
const app = createApp();
const gateway = http.createServer(app);
await new Promise((r) => gateway.listen(8800, r));

const BASE = 'http://127.0.0.1:8800';
const failures = [];
const check = (cond, msg) => {
  console.log((cond ? '  PASS  ' : '  FAIL  ') + msg);
  if (!cond) failures.push(msg);
};

const token = jwt.sign(
  { sub: 'user-abc-123', email: 'a@b.com', name: 'A' },
  'test-access-secret',
  { expiresIn: '5m' },
);

console.log('\n[1] unauthenticated requests are rejected');
for (const [method, path] of [
  ['POST', '/api/trip/start'],
  ['POST', '/api/trip/continue'],
  ['GET', '/api/threads'],
  ['DELETE', '/api/threads/x'],
]) {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: method === 'POST' ? '{}' : undefined,
  });
  check(r.status === 401, `${method} ${path} -> 401 (got ${r.status})`);
}

console.log('\n[2] expired token is distinguishable from a bad one');
const expired = jwt.sign({ sub: 'u' }, 'test-access-secret', { expiresIn: '-1s' });
let r = await fetch(`${BASE}/api/threads`, {
  headers: { Authorization: `Bearer ${expired}` },
});
let body = await r.json();
check(body.code === 'TOKEN_EXPIRED', `expired -> TOKEN_EXPIRED (got ${body.code})`);

r = await fetch(`${BASE}/api/threads`, {
  headers: { Authorization: 'Bearer garbage.token.here' },
});
body = await r.json();
check(body.code === 'BAD_TOKEN', `malformed -> BAD_TOKEN (got ${body.code})`);

console.log('\n[3] identity and secret are injected server-side');
r = await fetch(`${BASE}/api/threads`, { headers: { Authorization: `Bearer ${token}` } });
body = await r.json();
check(r.status === 200, 'authenticated GET /api/threads succeeds');
check(
  receivedHeaders['x-internal-key'] === 'test-internal-key',
  'X-Internal-Key forwarded to Python',
);
check(
  receivedHeaders['x-user-id'] === 'user-abc-123',
  `X-User-Id taken from the JWT (got ${receivedHeaders['x-user-id']})`,
);

console.log('\n[4] a client CANNOT spoof its own user id');
await fetch(`${BASE}/api/threads`, {
  headers: { Authorization: `Bearer ${token}`, 'X-User-Id': 'attacker-999' },
});
check(
  receivedHeaders['x-user-id'] === 'user-abc-123',
  `client X-User-Id header ignored (Python saw ${receivedHeaders['x-user-id']})`,
);

console.log('\n[5] SSE frames arrive incrementally, not buffered');
const started = Date.now();
const arrivals = [];

const res = await fetch(`${BASE}/api/trip/start`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify({ thread_id: 't1', place: 'Paris' }),
});

check(
  res.headers.get('content-type')?.includes('text/event-stream'),
  'content-type is text/event-stream',
);
check(
  res.headers.get('x-accel-buffering') === 'no',
  'X-Accel-Buffering: no is set',
);

const reader = res.body.getReader();
const decoder = new TextDecoder();
let raw = '';
for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  raw += decoder.decode(value, { stream: true });
  arrivals.push(Date.now() - started);
}

const frameCount = raw.split('\n\n').filter((s) => s.trim()).length;
check(frameCount === 4, `all 4 frames relayed (got ${frameCount})`);
check(raw.includes('hitl_budget_prompt'), 'interrupt payload survives the proxy');
check(raw.includes('event: state'), 'state frame survives the proxy');

// The decisive check. Buffered => every chunk lands at the end together.
check(arrivals.length >= 3, `received in ${arrivals.length} separate chunks (buffering would give 1)`);
const spread = arrivals[arrivals.length - 1] - arrivals[0];
check(
  spread > FRAME_GAP_MS * 1.5,
  `first and last chunk are ${spread}ms apart -- streamed, not batched`,
);
console.log(`         arrival times (ms): ${arrivals.join(', ')}`);

console.log('\n[6] upstream failure is reported, not hung');
process.env.PYTHON_BASE_URL = 'http://127.0.0.1:8798'; // nothing listening
const { createApp: createApp2 } = await import(
  '/sessions/admiring-intelligent-bohr/mnt/TripPlnnerAgent/api/src/app.js?bust=1'
);
python.close();
r = await fetch(`${BASE}/api/trip/start`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify({ thread_id: 't2', place: 'Paris' }),
});
check(r.status === 502, `dead upstream -> 502 (got ${r.status})`);
body = await r.json();
check(/unreachable/i.test(body.error), 'error message names the cause');

gateway.close();
console.log(
  '\n' + (failures.length ? `${failures.length} FAILURES: ${failures}` : 'ALL PROXY CHECKS PASSED'),
);
process.exit(failures.length ? 1 : 0);
