import { getEmbeddingConfig } from '../config/env.js';
import {
  createLinkedAbortController,
  LlmServiceError,
  redactSecrets,
} from './llmService.js';

export const DEFAULT_EMBEDDING_BATCH_SIZE = 50;
export const MAX_EMBEDDING_INPUT_LENGTH = 8000;
export const DEFAULT_MOCK_DIMENSIONS = 64;

function normalizeGeminiModelPath(model) {
  return model.startsWith('models/') ? model : `models/${model}`;
}

function buildGeminiBatchEmbedRequest({ baseUrl, apiKey, model, texts, taskType }) {
  const modelPath = normalizeGeminiModelPath(model);
  return {
    url: `${baseUrl}/models/${encodeURIComponent(model.replace(/^models\//, ''))}:batchEmbedContents`,
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: {
      requests: texts.map((text) => {
        const entry = {
          model: modelPath,
          content: { parts: [{ text }] },
        };
        if (taskType) {
          entry.taskType = taskType;
        }
        return entry;
      }),
    },
  };
}

function buildOpenAiEmbedRequest({ baseUrl, apiKey, model, texts }) {
  return {
    url: `${baseUrl}/embeddings`,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: {
      model,
      input: texts,
    },
  };
}

function validateEmbeddingVector(vector, index) {
  if (!Array.isArray(vector) || vector.length === 0) {
    throw new LlmServiceError(
      `Embedding provider returned an empty vector at index ${index}.`,
      502,
      'EMBEDDING_INVALID_RESPONSE'
    );
  }
  for (let j = 0; j < vector.length; j += 1) {
    if (typeof vector[j] !== 'number' || !Number.isFinite(vector[j])) {
      throw new LlmServiceError(
        `Embedding provider returned a non-numeric value at vector ${index}[${j}].`,
        502,
        'EMBEDDING_INVALID_RESPONSE'
      );
    }
  }
  return vector;
}

function extractGeminiBatchEmbeddings(payload, expectedCount, fallbackModel) {
  const rawList = payload?.embeddings;
  if (!Array.isArray(rawList) || rawList.length !== expectedCount) {
    throw new LlmServiceError(
      `Embedding provider returned ${Array.isArray(rawList) ? rawList.length : 0} vectors for ${expectedCount} inputs.`,
      502,
      'EMBEDDING_INVALID_RESPONSE'
    );
  }

  const embeddings = rawList.map((item, idx) => validateEmbeddingVector(item?.values, idx));
  return {
    embeddings,
    model: fallbackModel,
    usage: { promptTokens: 0, totalTokens: 0 },
  };
}

function extractOpenAiEmbeddings(payload, expectedCount, fallbackModel) {
  const rawList = payload?.data;
  if (!Array.isArray(rawList) || rawList.length !== expectedCount) {
    throw new LlmServiceError(
      `Embedding provider returned ${Array.isArray(rawList) ? rawList.length : 0} vectors for ${expectedCount} inputs.`,
      502,
      'EMBEDDING_INVALID_RESPONSE'
    );
  }

  const sorted = [...rawList].sort((a, b) => (Number(a?.index) || 0) - (Number(b?.index) || 0));
  const embeddings = sorted.map((item, idx) => validateEmbeddingVector(item?.embedding, idx));
  const usage = payload?.usage || {};
  const promptTokens = Number(usage.prompt_tokens) || 0;

  return {
    embeddings,
    model: payload?.model || fallbackModel,
    usage: {
      promptTokens,
      totalTokens: Number(usage.total_tokens) || promptTokens,
    },
  };
}

const EMBEDDING_ADAPTERS = {
  gemini: {
    buildRequest: buildGeminiBatchEmbedRequest,
    extractResponse: extractGeminiBatchEmbeddings,
  },
  openai: {
    buildRequest: buildOpenAiEmbedRequest,
    extractResponse: extractOpenAiEmbeddings,
  },
};

function fnv1aHash(token) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Generates a deterministic L2-normalized feature-hashed embedding vector for offline
 * tests and `--mock` pipeline verification. Never used as a silent fallback in production.
 */
export function createDeterministicEmbedding(text, dimensions = DEFAULT_MOCK_DIMENSIONS) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new LlmServiceError('Embedding input text must be a non-empty string.', 400, 'INVALID_EMBEDDING_INPUT');
  }
  if (!Number.isInteger(dimensions) || dimensions < 8 || dimensions > 2048) {
    throw new LlmServiceError('Embedding dimensions must be an integer between 8 and 2048.', 400, 'INVALID_EMBEDDING_INPUT');
  }

  const vector = new Array(dimensions).fill(0);
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 2);

  const features = tokens.length > 0 ? [...tokens] : [text.toLowerCase().trim()];
  for (let i = 0; i < tokens.length - 1; i += 1) {
    features.push(`${tokens[i]}_${tokens[i + 1]}`);
  }

  for (const feature of features) {
    const h = fnv1aHash(feature);
    const bucket = h % dimensions;
    const sign = (h & 1) === 0 ? 1 : -1;
    vector[bucket] += sign;
  }

  const norm = Math.sqrt(vector.reduce((sum, val) => sum + val * val, 0));
  if (norm === 0) {
    vector[0] = 1;
    return vector;
  }
  return vector.map((val) => Number((val / norm).toFixed(6)));
}

/**
 * Computes cosine similarity between two equal-length numeric vectors.
 */
export function cosineSimilarity(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i += 1) {
    dot += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  if (normA === 0 || normB === 0) {
    return 0;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

async function runEmbeddingBatch({ texts, config, model, taskType, timeoutMs, fetchImpl, signal }) {
  const adapter = EMBEDDING_ADAPTERS[config.wireFormat] || EMBEDDING_ADAPTERS.gemini;
  const requestSpec = adapter.buildRequest({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model,
    texts,
    taskType,
  });

  const linkedAbort = createLinkedAbortController(timeoutMs, signal);

  let response;
  try {
    response = await fetchImpl(requestSpec.url, {
      method: 'POST',
      headers: requestSpec.headers,
      body: JSON.stringify(requestSpec.body),
      signal: linkedAbort.signal,
    });
  } catch (error) {
    if (linkedAbort.didExternalAbort()) {
      throw new LlmServiceError(
        'Embedding request aborted due to API request timeout.',
        504,
        'REQUEST_TIMEOUT'
      );
    }
    if (error?.name === 'AbortError' || linkedAbort.didTimeout()) {
      throw new LlmServiceError(
        `Embedding request timed out after ${timeoutMs}ms.`,
        504,
        'LLM_TIMEOUT'
      );
    }
    throw new LlmServiceError(
      `Unable to reach embedding provider: ${redactSecrets(error?.message || 'Network error', config.apiKey)}`,
      502,
      'LLM_NETWORK_ERROR'
    );
  } finally {
    linkedAbort.cleanup();
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const upstreamMsg =
      payload?.error?.message || payload?.message || `Provider returned HTTP ${response.status}`;
    throw new LlmServiceError(
      `Embedding provider error (${response.status}): ${redactSecrets(upstreamMsg, config.apiKey)}`,
      502,
      'LLM_UPSTREAM_ERROR'
    );
  }

  return adapter.extractResponse(payload, texts.length, model);
}

/**
 * Generates embedding vectors for an array of texts using the configured provider.
 */
export async function embedTexts(
  texts,
  {
    model,
    taskType = 'RETRIEVAL_DOCUMENT',
    batchSize = DEFAULT_EMBEDDING_BATCH_SIZE,
    timeoutMs,
  } = {},
  { fetchImpl = globalThis.fetch, config: overrideConfig, signal } = {}
) {
  if (signal?.aborted) {
    throw new LlmServiceError('Embedding request aborted due to API request timeout.', 504, 'REQUEST_TIMEOUT');
  }
  if (!Array.isArray(texts) || texts.length === 0) {
    throw new LlmServiceError(
      'Embedding input must be a non-empty array of strings.',
      400,
      'INVALID_EMBEDDING_INPUT'
    );
  }

  const normalizedTexts = texts.map((item, idx) => {
    if (typeof item !== 'string' || !item.trim()) {
      throw new LlmServiceError(
        `Embedding input at index ${idx} must be a non-empty string.`,
        400,
        'INVALID_EMBEDDING_INPUT'
      );
    }
    const trimmed = item.trim();
    if (trimmed.length > MAX_EMBEDDING_INPUT_LENGTH) {
      throw new LlmServiceError(
        `Embedding input at index ${idx} exceeds ${MAX_EMBEDDING_INPUT_LENGTH} characters.`,
        400,
        'EMBEDDING_INPUT_TOO_LONG'
      );
    }
    return trimmed;
  });

  const config = overrideConfig || getEmbeddingConfig();
  if (!config.apiKey) {
    throw new LlmServiceError(
      'Embedding service is not configured on the server. Set LLM_API_KEY in server/.env.',
      503,
      'LLM_NOT_CONFIGURED'
    );
  }

  const resolvedModel = model || config.model;
  if (!resolvedModel) {
    throw new LlmServiceError(
      `Provider "${config.provider}" does not define a default embedding model. Set EMBEDDING_MODEL or EMBEDDING_PROVIDER.`,
      400,
      'EMBEDDING_NOT_SUPPORTED'
    );
  }

  if (typeof fetchImpl !== 'function') {
    throw new LlmServiceError('Fetch implementation is unavailable on this runtime.', 500, 'FETCH_UNAVAILABLE');
  }

  const resolvedTimeoutMs = timeoutMs || config.timeoutMs;
  const resolvedBatchSize = Math.min(Math.max(Number(batchSize) || DEFAULT_EMBEDDING_BATCH_SIZE, 1), 100);

  const startedAt = Date.now();
  const allEmbeddings = [];
  let resolvedResponseModel = resolvedModel;
  let promptTokens = 0;
  let totalTokens = 0;

  for (let offset = 0; offset < normalizedTexts.length; offset += resolvedBatchSize) {
    const batch = normalizedTexts.slice(offset, offset + resolvedBatchSize);
    const batchResult = await runEmbeddingBatch({
      texts: batch,
      config,
      model: resolvedModel,
      taskType,
      timeoutMs: resolvedTimeoutMs,
      fetchImpl,
      signal,
    });

    allEmbeddings.push(...batchResult.embeddings);
    resolvedResponseModel = batchResult.model || resolvedResponseModel;
    promptTokens += batchResult.usage.promptTokens;
    totalTokens += batchResult.usage.totalTokens;
  }

  const dimensions = allEmbeddings[0].length;
  for (let i = 1; i < allEmbeddings.length; i += 1) {
    if (allEmbeddings[i].length !== dimensions) {
      throw new LlmServiceError(
        `Inconsistent embedding dimensions returned (${allEmbeddings[i].length} vs ${dimensions}).`,
        502,
        'EMBEDDING_INVALID_RESPONSE'
      );
    }
  }

  return {
    embeddings: allEmbeddings,
    dimensions,
    model: resolvedResponseModel,
    provider: config.provider,
    usage: { promptTokens, totalTokens },
    latencyMs: Date.now() - startedAt,
  };
}

/**
 * Generates a single embedding vector (convenience wrapper for query or single-chunk embedding).
 */
export async function embedText(text, options = {}, runtimeOptions = {}) {
  const result = await embedTexts([text], options, runtimeOptions);
  return {
    embedding: result.embeddings[0],
    dimensions: result.dimensions,
    model: result.model,
    provider: result.provider,
    usage: result.usage,
    latencyMs: result.latencyMs,
  };
}

/**
 * Attaches embedding vectors to chunk objects produced by chunkingService.
 */
export async function embedChunks(chunks, options = {}, runtimeOptions = {}) {
  if (!Array.isArray(chunks) || chunks.length === 0) {
    throw new LlmServiceError(
      'embedChunks requires a non-empty array of chunk objects.',
      400,
      'INVALID_EMBEDDING_INPUT'
    );
  }

  const texts = chunks.map((chunk) => chunk?.content);
  const result = await embedTexts(texts, { ...options, taskType: 'RETRIEVAL_DOCUMENT' }, runtimeOptions);

  const embeddedChunks = chunks.map((chunk, index) => ({
    ...chunk,
    embedding: result.embeddings[index],
    embeddingDimensions: result.dimensions,
    embeddingModel: result.model,
  }));

  return {
    chunks: embeddedChunks,
    stats: {
      chunkCount: embeddedChunks.length,
      dimensions: result.dimensions,
      model: result.model,
      provider: result.provider,
      usage: result.usage,
      latencyMs: result.latencyMs,
    },
  };
}
