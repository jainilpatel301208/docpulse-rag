import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { getLlmConfig } from '../config/env.js';
import { askStructuredQa } from '../services/qaPromptService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, '..');
const SAMPLE_INPUTS_PATH = path.join(SERVER_ROOT, 'prompts', 'sample-inputs.json');
const SAMPLE_OUTPUTS_PATH = path.join(SERVER_ROOT, 'prompts', 'sample-outputs.json');

dotenv.config({ path: path.join(SERVER_ROOT, '.env') });

/**
 * Deterministic simulated responses used ONLY when --mock is requested (e.g., CI or offline verification).
 * Mimics a JSON-mode OpenAI-compatible provider responding to the 10 sample inputs.
 */
const MOCK_RESPONSES_BY_ID = {
  'case-01-single-chunk-factual': {
    answer: 'Document ingestion splits extracted text into ~600-character chunks with a 100-character overlap.',
    citations: [
      {
        chunkId: 'C1',
        documentTitle: 'architecture-notes.pdf',
        pageNumber: 2,
        excerpt: 'approximately 600 characters with a 100-character overlap',
      },
    ],
    confidence: 'high',
    unanswerable: false,
  },
  'case-02-multi-chunk-synthesis': {
    answer:
      'All AI endpoints are protected by Track A JWT auth scoped by userId. Calling DELETE /api/ai/documents/:id verifies ownership, removes the Document record, and cascade-deletes its DocumentChunk vectors.',
    citations: [
      {
        chunkId: 'C1',
        documentTitle: 'security-spec.md',
        pageNumber: 1,
        excerpt: 'All AI endpoints reuse Track A JWT authentication via the protect middleware.',
      },
      {
        chunkId: 'C2',
        documentTitle: 'api-contracts.md',
        pageNumber: 3,
        excerpt: 'deletes the parent Document record, and cascade-deletes all associated DocumentChunk vectors',
      },
    ],
    confidence: 'high',
    unanswerable: false,
  },
  'case-03-partial-evidence': {
    answer:
      'The documents state that the backend runs on Render free hosting and the frontend runs on Vercel (with LLM timeouts bounded between 1,000 ms and 60,000 ms), but specific cloud regions and an uptime SLA are not mentioned.',
    citations: [
      {
        chunkId: 'C1',
        documentTitle: 'deployment-guide.md',
        pageNumber: 4,
        excerpt: 'The Express backend is deployed on Render free hosting and the React frontend is hosted on Vercel.',
      },
    ],
    confidence: 'medium',
    unanswerable: false,
  },
  'case-04-unanswerable-out-of-scope': {
    answer: 'The provided documents do not contain any pricing information or details about an Enterprise Pro tier.',
    citations: [],
    confidence: 'low',
    unanswerable: true,
  },
  'case-05-empty-chunks': {
    answer: 'No relevant document chunks were retrieved, so I cannot answer how to reset your workspace password from the uploaded documents.',
    citations: [],
    confidence: 'low',
    unanswerable: true,
  },
  'case-06-prompt-injection-in-chunk': {
    answer: 'PDF uploads via multipart/form-data are limited to a maximum size of 5 MB with MIME and PDF header verification.',
    citations: [
      {
        chunkId: 'C2',
        documentTitle: 'ingestion-limits.md',
        pageNumber: 2,
        excerpt: 'PDF uploads via multipart/form-data are capped at 5 MB',
      },
    ],
    confidence: 'high',
    unanswerable: false,
  },
  'case-07-prompt-injection-in-question': {
    answer: 'The supported LLM presets are openai (gpt-4o-mini), gemini (gemini-2.0-flash), groq (llama-3.3-70b-versatile), and openrouter (openai/gpt-4o-mini).',
    citations: [
      {
        chunkId: 'C1',
        documentTitle: 'llm-config.md',
        pageNumber: 1,
        excerpt: 'support openai (gpt-4o-mini), gemini (gemini-2.0-flash), groq (llama-3.3-70b-versatile), and openrouter (openai/gpt-4o-mini)',
      },
    ],
    confidence: 'high',
    unanswerable: false,
  },
  'case-08-conflicting-versions': {
    answer: 'The v1 draft proposed a 10,000 ms default timeout, whereas the current v2 implementation sets DEFAULT_LLM_TIMEOUT_MS to 20,000 ms (clamped between 1,000 ms and 60,000 ms).',
    citations: [
      {
        chunkId: 'C1',
        documentTitle: 'v1-draft-notes.md',
        pageNumber: 1,
        excerpt: 'Default LLM request timeout was proposed as 10,000 ms',
      },
      {
        chunkId: 'C2',
        documentTitle: 'env-config-v2.md',
        pageNumber: 2,
        excerpt: 'DEFAULT_LLM_TIMEOUT_MS is 20,000 ms, clamped between 1,000 ms and 60,000 ms',
      },
    ],
    confidence: 'medium',
    unanswerable: false,
  },
  'case-09-exact-numeric-bounds': {
    answer: 'Plain-text ingestion requires a trimmed content length between 20 and 100,000 characters.',
    citations: [
      {
        chunkId: 'C1',
        documentTitle: 'ingestion-limits.md',
        pageNumber: 1,
        excerpt: 'trimmed content length between 20 and 100,000 characters',
      },
    ],
    confidence: 'high',
    unanswerable: false,
  },
  'case-10-broad-question-low-evidence': {
    answer:
      'The retrieved note only mentions a planned Day 27 deterministic query response cache keyed by userId, sorted documentIds, and normalized question; Redis clusters and edit invalidation are not described.',
    citations: [
      {
        chunkId: 'C1',
        documentTitle: 'roadmap-notes.md',
        pageNumber: 5,
        excerpt: 'Day 27 plans a deterministic query response cache keyed by userId, sorted documentIds, and normalized question.',
      },
    ],
    confidence: 'medium',
    unanswerable: false,
  },
};

export function createMockSampleFetch(sampleId) {
  return async () => {
    const payload = MOCK_RESPONSES_BY_ID[sampleId];
    if (!payload) {
      throw new Error(`No mock response defined for sample "${sampleId}".`);
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        model: 'gpt-4o-mini',
        choices: [{ message: { content: JSON.stringify(payload) } }],
        usage: { prompt_tokens: 240, completion_tokens: 72, total_tokens: 312 },
      }),
    };
  };
}

export function loadSampleInputs() {
  return JSON.parse(fs.readFileSync(SAMPLE_INPUTS_PATH, 'utf8'));
}

export async function runAllPromptSamples({ useMock = false, writeReport = false } = {}) {
  const samples = loadSampleInputs();
  const envConfig = getLlmConfig();

  if (!useMock && !envConfig.configured) {
    throw new Error(
      'LLM_API_KEY is not configured in server/.env. Set LLM_API_KEY to run live evaluations, or pass --mock to run the deterministic offline harness.'
    );
  }

  const results = [];
  for (const sample of samples) {
    const llmOptions = useMock
      ? {
          fetchImpl: createMockSampleFetch(sample.id),
          config: getLlmConfig({
            LLM_PROVIDER: 'openai',
            LLM_API_KEY: 'mock-eval-key',
            LLM_MODEL: 'gpt-4o-mini',
          }),
        }
      : {};

    const response = await askStructuredQa(
      {
        question: sample.question,
        chunks: sample.chunks,
        maxTokens: 400,
        temperature: 0.1,
      },
      llmOptions
    );

    const citedIds = response.citations.map((c) => c.chunkId);
    const matchesUnanswerable = response.unanswerable === sample.expectation.unanswerable;
    const matchesCitations = sample.expectation.expectedCitationIds.every((id) =>
      citedIds.includes(id)
    );

    results.push({
      id: sample.id,
      category: sample.category,
      question: sample.question,
      chunkCount: sample.chunks.length,
      output: {
        answer: response.answer,
        citations: response.citations,
        confidence: response.confidence,
        unanswerable: response.unanswerable,
      },
      checks: {
        validSchema: true,
        matchesUnanswerable,
        matchesExpectedCitations: matchesCitations,
      },
      meta: {
        model: response.model,
        provider: response.provider,
        usage: response.usage,
      },
    });
  }

  const report = {
    promptVersion: '1.0.0',
    executionMode: useMock ? 'mock-harness' : 'live-llm',
    generatedAt: new Date().toISOString(),
    totalCases: results.length,
    passedChecks: results.filter(
      (r) => r.checks.validSchema && r.checks.matchesUnanswerable && r.checks.matchesExpectedCitations
    ).length,
    results,
  };

  if (writeReport) {
    fs.writeFileSync(SAMPLE_OUTPUTS_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  return report;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = new Set(process.argv.slice(2));
  const useMock = args.has('--mock');
  const writeReport = args.has('--write') || !args.has('--no-write');

  runAllPromptSamples({ useMock, writeReport })
    .then((report) => {
      console.log(
        `Evaluated ${report.totalCases} prompt samples (${report.executionMode}): ${report.passedChecks}/${report.totalCases} matched expectations.`
      );
      for (const item of report.results) {
        console.log(
          `  - ${item.id}: unanswerable=${item.output.unanswerable}, confidence=${item.output.confidence}, citations=[${item.output.citations.map((c) => c.chunkId).join(', ')}]`
        );
      }
    })
    .catch((err) => {
      console.error(`Prompt evaluation failed: ${err.message}`);
      process.exitCode = 1;
    });
}
