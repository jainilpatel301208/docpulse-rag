import crypto from 'crypto';
import mongoose from 'mongoose';
import { isDatabaseConnected } from '../config/db.js';
import { getCostControlConfig } from '../config/env.js';
import UsageLog from '../models/UsageLog.js';

const DEFAULT_USAGE_CREATE = UsageLog.create;
const MAX_MEMORY_USAGE_LOGS = 2000;
const DAY_MS = 24 * 60 * 60 * 1000;

const memoryUsageLogs = [];

function normalizeUserId(userId) {
  if (userId === undefined || userId === null) return null;
  const str = String(userId).trim();
  return str || null;
}

function shouldUseMongoCollection() {
  if (!isDatabaseConnected()) return false;
  // Avoid Mongoose command buffering when tests mock readyState=1 without a real db or UsageLog mocks
  return Boolean(mongoose.connection.db) || UsageLog.create !== DEFAULT_USAGE_CREATE;
}

function toPublicUsageLog(entry) {
  const createdAt =
    entry.createdAt instanceof Date
      ? entry.createdAt.toISOString()
      : entry.createdAt || new Date().toISOString();

  return {
    logId: entry.logId || (entry._id ? String(entry._id) : null),
    userId: entry.userId ? String(entry.userId) : null,
    endpoint: entry.endpoint,
    operation: entry.operation || 'rag_query',
    model: entry.model || null,
    provider: entry.provider || null,
    promptTokens: Number(entry.promptTokens) || 0,
    completionTokens: Number(entry.completionTokens) || 0,
    embeddingTokens: Number(entry.embeddingTokens) || 0,
    totalTokens: Number(entry.totalTokens) || 0,
    savedTokens: Number(entry.savedTokens) || 0,
    cached: Boolean(entry.cached),
    statusCode: Number(entry.statusCode) || 200,
    latencyMs: Number(entry.latencyMs) || 0,
    createdAt,
  };
}

function nonNegativeInt(value) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.trunc(num) : 0;
}

/**
 * Records a single API usage event per user into MongoDB (when connected) or the in-memory store.
 * Designed to never throw and disrupt a user response if logging fails.
 */
export async function logApiUsage({
  userId = null,
  endpoint,
  operation = 'rag_query',
  model = null,
  provider = null,
  promptTokens = 0,
  completionTokens = 0,
  embeddingTokens = 0,
  totalTokens,
  savedTokens = 0,
  cached = false,
  statusCode = 200,
  latencyMs = 0,
} = {}) {
  const normalizedPrompt = nonNegativeInt(promptTokens);
  const normalizedCompletion = nonNegativeInt(completionTokens);
  const normalizedEmbedding = nonNegativeInt(embeddingTokens);
  const computedTotal =
    totalTokens !== undefined
      ? nonNegativeInt(totalTokens)
      : normalizedPrompt + normalizedCompletion + normalizedEmbedding;

  const entry = {
    logId: `ulog_${crypto.randomBytes(6).toString('hex')}`,
    userId: normalizeUserId(userId),
    endpoint: String(endpoint || 'unknown').slice(0, 120),
    operation: String(operation || 'rag_query').slice(0, 64),
    model: model ? String(model) : null,
    provider: provider ? String(provider) : null,
    promptTokens: normalizedPrompt,
    completionTokens: normalizedCompletion,
    embeddingTokens: normalizedEmbedding,
    totalTokens: computedTotal,
    savedTokens: nonNegativeInt(savedTokens),
    cached: Boolean(cached),
    statusCode: Number(statusCode) || 200,
    latencyMs: nonNegativeInt(latencyMs),
    createdAt: new Date(),
  };

  try {
    if (shouldUseMongoCollection()) {
      const created = await UsageLog.create(entry);
      return toPublicUsageLog(created);
    }

    memoryUsageLogs.unshift(entry);
    if (memoryUsageLogs.length > MAX_MEMORY_USAGE_LOGS) {
      memoryUsageLogs.length = MAX_MEMORY_USAGE_LOGS;
    }
    return toPublicUsageLog(entry);
  } catch (err) {
    if (process.env.NODE_ENV !== 'test') {
      console.warn('[DocPulse UsageLog] Failed to record usage log:', err?.message || err);
    }
    return null;
  }
}

async function fetchUserUsageRecords(userId) {
  const scopedUserId = normalizeUserId(userId);
  if (!scopedUserId) return [];

  if (shouldUseMongoCollection()) {
    const docs = await UsageLog.find({ userId: scopedUserId }).sort({ createdAt: -1 }).limit(500);
    return Array.isArray(docs) ? docs.map(toPublicUsageLog) : [];
  }

  return memoryUsageLogs
    .filter((entry) => entry.userId === scopedUserId)
    .map(toPublicUsageLog);
}

/**
 * Computes rolling 24-hour token consumption and request count for a user.
 */
export async function getDailyTokenUsage(userId, nowMs = Date.now()) {
  const records = await fetchUserUsageRecords(userId);
  const cutoffMs = nowMs - DAY_MS;

  let tokensUsed24h = 0;
  let requests24h = 0;

  for (const record of records) {
    const ts = new Date(record.createdAt).getTime();
    if (Number.isFinite(ts) && ts >= cutoffMs) {
      requests24h += 1;
      if (!record.cached) {
        tokensUsed24h += record.totalTokens;
      }
    }
  }

  return { tokensUsed24h, requests24h };
}

/**
 * Checks whether a user is within their rolling 24-hour token budget.
 */
export async function checkDailyTokenQuota(
  userId,
  dailyTokenLimit = getCostControlConfig().dailyTokenLimit
) {
  if (!userId || !dailyTokenLimit || dailyTokenLimit <= 0) {
    return {
      allowed: true,
      tokensUsed24h: 0,
      dailyTokenLimit: dailyTokenLimit || 0,
      remainingTokens24h: null,
    };
  }

  const { tokensUsed24h, requests24h } = await getDailyTokenUsage(userId);
  const remainingTokens24h = Math.max(0, dailyTokenLimit - tokensUsed24h);

  return {
    allowed: tokensUsed24h < dailyTokenLimit,
    tokensUsed24h,
    requests24h,
    dailyTokenLimit,
    remainingTokens24h,
  };
}

/**
 * Aggregates per-user usage totals, cache savings, quota status, and recent logs.
 */
export async function getUserUsageSummary({
  userId,
  limit = 20,
  costConfig = getCostControlConfig(),
  cacheStats = null,
} = {}) {
  const records = await fetchUserUsageRecords(userId);
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);

  let totalRequests = 0;
  let cacheHits = 0;
  let cacheMisses = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let embeddingTokens = 0;
  let totalTokens = 0;
  let savedTokens = 0;
  let latencySum = 0;

  const cutoffMs = Date.now() - DAY_MS;
  let tokensUsed24h = 0;
  let requests24h = 0;

  for (const record of records) {
    totalRequests += 1;
    if (record.cached) {
      cacheHits += 1;
      savedTokens += record.savedTokens;
    } else {
      cacheMisses += 1;
      promptTokens += record.promptTokens;
      completionTokens += record.completionTokens;
      embeddingTokens += record.embeddingTokens;
      totalTokens += record.totalTokens;
    }
    latencySum += record.latencyMs;

    const ts = new Date(record.createdAt).getTime();
    if (Number.isFinite(ts) && ts >= cutoffMs) {
      requests24h += 1;
      if (!record.cached) {
        tokensUsed24h += record.totalTokens;
      }
    }
  }

  const dailyLimit = costConfig.dailyTokenLimit;
  const cacheHitRate = totalRequests > 0 ? Number((cacheHits / totalRequests).toFixed(4)) : 0;
  const avgLatencyMs = totalRequests > 0 ? Math.round(latencySum / totalRequests) : 0;

  return {
    totals: {
      totalRequests,
      cacheHits,
      cacheMisses,
      cacheHitRate,
      promptTokens,
      completionTokens,
      embeddingTokens,
      totalTokens,
      savedTokens,
      avgLatencyMs,
    },
    daily: {
      tokensUsed24h,
      tokenLimit24h: dailyLimit,
      remainingTokens24h: dailyLimit > 0 ? Math.max(0, dailyLimit - tokensUsed24h) : null,
      requests24h,
    },
    rateLimit: {
      maxRequests: costConfig.rateLimitMaxRequests,
      windowMs: costConfig.rateLimitWindowMs,
    },
    limits: {
      maxQuestionChars: costConfig.maxQuestionChars,
      maxInlineTextChars: costConfig.maxInlineTextChars,
      maxContextChars: costConfig.maxContextChars,
      maxCompletionTokens: costConfig.maxCompletionTokens,
    },
    ...(cacheStats ? { cache: cacheStats } : {}),
    recentLogs: records.slice(0, safeLimit),
  };
}

/**
 * Clears all usage logs from the in-memory fallback store (used by automated tests).
 */
export function clearUsageLogs() {
  memoryUsageLogs.length = 0;
}
