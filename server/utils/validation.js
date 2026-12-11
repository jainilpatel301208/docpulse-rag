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

/**
 * Validates input payload for the Day 18 structured RAG prompt evaluation endpoint.
 */
export function validatePromptTestInput(body) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { error: 'Request body must be a JSON object.' };
  }

  const { question, chunks, maxTokens } = body;

  if (typeof question !== 'string' || !question.trim()) {
    return { error: 'Question must be a non-empty text string.' };
  }
  const cleanQuestion = question.trim();
  if (cleanQuestion.length < 3 || cleanQuestion.length > 500) {
    return { error: 'Question must be between 3 and 500 characters.' };
  }

  const cleanChunks = [];
  if (chunks !== undefined) {
    if (!Array.isArray(chunks)) {
      return { error: 'chunks must be an array of document chunk objects.' };
    }
    if (chunks.length > 10) {
      return { error: 'chunks cannot contain more than 10 items per prompt test.' };
    }
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk)) {
        return { error: `Chunk at index ${i} must be an object.` };
      }
      if (typeof chunk.content !== 'string' || !chunk.content.trim()) {
        return { error: `Chunk at index ${i} must include non-empty content.` };
      }
      if (chunk.content.length > 4000) {
        return { error: `Chunk at index ${i} cannot exceed 4000 characters.` };
      }
      if (chunk.pageNumber !== undefined && (!Number.isInteger(chunk.pageNumber) || chunk.pageNumber < 1)) {
        return { error: `Chunk at index ${i} pageNumber must be a positive integer.` };
      }
      cleanChunks.push({
        chunkId: typeof chunk.chunkId === 'string' && chunk.chunkId.trim() ? chunk.chunkId.trim() : `C${i + 1}`,
        documentTitle:
          typeof chunk.documentTitle === 'string' && chunk.documentTitle.trim()
            ? chunk.documentTitle.trim()
            : 'untitled-document.txt',
        pageNumber: chunk.pageNumber || 1,
        content: chunk.content.trim(),
      });
    }
  }

  let cleanMaxTokens = 400;
  if (maxTokens !== undefined) {
    if (!Number.isInteger(maxTokens) || maxTokens < 50 || maxTokens > 1000) {
      return { error: 'maxTokens must be an integer between 50 and 1000.' };
    }
    cleanMaxTokens = maxTokens;
  }

  return {
    data: {
      question: cleanQuestion,
      chunks: cleanChunks,
      maxTokens: cleanMaxTokens,
    },
  };
}

/**
 * Validates JSON/multipart parameters for Day 20 chunk + embed pipeline preview.
 */
export function validatePipelinePart1Options(body = {}) {
  if (body !== undefined && (typeof body !== 'object' || body === null || Array.isArray(body))) {
    return { error: 'Request body must be a JSON object or multipart/form-data.' };
  }

  const rawChunkSize = body.chunkSize;
  let chunkSize = 600;
  if (rawChunkSize !== undefined && rawChunkSize !== '') {
    const parsed = typeof rawChunkSize === 'string' ? Number(rawChunkSize) : rawChunkSize;
    if (!Number.isInteger(parsed) || parsed < 100 || parsed > 2000) {
      return { error: 'chunkSize must be an integer between 100 and 2000.' };
    }
    chunkSize = parsed;
  }

  const rawChunkOverlap = body.chunkOverlap;
  let chunkOverlap = 100;
  if (rawChunkOverlap !== undefined && rawChunkOverlap !== '') {
    const parsed = typeof rawChunkOverlap === 'string' ? Number(rawChunkOverlap) : rawChunkOverlap;
    if (!Number.isInteger(parsed) || parsed < 0 || parsed >= chunkSize) {
      return { error: 'chunkOverlap must be a non-negative integer strictly less than chunkSize.' };
    }
    chunkOverlap = parsed;
  }

  const includeVectors =
    body.includeVectors === true || body.includeVectors === 'true';

  if (body.pages !== undefined) {
    if (!Array.isArray(body.pages) || body.pages.length === 0) {
      return { error: 'pages must be a non-empty array of page objects.' };
    }
    if (body.pages.length > 50) {
      return { error: 'pages cannot exceed 50 items per request.' };
    }
    for (let i = 0; i < body.pages.length; i += 1) {
      const page = body.pages[i];
      if (!page || typeof page !== 'object' || Array.isArray(page)) {
        return { error: `Page at index ${i} must be an object.` };
      }
      if (typeof page.text !== 'string' || !page.text.trim()) {
        return { error: `Page at index ${i} must include non-empty text.` };
      }
      if (page.pageNumber !== undefined && (!Number.isInteger(page.pageNumber) || page.pageNumber < 1)) {
        return { error: `Page at index ${i} pageNumber must be a positive integer.` };
      }
    }
  }

  return {
    data: {
      chunkSize,
      chunkOverlap,
      includeVectors,
      pages: body.pages,
    },
  };
}
