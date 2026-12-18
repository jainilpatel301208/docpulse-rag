import { getCostControlConfig } from '../config/env.js';

const rateBuckets = new Map();
const MAX_BUCKET_ENTRIES = 5000;

function pruneExpiredBuckets(nowMs) {
  for (const [key, bucket] of rateBuckets.entries()) {
    if (bucket.resetAt <= nowMs) {
      rateBuckets.delete(key);
    }
  }
}

function defaultKeyGenerator(req) {
  if (req.user?._id) {
    return `user:${String(req.user._id)}`;
  }
  const forwarded = req.headers?.['x-forwarded-for'];
  const ip =
    (typeof forwarded === 'string' && forwarded.split(',')[0]?.trim()) ||
    req.ip ||
    req.socket?.remoteAddress ||
    'unknown';
  return `ip:${ip}`;
}

/**
 * Creates a sliding/fixed-window rate-limiting middleware with standard X-RateLimit-* headers.
 * Supports per-app test overrides via `req.app.locals.rateLimitConfig[scope]`.
 */
export function createRateLimiter({
  scope = 'ai',
  windowMs,
  maxRequests,
  keyGenerator = defaultKeyGenerator,
  message = 'Too many requests. Please wait before sending another request.',
} = {}) {
  return function rateLimitMiddleware(req, res, next) {
    const config = getCostControlConfig();
    const appOverride = req.app?.locals?.rateLimitConfig?.[scope];

    const resolvedWindowMs =
      appOverride?.windowMs ??
      windowMs ??
      (scope === 'auth' ? config.authRateLimitWindowMs : config.rateLimitWindowMs);

    const resolvedMax =
      appOverride?.maxRequests ??
      maxRequests ??
      (scope === 'auth' ? config.authRateLimitMaxRequests : config.rateLimitMaxRequests);

    if (!Number.isFinite(resolvedMax) || resolvedMax <= 0) {
      return next();
    }

    const nowMs = Date.now();
    if (rateBuckets.size > MAX_BUCKET_ENTRIES) {
      pruneExpiredBuckets(nowMs);
    }

    const key = `${scope}:${keyGenerator(req)}`;
    let bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt <= nowMs) {
      bucket = {
        count: 0,
        resetAt: nowMs + resolvedWindowMs,
      };
      rateBuckets.set(key, bucket);
    }

    bucket.count += 1;

    const remaining = Math.max(0, resolvedMax - bucket.count);
    const resetEpochSeconds = Math.ceil(bucket.resetAt / 1000);
    const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - nowMs) / 1000));

    res.setHeader('X-RateLimit-Limit', String(resolvedMax));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(resetEpochSeconds));

    if (bucket.count > resolvedMax) {
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        success: false,
        code: 'RATE_LIMIT_EXCEEDED',
        message: `${message} Retry after ${retryAfterSeconds}s.`,
        retryAfterSeconds,
        limit: resolvedMax,
        windowMs: resolvedWindowMs,
      });
    }

    return next();
  };
}

export const aiRateLimiter = createRateLimiter({
  scope: 'ai',
  message: 'AI query/upload rate limit exceeded.',
});

export const authRateLimiter = createRateLimiter({
  scope: 'auth',
  message: 'Authentication rate limit exceeded.',
});

/**
 * Clears all rate-limit buckets (used by automated tests).
 */
export function resetRateLimitStore() {
  rateBuckets.clear();
}
