import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { getCostControlConfig } from '../config/env.js';
import {
  buildRagCacheKey,
  clearResponseCache,
  getCacheStats,
  getCachedRagResponse,
  setCachedRagResponse,
} from '../services/cacheService.js';
import { capRetrievedContext, runFullRagPipeline } from '../services/ragPipelineService.js';
import {
  createDeterministicEmbedding,
  DEFAULT_MOCK_DIMENSIONS,
} from '../services/embeddingService.js';
import { clearDocumentStore } from '../services/documentStoreService.js';
import { clearChatHistoryStore } from '../services/chatHistoryService.js';
import { clearUsageLogs, logApiUsage } from '../services/usageLogService.js';
import { resetRateLimitStore } from '../middlewares/rateLimitMiddleware.js';
import { validateRagPipelineInput } from '../utils/validation.js';
import { RAG_QA_PROMPT_VERSION } from '../prompts/ragQaPrompt.js';
import User from '../models/User.js';
import Document from '../models/Document.js';
import Chunk from '../models/Chunk.js';
import ChatSession from '../models/ChatSession.js';
import UsageLog from '../models/UsageLog.js';
import { app } from '../server.js';

let server;
let baseUrl;
let originalFetch;
let prevApiKey;
let prevProvider;
let dbReadyState = 1;
let aiCallCounter = { embed: 0, llm: 0 };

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
      aiCallCounter.embed += 1;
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
      aiCallCounter.llm += 1;
      const payload = {
        answer: 'DocPulse caches repeated queries and enforces per-user rate limits and token quotas.',
        citations: [
          {
            chunkId: 'C1',
            documentTitle: 'Cost Control Spec',
            pageNumber: 1,
            excerpt: 'DocPulse caches repeated queries and enforces per-user rate limits',
          },
        ],
        confidence: 'high',
        unanswerable: false,
      };

      return new Response(
        JSON.stringify({
          modelVersion: 'gemini-2.0-flash',
          candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
          usageMetadata: { promptTokenCount: 110, candidatesTokenCount: 40, totalTokenCount: 150 },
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
    };
    store.users.push(user);
    return user;
  };

  User.findById = (id) =>
    makeQuery(() => {
      const found = store.users.find((u) => String(u._id) === String(id));
      if (!found) return null;
      const { password: _p, ...safe } = found;
      return safe;
    });

  Document.create = async (data) => {
    const rec = { ...data, _id: new mongoose.Types.ObjectId().toString(), createdAt: new Date() };
    store.documents.push(rec);
    return rec;
  };
  Document.findOne = (query) => makeQuery(() => store.documents.find((d) => matchesCondition(d, query)) || null);
  Document.find = (query) => makeQuery(() => store.documents.filter((d) => matchesCondition(d, query)));
  Document.countDocuments = async (query) => store.documents.filter((d) => matchesCondition(d, query)).length;
  Document.deleteOne = async (query) => {
    const idx = store.documents.findIndex((d) => matchesCondition(d, query));
    if (idx >= 0) store.documents.splice(idx, 1);
    return { deletedCount: idx >= 0 ? 1 : 0 };
  };

  Chunk.insertMany = async (docs) => {
    store.chunks.push(...docs);
    return docs;
  };
  Chunk.find = (query) => makeQuery(() => store.chunks.filter((c) => matchesCondition(c, query)));
  Chunk.deleteMany = async (query) => {
    const beforeLen = store.chunks.length;
    store.chunks = store.chunks.filter((c) => !matchesCondition(c, query));
    return { deletedCount: beforeLen - store.chunks.length };
  };

  ChatSession.findOne = (query) =>
    makeQuery(() => {
      const found = store.sessions.find((s) => matchesCondition(s, query));
      if (!found) return null;
      found.save = async () => found;
      return found;
    });
  ChatSession.create = async (data) => {
    const rec = {
      ...data,
      _id: new mongoose.Types.ObjectId().toString(),
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    rec.save = async () => rec;
    store.sessions.push(rec);
    return rec;
  };
  ChatSession.find = (query) => makeQuery(() => store.sessions.filter((s) => matchesCondition(s, query)));
  ChatSession.countDocuments = async (query) => store.sessions.filter((s) => matchesCondition(s, query)).length;
  ChatSession.deleteOne = async (query) => {
    const idx = store.sessions.findIndex((s) => matchesCondition(s, query));
    if (idx >= 0) store.sessions.splice(idx, 1);
    return { deletedCount: idx >= 0 ? 1 : 0 };
  };

  UsageLog.create = async (data) => {
    const rec = { ...data, _id: new mongoose.Types.ObjectId().toString() };
    store.usageLogs.unshift(rec);
    return rec;
  };
  UsageLog.find = (query) => makeQuery(() => store.usageLogs.filter((u) => matchesCondition(u, query)));

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

beforeEach(() => {
  dbReadyState = 1;
  store.users = [];
  store.documents = [];
  store.chunks = [];
  store.sessions = [];
  store.usageLogs = [];
  aiCallCounter = { embed: 0, llm: 0 };
  clearDocumentStore();
  clearChatHistoryStore();
  clearUsageLogs();
  clearResponseCache();
  resetRateLimitStore();
  delete app.locals.requestTimeoutMs;
  delete app.locals.rateLimitConfig;
  delete app.locals.dailyTokenLimit;
  delete app.locals.costConfig;
  process.env.LLM_API_KEY = 'test-secret-key';
  process.env.LLM_PROVIDER = 'gemini';
  installMockAiFetch();
});

after(async () => {
  globalThis.fetch = originalFetch;
  if (prevApiKey === undefined) delete process.env.LLM_API_KEY;
  else process.env.LLM_API_KEY = prevApiKey;
  if (prevProvider === undefined) delete process.env.LLM_PROVIDER;
  else process.env.LLM_PROVIDER = prevProvider;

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

async function signupUser(username, email) {
  const res = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, email, password: 'Password123!' }),
  });
  assert.equal(res.status, 201);
  return (await res.json()).token;
}

test('getCostControlConfig and input/token caps enforce bounds and truncate oversized context', async () => {
  const defaults = getCostControlConfig({});
  assert.equal(defaults.maxContextChars, 12000);
  assert.equal(defaults.maxCompletionTokens, 600);
  assert.equal(defaults.rateLimitMaxRequests, 30);

  const oversizedText = 'a'.repeat(defaults.maxInlineTextChars + 5);
  const textCheck = validateRagPipelineInput({ question: 'Valid question?', text: oversizedText });
  assert.equal(textCheck.code, 'INPUT_TOO_LARGE');
  assert.equal(textCheck.statusCode, 413);

  const tokenCheck = validateRagPipelineInput({ question: 'Valid question?', maxTokens: 999 });
  assert.equal(tokenCheck.code, 'TOKEN_LIMIT_EXCEEDED');

  const chunks = [
    { chunkId: 'C1', content: 'Alpha '.repeat(40).trim() }, // 239 chars
    { chunkId: 'C2', content: 'Beta '.repeat(60).trim() }, // 299 chars
    { chunkId: 'C3', content: 'Gamma '.repeat(60).trim() },
  ];
  const capped = capRetrievedContext(chunks, 350);
  assert.equal(capped.contextTruncated, true);
  assert.ok(capped.contextChars <= 350);
  assert.ok(capped.chunks.length >= 1 && capped.chunks.length <= 2);

  let seenMaxTokens = null;
  let seenChunksCount = 0;
  const ragRes = await runFullRagPipeline(
    {
      question: 'How does Alpha work?',
      documents: [
        {
          documentId: 'doc-cap',
          title: 'Cap Spec',
          pages: [
            {
              pageNumber: 1,
              text: `${'Alpha system processes documents efficiently. '.repeat(25)}`,
            },
          ],
        },
      ],
      chunkSize: 200,
      chunkOverlap: 20,
      topK: 5,
      minSimilarity: 0.05,
      maxTokens: 500,
    },
    {
      costConfig: { ...defaults, maxContextChars: 240, maxCompletionTokens: 220 },
      embedChunksFn: async (items) => ({
        chunks: items.map((c) => ({
          ...c,
          embedding: createDeterministicEmbedding(c.content, DEFAULT_MOCK_DIMENSIONS),
        })),
        stats: { chunkCount: items.length, dimensions: DEFAULT_MOCK_DIMENSIONS, usage: { totalTokens: 10 }, latencyMs: 1 },
      }),
      embedTextFn: async (text) => ({
        embedding: createDeterministicEmbedding(text, DEFAULT_MOCK_DIMENSIONS),
        dimensions: DEFAULT_MOCK_DIMENSIONS,
        usage: { totalTokens: 4 },
        latencyMs: 1,
      }),
      askStructuredQaFn: async ({ chunks: llmChunks, maxTokens }) => {
        seenMaxTokens = maxTokens;
        seenChunksCount = llmChunks.length;
        return {
          promptVersion: RAG_QA_PROMPT_VERSION,
          answer: 'Alpha system processes documents efficiently.',
          citations: [
            {
              chunkId: llmChunks[0].chunkId,
              documentTitle: llmChunks[0].documentTitle,
              pageNumber: 1,
              excerpt: 'Alpha system processes documents efficiently.',
            },
          ],
          confidence: 'high',
          unanswerable: false,
          model: 'mock-llm',
          provider: 'mock',
          usage: { promptTokens: 40, completionTokens: 15, totalTokens: 55 },
          latencyMs: 2,
        };
      },
    }
  );

  assert.equal(seenMaxTokens, 220);
  assert.ok(seenChunksCount >= 1);
  assert.equal(ragRes.guardrails.contextTruncated, true);
  assert.ok(ragRes.usage.contextChars <= 240);
  assert.equal(ragRes.usage.maxCompletionTokens, 220);
});

test('cacheService supports TTL expiration and LRU eviction', () => {
  clearResponseCache();
  const k1 = buildRagCacheKey({ userId: 'u1', question: 'What is X?', documentIds: ['d1'] });
  const k2 = buildRagCacheKey({ userId: 'u1', question: 'What is Y?', documentIds: ['d1'] });
  const k3 = buildRagCacheKey({ userId: 'u1', question: 'What is Z?', documentIds: ['d1'] });

  const sampleResult = { answer: 'Answer', usage: { totalTokens: 100 } };
  setCachedRagResponse(k1, sampleResult, { userId: 'u1', ttlMs: 5000, maxEntries: 2, nowMs: 1000 });
  setCachedRagResponse(k2, sampleResult, { userId: 'u1', ttlMs: 5000, maxEntries: 2, nowMs: 1000 });

  // Touch k1 so k2 becomes least-recently used
  const hit1 = getCachedRagResponse(k1, { ttlMs: 5000, nowMs: 1200 });
  assert.equal(hit1.cached, true);
  assert.equal(hit1.usage.totalTokens, 0);
  assert.equal(hit1.usage.savedTokens, 100);

  // Adding k3 evicts k2
  setCachedRagResponse(k3, sampleResult, { userId: 'u1', ttlMs: 5000, maxEntries: 2, nowMs: 1300 });
  assert.equal(getCachedRagResponse(k2, { ttlMs: 5000, nowMs: 1400 }), null);
  assert.ok(getCachedRagResponse(k1, { ttlMs: 5000, nowMs: 1400 }));

  // Past TTL returns null
  assert.equal(getCachedRagResponse(k1, { ttlMs: 5000, nowMs: 7000 }), null);
  assert.equal(getCacheStats().hits, 2);
});

test('Repeated Q&A requests hit cache (REST & SSE), save tokens, invalidate on doc changes, and log per-user usage', async () => {
  const tokenA = await signupUser('alice_cost', 'alice_cost@docpulse.dev');
  const tokenB = await signupUser('bob_cost', 'bob_cost@docpulse.dev');
  const headersA = { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' };
  const headersB = { Authorization: `Bearer ${tokenB}`, 'Content-Type': 'application/json' };

  const uploadRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: headersA,
    body: JSON.stringify({
      title: 'Cost Control Spec',
      text: 'DocPulse caches repeated queries and enforces per-user rate limits and token quotas to keep costs predictable.',
    }),
  });
  assert.equal(uploadRes.status, 201);
  const docAId = (await uploadRes.json()).data.document.documentId;

  const firstAsk = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: headersA,
    body: JSON.stringify({
      question: 'How does DocPulse keep costs predictable?',
      documentIds: [docAId],
      minSimilarity: 0.1,
    }),
  });
  assert.equal(firstAsk.status, 200);
  assert.equal(firstAsk.headers.get('x-cache'), 'MISS');
  const firstBody = await firstAsk.json();
  assert.equal(firstBody.data.cached, false);
  assert.equal(firstBody.data.usage.totalTokens, 150);
  assert.equal(aiCallCounter.llm, 1);

  // Repeated identical question (even with extra whitespace/case difference) hits cache without calling LLM or embedder
  const secondAsk = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: headersA,
    body: JSON.stringify({
      question: '  how does docpulse keep costs predictable? ',
      documentIds: [docAId],
      minSimilarity: 0.1,
    }),
  });
  assert.equal(secondAsk.status, 200);
  assert.equal(secondAsk.headers.get('x-cache'), 'HIT');
  const secondBody = await secondAsk.json();
  assert.equal(secondBody.data.cached, true);
  assert.equal(secondBody.data.usage.totalTokens, 0);
  assert.equal(secondBody.data.usage.savedTokens, 150);
  assert.equal(aiCallCounter.llm, 1);

  // SSE stream also serves from cache cleanly
  const streamCachedRes = await fetch(`${baseUrl}/api/chat/ask/stream`, {
    method: 'POST',
    headers: headersA,
    body: JSON.stringify({
      question: 'How does DocPulse keep costs predictable?',
      documentIds: [docAId],
      minSimilarity: 0.1,
    }),
  });
  assert.equal(streamCachedRes.status, 200);
  assert.equal(streamCachedRes.headers.get('x-cache'), 'HIT');
  const streamText = await streamCachedRes.text();
  assert.match(streamText, /"stage":"cache_hit"/);
  assert.match(streamText, /"cached":true/);
  assert.equal(aiCallCounter.llm, 1);

  // Check Alice's usage summary via GET /api/usage
  const unauthUsage = await fetch(`${baseUrl}/api/usage`);
  assert.equal(unauthUsage.status, 401);

  const usageResA = await fetch(`${baseUrl}/api/usage`, {
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(usageResA.status, 200);
  const usageA = (await usageResA.json()).data;
  assert.equal(usageA.totals.totalRequests, 4); // 1 upload + 1 miss + 2 cache hits
  assert.equal(usageA.totals.cacheHits, 2);
  assert.equal(usageA.totals.cacheMisses, 2);
  assert.equal(usageA.totals.totalTokens, 150);
  assert.equal(usageA.totals.savedTokens, 300);
  assert.equal(usageA.daily.tokensUsed24h, 150);
  assert.equal(usageA.recentLogs.length, 4);

  // Bob's usage summary must be completely isolated
  const usageResB = await fetch(`${baseUrl}/api/usage`, {
    headers: { Authorization: `Bearer ${tokenB}` },
  });
  assert.equal(usageResB.status, 200);
  const usageB = (await usageResB.json()).data;
  assert.equal(usageB.totals.totalRequests, 0);
  assert.equal(usageB.recentLogs.length, 0);

  // Uploading another document for Alice invalidates her cache
  const upload2Res = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: headersA,
    body: JSON.stringify({
      title: 'Second Spec',
      text: 'Uploading a second document invalidates stale cached answers for this user.',
    }),
  });
  assert.equal(upload2Res.status, 201);

  const postUploadAsk = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: headersA,
    body: JSON.stringify({
      question: 'How does DocPulse keep costs predictable?',
      documentIds: [docAId],
      minSimilarity: 0.1,
    }),
  });
  assert.equal(postUploadAsk.status, 200);
  assert.equal(postUploadAsk.headers.get('x-cache'), 'MISS');
  assert.equal(aiCallCounter.llm, 2);

  // DELETE /api/usage/cache clears remaining cache entries for Alice
  const clearRes = await fetch(`${baseUrl}/api/usage/cache`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(clearRes.status, 200);
  assert.equal((await clearRes.json()).data.removedEntries, 1);
});

test('Rate limiting enforces 429 per user with headers and daily token quota blocks over-budget requests', async () => {
  const tokenA = await signupUser('rate_a', 'rate_a@docpulse.dev');
  const tokenB = await signupUser('rate_b', 'rate_b@docpulse.dev');
  const headersA = { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' };
  const headersB = { Authorization: `Bearer ${tokenB}`, 'Content-Type': 'application/json' };

  const uploadRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: headersA,
    body: JSON.stringify({
      title: 'Quota Doc',
      text: 'DocPulse enforces per-user rate limits and daily token budgets.',
    }),
  });
  assert.equal(uploadRes.status, 201);
  const docId = (await uploadRes.json()).data.document.documentId;

  // Tighten AI rate limit to 2 requests per minute after initial upload
  resetRateLimitStore();
  app.locals.rateLimitConfig = {
    ai: { maxRequests: 2, windowMs: 60000 },
  };

  const r1 = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: headersA,
    body: JSON.stringify({ question: 'What does DocPulse enforce?', documentIds: [docId], minSimilarity: 0.1 }),
  });
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('x-ratelimit-limit'), '2');
  assert.equal(r1.headers.get('x-ratelimit-remaining'), '1');

  const r2 = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: headersA,
    body: JSON.stringify({ question: 'What does DocPulse enforce?', documentIds: [docId], minSimilarity: 0.1 }),
  });
  assert.equal(r2.status, 200);
  assert.equal(r2.headers.get('x-ratelimit-remaining'), '0');

  const r3 = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: headersA,
    body: JSON.stringify({ question: 'What does DocPulse enforce?', documentIds: [docId], minSimilarity: 0.1 }),
  });
  assert.equal(r3.status, 429);
  assert.ok(Number(r3.headers.get('retry-after')) >= 1);
  const r3Body = await r3.json();
  assert.equal(r3Body.code, 'RATE_LIMIT_EXCEEDED');

  // User B is unaffected by User A's rate limit bucket
  const bUpload = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: headersB,
    body: JSON.stringify({
      title: 'User B Doc',
      text: 'Separate user rate limit bucket allows User B to proceed normally.',
    }),
  });
  assert.equal(bUpload.status, 201);

  // Relax rate limit and test daily token quota enforcement
  resetRateLimitStore();
  app.locals.rateLimitConfig = { ai: { maxRequests: 50, windowMs: 60000 } };
  app.locals.dailyTokenLimit = 150; // User A already used 150 tokens on r1 (r2 was cached)

  // Cached query for User A still succeeds without consuming extra tokens
  const cachedStillOk = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: headersA,
    body: JSON.stringify({ question: 'What does DocPulse enforce?', documentIds: [docId], minSimilarity: 0.1 }),
  });
  assert.equal(cachedStillOk.status, 200);
  assert.equal(cachedStillOk.headers.get('x-cache'), 'HIT');

  // Uncached new query exceeds daily token quota -> 429 DAILY_TOKEN_QUOTA_EXCEEDED
  const overQuota = await fetch(`${baseUrl}/api/chat/ask`, {
    method: 'POST',
    headers: headersA,
    body: JSON.stringify({ question: 'Brand new uncached question?', documentIds: [docId], minSimilarity: 0.1 }),
  });
  assert.equal(overQuota.status, 429);
  assert.equal((await overQuota.json()).code, 'DAILY_TOKEN_QUOTA_EXCEEDED');

  // In-memory usageLogService fallback works when DB is disconnected
  dbReadyState = 0;
  const memLogged = await logApiUsage({
    userId: 'mem-user',
    endpoint: 'POST /api/chat/ask',
    promptTokens: 20,
    completionTokens: 10,
  });
  assert.equal(memLogged.totalTokens, 30);
});
