import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { createDeterministicEmbedding, DEFAULT_MOCK_DIMENSIONS } from '../services/embeddingService.js';
import User from '../models/User.js';
import Document from '../models/Document.js';
import Chunk from '../models/Chunk.js';
import ChatSession from '../models/ChatSession.js';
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
let dbReadyState = 1;

const store = {
  users: [],
  documents: [],
  chunks: [],
  sessions: [],
};

const originals = {
  userFindOne: User.findOne,
  userCreate: User.create,
  userFindById: User.findById,
  docCreate: Document.create,
  docFindOne: Document.findOne,
  docFind: Document.find,
  docCountDocuments: Document.countDocuments,
  docDeleteOne: Document.deleteOne,
  chunkInsertMany: Chunk.insertMany,
  chunkFind: Chunk.find,
  chunkDeleteMany: Chunk.deleteMany,
  sessFindOne: ChatSession.findOne,
  sessCreate: ChatSession.create,
  sessFind: ChatSession.find,
  sessCountDocuments: ChatSession.countDocuments,
  sessDeleteOne: ChatSession.deleteOne,
};

function matchesCondition(doc, cond) {
  if (!cond || typeof cond !== 'object') return true;
  if (cond.$or) return cond.$or.some((sub) => matchesCondition(doc, sub));
  for (const [key, expected] of Object.entries(cond)) {
    const val = key.includes('.')
      ? key.split('.').reduce((acc, part) => (Array.isArray(acc) ? acc.map((x) => x?.[part]) : acc?.[part]), doc)
      : doc[key];

    if (expected && typeof expected === 'object' && '$in' in expected) {
      if (!expected.$in.map(String).includes(String(val))) return false;
    } else if (expected instanceof RegExp) {
      if (Array.isArray(val)) {
        if (!val.some((item) => expected.test(String(item || '')))) return false;
      } else if (!expected.test(String(val || ''))) {
        return false;
      }
    } else if (String(val) !== String(expected)) {
      return false;
    }
  }
  return true;
}

function makeQuery(resolver) {
  let sortSpec = null;
  let skipCount = 0;
  let limitCount = null;
  const q = {
    select() {
      return q;
    },
    sort(spec) {
      sortSpec = spec;
      return q;
    },
    skip(n) {
      skipCount = n;
      return q;
    },
    limit(n) {
      limitCount = n;
      return q;
    },
    then(onFulfilled, onRejected) {
      return Promise.resolve()
        .then(() => {
          let rows = resolver();
          if (Array.isArray(rows) && sortSpec) {
            const [[field, dir]] = Object.entries(sortSpec);
            rows = [...rows].sort((a, b) => {
              const av = a[field] instanceof Date ? a[field].getTime() : new Date(a[field]).getTime() || a[field];
              const bv = b[field] instanceof Date ? b[field].getTime() : new Date(b[field]).getTime() || b[field];
              return dir < 0 ? (bv > av ? 1 : bv < av ? -1 : 0) : av > bv ? 1 : av < bv ? -1 : 0;
            });
          }
          if (Array.isArray(rows) && skipCount > 0) {
            rows = rows.slice(skipCount);
          }
          if (Array.isArray(rows) && limitCount !== null) {
            rows = rows.slice(0, limitCount);
          }
          return rows;
        })
        .then(onFulfilled, onRejected);
    },
  };
  return q;
}

function installMockAiFetch({ delayMs = 0, answerBuilder } = {}) {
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

async function signupTestUser(username = 'rest_tester', email = 'rest@docpulse.dev') {
  const res = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username,
      email,
      password: 'Password123!',
    }),
  });
  const body = await res.json();
  assert.equal(res.status, 201);
  return body.token;
}

before(async () => {
  originalFetch = globalThis.fetch;
  prevApiKey = process.env.LLM_API_KEY;
  prevProvider = process.env.LLM_PROVIDER;

  Object.defineProperty(mongoose.connection, 'readyState', {
    get: () => dbReadyState,
    configurable: true,
  });

  User.findOne = (query) => {
    let includePw = false;
    const q = {
      select(fields) {
        if (fields === '+password') includePw = true;
        return q;
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve()
          .then(() => {
            const found = store.users.find((u) => matchesCondition(u, query));
            if (!found) return null;
            if (includePw) return found;
            const { password: _p, ...safe } = found;
            return safe;
          })
          .then(onFulfilled, onRejected);
      },
    };
    return q;
  };

  User.create = async ({ username, email, password }) => {
    const hashed = await bcrypt.hash(password, 4);
    const user = {
      _id: new mongoose.Types.ObjectId().toString(),
      username,
      email,
      password: hashed,
      createdAt: new Date().toISOString(),
      matchPassword: (entered) => bcrypt.compare(entered, hashed),
    };
    store.users.push(user);
    return user;
  };

  User.findById = (id) => ({
    select() {
      return Promise.resolve().then(() => {
        const found = store.users.find((u) => String(u._id) === String(id));
        if (!found) return null;
        const { password: _p, ...safe } = found;
        return safe;
      });
    },
  });

  let docTimeSeq = 0;
  Document.create = async (payload) => {
    const now = new Date(Date.now() + docTimeSeq++);
    const doc = {
      ...payload,
      _id: new mongoose.Types.ObjectId().toString(),
      createdAt: now,
      updatedAt: now,
    };
    store.documents.push(doc);
    return doc;
  };
  Document.findOne = (query) =>
    makeQuery(() => store.documents.find((d) => matchesCondition(d, query)) || null);
  Document.find = (query) => makeQuery(() => store.documents.filter((d) => matchesCondition(d, query)));
  Document.countDocuments = async (query) => store.documents.filter((d) => matchesCondition(d, query)).length;
  Document.deleteOne = async (query) => {
    store.documents = store.documents.filter((d) => !matchesCondition(d, query));
    return { deletedCount: 1 };
  };

  Chunk.insertMany = async (items) => {
    const inserted = items.map((c) => ({ ...c, _id: new mongoose.Types.ObjectId().toString() }));
    store.chunks.push(...inserted);
    return inserted;
  };
  Chunk.find = (query) => makeQuery(() => store.chunks.filter((c) => matchesCondition(c, query)));
  Chunk.deleteMany = async (query) => {
    store.chunks = store.chunks.filter((c) => !matchesCondition(c, query));
    return { deletedCount: 1 };
  };

  ChatSession.findOne = (query) =>
    makeQuery(() => store.sessions.find((s) => matchesCondition(s, query)) || null);
  ChatSession.create = async (payload) => {
    const now = new Date();
    const sess = {
      ...payload,
      _id: new mongoose.Types.ObjectId().toString(),
      createdAt: now,
      updatedAt: now,
      async save() {
        this.updatedAt = new Date();
        return this;
      },
    };
    store.sessions.push(sess);
    return sess;
  };
  ChatSession.find = (query) => makeQuery(() => store.sessions.filter((s) => matchesCondition(s, query)));
  ChatSession.countDocuments = async (query) => store.sessions.filter((s) => matchesCondition(s, query)).length;
  ChatSession.deleteOne = async (query) => {
    store.sessions = store.sessions.filter((s) => !matchesCondition(s, query));
    return { deletedCount: 1 };
  };

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

beforeEach(() => {
  store.users.length = 0;
  store.documents.length = 0;
  store.chunks.length = 0;
  store.sessions.length = 0;
  dbReadyState = 1;
  delete app.locals.requestTimeoutMs;
  process.env.LLM_PROVIDER = 'gemini';
  process.env.LLM_API_KEY = 'test-gemini-secret-key';
  installMockAiFetch();
});

after(async () => {
  globalThis.fetch = originalFetch;
  delete app.locals.requestTimeoutMs;
  User.findOne = originals.userFindOne;
  User.create = originals.userCreate;
  User.findById = originals.userFindById;
  Document.create = originals.docCreate;
  Document.findOne = originals.docFindOne;
  Document.find = originals.docFind;
  Document.countDocuments = originals.docCountDocuments;
  Document.deleteOne = originals.docDeleteOne;
  Chunk.insertMany = originals.chunkInsertMany;
  Chunk.find = originals.chunkFind;
  Chunk.deleteMany = originals.chunkDeleteMany;
  ChatSession.findOne = originals.sessFindOne;
  ChatSession.create = originals.sessCreate;
  ChatSession.find = originals.sessFind;
  ChatSession.countDocuments = originals.sessCountDocuments;
  ChatSession.deleteOne = originals.sessDeleteOne;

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

test('GET / exposes REST API catalog including auth/history, and malformed JSON / 404 / 401 errors are normalized', async () => {
  const indexRes = await fetch(`${baseUrl}/`);
  assert.equal(indexRes.status, 200);
  const indexBody = await indexRes.json();
  assert.equal(indexBody.endpoints.signup, 'POST /api/auth/signup');
  assert.equal(indexBody.endpoints.login, 'POST /api/auth/login');
  assert.equal(indexBody.endpoints.me, 'GET /api/auth/me');
  assert.equal(indexBody.endpoints.uploadDocument, 'POST /api/documents/upload');
  assert.equal(indexBody.endpoints.listDocuments, 'GET /api/documents');
  assert.equal(indexBody.endpoints.getDocument, 'GET /api/documents/:id');
  assert.equal(indexBody.endpoints.deleteDocument, 'DELETE /api/documents/:id');
  assert.equal(indexBody.endpoints.askQuestion, 'POST /api/chat/ask');
  assert.equal(indexBody.endpoints.askQuestionStream, 'POST /api/chat/ask/stream');
  assert.equal(indexBody.endpoints.chatHistory, 'GET /api/chat/history');

  const unauthRes = await fetch(`${baseUrl}/api/documents`);
  assert.equal(unauthRes.status, 401);
  assert.equal((await unauthRes.json()).code, 'UNAUTHORIZED');

  const notFoundRes = await fetch(`${baseUrl}/api/non-existent`);
  assert.equal(notFoundRes.status, 404);
  const notFoundBody = await notFoundRes.json();
  assert.equal(notFoundBody.success, false);
  assert.equal(notFoundBody.code, 'NOT_FOUND');

  const token = await signupTestUser();
  const malformedRes = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: '{"question": "broken json"',
  });
  assert.equal(malformedRes.status, 400);
  const malformedBody = await malformedRes.json();
  assert.equal(malformedBody.code, 'INVALID_JSON');
});

test('Document REST API lifecycle (authenticated): upload (text + file), list/search/paginate, get by ID, and delete', async () => {
  const token = await signupTestUser();
  const authHeaders = { Authorization: `Bearer ${token}` };

  const textUploadRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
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
    headers: authHeaders,
    body: form,
  });
  assert.equal(fileUploadRes.status, 201);
  const fileUploadBody = await fileUploadRes.json();
  assert.equal(fileUploadBody.data.document.filename, 'security-policy.md');
  assert.equal(fileUploadBody.data.document.title, 'Security Policy');
  const doc2Id = fileUploadBody.data.document.documentId;

  const listPage1Res = await fetch(`${baseUrl}/api/documents?page=1&limit=1`, {
    headers: authHeaders,
  });
  assert.equal(listPage1Res.status, 200);
  const listPage1Body = await listPage1Res.json();
  assert.equal(listPage1Body.data.count, 1);
  assert.equal(listPage1Body.data.pagination.totalDocuments, 2);
  assert.equal(listPage1Body.data.pagination.totalPages, 2);
  assert.equal(listPage1Body.data.pagination.hasMore, true);
  assert.equal(listPage1Body.data.documents[0].documentId, doc2Id);

  const searchRes = await fetch(`${baseUrl}/api/documents?search=security`, {
    headers: authHeaders,
  });
  assert.equal(searchRes.status, 200);
  const searchBody = await searchRes.json();
  assert.equal(searchBody.data.count, 1);
  assert.equal(searchBody.data.documents[0].documentId, doc2Id);

  const getDocRes = await fetch(`${baseUrl}/api/documents/${doc1Id}?includeVectors=true`, {
    headers: authHeaders,
  });
  assert.equal(getDocRes.status, 200);
  const getDocBody = await getDocRes.json();
  assert.equal(getDocBody.data.document.documentId, doc1Id);
  assert.ok(Array.isArray(getDocBody.data.chunks[0].embedding));

  const delRes = await fetch(`${baseUrl}/api/documents/${doc1Id}`, {
    method: 'DELETE',
    headers: authHeaders,
  });
  assert.equal(delRes.status, 200);
  const delBody = await delRes.json();
  assert.equal(delBody.data.deletedDocumentId, doc1Id);

  const missingAfterDelRes = await fetch(`${baseUrl}/api/documents/${doc1Id}`, {
    headers: authHeaders,
  });
  assert.equal(missingAfterDelRes.status, 404);
  const missingAfterDelBody = await missingAfterDelRes.json();
  assert.equal(missingAfterDelBody.code, 'DOCUMENT_NOT_FOUND');
});

test('Document endpoints validate inputs, query parameters, and document ID format', async () => {
  const token = await signupTestUser();
  const authHeaders = { Authorization: `Bearer ${token}` };

  const missingInputRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(missingInputRes.status, 400);
  assert.equal((await missingInputRes.json()).code, 'MISSING_INPUT');

  const badQueryRes = await fetch(`${baseUrl}/api/documents?limit=999`, {
    headers: authHeaders,
  });
  assert.equal(badQueryRes.status, 400);
  assert.equal((await badQueryRes.json()).code, 'INVALID_QUERY_PARAMS');

  const badIdRes = await fetch(`${baseUrl}/api/documents/invalid$id!`, {
    headers: authHeaders,
  });
  assert.equal(badIdRes.status, 400);
  assert.equal((await badIdRes.json()).code, 'INVALID_DOCUMENT_ID');
});

test('POST /api/chat/ask queries indexed documents, persists session results, enforces filters, and handles fallbacks', async () => {
  const token = await signupTestUser();
  const authHeaders = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  const emptyLibRes = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ question: 'How does DocPulse chunk PDFs?' }),
  });
  assert.equal(emptyLibRes.status, 400);
  assert.equal((await emptyLibRes.json()).code, 'NO_DOCUMENTS_INDEXED');

  const upload1 = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      title: 'DocPulse Architecture Guide',
      text: 'DocPulse splits uploaded documents into overlapping 600-character chunks with page metadata for citation verification.',
    }),
  });
  const doc1Id = (await upload1.json()).data.document.documentId;

  const upload2 = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      title: 'Upload Limits Spec',
      text: 'Maximum upload file size is 5 MB for PDF and Markdown files.',
    }),
  });
  const doc2Id = (await upload2.json()).data.document.documentId;

  const askRes = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: authHeaders,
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

  const unknownDocRes = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      question: 'How does DocPulse chunk uploaded documents?',
      documentIds: ['doc_doesnotexist'],
    }),
  });
  assert.equal(unknownDocRes.status, 404);
  assert.equal((await unknownDocRes.json()).code, 'DOCUMENT_NOT_FOUND');

  const conflictRes = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      question: 'What is the file size limit?',
      documentIds: [doc2Id],
      text: 'Inline text that conflicts with documentIds.',
    }),
  });
  assert.equal(conflictRes.status, 400);
  assert.equal((await conflictRes.json()).code, 'INVALID_CHAT_INPUT');

  const fallbackRes = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: authHeaders,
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

  const inlineRes = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: authHeaders,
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
  const token = await signupTestUser();
  app.locals.requestTimeoutMs = 45;
  installMockAiFetch({ delayMs: 250 });

  const timeoutRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title: 'Slow Embedding Test',
      text: 'Testing request timeout middleware aborting a slow upstream embedding request cleanly.',
    }),
  });

  assert.equal(timeoutRes.status, 504);
  const timeoutBody = await timeoutRes.json();
  assert.equal(timeoutBody.success, false);
  assert.equal(timeoutBody.code, 'REQUEST_TIMEOUT');

  await new Promise((resolve) => setTimeout(resolve, 40));
});

test('POST /api/documents/upload returns 503 when LLM_API_KEY is missing without leaking secrets', async () => {
  const token = await signupTestUser();
  delete process.env.LLM_API_KEY;

  const uploadRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title: 'Key Missing Doc',
      text: 'This should return 503 LLM_NOT_CONFIGURED when LLM_API_KEY is absent.',
    }),
  });
  assert.equal(uploadRes.status, 503);
  const uploadBody = await uploadRes.json();
  assert.equal(uploadBody.code, 'LLM_NOT_CONFIGURED');
});

test('Postman collection JSON is valid and references Auth, Documents, Chat, and History endpoints', () => {
  const raw = fs.readFileSync(POSTMAN_COLLECTION_PATH, 'utf8');
  const collection = JSON.parse(raw);
  assert.equal(collection.info.name, 'DocPulse RAG API (Day 23)');
  assert.ok(Array.isArray(collection.item) && collection.item.length >= 5);

  const serialized = JSON.stringify(collection);
  assert.ok(serialized.includes('/api/auth/signup'));
  assert.ok(serialized.includes('/api/auth/login'));
  assert.ok(serialized.includes('/api/auth/me'));
  assert.ok(serialized.includes('/api/documents/upload'));
  assert.ok(serialized.includes('/api/documents'));
  assert.ok(serialized.includes('/api/chat/ask'));
  assert.ok(serialized.includes('/api/chat/history'));
  assert.ok(serialized.includes('/health'));
});

function parseSsePayloads(rawText) {
  return rawText
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const lines = block.split(/\r?\n/);
      let event = 'message';
      let data = '';
      for (const line of lines) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trimStart();
      }
      return { event, data: data ? JSON.parse(data) : null };
    });
}

test('POST /api/chat/ask/stream emits stage status, retrieval, delta chunks, and persists session on done', async () => {
  const token = await signupTestUser();
  const authHeaders = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  const uploadRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      title: 'Streaming Spec',
      text: 'DocPulse streams grounded answers using Server-Sent Events with page citations.',
    }),
  });
  assert.equal(uploadRes.status, 201);
  const docId = (await uploadRes.json()).data.document.documentId;

  const badStreamRes = await fetch(`${baseUrl}/api/chat/ask/stream`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ question: 'No' }),
  });
  assert.equal(badStreamRes.status, 400);
  assert.equal((await badStreamRes.json()).code, 'INVALID_CHAT_INPUT');

  const streamRes = await fetch(`${baseUrl}/api/chat/ask/stream`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      question: 'How does DocPulse stream answers?',
      documentIds: [docId],
      minSimilarity: 0.1,
    }),
  });
  assert.equal(streamRes.status, 200);
  assert.match(streamRes.headers.get('content-type') || '', /text\/event-stream/i);

  const rawBody = await streamRes.text();
  const events = parseSsePayloads(rawBody);
  const eventNames = events.map((e) => e.event);

  assert.ok(eventNames.includes('status'));
  assert.ok(eventNames.includes('retrieval'));
  assert.ok(eventNames.includes('delta'));
  assert.equal(eventNames[eventNames.length - 1], 'done');

  const deltas = events.filter((e) => e.event === 'delta');
  const lastDelta = deltas[deltas.length - 1].data;
  const doneEvent = events.find((e) => e.event === 'done').data;

  assert.equal(doneEvent.success, true);
  assert.equal(lastDelta.answerSoFar.trim(), doneEvent.data.answer.trim());
  assert.equal(doneEvent.data.grounded, true);
  assert.ok(doneEvent.data.sessionId.startsWith('sess_'));

  const historyRes = await fetch(`${baseUrl}/api/chat/history/${doneEvent.data.sessionId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(historyRes.status, 200);
  const historyBody = await historyRes.json();
  assert.equal(historyBody.data.session.messages.length, 2);
});

test('POST /api/chat/ask/stream emits SSE error event when LLM fails mid-stream', async () => {
  const token = await signupTestUser();
  const authHeaders = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  const uploadRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      title: 'Error Stream Doc',
      text: 'Testing SSE error propagation when upstream LLM key is missing during streaming.',
    }),
  });
  const docId = (await uploadRes.json()).data.document.documentId;

  // Remove key after upload (still uses deterministic/mocked embedding or fails on LLM call)
  delete process.env.LLM_API_KEY;

  const streamRes = await fetch(`${baseUrl}/api/chat/ask/stream`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      question: 'What is being tested here?',
      documentIds: [docId],
      minSimilarity: 0.1,
    }),
  });
  assert.equal(streamRes.status, 200);
  const events = parseSsePayloads(await streamRes.text());
  const errorEvent = events.find((e) => e.event === 'error');
  assert.ok(errorEvent);
  assert.equal(errorEvent.data.success, false);
  assert.equal(errorEvent.data.statusCode, 503);
});
