import { callLlm, LlmServiceError } from '../services/llmService.js';
import { askStructuredQa } from '../services/qaPromptService.js';
import {
  DocumentParseError,
  parseDocumentFile,
  parsePlainTextInput,
} from '../services/documentParserService.js';
import { validateLlmPromptInput, validatePromptTestInput } from '../utils/validation.js';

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
