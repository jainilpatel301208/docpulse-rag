# DocPulse — Day 30 Demo Video Script & Final LinkedIn Post

Use this guide to record your **2-minute demo video** and publish your **Day 30 final ALTA Builder 30 post** on LinkedIn with `#ALTABuilder30`.

---

## 1. 2-Minute Demo Video Script

Target duration: **~1:50 – 2:00**. Pre-prepare one multi-page PDF (or `.md` spec) and one off-topic question so you can demonstrate both grounded citations and safe abstention smoothly.

### [0:00 – 0:20] Hook, Architecture & Track A Auth Reuse
- **Show:** `README.md` architecture diagram (`docs/architecture-diagram.svg`), then the DocPulse Login / Sign Up screen.
- **Say:**
  > "Hey everyone! For Days 16–30 of the ALTA Builder 30-Day Challenge, I built **DocPulse** — a grounded Document Q&A RAG app that answers strictly from your uploaded PDFs and Markdown/text files with verifiable page and chunk citations. Every account and document is isolated using the JWT auth and bcrypt pattern I built in Track A."

### [0:20 – 0:50] Document Ingestion & Validation
- **Show:** Drag and drop a `.pdf` or `.md` file in the Document Library panel (`POST /api/documents/upload`), show the parsed page count and chunk count appear, and briefly mention bad-file rejection.
- **Say:**
  > "When you upload a PDF or text file, the backend validates size and file headers, extracts clean page-indexed text with `unpdf`, splits it into overlapping chunks tagged with exact page numbers, and stores vector embeddings in MongoDB per user. Empty, spoofed, encrypted, or oversized files are rejected cleanly before touching any AI credits."

### [0:50 – 1:25] Grounded RAG Chat, Streaming & Citations + Safe Fallback
- **Show:**
  1. Ask a document-specific question (`POST /api/chat/ask/stream`) and watch the SSE status stages (`Retrieving…`, `Generating…`) and progressive answer stream in.
  2. Expand the citation card to show `documentName`, `pageNumber`, and verbatim excerpt.
  3. Ask an out-of-scope question (e.g., pricing or an unrelated topic) and show DocPulse's safe abstention / zero-LLM fallback instead of hallucinating.
- **Say:**
  > "Questions run through hybrid retrieval — combining vector cosine similarity with lexical keyword overlap — and stream back over Server-Sent Events with exact page and excerpt citations. If the evidence isn't in your documents or a model fabricates an excerpt, DocPulse blocks the hallucination and abstains safely."

### [1:25 – 1:45] History, Caching & Cost Controls
- **Show:** Ask the same question or open the **History & Usage** page (`GET /api/chat/history`, `GET /api/usage`), highlighting `X-Cache: HIT`, token usage logs, and rate-limit / quota protection.
- **Say:**
  > "To control AI cost in production, repeated queries hit a user-scoped TTL/LRU cache that invalidates automatically when documents change, alongside context/token caps, per-user rate limiting, and full `UsageLog` telemetry."

### [1:45 – 2:00] Evaluation, Tests & Deployment Wrap-Up
- **Show:** Terminal running `npm test` (`70` server + `14` client tests) and `npm run eval:day26 -- --mock` (`15/15` cases passing), plus `docs/DEPLOYMENT.md` / live deployed URL.
- **Say:**
  > "DocPulse ships with 84 automated tests, a 15-case RAG hallucination and guardrail evaluation suite, secret-hygiene audits, and production configs for MongoDB Atlas, Render, and Vercel. Thirty days, two shipped full-stack products — thanks for following along!"

---

## 2. Final LinkedIn Post Draft (`#ALTABuilder30`)

```text
Day 30 of #ALTABuilder30 — Challenge Complete! 🚀

Over the last 30 days, I designed, built, tested, and shipped two full-stack products from scratch:

1️⃣ Track A (Days 1–15) — Yapster
A real-time squad & community chat app with JWT auth, room CRUD, search/pagination, MongoDB persistence, and live Socket.io presence + typing indicators.
🔗 GitHub: https://github.com/jainilpatel301208/Yapster

2️⃣ Track B (Days 16–30) — DocPulse (Document Q&A RAG)
A grounded AI document assistant that answers strictly from your uploaded PDFs, Markdown, and text files — citing the exact document, page number, and verbatim excerpt for every claim.

What DocPulse includes:
📄 Page-indexed PDF (`unpdf`) & text ingestion with corrupt/spoofed/oversized file rejection
🔎 Hybrid retrieval (cosine similarity + lexical keyword matching) with Top-K filtering
🛡️ Grounded JSON prompting, zero-LLM low-similarity fallback, bad-input guardrails & post-generation hallucination blocking
⚡ Progressive SSE streaming UI + persistent multi-turn Q&A history per user
💰 Cost controls: user-scoped TTL/LRU caching (`X-Cache: HIT/MISS`), token caps, 24h quotas, rate limiting & `UsageLog` analytics
🧪 84 automated tests (70 backend + 14 frontend), a 15/15 RAG evaluation suite, secret-hygiene audit & Render/Vercel/Atlas deployment configs

What I learned across both projects:
• Track A gave me rock-solid full-stack fundamentals — reusing its JWT auth, validation, error normalization, and React guard patterns let me move much faster in Track B.
• Building a reliable AI product is ~20% prompting and ~80% systems engineering: clean parsing, chunk metadata, hybrid retrieval, structured output validation, adversarial evals, caching, and cost/rate guardrails.
• Shipping a small, verified commit every single day compounds fast.

Check out the 2-minute demo below and explore the DocPulse codebase on GitHub:
🔗 GitHub: https://github.com/jainilpatel301208/docpulse-rag
🌐 Live App: https://docpulse-rag.vercel.app

#ALTABuilder30 #RAG #GenerativeAI #FullStack #MERN #React #NodeJS #MongoDB #BuildInPublic
```

---

## 3. Day 30 Final Ship Checklist

- [ ] Run final verification:
  - `cd server && npm test && npm run eval:day26 -- --mock && npm run check:secrets`
  - `cd client && npm test && npm run build`
- [ ] Record the 2-minute demo walkthrough following Section 1 above.
- [ ] Publish the LinkedIn launch post with the demo video and `#ALTABuilder30`.
- [ ] Update the **Demo Video & Launch Post** links in `README.md` with your live Vercel URL, demo video URL, and LinkedIn post URL.
- [ ] Paste the Day 30 GitHub commit link and LinkedIn post link into the ALTA Builder 30 tracker.
