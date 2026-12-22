import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import { getAllowedOrigins, getLlmConfig, isOriginAllowed } from '../config/env.js';
import { callLlm, LlmServiceError, redactSecrets } from '../services/llmService.js';
import { validateLlmPromptInput } from '../utils/validation.js';
import { app } from '../server.js';

let server;
let baseUrl;
let originalFetch;

function withEnv(vars, fn) {
  const previous = {};
  for (const key of Object.keys(vars)) {
    previous[key] = process.env[key];
    if (vars[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = vars[key];
    }
  }

  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    });
}

before(async () => {
  originalFetch = globalThis.fetch;
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

beforeEach(() => {
  globalThis.fetch = originalFetch;
});

after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve) => server.close(resolve));
});

test('getLlmConfig resolves defaults (gemini), trims URLs, and clamps timeoutMs', () => {
  const defaults = getLlmConfig({});
  assert.equal(defaults.provider, 'gemini');
  assert.equal(defaults.wireFormat, 'gemini');
  assert.equal(defaults.baseUrl, 'https://generativelanguage.googleapis.com/v1beta');
  assert.equal(defaults.model, 'gemini-3.5-flash-lite');
  assert.equal(defaults.configured, false);
  assert.equal(defaults.timeoutMs, 20000);

  const openaiCfg = getLlmConfig({
    LLM_PROVIDER: 'openai',
    LLM_API_KEY: '  sk-test-123  ',
    LLM_BASE_URL: 'https://api.openai.com/v1///',
    LLM_TIMEOUT_MS: '999999',
  });
  assert.equal(openaiCfg.provider, 'openai');
  assert.equal(openaiCfg.wireFormat, 'openai');
  assert.equal(openaiCfg.apiKey, 'sk-test-123');
  assert.equal(openaiCfg.baseUrl, 'https://api.openai.com/v1');
  assert.equal(openaiCfg.timeoutMs, 60000);
  assert.equal(openaiCfg.configured, true);

  const groqCfg = getLlmConfig({ LLM_PROVIDER: 'groq', LLM_TIMEOUT_MS: '50' });
  assert.equal(groqCfg.provider, 'groq');
  assert.equal(groqCfg.wireFormat, 'openai');
  assert.equal(groqCfg.timeoutMs, 1000);
});

test('getAllowedOrigins and isOriginAllowed handle exact and wildcard origins', () => {
  const origins = getAllowedOrigins('http://localhost:5173/, https://docpulse-*.vercel.app');
  assert.equal(isOriginAllowed('http://localhost:5173', origins), true);
  assert.equal(isOriginAllowed('https://docpulse-web.vercel.app', origins), true);
  assert.equal(isOriginAllowed('https://evil.example.com', origins), false);
});

test('redactSecrets strips raw keys and Bearer tokens', () => {
  const scrubbed = redactSecrets('Failed with Bearer sk-secret-abc and sk-secret-abc', 'sk-secret-abc');
  assert.equal(scrubbed.includes('sk-secret-abc'), false);
  assert.match(scrubbed, /\[REDACTED\]/);
});

test('validateLlmPromptInput enforces bounds and provides default test prompt', () => {
  const defaults = validateLlmPromptInput({});
  assert.equal(defaults.error, undefined);
  assert.ok(defaults.data.prompt.length > 5);
  assert.equal(defaults.data.maxTokens, 160);

  assert.match(validateLlmPromptInput({ prompt: '   ' }).error, /cannot be empty/i);
  assert.match(validateLlmPromptInput({ prompt: 42 }).error, /text string/i);
  assert.match(validateLlmPromptInput({ maxTokens: 900 }).error, /between 1 and 512/i);
  assert.match(validateLlmPromptInput(['bad']).error, /JSON object/i);
});

test('callLlm returns 503 when LLM_API_KEY is missing', async () => {
  await assert.rejects(
    () => callLlm({ prompt: 'Hello' }, { config: getLlmConfig({}) }),
    (err) => err instanceof LlmServiceError && err.statusCode === 503 && err.code === 'LLM_NOT_CONFIGURED'
  );
});

test('callLlm formats Gemini and OpenAI requests cleanly', async () => {
  let geminiUrl;
  let geminiInit;
  const geminiRes = await callLlm(
    { prompt: 'Hello DocPulse', systemPrompt: 'Concise' },
    {
      config: getLlmConfig({ LLM_PROVIDER: 'gemini', LLM_API_KEY: 'gem-key-123' }),
      fetchImpl: async (url, init) => {
        geminiUrl = url;
        geminiInit = init;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            modelVersion: 'gemini-2.0-flash',
            candidates: [{ content: { parts: [{ text: 'DocPulse Gemini online.' }] } }],
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, totalTokenCount: 14 },
          }),
        };
      },
    }
  );
  assert.equal(geminiUrl.includes('gem-key-123'), false);
  assert.equal(geminiInit.headers['x-goog-api-key'], 'gem-key-123');
  const parsedGeminiBody = JSON.parse(geminiInit.body);
  assert.equal(parsedGeminiBody.generationConfig.thinkingConfig.thinkingLevel, 'LOW');
  assert.equal(geminiRes.text, 'DocPulse Gemini online.');
  assert.equal(geminiRes.usage.totalTokens, 14);

  let openaiUrl;
  let openaiInit;
  const openaiRes = await callLlm(
    { prompt: 'Hello DocPulse', systemPrompt: 'Concise' },
    {
      config: getLlmConfig({ LLM_PROVIDER: 'openai', LLM_API_KEY: 'sk-key-456' }),
      fetchImpl: async (url, init) => {
        openaiUrl = url;
        openaiInit = init;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            model: 'gpt-4o-mini',
            choices: [{ message: { content: 'DocPulse OpenAI online.' } }],
            usage: { prompt_tokens: 9, completion_tokens: 5, total_tokens: 14 },
          }),
        };
      },
    }
  );
  assert.equal(openaiUrl, 'https://api.openai.com/v1/chat/completions');
  assert.equal(openaiInit.headers.Authorization, 'Bearer sk-key-456');
  assert.equal(openaiRes.text, 'DocPulse OpenAI online.');
});

test('callLlm normalizes upstream errors and timeouts', async () => {
  await assert.rejects(
    () =>
      callLlm(
        { prompt: 'Test' },
        {
          config: getLlmConfig({ LLM_API_KEY: 'gem-leak-999' }),
          fetchImpl: async () => ({
            ok: false,
            status: 403,
            json: async () => ({ error: { message: 'Forbidden for gem-leak-999' } }),
          }),
        }
      ),
    (err) =>
      err instanceof LlmServiceError &&
      err.statusCode === 502 &&
      err.code === 'LLM_UPSTREAM_ERROR' &&
      !err.message.includes('gem-leak-999')
  );

  await assert.rejects(
    () =>
      callLlm(
        { prompt: 'Test', timeoutMs: 25 },
        {
          config: getLlmConfig({ LLM_API_KEY: 'gem-timeout-key' }),
          fetchImpl: (_url, { signal }) =>
            new Promise((_resolve, reject) => {
              signal.addEventListener('abort', () => {
                const abortErr = new Error('The operation was aborted.');
                abortErr.name = 'AbortError';
                reject(abortErr);
              });
            }),
        }
      ),
    (err) => err instanceof LlmServiceError && err.statusCode === 504 && err.code === 'LLM_TIMEOUT'
  );
});

test('GET /health and POST /api/ai/test behave cleanly without leaking secrets', async () => {
  await withEnv({ LLM_PROVIDER: 'gemini', LLM_API_KEY: undefined }, async () => {
    const healthRes = await originalFetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthBody = await healthRes.json();
    assert.equal(healthBody.status, 'OK');
    assert.equal(healthBody.llm.configured, false);

    const missingKeyRes = await originalFetch(`${baseUrl}/api/ai/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Hello' }),
    });
    assert.equal(missingKeyRes.status, 503);
    const missingBody = await missingKeyRes.json();
    assert.equal(missingBody.code, 'LLM_NOT_CONFIGURED');
  });

  const badRes = await originalFetch(`${baseUrl}/api/ai/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: '   ' }),
  });
  assert.equal(badRes.status, 400);

  await withEnv(
    {
      LLM_PROVIDER: 'gemini',
      LLM_API_KEY: 'gem-super-secret-never-expose',
      LLM_MODEL: 'gemini-2.0-flash',
    },
    async () => {
      globalThis.fetch = async (url, init) => {
        if (String(url).startsWith(baseUrl)) {
          return originalFetch(url, init);
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            modelVersion: 'gemini-2.0-flash',
            candidates: [{ content: { parts: [{ text: 'DocPulse backend LLM call succeeded.' }] } }],
            usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 6, totalTokenCount: 21 },
          }),
        };
      };

      const okRes = await originalFetch(`${baseUrl}/api/ai/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'Confirm connectivity', maxTokens: 100 }),
      });

      assert.equal(okRes.status, 200);
      const rawText = await okRes.text();
      assert.equal(rawText.includes('gem-super-secret-never-expose'), false);

      const okBody = JSON.parse(rawText);
      assert.equal(okBody.success, true);
      assert.equal(okBody.data.reply, 'DocPulse backend LLM call succeeded.');
      assert.equal(okBody.data.provider, 'gemini');
      assert.equal(okBody.data.model, 'gemini-2.0-flash');
      assert.equal(okBody.data.usage.totalTokens, 21);
    }
  );
});
