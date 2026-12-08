const DEFAULT_TEST_PROMPT = 'Confirm DocPulse LLM backend connectivity in one short sentence.';

/**
 * Validates input payload for the Day 17 LLM connectivity endpoint.
 */
export function validateLlmPromptInput(body) {
  if (body !== undefined && (typeof body !== 'object' || body === null || Array.isArray(body))) {
    return { error: 'Request body must be a JSON object.' };
  }

  const { prompt, maxTokens } = body || {};

  let cleanPrompt = DEFAULT_TEST_PROMPT;
  if (prompt !== undefined) {
    if (typeof prompt !== 'string') {
      return { error: 'Prompt must be a text string.' };
    }
    const trimmed = prompt.trim();
    if (!trimmed) {
      return { error: 'Prompt cannot be empty.' };
    }
    if (trimmed.length > 1000) {
      return { error: 'Prompt cannot exceed 1000 characters.' };
    }
    cleanPrompt = trimmed;
  }

  let cleanMaxTokens = 160;
  if (maxTokens !== undefined) {
    if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 512) {
      return { error: 'maxTokens must be an integer between 1 and 512.' };
    }
    cleanMaxTokens = maxTokens;
  }

  return {
    data: {
      prompt: cleanPrompt,
      maxTokens: cleanMaxTokens,
    },
  };
}
