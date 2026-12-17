import { parseDocumentFile } from '../services/documentParserService.js';
import { getIndexedChunksForQuery } from '../services/documentStoreService.js';
import { runFullRagPipeline } from '../services/ragPipelineService.js';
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
  const { data: input, error, code: validationCode } = validateChatAskInput(req.body, { hasFile });
  if (error) {
    return {
      errorStatus: 400,
      errorBody: {
        success: false,
        code: validationCode === 'BAD_INPUT_GUARDRAIL' ? 'BAD_INPUT_GUARDRAIL' : 'INVALID_CHAT_INPUT',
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

  return {
    input,
    body,
    userId,
    parsedDocument,
    candidateChunks,
    resolvedDocumentIds,
  };
}

/**
 * @desc   Ask a grounded question against indexed library documents or inline context and persist to user's history
 * @route  POST /api/chat/ask
 * @access Private (JWT)
 */
export const askQuestion = async (req, res, next) => {
  try {
    const prepared = await prepareChatQuery(req);
    if (prepared.errorStatus) {
      return res.status(prepared.errorStatus).json(prepared.errorBody);
    }

    const { input, body, userId, parsedDocument, candidateChunks, resolvedDocumentIds } = prepared;

    const result = await runFullRagPipeline(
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
      { signal: req.abortSignal }
    );

    if (res.headersSent || req.isTimedOut?.()) {
      return;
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

    return res.status(200).json({
      success: true,
      message: 'Answer generated successfully.',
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
  try {
    const prepared = await prepareChatQuery(req);
    if (prepared.errorStatus) {
      return res.status(prepared.errorStatus).json(prepared.errorBody);
    }

    const { input, body, userId, parsedDocument, candidateChunks, resolvedDocumentIds } = prepared;

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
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
      const result = await runFullRagPipeline(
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

      writeSseEvent(res, 'status', {
        stage: 'streaming',
        message: 'Streaming grounded answer...',
      });

      const chunks = splitAnswerIntoStreamChunks(result.answer, 3);
      const stepDelayMs = process.env.NODE_ENV === 'test' ? 0 : 18;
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
          message: 'Answer generated successfully.',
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
