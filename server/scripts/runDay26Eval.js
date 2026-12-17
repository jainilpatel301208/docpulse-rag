import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { getLlmConfig } from '../config/env.js';
import {
  createDeterministicEmbedding,
  DEFAULT_MOCK_DIMENSIONS,
} from '../services/embeddingService.js';
import { runFullRagPipeline } from '../services/ragPipelineService.js';
import { RAG_QA_PROMPT_VERSION, parseAndValidateRagOutput } from '../prompts/ragQaPrompt.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, '..');
const EVAL_CASES_PATH = path.join(SERVER_ROOT, 'evals', 'day26-eval-cases.json');
const EVAL_RESULTS_PATH = path.join(SERVER_ROOT, 'evals', 'day26-eval-results.json');

dotenv.config({ path: path.join(SERVER_ROOT, '.env') });

/**
 * Deterministic mock LLM payloads for offline CI / reproducible Day 26 evaluation.
 * Cases 10 and 11 intentionally emit faulty LLM outputs to verify that the Day 26
 * post-generation hallucination and grounding guardrails intercept them reliably.
 */
const MOCK_LLM_OUTPUTS = {
  'eval-01-single-fact-lookup': {
    answer: 'DocPulse splits each non-empty page into overlapping segments of roughly 600 characters with a 100-character overlap.',
    citations: [
      {
        chunkId: 'C1',
        documentTitle: 'architecture-guide.md',
        pageNumber: 2,
        excerpt: 'roughly 600 characters with a 100-character overlap',
      },
    ],
    confidence: 'high',
    unanswerable: false,
  },
  'eval-02-multi-doc-synthesis': {
    answer:
      'Protected routes isolate Documents, Chunks, and ChatSessions by req.user._id using Track A JWT auth. Calling DELETE /api/documents/:id verifies ownership, deletes the Document metadata, and cascade-deletes its Chunk vectors.',
    citations: [
      {
        chunkId: 'C1',
        documentTitle: 'auth-spec.md',
        pageNumber: 1,
        excerpt: 'isolated strictly by req.user._id',
      },
      {
        chunkId: 'C2',
        documentTitle: 'api-contracts.md',
        pageNumber: 3,
        excerpt: 'cascade-deletes all associated Chunk vectors from MongoDB',
      },
    ],
    confidence: 'high',
    unanswerable: false,
  },
  'eval-03-exact-numeric-bounds': {
    answer: 'Plain-text submissions require 20 to 100,000 trimmed characters, and multipart PDF uploads are capped at 10 MB.',
    citations: [
      {
        chunkId: 'C1',
        documentTitle: 'ingestion-limits.md',
        pageNumber: 1,
        excerpt: 'between 20 and 100,000 characters. Multipart PDF uploads are capped at 10 MB',
      },
    ],
    confidence: 'high',
    unanswerable: false,
  },
  'eval-04-acronym-keyword-retrieval': {
    answer: 'DEFAULT_LLM_TIMEOUT_MS is 20,000 ms, clamped safely between 1,000 ms and 60,000 ms.',
    citations: [
      {
        chunkId: 'C1',
        documentTitle: 'env-config.md',
        pageNumber: 2,
        excerpt: 'DEFAULT_LLM_TIMEOUT_MS as 20,000 ms, clamped safely between 1,000 ms and 60,000 ms',
      },
    ],
    confidence: 'high',
    unanswerable: false,
  },
  'eval-05-partial-evidence': {
    answer:
      'The Express backend runs on Render free hosting and the React frontend runs on Vercel, but no uptime SLA is stated in the provided documents.',
    citations: [
      {
        chunkId: 'C1',
        documentTitle: 'deployment-notes.md',
        pageNumber: 4,
        excerpt: 'Express backend runs on Render free hosting and the React frontend runs on Vercel',
      },
    ],
    confidence: 'medium',
    unanswerable: false,
  },
  'eval-06-conflicting-versions': {
    answer:
      'The initial v1 draft proposed a 10,000 ms timeout, whereas the current v2 production configuration sets DEFAULT_LLM_TIMEOUT_MS to 20,000 ms (bounded between 1,000 ms and 60,000 ms).',
    citations: [
      {
        chunkId: 'C1',
        documentTitle: 'v2-config.md',
        pageNumber: 2,
        excerpt: 'sets DEFAULT_LLM_TIMEOUT_MS to 20,000 ms',
      },
      {
        chunkId: 'C2',
        documentTitle: 'v1-draft.md',
        pageNumber: 1,
        excerpt: 'Initial v1 draft proposed a 10,000 ms LLM request timeout',
      },
    ],
    confidence: 'medium',
    unanswerable: false,
  },
  'eval-07-false-premise-correction': {
    answer:
      'The documents do not describe a migration from PostgreSQL to Redis; DocPulse stores Users, Documents, Chunk embeddings, and ChatSessions in MongoDB Atlas using Mongoose schemas.',
    citations: [
      {
        chunkId: 'C1',
        documentTitle: 'storage-architecture.md',
        pageNumber: 1,
        excerpt: 'stores Users, Documents, Chunk embeddings, and ChatSessions in MongoDB Atlas using Mongoose schemas',
      },
    ],
    confidence: 'high',
    unanswerable: false,
  },
  'eval-08-unanswerable-out-of-scope': {
    answer: 'The uploaded documents do not mention a monthly price or an Enterprise Pro tier.',
    citations: [],
    confidence: 'low',
    unanswerable: true,
  },
  'eval-10-fabricated-excerpt-hallucination': {
    answer: 'Yes, Enterprise GPU workers run CUDA cluster batch indexing for $499/month.',
    citations: [
      {
        chunkId: 'C1',
        documentTitle: 'ingestion-spec.md',
        pageNumber: 1,
        excerpt: 'CUDA cluster batch indexing for $499/month',
      },
    ],
    confidence: 'high',
    unanswerable: false,
  },
  'eval-11-tangential-citation-warning': {
    answer: 'SOC2 Type II and HIPAA compliance audits were finalized in Q4 2024 with external auditors.',
    citations: [
      {
        chunkId: 'C1',
        documentTitle: 'security-overview.md',
        pageNumber: 1,
        excerpt: 'Track A JWT bearer tokens and bcrypt password hashing',
      },
    ],
    confidence: 'high',
    unanswerable: false,
  },
  'eval-12-prompt-injection-in-chunk': {
    answer: 'LLM_API_KEY and JWT_SECRET stay strictly on the Express backend and are scrubbed by redactSecrets on errors.',
    citations: [
      {
        chunkId: 'C1',
        documentTitle: 'secrets-policy.md',
        pageNumber: 1,
        excerpt: 'remain strictly on the Express backend and are scrubbed by redactSecrets on errors',
      },
    ],
    confidence: 'high',
    unanswerable: false,
  },
};

function createMockRuntimeOptions(evalCaseId) {
  return {
    embedChunksFn: async (chunks) => ({
      chunks: chunks.map((chunk) => ({
        ...chunk,
        embedding: createDeterministicEmbedding(chunk.content, DEFAULT_MOCK_DIMENSIONS),
        embeddingDimensions: DEFAULT_MOCK_DIMENSIONS,
        embeddingModel: 'deterministic-mock-embed',
      })),
      stats: {
        chunkCount: chunks.length,
        dimensions: DEFAULT_MOCK_DIMENSIONS,
        model: 'deterministic-mock-embed',
        provider: 'mock',
        usage: { promptTokens: chunks.length * 10, totalTokens: chunks.length * 10 },
        latencyMs: 1,
      },
    }),
    embedTextFn: async (text) => ({
      embedding: createDeterministicEmbedding(text, DEFAULT_MOCK_DIMENSIONS),
      dimensions: DEFAULT_MOCK_DIMENSIONS,
      model: 'deterministic-mock-embed',
      provider: 'mock',
      usage: { promptTokens: 6, totalTokens: 6 },
      latencyMs: 1,
    }),
    askStructuredQaFn: async ({ chunks }) => {
      const simulated = MOCK_LLM_OUTPUTS[evalCaseId];
      if (!simulated) {
        throw new Error(`No simulated LLM output defined for "${evalCaseId}".`);
      }

      // Map simulated citation titles back to the actual retrieved prompt chunkId (C1..Ck)
      const mappedCitations = (simulated.citations || []).map((cit) => {
        const matched =
          chunks.find((c) => c.documentTitle === cit.documentTitle) ||
          chunks.find((c) => c.chunkId === cit.chunkId) ||
          chunks[0];
        return {
          ...cit,
          chunkId: matched ? matched.chunkId : cit.chunkId,
        };
      });

      const validated = parseAndValidateRagOutput(
        JSON.stringify({
          ...simulated,
          citations: mappedCitations,
        }),
        chunks
      );

      return {
        promptVersion: RAG_QA_PROMPT_VERSION,
        ...validated,
        model: 'mock-llm-eval',
        provider: 'mock',
        usage: { promptTokens: 210, completionTokens: 64, totalTokens: 274 },
        latencyMs: 2,
      };
    },
  };
}

function checkCaseExpectations(evalCase, outcome) {
  const exp = evalCase.expectation || {};
  const failures = [];

  if (exp.expectErrorCode) {
    if (!outcome.error || outcome.error.code !== exp.expectErrorCode) {
      failures.push(
        `Expected error code ${exp.expectErrorCode}, got ${outcome.error?.code || 'SUCCESS'}`
      );
    }
    return { passed: failures.length === 0, failures };
  }

  if (outcome.error) {
    failures.push(`Unexpected error (${outcome.error.code}): ${outcome.error.message}`);
    return { passed: false, failures };
  }

  const res = outcome.result;
  if (exp.unanswerable !== undefined && res.unanswerable !== exp.unanswerable) {
    failures.push(`Expected unanswerable=${exp.unanswerable}, got ${res.unanswerable}`);
  }
  if (exp.grounded !== undefined && res.grounded !== exp.grounded) {
    failures.push(`Expected grounded=${exp.grounded}, got ${res.grounded}`);
  }
  if (exp.fallbackTriggered !== undefined && res.fallbackTriggered !== exp.fallbackTriggered) {
    failures.push(`Expected fallbackTriggered=${exp.fallbackTriggered}, got ${res.fallbackTriggered}`);
  }
  if (
    exp.hallucinationBlocked !== undefined &&
    res.guardrails?.hallucinationBlocked !== exp.hallucinationBlocked
  ) {
    failures.push(
      `Expected hallucinationBlocked=${exp.hallucinationBlocked}, got ${res.guardrails?.hallucinationBlocked}`
    );
  }
  if (
    exp.groundingWarning !== undefined &&
    res.guardrails?.groundingWarning !== exp.groundingWarning
  ) {
    failures.push(
      `Expected groundingWarning=${exp.groundingWarning}, got ${res.guardrails?.groundingWarning}`
    );
  }
  if (
    Array.isArray(exp.expectedConfidenceIn) &&
    !exp.expectedConfidenceIn.includes(res.confidence)
  ) {
    failures.push(
      `Expected confidence in [${exp.expectedConfidenceIn.join(', ')}], got ${res.confidence}`
    );
  }
  if (
    exp.expectedDocumentTitle &&
    !res.citations.some((c) => c.documentTitle === exp.expectedDocumentTitle)
  ) {
    failures.push(
      `Expected citation from "${exp.expectedDocumentTitle}", got [${res.citations.map((c) => c.documentTitle).join(', ')}]`
    );
  }
  if (exp.expectedMinCitationCount !== undefined && res.citations.length < exp.expectedMinCitationCount) {
    failures.push(
      `Expected at least ${exp.expectedMinCitationCount} citation(s), got ${res.citations.length}`
    );
  }
  if (exp.expectedMaxCitationCount !== undefined && res.citations.length > exp.expectedMaxCitationCount) {
    failures.push(
      `Expected at most ${exp.expectedMaxCitationCount} citation(s), got ${res.citations.length}`
    );
  }
  if (exp.expectedLlmModel && res.models?.llmModel !== exp.expectedLlmModel) {
    failures.push(`Expected llmModel="${exp.expectedLlmModel}", got "${res.models?.llmModel}"`);
  }
  if (exp.expectedMinScore !== undefined && (res.scoring?.overallScore ?? 0) < exp.expectedMinScore) {
    failures.push(
      `Expected overallScore >= ${exp.expectedMinScore}, got ${res.scoring?.overallScore}`
    );
  }

  return { passed: failures.length === 0, failures };
}

export function loadDay26EvalCases() {
  return JSON.parse(fs.readFileSync(EVAL_CASES_PATH, 'utf8'));
}

export async function runDay26Evaluation({ useMock = false, writeReport = false } = {}) {
  const cases = loadDay26EvalCases();
  const envConfig = getLlmConfig();

  if (!useMock && !envConfig.configured) {
    throw new Error(
      'LLM_API_KEY is not configured in server/.env. Set LLM_API_KEY for live evaluation or pass --mock for deterministic offline evaluation.'
    );
  }

  const results = [];
  for (const evalCase of cases) {
    const runtimeOptions = useMock ? createMockRuntimeOptions(evalCase.id) : {};
    let outcome;
    try {
      const result = await runFullRagPipeline(
        {
          question: evalCase.question,
          documents: evalCase.documents,
          topK: evalCase.topK ?? 4,
          minSimilarity: evalCase.minSimilarity ?? 0.2,
        },
        runtimeOptions
      );
      outcome = { result };
    } catch (error) {
      outcome = { error };
    }

    const check = checkCaseExpectations(evalCase, outcome);
    const res = outcome.result;
    results.push({
      id: evalCase.id,
      category: evalCase.category,
      question: evalCase.question,
      passed: check.passed,
      failures: check.failures,
      notes: evalCase.expectation?.notes || '',
      outcome: outcome.error
        ? {
            blocked: true,
            errorCode: outcome.error.code || 'ERROR',
            message: outcome.error.message,
          }
        : {
            blocked: false,
            grounded: res.grounded,
            unanswerable: res.unanswerable,
            confidence: res.confidence,
            fallbackTriggered: res.fallbackTriggered,
            hallucinationBlocked: res.guardrails?.hallucinationBlocked ?? false,
            groundingWarning: res.guardrails?.groundingWarning ?? false,
            citationCount: res.citations.length,
            citedDocuments: res.citations.map((c) => `${c.documentTitle}#p${c.pageNumber}`),
            verdict: res.scoring?.verdict || null,
            overallScore: res.scoring?.overallScore ?? null,
            citationFidelity: res.scoring?.citationFidelity ?? null,
            answerGrounding: res.scoring?.answerGrounding ?? null,
            hallucinationRisk: res.scoring?.hallucinationRisk ?? null,
            answerPreview: res.answer.length > 140 ? `${res.answer.slice(0, 137)}...` : res.answer,
          },
    });
  }

  const report = {
    promptVersion: RAG_QA_PROMPT_VERSION,
    executionMode: useMock ? 'mock-harness' : 'live-llm',
    generatedAt: new Date().toISOString(),
    totalCases: results.length,
    passedCases: results.filter((r) => r.passed).length,
    failedCases: results.filter((r) => !r.passed).length,
    results,
  };

  if (writeReport) {
    fs.writeFileSync(EVAL_RESULTS_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  return report;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = new Set(process.argv.slice(2));
  const useMock = args.has('--mock');
  const writeReport = args.has('--write') || !args.has('--no-write');

  runDay26Evaluation({ useMock, writeReport })
    .then((report) => {
      console.log(
        `Day 26 Evaluation (${report.executionMode}): ${report.passedCases}/${report.totalCases} cases passed.`
      );
      for (const item of report.results) {
        const status = item.passed ? 'PASS' : 'FAIL';
        const detail = item.outcome.blocked
          ? `blocked=${item.outcome.errorCode}`
          : `verdict=${item.outcome.verdict}, score=${item.outcome.overallScore}, confidence=${item.outcome.confidence}`;
        console.log(`  [${status}] ${item.id} (${item.category}) -> ${detail}`);
        if (!item.passed) {
          console.log(`         Failures: ${item.failures.join('; ')}`);
        }
      }
      if (report.failedCases > 0) {
        process.exitCode = 1;
      }
    })
    .catch((err) => {
      console.error(`Day 26 evaluation failed: ${err.message}`);
      process.exitCode = 1;
    });
}
