# Day 27 — Caching, Input/Token Limits, Rate Limiting & Usage Logging

> **ALTA Builder 30 — Track B (Cost)**  
> **Deliverable:** Cache repeated requests, cap input size and tokens, add rate limiting, and log API usage per user (`GET /api/usage`).

## What Was Built

1. **Cost-Control Configuration (`server/config/env.js` & `server/.env.example`):**
   - `getCostControlConfig()` resolves bounded environment overrides for `MAX_CONTEXT_CHARS` (default `12,000`), `MAX_COMPLETION_TOKENS` (default `600`), `DAILY_TOKEN_LIMIT` (default `250,000`), `RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX_REQUESTS` (default `30` req/min), `AUTH_RATE_LIMIT_*`, and `CACHE_TTL_MS` / `CACHE_MAX_ENTRIES` (default 5 min TTL, 200 entries).
2. **Repeated-Request Response Cache (`server/services/cacheService.js`):**
   - User-scoped SHA-256 keys covering normalized question text, target `documentIds` (or inline content fingerprint), and retrieval/generation parameters.
   - Bounded LRU + TTL cache serving repeated REST (`POST /api/chat/ask`) and SSE (`POST /api/chat/ask/stream`) requests with `X-Cache: HIT`, `cached: true`, `totalTokens: 0`, and `savedTokens` tracking.
   - Automatically invalidates a user's cache whenever they upload or delete a document (`documentController.js`), or manually via `DELETE /api/usage/cache`.
3. **Input Size, Context & Token Caps (`server/utils/validation.js` & `server/services/ragPipelineService.js`):**
   - Rejects inline `text`, `pages`, or `documents` payloads exceeding `100,000` characters (`413 INPUT_TOO_LARGE`) and `maxTokens` exceeding `MAX_COMPLETION_TOKENS` (`400 TOKEN_LIMIT_EXCEEDED`).
   - `capRetrievedContext()` trims retrieved chunk context passed to the LLM to `MAX_CONTEXT_CHARS` on clean word boundaries (`guardrails.contextTruncated`).
   - Enforces per-user rolling 24-hour token budgets (`429 DAILY_TOKEN_QUOTA_EXCEEDED`) on uncached queries and document uploads while still allowing zero-token cache hits.
4. **Rate Limiting Middleware (`server/middlewares/rateLimitMiddleware.js`):**
   - User-scoped (when authenticated) and IP-scoped (for auth/public AI endpoints) window rate limiter returning `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, `Retry-After`, and `429 RATE_LIMIT_EXCEEDED`.
5. **Per-User Usage Logging & API (`server/models/UsageLog.js`, `server/services/usageLogService.js`, `server/routes/usageRoutes.js`):**
   - Logs every document upload, chat query, and cache hit per user (prompt, completion, embedding, total, and saved tokens, plus latency and cache status) in MongoDB `UsageLog` with an in-memory fallback when disconnected.
   - `GET /api/usage` returns the authenticated user's 24h quota status, cache hit rate, active limits, and recent usage log entries.
6. **Client Integration (`client/src/services/api.js`, `ResultDisplay.jsx`, `HistoryPage.jsx`):**
   - Displays `Cached · N tokens saved` badges and `Context capped` indicators on answers.
   - Adds a **Usage, Caching & Cost Controls** dashboard card on the History page with 24h usage, cache hit rate, active limits, cache clear button, and expandable recent usage logs.

## Verification Commands
```bash
# Server unit & integration tests (Node 24+)
cd server && npm test

# Client unit tests & Vite build
cd client && npm test
PATH="/Users/jainil.30/.local/node/bin:$PATH" npm run build
```
