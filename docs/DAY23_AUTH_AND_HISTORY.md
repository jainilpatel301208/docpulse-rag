# Day 23 — Users, Auth Reuse & Persistent Chat History

> **ALTA Builder 30 — Track B (Data & Persistence)**  
> **Deliverable:** Track A JWT authentication reused to protect document and Q&A routes, MongoDB persistence for users, documents, chunks, and Q&A sessions, plus login-protected chat history endpoints.

---

## 1. Track A Code Reuse & New Files

- **Database & JWT Environment:**
  - [`server/config/db.js`](../server/config/db.js) (`connectDB`, `isDatabaseConnected`)
  - [`server/config/env.js`](../server/config/env.js) (`getJwtSecret`, `validateProductionEnv`)
  - [`server/utils/generateToken.js`](../server/utils/generateToken.js) (`generateToken`)
  - [`server/.env.example`](../server/.env.example) (`MONGODB_URI`, `JWT_SECRET`, `JWT_EXPIRES_IN`)
- **Authentication Layer (Reused from Track A Yapster):**
  - [`server/models/User.js`](../server/models/User.js) (bcrypt password hashing + `matchPassword`)
  - [`server/middlewares/authMiddleware.js`](../server/middlewares/authMiddleware.js) (`verifyAuthToken`, `protect`)
  - [`server/controllers/authController.js`](../server/controllers/authController.js) (`signup`, `login`, `getMe`)
  - [`server/routes/authRoutes.js`](../server/routes/authRoutes.js)
- **Persistence Models & Services:**
  - [`server/models/Document.js`](../server/models/Document.js) & [`server/models/Chunk.js`](../server/models/Chunk.js)
  - [`server/models/ChatSession.js`](../server/models/ChatSession.js)
  - [`server/services/documentStoreService.js`](../server/services/documentStoreService.js) (MongoDB persistence via `Document`/`Chunk` scoped to `userId`, with in-memory fallback when `MONGODB_URI` is unset)
  - [`server/services/chatHistoryService.js`](../server/services/chatHistoryService.js) (`saveChatTurn`, `listChatSessions`, `getChatSessionById`, `deleteChatSessionById`)
- **Protected Routes & History Controllers:**
  - [`server/routes/documentRoutes.js`](../server/routes/documentRoutes.js) (`router.use(protect)`)
  - [`server/routes/chatRoutes.js`](../server/routes/chatRoutes.js) (`router.use(protect)` + history routes)
  - [`server/controllers/chatController.js`](../server/controllers/chatController.js) (`askQuestion` session persistence, `getChatHistory`, `getChatHistorySession`, `deleteChatHistorySession`)
  - [`server/controllers/healthController.js`](../server/controllers/healthController.js) (adds `database.connected` status)
- **Automated Tests & Postman:**
  - [`server/tests/authAndHistory.test.js`](../server/tests/authAndHistory.test.js)
  - [`server/tests/restApi.test.js`](../server/tests/restApi.test.js)
  - [`docs/postman/DocPulse.postman_collection.json`](postman/DocPulse.postman_collection.json)

---

## 2. Endpoints Summary

| Method | Path | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/signup` | Public | Register a new user with bcrypt-hashed password and return JWT |
| `POST` | `/api/auth/login` | Public | Authenticate via email or username and return JWT |
| `GET` | `/api/auth/me` | Bearer JWT | Return authenticated user profile |
| `POST` | `/api/documents/upload` | Bearer JWT | Upload/index document owned by `req.user._id` |
| `GET` | `/api/documents` | Bearer JWT | List/search/paginate authenticated user's documents |
| `GET` | `/api/documents/:id` | Bearer JWT | Fetch document & chunks owned by `req.user._id` |
| `DELETE` | `/api/documents/:id` | Bearer JWT | Delete document & chunks owned by `req.user._id` |
| `POST` | `/api/chat/ask` | Bearer JWT | Run grounded RAG Q&A and save turn + citations to `ChatSession` |
| `GET` | `/api/chat/history` | Bearer JWT | List user's saved Q&A sessions (`?search=&page=&limit=`) |
| `GET` | `/api/chat/history/:sessionId` | Bearer JWT | Fetch full messages, citations, and scoring for a saved session |
| `DELETE` | `/api/chat/history/:sessionId` | Bearer JWT | Delete a saved Q&A session owned by `req.user._id` |

---

## 3. Running Tests

```bash
cd server
npm test
```
