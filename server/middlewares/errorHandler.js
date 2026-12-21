import { DocumentParseError } from '../services/documentParserService.js';
import { ChunkingError } from '../services/chunkingService.js';
import { RetrievalError } from '../services/retrievalService.js';
import { LlmServiceError } from '../services/llmService.js';

/**
 * Maps known domain/pipeline errors to structured JSON HTTP responses,
 * delegating unexpected errors to Express's error handler.
 */
export function handlePipelineError(error, req, res, next) {
  if (res.headersSent || (typeof req.isTimedOut === 'function' && req.isTimedOut())) {
    return;
  }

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

export const notFound = (req, res, next) => {
  const error = new Error(`Not Found - ${req.originalUrl}`);
  error.statusCode = 404;
  error.code = 'NOT_FOUND';
  next(error);
};

export const errorHandler = (err, req, res, _next) => {
  if (res.headersSent || (typeof req.isTimedOut === 'function' && req.isTimedOut())) {
    return;
  }

  if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_JSON',
      message: 'Invalid JSON payload in request body.',
    });
  }

  if (err.type === 'entity.too.large' || err.status === 413) {
    return res.status(413).json({
      success: false,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request payload exceeds the maximum allowed size.',
    });
  }

  if (err.name === 'ValidationError') {
    const message = Object.values(err.errors || {})
      .map((e) => e.message)
      .join(' ');
    return res.status(400).json({
      success: false,
      code: 'VALIDATION_ERROR',
      message: message || 'Validation failed.',
    });
  }

  if (err.name === 'CastError') {
    return res.status(404).json({
      success: false,
      code: 'INVALID_RESOURCE_ID',
      message: 'Invalid resource ID format.',
    });
  }

  if (err.code === 11000) {
    const fields = Object.keys(err.keyPattern || {});
    const fieldName = fields[0] || 'Value';
    return res.status(409).json({
      success: false,
      code: 'DUPLICATE_KEY',
      message: `${fieldName} already exists.`,
    });
  }

  if (err.name === 'TimeoutError' || err.code === 'REQUEST_TIMEOUT') {
    return res.status(504).json({
      success: false,
      code: 'REQUEST_TIMEOUT',
      message: err.message || 'Request timed out.',
    });
  }

  const statusCode =
    err.statusCode || (res.statusCode && res.statusCode !== 200 ? res.statusCode : 500);
  const isProd = process.env.NODE_ENV === 'production';
  const safeMessage =
    isProd && statusCode >= 500
      ? 'Internal Server Error'
      : err.message || 'Internal Server Error';

  return res.status(statusCode).json({
    success: false,
    code: err.code || (statusCode >= 500 ? 'INTERNAL_SERVER_ERROR' : undefined),
    message: safeMessage,
    stack: isProd ? null : err.stack,
  });
};
