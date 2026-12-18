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
import { evaluateQuestionGuardrail } from '../utils/inputGuardrail.js';
import { getCostControlConfig } from '../config/env.js';

export const DEFAULT_UNANSWERABLE_MESSAGE =
  'I could not find relevant information in the provided documents to answer this question.';

/**
 * Caps total retrieved context characters passed into the LLM prompt so prompt token usage
 * remains bounded even with large chunks or high topK values.
 */
export function capRetrievedContext(retrievedChunks = [], maxContextChars = 12000) {
  if (!Array.isArray(retrievedChunks) || retrievedChunks.length === 0) {
    return { chunks: [], contextChars: 0, contextTruncated: false };
  }

  const budget = Math.max(200, Number(maxContextChars) || 12000);
  const capped = [];
  let usedChars = 0;
  let contextTruncated = false;

  for (const chunk of retrievedChunks) {
    const content = String(chunk?.content || '');
    const remaining = budget - usedChars;
    if (remaining <= 0) {
      contextTruncated = true;
      break;
    }

    if (content.length <= remaining) {
      capped.push(chunk);
      usedChars += content.length;
      continue;
    }

    contextTruncated = true;
    if (capped.length === 0 || remaining >= 120) {
      const slice = content.slice(0, remaining);
      const lastSpace = slice.lastIndexOf(' ');
      const trimmed =
        lastSpace > Math.floor(remaining * 0.6) ? slice.slice(0, lastSpace).trim() : slice.trim();
      if (trimmed) {
        capped.push({
          ...chunk,
          content: trimmed,
        });
        usedChars += trimmed.length;
      }
    }
    break;
  }

  return {
    chunks: capped,
    contextChars: usedChars,
    contextTruncated,
  };
}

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
    hybridScore: chunk.hybridScore ?? chunk.similarity,
    retrievalRank: chunk.retrievalRank,
    contentPreview:
      chunk.content.length > 160 ? `${chunk.content.slice(0, 157)}...` : chunk.content,
  }));
}

function enrichCitations(citations, retrievedChunks, citationEvaluations = []) {
  const byId = new Map(retrievedChunks.map((chunk) => [chunk.chunkId, chunk]));
  const evalById = new Map(citationEvaluations.map((item) => [item.chunkId, item]));
  return citations.map((citation) => {
    const source = byId.get(citation.chunkId);
    const evaluation = evalById.get(citation.chunkId);
    return {
      ...citation,
      sourceChunkId: source?.sourceChunkId ?? citation.chunkId,
      chunkIndex: source?.chunkIndex ?? null,
      similarity: source?.similarity ?? null,
      ...(evaluation
        ? {
            verified: evaluation.verified,
            excerptScore: evaluation.excerptScore,
          }
        : {}),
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
  const questionGuard = evaluateQuestionGuardrail(question);
  if (!questionGuard.allowed) {
    throw new RetrievalError(questionGuard.error, 400, questionGuard.code);
  }
  const cleanQuestion = questionGuard.question;

  const startedAt = Date.now();
  const costConfig = runtimeOptions.costConfig || getCostControlConfig();
  const effectiveMaxTokens = Math.min(
    Math.max(1, Number(maxTokens) || 400),
    costConfig.maxCompletionTokens
  );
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
  let contextStats = {
    contextChars: 0,
    contextTruncated: false,
  };
  let promptChunks = retrieval.retrievedChunks;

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
    const capped = capRetrievedContext(retrieval.retrievedChunks, costConfig.maxContextChars);
    promptChunks = capped.chunks;
    contextStats = {
      contextChars: capped.contextChars,
      contextTruncated: capped.contextTruncated,
    };

    const qaRunner =
      typeof runtimeOptions.askStructuredQaFn === 'function'
        ? runtimeOptions.askStructuredQaFn
        : askStructuredQa;

    qaResult = await qaRunner(
      {
        question: cleanQuestion,
        chunks: promptChunks,
        maxTokens: effectiveMaxTokens,
        temperature,
        model: llmModel,
      },
      runtimeOptions
    );
  }

  let answerPayload = {
    answer: qaResult.answer,
    citations: enrichCitations(qaResult.citations || [], promptChunks),
    confidence: qaResult.confidence,
    unanswerable: qaResult.unanswerable,
  };

  let scoring = scoreRagAnswer({
    question: cleanQuestion,
    answerResult: answerPayload,
    retrievedChunks: promptChunks,
    minSimilarity,
  });

  let hallucinationBlocked = false;
  let groundingWarning = false;

  if (!answerPayload.unanswerable) {
    if (scoring.citationFidelity < 0.3 && scoring.answerGrounding < 0.15) {
      hallucinationBlocked = true;
      fallbackTriggered = true;
      answerPayload = {
        answer: DEFAULT_UNANSWERABLE_MESSAGE,
        citations: [],
        confidence: 'low',
        unanswerable: true,
      };
      const blockedScore = scoreRagAnswer({
        question: cleanQuestion,
        answerResult: answerPayload,
        retrievedChunks: promptChunks,
        minSimilarity,
      });
      scoring = {
        ...blockedScore,
        verdict: 'hallucination_blocked',
        hallucinationRisk: 'high',
        hallucinationBlocked: true,
      };
    } else {
      const verifiedIds = new Set(
        scoring.citationEvaluations.filter((item) => item.verified).map((item) => item.chunkId)
      );
      if (verifiedIds.size > 0 && verifiedIds.size < answerPayload.citations.length) {
        answerPayload = {
          ...answerPayload,
          citations: answerPayload.citations.filter((c) => verifiedIds.has(c.chunkId)),
          confidence: answerPayload.confidence === 'high' ? 'medium' : answerPayload.confidence,
        };
        scoring = scoreRagAnswer({
          question: cleanQuestion,
          answerResult: answerPayload,
          retrievedChunks: promptChunks,
          minSimilarity,
        });
      }

      if (scoring.answerGrounding < 0.25) {
        groundingWarning = true;
        if (answerPayload.confidence !== 'low') {
          answerPayload = {
            ...answerPayload,
            confidence: 'low',
          };
          scoring = scoreRagAnswer({
            question: cleanQuestion,
            answerResult: answerPayload,
            retrievedChunks: promptChunks,
            minSimilarity,
          });
        }
      }
    }
  }

  answerPayload.citations = enrichCitations(
    answerPayload.citations,
    promptChunks,
    scoring.citationEvaluations
  );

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
    cached: false,
    guardrails: {
      inputGuardrailPassed: true,
      hallucinationBlocked,
      groundingWarning,
      contextTruncated: contextStats.contextTruncated,
    },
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
      promptTokens: llmUsage.promptTokens || 0,
      completionTokens: llmUsage.completionTokens || 0,
      llmTokens: llmUsage.totalTokens,
      totalTokens: totalUsage.totalTokens,
      savedTokens: 0,
      contextChars: contextStats.contextChars,
      maxContextChars: costConfig.maxContextChars,
      maxCompletionTokens: effectiveMaxTokens,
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
