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

/**
 * @desc   Ask a grounded question against indexed library documents or inline context and persist to user's history
 * @route  POST /api/chat/ask
 * @access Private (JWT)
 */
export const askQuestion = async (req, res, next) => {
  try {
    const hasFile = Boolean(req.file);
    const { data: input, error } = validateChatAskInput(req.body, { hasFile });
    if (error) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_CHAT_INPUT',
        message: error,
      });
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
        return res.status(404).json({
          success: false,
          code: 'DOCUMENT_NOT_FOUND',
          message: `Document(s) not found: ${indexLookup.missingDocumentIds.join(', ')}.`,
        });
      }

      if (indexLookup.indexedDocumentCount === 0 || indexLookup.chunks.length === 0) {
        return res.status(400).json({
          success: false,
          code: 'NO_DOCUMENTS_INDEXED',
          message:
            'No indexed documents available. Upload a document via POST /api/documents/upload or provide inline context.',
        });
      }

      candidateChunks = indexLookup.chunks;
      resolvedDocumentIds = indexLookup.matchedDocumentIds;
    }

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
