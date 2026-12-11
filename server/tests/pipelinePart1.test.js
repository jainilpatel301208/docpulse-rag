import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getEmbeddingConfig } from '../config/env.js';
import {
  ChunkingError,
  chunkDocumentPages,
  splitTextIntoChunks,
} from '../services/chunkingService.js';
import {
  cosineSimilarity,
  createDeterministicEmbedding,
  embedChunks,
  embedText,
  embedTexts,
} from '../services/embeddingService.js';
import { runChunkAndEmbedPipeline } from '../services/ingestionPipelineService.js';
import { LlmServiceError } from '../services/llmService.js';
import { app } from '../server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE_DOCS_PATH = path.resolve(__dirname, '../samples/sample-documents.json');

let server;
let baseUrl;

before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('getEmbeddingConfig resolves provider defaults and EMBEDDING_* overrides', () => {
  const geminiCfg = getEmbeddingConfig({ LLM_PROVIDER: 'gemini', LLM_API_KEY: 'gem-key' });
  assert.equal(geminiCfg.provider, 'gemini');
  assert.equal(geminiCfg.wireFormat, 'gemini');
  assert.equal(geminiCfg.model, 'gemini-embedding-001');
  assert.equal(geminiCfg.configured, true);

  const openaiCfg = getEmbeddingConfig({
    LLM_PROVIDER: 'groq',
    LLM_API_KEY: 'groq-key',
    EMBEDDING_PROVIDER: 'openai',
    EMBEDDING_API_KEY: 'oai-key',
    EMBEDDING_MODEL: 'text-embedding-3-large',
  });
  assert.equal(openaiCfg.provider, 'openai');
  assert.equal(openaiCfg.wireFormat, 'openai');
  assert.equal(openaiCfg.apiKey, 'oai-key');
  assert.equal(openaiCfg.model, 'text-embedding-3-large');
  assert.equal(openaiCfg.configured, true);

  const groqNoEmbed = getEmbeddingConfig({ LLM_PROVIDER: 'groq', LLM_API_KEY: 'groq-key' });
  assert.equal(groqNoEmbed.model, '');
  assert.equal(groqNoEmbed.configured, false);
});

test('splitTextIntoChunks and chunkDocumentPages preserve page metadata, overlap, and word boundaries', () => {
  const longPage =
    'DocPulse extracts clean text from PDF pages and splits content into overlapping chunks. ' +
    'Each chunk keeps its page number, chunk index, and document title metadata. ' +
    'Overlapping windows prevent critical facts from being severed across chunk boundaries.';

  const segments = splitTextIntoChunks(longPage, { chunkSize: 120, chunkOverlap: 30 });
  assert.ok(segments.length >= 2);
  for (const seg of segments) {
    assert.ok(seg.content.length <= 120);
    assert.ok(seg.wordCount > 0);
  }
  // Ensure second chunk does not start mid-word
  assert.equal(/^[a-zA-Z0-9]/.test(segments[1].content), true);

  const chunked = chunkDocumentPages({
    documentTitle: 'guide.pdf',
    documentId: 'doc-123',
    userId: 'user-456',
    chunkSize: 120,
    chunkOverlap: 30,
    pages: [
      { pageNumber: 1, text: longPage },
      { pageNumber: 2, text: '   ' },
      { pageNumber: 3, text: 'Page three discusses vector similarity and citation anchoring.' },
    ],
  });

  assert.equal(chunked.pageCount, 2);
  assert.equal(chunked.chunks[0].chunkId, 'C1');
  assert.equal(chunked.chunks[0].chunkIndex, 0);
  assert.equal(chunked.chunks[0].pageNumber, 1);
  assert.equal(chunked.chunks[0].documentId, 'doc-123');
  assert.equal(chunked.chunks[0].userId, 'user-456');

  const lastChunk = chunked.chunks[chunked.chunks.length - 1];
  assert.equal(lastChunk.pageNumber, 3);
  assert.equal(lastChunk.chunkIndex, chunked.totalChunks - 1);
  assert.equal(lastChunk.chunkId, `C${chunked.totalChunks}`);
});

test('chunkDocumentPages handles single unbroken token and rejects invalid chunk parameters', () => {
  const unbroken = 'a'.repeat(250);
  const segments = splitTextIntoChunks(unbroken, { chunkSize: 100, chunkOverlap: 20 });
  assert.equal(segments.length, 3);

  assert.throws(
    () => chunkDocumentPages({ cleanedText: '   ', chunkSize: 200, chunkOverlap: 20 }),
    (err) => err instanceof ChunkingError && err.code === 'EMPTY_DOCUMENT_TEXT'
  );
  assert.throws(
    () => chunkDocumentPages({ cleanedText: 'Valid text long enough.', chunkSize: 50, chunkOverlap: 10 }),
    (err) => err instanceof ChunkingError && err.code === 'INVALID_CHUNK_SIZE'
  );
  assert.throws(
    () => chunkDocumentPages({ cleanedText: 'Valid text long enough.', chunkSize: 200, chunkOverlap: 200 }),
    (err) => err instanceof ChunkingError && err.code === 'INVALID_CHUNK_OVERLAP'
  );
});

test('embedTexts returns 503 when key is missing and formats Gemini & OpenAI requests cleanly', async () => {
  await assert.rejects(
    () =>
      embedTexts(['hello world'], {}, {
        config: { provider: 'gemini', wireFormat: 'gemini', apiKey: '', baseUrl: 'https://example.com', model: 'gemini-embedding-001', timeoutMs: 5000 },
      }),
    (err) => err instanceof LlmServiceError && err.statusCode === 503 && err.code === 'LLM_NOT_CONFIGURED'
  );

  let geminiCapture;
  const geminiResult = await embedTexts(
    ['chunk one', 'chunk two'],
    { batchSize: 1 },
    {
      config: {
        provider: 'gemini',
        wireFormat: 'gemini',
        apiKey: 'secret-gem-key',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-embedding-001',
        timeoutMs: 5000,
      },
      fetchImpl: async (url, init) => {
        if (!geminiCapture) geminiCapture = { url, init, body: JSON.parse(init.body) };
        return new Response(
          JSON.stringify({ embeddings: [{ values: [0.6, 0.8] }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    }
  );

  assert.equal(geminiCapture.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents');
  assert.equal(geminiCapture.init.headers['x-goog-api-key'], 'secret-gem-key');
  assert.equal(geminiCapture.body.requests[0].taskType, 'RETRIEVAL_DOCUMENT');
  assert.equal(geminiResult.embeddings.length, 2);
  assert.equal(geminiResult.dimensions, 2);

  // OpenAI out-of-order response indices should be sorted properly
  const openaiResult = await embedText(
    'query text',
    {},
    {
      config: {
        provider: 'openai',
        wireFormat: 'openai',
        apiKey: 'secret-oai-key',
        baseUrl: 'https://api.openai.com/v1',
        model: 'text-embedding-3-small',
        timeoutMs: 5000,
      },
      fetchImpl: async (url, init) => {
        assert.equal(url, 'https://api.openai.com/v1/embeddings');
        assert.equal(init.headers.Authorization, 'Bearer secret-oai-key');
        return new Response(
          JSON.stringify({
            model: 'text-embedding-3-small',
            data: [{ index: 0, embedding: [0.1, 0.2, 0.3] }],
            usage: { prompt_tokens: 3, total_tokens: 3 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    }
  );
  assert.deepEqual(openaiResult.embedding, [0.1, 0.2, 0.3]);
  assert.equal(openaiResult.usage.totalTokens, 3);
});

test('embedTexts redacts secrets on upstream errors and handles timeouts', async () => {
  await assert.rejects(
    () =>
      embedTexts(['test chunk'], {}, {
        config: {
          provider: 'openai',
          wireFormat: 'openai',
          apiKey: 'sk-super-secret-999',
          baseUrl: 'https://api.openai.com/v1',
          model: 'text-embedding-3-small',
          timeoutMs: 5000,
        },
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ error: { message: 'Invalid key sk-super-secret-999 and Bearer tok-xyz' } }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          ),
      }),
    (err) => {
      assert.ok(err instanceof LlmServiceError);
      assert.equal(err.code, 'LLM_UPSTREAM_ERROR');
      assert.equal(err.message.includes('sk-super-secret-999'), false);
      assert.equal(err.message.includes('tok-xyz'), false);
      assert.equal(err.message.includes('[REDACTED]'), true);
      return true;
    }
  );

  await assert.rejects(
    () =>
      embedTexts(['timeout chunk'], { timeoutMs: 15 }, {
        config: {
          provider: 'gemini',
          wireFormat: 'gemini',
          apiKey: 'gem-key',
          baseUrl: 'https://example.com',
          model: 'gemini-embedding-001',
          timeoutMs: 15,
        },
        fetchImpl: (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => {
              const abortErr = new Error('Aborted');
              abortErr.name = 'AbortError';
              reject(abortErr);
            });
          }),
      }),
    (err) => err instanceof LlmServiceError && err.statusCode === 504 && err.code === 'LLM_TIMEOUT'
  );
});

test('createDeterministicEmbedding produces unit vectors with semantic similarity ordering', () => {
  const queryVec = createDeterministicEmbedding('JWT authentication and MongoDB document isolation');
  const relevantVec = createDeterministicEmbedding('Track A JWT middleware isolates user documents in MongoDB.');
  const unrelatedVec = createDeterministicEmbedding('Chocolate cake recipe with vanilla frosting and strawberries.');

  const simRelevant = cosineSimilarity(queryVec, relevantVec);
  const simUnrelated = cosineSimilarity(queryVec, unrelatedVec);
  assert.ok(simRelevant > simUnrelated, `Expected ${simRelevant} > ${simUnrelated}`);
});

test('runChunkAndEmbedPipeline processes Day 20 sample documents end-to-end', async () => {
  const sampleDocs = JSON.parse(fs.readFileSync(SAMPLE_DOCS_PATH, 'utf8'));
  assert.ok(sampleDocs.length >= 2);

  for (const doc of sampleDocs) {
    const result = await runChunkAndEmbedPipeline(
      {
        title: doc.title,
        pages: doc.pages,
        chunkSize: doc.chunkSize,
        chunkOverlap: doc.chunkOverlap,
      },
      {
        embedChunksFn: async (chunks) => ({
          chunks: chunks.map((chunk) => ({
            ...chunk,
            embedding: createDeterministicEmbedding(chunk.content, 64),
            embeddingDimensions: 64,
            embeddingModel: 'mock-hashed-embedding-v1',
          })),
          stats: {
            chunkCount: chunks.length,
            dimensions: 64,
            model: 'mock-hashed-embedding-v1',
            provider: 'mock',
            usage: { promptTokens: 0, totalTokens: 0 },
            latencyMs: 1,
          },
        }),
      }
    );

    assert.equal(result.document.title, doc.title);
    assert.equal(result.document.pageCount, doc.pages.length);
    assert.ok(result.chunks.length >= 2);
    assert.equal(result.embedding.dimensions, 64);

    const queryVec = createDeterministicEmbedding(doc.sampleQuery, 64);
    const scores = result.chunks.map((chunk) => cosineSimilarity(queryVec, chunk.embedding));
    assert.ok(Math.max(...scores) > 0.25);
  }
});

test('embedChunks attaches vectors and POST /api/ai/pipeline/chunk-embed validates inputs cleanly', async () => {
  const chunkRes = await embedChunks(
    [
      { chunkId: 'C1', content: 'DocPulse chunks PDFs cleanly.' },
      { chunkId: 'C2', content: 'Embeddings enable semantic search.' },
    ],
    {},
    {
      config: {
        provider: 'openai',
        wireFormat: 'openai',
        apiKey: 'oai-test',
        baseUrl: 'https://api.openai.com/v1',
        model: 'text-embedding-3-small',
        timeoutMs: 5000,
      },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            data: [
              { index: 1, embedding: [0.4, 0.5] },
              { index: 0, embedding: [0.1, 0.2] },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
    }
  );
  assert.deepEqual(chunkRes.chunks[0].embedding, [0.1, 0.2]);
  assert.deepEqual(chunkRes.chunks[1].embedding, [0.4, 0.5]);

  // Missing input -> 400
  const missingRes = await fetch(`${baseUrl}/api/ai/pipeline/chunk-embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(missingRes.status, 400);
  const missingBody = await missingRes.json();
  assert.equal(missingBody.code, 'MISSING_INPUT');

  // Invalid chunkSize -> 400
  const badChunkRes = await fetch(`${baseUrl}/api/ai/pipeline/chunk-embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Valid document text with enough characters.', chunkSize: 20 }),
  });
  assert.equal(badChunkRes.status, 400);
  const badChunkBody = await badChunkRes.json();
  assert.equal(badChunkBody.code, 'INVALID_PIPELINE_INPUT');

  // Valid text without configured LLM_API_KEY -> 503 LLM_NOT_CONFIGURED
  const originalKey = process.env.LLM_API_KEY;
  delete process.env.LLM_API_KEY;
  try {
    const noKeyRes = await fetch(`${baseUrl}/api/ai/pipeline/chunk-embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'notes.txt',
        text: 'DocPulse splits cleaned text into overlapping chunks before generating embeddings.',
      }),
    });
    assert.equal(noKeyRes.status, 503);
    const noKeyBody = await noKeyRes.json();
    assert.equal(noKeyBody.code, 'LLM_NOT_CONFIGURED');
  } finally {
    if (originalKey !== undefined) {
      process.env.LLM_API_KEY = originalKey;
    }
  }
});
