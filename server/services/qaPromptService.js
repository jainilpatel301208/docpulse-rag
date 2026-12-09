import { callLlm } from './llmService.js';
import {
  RAG_QA_PROMPT_VERSION,
  RAG_QA_SYSTEM_PROMPT,
  buildRagUserPrompt,
  normalizeChunks,
  parseAndValidateRagOutput,
} from '../prompts/ragQaPrompt.js';

/**
 * Executes the Day 18 grounded RAG prompt against the LLM service in strict JSON mode
 * and validates the returned payload against the citation & schema contract.
 */
export async function askStructuredQa(
  { question, chunks = [], maxTokens = 400, temperature = 0.1, model, timeoutMs },
  llmOptions = {}
) {
  const normalizedChunks = normalizeChunks(chunks);
  const userPrompt = buildRagUserPrompt({ question, chunks: normalizedChunks });

  const llmResult = await callLlm(
    {
      prompt: userPrompt,
      systemPrompt: RAG_QA_SYSTEM_PROMPT,
      maxTokens,
      temperature,
      model,
      timeoutMs,
      jsonMode: true,
    },
    llmOptions
  );

  const structured = parseAndValidateRagOutput(llmResult.text, normalizedChunks);

  return {
    promptVersion: RAG_QA_PROMPT_VERSION,
    ...structured,
    model: llmResult.model,
    provider: llmResult.provider,
    usage: llmResult.usage,
    latencyMs: llmResult.latencyMs,
  };
}
