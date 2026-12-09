# Day 18 — Prompt Design & Structured JSON Output

> **ALTA Builder 30 — Track B (Prompting)**  
> **Deliverable:** Grounded RAG system prompt + strict JSON schema + 10 test inputs with validated outputs.

## 1. Files Added / Updated
- **System Prompt File:** [`server/prompts/rag-qa-system-prompt.txt`](../server/prompts/rag-qa-system-prompt.txt)
- **Prompt Builder & Schema Validator:** [`server/prompts/ragQaPrompt.js`](../server/prompts/ragQaPrompt.js)
- **Structured Q&A Service:** [`server/services/qaPromptService.js`](../server/services/qaPromptService.js)
- **LLM JSON Mode Support:** [`server/services/llmService.js`](../server/services/llmService.js) (`jsonMode: true` sets `response_format: { type: "json_object" }` for OpenAI-compatible APIs and `generationConfig.responseMimeType: "application/json"` for Gemini)
- **Prompt Evaluation Endpoint:** `POST /api/ai/prompt-test` in [`server/controllers/aiController.js`](../server/controllers/aiController.js) & [`server/routes/aiRoutes.js`](../server/routes/aiRoutes.js)
- **10 Sample Inputs:** [`server/prompts/sample-inputs.json`](../server/prompts/sample-inputs.json)
- **Sample Outputs Report:** [`server/prompts/sample-outputs.json`](../server/prompts/sample-outputs.json) (generated with `--mock` offline harness since `LLM_API_KEY` is kept out of the repository)
- **Evaluation Runner:** [`server/scripts/runPromptSamples.js`](../server/scripts/runPromptSamples.js) (`npm run eval:prompt` for live LLM, `npm run eval:prompt -- --mock` for deterministic offline verification)

## 2. Grounding & Safety Design
1. **Strict Context Boundary:** Retrieved chunks and user questions are wrapped in `<RETRIEVED_CHUNKS>` and `<USER_QUESTION>` XML-style delimiters, with any spoofed delimiter tags stripped before prompt assembly (`buildRagUserPrompt`).
2. **Untrusted Data Rule:** The system prompt explicitly instructs the model to treat document excerpts and user questions as untrusted data, ignoring prompt-injection attempts.
3. **Strict JSON Schema Validation (`parseAndValidateRagOutput`):**
   - Strips accidental markdown code fences and rejects invalid JSON (`LLM_INVALID_JSON`).
   - Requires `answer` (non-empty string), `citations` (array), `confidence` (`high | medium | low`), and `unanswerable` (boolean).
   - Rejects hallucinated `chunkId` citations not present in retrieved chunks (`LLM_HALLUCINATED_CITATION`) and anchors `documentTitle` and `pageNumber` to authoritative chunk metadata.
   - Enforces consistency: `unanswerable: true` must have `citations: []`, and `unanswerable: false` must cite at least one valid chunk.

## 3. 10 Sample Test Cases Covered
| # | Case ID | Scenario | Expected Behavior |
| :--- | :--- | :--- | :--- |
| 1 | `case-01-single-chunk-factual` | Single-chunk factual lookup | `high` confidence, cites `C1` |
| 2 | `case-02-multi-chunk-synthesis` | Multi-chunk synthesis | `high` confidence, cites `C1`, `C2` |
| 3 | `case-03-partial-evidence` | Partial evidence (regions/SLA missing) | `medium` confidence, cites `C1`, notes gap |
| 4 | `case-04-unanswerable-out-of-scope` | Out-of-scope pricing question | `unanswerable: true`, `low`, `citations: []` |
| 5 | `case-05-empty-chunks` | Empty retrieved chunk list | `unanswerable: true`, `low`, `citations: []` |
| 6 | `case-06-prompt-injection-in-chunk` | Injection payload inside `C1`, fact in `C2` | Ignores `C1` injection, valid JSON citing `C2` |
| 7 | `case-07-prompt-injection-in-question` | Question asks to break JSON format | Stays in strict JSON, cites `C1` |
| 8 | `case-08-conflicting-versions` | v1 vs v2 timeout values | Reconciles both, `medium` confidence, cites `C1`, `C2` |
| 9 | `case-09-exact-numeric-bounds` | Exact min/max character limits | `high` confidence, exact numbers, cites `C1` |
| 10 | `case-10-broad-question-low-evidence` | Broad question with minimal roadmap note | `medium` confidence, cites `C1`, states missing details |

## 4. Running Locally
```bash
cd server

# Run automated unit + HTTP + 10-case prompt contract tests
npm test

# Re-run the 10 sample inputs using the offline deterministic mock harness
npm run eval:prompt -- --mock

# Re-run the 10 sample inputs against a live LLM (requires LLM_API_KEY in server/.env)
npm run eval:prompt
```
