import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  createCorsOptions,
  getJwtSecret,
  validateProductionEnv,
} from '../config/env.js';
import { errorHandler } from '../middlewares/errorHandler.js';
import { auditRepositorySecrets, scanTextForSecrets } from '../scripts/checkSecrets.js';
import { app } from '../server.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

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

test('validateProductionEnv enforces MONGODB_URI, non-placeholder JWT_SECRET, and surfaces warnings', () => {
  assert.deepEqual(validateProductionEnv({ NODE_ENV: 'test' }), {
    valid: true,
    missing: [],
    warnings: [],
  });

  assert.throws(
    () => validateProductionEnv({ NODE_ENV: 'production' }),
    /MONGODB_URI, JWT_SECRET/
  );

  assert.throws(
    () =>
      validateProductionEnv({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb+srv://user:pass@cluster.mongodb.net/docpulse',
        JWT_SECRET: 'replace_with_long_random_jwt_secret',
      }),
    /Invalid JWT_SECRET in production/i
  );

  assert.throws(
    () =>
      validateProductionEnv({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb+srv://user:pass@cluster.mongodb.net/docpulse',
        JWT_SECRET: 'too-short',
      }),
    /at least 16 characters/i
  );

  const validWithWarnings = validateProductionEnv({
    NODE_ENV: 'production',
    MONGODB_URI: 'mongodb+srv://user:pass@cluster.mongodb.net/docpulse',
    JWT_SECRET: 'prod_super_secure_jwt_secret_value_2026',
  });
  assert.equal(validWithWarnings.valid, true);
  assert.equal(validWithWarnings.warnings.length, 2);

  const fullyConfigured = validateProductionEnv({
    NODE_ENV: 'production',
    MONGODB_URI: 'mongodb+srv://user:pass@cluster.mongodb.net/docpulse',
    JWT_SECRET: 'prod_super_secure_jwt_secret_value_2026',
    CLIENT_URL: 'https://docpulse-rag.vercel.app',
    LLM_API_KEY: 'test-configured-key',
  });
  assert.deepEqual(fullyConfigured, { valid: true, missing: [], warnings: [] });
});

test('getJwtSecret rejects missing secret in production and accepts configured secret', () => {
  assert.throws(
    () => getJwtSecret({ NODE_ENV: 'production' }),
    /JWT_SECRET environment variable is required/i
  );
  assert.equal(
    getJwtSecret({ NODE_ENV: 'production', JWT_SECRET: 'strong_prod_secret_12345' }),
    'strong_prod_secret_12345'
  );
});

test('createCorsOptions exposes rate-limit/cache headers and returns 403 CORS_ORIGIN_BLOCKED for disallowed origins', async () => {
  const options = createCorsOptions('https://docpulse-rag.vercel.app, https://docpulse-*.vercel.app');
  assert.ok(options.exposedHeaders.includes('X-Cache'));
  assert.ok(options.exposedHeaders.includes('X-RateLimit-Remaining'));

  await new Promise((resolve, reject) => {
    options.origin('https://docpulse-preview-123.vercel.app', (err, allowed) => {
      if (err) return reject(err);
      assert.equal(allowed, true);
      resolve();
    });
  });

  await new Promise((resolve) => {
    options.origin('https://evil.example.com', (err) => {
      assert.ok(err);
      assert.equal(err.statusCode, 403);
      assert.equal(err.code, 'CORS_ORIGIN_BLOCKED');
      resolve();
    });
  });
});

test('security headers, CORS blocking, production error masking, and production /api/ai JWT guard work end-to-end', async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await withEnv(
      {
        NODE_ENV: 'production',
        CLIENT_URL: 'https://docpulse-rag.vercel.app',
        JWT_SECRET: 'prod_super_secure_jwt_secret_value_2026',
      },
      async () => {
        const healthRes = await fetch(`${baseUrl}/health`, {
          headers: {
            Origin: 'https://docpulse-rag.vercel.app',
            'x-forwarded-proto': 'https',
          },
        });
        assert.equal(healthRes.status, 200);
        assert.equal(healthRes.headers.get('x-powered-by'), null);
        assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
        assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
        assert.match(healthRes.headers.get('strict-transport-security') || '', /max-age=15552000/);
        assert.equal(
          healthRes.headers.get('access-control-allow-origin'),
          'https://docpulse-rag.vercel.app'
        );

        const blockedRes = await fetch(`${baseUrl}/health`, {
          headers: { Origin: 'https://evil.example.com' },
        });
        assert.equal(blockedRes.status, 403);
        const blockedBody = await blockedRes.json();
        assert.equal(blockedBody.code, 'CORS_ORIGIN_BLOCKED');

        const aiTestRes = await fetch(`${baseUrl}/api/ai/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: 'Hello' }),
        });
        assert.equal(aiTestRes.status, 401);
        const aiTestBody = await aiTestRes.json();
        assert.equal(aiTestBody.code, 'UNAUTHORIZED');
      }
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('errorHandler masks internal 500 error details in production', async () => {
  await withEnv({ NODE_ENV: 'production' }, async () => {
    let capturedStatus = null;
    let capturedJson = null;
    const mockRes = {
      headersSent: false,
      statusCode: 200,
      status(code) {
        capturedStatus = code;
        return this;
      },
      json(payload) {
        capturedJson = payload;
        return this;
      },
    };

    errorHandler(new Error('Database connection string leak details'), {}, mockRes, () => {});
    assert.equal(capturedStatus, 500);
    assert.equal(capturedJson.code, 'INTERNAL_SERVER_ERROR');
    assert.equal(capturedJson.message, 'Internal Server Error');
    assert.equal(capturedJson.stack, null);
  });
});

test('repository secret audit finds zero tracked .env files or leaked credentials', () => {
  const audit = auditRepositorySecrets(REPO_ROOT);
  assert.equal(audit.clean, true, JSON.stringify(audit));
  assert.ok(audit.scannedFiles > 20);

  const syntheticGemini = ['AIzaSy', 'SyntheticAuditPattern', '1234567890123'].join('');
  const syntheticMongo = ['mongodb+srv://', 'demoUser:', 'SynthPass99', '@prod.mongodb.net/db'].join('');
  const syntheticLeak = scanTextForSecrets(
    `GEMINI=${syntheticGemini}\nMONGO=${syntheticMongo}`,
    'leak.txt'
  );
  assert.equal(syntheticLeak.length, 2);
});
