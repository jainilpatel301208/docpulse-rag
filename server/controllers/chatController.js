import { parseDocumentFile } from '../services/documentParserService.js';
import { getIndexedChunksForQuery } from '../services/documentStoreService.js';
import { runFullRagPipeline } from '../services/ragPipelineService.js';
import { handlePipelineError } from '../middlewares/errorHandler.js';
import { validateChatAskInput } from '../utils/validation.js';

/**
 * @desc   Ask a grounded question against indexed library documents or inline context
 * @route  POST /api/chat/ask
 * @access Public (Day 22 REST API; Track A JWT auth & session persistence added in Day 23)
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
      const indexLookup = getIndexedChunksForQuery({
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

    return res.status(200).json({
      success: true,
      message: 'Answer generated successfully.',
      data: {
        ...result,
        sessionId: input.sessionId,
        documentIds: resolvedDocumentIds,
      },
    });
  } catch (error) {
    return handlePipelineError(error, req, res, next);
  }
};
