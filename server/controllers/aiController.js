import { callLlm, LlmServiceError } from '../services/llmService.js';
import { askStructuredQa } from '../services/qaPromptService.js';
import {
  DocumentParseError,
  parseDocumentFile,
  parsePlainTextInput,
} from '../services/documentParserService.js';
import { ChunkingError } from '../services/chunkingService.js';
import { runChunkAndEmbedPipeline } from '../services/ingestionPipelineService.js';
import { RetrievalError } from '../services/retrievalService.js';
import { runFullRagPipeline } from '../services/ragPipelineService.js';
import {
  validateLlmPromptInput,
  validatePipelinePart1Options,
  validatePromptTestInput,
  validateRagPipelineInput,
} from '../utils/validation.js';

const DOCPULSE_SYSTEM_PROMPT =
  'You are DocPulse, a concise Document Q&A assistant. Respond clearly in plain text.';

/**
 * @desc   Execute a server-side LLM call and return a normalized response
 * @route  POST /api/ai/test
 * @access Public (Day 17 setup; Track A JWT auth added in Day 23)
 */
export const runLlmTest = async (req, res, next) => {
  try {
    const { data, error } = validateLlmPromptInput(req.body);
    if (error) {
      return res.status(400).json({
        success: false,
        message: error,
      });
    }

    const result = await callLlm({
      prompt: data.prompt,
      systemPrompt: DOCPULSE_SYSTEM_PROMPT,
      maxTokens: data.maxTokens,
      temperature: 0.2,
    });

    return res.status(200).json({
      success: true,
      message: 'LLM response generated successfully.',
      data: {
        reply: result.text,
        model: result.model,
        provider: result.provider,
        usage: result.usage,
        latencyMs: result.latencyMs,
      },
    });
  } catch (error) {
    if (error instanceof LlmServiceError) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code,
        message: error.message,
      });
    }
    return next(error);
  }
};

/**
 * @desc   Run the grounded RAG Q&A system prompt in strict JSON mode
 * @route  POST /api/ai/prompt-test
 * @access Public (Day 18 setup; Track A JWT auth added in Day 23)
 */
export const testStructuredPrompt = async (req, res, next) => {
  try {
    const { data, error } = validatePromptTestInput(req.body);
    if (error) {
      return res.status(400).json({
        success: false,
        message: error,
      });
    }

    const result = await askStructuredQa({
      question: data.question,
      chunks: data.chunks,
      maxTokens: data.maxTokens,
    });

    return res.status(200).json({
      success: true,
      message: 'Structured RAG prompt output verified.',
      data: result,
    });
  } catch (error) {
    if (error instanceof LlmServiceError) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code,
        message: error.message,
      });
    }
    return next(error);
  }
};

/**
 * @desc   Accept a file (.pdf, .txt, .md) or plain text input and return cleaned text
 * @route  POST /api/ai/documents/parse
 * @access Public (Day 19 setup; Track A JWT auth added in Day 23)
 */
export const parseDocument = async (req, res, next) => {
  try {
    if (req.body !== undefined && (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body))) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_REQUEST_BODY',
        message: 'Request body must be a JSON object or multipart/form-data.',
      });
    }

    const body = req.body || {};
    const hasFile = Boolean(req.file);
    const hasText = body.text !== undefined;

    if (hasFile && hasText) {
      return res.status(400).json({
        success: false,
        code: 'AMBIGUOUS_INPUT',
        message: 'Provide either a file upload or plain text input, not both.',
      });
    }

    if (!hasFile && !hasText) {
      return res.status(400).json({
        success: false,
        code: 'MISSING_INPUT',
        message: 'Please provide a file upload (.pdf, .txt, .md) or a non-empty "text" field.',
      });
    }

    const parsed = hasFile
      ? await parseDocumentFile(req.file, { title: body.title })
      : parsePlainTextInput({ text: body.text, title: body.title });

    return res.status(200).json({
      success: true,
      message: 'Document input parsed and cleaned successfully.',
      data: parsed,
    });
  } catch (error) {
    if (error instanceof DocumentParseError) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code,
        message: error.message,
      });
    }
    return next(error);
  }
};

/**
 * @desc   Run Part 1 of the RAG pipeline (parse -> chunk -> embed) on uploaded file, text, or pages
 * @route  POST /api/ai/pipeline/chunk-embed
 * @access Public (Day 20 pipeline stage; Track A JWT auth added in Day 23)
 */
export const runPipelinePart1 = async (req, res, next) => {
  try {
    const { data: options, error } = validatePipelinePart1Options(req.body);
    if (error) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_PIPELINE_INPUT',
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
        message: 'Provide only one of: uploaded file, "text", or "pages".',
      });
    }

    if (inputSourceCount === 0) {
      return res.status(400).json({
        success: false,
        code: 'MISSING_INPUT',
        message: 'Please provide a file upload (.pdf, .txt, .md), a "text" string, or a "pages" array.',
      });
    }

    const parsedDocument = hasFile
      ? await parseDocumentFile(req.file, { title: body.title })
      : null;

    const result = await runChunkAndEmbedPipeline({
      parsedDocument,
      text: body.text,
      title: body.title,
      pages: options.pages,
      chunkSize: options.chunkSize,
      chunkOverlap: options.chunkOverlap,
    });

    const formattedChunks = result.chunks.map((chunk) => ({
      chunkId: chunk.chunkId,
      chunkIndex: chunk.chunkIndex,
      pageNumber: chunk.pageNumber,
      documentTitle: chunk.documentTitle,
      charCount: chunk.charCount,
      wordCount: chunk.wordCount,
      content: chunk.content,
      embeddingDimensions: chunk.embeddingDimensions,
      embeddingPreview: chunk.embedding.slice(0, 6),
      ...(options.includeVectors ? { embedding: chunk.embedding } : {}),
    }));

    return res.status(200).json({
      success: true,
      message: 'Document chunked and embedded successfully.',
      data: {
        document: result.document,
        chunking: result.chunking,
        embedding: result.embedding,
        chunks: formattedChunks,
      },
    });
  } catch (error) {
    if (
      error instanceof DocumentParseError ||
      error instanceof ChunkingError ||
      error instanceof LlmServiceError
    ) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code,
        message: error.message,
      });
    }
    return next(error);
  }
};

/**
 * @desc   Run the full DocPulse RAG pipeline (ingest/use chunks -> Top-K retrieval -> cited JSON answer -> scoring)
 * @route  POST /api/ai/pipeline/rag
 * @access Public (Day 21 pipeline stage; formal API & Track A JWT auth added in Days 22-23)
 */
export const runPipelinePart2 = async (req, res, next) => {
  try {
    const { data: input, error } = validateRagPipelineInput(req.body);
    if (error) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_PIPELINE_INPUT',
        message: error,
      });
    }

    const body = req.body || {};
    const hasFile = Boolean(req.file);
    const hasText = body.text !== undefined;
    const hasPages = Array.isArray(input.pages);
    const hasDocuments = Array.isArray(input.documents);
    const hasChunks = Array.isArray(input.chunks);
    const sourceCount = [hasFile, hasText, hasPages, hasDocuments, hasChunks].filter(Boolean).length;

    if (sourceCount > 1) {
      return res.status(400).json({
        success: false,
        code: 'AMBIGUOUS_INPUT',
        message: 'Provide only one document source: uploaded file, "text", "pages", "documents", or "chunks".',
      });
    }

    if (sourceCount === 0) {
      return res.status(400).json({
        success: false,
        code: 'MISSING_INPUT',
        message: 'Please provide a file upload (.pdf, .txt, .md), "text", "pages", "documents", or pre-embedded "chunks".',
      });
    }

    const parsedDocument = hasFile
      ? await parseDocumentFile(req.file, { title: body.title })
      : null;

    const result = await runFullRagPipeline({
      question: input.question,
      parsedDocument,
      text: body.text,
      title: body.title,
      pages: input.pages,
      documents: input.documents,
      chunks: input.chunks,
      documentIds: input.documentIds,
      chunkSize: input.chunkSize,
      chunkOverlap: input.chunkOverlap,
      topK: input.topK,
      minSimilarity: input.minSimilarity,
      maxTokens: input.maxTokens,
      temperature: input.temperature,
    });

    return res.status(200).json({
      success: true,
      message: 'Full RAG pipeline executed successfully.',
      data: result,
    });
  } catch (error) {
    if (
      error instanceof DocumentParseError ||
      error instanceof ChunkingError ||
      error instanceof RetrievalError ||
      error instanceof LlmServiceError
    ) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code,
        message: error.message,
      });
    }
    return next(error);
  }
};
