# Day 21 — Core AI Pipeline, Part 2 (Retrieval, Answering & Scoring)

> **ALTA Builder 30 — Track B (AI Pipeline, Part 2)**  
> **Deliverable:** Complete RAG pipeline returning grounded, cited answers with retrieval & answer-quality scoring.

## 1. Files Added / Updated
- **Text Tokenization Utility:** [`server/utils/textTokens.js`](../server/utils/textTokens.js) (`tokenizeMeaningfulTerms`, `normalizeForMatching`, `computeKeywordOverlap`)
- **Vector Retrieval Service:** [`server/services/retrievalService.js`](../server/services/retrievalService.js) (`retrieveTopKChunks`, `retrieveForQuestion`, `RetrievalError`)
- **RAG Answer Scoring Service:** [`server/services/scoringService.js`](../server/services/scoringService.js) (`scoreRagAnswer` evaluating retrieval strength, citation excerpt fidelity, answer lexical grounding, confidence alignment, and composite `0..100` verdict)
- **Full Pipeline Orchestrator:** [`server/services/ragPipelineService.js`](../server/services/ragPipelineService.js) (`runFullRagPipeline` connecting Part 1 chunk+embed -> query embedding -> Top-K retrieval -> grounded JSON Q&A / safe fallback -> citation enrichment -> scoring)
- **Preview Query Endpoint & Validation:** `POST /api/ai/pipeline/rag` in [`server/controllers/aiController.js`](../server/controllers/aiController.js), [`server/routes/aiRoutes.js`](../server/routes/aiRoutes.js), [`server/utils/validation.js`](../server/utils/validation.js), and [`server/server.js`](../server/server.js)
- **Sample Runner & Output:** [`server/scripts/runPipelinePart2Sample.js`](../server/scripts/runPipelinePart2Sample.js), [`server/samples/pipeline-part2-output.json`](../server/samples/pipeline-part2-output.json), and `pipeline:part2` script in [`server/package.json`](../server/package.json)
- **Automated Tests:** [`server/tests/pipelinePart2.test.js`](../server/tests/pipelinePart2.test.js)

## 2. Pipeline Design (Part 2)
1. **Top-K Retrieval & Isolation (`retrieveTopKChunks` / `retrieveForQuestion`):**
   - Embeds the user's question with `taskType: 'RETRIEVAL_QUERY'`.
   - Applies optional `userId` and `documentIds` scoping before scoring candidate chunks by cosine similarity (with meaningful-term lexical overlap as a deterministic tie-breaker).
   - Filters candidates below `minSimilarity` (default `0.2`), selects Top-K (default `4`), and assigns sequential prompt IDs (`C1..Ck`) while preserving `sourceChunkId`, `documentId`, `documentTitle`, `pageNumber`, and `chunkIndex`.
2. **Grounded Answering & Low-Context Guardrail (`runFullRagPipeline`):**
   - If zero chunks pass `minSimilarity`, the pipeline short-circuits before calling the LLM (`model: "safe-fallback-no-llm"`) and returns `unanswerable: true`, `confidence: "low"`, `citations: []`, and `fallbackTriggered: true`.
   - Otherwise, it invokes `askStructuredQa` (Day 18 strict JSON schema + citation validation) and enriches every citation with `sourceChunkId`, `chunkIndex`, and `similarity`.
3. **Answer & Match Scoring (`scoreRagAnswer`):**
   - **Retrieval Score (`0..1`):** Normalized similarity across cited chunks and top retrieved chunk.
   - **Citation Fidelity (`0..1`):** Verifies each cited `excerpt` against its source chunk (`exact_substring` = `1.0`, or meaningful-term overlap ratio).
   - **Answer Grounding (`0..1`):** Fraction of meaningful terms in the answer supported by the cited/retrieved chunks.
   - **Confidence Alignment (`0..1`):** Checks whether `high`/`medium`/`low` confidence matches observed evidence strength.
   - **Overall Score (`0..100`) & Verdict:** `grounded`, `partially_grounded`, `weakly_grounded`, `abstained`, or `safe_fallback`.

## 3. Sample Run Verification (`--mock`)
Running `npm run pipeline:part2 -- --mock --write` executes the full pipeline across 5 queries on the Day 20 sample documents (`docpulse-architecture-guide.md` and `security-and-auth-spec.md`):
- `q1-chunking-pages`: `grounded` (`overallScore: 82`, `topScore: 0.4482`, cites pages 1 and 2 of `docpulse-architecture-guide.md`)
- `q2-secrets-and-jwt`: `grounded` (`overallScore: 87`, `topScore: 0.5506`, cites pages 1 and 2 of `security-and-auth-spec.md`)
- `q3-cross-doc-limits-delete`: `grounded` (`overallScore: 87`, `topScore: 0.5766`, cites `security-and-auth-spec.md` page 2)
- `q4-unanswerable-pricing`: `abstained` (`overallScore: 80`, `unanswerable: true`, `citations: []`)
- `q5-threshold-fallback`: `safe_fallback` (`overallScore: 100`, `fallbackTriggered: true`, `matchedCount: 0`, LLM skipped)

## 4. Running Locally
```bash
cd server

# Run automated unit + HTTP integration tests
npm test

# Run Day 21 full RAG pipeline in offline deterministic mock mode
npm run pipeline:part2 -- --mock

# Run Day 21 full RAG pipeline against live embeddings + LLM API (requires LLM_API_KEY in server/.env)
npm run pipeline:part2
```
