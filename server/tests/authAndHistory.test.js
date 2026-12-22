import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { createDeterministicEmbedding, DEFAULT_MOCK_DIMENSIONS } from '../services/embeddingService.js';
import User from '../models/User.js';
import Document from '../models/Document.js';
import Chunk from '../models/Chunk.js';
import ChatSession from '../models/ChatSession.js';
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

function installMockAiFetch() {
  globalThis.fetch = async (url, init = {}) => {
    const targetUrl = String(url);
    if (targetUrl.startsWith(baseUrl)) {
      return originalFetch(url, init);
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
      const isSecondTurn = promptText.includes('citations');
      const payload = {
        answer: isSecondTurn
          ? 'Every citation includes documentTitle, pageNumber, and excerpt from the matched chunk.'
          : 'DocPulse reuses Track A JWT authentication to isolate user documents and chat history.',
        citations: [
          {
            chunkId: 'C1',
            documentTitle: 'Day 23 Auth Spec',
            pageNumber: 1,
            excerpt: 'Track A JWT authentication',
          },
        ],
        confidence: 'high',
        unanswerable: false,
      };

      return new Response(
        JSON.stringify({
          modelVersion: 'gemini-2.0-flash',
          candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
          usageMetadata: { promptTokenCount: 90, candidatesTokenCount: 30, totalTokenCount: 120 },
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

  Document.create = async (payload) => {
    const now = new Date();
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

  let sessSeq = 0;
  ChatSession.findOne = (query) =>
    makeQuery(() => store.sessions.find((s) => matchesCondition(s, query)) || null);
  ChatSession.create = async (payload) => {
    const now = new Date(Date.now() + sessSeq++);
    const sess = {
      ...payload,
      _id: new mongoose.Types.ObjectId().toString(),
      messages: [...(payload.messages || [])],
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
  process.env.LLM_PROVIDER = 'gemini';
  process.env.LLM_API_KEY = 'test-gemini-secret-key';
  installMockAiFetch();
});

after(async () => {
  globalThis.fetch = originalFetch;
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

test('Auth flow: signup, duplicate rejection, login (email & username), invalid credentials, and GET /api/auth/me', async () => {
  // Invalid signup input
  const badSignup = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'a', email: 'bad', password: '123' }),
  });
  assert.equal(badSignup.status, 400);

  // Valid signup
  const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'jainil_rag',
      email: 'jainil@docpulse.dev',
      password: 'Password123!',
    }),
  });
  assert.equal(signupRes.status, 201);
  const signupBody = await signupRes.json();
  assert.equal(signupBody.success, true);
  assert.ok(signupBody.token);
  assert.equal(signupBody.user.username, 'jainil_rag');
  assert.equal(signupBody.user.password, undefined);

  // Duplicate email/username returns 409
  const dupRes = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'jainil_rag',
      email: 'other@docpulse.dev',
      password: 'Password123!',
    }),
  });
  assert.equal(dupRes.status, 409);
  assert.equal((await dupRes.json()).code, 'USER_ALREADY_EXISTS');

  // Login by username
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'jainil_rag', password: 'Password123!' }),
  });
  assert.equal(loginRes.status, 200);
  const loginBody = await loginRes.json();
  assert.ok(loginBody.token);

  // Wrong password -> 401
  const wrongPwRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'jainil@docpulse.dev', password: 'WrongPassword!' }),
  });
  assert.equal(wrongPwRes.status, 401);

  // Protected /api/auth/me without token -> 401; with token -> 200
  const meNoAuth = await fetch(`${baseUrl}/api/auth/me`);
  assert.equal(meNoAuth.status, 401);

  const meRes = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${loginBody.token}` },
  });
  assert.equal(meRes.status, 200);
  const meBody = await meRes.json();
  assert.equal(meBody.user.email, 'jainil@docpulse.dev');
});

test('Auth returns 503 when MongoDB is disconnected and /health reports database status', async () => {
  dbReadyState = 0;

  const healthRes = await fetch(`${baseUrl}/health`);
  assert.equal(healthRes.status, 200);
  const healthBody = await healthRes.json();
  assert.equal(healthBody.database.connected, false);
  assert.equal(healthBody.database.status, 'disconnected');

  const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'offline_user',
      email: 'offline@docpulse.dev',
      password: 'Password123!',
    }),
  });
  assert.equal(signupRes.status, 503);
  assert.equal((await signupRes.json()).code, 'DB_NOT_CONNECTED');
});

test('All document and chat history endpoints reject unauthenticated or invalid-token requests with 401', async () => {
  const endpoints = [
    ['GET', '/api/documents'],
    ['POST', '/api/documents/upload'],
    ['GET', '/api/documents/doc_abc123'],
    ['DELETE', '/api/documents/doc_abc123'],
    ['POST', '/api/chat/ask'],
    ['GET', '/api/chat/history'],
    ['GET', '/api/chat/history/sess_abc123'],
    ['DELETE', '/api/chat/history/sess_abc123'],
  ];

  for (const [method, endpoint] of endpoints) {
    const res = await fetch(`${baseUrl}${endpoint}`, { method });
    assert.equal(res.status, 401, `${method} ${endpoint} should return 401 without token`);

    const badTokenRes = await fetch(`${baseUrl}${endpoint}`, {
      method,
      headers: { Authorization: 'Bearer invalid.jwt.token' },
    });
    assert.equal(badTokenRes.status, 401, `${method} ${endpoint} should return 401 with bad token`);
  }
});

test('Persists multi-turn Q&A sessions in ChatSession and enforces strict per-user isolation across documents & history', async () => {
  // Register Alice and Bob
  const aliceSignup = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'alice_dev',
      email: 'alice@docpulse.dev',
      password: 'Password123!',
    }),
  });
  const aliceToken = (await aliceSignup.json()).token;

  const bobSignup = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'bob_dev',
      email: 'bob@docpulse.dev',
      password: 'Password123!',
    }),
  });
  const bobToken = (await bobSignup.json()).token;

  // Alice uploads a document
  const aliceUpload = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${aliceToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title: 'Day 23 Auth Spec',
      text: 'DocPulse reuses Track A JWT authentication so every uploaded document and saved citation belongs strictly to the authenticated user.',
    }),
  });
  assert.equal(aliceUpload.status, 201);
  const aliceDocId = (await aliceUpload.json()).data.document.documentId;
  assert.equal(store.documents.length, 1);
  assert.equal(store.chunks.length >= 1, true);

  // Alice asks Turn 1 (auto-creates sessionId)
  const turn1Res = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${aliceToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      question: 'How does DocPulse isolate user documents?',
      documentIds: [aliceDocId],
      minSimilarity: 0.1,
    }),
  });
  assert.equal(turn1Res.status, 200);
  const turn1Body = await turn1Res.json();
  const sessionId = turn1Body.data.sessionId;
  assert.ok(sessionId.startsWith('sess_'));
  assert.ok(turn1Body.data.messageId.startsWith('msg_'));
  assert.equal(store.sessions.length, 1);

  // Alice asks Turn 2 in the same session
  const turn2Res = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${aliceToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      question: 'What fields are stored in citations?',
      sessionId,
      documentIds: [aliceDocId],
      minSimilarity: 0.1,
    }),
  });
  assert.equal(turn2Res.status, 200);
  assert.equal((await turn2Res.json()).data.sessionId, sessionId);

  // Alice lists her history
  const aliceHistRes = await fetch(`${baseUrl}/api/chat/history?search=isolate`, {
    headers: { Authorization: `Bearer ${aliceToken}` },
  });
  assert.equal(aliceHistRes.status, 200);
  const aliceHistBody = await aliceHistRes.json();
  assert.equal(aliceHistBody.data.count, 1);
  assert.equal(aliceHistBody.data.sessions[0].sessionId, sessionId);
  assert.equal(aliceHistBody.data.sessions[0].messageCount, 4);
  assert.equal(aliceHistBody.data.sessions[0].turnCount, 2);

  // Alice gets full session details
  const aliceDetailRes = await fetch(`${baseUrl}/api/chat/history/${sessionId}`, {
    headers: { Authorization: `Bearer ${aliceToken}` },
  });
  assert.equal(aliceDetailRes.status, 200);
  const aliceDetailBody = await aliceDetailRes.json();
  assert.equal(aliceDetailBody.data.session.messages.length, 4);
  assert.equal(aliceDetailBody.data.session.messages[0].role, 'user');
  assert.equal(aliceDetailBody.data.session.messages[1].role, 'assistant');
  assert.equal(aliceDetailBody.data.session.messages[1].citations[0].documentTitle, 'Day 23 Auth Spec');

  // Bob CANNOT see Alice's documents or history, query her doc, append to her session, or delete her resources
  const bobDocsRes = await fetch(`${baseUrl}/api/documents`, {
    headers: { Authorization: `Bearer ${bobToken}` },
  });
  assert.equal(bobDocsRes.status, 200);
  assert.equal((await bobDocsRes.json()).data.count, 0);

  const bobGetAliceDoc = await fetch(`${baseUrl}/api/documents/${aliceDocId}`, {
    headers: { Authorization: `Bearer ${bobToken}` },
  });
  assert.equal(bobGetAliceDoc.status, 404);

  const bobAskAliceDoc = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${bobToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      question: 'Steal Alice document info',
      documentIds: [aliceDocId],
    }),
  });
  assert.equal(bobAskAliceDoc.status, 404);
  assert.equal((await bobAskAliceDoc.json()).code, 'DOCUMENT_NOT_FOUND');

  const bobHijackSession = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${bobToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      question: 'Hijack Alice session',
      sessionId,
      text: 'Bob inline document text for hijacking test.',
      minSimilarity: 0.1,
    }),
  });
  assert.equal(bobHijackSession.status, 404);
  assert.equal((await bobHijackSession.json()).code, 'SESSION_NOT_FOUND');

  const bobHistoryRes = await fetch(`${baseUrl}/api/chat/history`, {
    headers: { Authorization: `Bearer ${bobToken}` },
  });
  assert.equal(bobHistoryRes.status, 200);
  assert.equal((await bobHistoryRes.json()).data.count, 0);

  const bobGetAliceSess = await fetch(`${baseUrl}/api/chat/history/${sessionId}`, {
    headers: { Authorization: `Bearer ${bobToken}` },
  });
  assert.equal(bobGetAliceSess.status, 404);

  const bobDelAliceSess = await fetch(`${baseUrl}/api/chat/history/${sessionId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${bobToken}` },
  });
  assert.equal(bobDelAliceSess.status, 404);

  // Alice can delete her own session and document cleanly
  const aliceDelSess = await fetch(`${baseUrl}/api/chat/history/${sessionId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${aliceToken}` },
  });
  assert.equal(aliceDelSess.status, 200);
  assert.equal((await aliceDelSess.json()).data.deletedSessionId, sessionId);

  const afterDelSess = await fetch(`${baseUrl}/api/chat/history/${sessionId}`, {
    headers: { Authorization: `Bearer ${aliceToken}` },
  });
  assert.equal(afterDelSess.status, 404);

  // Invalid session ID format returns 400
  const badSessId = await fetch(`${baseUrl}/api/chat/history/bad$session!`, {
    headers: { Authorization: `Bearer ${aliceToken}` },
  });
  assert.equal(badSessId.status, 400);
  assert.equal((await badSessId.json()).code, 'INVALID_SESSION_ID');
});

test('User Mongoose 9 pre-save hook hashes modified passwords cleanly without next callback errors', async () => {
  const user = new User({
    username: 'mongoose_hook_test',
    email: 'hooktest@example.com',
    password: 'Password123!',
  });

  await User.schema.s.hooks.execPre('save', user);
  assert.notEqual(user.password, 'Password123!');
  assert.equal(await user.matchPassword('Password123!'), true);

  const hashedBefore = user.password;
  user.unmarkModified('password');
  await User.schema.s.hooks.execPre('save', user);
  assert.equal(user.password, hashedBefore);
});
