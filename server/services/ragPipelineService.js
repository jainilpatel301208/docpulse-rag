import { DEFAULT_CHUNK_OVERLAP, DEFAULT_CHUNK_SIZE } from './chunkingService.js';
import { runChunkAndEmbedPipeline } from './ingestionPipelineService.js';
import { askStructuredQa } from './qaPromptService.js';
import {
  DEFAULT_MIN_SIMILARITY,
  DEFAULT_TOP_K,
  RetrievalError,
  retrieveForQuestion,
} from './retrievalService.js';
import { scoreRagAnswer } from './scoringService.js';
import { RAG_QA_PROMPT_VERSION } from '../prompts/ragQaPrompt.js';

export const DEFAULT_UNANSWERABLE_MESSAGE =
  'I could not find relevant information in the provided documents to answer this question.';

function addUsage(target, addition = {}) {
  return {
    promptTokens: (target.promptTokens || 0) + (Number(addition.promptTokens) || 0),
    completionTokens: (target.completionTokens || 0) + (Number(addition.completionTokens) || 0),
    totalTokens: (target.totalTokens || 0) + (Number(addition.totalTokens) || 0),
  };
}

function summarizeRetrievedChunks(retrievedChunks) {
  return retrievedChunks.map((chunk) => ({
    chunkId: chunk.chunkId,
    sourceChunkId: chunk.sourceChunkId,
    chunkIndex: chunk.chunkIndex,
    documentId: chunk.documentId,
    documentTitle: chunk.documentTitle,
    pageNumber: chunk.pageNumber,
    similarity: chunk.similarity,
    lexicalOverlap: chunk.lexicalOverlap,
    retrievalRank: chunk.retrievalRank,
    contentPreview:
      chunk.content.length > 160 ? `${chunk.content.slice(0, 157)}...` : chunk.content,
  }));
}

function enrichCitations(citations, retrievedChunks) {
  const byId = new Map(retrievedChunks.map((chunk) => [chunk.chunkId, chunk]));
  return citations.map((citation) => {
    const source = byId.get(citation.chunkId);
    return {
      ...citation,
      sourceChunkId: source?.sourceChunkId ?? citation.chunkId,
      chunkIndex: source?.chunkIndex ?? null,
      similarity: source?.similarity ?? null,
    };
  });
}

async function resolveCandidateChunks(
  {
    chunks,
    documents,
    parsedDocument,
    text,
    title,
    pages,
    documentId = null,
    userId = null,
    chunkSize = DEFAULT_CHUNK_SIZE,
    chunkOverlap = DEFAULT_CHUNK_OVERLAP,
    embeddingModel,
    batchSize,
  },
  runtimeOptions
) {
  if (Array.isArray(chunks) && chunks.length > 0) {
    return {
      candidateChunks: chunks,
      ingestionSummary: null,
      ingestionUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      ingestionLatencyMs: 0,
    };
  }

  if (Array.isArray(documents) && documents.length > 0) {
    const allChunks = [];
    const docSummaries = [];
    let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    let latencyMs = 0;

    for (let i = 0; i < documents.length; i += 1) {
      const doc = documents[i];
      if (!doc || typeof doc !== 'object') {
        throw new RetrievalError(`Document at index ${i} must be an object.`, 400, 'INVALID_PIPELINE_INPUT');
      }
      const res = await runChunkAndEmbedPipeline(
        {
          parsedDocument: doc.parsedDocument,
          text: doc.text,
          title: doc.title,
          pages: doc.pages,
          documentId: doc.documentId ?? doc.id ?? `doc-${i + 1}`,
          userId: doc.userId ?? userId,
          chunkSize: doc.chunkSize ?? chunkSize,
          chunkOverlap: doc.chunkOverlap ?? chunkOverlap,
          embeddingModel,
          batchSize,
        },
        runtimeOptions
      );

      allChunks.push(...res.chunks);
      docSummaries.push(res.document);
      usage = addUsage(usage, res.embedding?.usage);
      latencyMs += Number(res.embedding?.latencyMs) || 0;
    }

    return {
      candidateChunks: allChunks,
      ingestionSummary: {
        documentCount: docSummaries.length,
        totalChunks: allChunks.length,
        documents: docSummaries,
      },
      ingestionUsage: usage,
      ingestionLatencyMs: latencyMs,
    };
  }

  const hasSingleDocInput =
    Boolean(parsedDocument) ||
    (typeof text === 'string' && text.trim().length > 0) ||
    (Array.isArray(pages) && pages.length > 0);

  if (!hasSingleDocInput) {
    throw new RetrievalError(
      'Provide pre-embedded "chunks", a "documents" array, or document content ("text", "pages", or uploaded file).',
      400,
      'MISSING_INPUT'
    );
  }

  const singleResult = await runChunkAndEmbedPipeline(
    {
      parsedDocument,
      text,
      title,
      pages,
      documentId,
      userId,
      chunkSize,
      chunkOverlap,
      embeddingModel,
      batchSize,
    },
    runtimeOptions
  );

  return {
    candidateChunks: singleResult.chunks,
    ingestionSummary: {
      documentCount: 1,
      totalChunks: singleResult.chunks.length,
      documents: [singleResult.document],
    },
    ingestionUsage: singleResult.embedding?.usage || { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    ingestionLatencyMs: Number(singleResult.embedding?.latencyMs) || 0,
  };
}

/**
 * Executes the complete DocPulse RAG pipeline (Part 1 + Part 2):
 *   1. Resolve or ingest+embed candidate document chunks
 *   2. Embed question and retrieve Top-K chunks above `minSimilarity`
 *   3. Generate grounded JSON answer (or safe fallback if no relevant chunks pass threshold)
 *   4. Score retrieval relevance, citation/excerpt fidelity, and answer grounding
 */
export async function runFullRagPipeline(
  {
    question,
    chunks,
    documents,
    parsedDocument,
    text,
    title,
    pages,
    documentId = null,
    documentIds = null,
    userId = null,
    chunkSize = DEFAULT_CHUNK_SIZE,
    chunkOverlap = DEFAULT_CHUNK_OVERLAP,
    topK = DEFAULT_TOP_K,
    minSimilarity = DEFAULT_MIN_SIMILARITY,
    maxTokens = 400,
    temperature = 0.1,
    embeddingModel,
    llmModel,
    batchSize,
  } = {},
  runtimeOptions = {}
) {
  if (typeof question !== 'string' || !question.trim()) {
    throw new RetrievalError('Question must be a non-empty string.', 400, 'INVALID_QUESTION');
  }
  const cleanQuestion = question.trim();
  if (cleanQuestion.length < 3 || cleanQuestion.length > 500) {
    throw new RetrievalError(
      'Question must be between 3 and 500 characters.',
      400,
      'INVALID_QUESTION'
    );
  }

  const startedAt = Date.now();
  const emitProgress =
    typeof runtimeOptions.onProgress === 'function' ? runtimeOptions.onProgress : () => {};

  emitProgress({
    stage: 'retrieving',
    message: 'Embedding question and searching your indexed document chunks...',
  });

  const {
    candidateChunks,
    ingestionSummary,
    ingestionUsage,
    ingestionLatencyMs,
  } = await resolveCandidateChunks(
    {
      chunks,
      documents,
      parsedDocument,
      text,
      title,
      pages,
      documentId,
      userId,
      chunkSize,
      chunkOverlap,
      embeddingModel,
      batchSize,
    },
    runtimeOptions
  );

  const retrieval = await retrieveForQuestion(
    {
      question: cleanQuestion,
      chunks: candidateChunks,
      topK,
      minSimilarity,
      documentIds,
      userId,
      embeddingModel,
    },
    runtimeOptions
  );

  emitProgress({
    stage: 'retrieved',
    message:
      retrieval.retrievedChunks.length > 0
        ? `Retrieved ${retrieval.retrievedChunks.length} matching chunk${retrieval.retrievedChunks.length === 1 ? '' : 's'}. Generating grounded answer...`
        : 'No matching chunks met the similarity threshold. Preparing safe fallback...',
    retrieval: {
      topK: retrieval.topK,
      minSimilarity: retrieval.minSimilarity,
      candidateCount: retrieval.candidateCount,
      matchedCount: retrieval.matchedCount,
      topScore: retrieval.topScore,
      retrievedChunks: summarizeRetrievedChunks(retrieval.retrievedChunks),
    },
  });

  let qaResult;
  let fallbackTriggered = false;

  if (retrieval.retrievedChunks.length === 0) {
    fallbackTriggered = true;
    qaResult = {
      promptVersion: RAG_QA_PROMPT_VERSION,
      answer: DEFAULT_UNANSWERABLE_MESSAGE,
      citations: [],
      confidence: 'low',
      unanswerable: true,
      model: 'safe-fallback-no-llm',
      provider: 'guardrail',
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      latencyMs: 0,
    };
  } else {
    const qaRunner =
      typeof runtimeOptions.askStructuredQaFn === 'function'
        ? runtimeOptions.askStructuredQaFn
        : askStructuredQa;

    qaResult = await qaRunner(
      {
        question: cleanQuestion,
        chunks: retrieval.retrievedChunks,
        maxTokens,
        temperature,
        model: llmModel,
      },
      runtimeOptions
    );
  }

  const enrichedCitations = enrichCitations(qaResult.citations || [], retrieval.retrievedChunks);
  const answerPayload = {
    answer: qaResult.answer,
    citations: enrichedCitations,
    confidence: qaResult.confidence,
    unanswerable: qaResult.unanswerable,
  };

  const scoring = scoreRagAnswer({
    question: cleanQuestion,
    answerResult: answerPayload,
    retrievedChunks: retrieval.retrievedChunks,
    minSimilarity,
  });

  const embeddingUsage = addUsage(ingestionUsage, retrieval.embedding?.usage);
  const llmUsage = qaResult.usage || { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const totalUsage = addUsage(embeddingUsage, llmUsage);

  return {
    question: cleanQuestion,
    answer: answerPayload.answer,
    citations: answerPayload.citations,
    confidence: answerPayload.confidence,
    unanswerable: answerPayload.unanswerable,
    grounded: !answerPayload.unanswerable && answerPayload.citations.length > 0,
    fallbackTriggered,
    retrieval: {
      topK: retrieval.topK,
      minSimilarity: retrieval.minSimilarity,
      candidateCount: retrieval.candidateCount,
      matchedCount: retrieval.matchedCount,
      topScore: retrieval.topScore,
      retrievedChunks: summarizeRetrievedChunks(retrieval.retrievedChunks),
      allScoresPreview: retrieval.allScoresPreview,
    },
    scoring,
    ...(ingestionSummary ? { ingestion: ingestionSummary } : {}),
    usage: {
      ingestionLatencyMs,
      queryEmbeddingLatencyMs: retrieval.embedding?.latencyMs || 0,
      llmLatencyMs: qaResult.latencyMs || 0,
      totalLatencyMs: Date.now() - startedAt,
      embeddingTokens: embeddingUsage.totalTokens,
      llmTokens: llmUsage.totalTokens,
      totalTokens: totalUsage.totalTokens,
    },
    models: {
      embeddingModel: retrieval.embedding?.model || null,
      embeddingProvider: retrieval.embedding?.provider || null,
      llmModel: qaResult.model || null,
      llmProvider: qaResult.provider || null,
      promptVersion: qaResult.promptVersion || RAG_QA_PROMPT_VERSION,
    },
  };
}
