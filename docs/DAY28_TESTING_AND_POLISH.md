# Day 28 — Edge-Case Testing, Bug Fixes & UI Polish

> **ALTA Builder 30 — Track B (Polish)**  
> **Deliverable:** Test edge cases (empty input, huge file, wrong format), fix bugs, and polish the UI.

## Bugs Found & Fixed

1. **Client vs. Server Upload & Text Limit Mismatch:**
   - **Before:** `client/src/utils/validation.js` and `DocumentInputPanel.jsx` advertised a 10 MB file cap, 160-character titles, and 200,000-character pasted text, while the backend (`server/services/documentParserService.js` + `uploadMiddleware.js`) enforced 5 MB, 120-character titles, and 100,000-character text.
   - **Fix:** Aligned client validation (`MAX_UPLOAD_BYTES = 5 MB`, `MAX_TITLE_LENGTH = 120`, `MAX_TEXT_LENGTH = 100,000`, plus `validateFileUploadForm` and secret-exfiltration parity in `validateQuestionInput`) with the backend contract.
2. **Multer Oversized Form Field Error Mapping (`server/middlewares/uploadMiddleware.js`):**
   - **Before:** Oversized multipart text fields (`LIMIT_FIELD_VALUE`) fell through as `400 UPLOAD_ERROR`.
   - **Fix:** Mapped `LIMIT_FIELD_VALUE` to `413 INPUT_TOO_LARGE` consistently with JSON input limits.
3. **Duplicate `documentIds` Returning Duplicate Chunks (`server/services/documentStoreService.js` & `server/utils/validation.js`):**
   - **Before:** Passing duplicate IDs in `documentIds` could collect duplicate chunks in `getIndexedChunksForQuery`.
   - **Fix:** Deduplicated `documentIds` in both `validateChatAskInput` and `getIndexedChunksForQuery`.
4. **Searching Document Library Falsely Disabled Q&A (`WorkspacePage.jsx` & `DocumentInputPanel.jsx`):**
   - **Before:** Filtering the document list with a non-matching search query caused `documents.length === 0`, disabling the `Ask DocPulse` button and hiding starter chips.
   - **Fix:** Tracked `totalLibraryCount` separately from filtered `documents`, kept Q&A enabled when documents exist in the library, and added a one-click `Clear filter` action.
5. **Redundant Session Re-fetch & Ghost Cancel Error (`WorkspacePage.jsx`):**
   - **Before:** Completing a new Q&A turn updated `?session=...`, which immediately triggered `loadExistingSession` and flashed a reload state; starting a new thread while streaming also flashed `"Answer generation was cancelled."`.
   - **Fix:** Added `skipNextUrlLoadRef` to avoid redundant re-fetches on locally created turns and typed abort reasons (`new_thread`, `superseded`, `user_stop`) plus `lastAttemptedQuestion` preservation for reliable retry.
6. **History Pagination & Re-fetch Edge Cases (`HistoryPage.jsx`):**
   - **Before:** Selecting a session updated `requestedSessionId`, triggering an extra list fetch; deleting the last session on page 2+ left the user on an empty page.
   - **Fix:** Decoupled `fetchSessions` from `requestedSessionId` changes via a ref and stepped back a page when deleting the last session on page 2+.

## UI Polish Implemented

- **Drag-and-Drop & Instant File Validation (`DocumentInputPanel.jsx`):** Dropzone drag highlight, immediate inline feedback on wrong format / empty / >5 MB files, clear-file action, and live `0 / 100,000` character counter on pasted text.
- **Guardrail Badges, Verified Excerpt Pills & Copy Action (`ResultDisplay.jsx`):** Surfaced `Hallucination Blocked`, `Low Grounding`, and `Verified excerpt` indicators alongside a one-click `Copy` answer button.
- **Keyboard Shortcut & Mobile Layout (`WorkspacePage.jsx`, `global.css`):** Added `Ctrl/⌘ + Enter` question submission and responsive wrapping for headers, action bars, and long citations on narrow viewports.

## Verification Commands

```bash
# Server tests (Node 24+ for unpdf)
cd server && npm test

# Client unit tests & Vite build
cd client && npm test
PATH="/Users/jainil.30/.local/node/bin:$PATH" npm run build
```
