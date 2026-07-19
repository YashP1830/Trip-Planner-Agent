# Trip Planner Agent

Three services: a React + Zustand frontend, an Express gateway that owns
authentication, and a LangGraph + FastAPI agent service with Postgres-backed
thread memory.

```
Browser  ──httpOnly cookie──▶  Express :4000  ──X-Internal-Key──▶  Python :8000
                               (auth, proxy)                       (agent, localhost only)
                                      │                                   │
                                      └──────────  Postgres :5433  ───────┘
                                        users, refresh_tokens │ threads, checkpoints
```

The browser never reaches Python directly. Express verifies the JWT, then
forwards the request with the caller's `user_id` attached.

## Running it

Four terminals (or run the first three detached).

```bash
# 1. Postgres
docker compose up -d

# 2. Python agent service
cd backend
venv\Scripts\activate            # Windows
pip install -r requirements.txt
python run.py                    # NOT `uvicorn main:app` — see below

# 3. Express gateway
cd api
npm install
npm run dev

# 4. Frontend
cd frontend
npm install
npm run dev
```

Check everything is wired up: <http://localhost:4000/api/health> should return
`{"ok":true,"service":"express-gateway","python":"up"}`. If `python` reads
`down`, step 2 isn't running.

`INTERNAL_API_KEY` must be **identical** in `backend/.env` and `api/.env`.
A mismatch gives 401s on every trip request while auth itself works fine.

Requires **Python 3.11+** — LangGraph's `interrupt()` needs
`asyncio.create_task(context=...)`, which does not exist on 3.10. `main.py`
fails fast with a clear message if you run it on anything older.

**Start the backend with `python run.py`, not `uvicorn main:app --reload`.**
psycopg's async connections use `loop.add_reader()`, which Windows' default
ProactorEventLoop doesn't implement for sockets. `run.py` switches to the
selector policy before the loop is created; launching uvicorn directly means the
loop already exists by the time your app is imported, so nothing can fix it from
inside. On Linux/macOS either command works.

> Rotate the LLM API key. It was previously hardcoded in `graph.py` and is now
> in `backend/.env`, which `.gitignore` excludes going forward — but it has
> already been exposed.

## How persistence works

`AsyncPostgresSaver` checkpoints the full `GraphState` after every superstep,
keyed by `thread_id`. That gives three things:

- **Short-term / thread-scoped memory.** The `messages` channel accumulates every
  user answer and agent reply for that thread. Reload the thread, get the
  conversation back. Threads never see each other's memory.
- **Durable HITL.** A graph parked on an `interrupt()` stays parked across a
  server restart. Resume works days later.
- **History.** A `trip_threads` table indexes threads so the sidebar can list
  them; `GET /api/threads/:id` rehydrates one straight from its checkpoint.

### API

All routes are served by Express on `:4000`. Everything under "Trips" requires
a session and is proxied to Python.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/auth/register` | Create account, sets session cookies |
| POST | `/api/auth/login` | Sign in |
| POST | `/api/auth/refresh` | Rotate tokens |
| POST | `/api/auth/logout` | Revoke refresh token, clear cookies |
| GET | `/api/auth/me` | Current user (used to restore a session) |
| GET | `/api/profile` | Your travel profile (stats + narrative) |
| PATCH | `/api/profile` | Update name / country / age |
| DELETE | `/api/profile/learned` | Forget inferred behaviour, keep personal details |
| GET | `/api/profile/history` | Your completed trip history |
| POST | `/api/trip/start` | Begin a trip → SSE stream |
| POST | `/api/trip/continue` | Answer a HITL prompt → SSE stream |
| GET | `/api/threads` | List **your** past trips |
| GET | `/api/threads/:id` | Rehydrate one of your threads |
| DELETE | `/api/threads/:id` | Delete thread + its checkpoints |
| GET | `/api/health` | Liveness for both services |

SSE events: `node`, `token`, `interrupt`, `error`, `state`.

## Planning flow

```
router → [terrain?] → [region?] → feasibility → budget
       → route analysis (how does the origin actually connect?)
       → research (unattended: weather, safety, news, media)
       → transport   ─┐
       → accommodation │  each: generate options → PAUSE for your choice
       → food          │
       → activities   ─┘
       → itinerary (built from your four choices)
```

Up to seven human checkpoints per trip. Every option card shows a label,
description, cost and tier, and every prompt offers **"Let the agent choose for
me"** so you can delegate any individual decision without abandoning control of
the rest.

**Time of year** is collected as a month + year and threaded everywhere it
matters: hotel check-in dates, vlog search queries, seasonal safety advisories,
every option-generation prompt, and the final itinerary.

**Custom budget works differently now.** It used to generate three complete
itineraries and ask you to pick one. Instead, each section offers one Low, one
Mid and one High option, and you mix them — splurge on the hotel, economise on
food. One itinerary, composed from your actual choices. The old three-column
comparison matrix is gone, along with the `custom_tiers` state key.

### Two nodes per section, not one

Each section is a `*_options` node followed by a `*_choose` node. This is
deliberate: a node that calls `interrupt()` re-executes from the top when
resumed, because `interrupt()` raises and nothing the node did gets committed.
Generating options in the same node as the pause therefore ran the LLM **twice
per section** — once to build the options, again on resume, throwing the second
set away. Four sections meant four wasted calls per trip, and the regenerated
options could differ from the ones you were looking at. Splitting them means the
generator's output is checkpointed, and only the pause replays.

## Origin & multi-leg journeys (phase 5)

Every trip starts somewhere. The origin is asked fresh each time — it genuinely
changes — but suggested from history, ranked by how often you've actually used
each one, so your home city is normally the first chip.

**`route_analysis` runs before transport options are generated**, and that order
matters. Asked to invent transport options cold, a model will happily offer a
"direct flight Jaipur → Paris" for a route with no such service. Establishing
connectivity as its own structured step means the option generator is told the
real shape of the journey and prices the legs that actually exist.

When there's no direct service, each option becomes a complete door-to-door
journey with every hop itemised:

```
Train to Delhi + flight                        Total $430
  Jaipur → Delhi    Train     $30    5h
  Delhi  → Paris    Flight   $400    9h
```

The origin→hub leg is a real cost and a real chunk of travel time, so it gets
its own row in the option card, its own line in the itinerary's budget summary,
and Day 1 of the plan accounts for it rather than treating it as a footnote.

**Failure mode chosen deliberately:** if the connectivity call fails, it falls
back to assuming a direct service. That degrades to the old single-leg behaviour
instead of inventing a hub that may not exist.

Origins feed long-term memory: `home_origin` is the most-used one, and it's
injected into prompts as "usually departs from Jaipur (likely their home city)".

## Long-term memory (phase 4)

Distinct from the thread-scoped memory above, which dies with its thread. This
is per-**user** and accumulates across every trip they finish.

Two halves, deliberately:

- **Deterministic stats** — tier tallies, favourite transport modes, average
  trip length and party size, destinations, months. Computed by counting rows
  in `trip_history`. Cannot drift, cannot hallucinate, and can be shown to the
  user as numbers they can verify.
- **An LLM narrative** — 2–3 sentences on travel style, capturing what counters
  can't ("prefers slow, culture-heavy trips over sightseeing marathons").

Counters alone are too blunt to personalise well; a pure LLM summary rewritten
each trip drifts and invents preferences. Both together keeps the facts honest
and the colour useful.

### How it's used

- The agent greets you by name — `Welcome back, Yash` for a returning traveller,
  `Hi Ana` for a first-timer with a name but no history, nothing at all if it
  doesn't know you.
- Option generation is biased toward your habits and ordered best-match-first,
  so "let the agent choose" picks the option closest to your established style.
- Each option card carries a **fit note** — "Matches your usual budget-conscious
  travel style", "A step up from your usual choices". These are computed from
  your own tier history, **never generated**: a note is a factual claim about
  the user, so it must not be something a model made up.
- The itinerary can reference past trips ("a slower pace than your Kyoto trip"),
  and is explicitly instructed never to invent travel you haven't done.

### Guardrails

- **60% threshold for an archetype.** Anything more evenly spread is labelled
  *flexible* rather than forcing a category onto someone who genuinely mixes.
  Guessing a strong preference from weak evidence produces confidently wrong
  suggestions, which is worse than staying neutral.
- **Flexible travellers get no fit notes at all** — silence beats a false claim.
- **Updates only on completed trips.** An abandoned run is a weak signal; the
  user never committed to those choices.
- **Stats are recomputed, never incremented**, so they can't drift out of sync
  with `trip_history` — and that's what makes reset-and-rebuild possible.
- **Memory failures are swallowed.** Failing to learn from a trip must never
  break delivery of the trip the user just waited for.
- **Reset keeps the person, forgets the inference.** Name, country and age
  survive; stats, narrative and history are wiped.

### Tables

| Table | Owner | Contents |
| --- | --- | --- |
| `traveler_profiles` | Python | name, country, age (user-owned) + stats, narrative (inferred) |
| `trip_history` | Python | append-only completed trips, unique on `thread_id` |

The `ON CONFLICT (thread_id) DO NOTHING` on `trip_history` matters: reopening a
finished thread re-runs the completion path, and without it the same trip would
be counted repeatedly and skew every statistic.

## Authentication design

- **Passwords** are bcrypt-hashed at 12 rounds. Login always runs a comparison,
  even for unknown emails, so response timing doesn't reveal who is registered.
- **Access tokens** are short-lived (15 min) JWTs in an httpOnly cookie —
  unreadable from JavaScript, so XSS can't exfiltrate them.
- **Refresh tokens** are stored **hashed** and are single-use. Each refresh
  rotates them. Replaying an already-revoked token is treated as theft and
  revokes every session for that user.
- **Ownership** is enforced in the SQL `WHERE` clause, not as a separate check,
  so no code path can forget it. Requesting someone else's thread returns 404
  rather than 403 — it doesn't confirm the thread exists.
- **Python trusts the `X-User-Id` header**, which is only safe because it binds
  to `127.0.0.1` and requires a shared secret no browser holds. Express sets
  that header from the verified JWT; a client-supplied one is ignored.

### Phase 2 notes

- `trip_threads` gained a `NOT NULL user_id`. Pre-auth rows had no owner and
  were dropped by a one-time guarded migration in `persistence.py`.
- The frontend uses `bcryptjs` rather than `bcrypt` — the native package needs
  Visual Studio Build Tools on Windows.
- Concurrent 401s coalesce into a **single** refresh. Without that, parallel
  requests each rotate the token, the losers present a revoked one, and the
  theft-detection logic signs the user out for simply loading a page.

## Bugs fixed

### Backend

1. **`res.is_possible` did not exist** (`graph.py`) — the schema field is
   `possible`. Every single run crashed with `AttributeError` at the feasibility
   node. Nothing could ever complete.
2. **HITL never actually paused.** `hitl_region_node` / `hitl_terrain_node` just
   set `current_step` and fell straight through to the next node. There was no
   `interrupt()` and no `interrupt_before`, so the user was never asked
   anything. Rewritten around native `interrupt()`.
3. **`/continue` restarted the graph from START.** It passed a whole state dict
   as graph input, so the router re-ran and re-asked the same question — an
   infinite loop for region/terrain inputs. Now uses `Command(resume=...)`.
4. **`/continue` mutated state that was never saved.** It edited a local dict and
   never called `update_state`, so the edits only survived by accident.
5. **`END` was used as a pause.** Ending the run to wait for a human is not the
   same as pausing it, and it conflated "done" with "waiting".
6. **Tavily results were iterated wrong.** `TavilySearch` returns
   `{"results": [...]}`, not a list. Iterating the dict yielded string keys, so
   `res.get("content")` raised `AttributeError` — swallowed by a broad `except`,
   which meant safety and transport data silently fell back to canned text
   **100% of the time**. It looked like it worked.
7. **Live API key hardcoded in `graph.py`.** Moved to `.env`; needs rotating.
8. **`trip_possible` compared case-sensitively** to `"no"`. Models return
   `"No"`, `"NO"`, `"no."` — the abort path frequently missed.
9. **Uninitialised state keys.** `custom_tiers`, `destination_iata`,
   `origin_iata` were read but never seeded, risking `KeyError`.
10. **Seven blocking HTTP calls ran sequentially on the event loop**, stalling
    every other request for the duration. Now `asyncio.to_thread` + `gather`.
11. **`requirements.txt` was missing half the real dependencies**
    (`langchain-tavily`, `google-search-results`, `pyowm`, `requests`) and listed
    two that are never imported.
12. **Structured-output calls had no fallback** — one unsupported gateway
    response took the whole graph down.
13. **Sync HITL nodes are incompatible with async streaming.** `interrupt()`
    reads a contextvar that does not propagate into LangGraph's thread pool.
    All nodes are now async. *(Found by the test suite, not by reading.)*

### Frontend

14. **The Agent Trace rail never lit up.** `NODE_ID_MAP` was an empty dict, so
    every node name fell through unmapped, `activeIndex` stayed `-1`, and all
    eight steps rendered permanently greyed out.
15. **The setup form reappeared mid-run.** `loading` was set to `false` in a
    separate update from `isStreaming: true`, leaving a render frame where both
    were false and `graphState` was still null.
16. **`streamingText` was accumulated but never rendered** anywhere. Now shown
    live under the active step.
17. **Multi-line SSE frames were truncated** — the parser read only the first
    `data:` line per frame.
18. **`flexDirection: column` in `App.css`** — JSX camelCase is invalid CSS, so
    the browser dropped it and the setup form laid out in a row.
19. **13 classes had no styles at all**, including `.tp-error` and the whole
    `.tp-abort-card`: the error banner and the "trip rejected" card rendered as
    bare unstyled markup.
20. **YouTube regex missed `/shorts/` URLs** and required an exact 11-char match
    in a fragile way.
21. **No thread persistence.** A refresh discarded an in-progress trip entirely.

## Tests

| Suite | Checks | Covers |
| --- | --- | --- |
| `backend/test_graph.py` | 30 | Routing paths, terrain→region→place cascade, abort path, thread memory isolation, resume never re-runs the router |
| `backend/test_sse.py` | 25 | Real graph → real SSE emitter → a port of the frontend's parser; every field the UI reads |
| `backend/test_phase3.py` | 44 | Four-stage selection HITL, time-of-year propagation, Custom tier-mixing, agent-pick, malformed resume values, one-generation-per-section |
| `backend/test_phase4.py` | 49 | Archetype thresholds, stat derivation, prompt injection, truthful fit notes, cold start, cross-user isolation |
| `backend/test_phase5.py` | 37 | Hub routing, per-leg costs, direct-route path, missing origin, origin learning, thread isolation |
| `api/test_proxy.mjs` | 20 | Auth gating, identity injection, spoofed-header rejection, **SSE arrives incrementally** |

```bash
cd backend && python test_graph.py && python test_sse.py && python test_phase3.py && python test_phase4.py && python test_phase5.py
cd api && node test_proxy.mjs
```

All suites stub the LLM, the tools and the upstream service, so they need no API
keys, no network and no database. The proxy suite asserts on *timing*, not just
content — a buffering proxy relays every byte correctly while destroying the
live-feedback UX, so content-only assertions would pass on broken code.

Both suites stub the LLM and tools, so they need no API keys and no network.
On Python 3.10 they install a shim that emulates 3.11's context propagation;
production code is untouched by it.
#   T r i p - P l a n n e r - A g e n t 
 
 