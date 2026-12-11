# Day 20 — Core AI Pipeline, Part 1 (Chunking & Embeddings)

> **ALTA Builder 30 — Track B (AI Pipeline, Part 1)**  
> **Deliverable:** First pipeline stage working on sample data (`parse/text -> overlapping page-tagged chunks -> vector embeddings`).

## 1. Files Added / Updated
- **Embedding Config:** [`server/config/env.js`](../server/config/env.js) (`getEmbeddingConfig` resolving provider defaults + optional `EMBEDDING_PROVIDER`, `EMBEDDING_MODEL`, `EMBEDDING_API_KEY`, `EMBEDDING_BASE_URL` overrides) & [`server/.env.example`](../server/.env.example)
- **Chunking Service:** [`server/services/chunkingService.js`](../server/services/chunkingService.js) (`splitTextIntoChunks`, `chunkDocumentPages`, `ChunkingError`)
- **Embedding Service:** [`server/services/embeddingService.js`](../server/services/embeddingService.js) (`embedTexts`, `embedText`, `embedChunks`, `cosineSimilarity`, `createDeterministicEmbedding`)
- **Pipeline Part 1 Orchestrator:** [`server/services/ingestionPipelineService.js`](../server/services/ingestionPipelineService.js) (`runChunkAndEmbedPipeline`)
- **Preview API Endpoint:** `POST /api/ai/pipeline/chunk-embed` in [`server/controllers/aiController.js`](../server/controllers/aiController.js), [`server/routes/aiRoutes.js`](../server/routes/aiRoutes.js), [`server/utils/validation.js`](../server/utils/validation.js), and [`server/server.js`](../server/server.js)
- **Sample Data & Runner:** [`server/samples/sample-documents.json`](../server/samples/sample-documents.json), [`server/scripts/runPipelinePart1Sample.js`](../server/scripts/runPipelinePart1Sample.js), and [`server/samples/pipeline-part1-output.json`](../server/samples/pipeline-part1-output.json)
- **Automated Tests:** [`server/tests/pipelinePart1.test.js`](../server/tests/pipelinePart1.test.js)

## 2. Pipeline Design (Part 1)
1. **Page-Aware Overlapping Chunking (`chunkDocumentPages`):**
   - Processes each non-empty page independently so every chunk keeps its authoritative `pageNumber` alongside sequential `chunkIndex`, `chunkId` (`C1`, `C2`, ...), `documentTitle`, `charStart`, `charEnd`, `charCount`, and `wordCount`.
   - Defaults to `chunkSize = 600` characters and `chunkOverlap = 100` characters (configurable within `100..2000` and `0..chunkSize-1`).
   - Splits at natural paragraph, newline, sentence, or word boundaries, and snaps overlap start offsets to whole-word boundaries so chunks do not begin mid-word.
2. **Server-Side Vector Embeddings (`embedTexts` / `embedChunks`):**
   - Supports Gemini (`:batchEmbedContents` with `gemini-embedding-001`) and OpenAI-compatible (`/embeddings` with `text-embedding-3-small`) wire formats.
   - Enforces batching, request timeouts (`LLM_TIMEOUT_MS`), consistent vector dimensions, and secret redaction via `redactSecrets`.
   - Keeps `LLM_API_KEY` / `EMBEDDING_API_KEY` strictly on the server (returning `503 LLM_NOT_CONFIGURED` if missing in live mode).

## 3. Sample Run Verification (`--mock`)
Running `npm run pipeline:part1 -- --mock --write` executes Part 1 on 2 multi-page sample documents (`docpulse-architecture-guide.md` and `security-and-auth-spec.md`), producing 8 normalized 64-dim chunks and verifying that each document's sample query achieves highest cosine similarity against the expected ground-truth page (`C2` page 2 at `0.4196` and `C1` page 1 at `0.5506`).

## 4. Running Locally
```bash
cd server

# Run automated unit + HTTP integration tests
npm test

# Run Day 20 sample pipeline in offline deterministic mock mode
npm run pipeline:part1 -- --mock

# Run Day 20 sample pipeline against live embeddings API (requires LLM_API_KEY in server/.env)
npm run pipeline:part1
```
