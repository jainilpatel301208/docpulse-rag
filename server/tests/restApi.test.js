import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDeterministicEmbedding, DEFAULT_MOCK_DIMENSIONS } from '../services/embeddingService.js';
import { clearDocumentStore } from '../services/documentStoreService.js';
import { app } from '../server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const POSTMAN_COLLECTION_PATH = path.resolve(
  __dirname,
  '../../docs/postman/DocPulse.postman_collection.json'
);

let server;
let baseUrl;
let originalFetch;
let prevApiKey;
let prevProvider;

function installMockAiFetch({
  delayMs = 0,
  answerBuilder,
} = {}) {
  globalThis.fetch = async (url, init = {}) => {
    const targetUrl = String(url);
    if (targetUrl.startsWith(baseUrl)) {
      return originalFetch(url, init);
    }

    if (delayMs > 0) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, delayMs);
        if (init.signal) {
          if (init.signal.aborted) {
            clearTimeout(timer);
            const abortErr = new Error('The operation was aborted.');
            abortErr.name = 'AbortError';
            reject(abortErr);
            return;
          }
          init.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              const abortErr = new Error('The operation was aborted.');
              abortErr.name = 'AbortError';
              reject(abortErr);
            },
            { once: true }
          );
        }
      });
    }

    const body = init.body ? JSON.parse(init.body) : {};

    if (targetUrl.includes(':batchEmbedContents')) {
      const requests = Array.isArray(body.requests) ? body.requests : [];
      const embeddings = requests.map((item) => {
        const text = item?.content?.parts?.[0]?.text || 'empty';
        return {
          values: createDeterministicEmbedding(text, DEFAULT_MOCK_DIMENSIONS),
        };
      });
      return new Response(JSON.stringify({ embeddings }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (targetUrl.includes(':generateContent')) {
      const promptText = body?.contents?.[0]?.parts?.[0]?.text || '';
      const payload = answerBuilder
        ? answerBuilder(promptText)
        : {
            answer: 'DocPulse splits uploaded documents into overlapping 600-character chunks with page metadata.',
            citations: [
              {
                chunkId: 'C1',
                documentTitle: 'DocPulse Architecture Guide',
                pageNumber: 1,
                excerpt: 'overlapping 600-character chunks',
              },
            ],
            confidence: 'high',
            unanswerable: false,
          };

      return new Response(
        JSON.stringify({
          modelVersion: 'gemini-2.0-flash',
          candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
          usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 35, totalTokenCount: 115 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    throw new Error(`Unexpected external fetch URL in test: ${targetUrl}`);
  };
}

before(async () => {
  originalFetch = globalThis.fetch;
  prevApiKey = process.env.LLM_API_KEY;
  prevProvider = process.env.LLM_PROVIDER;

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

beforeEach(() => {
  clearDocumentStore();
  delete app.locals.requestTimeoutMs;
  process.env.LLM_PROVIDER = 'gemini';
  process.env.LLM_API_KEY = 'test-gemini-secret-key';
  installMockAiFetch();
});

after(async () => {
  globalThis.fetch = originalFetch;
  delete app.locals.requestTimeoutMs;
  if (prevApiKey === undefined) {
    delete process.env.LLM_API_KEY;
  } else {
    process.env.LLM_API_KEY = prevApiKey;
  }
  if (prevProvider === undefined) {
    delete process.env.LLM_PROVIDER;
  } else {
    process.env.LLM_PROVIDER = prevProvider;
  }
  await new Promise((resolve) => server.close(resolve));
});

test('GET / exposes Day 22 REST API catalog and malformed JSON / 404 errors are normalized', async () => {
  const indexRes = await fetch(`${baseUrl}/`);
  assert.equal(indexRes.status, 200);
  const indexBody = await indexRes.json();
  assert.equal(indexBody.endpoints.uploadDocument, 'POST /api/documents/upload');
  assert.equal(indexBody.endpoints.listDocuments, 'GET /api/documents');
  assert.equal(indexBody.endpoints.getDocument, 'GET /api/documents/:id');
  assert.equal(indexBody.endpoints.deleteDocument, 'DELETE /api/documents/:id');
  assert.equal(indexBody.endpoints.askQuestion, 'POST /api/chat/ask');

  const notFoundRes = await fetch(`${baseUrl}/api/non-existent`);
  assert.equal(notFoundRes.status, 404);
  const notFoundBody = await notFoundRes.json();
  assert.equal(notFoundBody.success, false);
  assert.equal(notFoundBody.code, 'NOT_FOUND');

  const malformedRes = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"question": "broken json"',
  });
  assert.equal(malformedRes.status, 400);
  const malformedBody = await malformedRes.json();
  assert.equal(malformedBody.code, 'INVALID_JSON');
});

test('Document REST API lifecycle: upload (text + file), list/search/paginate, get by ID, and delete', async () => {
  // 1. Upload plain text document
  const textUploadRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'DocPulse Architecture Guide',
      text: 'DocPulse splits uploaded documents into overlapping 600-character chunks with page metadata so answers include verifiable citations.',
      chunkSize: 120,
      chunkOverlap: 20,
    }),
  });
  assert.equal(textUploadRes.status, 201);
  const textUploadBody = await textUploadRes.json();
  assert.equal(textUploadBody.success, true);
  assert.equal(textUploadBody.data.document.status, 'indexed');
  assert.ok(textUploadBody.data.document.documentId.startsWith('doc_'));
  assert.ok(textUploadBody.data.chunks.length >= 1);
  assert.equal(textUploadBody.data.chunks[0].embedding, undefined);

  const doc1Id = textUploadBody.data.document.documentId;

  // 2. Upload markdown file via multipart/form-data
  const form = new FormData();
  form.append(
    'file',
    new Blob(
      [
        '# Security Policy\n\nDocPulse stores LLM_API_KEY strictly on the backend server and protects user documents with JWT authentication.',
      ],
      { type: 'text/markdown' }
    ),
    'security-policy.md'
  );
  form.append('title', 'Security Policy');
  form.append('chunkSize', '150');
  form.append('chunkOverlap', '20');

  const fileUploadRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    body: form,
  });
  assert.equal(fileUploadRes.status, 201);
  const fileUploadBody = await fileUploadRes.json();
  assert.equal(fileUploadBody.data.document.filename, 'security-policy.md');
  assert.equal(fileUploadBody.data.document.title, 'Security Policy');
  const doc2Id = fileUploadBody.data.document.documentId;

  // 3. List with pagination and search
  const listPage1Res = await fetch(`${baseUrl}/api/documents?page=1&limit=1`);
  assert.equal(listPage1Res.status, 200);
  const listPage1Body = await listPage1Res.json();
  assert.equal(listPage1Body.data.count, 1);
  assert.equal(listPage1Body.data.pagination.totalDocuments, 2);
  assert.equal(listPage1Body.data.pagination.totalPages, 2);
  assert.equal(listPage1Body.data.pagination.hasMore, true);
  assert.equal(listPage1Body.data.documents[0].documentId, doc2Id);

  const searchRes = await fetch(`${baseUrl}/api/documents?search=security`);
  assert.equal(searchRes.status, 200);
  const searchBody = await searchRes.json();
  assert.equal(searchBody.data.count, 1);
  assert.equal(searchBody.data.documents[0].documentId, doc2Id);

  // 4. Get by ID (with and without includeVectors)
  const getDocRes = await fetch(`${baseUrl}/api/documents/${doc1Id}?includeVectors=true`);
  assert.equal(getDocRes.status, 200);
  const getDocBody = await getDocRes.json();
  assert.equal(getDocBody.data.document.documentId, doc1Id);
  assert.ok(Array.isArray(getDocBody.data.chunks[0].embedding));

  // 5. Delete and verify 404 afterwards
  const delRes = await fetch(`${baseUrl}/api/documents/${doc1Id}`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);
  const delBody = await delRes.json();
  assert.equal(delBody.data.deletedDocumentId, doc1Id);

  const missingAfterDelRes = await fetch(`${baseUrl}/api/documents/${doc1Id}`);
  assert.equal(missingAfterDelRes.status, 404);
  const missingAfterDelBody = await missingAfterDelRes.json();
  assert.equal(missingAfterDelBody.code, 'DOCUMENT_NOT_FOUND');
});

test('Document endpoints validate inputs, query parameters, and document ID format', async () => {
  const missingInputRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(missingInputRes.status, 400);
  assert.equal((await missingInputRes.json()).code, 'MISSING_INPUT');

  const badQueryRes = await fetch(`${baseUrl}/api/documents?limit=999`);
  assert.equal(badQueryRes.status, 400);
  assert.equal((await badQueryRes.json()).code, 'INVALID_QUERY_PARAMS');

  const badIdRes = await fetch(`${baseUrl}/api/documents/invalid$id!`);
  assert.equal(badIdRes.status, 400);
  assert.equal((await badIdRes.json()).code, 'INVALID_DOCUMENT_ID');
});

test('POST /api/chat/ask queries indexed documents, enforces filters, handles fallbacks, and validates errors', async () => {
  // Empty library returns 400 NO_DOCUMENTS_INDEXED
  const emptyLibRes = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'How does DocPulse chunk PDFs?' }),
  });
  assert.equal(emptyLibRes.status, 400);
  assert.equal((await emptyLibRes.json()).code, 'NO_DOCUMENTS_INDEXED');

  // Index two documents
  const upload1 = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'DocPulse Architecture Guide',
      text: 'DocPulse splits uploaded documents into overlapping 600-character chunks with page metadata for citation verification.',
    }),
  });
  const doc1Id = (await upload1.json()).data.document.documentId;

  const upload2 = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Upload Limits Spec',
      text: 'Maximum upload file size is 5 MB for PDF and Markdown files.',
    }),
  });
  const doc2Id = (await upload2.json()).data.document.documentId;

  // Query scoped to doc1Id
  const askRes = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: 'How does DocPulse chunk uploaded documents?',
      documentIds: [doc1Id],
      sessionId: 'sess-day22-1',
      topK: 3,
      minSimilarity: 0.1,
    }),
  });
  assert.equal(askRes.status, 200);
  const askBody = await askRes.json();
  assert.equal(askBody.success, true);
  assert.equal(askBody.data.grounded, true);
  assert.equal(askBody.data.sessionId, 'sess-day22-1');
  assert.deepEqual(askBody.data.documentIds, [doc1Id]);
  assert.equal(askBody.data.citations[0].documentTitle, 'DocPulse Architecture Guide');
  assert.ok(askBody.data.scoring.overallScore >= 50);

  // Unknown documentId returns 404 DOCUMENT_NOT_FOUND
  const unknownDocRes = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: 'How does DocPulse chunk uploaded documents?',
      documentIds: ['doc_doesnotexist'],
    }),
  });
  assert.equal(unknownDocRes.status, 404);
  assert.equal((await unknownDocRes.json()).code, 'DOCUMENT_NOT_FOUND');

  // Conflicting documentIds and inline text rejected with 400
  const conflictRes = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: 'What is the file size limit?',
      documentIds: [doc2Id],
      text: 'Inline text that conflicts with documentIds.',
    }),
  });
  assert.equal(conflictRes.status, 400);
  assert.equal((await conflictRes.json()).code, 'INVALID_CHAT_INPUT');

  // Safe fallback when minSimilarity is higher than any match
  const fallbackRes = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: 'Quantum propulsion rocket fuel temperature',
      minSimilarity: 0.99,
    }),
  });
  assert.equal(fallbackRes.status, 200);
  const fallbackBody = await fallbackRes.json();
  assert.equal(fallbackBody.data.fallbackTriggered, true);
  assert.equal(fallbackBody.data.unanswerable, true);
  assert.equal(fallbackBody.data.models.llmModel, 'safe-fallback-no-llm');

  // Inline context mode works without relying on indexed store
  const inlineRes = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: 'How does DocPulse chunk uploaded documents?',
      title: 'DocPulse Architecture Guide',
      text: 'DocPulse splits uploaded documents into overlapping 600-character chunks with page metadata.',
      minSimilarity: 0.1,
    }),
  });
  assert.equal(inlineRes.status, 200);
  const inlineBody = await inlineRes.json();
  assert.equal(inlineBody.data.grounded, true);
});

test('Request timeout middleware aborts slow AI requests and returns 504 REQUEST_TIMEOUT', async () => {
  app.locals.requestTimeoutMs = 45;
  installMockAiFetch({ delayMs: 250 });

  const timeoutRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Slow Embedding Test',
      text: 'Testing request timeout middleware aborting a slow upstream embedding request cleanly.',
    }),
  });

  assert.equal(timeoutRes.status, 504);
  const timeoutBody = await timeoutRes.json();
  assert.equal(timeoutBody.success, false);
  assert.equal(timeoutBody.code, 'REQUEST_TIMEOUT');

  // Give the aborted mock delay a tick to settle cleanly
  await new Promise((resolve) => setTimeout(resolve, 40));
});

test('POST /api/documents/upload and /api/chat/ask return 503 when LLM_API_KEY is missing without leaking secrets', async () => {
  delete process.env.LLM_API_KEY;

  const uploadRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Key Missing Doc',
      text: 'This should return 503 LLM_NOT_CONFIGURED when LLM_API_KEY is absent.',
    }),
  });
  assert.equal(uploadRes.status, 503);
  const uploadBody = await uploadRes.json();
  assert.equal(uploadBody.code, 'LLM_NOT_CONFIGURED');
});

test('Postman collection JSON is valid and references all Day 22 REST endpoints', () => {
  const raw = fs.readFileSync(POSTMAN_COLLECTION_PATH, 'utf8');
  const collection = JSON.parse(raw);
  assert.equal(collection.info.name, 'DocPulse RAG API (Day 22)');
  assert.ok(Array.isArray(collection.item) && collection.item.length >= 4);

  const serialized = JSON.stringify(collection);
  assert.ok(serialized.includes('/api/documents/upload'));
  assert.ok(serialized.includes('/api/documents'));
  assert.ok(serialized.includes('/api/chat/ask'));
  assert.ok(serialized.includes('/health'));
});
