import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { getEmbeddingConfig } from '../config/env.js';
import {
  cosineSimilarity,
  createDeterministicEmbedding,
  DEFAULT_MOCK_DIMENSIONS,
  embedText,
} from '../services/embeddingService.js';
import { runChunkAndEmbedPipeline } from '../services/ingestionPipelineService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, '..');
const SAMPLE_DOCS_PATH = path.join(SERVER_ROOT, 'samples', 'sample-documents.json');
const SAMPLE_OUTPUT_PATH = path.join(SERVER_ROOT, 'samples', 'pipeline-part1-output.json');

dotenv.config({ path: path.join(SERVER_ROOT, '.env') });

function createMockEmbedChunks() {
  return async (chunks) => {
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
  };
}

function computeVectorNorm(vector) {
  return Number(Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)).toFixed(6));
}

async function main() {
  const useMock = process.argv.includes('--mock');
  const writeFlag = process.argv.includes('--write');
  const config = getEmbeddingConfig();

  if (!useMock && !config.configured) {
    console.error(
      'Embedding API key/model is not configured in server/.env. Run with --mock for offline pipeline verification.'
    );
    process.exitCode = 1;
    return;
  }

  const sampleDocs = JSON.parse(fs.readFileSync(SAMPLE_DOCS_PATH, 'utf8'));
  const results = [];

  for (const doc of sampleDocs) {
    const pipelineResult = await runChunkAndEmbedPipeline(
      {
        title: doc.title,
        pages: doc.pages,
        chunkSize: doc.chunkSize,
        chunkOverlap: doc.chunkOverlap,
      },
      useMock ? { embedChunksFn: createMockEmbedChunks() } : {}
    );

    const queryEmbedding = useMock
      ? createDeterministicEmbedding(doc.sampleQuery, DEFAULT_MOCK_DIMENSIONS)
      : (await embedText(doc.sampleQuery, { taskType: 'RETRIEVAL_QUERY' })).embedding;

    const scoredChunks = pipelineResult.chunks
      .map((chunk) => ({
        chunkId: chunk.chunkId,
        pageNumber: chunk.pageNumber,
        similarity: Number(cosineSimilarity(queryEmbedding, chunk.embedding).toFixed(4)),
      }))
      .sort((a, b) => b.similarity - a.similarity);

    results.push({
      id: doc.id,
      title: pipelineResult.document.title,
      pageCount: pipelineResult.document.pageCount,
      chunking: pipelineResult.chunking,
      embedding: pipelineResult.embedding,
      sampleQuery: doc.sampleQuery,
      topSimilarityPreview: scoredChunks[0] || null,
      chunks: pipelineResult.chunks.map((chunk) => ({
        chunkId: chunk.chunkId,
        chunkIndex: chunk.chunkIndex,
        pageNumber: chunk.pageNumber,
        charCount: chunk.charCount,
        wordCount: chunk.wordCount,
        contentPreview:
          chunk.content.length > 90 ? `${chunk.content.slice(0, 87)}...` : chunk.content,
        embeddingDimensions: chunk.embeddingDimensions,
        vectorNorm: computeVectorNorm(chunk.embedding),
        embeddingPreview: chunk.embedding.slice(0, 6),
      })),
    });
  }

  const report = {
    generatedAt: new Date().toISOString(),
    mode: useMock ? 'mock' : 'live',
    provider: useMock ? 'mock' : config.provider,
    model: useMock ? 'mock-hashed-embedding-v1' : config.model,
    documentCount: results.length,
    totalChunks: results.reduce((sum, item) => sum + item.chunking.totalChunks, 0),
    documents: results,
  };

  if (writeFlag) {
    fs.writeFileSync(SAMPLE_OUTPUT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(`Saved Day 20 pipeline output report to ${SAMPLE_OUTPUT_PATH}`);
  }

  console.log(
    JSON.stringify(
      {
        mode: report.mode,
        provider: report.provider,
        model: report.model,
        documentCount: report.documentCount,
        totalChunks: report.totalChunks,
        documents: report.documents.map((doc) => ({
          id: doc.id,
          totalChunks: doc.chunking.totalChunks,
          dimensions: doc.embedding.dimensions,
          topSimilarityPreview: doc.topSimilarityPreview,
        })),
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error('Pipeline Part 1 sample run failed:', error);
  process.exitCode = 1;
});
