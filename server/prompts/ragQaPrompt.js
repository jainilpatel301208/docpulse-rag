import fs from 'node:fs';
import { LlmServiceError } from '../services/llmService.js';

export const RAG_QA_PROMPT_VERSION = '1.0.0';
export const VALID_CONFIDENCE_LEVELS = new Set(['high', 'medium', 'low']);

const SYSTEM_PROMPT_PATH = new URL('./rag-qa-system-prompt.txt', import.meta.url);

/**
 * Canonical grounded system prompt loaded from the prompt text artifact.
 */
export const RAG_QA_SYSTEM_PROMPT = fs.readFileSync(SYSTEM_PROMPT_PATH, 'utf8').trim();

/**
 * JSON Schema contract describing the structured RAG Q&A output.
 */
export const RAG_QA_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['answer', 'citations', 'confidence', 'unanswerable'],
  properties: {
    answer: { type: 'string', minLength: 1 },
    citations: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['chunkId', 'documentTitle', 'pageNumber', 'excerpt'],
        properties: {
          chunkId: { type: 'string', minLength: 1 },
          documentTitle: { type: 'string', minLength: 1 },
          pageNumber: { type: 'integer', minimum: 1 },
          excerpt: { type: 'string', minLength: 1 },
        },
      },
    },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    unanswerable: { type: 'boolean' },
  },
};

function sanitizeDelimiters(text) {
  return String(text || '')
    .replace(/<\/?RETRIEVED_CHUNKS>/gi, '[TAG_STRIPPED]')
    .replace(/<\/?USER_QUESTION>/gi, '[TAG_STRIPPED]');
}

/**
 * Normalizes retrieved chunks so each has a canonical C1..Ck ID and clean metadata.
 */
export function normalizeChunks(chunks = []) {
  if (!Array.isArray(chunks)) {
    return [];
  }

  return chunks.map((chunk, index) => {
    const rawId = typeof chunk?.chunkId === 'string' && chunk.chunkId.trim()
      ? chunk.chunkId.trim()
      : `C${index + 1}`;
    const documentTitle = typeof chunk?.documentTitle === 'string' && chunk.documentTitle.trim()
      ? chunk.documentTitle.trim()
      : 'untitled-document.txt';
    const parsedPage = Number(chunk?.pageNumber);
    const pageNumber = Number.isInteger(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
    const content = typeof chunk?.content === 'string' ? chunk.content.trim() : '';

    return {
      chunkId: rawId,
      documentTitle,
      pageNumber,
      content,
    };
  });
}

/**
 * Formats retrieved chunks and the user question inside explicit untrusted-data delimiters.
 */
export function buildRagUserPrompt({ question, chunks = [] }) {
  if (!question || typeof question !== 'string' || !question.trim()) {
    throw new LlmServiceError('Question must be a non-empty string.', 400, 'INVALID_QUESTION');
  }

  const normalizedChunks = normalizeChunks(chunks);
  const chunkBlock = normalizedChunks.length === 0
    ? '(No relevant document chunks were retrieved.)'
    : normalizedChunks
        .map(
          (chunk) =>
            `[${chunk.chunkId}] title="${sanitizeDelimiters(chunk.documentTitle)}" page=${chunk.pageNumber}\n${sanitizeDelimiters(chunk.content)}`
        )
        .join('\n\n---\n\n');

  return [
    '<RETRIEVED_CHUNKS>',
    chunkBlock,
    '</RETRIEVED_CHUNKS>',
    '',
    '<USER_QUESTION>',
    sanitizeDelimiters(question.trim()),
    '</USER_QUESTION>',
    '',
    'Respond with ONLY the JSON object matching the required schema.',
  ].join('\n');
}

/**
 * Strips optional markdown code fences before JSON parsing.
 */
export function extractJsonText(rawText) {
  if (typeof rawText !== 'string') {
    return '';
  }
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fencedMatch ? fencedMatch[1].trim() : trimmed;
}

/**
 * Parses raw LLM text and enforces strict schema + citation grounding against retrieved chunks.
 */
export function parseAndValidateRagOutput(rawText, chunks = []) {
  const cleanedText = extractJsonText(rawText);
  if (!cleanedText) {
    throw new LlmServiceError(
      'Model returned an empty structured response.',
      502,
      'LLM_INVALID_JSON'
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(cleanedText);
  } catch {
    throw new LlmServiceError(
      'Model output was not valid JSON.',
      502,
      'LLM_INVALID_JSON'
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new LlmServiceError(
      'Model JSON output must be a JSON object.',
      502,
      'LLM_SCHEMA_VIOLATION'
    );
  }

  if (typeof parsed.answer !== 'string' || !parsed.answer.trim()) {
    throw new LlmServiceError(
      'Model JSON output is missing a non-empty "answer" string.',
      502,
      'LLM_SCHEMA_VIOLATION'
    );
  }

  if (typeof parsed.unanswerable !== 'boolean') {
    throw new LlmServiceError(
      'Model JSON output must include a boolean "unanswerable" field.',
      502,
      'LLM_SCHEMA_VIOLATION'
    );
  }

  if (!VALID_CONFIDENCE_LEVELS.has(parsed.confidence)) {
    throw new LlmServiceError(
      'Model JSON output "confidence" must be one of: high, medium, low.',
      502,
      'LLM_SCHEMA_VIOLATION'
    );
  }

  if (!Array.isArray(parsed.citations)) {
    throw new LlmServiceError(
      'Model JSON output "citations" must be an array.',
      502,
      'LLM_SCHEMA_VIOLATION'
    );
  }

  const normalizedChunks = normalizeChunks(chunks);
  const chunkMap = new Map(normalizedChunks.map((chunk) => [chunk.chunkId, chunk]));
  const seenChunkIds = new Set();
  const validatedCitations = [];

  for (const citation of parsed.citations) {
    if (!citation || typeof citation !== 'object' || Array.isArray(citation)) {
      throw new LlmServiceError(
        'Each citation must be an object.',
        502,
        'LLM_SCHEMA_VIOLATION'
      );
    }

    const chunkId = typeof citation.chunkId === 'string' ? citation.chunkId.trim() : '';
    const sourceChunk = chunkMap.get(chunkId);
    if (!sourceChunk) {
      throw new LlmServiceError(
        `Citation references unknown or unretrieved chunkId "${chunkId}".`,
        502,
        'LLM_HALLUCINATED_CITATION'
      );
    }

    const excerpt = typeof citation.excerpt === 'string' ? citation.excerpt.trim() : '';
    if (!excerpt) {
      throw new LlmServiceError(
        `Citation for ${chunkId} must include a non-empty excerpt.`,
        502,
        'LLM_SCHEMA_VIOLATION'
      );
    }

    if (seenChunkIds.has(chunkId)) {
      continue;
    }
    seenChunkIds.add(chunkId);

    // Anchor documentTitle and pageNumber to authoritative chunk metadata
    validatedCitations.push({
      chunkId: sourceChunk.chunkId,
      documentTitle: sourceChunk.documentTitle,
      pageNumber: sourceChunk.pageNumber,
      excerpt,
    });
  }

  if (parsed.unanswerable && validatedCitations.length > 0) {
    throw new LlmServiceError(
      'Unanswerable responses must not include citations.',
      502,
      'LLM_SCHEMA_VIOLATION'
    );
  }

  if (!parsed.unanswerable && validatedCitations.length === 0) {
    throw new LlmServiceError(
      'Answerable responses must cite at least one retrieved chunk.',
      502,
      'LLM_SCHEMA_VIOLATION'
    );
  }

  return {
    answer: parsed.answer.trim(),
    citations: validatedCitations,
    confidence: parsed.confidence,
    unanswerable: parsed.unanswerable,
  };
}
