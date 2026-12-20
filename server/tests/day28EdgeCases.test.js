import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Document from '../models/Document.js';
import Chunk from '../models/Chunk.js';
import ChatSession from '../models/ChatSession.js';
import UsageLog from '../models/UsageLog.js';
import {
  MAX_FILE_SIZE_BYTES,
  MAX_TEXT_LENGTH,
  MAX_TITLE_LENGTH,
} from '../services/documentParserService.js';
import {
  clearDocumentStore,
  getIndexedChunksForQuery,
  saveDocumentRecord,
} from '../services/documentStoreService.js';
import { clearChatHistoryStore } from '../services/chatHistoryService.js';
import { clearResponseCache } from '../services/cacheService.js';
import { clearUsageLogs } from '../services/usageLogService.js';
import { resetRateLimitStore } from '../middlewares/rateLimitMiddleware.js';
import { createDeterministicEmbedding, DEFAULT_MOCK_DIMENSIONS } from '../services/embeddingService.js';
import { app } from '../server.js';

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
  usageLogs: [],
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
  usageCreate: UsageLog.create,
  usageFind: UsageLog.find,
};

function matchesCondition(doc, cond) {
  if (!cond || typeof cond !== 'object') return true;
  if (cond.$or) return cond.$or.some((sub) => matchesCondition(doc, sub));
  for (const [key, expected] of Object.entries(cond)) {
    const val = doc[key];
    if (expected && typeof expected === 'object' && '$in' in expected) {
      if (!expected.$in.map(String).includes(String(val))) return false;
    } else if (expected instanceof RegExp) {
      if (!expected.test(String(val || ''))) return false;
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
          if (Array.isArray(rows) && skipCount > 0) rows = rows.slice(skipCount);
          if (Array.isArray(rows) && limitCount !== null) rows = rows.slice(0, limitCount);
          return rows;
        })
        .then(onFulfilled, onRejected);
    },
  };
  return q;
}

function installMockAiFetch() {
  globalThis.fetch = async (url, init = {}) => {
    const targetUrl = String(url);
    if (targetUrl.startsWith(baseUrl)) {
      return originalFetch(url, init);
    }

    const body = init.body ? JSON.parse(init.body) : {};
    if (targetUrl.includes(':batchEmbedContents')) {
      const requests = Array.isArray(body.requests) ? body.requests : [];
      const embeddings = requests.map((item) => ({
        values: createDeterministicEmbedding(
          item?.content?.parts?.[0]?.text || 'empty',
          DEFAULT_MOCK_DIMENSIONS
        ),
      }));
      return new Response(JSON.stringify({ embeddings }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (targetUrl.includes(':generateContent')) {
      return new Response(
        JSON.stringify({
          modelVersion: 'gemini-2.0-flash',
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      answer: 'DocPulse enforces a 5 MB upload cap and 100,000 character text cap.',
                      citations: [
                        {
                          chunkId: 'C1',
                          documentTitle: 'Upload Limits',
                          pageNumber: 1,
                          excerpt: '5 MB upload cap and 100,000 character text cap',
                        },
                      ],
                      confidence: 'high',
                      unanswerable: false,
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 25, totalTokenCount: 75 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    throw new Error(`Unexpected external fetch URL in test: ${targetUrl}`);
  };
}

async function signupUser(username = 'edge_tester', email = 'edge@docpulse.dev') {
  const res = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, email, password: 'Password123!' }),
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
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);
    const userDoc = {
      _id: `usr_${store.users.length + 1}`,
      username,
      email,
      password: hashedPassword,
      createdAt: new Date(),
      async matchPassword(entered) {
        return bcrypt.compare(entered, this.password);
      },
    };
    store.users.push(userDoc);
    return userDoc;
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

  Document.create = async (data) => {
    const doc = { _id: `mongo_${store.documents.length + 1}`, ...data, createdAt: new Date() };
    store.documents.push(doc);
    return doc;
  };
  Document.findOne = async (cond) => store.documents.find((d) => matchesCondition(d, cond)) || null;
  Document.find = (cond) => makeQuery(() => store.documents.filter((d) => matchesCondition(d, cond)));
  Document.countDocuments = async (cond) => store.documents.filter((d) => matchesCondition(d, cond)).length;
  Document.deleteOne = async (cond) => {
    const idx = store.documents.findIndex((d) => matchesCondition(d, cond));
    if (idx !== -1) store.documents.splice(idx, 1);
    return { deletedCount: idx === -1 ? 0 : 1 };
  };

  Chunk.insertMany = async (docs) => {
    store.chunks.push(...docs);
    return docs;
  };
  Chunk.find = (cond) => makeQuery(() => store.chunks.filter((c) => matchesCondition(c, cond)));
  Chunk.deleteMany = async (cond) => {
    const beforeLen = store.chunks.length;
    store.chunks = store.chunks.filter((c) => !matchesCondition(c, cond));
    return { deletedCount: beforeLen - store.chunks.length };
  };

  ChatSession.findOne = async (cond) => store.sessions.find((s) => matchesCondition(s, cond)) || null;
  ChatSession.create = async (data) => {
    const session = {
      ...data,
      createdAt: new Date(),
      updatedAt: new Date(),
      async save() {
        this.updatedAt = new Date();
        return this;
      },
    };
    store.sessions.push(session);
    return session;
  };
  ChatSession.find = (cond) => makeQuery(() => store.sessions.filter((s) => matchesCondition(s, cond)));
  ChatSession.countDocuments = async (cond) => store.sessions.filter((s) => matchesCondition(s, cond)).length;
  ChatSession.deleteOne = async (cond) => {
    const idx = store.sessions.findIndex((s) => matchesCondition(s, cond));
    if (idx !== -1) store.sessions.splice(idx, 1);
    return { deletedCount: idx === -1 ? 0 : 1 };
  };

  UsageLog.create = async (data) => {
    const entry = { _id: `ulog_${store.usageLogs.length + 1}`, ...data };
    store.usageLogs.unshift(entry);
    return entry;
  };
  UsageLog.find = (cond) => makeQuery(() => store.usageLogs.filter((u) => matchesCondition(u, cond)));

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

beforeEach(() => {
  dbReadyState = 1;
  store.users.length = 0;
  store.documents.length = 0;
  store.chunks.length = 0;
  store.sessions.length = 0;
  store.usageLogs.length = 0;
  clearDocumentStore();
  clearChatHistoryStore();
  clearResponseCache();
  clearUsageLogs();
  resetRateLimitStore();
  process.env.LLM_PROVIDER = 'gemini';
  process.env.LLM_API_KEY = 'AIzaSyDay28EdgeCaseTestKey00000000';
  app.locals.rateLimitConfig = { ai: { maxRequests: 100, windowMs: 60000 } };
  installMockAiFetch();
});

after(async () => {
  globalThis.fetch = originalFetch;
  if (prevApiKey === undefined) delete process.env.LLM_API_KEY;
  else process.env.LLM_API_KEY = prevApiKey;
  if (prevProvider === undefined) delete process.env.LLM_PROVIDER;
  else process.env.LLM_PROVIDER = prevProvider;
  delete app.locals.rateLimitConfig;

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
  UsageLog.create = originals.usageCreate;
  UsageLog.find = originals.usageFind;

  await new Promise((resolve) => server.close(resolve));
});

test('POST /api/documents/upload rejects empty, whitespace, and too-short inputs cleanly', async () => {
  const token = await signupUser();

  // 1. Empty JSON body
  const emptyJson = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  assert.equal(emptyJson.status, 400);
  assert.equal((await emptyJson.json()).code, 'MISSING_INPUT');

  // 2. Whitespace-only text
  const whitespaceText = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text: '   \n\t   ' }),
  });
  assert.equal(whitespaceText.status, 400);
  assert.equal((await whitespaceText.json()).code, 'EMPTY_EXTRACTED_TEXT');

  // 3. Too-short text (< 20 chars)
  const shortText = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text: 'Too short.' }),
  });
  assert.equal(shortText.status, 400);
  assert.equal((await shortText.json()).code, 'TEXT_TOO_SHORT');

  // 4. Zero-byte .txt file
  const zeroFileForm = new FormData();
  zeroFileForm.append('file', new Blob([], { type: 'text/plain' }), 'empty.txt');
  const zeroFileRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: zeroFileForm,
  });
  assert.equal(zeroFileRes.status, 400);
  assert.equal((await zeroFileRes.json()).code, 'EMPTY_FILE');

  // 5. Whitespace + BOM only .md file
  const blankMdForm = new FormData();
  blankMdForm.append('file', new Blob(['\uFEFF   \n\n\t  '], { type: 'text/markdown' }), 'blank.md');
  const blankMdRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: blankMdForm,
  });
  assert.equal(blankMdRes.status, 400);
  assert.equal((await blankMdRes.json()).code, 'EMPTY_EXTRACTED_TEXT');
});

test('POST /api/documents/upload rejects huge files, oversized text, oversized multipart fields, and long titles', async () => {
  const token = await signupUser();

  // 1. File > 5 MB rejected by Multer with 413 FILE_TOO_LARGE
  const hugeFileForm = new FormData();
  hugeFileForm.append(
    'file',
    new Blob([Buffer.alloc(MAX_FILE_SIZE_BYTES + 2048, 0x41)], { type: 'text/plain' }),
    'huge.txt'
  );
  const hugeFileRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: hugeFileForm,
  });
  assert.equal(hugeFileRes.status, 413);
  assert.equal((await hugeFileRes.json()).code, 'FILE_TOO_LARGE');

  // 2. .txt file under 5 MB byte limit but exceeding 100,000 extracted chars -> 413 TEXT_TOO_LONG
  const overCharForm = new FormData();
  overCharForm.append(
    'file',
    new Blob(['a '.repeat(Math.ceil((MAX_TEXT_LENGTH + 500) / 2))], { type: 'text/plain' }),
    'long-notes.txt'
  );
  const overCharRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: overCharForm,
  });
  assert.equal(overCharRes.status, 413);
  assert.equal((await overCharRes.json()).code, 'TEXT_TOO_LONG');

  // 3. Multipart text field exceeding Multer 1 MB fieldSize -> 413 INPUT_TOO_LARGE
  const hugeFieldForm = new FormData();
  hugeFieldForm.append('text', 'x'.repeat(1024 * 1024 + 256));
  const hugeFieldRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: hugeFieldForm,
  });
  assert.equal(hugeFieldRes.status, 413);
  assert.equal((await hugeFieldRes.json()).code, 'INPUT_TOO_LARGE');

  // 4. Title exceeding 120 chars -> 400 TITLE_TOO_LONG
  const longTitleRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title: 'T'.repeat(MAX_TITLE_LENGTH + 1),
      text: 'Valid document content exceeding twenty characters for upload.',
    }),
  });
  assert.equal(longTitleRes.status, 400);
  assert.equal((await longTitleRes.json()).code, 'TITLE_TOO_LONG');
});

test('POST /api/documents/upload rejects wrong formats, spoofed PDFs, corrupted PDFs, and binary text', async () => {
  const token = await signupUser();

  // 1. Unsupported extension (.docx / .png)
  const docxForm = new FormData();
  docxForm.append(
    'file',
    new Blob(['Fake docx payload exceeding twenty bytes'], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    }),
    'contract.docx'
  );
  const docxRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: docxForm,
  });
  assert.equal(docxRes.status, 400);
  assert.equal((await docxRes.json()).code, 'UNSUPPORTED_FILE_TYPE');

  // 2. Plain text disguised as .pdf (missing %PDF- signature)
  const fakePdfForm = new FormData();
  fakePdfForm.append(
    'file',
    new Blob(['<html><body>Not really a PDF document</body></html>'], { type: 'application/pdf' }),
    'spoofed.pdf'
  );
  const fakePdfRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: fakePdfForm,
  });
  assert.equal(fakePdfRes.status, 400);
  assert.equal((await fakePdfRes.json()).code, 'INVALID_PDF_HEADER');

  // 3. .pdf extension paired with text/plain MIME
  const badMimeForm = new FormData();
  badMimeForm.append('file', new Blob(['%PDF-1.4\nhello'], { type: 'text/plain' }), 'mismatched.pdf');
  const badMimeRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: badMimeForm,
  });
  assert.equal(badMimeRes.status, 400);
  assert.equal((await badMimeRes.json()).code, 'UNSUPPORTED_FILE_TYPE');

  // 4. Corrupted PDF structure
  const corruptPdfForm = new FormData();
  corruptPdfForm.append(
    'file',
    new Blob(['%PDF-1.4\ncorrupted-objects-missing-xref'], { type: 'application/pdf' }),
    'corrupted.pdf'
  );
  const corruptPdfRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: corruptPdfForm,
  });
  assert.equal(corruptPdfRes.status, 422);
  assert.equal((await corruptPdfRes.json()).code, 'CORRUPTED_PDF');

  // 5. Binary bytes inside a .txt file
  const binaryTxtForm = new FormData();
  binaryTxtForm.append(
    'file',
    new Blob([Buffer.from([0x50, 0x4b, 0x00, 0x03, 0x04, ...Array(32).fill(0x41)])], {
      type: 'text/plain',
    }),
    'archive.txt'
  );
  const binaryTxtRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: binaryTxtForm,
  });
  assert.equal(binaryTxtRes.status, 422);
  assert.equal((await binaryTxtRes.json()).code, 'BINARY_FILE_NOT_TEXT');

  // 6. Wrong multipart field name
  const wrongFieldForm = new FormData();
  wrongFieldForm.append('attachment', new Blob(['Valid plain text exceeding twenty characters.']), 'a.txt');
  const wrongFieldRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: wrongFieldForm,
  });
  assert.equal(wrongFieldRes.status, 400);
  assert.equal((await wrongFieldRes.json()).code, 'INVALID_UPLOAD_FIELD');
});

test('getIndexedChunksForQuery deduplicates repeated documentIds and chat endpoints reject invalid inputs cleanly', async () => {
  dbReadyState = 0;
  const saved = await saveDocumentRecord({
    documentId: 'doc_dedup_1',
    userId: 'user_dedup',
    pipelineResult: {
      document: { title: 'Dedup Doc', sourceType: 'text', pageCount: 1, charCount: 80, wordCount: 12 },
      chunks: [
        {
          chunkId: 'C1',
          chunkIndex: 0,
          pageNumber: 1,
          documentTitle: 'Dedup Doc',
          content: 'DocPulse enforces a 5 MB upload cap and 100,000 character text cap.',
          embedding: createDeterministicEmbedding('5 MB upload cap', DEFAULT_MOCK_DIMENSIONS),
        },
      ],
    },
  });
  assert.equal(saved.document.documentId, 'doc_dedup_1');

  const lookup = await getIndexedChunksForQuery({
    userId: 'user_dedup',
    documentIds: ['doc_dedup_1', 'doc_dedup_1'],
  });
  assert.deepEqual(lookup.matchedDocumentIds, ['doc_dedup_1']);
  assert.equal(lookup.chunks.length, 1);

  dbReadyState = 1;
  const token = await signupUser('chat_edge_user', 'chatedge@docpulse.dev');

  // Empty question on REST and SSE endpoints
  const emptyAsk = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ question: '   ' }),
  });
  assert.equal(emptyAsk.status, 400);
  assert.equal((await emptyAsk.json()).code, 'INVALID_CHAT_INPUT');

  const guardrailStream = await fetch(`${baseUrl}/api/chat/ask/stream`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ question: '??? ... !!!' }),
  });
  assert.equal(guardrailStream.status, 400);
  assert.equal((await guardrailStream.json()).code, 'BAD_INPUT_GUARDRAIL');

  // Empty documentIds array rejected
  const emptyDocIds = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ question: 'What is the upload cap?', documentIds: [] }),
  });
  assert.equal(emptyDocIds.status, 400);
  assert.equal((await emptyDocIds.json()).code, 'INVALID_CHAT_INPUT');

  // Querying with zero indexed documents returns clean 400 NO_DOCUMENTS_INDEXED
  const noDocs = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ question: 'What is the upload cap?' }),
  });
  assert.equal(noDocs.status, 400);
  assert.equal((await noDocs.json()).code, 'NO_DOCUMENTS_INDEXED');
});
