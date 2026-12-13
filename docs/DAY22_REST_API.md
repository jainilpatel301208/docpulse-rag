# Day 22 — Wrap the RAG Pipeline in a REST API

> **ALTA Builder 30 — Track B (Backend)**  
> **Deliverable:** Production-structured REST API endpoints wrapping the RAG pipeline with input validation, error handling, request timeouts, and a Postman collection.

---

## 1. Files Added / Updated
- **Timeout Config & Environment:** [`server/config/env.js`](../server/config/env.js) (`getApiTimeoutConfig`), [`server/.env.example`](../server/.env.example) (`API_TIMEOUT_MS=30000`)
- **Request Timeout Middleware & Abort Propagation:** [`server/middlewares/timeoutMiddleware.js`](../server/middlewares/timeoutMiddleware.js) (`createRequestTimeout`), plus `AbortSignal` linking in [`server/services/llmService.js`](../server/services/llmService.js) and [`server/services/embeddingService.js`](../server/services/embeddingService.js)
- **Normalized Error Handling:** [`server/middlewares/errorHandler.js`](../server/middlewares/errorHandler.js) (`handlePipelineError`, `notFound`, `errorHandler`)
- **Document Index Store:** [`server/services/documentStoreService.js`](../server/services/documentStoreService.js) (`createDocumentId`, `saveDocumentRecord`, `listDocuments`, `getDocumentRecord`, `deleteDocumentRecord`, `getIndexedChunksForQuery`)
- **Validation Helpers:** [`server/utils/validation.js`](../server/utils/validation.js) (`validateDocumentIdParam`, `validateDocumentListQuery`, `validateChatAskInput`)
- **REST Controllers & Routes:**
  - [`server/controllers/documentController.js`](../server/controllers/documentController.js) & [`server/routes/documentRoutes.js`](../server/routes/documentRoutes.js)
  - [`server/controllers/chatController.js`](../server/controllers/chatController.js) & [`server/routes/chatRoutes.js`](../server/routes/chatRoutes.js)
  - [`server/controllers/aiController.js`](../server/controllers/aiController.js), [`server/routes/aiRoutes.js`](../server/routes/aiRoutes.js), and [`server/server.js`](../server/server.js)
- **Postman Collection:** [`docs/postman/DocPulse.postman_collection.json`](postman/DocPulse.postman_collection.json)
- **Automated REST API Tests:** [`server/tests/restApi.test.js`](../server/tests/restApi.test.js)

---

## 2. REST API Endpoints

| Method | Path | Purpose | Timeout Guard |
| :--- | :--- | :--- | :--- |
| `GET` | `/` | Service metadata & endpoint catalog | — |
| `GET` | `/health` | Server uptime & LLM configuration status | — |
| `POST` | `/api/documents/upload` | Ingest `.pdf`/`.txt`/`.md` file, `text`, or `pages` -> chunk -> embed -> index (`201`) | `API_TIMEOUT_MS` (`504`) |
| `GET` | `/api/documents` | List indexed documents with `?search=&page=&limit=` pagination | — |
| `GET` | `/api/documents/:id` | Fetch document metadata and chunks (`?includeVectors=true` optional) | — |
| `DELETE` | `/api/documents/:id` | Remove an indexed document and its chunks | — |
| `POST` | `/api/chat/ask` | Query indexed documents (all or `documentIds`) or inline context via RAG pipeline | `API_TIMEOUT_MS` (`504`) |

*(Existing Day 17–21 endpoints under `/api/ai/*` remain active and now also enforce `createRequestTimeout`.)*

---

## 3. Validation, Error Handling & Timeouts

1. **Input Validation:**
   - Rejects malformed JSON (`400 INVALID_JSON`), oversized JSON (`413 PAYLOAD_TOO_LARGE`), oversized uploads > 5 MB (`413 FILE_TOO_LARGE`), conflicting sources (`400 AMBIGUOUS_INPUT`), missing input (`400 MISSING_INPUT`), out-of-range `topK`/`minSimilarity`/`chunkSize`/`chunkOverlap`/`maxTokens`, and malformed `:id` params (`400 INVALID_DOCUMENT_ID`).
   - On `POST /api/chat/ask`, rejects querying an empty library (`400 NO_DOCUMENTS_INDEXED`) and unknown `documentIds` (`404 DOCUMENT_NOT_FOUND`).
2. **Error Normalization (`handlePipelineError` & `errorHandler`):**
   - Maps `DocumentParseError`, `ChunkingError`, `RetrievalError`, and `LlmServiceError` to consistent `{ success: false, code, message }` responses without leaking secrets or writing duplicate headers.
3. **Request Timeouts (`createRequestTimeout`):**
   - Attaches `req.abortSignal` per request and propagates it into `embedTexts` / `callLlm`.
   - If execution exceeds `API_TIMEOUT_MS` (default `30000ms`), aborts in-flight upstream `fetch` requests and returns `504 REQUEST_TIMEOUT`.

---

## 4. Testing in Postman & Running Locally

1. Import [`docs/postman/DocPulse.postman_collection.json`](postman/DocPulse.postman_collection.json) into Postman.
2. Start the backend server:
   ```bash
   cd server
   cp .env.example .env   # set LLM_API_KEY
   npm start
   ```
3. Run the collection requests in order (`GET /health` -> `POST /api/documents/upload` -> `GET /api/documents` -> `POST /api/chat/ask` -> `DELETE /api/documents/:id`).
4. Run automated unit & HTTP integration tests:
   ```bash
   cd server
   npm test
   ```
