# tripcraft — Agentic Trip Planner

An AI travel planner built as a **stateful, human-in-the-loop agent**. You tell it
where you want to go; it researches live conditions, then pauses at each real
decision — budget, transport, stay, food, activities — and lets you choose,
before writing a day-by-day itinerary tailored to those choices and to how you
like to travel.

The interesting part isn't the itinerary at the end — it's that the agent
**stops and asks**. The planning graph genuinely suspends mid-run, waits for
your input (for as long as it takes, even across a server restart), and resumes
exactly where it left off. It also **remembers you** between trips and adapts
its suggestions.

---

## Table of contents

- [What it does](#what-it-does)
- [Feature tour](#feature-tour)
- [Architecture](#architecture)
- [Tech stack](#tech-stack)
- [The planning graph](#the-planning-graph)
- [Memory model](#memory-model)
- [Authentication and security](#authentication-and-security)
- [Data model](#data-model)
- [API reference](#api-reference)
- [Running it locally](#running-it-locally)
- [Environment variables](#environment-variables)
- [Testing](#testing)
- [Project layout](#project-layout)
- [Deployment notes](#deployment-notes)

---

## What it does

You start a trip with an origin, a destination (a specific place, a broad
region, or even just a terrain like "snowy mountains"), party size, duration and
time of year. From there the agent:

1. **Figures out what you gave it.** A router classifies your destination as a
   place, region, or terrain. Vague inputs trigger a clarifying question — a
   terrain resolves into a region, a region into a specific place.
2. **Checks the trip is feasible** given season, safety and accessibility, and
   bails early with a reason if it isn't.
3. **Works out how you actually get there.** If there's no direct route from
   your origin, it finds the nearest transit hub and prices the journey leg by
   leg (e.g. Jaipur → Delhi by train, then Delhi → Paris by flight).
4. **Researches live conditions** — weather, safety advisories, local news,
   photos, travel vlogs — in parallel.
5. **Pauses for your decisions.** Budget tier, then transport, stay, food and
   activities. Each is a set of real, costed options you pick from (or delegate
   to the agent). Activities are multi-select.
6. **Writes the itinerary** around your exact choices, greets you by name,
   accounts for travel time honestly, and can reference your past trips.

Everything you plan is saved to your account and can be reopened, resumed, or
deleted later.

---

## Feature tour

**Human-in-the-loop planning.** Up to seven checkpoints per trip. The graph
suspends on LangGraph's native `interrupt()` and resumes with `Command(resume)`,
so a half-finished trip survives page refreshes and server restarts.

**"Let the agent choose."** Every decision offers a one-click delegate button
that takes the agent's top recommendation, so you're never forced through all
seven prompts.

**Origin-aware, multi-leg journeys.** The agent establishes real connectivity
before proposing transport, so it won't invent a "direct flight" that doesn't
exist. Multi-hop journeys are shown hop by hop with per-leg costs and a total.

**Long-term memory.** After each completed trip the agent updates a per-user
travel profile: budget tier, favourite transport modes, average trip length,
usual origin (your home city), destinations, and an LLM-written summary of your
style. Future trips are personalised — it greets you by name, biases option
generation toward your habits, and marks options that "match your usual
budget-conscious style." Those fit-notes are **computed from your real history**,
never generated, so they can't lie to you.

**Season awareness.** Time of year flows into hotel check-in dates, vlog
searches, seasonal safety advisories, and the itinerary.

**Citizenship-aware entry rules.** Visa/permit guidance uses your profile
country — a domestic trip never shows a bogus visa warning.

**Personalised dashboard.** Past trips with status (complete / needs input /
not feasible), trip stats, and a profile page you can edit or reset.

**Live results.** A budget summary with a proportional cost bar (in the right
currency), metric cards for weather / safety / transport, linkable local-news
context, embedded travel vlogs, and a day-by-day timeline.

**Light and dark mode.** A full design-token system; the theme follows your OS
by default and is toggleable.

---

## Architecture

Three services plus a database. The browser never talks to the AI backend
directly — the Express gateway authenticates every request and forwards it with
the caller's identity attached.

```
┌────────────┐   httpOnly cookie    ┌──────────────┐   X-Internal-Key    ┌──────────────┐
│  Frontend  │ ───────────────────▶ │   Express    │ ──────────────────▶ │   Python     │
│  React/Vite│                      │   gateway    │   + X-User-Id       │  FastAPI +   │
│   :5173    │ ◀─────────────────── │    :4000     │ ◀────────────────── │  LangGraph   │
└────────────┘     SSE stream       │ auth · proxy │      SSE stream     │    :8000     │
                                    └──────┬───────┘                     └──────┬───────┘
                                           │                                    │
                                           └──────────── PostgreSQL ────────────┘
                                        users, refresh_tokens         threads, checkpoints,
                                        traveler_profiles,            LangGraph state
                                        trip_history
```

**Why three tiers?**

- The **Python service** owns the agent. It's bound to `127.0.0.1` and never
  exposed to the internet — it trusts an `X-User-Id` header for identity, which
  is only safe because it also requires a shared secret no browser holds.
- The **Express gateway** owns authentication (email/password, JWTs in httpOnly
  cookies) and is the only thing allowed to call Python. It injects the verified
  user id and the shared secret on every proxied request, and streams the SSE
  response through unbuffered so live progress isn't batched.
- The **frontend** is a pure client — it only knows about Express.

---

## Tech stack

| Layer | Technology |
| --- | --- |
| **Frontend** | React 19, Vite, Zustand (state), react-markdown; plain CSS design-token system |
| **Gateway** | Node + Express, `jsonwebtoken`, `bcryptjs`, `cookie-parser`, `cors`, `express-rate-limit`, `zod`, `pg` |
| **Agent** | Python 3.11+, FastAPI, LangGraph, LangChain, an OpenAI-compatible LLM |
| **Persistence** | PostgreSQL 16 via `AsyncPostgresSaver` (LangGraph checkpointer) + `psycopg` |
| **External tools** | Tavily (safety/transport search), SerpApi (hotels, YouTube, news), OpenWeatherMap, Unsplash |
| **Streaming** | Server-Sent Events (SSE) end to end |

**Python 3.11+ is required.** LangGraph propagates its run context into async
nodes using `asyncio.create_task(context=...)`, which doesn't exist on 3.10 —
`interrupt()` silently breaks there. `main.py` fails fast with a clear message
on older versions.

---

## The planning graph

The agent is a LangGraph `StateGraph` with 18 nodes. `START → router → … →
itinerary_generator → END`.

```
START
  → router  ─┬─ place  → process_place ─┐
             ├─ region → hitl_region ────┤→ feasibility_checker ─┬─ no → END
             └─ terrain→ hitl_terrain → hitl_region              └─ yes ↓
                                                          budget_handler  (PAUSE)
                                                                 ↓
                                                          iata_converter
                                                                 ↓
                                                          route_analysis   (direct vs hub?)
                                                                 ↓
                                                          research          (weather/safety/news/media)
                                                                 ↓
                              transport → accommodation → food → activities   (each: PAUSE)
                                                                 ↓
                                                          itinerary_generator
                                                                 ↓
                                                                END
```

**Two nodes per selection.** Each of transport / accommodation / food /
activities is actually a `*_options` node (generates the choices) followed by a
`*_choose` node (pauses on `interrupt()`). This split is deliberate: a node that
interrupts re-executes from the top when resumed, so generating options in the
same node as the pause would run the LLM twice per section and could show you
different options than the ones you clicked. Splitting them checkpoints the
generated options, so only the pause replays.

**Custom budget mixes tiers.** Instead of producing three whole itineraries,
"Custom" offers one Low / one Mid / one High option *per section* — you compose
your own mix (splurge on the hotel, economise on food).

The full flow diagram lives in the graph itself:
`workflow.get_graph().draw_mermaid()`.

---

## Memory model

Two independent kinds of memory, backed by the same Postgres.

**Short-term (thread-scoped).** The full graph state — including a `messages`
channel of every turn — is checkpointed per `thread_id` after every superstep.
Reopen a trip and you get the whole conversation and exact position back. This
is also what makes durable HITL and cross-restart resume possible.

**Long-term (per-user).** Distinct from the above; it accumulates across every
completed trip. Two halves, kept deliberately separate:

- **Deterministic stats** — counted from `trip_history` rows (tier tallies,
  modes, averages, destinations, home origin). Can't drift, can't hallucinate,
  and are shown to you as numbers you can verify.
- **An LLM narrative** — 2–3 sentences on your travel style, capturing what
  counters can't.

Guardrails: an archetype label (budget / comfort / luxury) only sticks at a 60%
majority — anything more mixed stays "flexible" rather than guess. Fit-notes are
suppressed for flexible travellers rather than assert a false pattern. Stats are
**recomputed**, never incremented, so they can't fall out of sync — which is
also what makes "reset my learned preferences" work. Memory failures are
swallowed: failing to *learn* from a trip never breaks *delivering* it.

---

## Authentication and security

- **Passwords** are bcrypt-hashed (12 rounds). Login runs a comparison even for
  unknown emails, so timing doesn't reveal who's registered.
- **Access tokens** are short-lived (15 min) JWTs in an httpOnly cookie —
  unreadable from JavaScript, so XSS can't steal them. **Refresh tokens** are
  stored hashed, are single-use, and rotate on every refresh; replaying a
  revoked token is treated as theft and drops all of that user's sessions.
- **Ownership is enforced in SQL** (`WHERE user_id = …`), not as a separate
  check, so no route can forget it. Asking for someone else's trip returns 404,
  which doesn't even confirm it exists.
- **The Python service is localhost-only** and requires the shared
  `INTERNAL_API_KEY`. A client-supplied `X-User-Id` is ignored — Express sets it
  from the verified JWT.

---

## Data model

**Owned by Express (`api/src/db.js`):**

- `users` — id, email, name, bcrypt password hash.
- `refresh_tokens` — hashed tokens, expiry, rotation/revocation tracking.

**Owned by Python (`backend/persistence.py`):**

- `trip_threads` — the thread index (title, place, status) so the dashboard can
  list trips; scoped by `user_id`.
- `traveler_profiles` — name, country, age (user-owned) plus derived stats and
  narrative (inferred).
- `trip_history` — append-only completed trips (unique on `thread_id`), the
  source of truth for recomputing stats.
- LangGraph's own `checkpoints` / `checkpoint_blobs` / `checkpoint_writes`.

All tables self-create on startup; there's no separate migration step.

---

## API reference

Everything is served by Express on `:4000`. Trip routes require a session and
are proxied to Python.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/auth/register` | Create account, set session cookies |
| POST | `/api/auth/login` | Sign in |
| POST | `/api/auth/refresh` | Rotate tokens |
| POST | `/api/auth/logout` | Revoke refresh token, clear cookies |
| GET | `/api/auth/me` | Current user (used to restore a session) |
| GET | `/api/profile` | Your travel profile (stats + narrative) |
| PATCH | `/api/profile` | Update name / country / age |
| DELETE | `/api/profile/learned` | Forget inferred behaviour, keep personal details |
| GET | `/api/profile/history` | Your completed trip history |
| POST | `/api/trip/start` | Begin a trip → **SSE** stream |
| POST | `/api/trip/continue` | Answer a HITL prompt → **SSE** stream |
| GET | `/api/threads` | List your past trips |
| GET | `/api/threads/:id` | Rehydrate one of your threads |
| DELETE | `/api/threads/:id` | Delete a thread + its checkpoints |
| GET | `/api/health` | Liveness for both services |

**SSE events:** `node` (a step finished — advances the progress rail),
`interrupt` (the graph paused for input — renders the decision card), `state`
(final checkpointed state), `error`, and `token`.

---

## Running it locally

Four terminals (or run the first three detached). Requires **Docker**,
**Python 3.11+**, and **Node 18+**.

```bash
# 1. Postgres
docker compose up -d

# 2. Python agent service
cd backend
python -m venv venv
venv\Scripts\activate            # Windows  (source venv/bin/activate elsewhere)
pip install -r requirements.txt
python run.py                    # NOT `uvicorn main:app` — see note

# 3. Express gateway
cd api
npm install
npm run dev

# 4. Frontend
cd frontend
npm install
npm run dev                      # http://localhost:5173
```

Verify the wiring at <http://localhost:4000/api/health> — it should report
`{"ok":true,"service":"express-gateway","python":"up"}`.

**Two things that will bite you if skipped:**

- **`INTERNAL_API_KEY` must be identical** in `backend/.env` and `api/.env`. A
  mismatch gives 401s on every trip request while auth itself looks fine.
- **Start the backend with `python run.py`, not `uvicorn`.** psycopg's async
  connections use `loop.add_reader()`, which Windows' default ProactorEventLoop
  doesn't implement for sockets. `run.py` switches to the selector policy before
  the loop is created; launching uvicorn directly is too late. (On Linux/macOS
  either works.)

The `docker-compose.yml` maps host port **5433** → container 5432 on purpose, to
avoid colliding with a native Postgres install. If you recreate the DB, use
`docker compose down -v` — Postgres only reads the user/password env vars when
initialising an empty data directory.

---

## Environment variables

**`backend/.env`** (see `.env.example`):

```
OPENAI_API_KEY=...
OPENAI_BASE_URL=https://api.aicredits.in/v1
LLM_MODEL=gpt-4o-mini
POSTGRES_URI=postgresql://tripplanner:tripplanner@localhost:5433/tripplanner
INTERNAL_API_KEY=<long random string — must match api/.env>
TAVILY_API_KEY=...
SERPAPI_API_KEY=...
OPENWEATHERMAP_API_KEY=...
UNSPLASH_ACCESS_KEY=...
DEFAULT_ORIGIN_IATA=JAI
```

**`api/.env`** (see `.env.example`):

```
PORT=4000
DATABASE_URL=postgresql://tripplanner:tripplanner@localhost:5433/tripplanner
PYTHON_BASE_URL=http://127.0.0.1:8000
INTERNAL_API_KEY=<must match backend/.env>
JWT_ACCESS_SECRET=<random>
JWT_REFRESH_SECRET=<random, different>
CORS_ORIGIN=http://localhost:5173
```

Tools degrade gracefully without their keys (they fall back to sensible demo
data), so you can run the whole flow with only an LLM key configured.

> Note: any keys committed during development should be rotated — treat the
> values in `.env` as compromised once they've been in source control.

---

## Testing

Six suites, ~200 checks. They stub the LLM, the tools and the upstream service,
so they need **no API keys, no network and no database**.

| Suite | Covers |
| --- | --- |
| `backend/test_graph.py` | Routing paths, terrain→region→place cascade, abort path, thread-memory isolation, resume never re-runs the router |
| `backend/test_sse.py` | Real graph → real SSE emitter → a port of the frontend's parser; every field the UI reads |
| `backend/test_phase3.py` | Four-stage selection HITL, time-of-year propagation, Custom tier-mixing, agent-pick, one-generation-per-section |
| `backend/test_phase4.py` | Archetype thresholds, stat derivation, prompt injection, truthful fit-notes, cold start, cross-user isolation |
| `backend/test_phase5.py` | Hub routing, per-leg costs, direct-route path, missing origin, origin learning |
| `backend/test_phase6.py` | Citizenship-aware permits, multi-select activities, travel-day split |
| `api/test_proxy.mjs` | Auth gating, identity injection, spoofed-header rejection, **SSE arrives incrementally** |

```bash
cd backend && python test_graph.py && python test_sse.py && python test_phase3.py \
  && python test_phase4.py && python test_phase5.py && python test_phase6.py
cd api && node test_proxy.mjs
```

The proxy suite asserts on **timing**, not just content — a buffering proxy
relays every byte correctly while destroying the live-feedback UX, so
content-only assertions would pass on broken code.

---

## Project layout

```
TripPlnnerAgent/
├── docker-compose.yml            # Postgres 16 (host :5433)
├── backend/                      # Python agent service
│   ├── main.py                   #   FastAPI app, SSE endpoints, internal-key guard
│   ├── run.py                    #   dev entrypoint (selector loop policy)
│   ├── graph.py                  #   the LangGraph agent — nodes, edges, prompts
│   ├── state.py                  #   GraphState + channel reducers
│   ├── tools.py                  #   weather / hotels / vlogs / news / safety / transport
│   ├── memory.py                 #   long-term profile: stats, archetypes, fit-notes
│   ├── persistence.py            #   Postgres pool, checkpointer, thread + profile tables
│   └── test_*.py                 #   six test suites
├── api/                          # Express gateway
│   └── src/
│       ├── server.js  app.js     #   bootstrap + middleware
│       ├── config.js  db.js      #   env, pg pool, identity tables
│       ├── auth/                 #   tokens, requireAuth middleware
│       └── routes/               #   auth.js, trips.js (proxy)
└── frontend/                     # React + Vite
    └── src/
        ├── App.jsx  App.css      #   shell/router + design-token stylesheet
        ├── components/           #   TopNav, Dashboard, Planner, HitlCard,
        │                         #   ProgressRail, ProfilePage, AuthPage, Logo
        ├── store/                #   useAuthStore, useTripStore, useProfileStore, useThemeStore
        └── lib/                  #   api.js (fetch client), results.js (budget/day parsing)
```

---

## Deployment

**Frontend on Vercel, both backends on Render, Postgres on Neon.** The repo is
deploy-ready — `render.yaml` (blueprint for both services), `frontend/vercel.json`,
a pinned `backend/runtime.txt`, and production-aware cookies / DB SSL / host
binding are all in place.

See **[DEPLOY.md](./DEPLOY.md)** for the full ~20-minute step-by-step guide.

What flips automatically in production:
- Cookies → `SameSite=None; Secure` when `NODE_ENV=production` (frontend and API
  are on different domains).
- Python binds `0.0.0.0:$PORT` with reload off when `ENV=production`.
- Postgres SSL (`sslmode=require`) is forced on both services for Neon.

The one thing to get right by hand: `INTERNAL_API_KEY` must be the **same** value
on both Render services, and `CORS_ORIGIN` must exactly match your Vercel URL.
