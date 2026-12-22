const DEV_FALLBACK_JWT_SECRET = 'docpulse_dev_only_secret_change_in_production';

const LLM_PROVIDER_PRESETS = {
  gemini: {
    wireFormat: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-3.5-flash-lite',
    embeddingModel: 'gemini-embedding-001',
  },
  openai: {
    wireFormat: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    embeddingModel: 'text-embedding-3-small',
  },
  groq: {
    wireFormat: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
    embeddingModel: '',
  },
  openrouter: {
    wireFormat: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4o-mini',
    embeddingModel: 'openai/text-embedding-3-small',
  },
};

const DEFAULT_LLM_TIMEOUT_MS = 20000;
const MIN_LLM_TIMEOUT_MS = 1000;
const MAX_LLM_TIMEOUT_MS = 60000;
const DEFAULT_API_TIMEOUT_MS = 30000;
const MAX_API_TIMEOUT_MS = 120000;

function clampInt(rawValue, fallback, min, max) {
  if (rawValue === undefined || rawValue === null || rawValue === '') {
    return fallback;
  }
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(Math.max(Math.trunc(parsed), min), max);
}

/**
 * Resolves Day 27 cost-control, caching, input/token caps, and rate-limiting bounds.
 */
export function getCostControlConfig(env = process.env) {
  return {
    maxQuestionChars: 500,
    maxInlineTextChars: 100000,
    maxContextChars: clampInt(env.MAX_CONTEXT_CHARS, 12000, 1000, 100000),
    maxCompletionTokens: clampInt(env.MAX_COMPLETION_TOKENS, 600, 50, 2048),
    dailyTokenLimit: clampInt(env.DAILY_TOKEN_LIMIT, 250000, 0, 10000000),
    rateLimitWindowMs: clampInt(env.RATE_LIMIT_WINDOW_MS, 60000, 1000, 3600000),
    rateLimitMaxRequests: clampInt(env.RATE_LIMIT_MAX_REQUESTS, 30, 1, 1000),
    authRateLimitWindowMs: clampInt(env.AUTH_RATE_LIMIT_WINDOW_MS, 900000, 1000, 3600000),
    authRateLimitMaxRequests: clampInt(env.AUTH_RATE_LIMIT_MAX_REQUESTS, 30, 1, 1000),
    cacheTtlMs: clampInt(env.CACHE_TTL_MS, 300000, 0, 86400000),
    cacheMaxEntries: clampInt(env.CACHE_MAX_ENTRIES, 200, 1, 5000),
  };
}

/**
 * Resolves HTTP request timeout bounds for standard and AI pipeline routes.
 */
export function getApiTimeoutConfig(env = process.env) {
  const parsed = Number(env.API_TIMEOUT_MS);
  const hasExplicit = Number.isFinite(parsed);
  const defaultTimeoutMs = hasExplicit
    ? Math.min(Math.max(Math.trunc(parsed), MIN_LLM_TIMEOUT_MS), MAX_API_TIMEOUT_MS)
    : DEFAULT_API_TIMEOUT_MS;

  const llmConfig = getLlmConfig(env);
  const aiTimeoutMs = hasExplicit ? defaultTimeoutMs : Math.max(defaultTimeoutMs, llmConfig.timeoutMs);

  return {
    defaultTimeoutMs,
    aiTimeoutMs,
  };
}

/**
 * Resolves server-side LLM configuration from environment variables.
 * Keeps LLM_API_KEY strictly on the backend and applies safe defaults and bounds.
 */
export function getLlmConfig(env = process.env) {
  const rawProvider = typeof env.LLM_PROVIDER === 'string' ? env.LLM_PROVIDER.trim().toLowerCase() : '';
  const provider = rawProvider && LLM_PROVIDER_PRESETS[rawProvider] ? rawProvider : 'gemini';
  const preset = LLM_PROVIDER_PRESETS[provider];

  const apiKey = typeof env.LLM_API_KEY === 'string' ? env.LLM_API_KEY.trim() : '';
  const rawBaseUrl = typeof env.LLM_BASE_URL === 'string' ? env.LLM_BASE_URL.trim() : '';
  const baseUrl = (rawBaseUrl || preset.baseUrl).replace(/\/+$/, '');
  const rawModel = typeof env.LLM_MODEL === 'string' ? env.LLM_MODEL.trim() : '';
  const model = rawModel || preset.model;

  const parsedTimeout = Number(env.LLM_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(parsedTimeout)
    ? Math.min(Math.max(Math.trunc(parsedTimeout), MIN_LLM_TIMEOUT_MS), MAX_LLM_TIMEOUT_MS)
    : DEFAULT_LLM_TIMEOUT_MS;

  return {
    provider,
    wireFormat: preset.wireFormat,
    apiKey,
    baseUrl,
    model,
    timeoutMs,
    configured: Boolean(apiKey),
  };
}

/**
 * Resolves server-side embedding configuration from environment variables.
 * Falls back to the configured LLM provider/key unless EMBEDDING_* overrides are set.
 */
export function getEmbeddingConfig(env = process.env) {
  const llmConfig = getLlmConfig(env);
  const rawProvider =
    typeof env.EMBEDDING_PROVIDER === 'string' ? env.EMBEDDING_PROVIDER.trim().toLowerCase() : '';
  const provider = rawProvider && LLM_PROVIDER_PRESETS[rawProvider] ? rawProvider : llmConfig.provider;
  const preset = LLM_PROVIDER_PRESETS[provider];

  const rawApiKey = typeof env.EMBEDDING_API_KEY === 'string' ? env.EMBEDDING_API_KEY.trim() : '';
  const apiKey = rawApiKey || llmConfig.apiKey;

  const rawBaseUrl = typeof env.EMBEDDING_BASE_URL === 'string' ? env.EMBEDDING_BASE_URL.trim() : '';
  const baseUrl = (
    rawBaseUrl || (provider === llmConfig.provider ? llmConfig.baseUrl : preset.baseUrl)
  ).replace(/\/+$/, '');

  const rawModel = typeof env.EMBEDDING_MODEL === 'string' ? env.EMBEDDING_MODEL.trim() : '';
  const model = rawModel || preset.embeddingModel;

  return {
    provider,
    wireFormat: preset.wireFormat,
    apiKey,
    baseUrl,
    model,
    timeoutMs: llmConfig.timeoutMs,
    configured: Boolean(apiKey && model),
  };
}

/**
 * Parses comma-separated CLIENT_URL origins and normalizes trailing slashes.
 * Returns null when unrestricted (development/test default).
 */
export function getAllowedOrigins(rawClientUrl = process.env.CLIENT_URL) {
  if (!rawClientUrl || typeof rawClientUrl !== 'string') {
    return null;
  }

  const list = rawClientUrl
    .split(',')
    .map((origin) => origin.trim().replace(/\/$/, ''))
    .filter(Boolean);

  if (list.length === 0 || list.includes('*')) {
    return null;
  }

  return list;
}

function originPatternToRegex(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  const regexBody = escaped.replace(/\*/g, '[a-zA-Z0-9.-]+');
  return new RegExp(`^${regexBody}$`, 'i');
}

export function isOriginAllowed(origin, allowedOrigins = getAllowedOrigins()) {
  if (!origin) return true;
  if (!allowedOrigins) return true;
  const normalized = String(origin).trim().replace(/\/$/, '');
  return allowedOrigins.some((entry) => {
    if (entry === normalized) return true;
    if (entry.includes('*')) {
      return originPatternToRegex(entry).test(normalized);
    }
    return false;
  });
}

export function createCorsOptions(rawClientUrl) {
  const hasExplicitOrigins = rawClientUrl !== undefined;
  const fixedOrigins = hasExplicitOrigins ? getAllowedOrigins(rawClientUrl) : null;

  return {
    origin(origin, callback) {
      const allowedOrigins = hasExplicitOrigins ? fixedOrigins : getAllowedOrigins();
      if (isOriginAllowed(origin, allowedOrigins)) {
        return callback(null, true);
      }
      const error = new Error(`CORS blocked origin: ${origin}`);
      error.statusCode = 403;
      error.code = 'CORS_ORIGIN_BLOCKED';
      return callback(error);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    exposedHeaders: [
      'X-Cache',
      'X-RateLimit-Limit',
      'X-RateLimit-Remaining',
      'X-RateLimit-Reset',
      'Retry-After',
    ],
  };
}

/**
 * Resolves the JWT signing/verification secret (reusing Track A pattern).
 * In production, JWT_SECRET must be explicitly provided via environment variables.
 */
export function getJwtSecret(env = process.env) {
  const configured = typeof env.JWT_SECRET === 'string' ? env.JWT_SECRET.trim() : '';
  if (configured) {
    return configured;
  }

  if (env.NODE_ENV === 'production') {
    throw new Error('FATAL: JWT_SECRET environment variable is required in production.');
  }

  return DEV_FALLBACK_JWT_SECRET;
}

const PLACEHOLDER_JWT_SECRETS = new Set([
  DEV_FALLBACK_JWT_SECRET,
  'replace_with_long_random_jwt_secret',
  'replace_with_a_strong_random_secret_at_least_32_chars',
  'changeme',
  'secret',
]);

/**
 * Validates required environment variables and checks non-fatal deployment warnings in production.
 */
export function validateProductionEnv(env = process.env) {
  if (env.NODE_ENV !== 'production') {
    return { valid: true, missing: [], warnings: [] };
  }

  const missing = [];
  if (!env.MONGODB_URI || !env.MONGODB_URI.trim()) {
    missing.push('MONGODB_URI');
  }

  const jwtSecret = typeof env.JWT_SECRET === 'string' ? env.JWT_SECRET.trim() : '';
  if (!jwtSecret) {
    missing.push('JWT_SECRET');
  }

  if (missing.length > 0) {
    throw new Error(
      `Missing required production environment variables: ${missing.join(', ')}`
    );
  }

  if (PLACEHOLDER_JWT_SECRETS.has(jwtSecret.toLowerCase()) || jwtSecret.length < 16) {
    throw new Error(
      'Invalid JWT_SECRET in production: provide a strong non-placeholder secret of at least 16 characters.'
    );
  }

  const warnings = [];
  if (!env.CLIENT_URL || !env.CLIENT_URL.trim() || env.CLIENT_URL.trim() === '*') {
    warnings.push(
      'CLIENT_URL is unset or wildcard (*); set CLIENT_URL to your deployed frontend origin(s) to restrict CORS.'
    );
  }
  if (!env.LLM_API_KEY || !env.LLM_API_KEY.trim()) {
    warnings.push(
      'LLM_API_KEY is not configured; /api/documents/upload and /api/chat/ask will return 503 LLM_NOT_CONFIGURED.'
    );
  }

  return { valid: true, missing: [], warnings };
}
