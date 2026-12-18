import { parseDocumentFile } from '../services/documentParserService.js';
import { runChunkAndEmbedPipeline } from '../services/ingestionPipelineService.js';
import { getCostControlConfig } from '../config/env.js';
import { invalidateUserCache } from '../services/cacheService.js';
import { checkDailyTokenQuota, logApiUsage } from '../services/usageLogService.js';
import {
  createDocumentId,
  deleteDocumentRecord,
  formatChunkSummary,
  getDocumentRecord,
  listDocuments,
  saveDocumentRecord,
} from '../services/documentStoreService.js';
import { handlePipelineError } from '../middlewares/errorHandler.js';
import {
  validateDocumentIdParam,
  validateDocumentListQuery,
  validatePipelinePart1Options,
} from '../utils/validation.js';

/**
 * @desc   Upload/ingest a PDF, text, or pages payload, chunk & embed it, and store in the index
 * @route  POST /api/documents/upload
 * @access Private (JWT)
 */
export const uploadDocument = async (req, res, next) => {
  const startedAt = Date.now();
  try {
    const { data: options, error, code: validationCode, statusCode: validationStatus } =
      validatePipelinePart1Options(req.body);
    if (error) {
      return res.status(validationStatus || 400).json({
        success: false,
        code: validationCode || 'INVALID_UPLOAD_INPUT',
        message: error,
      });
    }

    const body = req.body || {};
    const hasFile = Boolean(req.file);
    const hasText = body.text !== undefined;
    const hasPages = Array.isArray(options.pages);
    const inputSourceCount = [hasFile, hasText, hasPages].filter(Boolean).length;

    if (inputSourceCount > 1) {
      return res.status(400).json({
        success: false,
        code: 'AMBIGUOUS_INPUT',
        message: 'Provide only one document source: uploaded file, "text", or "pages".',
      });
    }

    if (inputSourceCount === 0) {
      return res.status(400).json({
        success: false,
        code: 'MISSING_INPUT',
        message: 'Please provide a file upload (.pdf, .txt, .md), a "text" string, or a "pages" array.',
      });
    }

    const userId = req.user?._id ? String(req.user._id) : null;
    const dailyLimit =
      req.app?.locals?.dailyTokenLimit !== undefined
        ? req.app.locals.dailyTokenLimit
        : getCostControlConfig().dailyTokenLimit;
    const quota = await checkDailyTokenQuota(userId, dailyLimit);
    if (!quota.allowed) {
      return res.status(429).json({
        success: false,
        code: 'DAILY_TOKEN_QUOTA_EXCEEDED',
        message: `Daily token quota exceeded (${quota.tokensUsed24h}/${quota.dailyTokenLimit} tokens used in the last 24h).`,
        quota,
      });
    }

    const parsedDocument = hasFile
      ? await parseDocumentFile(req.file, { title: body.title })
      : null;

    const documentId = createDocumentId();

    const pipelineResult = await runChunkAndEmbedPipeline(
      {
        parsedDocument,
        text: body.text,
        title: body.title,
        pages: options.pages,
        documentId,
        userId,
        chunkSize: options.chunkSize,
        chunkOverlap: options.chunkOverlap,
      },
      { signal: req.abortSignal }
    );

    if (res.headersSent || req.isTimedOut?.()) {
      return;
    }

    const saved = await saveDocumentRecord({
      documentId,
      userId,
      filename: req.file?.originalname || null,
      mimeType: req.file?.mimetype || 'text/plain',
      sizeBytes: req.file?.size || pipelineResult.document.charCount,
      pipelineResult,
    });

    invalidateUserCache(userId);

    const embeddingTokens = pipelineResult.embedding?.usage?.totalTokens || 0;
    await logApiUsage({
      userId,
      endpoint: 'POST /api/documents/upload',
      operation: 'document_upload',
      model: pipelineResult.embedding?.model || null,
      provider: pipelineResult.embedding?.provider || null,
      embeddingTokens,
      totalTokens: embeddingTokens,
      cached: false,
      statusCode: 201,
      latencyMs: pipelineResult.embedding?.latencyMs || (Date.now() - startedAt),
    });

    return res.status(201).json({
      success: true,
      message: 'Document uploaded and indexed successfully.',
      data: {
        document: saved.document,
        chunking: pipelineResult.chunking,
        embedding: pipelineResult.embedding,
        chunks: saved.chunks.map((chunk) =>
          formatChunkSummary(chunk, { includeVectors: options.includeVectors })
        ),
      },
    });
  } catch (error) {
    return handlePipelineError(error, req, res, next);
  }
};

/**
 * @desc   List indexed documents with optional search and pagination
 * @route  GET /api/documents?search=&page=1&limit=10
 * @access Private (JWT)
 */
export const getDocuments = async (req, res, next) => {
  try {
    const { data: query, error } = validateDocumentListQuery(req.query);
    if (error) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_QUERY_PARAMS',
        message: error,
      });
    }

    const userId = req.user?._id ? String(req.user._id) : null;
    const result = await listDocuments({
      userId,
      search: query.search,
      page: query.page,
      limit: query.limit,
    });

    return res.status(200).json({
      success: true,
      message: 'Documents fetched successfully.',
      data: result,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * @desc   Get a single indexed document and its chunks by ID
 * @route  GET /api/documents/:id
 * @access Private (JWT)
 */
export const getDocumentById = async (req, res, next) => {
  try {
    const { data: documentId, error } = validateDocumentIdParam(req.params.id);
    if (error) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_DOCUMENT_ID',
        message: error,
      });
    }

    const includeVectors = req.query?.includeVectors === 'true';
    const userId = req.user?._id ? String(req.user._id) : null;
    const record = await getDocumentRecord(documentId, { userId, includeVectors });

    if (!record) {
      return res.status(404).json({
        success: false,
        code: 'DOCUMENT_NOT_FOUND',
        message: `Document "${documentId}" was not found.`,
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Document fetched successfully.',
      data: record,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * @desc   Delete an indexed document and its chunks by ID
 * @route  DELETE /api/documents/:id
 * @access Private (JWT)
 */
export const deleteDocument = async (req, res, next) => {
  try {
    const { data: documentId, error } = validateDocumentIdParam(req.params.id);
    if (error) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_DOCUMENT_ID',
        message: error,
      });
    }

    const userId = req.user?._id ? String(req.user._id) : null;
    const deleted = await deleteDocumentRecord(documentId, { userId });

    if (!deleted) {
      return res.status(404).json({
        success: false,
        code: 'DOCUMENT_NOT_FOUND',
        message: `Document "${documentId}" was not found.`,
      });
    }

    invalidateUserCache(userId);

    return res.status(200).json({
      success: true,
      message: `Document "${deleted.title}" deleted successfully.`,
      data: {
        deletedDocumentId: deleted.documentId,
        document: deleted,
      },
    });
  } catch (error) {
    return next(error);
  }
};
