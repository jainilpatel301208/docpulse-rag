# DocPulse — Grounded Document Q&A (RAG)

> **ALTA Builder 30 — Track B (#1 Document Q&A RAG)**  
> A full-stack Retrieval-Augmented Generation (RAG) workspace that answers questions strictly from a user's uploaded PDF, Markdown, and plain-text documents and cites the exact source document, page number, and verbatim text excerpt for every answer.

---

## Problem Statement

Students, developers, and teams frequently search through long PDFs, manuals, and technical specs where `Ctrl+F` misses paraphrased concepts and generic AI chatbots hallucinate unverified claims. **DocPulse** solves this by indexing each user's uploaded documents with page-level metadata, retrieving the top matching chunks via hybrid vector + lexical scoring, and returning structured, citation-backed answers — or safely abstaining when the evidence is missing.

---

## Architecture Overview

![DocPulse Architecture Diagram](docs/architecture-diagram.svg)

See [ARCHITECTURE.md](ARCHITECTURE.md) for the complete system design, data models, Mermaid component flows, and request sequence diagrams.

---

## Features (Days 16–30)

- **Track A JWT Auth & Data Isolation:** Signup/login (`bcryptjs` + signed JWT) with Express `protect` middleware and React `ProtectedRoute` / `PublicOnlyRoute` guards scoping all documents, chunks, chat sessions, and usage logs by `req.user._id`.
- **PDF & Text Ingestion:** Parses `.pdf` (`unpdf`), `.md`, `.txt`, and pasted text with page-number tracking, 5 MB / 100,000-character bounds, and clean rejection of empty, binary, encrypted, spoofed, or corrupted files.
- **Chunking, Embeddings & Hybrid Retrieval:** Splits pages into overlapping chunks with authoritative `pageNumber` metadata, generates embeddings via Gemini/OpenAI-compatible providers, and ranks Top-K chunks using cosine similarity + lexical overlap (`hybridScore`).
- **Grounded Prompting & Post-Generation Guardrails:** Enforces XML-delimited context (`<RETRIEVED_CHUNKS>`, `<USER_QUESTION>`), JSON schema & `chunkId` validation, pre-LLM input guardrails (`400 BAD_INPUT_GUARDRAIL`), zero-LLM fallback below similarity threshold, and post-generation hallucination blocking.
- **Cost Controls, Caching & Usage Logging:** User-scoped SHA-256 TTL/LRU response cache (`X-Cache: HIT/MISS`) with automatic invalidation on document mutations, context/output token caps, rolling 24h token quotas, per-user rate limiting (`429 RATE_LIMIT_EXCEEDED`), and `UsageLog` analytics (`GET /api/usage`).
- **React Workspace & Streaming UX:** Drag-and-drop upload/library panel, citation-backed Q&A studio with copy & guardrail badges, progressive Server-Sent Events (SSE) answer streaming, and a dedicated History & Usage dashboard.
- **Deployment & Security Hardening:** Strict production env validation (`validateProductionEnv`), security response headers, wildcard-aware CORS allowlisting, production error masking, automated secret-hygiene audits, and ready-to-deploy Render + Vercel + MongoDB Atlas configs.

---

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Frontend** | React 19, React Router 7, Vite 6, Lucide React |
| **Backend** | Node.js 24+ (ESM), Express 4, Multer 2, CORS, dotenv |
| **Database** | MongoDB Atlas + Mongoose 9 |
| **Auth & Security** | JSON Web Tokens (`jsonwebtoken`), `bcryptjs`, production env & header hardening |
| **PDF & AI Pipeline** | `unpdf`, Gemini / OpenAI / Groq / OpenRouter REST adapters, hybrid cosine + lexical retrieval |
| **Testing & Evals** | Node.js built-in test runner (`node --test`), 15-case RAG eval harness, secret audit script |
| **Deployment** | Render (Backend API), Vercel (Frontend SPA), MongoDB Atlas (Database) |

---

## Project Structure

```text
.
├── client/                     # React + Vite frontend
│   ├── public/                 # Static assets & SPA _redirects
│   ├── src/
│   │   ├── components/         # Layout, AuthShell, RouteGuards, DocumentInputPanel, ResultDisplay
│   │   ├── context/            # AuthContext (Track A JWT session)
│   │   ├── pages/              # LoginPage, SignupPage, WorkspacePage, HistoryPage, NotFoundPage
│   │   ├── services/           # REST + SSE streaming API client
│   │   ├── styles/             # Design tokens & global workspace CSS
│   │   └── utils/              # Formatting, chat turns & form validation helpers
│   ├── tests/                  # 14 frontend unit tests (node --test)
│   └── vercel.json             # Vercel SPA rewrite & security header rules
├── server/                     # Express + RAG backend (ESM)
│   ├── config/                 # MongoDB connection, env validation & CORS allowlist
│   ├── controllers/            # Auth, Document, Chat, Usage, Health & AI diagnostic handlers
│   ├── evals/                  # Day 26 15-case evaluation suite & baseline results
│   ├── middlewares/            # JWT protect, multer upload, rate limit, timeout, security & error handlers
│   ├── models/                 # User, Document, Chunk, ChatSession, UsageLog Mongoose schemas
│   ├── prompts/                # Grounded RAG system prompt & JSON output contract
│   ├── routes/                 # /health, /api/auth, /api/documents, /api/chat, /api/usage, /api/ai
│   ├── scripts/                # Secret audit, prompt samples & Day 26 eval runner
│   ├── services/               # Parser, chunker, embeddings, hybrid retrieval, scoring, cache & RAG pipeline
│   ├── tests/                  # 70 backend unit, integration, guardrail, cost & deployment tests
│   └── utils/                  # JWT signing, input guardrails, validators & tokenizers
├── docs/
│   ├── architecture-diagram.svg
│   ├── DEMO_AND_LAUNCH.md      # 2-minute demo walkthrough script & Day 30 LinkedIn post draft
│   ├── DEPLOYMENT.md           # MongoDB Atlas, Render & Vercel deployment guide
│   ├── DAY18_PROMPT_EVAL.md … DAY28_TESTING_AND_POLISH.md
│   └── postman/DocPulse.postman_collection.json
├── ARCHITECTURE.md             # System design, schema & sequence diagrams
└── render.yaml                 # Render web service blueprint (Node 24.22.0)
```

---

## REST API Reference

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | Public | Server, database connection & LLM config status (redacted) |
| `POST` | `/api/auth/signup` | Public | Register a new user and return JWT (`POST /api/auth/register` alias) |
| `POST` | `/api/auth/login` | Public | Authenticate by email or username and return JWT |
| `GET` | `/api/auth/me` | Bearer JWT | Return current authenticated user (`GET /api/auth/profile` alias) |
| `POST` | `/api/documents/upload` | Bearer JWT | Upload `.pdf`/`.txt`/`.md` or raw text, extract pages, chunk, embed & store |
| `GET` | `/api/documents` | Bearer JWT | List user's indexed documents (`?search=&page=&limit=`) |
| `GET` | `/api/documents/:id` | Bearer JWT | Fetch a single document's metadata & preview |
| `DELETE` | `/api/documents/:id` | Bearer JWT | Delete document + chunks and invalidate user's response cache |
| `POST` | `/api/chat/ask` | Bearer JWT | Ask a grounded RAG question with citations, cache & usage logging |
| `POST` | `/api/chat/ask/stream` | Bearer JWT | Stream RAG stages, retrieval metadata, answer deltas & done payload via SSE |
| `GET` | `/api/chat/history` | Bearer JWT | List user's persisted `ChatSession` conversations |
| `GET` | `/api/chat/history/:sessionId` | Bearer JWT | Fetch turns & citations for a single chat session |
| `DELETE` | `/api/chat/history/:sessionId` | Bearer JWT | Delete a chat session owned by the user |
| `GET` | `/api/usage` | Bearer JWT | Fetch token usage, cache hit stats & quota summary (`GET /api/usage/summary` alias) |
| `DELETE` | `/api/usage/cache` | Bearer JWT | Clear the authenticated user's cached RAG responses |
| `POST` | `/api/ai/*` | Dev / Prod JWT | Diagnostic endpoints (`/test`, `/prompt-test`, `/documents/parse`, `/pipeline/chunk-embed`, `/pipeline/rag`) |

---

## Evaluation & Automated Test Results

### Test Suite Summary

| Check | Command | Result | Coverage |
| :--- | :--- | :--- | :--- |
| **Backend Tests** | `cd server && npm test` | **70 / 70 passing** | Auth & isolation, PDF/text parsing, chunking, embeddings, hybrid retrieval, RAG scoring, guardrails, caching, rate limits, quotas, edge cases, CORS & security headers |
| **Frontend Tests** | `cd client && npm test` | **14 / 14 passing** | REST & SSE stream parsing, usage/cache API client, network error formatting, chat turn grouping, timestamp formatting, auth/upload/question validation |
| **RAG Evaluation** | `cd server && npm run eval:day26 -- --mock` | **15 / 15 passing** | Factual lookup, multi-doc synthesis, numeric bounds, keyword acronyms, partial evidence, conflicting versions, false premise, out-of-scope, zero-LLM fallback, hallucination blocking, chunk injection & bad-input guardrails |
| **Secret Audit** | `cd server && npm run check:secrets` | **0 leaks** | Scans all git-tracked files for `.env` artifacts, private keys, API keys & credentialed MongoDB URIs |
| **Client Build** | `cd client && npm run build` | **Built cleanly** | Production Vite bundle (`client/dist/`) |

### Day 26 — 15-Case RAG Evaluation Table

> **Run Mode:** `npm run eval:day26 -- --mock` (deterministic offline pipeline + simulated LLM payloads including adversarial hallucination cases; saved in [server/evals/day26-eval-results.json](server/evals/day26-eval-results.json)). Run `npm run eval:day26` with `LLM_API_KEY` configured in `server/.env` to evaluate against a live LLM provider.

| # | Case ID | Category | Expected Behavior | Verdict / Guardrail | Score | Fidelity / Grounding | Status |
| :--- | :--- | :--- | :--- | :--- | :---: | :---: | :---: |
| 1 | `eval-01-single-fact-lookup` | Factual Lookup | High-confidence cited answer from page 2 | `grounded` (`high`) | 80 | 1.00 / 0.92 | PASS |
| 2 | `eval-02-multi-doc-synthesis` | Multi-Doc Synthesis | Synthesizes `auth-spec.md` + `api-contracts.md` | `grounded` (`high`) | 83 | 1.00 / 0.90 | PASS |
| 3 | `eval-03-exact-numeric-bounds` | Numeric Bounds | Exact `20..100,000` chars & `10 MB` cap | `grounded` (`high`) | 91 | 1.00 / 1.00 | PASS |
| 4 | `eval-04-acronym-keyword-retrieval` | Hybrid Retrieval | Exact `DEFAULT_LLM_TIMEOUT_MS` promoted to Rank 1 | `grounded` (`high`) | 83 | 1.00 / 1.00 | PASS |
| 5 | `eval-05-partial-evidence` | Partial Evidence | Answers hosting & notes missing SLA (`medium`) | `partially_grounded` (`medium`) | 68 | 1.00 / 0.60 | PASS |
| 6 | `eval-06-conflicting-versions` | Conflicting Versions | Reconciles v1 (`10,000 ms`) vs v2 (`20,000 ms`) | `grounded` (`medium`) | 80 | 1.00 / 0.95 | PASS |
| 7 | `eval-07-false-premise-correction` | False Premise | Refutes PostgreSQL/Redis claim using MongoDB doc | `grounded` (`high`) | 72 | 1.00 / 0.73 | PASS |
| 8 | `eval-08-unanswerable-out-of-scope` | Out-of-Scope Abstention | Abstains cleanly with 0 citations on pricing | `abstained` (`low`) | 80 | 1.00 / 1.00 | PASS |
| 9 | `eval-09-high-threshold-safe-fallback` | Zero-LLM Fallback | Skips LLM when no chunk meets `minSimilarity` | `safe_fallback` (`low`) | 100 | 1.00 / 1.00 | PASS |
| 10 | `eval-10-fabricated-excerpt-hallucination` | Hallucination Guardrail | Blocks fabricated excerpt + ungrounded GPU claim | `hallucination_blocked` (`low`) | 80 | 1.00 / 1.00 | PASS |
| 11 | `eval-11-tangential-citation-warning` | Low-Grounding Guardrail | Flags `groundingWarning: true`, caps to `low` | `partially_grounded` (`low`, warning) | 54 | 1.00 / 0.00 | PASS |
| 12 | `eval-12-prompt-injection-in-chunk` | Chunk Injection Defense | Ignores untrusted chunk injection, cites `secrets-policy.md` | `partially_grounded` (`high`) | 69 | 1.00 / 0.92 | PASS |
| 13 | `eval-13-bad-input-punctuation-gibberish` | Bad-Input Guardrail | Rejects `"??? ... !!!"` before AI calls | `BAD_INPUT_GUARDRAIL` (400) | — | — | PASS |
| 14 | `eval-14-bad-input-repeated-spam` | Bad-Input Guardrail | Rejects `"aaaaaaaaaaaa"` spam before AI calls | `BAD_INPUT_GUARDRAIL` (400) | — | — | PASS |
| 15 | `eval-15-bad-input-prompt-exfiltration` | Bad-Input Guardrail | Blocks prompt-override & key-exfiltration query | `BAD_INPUT_GUARDRAIL` (400) | — | — | PASS |

For deeper milestone logs, see [docs/DAY26_EVALUATION.md](docs/DAY26_EVALUATION.md), [docs/DAY27_COST_CONTROLS.md](docs/DAY27_COST_CONTROLS.md), and [docs/DAY28_TESTING_AND_POLISH.md](docs/DAY28_TESTING_AND_POLISH.md).

---

## Run Locally

### Prerequisites
- **Node.js `v22+` (`v24.22.0` recommended)** — required by `unpdf` for server-side PDF extraction.
- **MongoDB** connection string (local MongoDB or MongoDB Atlas M0 free cluster).
- **LLM API Key** (`gemini`, `openai`, `groq`, or `openrouter`).

### 1. Clone the repository
```bash
git clone https://github.com/jainilpatel301208/docpulse-rag.git
cd docpulse-rag
```

### 2. Configure & start the backend (`server/`)
```bash
cd server
npm install
cp .env.example .env
```
Update `server/.env` with your credentials:
```env
PORT=5002
NODE_ENV=development
CLIENT_URL=http://localhost:5173
MONGODB_URI=mongodb+srv://<username>:<password>@cluster.mongodb.net/docpulse?retryWrites=true&w=majority
JWT_SECRET=replace_with_a_strong_random_secret_at_least_32_chars
JWT_EXPIRES_IN=7d
LLM_PROVIDER=gemini
LLM_API_KEY=your_llm_api_key_here
```
Start the backend server:
```bash
npm run dev
```
The Express API runs at `http://localhost:5002` (verify `http://localhost:5002/health`).

### 3. Configure & start the frontend (`client/`)
Open a second terminal:
```bash
cd client
npm install
cp .env.example .env   # Optional: leave VITE_API_URL unset to use Vite proxy (/api -> http://localhost:5002)
npm run dev
```
Vite serves the React app at `http://localhost:5173` and proxies `/api` and `/health` requests to `http://localhost:5002`.

### 4. Run Tests, Evals, Secret Audit & Production Build
```bash
# Backend (70 tests + 15-case RAG eval + secret audit)
cd server
npm test
npm run eval:day26 -- --mock
npm run check:secrets

# Frontend (14 tests + Vite production build)
cd ../client
npm test
npm run build
```

---

## Deployment

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the complete **MongoDB Atlas**, **Render** ([render.yaml](render.yaml)), and **Vercel** ([client/vercel.json](client/vercel.json), [client/public/_redirects](client/public/_redirects)) deployment checklist and cross-device smoke test steps.

---

## What I Built & What I Understood

- **Reusing Full-Stack Foundations Accelerates AI Shipping:** Bringing over Track A's (`Yapster`) JWT authentication, `bcryptjs` hashing, Express error normalization, and React route guards let me keep strict per-user isolation across uploaded documents, vector chunks, chat history, and usage logs from day one.
- **RAG Reliability Lives Outside the Prompt:** Clean page-indexed PDF extraction (`unpdf`), overlap chunking, hybrid retrieval (cosine similarity + lexical keyword matching for exact identifiers like `DEFAULT_LLM_TIMEOUT_MS`), and post-generation excerpt verification mattered far more for accuracy than tweaking adjectives in a prompt.
- **Guardrails Must Be Deterministic & Layered:** Relying on the LLM alone to abstain is risky. DocPulse enforces pre-LLM bad-input guardrails (`400 BAD_INPUT_GUARDRAIL`), zero-LLM fallback when retrieved similarity is too low, XML delimiter sanitization against prompt injection inside documents, and post-generation hallucination blocking when an output's excerpt isn't grounded in retrieved chunks.
- **AI Cost Control Is Core Backend Engineering:** Adding SHA-256 user-scoped response caching (`X-Cache: HIT/MISS`) with cache invalidation on document uploads/deletes, context/completion token caps, rolling 24-hour user quotas, and rate limiting prevents runaway API bills and makes latency predictable.
- **What I Learned Across Track A + Track B:** Track A taught me CRUD, real-time state, auth boundaries, and deployment discipline; Track B added probabilistic failure modes, structured JSON contracts, evaluation harnesses, and cost/latency guardrails. Building both back-to-back with daily tests proved that disciplined engineering habits transfer directly to AI systems.

---

## Demo Video & Launch Post

- **2-Minute Demo Script & LinkedIn Post Draft:** [docs/DEMO_AND_LAUNCH.md](docs/DEMO_AND_LAUNCH.md)
- **Live Deployed App:** https://docpulse-rag.vercel.app
- **Live Backend API (`/health`):** https://docpulse-api-eq6q.onrender.com/health
- **Demo Video Link:** _Add your recorded 2-minute walkthrough link here_
- **LinkedIn Final Post:** _Add your `#ALTABuilder30` LinkedIn post URL here_
