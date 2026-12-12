import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RAG_QA_PROMPT_VERSION,
  parseAndValidateRagOutput,
} from '../prompts/ragQaPrompt.js';
import {
  createDeterministicEmbedding,
  DEFAULT_MOCK_DIMENSIONS,
} from '../services/embeddingService.js';
import {
  RetrievalError,
  retrieveForQuestion,
  retrieveTopKChunks,
} from '../services/retrievalService.js';
import { scoreRagAnswer } from '../services/scoringService.js';
import {
  DEFAULT_UNANSWERABLE_MESSAGE,
  runFullRagPipeline,
} from '../services/ragPipelineService.js';
import {
  computeKeywordOverlap,
  normalizeForMatching,
  tokenizeMeaningfulTerms,
} from '../utils/textTokens.js';
import { validateRagPipelineInput } from '../utils/validation.js';
import { app } from '../server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE_DOCS_PATH = path.resolve(__dirname, '../samples/sample-documents.json');

let server;
let baseUrl;

before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

function makeMockChunk({
  chunkId = 'C1',
  chunkIndex = 0,
  documentId = 'doc-1',
  userId = 'user-1',
  documentTitle = 'guide.pdf',
  pageNumber = 1,
  content,
}) {
  return {
    chunkId,
    chunkIndex,
    documentId,
    userId,
    documentTitle,
    pageNumber,
    content,
    embedding: createDeterministicEmbedding(content, DEFAULT_MOCK_DIMENSIONS),
  };
}

test('textTokens helpers filter stopwords, preserve numbers, and compute keyword overlap', () => {
  const terms = tokenizeMeaningfulTerms('How does DocPulse enforce a 5 MB upload limit on PDF files?');
  assert.equal(terms.includes('how'), false);
  assert.equal(terms.includes('does'), false);
  assert.equal(terms.includes('5'), true);
  assert.equal(terms.includes('docpulse'), true);
  assert.equal(terms.includes('upload'), true);

  assert.equal(normalizeForMatching('  Hello   World \n '), 'hello world');

  const overlap = computeKeywordOverlap(
    '5 MB upload limit',
    'DocPulse rejects oversized uploads above 5 MB.'
  );
  assert.equal(overlap.matchedTerms.includes('5'), true);
  assert.equal(overlap.matchedTerms.includes('mb'), true);
  assert.ok(overlap.overlapRatio >= 0.5);
});

test('retrieveTopKChunks ranks by similarity, enforces threshold, and scopes user/document filters', () => {
  const chunks = [
    makeMockChunk({
      chunkId: 'C1',
      chunkIndex: 0,
      documentId: 'doc-auth',
      userId: 'user-a',
      documentTitle: 'auth.md',
      pageNumber: 1,
      content: 'JWT bearer tokens authenticate users and isolate private documents.',
    }),
    makeMockChunk({
      chunkId: 'C2',
      chunkIndex: 1,
      documentId: 'doc-rag',
      userId: 'user-a',
      documentTitle: 'rag.md',
      pageNumber: 2,
      content: 'Overlapping chunks preserve page numbers and enable cosine similarity vector retrieval.',
    }),
    makeMockChunk({
      chunkId: 'C3',
      chunkIndex: 2,
      documentId: 'doc-other',
      userId: 'user-b',
      documentTitle: 'other.md',
      pageNumber: 1,
      content: 'JWT bearer tokens authenticate users in a separate tenant.',
    }),
  ];

  const queryText = 'How do JWT bearer tokens isolate private documents?';
  const queryEmbedding = createDeterministicEmbedding(queryText, DEFAULT_MOCK_DIMENSIONS);

  const userAResult = retrieveTopKChunks({
    queryEmbedding,
    chunks,
    queryText,
    topK: 2,
    minSimilarity: 0.2,
    userId: 'user-a',
  });

  assert.equal(userAResult.candidateCount, 2);
  assert.equal(userAResult.retrievedChunks[0].documentId, 'doc-auth');
  assert.equal(userAResult.retrievedChunks[0].chunkId, 'C1');
  assert.equal(userAResult.retrievedChunks[0].sourceChunkId, 'C1');

  const docScoped = retrieveTopKChunks({
    queryEmbedding,
    chunks,
    queryText,
    topK: 2,
    minSimilarity: 0.1,
    userId: 'user-a',
    documentIds: ['doc-rag'],
  });
  assert.equal(docScoped.candidateCount, 1);
  assert.equal(docScoped.retrievedChunks[0].documentTitle, 'rag.md');
  assert.equal(docScoped.retrievedChunks[0].chunkId, 'C1');
  assert.equal(docScoped.retrievedChunks[0].sourceChunkId, 'C2');

  const highThreshold = retrieveTopKChunks({
    queryEmbedding,
    chunks,
    queryText,
    topK: 2,
    minSimilarity: 0.99,
    userId: 'user-a',
  });
  assert.equal(highThreshold.matchedCount, 0);
  assert.deepEqual(highThreshold.retrievedChunks, []);
});

test('retrieveTopKChunks and retrieveForQuestion validate inputs cleanly', async () => {
  assert.throws(
    () => retrieveTopKChunks({ queryEmbedding: [], chunks: [] }),
    (err) => err instanceof RetrievalError && err.code === 'INVALID_QUERY_EMBEDDING'
  );

  assert.throws(
    () => retrieveTopKChunks({ queryEmbedding: [0.5, 0.5], chunks: [], topK: 50 }),
    (err) => err instanceof RetrievalError && err.code === 'INVALID_TOP_K'
  );

  assert.throws(
    () =>
      retrieveTopKChunks({
        queryEmbedding: [0.5, 0.5],
        chunks: [{ chunkId: 'C1', content: 'hello', embedding: [0.1, 0.2, 0.3] }],
      }),
    (err) => err instanceof RetrievalError && err.code === 'EMBEDDING_DIMENSION_MISMATCH'
  );

  await assert.rejects(
    () => retrieveForQuestion({ question: '   ', chunks: [] }),
    (err) => err instanceof RetrievalError && err.code === 'INVALID_QUESTION'
  );

  const chunk = makeMockChunk({
    chunkId: 'C9',
    content: 'DocPulse validates uploaded PDF headers before extracting text.',
  });
  const res = await retrieveForQuestion(
    { question: 'How does DocPulse validate PDF headers?', chunks: [chunk], minSimilarity: 0.1 },
    {
      embedTextFn: async (text) => ({
        embedding: createDeterministicEmbedding(text, DEFAULT_MOCK_DIMENSIONS),
        dimensions: DEFAULT_MOCK_DIMENSIONS,
        model: 'mock-embed',
        provider: 'mock',
        usage: { promptTokens: 5, totalTokens: 5 },
        latencyMs: 1,
      }),
    }
  );
  assert.equal(res.retrievedChunks.length, 1);
  assert.equal(res.retrievedChunks[0].sourceChunkId, 'C9');
  assert.equal(res.embedding.model, 'mock-embed');
});

test('scoreRagAnswer evaluates grounded citations, mismatched excerpts, and safe abstentions', () => {
  const retrieved = [
    {
      chunkId: 'C1',
      documentTitle: 'spec.md',
      pageNumber: 2,
      content: 'DocPulse enforces a 5 MB file upload limit and stores overlapping 600-character chunks.',
      similarity: 0.62,
    },
  ];

  const groundedScore = scoreRagAnswer({
    question: 'What is the file upload limit?',
    retrievedChunks: retrieved,
    answerResult: {
      answer: 'DocPulse enforces a 5 MB file upload limit and stores overlapping 600-character chunks.',
      citations: [
        {
          chunkId: 'C1',
          documentTitle: 'spec.md',
          pageNumber: 2,
          excerpt: 'DocPulse enforces a 5 MB file upload limit',
        },
      ],
      confidence: 'high',
      unanswerable: false,
    },
  });
  assert.equal(groundedScore.verdict, 'grounded');
  assert.equal(groundedScore.citationFidelity, 1);
  assert.equal(groundedScore.checks.excerptsVerified, true);
  assert.ok(groundedScore.overallScore >= 80);

  const weakScore = scoreRagAnswer({
    question: 'What is the file upload limit?',
    retrievedChunks: retrieved,
    answerResult: {
      answer: 'The enterprise tier offers unlimited cloud billing discounts.',
      citations: [
        {
          chunkId: 'C1',
          documentTitle: 'spec.md',
          pageNumber: 2,
          excerpt: 'unlimited cloud billing discounts',
        },
      ],
      confidence: 'high',
      unanswerable: false,
    },
  });
  assert.equal(weakScore.checks.excerptsVerified, false);
  assert.equal(weakScore.citationFidelity, 0);
  assert.notEqual(weakScore.verdict, 'grounded');

  const safeFallbackScore = scoreRagAnswer({
    question: 'What is the CEO salary?',
    retrievedChunks: [],
    answerResult: {
      answer: DEFAULT_UNANSWERABLE_MESSAGE,
      citations: [],
      confidence: 'low',
      unanswerable: true,
    },
  });
  assert.equal(safeFallbackScore.verdict, 'safe_fallback');
  assert.equal(safeFallbackScore.fallbackTriggered, true);
  assert.equal(safeFallbackScore.overallScore, 100);

  const abstainedScore = scoreRagAnswer({
    question: 'What is the CEO salary?',
    retrievedChunks: retrieved,
    answerResult: {
      answer: 'The documents do not mention CEO salary.',
      citations: [],
      confidence: 'low',
      unanswerable: true,
    },
  });
  assert.equal(abstainedScore.verdict, 'abstained');
  assert.equal(abstainedScore.checks.safeAbstention, true);
});

test('runFullRagPipeline executes end-to-end ingestion, retrieval, cited answering, scoring, and fallback', async () => {
  const sampleDocs = JSON.parse(fs.readFileSync(SAMPLE_DOCS_PATH, 'utf8'));
  let llmCallCount = 0;

  const runtimeOptions = {
    embedChunksFn: async (chunks) => ({
      chunks: chunks.map((chunk) => ({
        ...chunk,
        embedding: createDeterministicEmbedding(chunk.content, DEFAULT_MOCK_DIMENSIONS),
        embeddingDimensions: DEFAULT_MOCK_DIMENSIONS,
        embeddingModel: 'mock-embed',
      })),
      stats: {
        chunkCount: chunks.length,
        dimensions: DEFAULT_MOCK_DIMENSIONS,
        model: 'mock-embed',
        provider: 'mock',
        usage: { promptTokens: 20, totalTokens: 20 },
        latencyMs: 1,
      },
    }),
    embedTextFn: async (text) => ({
      embedding: createDeterministicEmbedding(text, DEFAULT_MOCK_DIMENSIONS),
      dimensions: DEFAULT_MOCK_DIMENSIONS,
      model: 'mock-embed',
      provider: 'mock',
      usage: { promptTokens: 4, totalTokens: 4 },
      latencyMs: 1,
    }),
    askStructuredQaFn: async ({ chunks }) => {
      llmCallCount += 1;
      const top = chunks[0];
      const firstSentence = top.content.split(/(?<=[.!?])\s+/)[0];
      const validated = parseAndValidateRagOutput(
        JSON.stringify({
          answer: firstSentence,
          citations: [
            {
              chunkId: top.chunkId,
              documentTitle: top.documentTitle,
              pageNumber: top.pageNumber,
              excerpt: firstSentence,
            },
          ],
          confidence: 'high',
          unanswerable: false,
        }),
        chunks
      );
      return {
        promptVersion: RAG_QA_PROMPT_VERSION,
        ...validated,
        model: 'mock-llm',
        provider: 'mock',
        usage: { promptTokens: 100, completionTokens: 30, totalTokens: 130 },
        latencyMs: 3,
      };
    },
  };

  const successResult = await runFullRagPipeline(
    {
      question: 'How does DocPulse split extracted PDF text into chunks?',
      documents: sampleDocs,
      topK: 3,
      minSimilarity: 0.2,
    },
    runtimeOptions
  );

  assert.equal(llmCallCount, 1);
  assert.equal(successResult.grounded, true);
  assert.equal(successResult.unanswerable, false);
  assert.equal(successResult.fallbackTriggered, false);
  assert.equal(successResult.ingestion.documentCount, 2);
  assert.equal(successResult.citations.length, 1);
  assert.equal(successResult.scoring.verdict, 'grounded');
  assert.equal(successResult.usage.totalTokens, 174);

  // Verify safe fallback skips LLM call when no chunks meet minSimilarity
  const fallbackResult = await runFullRagPipeline(
    {
      question: 'Quantum teleportation lattice equations',
      documents: sampleDocs,
      topK: 3,
      minSimilarity: 0.9,
    },
    runtimeOptions
  );

  assert.equal(llmCallCount, 1);
  assert.equal(fallbackResult.fallbackTriggered, true);
  assert.equal(fallbackResult.unanswerable, true);
  assert.equal(fallbackResult.grounded, false);
  assert.deepEqual(fallbackResult.citations, []);
  assert.equal(fallbackResult.scoring.verdict, 'safe_fallback');
  assert.equal(fallbackResult.models.llmModel, 'safe-fallback-no-llm');
});

test('validateRagPipelineInput and POST /api/ai/pipeline/rag validate inputs and handle missing keys', async () => {
  assert.equal(validateRagPipelineInput({ question: 'Hi' }).error, 'question must be between 3 and 500 characters.');
  assert.equal(
    validateRagPipelineInput({ question: 'Valid question?', topK: 99 }).error,
    'topK must be an integer between 1 and 20.'
  );
  assert.equal(
    validateRagPipelineInput({
      question: 'Valid question?',
      chunks: [{ content: 'ok', embedding: 'bad' }],
    }).error,
    'Chunk at index 0 must include a non-empty numeric embedding array.'
  );

  const rootRes = await fetch(`${baseUrl}/`);
  assert.equal(rootRes.status, 200);
  const rootBody = await rootRes.json();
  assert.equal(rootBody.endpoints.fullRagPipeline, 'POST /api/ai/pipeline/rag');

  const missingCorpusRes = await fetch(`${baseUrl}/api/ai/pipeline/rag`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'What is DocPulse?' }),
  });
  assert.equal(missingCorpusRes.status, 400);
  const missingCorpusBody = await missingCorpusRes.json();
  assert.equal(missingCorpusBody.code, 'MISSING_INPUT');

  const ambiguousRes = await fetch(`${baseUrl}/api/ai/pipeline/rag`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: 'What is DocPulse?',
      text: 'DocPulse answers questions from PDFs.',
      documents: [{ title: 'a.txt', text: 'Another doc.' }],
    }),
  });
  assert.equal(ambiguousRes.status, 400);
  const ambiguousBody = await ambiguousRes.json();
  assert.equal(ambiguousBody.code, 'AMBIGUOUS_INPUT');

  const prevApiKey = process.env.LLM_API_KEY;
  delete process.env.LLM_API_KEY;
  try {
    const unconfiguredRes = await fetch(`${baseUrl}/api/ai/pipeline/rag`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: 'What is DocPulse?',
        text: 'DocPulse answers questions from uploaded PDFs with citations.',
      }),
    });
    assert.equal(unconfiguredRes.status, 503);
    const unconfiguredBody = await unconfiguredRes.json();
    assert.equal(unconfiguredBody.code, 'LLM_NOT_CONFIGURED');
  } finally {
    if (prevApiKey !== undefined) {
      process.env.LLM_API_KEY = prevApiKey;
    }
  }
});
