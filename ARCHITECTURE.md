# DocPulse — Document Q&A (RAG) Architecture

> **Track B (Days 16–30) — ALTA Builder 30-Day Project Challenge**
> Selected Project: **#1 Document Q&A (RAG)** — A chatbot that answers questions strictly from a user's uploaded PDFs/documents and cites the exact source page and text chunk for every answer.

---

## 1. Problem Statement

Students, developers, and teams frequently read long PDFs (notes, research papers, manuals, and contracts) where manual keyword search (`Ctrl+F`) misses paraphrased concepts and generic AI chatbots hallucinate unverified claims. **DocPulse** solves this by indexing a user's own uploaded documents, retrieving only the most relevant source chunks via vector embeddings, and generating grounded answers with verifiable page and chunk citations.

---

## 2. MVP Feature Scope

1. **Authentication (Track A Reuse):** JWT signup/login protecting every document, upload, query, and history endpoint.
2. **PDF & Text Ingestion:** Upload one or more PDFs (or plain text), extract clean page-indexed text, and reject empty, malformed, or oversized files.
3. **Document Library:** List uploaded documents per user with page count, chunk count, and status.
4. **Grounded RAG Chat Screen:** Ask questions across selected or all uploaded documents and see structured answers with source page/chunk citations.
5. **Fallback & Guardrails:** If relevant context is missing or confidence is too low, explicitly state that the answer is not found in the uploaded documents instead of hallucinating.
6. **Conversation History & Usage Control:** Persist per-user chat sessions, cache repeated queries, enforce input/token limits, and log API usage per user.

---

## 3. Input → Processing → Output Flow

### A. Document Ingestion Flow (Upload → Index)
1. **Input:** Authenticated user uploads a `.pdf` or `.txt` file (`POST /api/documents/upload`) with file-type and size validation.
2. **Processing:**
   - **Extract:** Parse clean text page by page (preserving `pageNumber`) and fail cleanly on empty/corrupted files.
   - **Chunk:** Split text into overlapping chunks (e.g., ~500–800 characters with ~100-character overlap) tagged with `{ documentId, userId, pageNumber, chunkIndex, text }`.
   - **Embed & Store:** Generate vector embeddings for each chunk via the LLM embeddings API and persist document metadata + chunk vectors in MongoDB.
3. **Output:** Structured JSON confirmation (`documentId`, filename, page count, chunk count, indexing status) shown in the user's document list.

### B. Question-Answering Flow (Query → Cited Answer)
1. **Input:** Authenticated user submits a question (`POST /api/chat/ask`) with optional `documentIds` filter and `sessionId`.
2. **Processing:**
   - **Guardrail & Cache Check:** Validate query length, check rate limits/usage quota, and check response cache for identical document + query pairs.
   - **Embed Query:** Convert the user's question into an embedding vector.
   - **Retrieve Top-K Chunks:** Score stored chunks belonging strictly to `req.user._id` (and selected documents) using cosine similarity, keeping top-$K$ chunks above a minimum similarity threshold.
   - **Grounded Generation:** Send a strict system prompt + retrieved context chunks to the LLM requesting structured JSON `{ answer, grounded, citations: [{ documentName, pageNumber, chunkIndex, quote }] }`. If no chunk passes the threshold, return a safe fallback without inventing facts.
   - **Persist:** Save the question, answer, citations, and token usage to `ChatSession` and `UsageLog`.
3. **Output:** Clean answer rendered in the chat UI alongside expandable source citations (`filename`, `page`, and excerpt) and loading/error states.

---

## 4. Architecture Diagram

![DocPulse Architecture Diagram](docs/architecture-diagram.svg)

### System Component Diagram (Mermaid)

```mermaid
flowchart TD
    U[User Browser - React + Vite] -->|HTTPS + Bearer JWT| API[Express REST API]

    subgraph API_Layer [Backend API & Controls]
        AUTH[JWT Auth Middleware]
        GUARD[Input Validation, File Caps & Rate Limiter]
        CACHE[Query Cache & Usage Logger]
    end

    API --> AUTH --> GUARD --> CACHE

    subgraph Ingestion [Ingestion Pipeline]
        PARSE[PDF / Text Extractor]
        CHUNK[Overlap Chunker + Page Metadata]
        EMBED1[Embeddings API]
    end

    subgraph Retrieval_RAG [RAG Query Pipeline]
        EMBED2[Query Embedder]
        SEARCH[Top-K Cosine Similarity Retriever]
        LLM[LLM Structured JSON Generator]
    end

    GUARD -->|Upload PDF/TXT| PARSE --> CHUNK --> EMBED1
    CACHE -->|Question| EMBED2 --> SEARCH --> LLM

    subgraph Storage [MongoDB Atlas]
        DB_USER[(Users & ChatSessions)]
        DB_DOC[(Documents & Vector Chunks)]
        DB_LOG[(UsageLogs & Cache)]
    end

    EMBED1 -->|Store vectors| DB_DOC
    SEARCH <-->|Filter by userId + Top-K| DB_DOC
    LLM -->|Save Q&A + citations| DB_USER
    CACHE <--> DB_LOG
    LLM -->|Answer + Page/Chunk Citations| U
```

### Request Sequence (Q&A Flow)

```mermaid
sequenceDiagram
    actor User
    participant UI as React Client
    participant API as Express API
    participant DB as MongoDB Atlas
    participant LLM as LLM + Embeddings API

    User->>UI: Asks question on uploaded PDFs
    UI->>API: POST /api/chat/ask (JWT, question, documentIds)
    API->>API: Validate input, check rate limit & cache
    API->>LLM: Create embedding for question
    LLM-->>API: Query vector
    API->>DB: Fetch user's document chunks & compute Top-K similarity
    DB-->>API: Top-K relevant chunks with page numbers
    API->>LLM: Prompt with strict grounding rules + chunks (JSON schema)
    LLM-->>API: { answer, grounded, citations }
    API->>DB: Save message to ChatSession & log token usage
    API-->>UI: 200 OK { answer, citations, sessionId }
    UI-->>User: Render answer with source page & chunk cards
```

---

## 5. Proposed Tech Stack

| Layer | Choice | Why |
| :--- | :--- | :--- |
| **Frontend** | React + Vite | Fast SPA with clean file upload, chat view, citation drawers, and history |
| **Backend** | Node.js + Express (ESM) | Reuses Track A JWT auth architecture cleanly with timeouts & validation |
| **Database** | MongoDB Atlas + Mongoose | Stores users, documents, chunk embeddings, chat history, and usage logs |
| **LLM & Embeddings** | Gemini API (or OpenAI-compatible free tier) | Structured JSON responses + text embeddings with server-side secret key |
| **PDF Parsing** | `pdf-parse` | Extracts clean text per page with validation for empty/corrupt files |

---

## 6. Planned Data Models

- **`User`:** `_id`, `username`, `email`, `password` (bcrypt), `createdAt`
- **`Document`:** `_id`, `userId` (FK), `filename`, `mimeType`, `sizeBytes`, `pageCount`, `chunkCount`, `status`, `createdAt`
- **`Chunk`:** `_id`, `documentId` (FK), `userId` (FK), `pageNumber`, `chunkIndex`, `content`, `embedding` (`[Number]`), `createdAt`
- **`ChatSession`:** `_id`, `userId` (FK), `title`, `documentIds` (`[ObjectId]`), `messages` (`[{ role, content, citations, createdAt }]`)
- **`UsageLog`:** `_id`, `userId` (FK), `endpoint`, `promptTokens`, `completionTokens`, `cached`, `latencyMs`, `createdAt`

---

## 7. Track B Roadmap (Days 16–30)

- **Day 16 (Plan):** Pick Document Q&A (RAG), design Input → Processing → Output flow & architecture diagram (`ARCHITECTURE.md`).
- **Day 17 (Setup):** Initialize backend, configure LLM secret key, verify first server-side LLM call.
- **Day 18 (Prompting):** Write grounded RAG system prompt returning structured JSON; test on 10 sample inputs.
- **Day 19 (Input):** Build PDF/text upload & clean text extraction with empty/corrupt file handling.
- **Day 20–21 (AI Pipeline):** Build chunking + embeddings + Top-K retrieval + citation-backed answering.
- **Day 22–23 (API & Data):** Wrap pipeline in REST APIs with timeouts/validation; add Track A JWT auth & history persistence.
- **Day 24–25 (Frontend):** Build upload + chat Q&A UI with citations, history view, and loading/error states.
- **Day 26–28 (Quality, Cost & Polish):** Evaluate 15 test cases, add prompt guardrails, caching, rate limiting, usage logging, and edge-case tests.
- **Day 29–30 (Deploy & Ship):** Deploy frontend + backend securely, add evaluation table & *"What I built and what I understood"* to `README.md`, and ship final demo.
