import crypto from 'crypto';
import { getCostControlConfig } from '../config/env.js';

const responseCache = new Map();
let cacheHits = 0;
let cacheMisses = 0;

function normalizeQuestionForCache(question) {
  return String(question || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * Produces a deterministic fingerprint for inline document inputs so repeated
 * identical inline Q&A queries can hit the cache without cross-content collisions.
 */
export function buildInlineSourceFingerprint({
  parsedDocument = null,
  text = null,
  title = null,
  pages = null,
  documents = null,
  chunks = null,
} = {}) {
  if (!parsedDocument && text === undefined && !pages && !documents && !chunks) {
    return null;
  }

  const payload = {
    title: typeof title === 'string' ? title.trim() : null,
    text: typeof text === 'string' ? text : null,
    parsedText: parsedDocument?.cleanedText || null,
    pages: Array.isArray(pages) ? pages : null,
    documents: Array.isArray(documents) ? documents : null,
    chunks: Array.isArray(chunks)
      ? chunks.map((c) => ({
          chunkId: c.chunkId,
          documentId: c.documentId,
          pageNumber: c.pageNumber,
          content: c.content,
        }))
      : null,
  };

  return sha256(JSON.stringify(payload));
}

/**
 * Builds a user-scoped SHA-256 cache key covering the normalized question,
 * target document scope, and retrieval/generation parameters.
 */
export function buildRagCacheKey({
  userId = null,
  question,
  documentIds = [],
  inlineFingerprint = null,
  topK = 4,
  minSimilarity = 0.2,
  maxTokens = 400,
  temperature = 0.1,
  chunkSize = 600,
  chunkOverlap = 100,
} = {}) {
  const scope = userId ? String(userId).trim() : 'anon';
  const sortedDocIds = Array.isArray(documentIds)
    ? [...new Set(documentIds.map((id) => String(id).trim()).filter(Boolean))].sort()
    : [];

  const canonical = JSON.stringify({
    userId: scope,
    question: normalizeQuestionForCache(question),
    documentIds: sortedDocIds,
    inlineFingerprint: inlineFingerprint || null,
    topK: Number(topK),
    minSimilarity: Number(minSimilarity),
    maxTokens: Number(maxTokens),
    temperature: Number(temperature),
    chunkSize: Number(chunkSize),
    chunkOverlap: Number(chunkOverlap),
  });

  return `rag:${scope}:${sha256(canonical)}`;
}

function pruneExpiredEntries(nowMs = Date.now()) {
  for (const [key, entry] of responseCache.entries()) {
    if (entry.expiresAt <= nowMs) {
      responseCache.delete(key);
    }
  }
}

function cloneResult(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * Looks up a cached RAG pipeline result. Updates LRU order and hit/miss counters.
 */
export function getCachedRagResponse(cacheKey, { ttlMs, nowMs = Date.now() } = {}) {
  const config = getCostControlConfig();
  const effectiveTtlMs = ttlMs !== undefined ? ttlMs : config.cacheTtlMs;

  if (!cacheKey || effectiveTtlMs <= 0) {
    return null;
  }

  const entry = responseCache.get(cacheKey);
  if (!entry) {
    cacheMisses += 1;
    return null;
  }

  if (entry.expiresAt <= nowMs) {
    responseCache.delete(cacheKey);
    cacheMisses += 1;
    return null;
  }

  // Refresh LRU recency
  responseCache.delete(cacheKey);
  responseCache.set(cacheKey, entry);
  cacheHits += 1;

  const cloned = cloneResult(entry.result);
  const originalTokens = Number(cloned?.usage?.totalTokens) || 0;

  return {
    ...cloned,
    cached: true,
    cacheHit: true,
    usage: {
      ...(cloned.usage || {}),
      ingestionLatencyMs: 0,
      queryEmbeddingLatencyMs: 0,
      llmLatencyMs: 0,
      totalLatencyMs: 0,
      embeddingTokens: 0,
      promptTokens: 0,
      completionTokens: 0,
      llmTokens: 0,
      totalTokens: 0,
      savedTokens: originalTokens,
    },
  };
}

/**
 * Stores a completed RAG result in the bounded TTL/LRU cache.
 */
export function setCachedRagResponse(
  cacheKey,
  result,
  { userId = null, ttlMs, maxEntries, nowMs = Date.now() } = {}
) {
  const config = getCostControlConfig();
  const effectiveTtlMs = ttlMs !== undefined ? ttlMs : config.cacheTtlMs;
  const effectiveMaxEntries = maxEntries !== undefined ? maxEntries : config.cacheMaxEntries;

  if (!cacheKey || !result || effectiveTtlMs <= 0 || effectiveMaxEntries <= 0) {
    return false;
  }

  pruneExpiredEntries(nowMs);

  if (responseCache.has(cacheKey)) {
    responseCache.delete(cacheKey);
  }
  while (responseCache.size >= effectiveMaxEntries) {
    const oldestKey = responseCache.keys().next().value;
    if (!oldestKey) break;
    responseCache.delete(oldestKey);
  }

  responseCache.set(cacheKey, {
    userId: userId ? String(userId).trim() : 'anon',
    result: cloneResult(result),
    createdAt: nowMs,
    expiresAt: nowMs + effectiveTtlMs,
  });

  return true;
}

/**
 * Invalidates all cached Q&A responses owned by `userId` (e.g. after document upload/delete).
 */
export function invalidateUserCache(userId) {
  if (!userId) return 0;
  const scope = String(userId).trim();
  let removed = 0;
  for (const [key, entry] of responseCache.entries()) {
    if (entry.userId === scope) {
      responseCache.delete(key);
      removed += 1;
    }
  }
  return removed;
}

/**
 * Returns live cache size and hit/miss metrics.
 */
export function getCacheStats({ ttlMs, maxEntries } = {}) {
  const config = getCostControlConfig();
  const effectiveTtlMs = ttlMs !== undefined ? ttlMs : config.cacheTtlMs;
  const effectiveMaxEntries = maxEntries !== undefined ? maxEntries : config.cacheMaxEntries;
  pruneExpiredEntries();

  const totalLookups = cacheHits + cacheMisses;
  return {
    enabled: effectiveTtlMs > 0,
    entries: responseCache.size,
    maxEntries: effectiveMaxEntries,
    ttlMs: effectiveTtlMs,
    hits: cacheHits,
    misses: cacheMisses,
    hitRate: totalLookups > 0 ? Number((cacheHits / totalLookups).toFixed(4)) : 0,
  };
}

/**
 * Clears the entire response cache and resets hit/miss counters.
 */
export function clearResponseCache() {
  responseCache.clear();
  cacheHits = 0;
  cacheMisses = 0;
}
