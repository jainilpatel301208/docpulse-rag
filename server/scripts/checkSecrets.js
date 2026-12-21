import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '../..');

const FORBIDDEN_TRACKED_FILE_PATTERNS = [
  /(^|\/)\.env$/i,
  /(^|\/)\.env\.(?!example$)[^/]+$/i,
  /\.(pem|key|p12|pfx)$/i,
  /(^|\/)id_(rsa|ed25519)$/i,
];

const SECRET_VALUE_RULES = [
  {
    name: 'Google / Gemini API key',
    regex: /\bAIza[0-9A-Za-z_-]{20,}\b/g,
    ignoreTestDummy: (match) => /TestKey|00000000|example|placeholder/i.test(match),
  },
  {
    name: 'OpenAI / Stripe-style secret key',
    regex: /\bsk-(?:proj-|live-|test-)?[0-9A-Za-z_-]{20,}\b/g,
    ignoreTestDummy: (match) => /test|example|placeholder|0000/i.test(match),
  },
  {
    name: 'Groq API key',
    regex: /\bgsk_[0-9A-Za-z]{20,}\b/g,
  },
  {
    name: 'OpenRouter API key',
    regex: /\bsk-or-v1-[0-9A-Za-z]{20,}\b/g,
  },
  {
    name: 'GitHub personal access token',
    regex: /\bgh[pousr]_[0-9A-Za-z]{20,}\b/g,
  },
  {
    name: 'AWS access key ID',
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
  },
  {
    name: 'MongoDB URI with embedded credentials',
    regex: /mongodb(?:\+srv)?:\/\/([^:\s/<>]+):([^@\s<>]+)@[^\s"'`]+/gi,
    ignoreTestDummy: (match) =>
      /<username>|<password>|user:pass|example|localhost/i.test(match),
  },
];

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.pdf',
  '.woff',
  '.woff2',
  '.ttf',
]);

export function scanTextForSecrets(content, filePath = '<inline>') {
  const findings = [];
  const lines = String(content || '').split(/\r?\n/);

  lines.forEach((line, idx) => {
    for (const rule of SECRET_VALUE_RULES) {
      rule.regex.lastIndex = 0;
      let match;
      while ((match = rule.regex.exec(line)) !== null) {
        const value = match[0];
        if (typeof rule.ignoreTestDummy === 'function' && rule.ignoreTestDummy(value)) {
          continue;
        }
        findings.push({
          file: filePath,
          line: idx + 1,
          type: rule.name,
        });
      }
    }
  });

  return findings;
}

export function listTrackedFiles(repoRoot = DEFAULT_REPO_ROOT) {
  const output = execFileSync('git', ['-C', repoRoot, 'ls-files', '-z'], {
    encoding: 'utf8',
  });
  return output.split('\0').filter(Boolean);
}

export function auditRepositorySecrets(repoRoot = DEFAULT_REPO_ROOT) {
  const trackedFiles = listTrackedFiles(repoRoot);
  const forbiddenFiles = [];
  const secretFindings = [];

  for (const relPath of trackedFiles) {
    if (FORBIDDEN_TRACKED_FILE_PATTERNS.some((pattern) => pattern.test(relPath))) {
      forbiddenFiles.push(relPath);
      continue;
    }

    const ext = path.extname(relPath).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext)) continue;

    const fullPath = path.join(repoRoot, relPath);
    if (!fs.existsSync(fullPath)) continue;

    const stats = fs.statSync(fullPath);
    if (!stats.isFile() || stats.size > 1024 * 1024) continue;

    const text = fs.readFileSync(fullPath, 'utf8');
    secretFindings.push(...scanTextForSecrets(text, relPath));
  }

  return {
    scannedFiles: trackedFiles.length,
    forbiddenFiles,
    secretFindings,
    clean: forbiddenFiles.length === 0 && secretFindings.length === 0,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const result = auditRepositorySecrets(DEFAULT_REPO_ROOT);
  if (!result.clean) {
    console.error('❌ Secret audit failed!');
    if (result.forbiddenFiles.length > 0) {
      console.error('Tracked secret/env files:', result.forbiddenFiles.join(', '));
    }
    for (const finding of result.secretFindings) {
      console.error(`Potential ${finding.type} in ${finding.file}:${finding.line}`);
    }
    process.exit(1);
  }
  console.log(
    `✅ Secret audit passed (${result.scannedFiles} tracked files scanned, 0 leaks found).`
  );
}
