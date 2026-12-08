import { callLlm, LlmServiceError } from '../services/llmService.js';
import { validateLlmPromptInput } from '../utils/validation.js';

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
