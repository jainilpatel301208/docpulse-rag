import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiError,
  apiRequest,
  authApi,
  chatApi,
  documentsApi,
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
