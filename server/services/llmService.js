import { getLlmConfig } from '../config/env.js';

/**
 * Normalized error raised by the server-side LLM client.
 */
export class LlmServiceError extends Error {
  constructor(message, statusCode = 502, code = 'LLM_ERROR') {
    super(message);
    this.name = 'LlmServiceError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Creates an AbortController combining a per-call timeout and an optional external AbortSignal.
 */
export function createLinkedAbortController(timeoutMs, externalSignal) {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let onExternalAbort = null;
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      onExternalAbort = () => controller.abort(externalSignal.reason);
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    didExternalAbort: () => Boolean(externalSignal?.aborted && !timedOut),
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal && onExternalAbort) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

/**
 * Redacts the configured API key and Bearer tokens from upstream error messages.
 */
export function redactSecrets(text, apiKey = '') {
  let sanitized = typeof text === 'string' ? text : String(text || '');
  if (apiKey) {
    sanitized = sanitized.split(apiKey).join('[REDACTED]');
  }
  return sanitized.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
}

function buildGeminiRequest({
  baseUrl,
  apiKey,
  model,
  prompt,
  systemPrompt,
  maxTokens,
  temperature,
  jsonMode = false,
}) {
  const generationConfig = {
    maxOutputTokens: maxTokens,
    temperature,
  };

  if (jsonMode) {
    generationConfig.responseMimeType = 'application/json';
  }

  if (/^gemini-3/i.test(model)) {
    generationConfig.thinkingConfig = { thinkingLevel: 'LOW' };
  }

  const body = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig,
  };

  if (systemPrompt) {
    body.systemInstruction = { parts: [{ text: systemPrompt }] };
  }

  return {
    url: `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`,
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body,
  };
}

function buildOpenAiRequest({
  baseUrl,
  apiKey,
  model,
  prompt,
  systemPrompt,
  maxTokens,
  temperature,
  jsonMode = false,
}) {
  const messages = [];
  if (systemPrompt) {
    messages.push({ role: 'system', content: systemPrompt });
  }
  messages.push({ role: 'user', content: prompt });

  const body = {
    model,
    messages,
    max_tokens: maxTokens,
    temperature,
  };

  if (jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  return {
    url: `${baseUrl}/chat/completions`,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body,
  };
}

function extractGeminiResponse(payload, fallbackModel) {
  const parts = payload?.candidates?.[0]?.content?.parts;
  const text = Array.isArray(parts)
    ? parts
        .map((part) => (typeof part?.text === 'string' ? part.text : ''))
        .join('')
        .trim()
    : '';
  const usage = payload?.usageMetadata || {};
  const promptTokens = Number(usage.promptTokenCount) || 0;
  const completionTokens = Number(usage.candidatesTokenCount) || 0;

  return {
    text,
    model: payload?.modelVersion || fallbackModel,
    usage: {
      promptTokens,
      completionTokens,
      totalTokens: Number(usage.totalTokenCount) || promptTokens + completionTokens,
    },
  };
}

function extractOpenAiResponse(payload, fallbackModel) {
  const text = payload?.choices?.[0]?.message?.content;
  const usage = payload?.usage || {};
  return {
    text: typeof text === 'string' ? text.trim() : '',
    model: payload?.model || fallbackModel,
    usage: {
      promptTokens: Number(usage.prompt_tokens) || 0,
      completionTokens: Number(usage.completion_tokens) || 0,
      totalTokens: Number(usage.total_tokens) || 0,
    },
  };
}

const WIRE_FORMAT_ADAPTERS = {
  gemini: {
    buildRequest: buildGeminiRequest,
    extractResponse: extractGeminiResponse,
  },
  openai: {
    buildRequest: buildOpenAiRequest,
    extractResponse: extractOpenAiResponse,
  },
};

/**
 * Executes a server-side LLM call with timeout handling and normalized responses.
 */
export async function callLlm(
  {
    prompt,
    systemPrompt = '',
    model,
    maxTokens = 256,
    temperature = 0.2,
    timeoutMs,
    jsonMode = false,
  },
  { fetchImpl = globalThis.fetch, config: overrideConfig, signal: externalSignal } = {}
) {
  if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
    throw new LlmServiceError('Prompt must be a non-empty string.', 400, 'INVALID_PROMPT');
  }

  if (externalSignal?.aborted) {
    throw new LlmServiceError('Request was aborted due to timeout.', 504, 'REQUEST_TIMEOUT');
  }

  const config = overrideConfig || getLlmConfig();
  if (!config.apiKey) {
    throw new LlmServiceError(
      'LLM service is not configured on the server. Set LLM_API_KEY in server/.env.',
      503,
      'LLM_NOT_CONFIGURED'
    );
  }

  if (typeof fetchImpl !== 'function') {
    throw new LlmServiceError('Fetch implementation is unavailable on this runtime.', 500, 'FETCH_UNAVAILABLE');
  }

  const resolvedModel = model || config.model;
  const resolvedTimeoutMs = timeoutMs || config.timeoutMs;
  const adapter = WIRE_FORMAT_ADAPTERS[config.wireFormat] || WIRE_FORMAT_ADAPTERS.gemini;

  const requestSpec = adapter.buildRequest({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: resolvedModel,
    prompt: prompt.trim(),
    systemPrompt: systemPrompt ? systemPrompt.trim() : '',
    maxTokens,
    temperature,
    jsonMode: Boolean(jsonMode),
  });

  const startedAt = Date.now();
  const maxAttempts = 2;
  let response;
  let payload = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const remainingMs = resolvedTimeoutMs - (Date.now() - startedAt);
    if (remainingMs <= 0) {
      throw new LlmServiceError(
        `LLM request timed out after ${resolvedTimeoutMs}ms.`,
        504,
        'LLM_TIMEOUT'
      );
    }

    const linkedAbort = createLinkedAbortController(remainingMs, externalSignal);
    try {
      response = await fetchImpl(requestSpec.url, {
        method: 'POST',
        headers: requestSpec.headers,
        body: JSON.stringify(requestSpec.body),
        signal: linkedAbort.signal,
      });
    } catch (error) {
      if (linkedAbort.didExternalAbort()) {
        throw new LlmServiceError('LLM request aborted due to API request timeout.', 504, 'REQUEST_TIMEOUT');
      }
      if (error?.name === 'AbortError' || linkedAbort.didTimeout()) {
        throw new LlmServiceError(
          `LLM request timed out after ${resolvedTimeoutMs}ms.`,
          504,
          'LLM_TIMEOUT'
        );
      }
      throw new LlmServiceError(
        `Unable to reach LLM provider: ${redactSecrets(error?.message || 'Network error', config.apiKey)}`,
        502,
        'LLM_NETWORK_ERROR'
      );
    } finally {
      linkedAbort.cleanup();
    }

    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (response.ok) {
      break;
    }

    const canRetryTransient =
      response.status === 503 &&
      attempt < maxAttempts &&
      resolvedTimeoutMs - (Date.now() - startedAt) > 1500 &&
      !externalSignal?.aborted;

    if (canRetryTransient) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      continue;
    }

    const upstreamMsg =
      payload?.error?.message || payload?.message || `Provider returned HTTP ${response.status}`;
    throw new LlmServiceError(
      `LLM provider error (${response.status}): ${redactSecrets(upstreamMsg, config.apiKey)}`,
      502,
      'LLM_UPSTREAM_ERROR'
    );
  }

  const normalized = adapter.extractResponse(payload, resolvedModel);
  if (!normalized.text) {
    throw new LlmServiceError(
      'LLM provider returned an empty or unreadable response.',
      502,
      'LLM_INVALID_RESPONSE'
    );
  }

  return {
    text: normalized.text,
    model: normalized.model,
    provider: config.provider,
    usage: normalized.usage,
    latencyMs: Date.now() - startedAt,
  };
}
