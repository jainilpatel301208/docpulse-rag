import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { getEmbeddingConfig, getLlmConfig } from '../config/env.js';
import {
  RAG_QA_PROMPT_VERSION,
  parseAndValidateRagOutput,
} from '../prompts/ragQaPrompt.js';
import {
  createDeterministicEmbedding,
  DEFAULT_MOCK_DIMENSIONS,
} from '../services/embeddingService.js';
import { runFullRagPipeline } from '../services/ragPipelineService.js';
import { tokenizeMeaningfulTerms } from '../utils/textTokens.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, '..');
const SAMPLE_DOCS_PATH = path.join(SERVER_ROOT, 'samples', 'sample-documents.json');
const SAMPLE_OUTPUT_PATH = path.join(SERVER_ROOT, 'samples', 'pipeline-part2-output.json');

dotenv.config({ path: path.join(SERVER_ROOT, '.env') });

const SAMPLE_QUERIES = [
  {
    id: 'q1-chunking-pages',
    question: 'How does DocPulse split extracted PDF text into chunks and preserve page numbers?',
    expectedAnswerable: true,
    expectedDocumentTitle: 'docpulse-architecture-guide.md',
  },
  {
    id: 'q2-secrets-and-jwt',
    question: 'How are API keys protected and how does JWT scoping isolate user documents?',
    expectedAnswerable: true,
    expectedDocumentTitle: 'security-and-auth-spec.md',
  },
  {
    id: 'q3-cross-doc-limits-delete',
    question: 'What file size limit does DocPulse enforce and how are stale vectors removed when deleting a document?',
    expectedAnswerable: true,
    expectedDocumentTitle: null,
  },
  {
    id: 'q4-unanswerable-pricing',
    question: 'What is the annual enterprise subscription price and SLA guarantee for DocPulse?',
    expectedAnswerable: false,
    expectedDocumentTitle: null,
  },
  {
    id: 'q5-threshold-fallback',
    question: 'Quantum entanglement teleportation equations',
    expectedAnswerable: false,
    expectedDocumentTitle: null,
    minSimilarity: 0.5,
  },
];

function createMockRuntimeOptions() {
  return {
    embedChunksFn: async (chunks) => {
      const startedAt = Date.now();
      const embeddedChunks = chunks.map((chunk) => ({
        ...chunk,
        embedding: createDeterministicEmbedding(chunk.content, DEFAULT_MOCK_DIMENSIONS),
        embeddingDimensions: DEFAULT_MOCK_DIMENSIONS,
        embeddingModel: 'mock-hashed-embedding-v1',
      }));
      return {
        chunks: embeddedChunks,
        stats: {
          chunkCount: embeddedChunks.length,
          dimensions: DEFAULT_MOCK_DIMENSIONS,
          model: 'mock-hashed-embedding-v1',
          provider: 'mock',
          usage: { promptTokens: 0, totalTokens: 0 },
          latencyMs: Date.now() - startedAt,
        },
      };
    },
    embedTextFn: async (text) => ({
      embedding: createDeterministicEmbedding(text, DEFAULT_MOCK_DIMENSIONS),
      dimensions: DEFAULT_MOCK_DIMENSIONS,
      model: 'mock-hashed-embedding-v1',
      provider: 'mock',
      usage: { promptTokens: 0, totalTokens: 0 },
      latencyMs: 1,
    }),
    askStructuredQaFn: async ({ question, chunks = [] }) => {
      const stem = (word) => word.replace(/(?:ing|ed|es|s)$/i, '');
      const queryTerms = Array.from(new Set(tokenizeMeaningfulTerms(question).map(stem)));
      const scoredChunks = chunks.map((chunk) => {
        const chunkTerms = new Set(tokenizeMeaningfulTerms(chunk.content).map(stem));
        const hits = queryTerms.filter((term) => chunkTerms.has(term));
        return {
          chunk,
          hitCount: hits.length,
          hitRatio: queryTerms.length > 0 ? hits.length / queryTerms.length : 0,
        };
      });

      const relevant = scoredChunks
        .filter((item) => item.hitCount >= 2)
        .sort((a, b) => b.hitRatio - a.hitRatio)
        .slice(0, 2);

      if (relevant.length === 0) {
        const rawAbstain = JSON.stringify({
          answer:
            'The uploaded documents do not contain information to answer this question.',
          citations: [],
          confidence: 'low',
          unanswerable: true,
        });
        const validated = parseAndValidateRagOutput(rawAbstain, chunks);
        return {
          promptVersion: RAG_QA_PROMPT_VERSION,
          ...validated,
          model: 'mock-grounded-qa-v1',
          provider: 'mock',
          usage: { promptTokens: 96, completionTokens: 28, totalTokens: 124 },
          latencyMs: 2,
        };
      }

      const citations = relevant.map(({ chunk }) => {
        const firstSentence = chunk.content.split(/(?<=[.!?])\s+/)[0] || chunk.content;
        const excerpt = firstSentence.slice(0, 180).trim();
        return {
          chunkId: chunk.chunkId,
          documentTitle: chunk.documentTitle,
          pageNumber: chunk.pageNumber,
          excerpt,
        };
      });

      const answer = citations.map((c) => c.excerpt).join(' ');
      const rawJson = JSON.stringify({
        answer,
        citations,
        confidence: 'high',
        unanswerable: false,
      });

      const validated = parseAndValidateRagOutput(rawJson, chunks);
      return {
        promptVersion: RAG_QA_PROMPT_VERSION,
        ...validated,
        model: 'mock-grounded-qa-v1',
        provider: 'mock',
        usage: { promptTokens: 120, completionTokens: 48, totalTokens: 168 },
        latencyMs: 2,
      };
    },
  };
}

async function main() {
  const useMock = process.argv.includes('--mock');
  const writeFlag = process.argv.includes('--write');
  const embeddingCfg = getEmbeddingConfig();
  const llmCfg = getLlmConfig();

  if (!useMock && (!embeddingCfg.configured || !llmCfg.configured)) {
    console.error(
      'LLM_API_KEY / embedding config is not set in server/.env. Run with --mock for offline pipeline verification.'
    );
    process.exitCode = 1;
    return;
  }

  const sampleDocs = JSON.parse(fs.readFileSync(SAMPLE_DOCS_PATH, 'utf8'));
  const runtimeOptions = useMock ? createMockRuntimeOptions() : {};
  const queryResults = [];

  for (const item of SAMPLE_QUERIES) {
    const result = await runFullRagPipeline(
      {
        question: item.question,
        documents: sampleDocs,
        topK: 4,
        minSimilarity: item.minSimilarity ?? 0.2,
      },
      runtimeOptions
    );

    queryResults.push({
      id: item.id,
      expectedAnswerable: item.expectedAnswerable,
      expectedDocumentTitle: item.expectedDocumentTitle,
      ...result,
    });
  }

  const report = {
    generatedAt: new Date().toISOString(),
    mode: useMock ? 'mock' : 'live',
    embeddingProvider: useMock ? 'mock' : embeddingCfg.provider,
    llmProvider: useMock ? 'mock' : llmCfg.provider,
    queryCount: queryResults.length,
    queries: queryResults,
  };

  if (writeFlag) {
    fs.writeFileSync(SAMPLE_OUTPUT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(`Saved Day 21 full pipeline output report to ${SAMPLE_OUTPUT_PATH}`);
  }

  console.log(
    JSON.stringify(
      {
        mode: report.mode,
        queryCount: report.queryCount,
        summary: queryResults.map((entry) => ({
          id: entry.id,
          unanswerable: entry.unanswerable,
          grounded: entry.grounded,
          fallbackTriggered: entry.fallbackTriggered,
          confidence: entry.confidence,
          topScore: entry.retrieval.topScore,
          matchedCount: entry.retrieval.matchedCount,
          overallScore: entry.scoring.overallScore,
          verdict: entry.scoring.verdict,
          citations: entry.citations.map((c) => ({
            chunkId: c.chunkId,
            sourceChunkId: c.sourceChunkId,
            documentTitle: c.documentTitle,
            pageNumber: c.pageNumber,
            similarity: c.similarity,
          })),
        })),
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error('Pipeline Part 2 sample run failed:', error);
  process.exitCode = 1;
});
