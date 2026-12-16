# Day 25 — History View, Loading States & Streaming Answers

> **ALTA Builder 30 — Track B (UX for AI Apps)**  
> **Deliverable:** Dedicated Q&A History page, stage-by-stage loading indicators, actionable error recovery, and live Server-Sent Events (SSE) answer streaming in the React workspace.

---

## 1. History Page (`/history`)

- **Master-Detail Conversation Browser ([`client/src/pages/HistoryPage.jsx`](../client/src/pages/HistoryPage.jsx)):**
  - Lists persisted `ChatSession` threads (`GET /api/chat/history`) ordered by newest activity with debounced search and pagination.
  - Displays turn count, relative timestamps, ungrounded flags, and one-click session deletion (`DELETE /api/chat/history/:sessionId`).
  - Loads full session turns (`GET /api/chat/history/:sessionId`) and renders every question, grounded answer, verifiable page/chunk citation, and retrieved context preview via [`client/src/components/ResultDisplay.jsx`](../client/src/components/ResultDisplay.jsx) and [`client/src/utils/chatTurns.js`](../client/src/utils/chatTurns.js).
  - Includes a **Continue in Studio** button (`/workspace?session=<sessionId>`) to resume any saved thread directly in [`client/src/pages/WorkspacePage.jsx`](../client/src/pages/WorkspacePage.jsx).

---

## 2. Live Streaming Answers & Loading / Error UX

- **Backend SSE Endpoint (`POST /api/chat/ask/stream`):**
  - Implemented in [`server/controllers/chatController.js`](../server/controllers/chatController.js), [`server/routes/chatRoutes.js`](../server/routes/chatRoutes.js), and [`server/services/ragPipelineService.js`](../server/services/ragPipelineService.js).
  - Validates input and indexed chunks up front (returning standard 400/404 JSON errors before opening the stream), then streams `status`, `retrieval`, incremental `delta`, and final `done` (or `error`) SSE events.
- **Client Streaming & Recovery ([`client/src/services/api.js`](../client/src/services/api.js) & [`client/src/components/ResultDisplay.jsx`](../client/src/components/ResultDisplay.jsx)):**
  - `chatApi.askStream` parses SSE frames incrementally with `AbortController` cancellation support.
  - Shows stage progress (`Searching Chunks…` → `N chunks matched · Generating Answer…` → `Streaming Answer…`), skeleton placeholders, live-arriving text with a blinking caret (respecting `prefers-reduced-motion`), a **Stop** button, and inline **Retry** controls on network/API errors.

---

## 3. Running Tests & Build

```bash
cd server && npm test
cd ../client && npm test && npm run build
```
