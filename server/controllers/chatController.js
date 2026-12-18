import { parseDocumentFile } from '../services/documentParserService.js';
import { getIndexedChunksForQuery } from '../services/documentStoreService.js';
import { runFullRagPipeline } from '../services/ragPipelineService.js';
import { getCostControlConfig } from '../config/env.js';
import {
  buildInlineSourceFingerprint,
  buildRagCacheKey,
  getCachedRagResponse,
  setCachedRagResponse,
} from '../services/cacheService.js';
import { checkDailyTokenQuota, logApiUsage } from '../services/usageLogService.js';
import {
  deleteChatSessionById,
  getChatSessionById,
  listChatSessions,
  saveChatTurn,
} from '../services/chatHistoryService.js';
import { handlePipelineError } from '../middlewares/errorHandler.js';
import {
  validateChatAskInput,
  validateHistoryListQuery,
  validateSessionIdParam,
} from '../utils/validation.js';

function writeSseEvent(res, eventName, payload) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${eventName}\n`);
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function splitAnswerIntoStreamChunks(answerText = '', chunkWordCount = 3) {
  const text = String(answerText || '');
  if (!text) return [];
  const tokens = text.match(/\S+\s*/g) || [text];
  const chunks = [];
  for (let i = 0; i < tokens.length; i += chunkWordCount) {
    chunks.push(tokens.slice(i, i + chunkWordCount).join(''));
  }
  return chunks;
}

function waitMs(ms, signal) {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
    }
  });
}

async function prepareChatQuery(req) {
  const hasFile = Boolean(req.file);
  const {
    data: input,
    error,
    code: validationCode,
    statusCode: validationStatus,
  } = validateChatAskInput(req.body, { hasFile });
  if (error) {
    const resolvedCode =
      validationCode === 'BAD_INPUT_GUARDRAIL' ||
      validationCode === 'INPUT_TOO_LARGE' ||
      validationCode === 'TOKEN_LIMIT_EXCEEDED'
        ? validationCode
        : 'INVALID_CHAT_INPUT';
    return {
      errorStatus: validationStatus || 400,
      errorBody: {
        success: false,
        code: resolvedCode,
        message: error,
      },
    };
  }

  const body = req.body || {};
  const userId = req.user?._id ? String(req.user._id) : null;

  let candidateChunks = input.chunks;
  let parsedDocument = null;
  let resolvedDocumentIds = input.documentIds || [];

  if (input.hasInlineSource) {
    if (hasFile) {
      parsedDocument = await parseDocumentFile(req.file, { title: body.title });
    }
  } else {
    const indexLookup = await getIndexedChunksForQuery({
      documentIds: input.documentIds,
      userId,
    });

    if (indexLookup.missingDocumentIds.length > 0) {
      return {
        errorStatus: 404,
        errorBody: {
          success: false,
          code: 'DOCUMENT_NOT_FOUND',
          message: `Document(s) not found: ${indexLookup.missingDocumentIds.join(', ')}.`,
        },
      };
    }

    if (indexLookup.indexedDocumentCount === 0 || indexLookup.chunks.length === 0) {
      return {
        errorStatus: 400,
        errorBody: {
          success: false,
          code: 'NO_DOCUMENTS_INDEXED',
          message:
            'No indexed documents available. Upload a document via POST /api/documents/upload or provide inline context.',
        },
      };
    }

    candidateChunks = indexLookup.chunks;
    resolvedDocumentIds = indexLookup.matchedDocumentIds;
  }

  const inlineFingerprint = input.hasInlineSource
    ? buildInlineSourceFingerprint({
        parsedDocument,
        text: body.text,
        title: body.title,
        pages: input.pages,
        documents: input.documents,
        chunks: candidateChunks,
      })
    : null;

  const cacheKey = buildRagCacheKey({
    userId,
    question: input.question,
    documentIds: resolvedDocumentIds,
    inlineFingerprint,
    topK: input.topK,
    minSimilarity: input.minSimilarity,
    maxTokens: input.maxTokens,
    temperature: input.temperature,
    chunkSize: input.chunkSize,
    chunkOverlap: input.chunkOverlap,
  });

  return {
    input,
    body,
    userId,
    parsedDocument,
    candidateChunks,
    resolvedDocumentIds,
    cacheKey,
  };
}

function getEffectiveCostConfig(req) {
  const base = req.app?.locals?.costConfig || getCostControlConfig();
  const dailyTokenLimit =
    req.app?.locals?.dailyTokenLimit !== undefined
      ? req.app.locals.dailyTokenLimit
      : base.dailyTokenLimit;
  return {
    ...base,
    dailyTokenLimit,
  };
}

async function recordChatUsage({ userId, endpoint, operation, result, cached, latencyMs }) {
  await logApiUsage({
    userId,
    endpoint,
    operation,
    model: result?.models?.llmModel || result?.models?.embeddingModel || null,
    provider: result?.models?.llmProvider || result?.models?.embeddingProvider || null,
    promptTokens: cached ? 0 : result?.usage?.promptTokens || 0,
    completionTokens: cached ? 0 : result?.usage?.completionTokens || 0,
    embeddingTokens: cached ? 0 : result?.usage?.embeddingTokens || 0,
    totalTokens: cached ? 0 : result?.usage?.totalTokens || 0,
    savedTokens: cached ? result?.usage?.savedTokens || 0 : 0,
    cached: Boolean(cached),
    statusCode: 200,
    latencyMs,
  });
}

/**
 * @desc   Ask a grounded question against indexed library documents or inline context and persist to user's history
 * @route  POST /api/chat/ask
 * @access Private (JWT)
 */
export const askQuestion = async (req, res, next) => {
  const reqStartedAt = Date.now();
  try {
    const prepared = await prepareChatQuery(req);
    if (prepared.errorStatus) {
      return res.status(prepared.errorStatus).json(prepared.errorBody);
    }

    const {
      input,
      body,
      userId,
      parsedDocument,
      candidateChunks,
      resolvedDocumentIds,
      cacheKey,
    } = prepared;
    const costConfig = getEffectiveCostConfig(req);

    let result = getCachedRagResponse(cacheKey, { ttlMs: costConfig.cacheTtlMs });
    let cacheHit = Boolean(result);

    if (!result) {
      const quota = await checkDailyTokenQuota(userId, costConfig.dailyTokenLimit);
      if (!quota.allowed) {
        return res.status(429).json({
          success: false,
          code: 'DAILY_TOKEN_QUOTA_EXCEEDED',
          message: `Daily token quota exceeded (${quota.tokensUsed24h}/${quota.dailyTokenLimit} tokens used in the last 24h).`,
          quota,
        });
      }

      result = await runFullRagPipeline(
        {
          question: input.question,
          parsedDocument,
          text: body.text,
          title: body.title,
          pages: input.pages,
          documents: input.documents,
          chunks: candidateChunks,
          documentIds: input.documentIds,
          userId,
          chunkSize: input.chunkSize,
          chunkOverlap: input.chunkOverlap,
          topK: input.topK,
          minSimilarity: input.minSimilarity,
          maxTokens: input.maxTokens,
          temperature: input.temperature,
        },
        { signal: req.abortSignal, costConfig }
      );

      if (res.headersSent || req.isTimedOut?.()) {
        return;
      }

      setCachedRagResponse(cacheKey, result, {
        userId,
        ttlMs: costConfig.cacheTtlMs,
        maxEntries: costConfig.cacheMaxEntries,
      });
    } else {
      result.usage = {
        ...result.usage,
        totalLatencyMs: Math.max(0, Date.now() - reqStartedAt),
      };
    }

    const persisted = await saveChatTurn({
      userId,
      sessionId: input.sessionId,
      question: input.question,
      documentIds: resolvedDocumentIds,
      ragResult: result,
    });

    if (persisted.unauthorizedSession) {
      return res.status(404).json({
        success: false,
        code: 'SESSION_NOT_FOUND',
        message: `Chat session "${input.sessionId}" was not found.`,
      });
    }

    await recordChatUsage({
      userId,
      endpoint: 'POST /api/chat/ask',
      operation: 'chat_ask',
      result,
      cached: cacheHit,
      latencyMs: result.usage?.totalLatencyMs ?? Date.now() - reqStartedAt,
    });

    res.setHeader('X-Cache', cacheHit ? 'HIT' : 'MISS');

    return res.status(200).json({
      success: true,
      message: cacheHit
        ? 'Answer served from response cache.'
        : 'Answer generated successfully.',
      data: {
        ...result,
        sessionId: persisted.session.sessionId,
        sessionTitle: persisted.session.title,
        messageId: persisted.assistantMessage.messageId,
        documentIds: resolvedDocumentIds,
      },
    });
  } catch (error) {
    return handlePipelineError(error, req, res, next);
  }
};

/**
 * @desc   Stream RAG pipeline stages, progressive answer deltas, and final citations via Server-Sent Events
 * @route  POST /api/chat/ask/stream
 * @access Private (JWT)
 */
export const askQuestionStream = async (req, res, next) => {
  const reqStartedAt = Date.now();
  try {
    const prepared = await prepareChatQuery(req);
    if (prepared.errorStatus) {
      return res.status(prepared.errorStatus).json(prepared.errorBody);
    }

    const {
      input,
      body,
      userId,
      parsedDocument,
      candidateChunks,
      resolvedDocumentIds,
      cacheKey,
    } = prepared;
    const costConfig = getEffectiveCostConfig(req);

    const cachedResult = getCachedRagResponse(cacheKey, { ttlMs: costConfig.cacheTtlMs });
    if (!cachedResult) {
      const quota = await checkDailyTokenQuota(userId, costConfig.dailyTokenLimit);
      if (!quota.allowed) {
        return res.status(429).json({
          success: false,
          code: 'DAILY_TOKEN_QUOTA_EXCEEDED',
          message: `Daily token quota exceeded (${quota.tokensUsed24h}/${quota.dailyTokenLimit} tokens used in the last 24h).`,
          quota,
        });
      }
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('X-Cache', cachedResult ? 'HIT' : 'MISS');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    const streamAbort = new AbortController();
    const onClientClose = () => {
      streamAbort.abort(new Error('Client disconnected'));
    };
    req.on('close', onClientClose);

    const onExternalAbort = () => {
      streamAbort.abort(req.abortSignal?.reason || new Error('Request timed out'));
    };
    if (req.abortSignal) {
      if (req.abortSignal.aborted) {
        onExternalAbort();
      } else {
        req.abortSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    try {
      let result = cachedResult;
      const cacheHit = Boolean(cachedResult);

      if (cacheHit) {
        writeSseEvent(res, 'status', {
          stage: 'cache_hit',
          message: 'Loaded grounded answer from response cache…',
        });
        if (result.retrieval) {
          writeSseEvent(res, 'retrieval', {
            retrieval: result.retrieval,
          });
        }
        result.usage = {
          ...result.usage,
          totalLatencyMs: Math.max(0, Date.now() - reqStartedAt),
        };
      } else {
        result = await runFullRagPipeline(
          {
            question: input.question,
            parsedDocument,
            text: body.text,
            title: body.title,
            pages: input.pages,
            documents: input.documents,
            chunks: candidateChunks,
            documentIds: input.documentIds,
            userId,
            chunkSize: input.chunkSize,
            chunkOverlap: input.chunkOverlap,
            topK: input.topK,
            minSimilarity: input.minSimilarity,
            maxTokens: input.maxTokens,
            temperature: input.temperature,
          },
          {
            signal: streamAbort.signal,
            costConfig,
            onProgress: (progress) => {
              if (progress.stage === 'retrieving') {
                writeSseEvent(res, 'status', {
                  stage: 'retrieving',
                  message: progress.message,
                });
              } else if (progress.stage === 'retrieved') {
                writeSseEvent(res, 'retrieval', {
                  retrieval: progress.retrieval,
                });
                writeSseEvent(res, 'status', {
                  stage: 'generating',
                  message: progress.message,
                });
              }
            },
          }
        );

        if (streamAbort.signal.aborted || req.isTimedOut?.()) {
          if (req.isTimedOut?.() && !res.writableEnded) {
            writeSseEvent(res, 'error', {
              success: false,
              code: 'REQUEST_TIMEOUT',
              message: 'The RAG request timed out while streaming. Please try again.',
              statusCode: 504,
            });
            res.end();
          }
          return;
        }

        setCachedRagResponse(cacheKey, result, {
          userId,
          ttlMs: costConfig.cacheTtlMs,
          maxEntries: costConfig.cacheMaxEntries,
        });
      }

      const persisted = await saveChatTurn({
        userId,
        sessionId: input.sessionId,
        question: input.question,
        documentIds: resolvedDocumentIds,
        ragResult: result,
      });

      if (persisted.unauthorizedSession) {
        writeSseEvent(res, 'error', {
          success: false,
          code: 'SESSION_NOT_FOUND',
          message: `Chat session "${input.sessionId}" was not found.`,
          statusCode: 404,
        });
        res.end();
        return;
      }

      await recordChatUsage({
        userId,
        endpoint: 'POST /api/chat/ask/stream',
        operation: 'chat_stream',
        result,
        cached: cacheHit,
        latencyMs: result.usage?.totalLatencyMs ?? Date.now() - reqStartedAt,
      });

      writeSseEvent(res, 'status', {
        stage: 'streaming',
        message: cacheHit ? 'Streaming cached answer...' : 'Streaming grounded answer...',
      });

      const chunks = splitAnswerIntoStreamChunks(result.answer, 3);
      const stepDelayMs = process.env.NODE_ENV === 'test' || cacheHit ? 0 : 18;
      let answerSoFar = '';
      for (const delta of chunks) {
        if (streamAbort.signal.aborted) break;
        answerSoFar += delta;
        writeSseEvent(res, 'delta', { delta, answerSoFar });
        if (stepDelayMs > 0) {
          await waitMs(stepDelayMs, streamAbort.signal);
        }
      }

      if (!streamAbort.signal.aborted && !res.writableEnded) {
        writeSseEvent(res, 'done', {
          success: true,
          message: cacheHit
            ? 'Answer served from response cache.'
            : 'Answer generated successfully.',
          data: {
            ...result,
            sessionId: persisted.session.sessionId,
            sessionTitle: persisted.session.title,
            messageId: persisted.assistantMessage.messageId,
            documentIds: resolvedDocumentIds,
          },
        });
        res.end();
      }
    } catch (pipelineError) {
      if (!res.writableEnded && !res.destroyed) {
        const statusCode = pipelineError?.statusCode || 500;
        const code = pipelineError?.code || 'STREAM_ERROR';
        const message = pipelineError?.message || 'Unable to stream answer right now.';
        writeSseEvent(res, 'error', {
          success: false,
          code,
          message,
          statusCode,
        });
        res.end();
      }
    } finally {
      req.off('close', onClientClose);
      if (req.abortSignal) {
        req.abortSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  } catch (error) {
    return handlePipelineError(error, req, res, next);
  }
};

/**
 * @desc   List authenticated user's saved Q&A chat sessions (newest activity first)
 * @route  GET /api/chat/history?search=&page=1&limit=10
 * @access Private (JWT)
 */
export const getChatHistory = async (req, res, next) => {
  try {
    const { data: query, error } = validateHistoryListQuery(req.query);
    if (error) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_QUERY_PARAMS',
        message: error,
      });
    }

    const userId = req.user?._id ? String(req.user._id) : null;
    const result = await listChatSessions({
      userId,
      search: query.search,
      page: query.page,
      limit: query.limit,
    });

    return res.status(200).json({
      success: true,
      message: 'Chat history fetched successfully.',
      data: result,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * @desc   Get a single saved chat session with all messages and citations
 * @route  GET /api/chat/history/:sessionId
 * @access Private (JWT)
 */
export const getChatHistorySession = async (req, res, next) => {
  try {
    const { data: sessionId, error } = validateSessionIdParam(req.params.sessionId);
    if (error) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_SESSION_ID',
        message: error,
      });
    }

    const userId = req.user?._id ? String(req.user._id) : null;
    const session = await getChatSessionById(sessionId, { userId });

    if (!session) {
      return res.status(404).json({
        success: false,
        code: 'SESSION_NOT_FOUND',
        message: `Chat session "${sessionId}" was not found.`,
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Chat session fetched successfully.',
      data: { session },
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * @desc   Delete a single saved chat session owned by the authenticated user
 * @route  DELETE /api/chat/history/:sessionId
 * @access Private (JWT)
 */
export const deleteChatHistorySession = async (req, res, next) => {
  try {
    const { data: sessionId, error } = validateSessionIdParam(req.params.sessionId);
    if (error) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_SESSION_ID',
        message: error,
      });
    }

    const userId = req.user?._id ? String(req.user._id) : null;
    const deleted = await deleteChatSessionById(sessionId, { userId });

    if (!deleted) {
      return res.status(404).json({
        success: false,
        code: 'SESSION_NOT_FOUND',
        message: `Chat session "${sessionId}" was not found.`,
      });
    }

    return res.status(200).json({
      success: true,
      message: `Chat session "${deleted.title}" deleted successfully.`,
      data: {
        deletedSessionId: deleted.sessionId,
        session: deleted,
      },
    });
  } catch (error) {
    return next(error);
  }
};
