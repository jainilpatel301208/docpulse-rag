# Day 24 — Frontend Input Screen & Cited Result Display

> **ALTA Builder 30 — Track B (Frontend Integration)**  
> **Deliverable:** React + Vite SPA connected to the DocPulse REST API with reused Track A JWT authentication, document upload/text input, document library selection, question composer, and grounded citation result display.

---

## 1. Track A Auth Reuse & Client Setup

- **Client Scaffold:** [`client/package.json`](../client/package.json), [`client/vite.config.js`](../client/vite.config.js) (proxies `/api` and `/health` to `http://localhost:5002`), [`client/.env.example`](../client/.env.example)
- **Auth & API Layer (Reused from Track A Yapster):**
  - [`client/src/services/api.js`](../client/src/services/api.js): `ApiError`, Bearer JWT persistence (`docpulse_token`), JSON + `FormData` upload support (`documentsApi`, `chatApi`, `authApi`, `healthApi`)
  - [`client/src/context/AuthContext.jsx`](../client/src/context/AuthContext.jsx) & [`client/src/components/RouteGuards.jsx`](../client/src/components/RouteGuards.jsx)
  - [`client/src/components/AuthShell.jsx`](../client/src/components/AuthShell.jsx), [`client/src/pages/LoginPage.jsx`](../client/src/pages/LoginPage.jsx), [`client/src/pages/SignupPage.jsx`](../client/src/pages/SignupPage.jsx)

---

## 2. Day 24 Input Screen & Result Display

- **Workspace Shell ([`client/src/pages/WorkspacePage.jsx`](../client/src/pages/WorkspacePage.jsx)):**
  - **Left Column ([`client/src/components/DocumentInputPanel.jsx`](../client/src/components/DocumentInputPanel.jsx)):**
    - Segmented input tabs for **Upload File** (`.pdf`, `.txt`, `.md` up to 10 MB) and **Paste Text** (`POST /api/documents/upload`)
    - Filterable **Indexed Library** (`GET /api/documents`) with multi-document selection checkboxes and document deletion (`DELETE /api/documents/:id`)
  - **Right Column (`Question Composer` + [`client/src/components/ResultDisplay.jsx`](../client/src/components/ResultDisplay.jsx)):**
    - Question input with 3–500 character validation, sample starter prompts, optional `Top-K` & `minSimilarity` sliders, and multi-turn `sessionId` support (`POST /api/chat/ask`)
    - Structured result display showing **Grounded Answer vs. Not Found in Sources**, confidence & RAG score badges, verifiable **Source Citations** (`documentTitle`, `pageNumber`, `chunkId`, similarity %, quoted excerpt), collapsible **Retrieved Context Chunks** preview, and latency/token footer.

---

## 3. Running Frontend Tests & Build

```bash
cd client
npm test
npm run build
```
