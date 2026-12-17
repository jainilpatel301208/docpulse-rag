# Day 26 — 15-Case Evaluation, Hallucination Fixes & Input Guardrails

> **ALTA Builder 30 — Track B (Quality)**  
> **Deliverable:** Run 15 test cases, fix prompt/pipeline defects, add bad-input guardrails, and document the test results table in `README.md`.

## Files Added / Updated
- **Input Guardrail:** [`server/utils/inputGuardrail.js`](../server/utils/inputGuardrail.js) & [`client/src/utils/validation.js`](../client/src/utils/validation.js)
- **Validation & API Integration:** [`server/utils/validation.js`](../server/utils/validation.js), [`server/controllers/chatController.js`](../server/controllers/chatController.js), [`server/controllers/aiController.js`](../server/controllers/aiController.js)
- **Prompt Refinements:** [`server/prompts/rag-qa-system-prompt.txt`](../server/prompts/rag-qa-system-prompt.txt)
- **Hybrid Retrieval & Post-Generation Guardrails:** [`server/services/retrievalService.js`](../server/services/retrievalService.js), [`server/services/scoringService.js`](../server/services/scoringService.js), [`server/services/ragPipelineService.js`](../server/services/ragPipelineService.js)
- **15-Case Evaluation Dataset & Runner:** [`server/evals/day26-eval-cases.json`](../server/evals/day26-eval-cases.json), [`server/scripts/runDay26Eval.js`](../server/scripts/runDay26Eval.js), [`server/evals/day26-eval-results.json`](../server/evals/day26-eval-results.json)
- **Tests & Results Table:** [`server/tests/day26EvalAndGuardrails.test.js`](../server/tests/day26EvalAndGuardrails.test.js), [`client/tests/validation.test.js`](../client/tests/validation.test.js), [`README.md`](../README.md)

## Commands
```bash
cd server
npm test
npm run eval:day26 -- --mock
# Or with LLM_API_KEY configured in server/.env:
npm run eval:day26
```
