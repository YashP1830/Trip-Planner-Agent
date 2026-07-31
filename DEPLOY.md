# Deployment guide

Deploy tripcraft across three free services:

| Piece | Host | Why |
| --- | --- | --- |
| Frontend (React/Vite) | **Vercel** | static files, perfect fit |
| Express gateway | **Render** (Web Service) | always-on, streams SSE |
| Python agent | **Render** (Web Service) | always-on, long agent runs |
| PostgreSQL | **Neon** | free serverless Postgres |

The code is already deploy-ready — this repo ships a `render.yaml` blueprint,
`vercel.json`, a pinned Python version, and production-aware cookie/DB/host
handling. You only need to click through the dashboards and paste a few values.

Total time: ~20 minutes. You'll need the repo pushed to GitHub first.

---

## What's already wired for production

- **Cookies** flip to `SameSite=None; Secure` when `NODE_ENV=production` (required
  because the Vercel frontend and Render API are on different domains).
- **Python** binds `0.0.0.0:$PORT` and disables reload when `ENV=production`.
- **Postgres SSL** turns on automatically for Neon (both services).
- **`render.yaml`** creates both backend services and auto-generates the JWT secrets.

---

## Step 1 — Database on Neon (~3 min)

1. Go to <https://neon.tech> → sign up → **Create project** (pick a region near you).
2. On the project dashboard, copy the **connection string**. It looks like:
   ```
   postgresql://user:pass@ep-xxx-xxx.<region>.aws.neon.tech/neondb?sslmode=require
   ```
3. Keep it handy — both backend services use this same string.

Nothing to create manually: the app builds all its tables on first startup.

---

## Step 2 — Backends on Render (~8 min)

1. Push this repo to GitHub if you haven't.
2. Go to <https://render.com> → sign up → **New → Blueprint**.
3. Connect the repo. Render detects `render.yaml` and shows two services:
   `tripcraft-agent` (Python) and `tripcraft-api` (Express).
4. It will prompt for the env vars marked "sync: false". Fill them in:

   **On `tripcraft-agent` (Python):**
   - `POSTGRES_URI` → the Neon string from Step 1
   - `INTERNAL_API_KEY` → generate one: `python -c "import secrets;print(secrets.token_hex(32))"` — **copy it, you'll paste the same value on the API service**
   - `OPENAI_API_KEY`, `TAVILY_API_KEY`, `SERPAPI_API_KEY`,
     `OPENWEATHERMAP_API_KEY`, `UNSPLASH_ACCESS_KEY` → your keys (tools degrade
     gracefully if you skip the optional ones; only the LLM key really matters)

   **On `tripcraft-api` (Express):**
   - `DATABASE_URL` → the **same** Neon string
   - `INTERNAL_API_KEY` → the **same** value you used on the agent
   - `PYTHON_BASE_URL` → leave blank for now (set in Step 3)
   - `CORS_ORIGIN` → leave blank for now (set in Step 4)
   - `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` → Render generates these; leave them.

5. Click **Apply**. Both services build and deploy. Free instances take a minute.

---

## Step 3 — Point Express at the Python service (~2 min)

1. Open the **`tripcraft-agent`** service in Render and copy its URL, e.g.
   `https://tripcraft-agent.onrender.com`.
2. Open **`tripcraft-api`** → **Environment** → set:
   ```
   PYTHON_BASE_URL = https://tripcraft-agent.onrender.com
   ```
3. Save. Render redeploys the API automatically.

Check the agent is alive: visit `https://tripcraft-agent.onrender.com/api/health`
— it should return `{"ok": true}`.

---

## Step 4 — Frontend on Vercel (~5 min)

1. Go to <https://vercel.com> → **Add New → Project** → import the repo.
2. Set **Root Directory** to `frontend`. Vercel auto-detects Vite (build
   `npm run build`, output `dist` — already in `vercel.json`).
3. Under **Environment Variables**, add:
   ```
   VITE_API_BASE = https://tripcraft-api.onrender.com
   ```
   (your API URL from Step 2 — no trailing slash). This must be set **before**
   the build, because Vite bakes it in.
4. Click **Deploy**. Copy the resulting URL, e.g. `https://tripcraft.vercel.app`.

---

## Step 5 — Close the CORS loop (~1 min)

1. Back on Render → **`tripcraft-api`** → **Environment** → set:
   ```
   CORS_ORIGIN = https://tripcraft.vercel.app
   ```
   (your exact Vercel URL). Save; the API redeploys.

Done. Open the Vercel URL, register an account, and plan a trip.

---

## Verifying it works

- `https://tripcraft-api.onrender.com/api/health` →
  `{"ok":true,"service":"express-gateway","python":"up"}`. If `python` is
  `down`, `PYTHON_BASE_URL` is wrong or the agent is still waking up.
- Register on the frontend. If login "works but nothing loads", it's almost
  always `CORS_ORIGIN` not exactly matching the Vercel URL, or `NODE_ENV` not
  being `production` (so cookies stayed `SameSite=Lax`). `render.yaml` sets
  `NODE_ENV=production`, so check `CORS_ORIGIN` first.

---

## Two things to expect on the free tier

- **Cold starts.** Render free services sleep after ~15 min idle and take
  30–60s to wake. The first request after a nap (login, or the first trip) will
  be slow, then snappy. Upgrading either service to a paid instance removes this.
- **Vercel preview deploys** get their own URLs. Cookies won't flow to a preview
  URL unless you also add it to `CORS_ORIGIN` (comma-separated). For a single
  production URL you can ignore this.

---

## Updating after deploy

Push to your GitHub branch — Render and Vercel both auto-deploy on push. No
manual steps unless you change env vars.
