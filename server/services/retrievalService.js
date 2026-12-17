import { cosineSimilarity, embedText } from './embeddingService.js';
import { computeKeywordOverlap } from '../utils/textTokens.js';

export const DEFAULT_TOP_K = 4;
export const MAX_TOP_K = 20;
export const DEFAULT_MIN_SIMILARITY = 0.2;
export const LEXICAL_RANK_WEIGHT = 0.15;

export class RetrievalError extends Error {
  constructor(message, statusCode = 400, code = 'RETRIEVAL_ERROR') {
    super(message);
    this.name = 'RetrievalError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function validateQueryEmbedding(queryEmbedding) {
  if (!Array.isArray(queryEmbedding) || queryEmbedding.length === 0) {
    throw new RetrievalError(
      'queryEmbedding must be a non-empty numeric array.',
      400,
      'INVALID_QUERY_EMBEDDING'
    );
  }
  for (let i = 0; i < queryEmbedding.length; i += 1) {
    if (typeof queryEmbedding[i] !== 'number' || !Number.isFinite(queryEmbedding[i])) {
      throw new RetrievalError(
        `queryEmbedding contains a non-finite value at index ${i}.`,
        400,
        'INVALID_QUERY_EMBEDDING'
      );
    }
  }
}

function validateRetrievalParams({ topK, minSimilarity }) {
  if (!Number.isInteger(topK) || topK < 1 || topK > MAX_TOP_K) {
    throw new RetrievalError(
      `topK must be an integer between 1 and ${MAX_TOP_K}.`,
      400,
      'INVALID_TOP_K'
    );
  }
  if (typeof minSimilarity !== 'number' || !Number.isFinite(minSimilarity) || minSimilarity < -1 || minSimilarity > 1) {
    throw new RetrievalError(
      'minSimilarity must be a finite number between -1 and 1.',
      400,
      'INVALID_MIN_SIMILARITY'
    );
  }
}

function normalizeIdFilter(values) {
  if (values === undefined || values === null) {
    return null;
  }
  const list = Array.isArray(values) ? values : [...values];
  const normalized = list
    .map((item) => (item === null || item === undefined ? '' : String(item).trim()))
    .filter(Boolean);
  return normalized.length > 0 ? new Set(normalized) : null;
}

function matchesDocumentFilter(chunk, docFilterSet) {
  if (!docFilterSet) return true;
  const docId = chunk?.documentId !== undefined && chunk?.documentId !== null ? String(chunk.documentId).trim() : '';
  const docTitle = typeof chunk?.documentTitle === 'string' ? chunk.documentTitle.trim() : '';
  return (docId && docFilterSet.has(docId)) || (docTitle && docFilterSet.has(docTitle));
}

function matchesUserFilter(chunk, userId) {
  if (userId === undefined || userId === null || String(userId).trim() === '') {
    return true;
  }
  const targetUser = String(userId).trim();
  const chunkUser = chunk?.userId !== undefined && chunk?.userId !== null ? String(chunk.userId).trim() : '';
  return chunkUser === targetUser;
}

/**
 * Scores candidate embedded chunks against a query vector using cosine similarity,
 * enforces optional user/document scoping, applies a minimum similarity threshold,
 * and re-indexes Top-K results with unique prompt chunk IDs (`C1..Ck`).
 */
export function retrieveTopKChunks({
  queryEmbedding,
  chunks = [],
  queryText = '',
  topK = DEFAULT_TOP_K,
  minSimilarity = DEFAULT_MIN_SIMILARITY,
  documentIds = null,
  userId = null,
} = {}) {
  validateQueryEmbedding(queryEmbedding);
  validateRetrievalParams({ topK, minSimilarity });

  if (!Array.isArray(chunks)) {
    throw new RetrievalError('chunks must be an array.', 400, 'INVALID_CHUNKS_INPUT');
  }

  const docFilterSet = normalizeIdFilter(documentIds);
  const scopedChunks = chunks.filter(
    (chunk) => chunk && typeof chunk === 'object' && matchesUserFilter(chunk, userId) && matchesDocumentFilter(chunk, docFilterSet)
  );

  if (scopedChunks.length === 0) {
    return {
      topK,
      minSimilarity,
      candidateCount: 0,
      matchedCount: 0,
      topScore: 0,
      retrievedChunks: [],
      allScoresPreview: [],
    };
  }

  const scoredCandidates = [];
  let dimensionMismatchCount = 0;

  for (let i = 0; i < scopedChunks.length; i += 1) {
    const chunk = scopedChunks[i];
    if (typeof chunk.content !== 'string' || !chunk.content.trim()) {
      throw new RetrievalError(
        `Candidate chunk at index ${i} is missing non-empty content.`,
        400,
        'INVALID_CHUNKS_INPUT'
      );
    }
    if (!Array.isArray(chunk.embedding) || chunk.embedding.length === 0) {
      throw new RetrievalError(
        `Candidate chunk "${chunk.chunkId || i}" is missing an embedding vector.`,
        400,
        'MISSING_CHUNK_EMBEDDING'
      );
    }
    if (chunk.embedding.length !== queryEmbedding.length) {
      dimensionMismatchCount += 1;
      continue;
    }

    const similarity = Number(cosineSimilarity(queryEmbedding, chunk.embedding).toFixed(4));
    const lexicalOverlap = queryText ? computeKeywordOverlap(queryText, chunk.content).overlapRatio : 0;
    const hybridScore = Number(Math.min(1, similarity + LEXICAL_RANK_WEIGHT * lexicalOverlap).toFixed(4));
    const rescuedByLexical =
      Boolean(queryText) &&
      minSimilarity <= 0.35 &&
      lexicalOverlap >= 0.5 &&
      similarity >= Math.max(0.05, minSimilarity - 0.08);
    const passedThreshold = similarity >= minSimilarity || rescuedByLexical;

    scoredCandidates.push({
      chunk,
      similarity,
      lexicalOverlap,
      hybridScore,
      passedThreshold,
      orderIndex: Number.isInteger(chunk.chunkIndex) ? chunk.chunkIndex : i,
    });
  }

  if (scoredCandidates.length === 0 && dimensionMismatchCount > 0) {
    throw new RetrievalError(
      `Query embedding dimensions (${queryEmbedding.length}) do not match any candidate chunk embeddings.`,
      400,
      'EMBEDDING_DIMENSION_MISMATCH'
    );
  }

  scoredCandidates.sort((a, b) => {
    if (b.hybridScore !== a.hybridScore) return b.hybridScore - a.hybridScore;
    if (b.similarity !== a.similarity) return b.similarity - a.similarity;
    if (b.lexicalOverlap !== a.lexicalOverlap) return b.lexicalOverlap - a.lexicalOverlap;
    return a.orderIndex - b.orderIndex;
  });

  const aboveThreshold = scoredCandidates.filter((item) => item.passedThreshold);
  const topSelected = aboveThreshold.slice(0, topK);

  const retrievedChunks = topSelected.map((item, idx) => {
    const c = item.chunk;
    const promptChunkId = `C${idx + 1}`;
    return {
      chunkId: promptChunkId,
      sourceChunkId: typeof c.chunkId === 'string' && c.chunkId.trim() ? c.chunkId.trim() : promptChunkId,
      chunkIndex: Number.isInteger(c.chunkIndex) ? c.chunkIndex : idx,
      documentId: c.documentId ?? null,
      userId: c.userId ?? null,
      documentTitle: typeof c.documentTitle === 'string' && c.documentTitle.trim() ? c.documentTitle.trim() : 'untitled-document.txt',
      pageNumber: Number.isInteger(c.pageNumber) && c.pageNumber >= 1 ? c.pageNumber : 1,
      content: c.content.trim(),
      similarity: item.similarity,
      lexicalOverlap: item.lexicalOverlap,
      hybridScore: item.hybridScore,
      retrievalRank: idx + 1,
    };
  });

  const allScoresPreview = scoredCandidates.slice(0, Math.max(topK, 5)).map((item) => ({
    sourceChunkId: item.chunk.chunkId || null,
    documentTitle: item.chunk.documentTitle || 'untitled-document.txt',
    pageNumber: item.chunk.pageNumber || 1,
    similarity: item.similarity,
    lexicalOverlap: item.lexicalOverlap,
    hybridScore: item.hybridScore,
    passedThreshold: item.passedThreshold,
  }));

  return {
    topK,
    minSimilarity,
    candidateCount: scoredCandidates.length,
    matchedCount: aboveThreshold.length,
    topScore: scoredCandidates[0]?.similarity ?? 0,
    retrievedChunks,
    allScoresPreview,
  };
}

/**
 * Embeds a natural-language question (`RETRIEVAL_QUERY`) and retrieves the Top-K matching chunks.
 * Accepts `runtimeOptions.embedTextFn` for deterministic offline tests and `--mock` scripts.
 */
export async function retrieveForQuestion(
  {
    question,
    chunks = [],
    topK = DEFAULT_TOP_K,
    minSimilarity = DEFAULT_MIN_SIMILARITY,
    documentIds = null,
    userId = null,
    embeddingModel,
  } = {},
  runtimeOptions = {}
) {
  if (typeof question !== 'string' || !question.trim()) {
    throw new RetrievalError('Question must be a non-empty string.', 400, 'INVALID_QUESTION');
  }

  const cleanQuestion = question.trim();
  const embedder = typeof runtimeOptions.embedTextFn === 'function' ? runtimeOptions.embedTextFn : embedText;
  const queryEmbeddingResult = await embedder(
    cleanQuestion,
    { model: embeddingModel, taskType: 'RETRIEVAL_QUERY' },
    runtimeOptions
  );

  const retrieval = retrieveTopKChunks({
    queryEmbedding: queryEmbeddingResult.embedding,
    chunks,
    queryText: cleanQuestion,
    topK,
    minSimilarity,
    documentIds,
    userId,
  });

  return {
    query: cleanQuestion,
    ...retrieval,
    embedding: {
      dimensions: queryEmbeddingResult.dimensions,
      model: queryEmbeddingResult.model,
      provider: queryEmbeddingResult.provider,
      usage: queryEmbeddingResult.usage,
      latencyMs: queryEmbeddingResult.latencyMs,
    },
  };
}
