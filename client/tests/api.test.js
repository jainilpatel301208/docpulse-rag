import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiError,
  apiRequest,
  authApi,
  chatApi,
  documentsApi,
  formatNetworkError,
  usageApi,
} from '../src/services/api.js';

test('authApi.login sends POST /api/auth/login with email identifier and password', async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedOptions = null;

  globalThis.fetch = async (url, options) => {
    capturedUrl = url;
    capturedOptions = options;
    return new Response(
      JSON.stringify({
        success: true,
        token: 'jwt-token-123',
        user: { _id: '1', username: 'jainil_dev', email: 'jainil@docpulse.dev' },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  try {
    const res = await authApi.login({
      identifier: 'jainil@docpulse.dev',
      password: 'Password123!',
    });

    assert.equal(capturedUrl, '/api/auth/login');
    assert.equal(capturedOptions.method, 'POST');
    assert.equal(capturedOptions.headers['Content-Type'], 'application/json');
    assert.equal(capturedOptions.headers.Authorization, undefined);
    assert.deepEqual(JSON.parse(capturedOptions.body), {
      email: 'jainil@docpulse.dev',
      password: 'Password123!',
    });
    assert.equal(res.token, 'jwt-token-123');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('authApi.getMe attaches Bearer token and throws ApiError with code on 401', async () => {
  const originalFetch = globalThis.fetch;
  let capturedHeaders = null;

  globalThis.fetch = async (_url, options) => {
    capturedHeaders = options.headers;
    return new Response(
      JSON.stringify({
        success: false,
        code: 'UNAUTHORIZED',
        message: 'Not authorized: Invalid or expired token.',
      }),
      { status: 401, headers: { 'content-type': 'application/json' } }
    );
  };

  try {
    await assert.rejects(
      () => authApi.getMe('bad-token'),
      (err) =>
        err instanceof ApiError &&
        err.status === 401 &&
        err.code === 'UNAUTHORIZED' &&
        err.message === 'Not authorized: Invalid or expired token.'
    );
    assert.equal(capturedHeaders.Authorization, 'Bearer bad-token');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('apiRequest surfaces helpful message on network failure or HTML fallback', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () => {
    throw new TypeError('fetch failed');
  };
  try {
    await assert.rejects(
      () => apiRequest('/health', { token: null }),
      (err) => err instanceof ApiError && err.status === 0
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  globalThis.fetch = async () =>
    new Response('<!doctype html><html></html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  try {
    await assert.rejects(
      () => apiRequest('/api/documents', { token: null }),
      (err) => err instanceof ApiError && /VITE_API_URL/i.test(err.message)
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('documentsApi.uploadFile sends multipart FormData without overwriting Content-Type', async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedOptions = null;

  globalThis.fetch = async (url, options) => {
    capturedUrl = url;
    capturedOptions = options;
    return new Response(
      JSON.stringify({ success: true, data: { document: { documentId: 'doc_123' } } }),
      { status: 201, headers: { 'content-type': 'application/json' } }
    );
  };

  try {
    const file = new File(['Sample PDF text content'], 'notes.txt', { type: 'text/plain' });
    const res = await documentsApi.uploadFile({
      file,
      title: 'Lecture Notes',
    });

    assert.equal(capturedUrl, '/api/documents/upload');
    assert.equal(capturedOptions.method, 'POST');
    assert.equal(capturedOptions.headers['Content-Type'], undefined);
    assert.ok(capturedOptions.body instanceof FormData);
    assert.equal(capturedOptions.body.get('title'), 'Lecture Notes');
    assert.equal(res.data.document.documentId, 'doc_123');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('documentsApi.list, uploadText, remove and chatApi.ask issue expected endpoints and payloads', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (url, options) => {
    calls.push({ url, method: options.method, body: options.body });
    return new Response(JSON.stringify({ success: true, data: {} }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    await documentsApi.list({ search: '  rag ', page: 1, limit: 20 });
    await documentsApi.uploadText({ title: 'Spec', text: 'Document body with enough text.' });
    await documentsApi.remove('doc_123');
    await chatApi.ask({
      question: '  What is the rate limit?  ',
      documentIds: ['doc_123'],
      sessionId: 'sess_abc',
      topK: 3,
      minSimilarity: 0.25,
    });

    assert.equal(calls[0].url, '/api/documents?search=rag&page=1&limit=20');
    assert.equal(calls[0].method, 'GET');

    assert.equal(calls[1].url, '/api/documents/upload');
    assert.equal(calls[1].method, 'POST');
    assert.deepEqual(JSON.parse(calls[1].body), {
      title: 'Spec',
      text: 'Document body with enough text.',
    });

    assert.equal(calls[2].url, '/api/documents/doc_123');
    assert.equal(calls[2].method, 'DELETE');

    assert.equal(calls[3].url, '/api/chat/ask');
    assert.equal(calls[3].method, 'POST');
    assert.deepEqual(JSON.parse(calls[3].body), {
      question: 'What is the rate limit?',
      topK: 3,
      minSimilarity: 0.25,
      sessionId: 'sess_abc',
      documentIds: ['doc_123'],
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('chatApi.askStream parses chunked SSE events and invokes status, retrieval, delta, and done callbacks', async () => {
  const originalFetch = globalThis.fetch;
  const encoder = new TextEncoder();

  const ssePayload = [
    'event: status\ndata: {"stage":"retrieving","message":"Searching..."}\n\n',
    'event: retrieval\ndata: {"retrieval":{"matchedCount":2}}\n\n',
    'event: delta\ndata: {"delta":"DocPulse ","answerSoFar":"DocPulse "}\n\n',
    'event: delta\ndata: {"delta":"streams answers.","answerSoFar":"DocPulse streams answers."}\n\n',
    'event: done\ndata: {"success":true,"data":{"answer":"DocPulse streams answers.","sessionId":"sess_1"}}\n\n',
  ].join('');

  // Split intentionally mid-event to exercise stream buffering
  const chunk1 = ssePayload.slice(0, 72);
  const chunk2 = ssePayload.slice(72, 165);
  const chunk3 = ssePayload.slice(165);

  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/chat/ask/stream');
    assert.equal(options.headers.Accept, 'text/event-stream');
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(chunk1));
        controller.enqueue(encoder.encode(chunk2));
        controller.enqueue(encoder.encode(chunk3));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    });
  };

  try {
    const statuses = [];
    const retrievals = [];
    const deltas = [];
    const result = await chatApi.askStream(
      { question: 'How does streaming work?' },
      {
        onStatus: (s) => statuses.push(s),
        onRetrieval: (r) => retrievals.push(r),
        onDelta: (d) => deltas.push(d),
      }
    );

    assert.equal(statuses.length, 1);
    assert.equal(statuses[0].stage, 'retrieving');
    assert.equal(retrievals[0].retrieval.matchedCount, 2);
    assert.equal(deltas.length, 2);
    assert.equal(deltas[1].answerSoFar, 'DocPulse streams answers.');
    assert.equal(result.data.sessionId, 'sess_1');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('chatApi.askStream surfaces SSE error events and history API endpoints use expected URLs', async () => {
  const originalFetch = globalThis.fetch;
  const encoder = new TextEncoder();

  globalThis.fetch = async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            'event: error\ndata: {"success":false,"code":"LLM_NOT_CONFIGURED","message":"Missing API key","statusCode":503}\n\n'
          )
        );
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };

  try {
    await assert.rejects(
      () => chatApi.askStream({ question: 'Will this fail?' }),
      (err) => err instanceof ApiError && err.status === 503 && err.code === 'LLM_NOT_CONFIGURED'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, method: options.method });
    return new Response(JSON.stringify({ success: true, data: {} }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    await chatApi.listHistory({ search: 'auth', page: 2, limit: 10 });
    await chatApi.getSession('sess_42');
    await chatApi.deleteSession('sess_42');

    assert.deepEqual(calls, [
      { url: '/api/chat/history?search=auth&page=2&limit=10', method: 'GET' },
      { url: '/api/chat/history/sess_42', method: 'GET' },
      { url: '/api/chat/history/sess_42', method: 'DELETE' },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('usageApi.getSummary and clearCache call /api/usage endpoints and surface 429 rate-limit errors', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (url, options) => {
    calls.push({ url, method: options.method });
    if (url === '/api/usage/cache') {
      return new Response(JSON.stringify({ success: true, data: { removedEntries: 2 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.startsWith('/api/usage')) {
      return new Response(JSON.stringify({ success: true, data: { totals: { totalRequests: 3 } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({
        success: false,
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'AI query/upload rate limit exceeded. Retry after 12s.',
        retryAfterSeconds: 12,
      }),
      { status: 429, headers: { 'content-type': 'application/json' } }
    );
  };

  try {
    const summaryRes = await usageApi.getSummary({ limit: 8 });
    assert.equal(summaryRes.data.totals.totalRequests, 3);
    const clearRes = await usageApi.clearCache();
    assert.equal(clearRes.data.removedEntries, 2);

    assert.deepEqual(calls, [
      { url: '/api/usage?limit=8', method: 'GET' },
      { url: '/api/usage/cache', method: 'DELETE' },
    ]);

    await assert.rejects(
      () => chatApi.ask({ question: 'Rate limited question?' }),
      (err) => err instanceof ApiError && err.status === 429 && err.code === 'RATE_LIMIT_EXCEEDED'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('formatNetworkError differentiates local dev, deployed Render cold-starts, and localhost misconfiguration', () => {
  const originalWindow = globalThis.window;

  try {
    delete globalThis.window;
    assert.match(formatNetworkError(''), /port 5002/i);
    assert.match(formatNetworkError('https://docpulse-api.onrender.com'), /waking up/i);

    globalThis.window = { location: { hostname: 'docpulse-rag.vercel.app' } };
    assert.match(
      formatNetworkError('http://localhost:5002'),
      /pointing to localhost.*VITE_API_URL/i
    );
    assert.match(
      formatNetworkError('https://docpulse-api.onrender.com'),
      /check your connection or wait a moment/i
    );
  } finally {
    if (originalWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
  }
});
