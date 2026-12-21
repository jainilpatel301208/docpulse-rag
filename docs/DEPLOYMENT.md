# DocPulse Production Deployment Guide (Free Hosting)

> **ALTA Builder 30 — Track B (Day 29: Deploy & Security Basics)**  
> This guide covers deploying **MongoDB Atlas (Database)**, **Render (Node 24+ Backend API + RAG Pipeline)**, and **Vercel (React + Vite Frontend)** with strict server-side secret management, CORS allowlisting, and cross-device verification.

---

## 1. Secret & Repository Hygiene Check

Before deploying, verify that zero `.env` files, API keys, or database credentials exist in tracked git files:

```bash
cd server
npm run check:secrets
```

Security guarantees built into DocPulse:
- `LLM_API_KEY`, `MONGODB_URI`, and `JWT_SECRET` live **strictly on the server** (never prefixed with `VITE_` and never logged or returned in API/health responses).
- `validateProductionEnv()` fails fast on boot when `NODE_ENV=production` if `MONGODB_URI` or `JWT_SECRET` is missing, shorter than 16 characters, or still using a `.env.example` placeholder.
- `/api/ai/*` diagnostic endpoints automatically require a valid Bearer JWT in production (`NODE_ENV=production`) so anonymous visitors cannot consume your LLM/embedding credits.
- `securityHeaders` disables `X-Powered-By` and enforces `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, and `Strict-Transport-Security` (over HTTPS).
- `errorHandler` hides internal 5xx error messages and stack traces in production.

---

## 2. Database — MongoDB Atlas (Free M0 Tier)

1. Create a free cluster at [MongoDB Atlas](https://www.mongodb.com/atlas).
2. Create a database user with a strong password under **Database Access**.
3. Under **Network Access**, allow access from anywhere (`0.0.0.0/0`) so Render's dynamic outbound IPs can connect.
4. Copy your connection string:
   ```text
   mongodb+srv://<username>:<password>@<cluster>.mongodb.net/docpulse?retryWrites=true&w=majority
   ```

---

## 3. Backend — Render Web Service (Free Tier)

The repository includes [render.yaml](../render.yaml) configured for `server/` with `NODE_VERSION=24.22.0` (and `engines.node >= 22.0.0` in [server/package.json](../server/package.json) so `unpdf` PDF extraction runs cleanly).

1. In [Render](https://render.com), click **New + → Blueprint** (or **Web Service**) and connect this GitHub repository.
2. If creating manually:
   - **Root Directory:** `server`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
3. Set these **Environment Variables** in the Render dashboard:
   - `NODE_ENV` = `production`
   - `NODE_VERSION` = `24.22.0`
   - `MONGODB_URI` = your MongoDB Atlas URI from Step 2
   - `JWT_SECRET` = a strong random secret (Render can auto-generate via `render.yaml`)
   - `JWT_EXPIRES_IN` = `7d`
   - `LLM_PROVIDER` = `gemini` (or `openai` / `groq` / `openrouter`)
   - `LLM_API_KEY` = your provider API key
   - `CLIENT_URL` = your deployed Vercel URL(s), comma-separated without trailing slashes (supports `*` wildcards for Vercel previews, e.g. `https://docpulse-rag.vercel.app,https://docpulse-rag-*-<vercel-user>.vercel.app`)
4. Deploy and verify `https://<your-render-service>.onrender.com/health` returns:
   - `"status": "OK"`
   - `"database": { "connected": true, "status": "connected" }`
   - `"llm": { "configured": true, ... }` (never exposes the key)

---

## 4. Frontend — Vercel (Free Hobby Tier)

The repository includes [client/vercel.json](../client/vercel.json) (SPA rewrites + security headers) and [client/public/_redirects](../client/public/_redirects) (for Netlify / Render Static Sites).

1. In [Vercel](https://vercel.com), click **Add New → Project** and import this repository.
2. Set **Root Directory** to `client` (Framework Preset: **Vite**).
3. Add the **Environment Variable** for **both Production and Preview** environments:
   - `VITE_API_URL` = `https://<your-render-service>.onrender.com` (no trailing slash)
4. Deploy (or **Redeploy** after setting `VITE_API_URL` so Vite bakes the production URL into `dist/`).
5. Copy the live Vercel **Production** URL (e.g. `https://docpulse-rag.vercel.app`) into `CLIENT_URL` in Render and redeploy the backend so CORS (`exposedHeaders: X-Cache, X-RateLimit-*`) accepts requests from your live frontend.
6. In Vercel **Project Settings → Deployment Protection**, ensure **Vercel Authentication** is disabled on the Production URL so others can open the live link without a Vercel login wall.

---

## 5. Cross-Device Live Smoke Test Checklist

Test the deployed **Production** URL from a second device (e.g. mobile phone on cellular data or an incognito browser on another machine):

1. Open the live Vercel URL and confirm the Sign Up / Login page renders cleanly on mobile & desktop.
2. Register a brand-new user account (`POST /api/auth/signup`) and verify redirect to the Workspace.
3. Upload a `.pdf` or `.md`/`.txt` document (`POST /api/documents/upload`) and confirm page/chunk counts appear in the Document Library.
4. Ask a grounded question (`POST /api/chat/ask/stream`) and verify progressive SSE streaming + page/chunk citations appear.
5. Ask an unrelated out-of-scope question and verify DocPulse abstains safely instead of hallucinating.
6. Open **History & Usage**, refresh the browser tab (`F5` — verifying `vercel.json` SPA rewrite), confirm persisted turns load, and inspect token/cache usage metrics (`GET /api/usage`).
