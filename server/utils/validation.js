import { evaluateQuestionGuardrail } from './inputGuardrail.js';
import { getCostControlConfig } from '../config/env.js';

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

  const { maxInlineTextChars } = getCostControlConfig();
  if (body.text !== undefined) {
    if (typeof body.text !== 'string') {
      return { error: 'text must be a string.' };
    }
    if (body.text.length > maxInlineTextChars) {
      return {
        error: `text cannot exceed ${maxInlineTextChars.toLocaleString()} characters.`,
        code: 'INPUT_TOO_LARGE',
        statusCode: 413,
      };
    }
  }

  if (body.pages !== undefined) {
    if (!Array.isArray(body.pages) || body.pages.length === 0) {
      return { error: 'pages must be a non-empty array of page objects.' };
    }
    if (body.pages.length > 50) {
      return { error: 'pages cannot exceed 50 items per request.' };
    }
    let totalPageChars = 0;
    for (let i = 0; i < body.pages.length; i += 1) {
      const page = body.pages[i];
      if (!page || typeof page !== 'object' || Array.isArray(page)) {
        return { error: `Page at index ${i} must be an object.` };
      }
      if (typeof page.text !== 'string' || !page.text.trim()) {
        return { error: `Page at index ${i} must include non-empty text.` };
      }
      totalPageChars += page.text.length;
      if (totalPageChars > maxInlineTextChars) {
        return {
          error: `Combined pages text cannot exceed ${maxInlineTextChars.toLocaleString()} characters.`,
          code: 'INPUT_TOO_LARGE',
          statusCode: 413,
        };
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

function parseOptionalNumber(rawValue) {
  if (rawValue === undefined || rawValue === '') return undefined;
  return typeof rawValue === 'string' ? Number(rawValue) : rawValue;
}

/**
 * Validates JSON or multipart/form-data parameters for the Day 21 full RAG pipeline endpoint.
 */
export function validateRagPipelineInput(body = {}) {
  const part1 = validatePipelinePart1Options(body);
  if (part1.error) {
    return {
      error: part1.error,
      ...(part1.code ? { code: part1.code } : {}),
      ...(part1.statusCode ? { statusCode: part1.statusCode } : {}),
    };
  }

  const { maxInlineTextChars, maxCompletionTokens } = getCostControlConfig();

  const questionGuard = evaluateQuestionGuardrail(body.question);
  if (!questionGuard.allowed) {
    return {
      error: questionGuard.error,
      code: questionGuard.code,
    };
  }
  const cleanQuestion = questionGuard.question;

  let topK = 4;
  const parsedTopK = parseOptionalNumber(body.topK);
  if (parsedTopK !== undefined) {
    if (!Number.isInteger(parsedTopK) || parsedTopK < 1 || parsedTopK > 20) {
      return { error: 'topK must be an integer between 1 and 20.' };
    }
    topK = parsedTopK;
  }

  let minSimilarity = 0.2;
  const parsedMinSim = parseOptionalNumber(body.minSimilarity);
  if (parsedMinSim !== undefined) {
    if (typeof parsedMinSim !== 'number' || !Number.isFinite(parsedMinSim) || parsedMinSim < -1 || parsedMinSim > 1) {
      return { error: 'minSimilarity must be a finite number between -1 and 1.' };
    }
    minSimilarity = parsedMinSim;
  }

  let maxTokens = Math.min(400, maxCompletionTokens);
  const parsedMaxTokens = parseOptionalNumber(body.maxTokens);
  if (parsedMaxTokens !== undefined) {
    if (!Number.isInteger(parsedMaxTokens) || parsedMaxTokens < 50 || parsedMaxTokens > maxCompletionTokens) {
      return {
        error: `maxTokens must be an integer between 50 and ${maxCompletionTokens}.`,
        code: 'TOKEN_LIMIT_EXCEEDED',
      };
    }
    maxTokens = parsedMaxTokens;
  }

  let temperature = 0.1;
  const parsedTemp = parseOptionalNumber(body.temperature);
  if (parsedTemp !== undefined) {
    if (typeof parsedTemp !== 'number' || !Number.isFinite(parsedTemp) || parsedTemp < 0 || parsedTemp > 1) {
      return { error: 'temperature must be a finite number between 0 and 1.' };
    }
    temperature = parsedTemp;
  }

  let documentIds = null;
  if (body.documentIds !== undefined) {
    if (!Array.isArray(body.documentIds) || body.documentIds.length > 20) {
      return { error: 'documentIds must be an array of at most 20 identifiers.' };
    }
    documentIds = body.documentIds
      .map((id) => (typeof id === 'string' ? id.trim() : String(id ?? '').trim()))
      .filter(Boolean);
  }

  if (body.documents !== undefined) {
    if (!Array.isArray(body.documents) || body.documents.length === 0 || body.documents.length > 10) {
      return { error: 'documents must be a non-empty array of at most 10 document objects.' };
    }
    let totalDocsChars = 0;
    for (let i = 0; i < body.documents.length; i += 1) {
      const doc = body.documents[i];
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
        return { error: `Document at index ${i} must be an object.` };
      }
      const hasDocText = typeof doc.text === 'string' && doc.text.trim().length > 0;
      const hasDocPages = Array.isArray(doc.pages) && doc.pages.length > 0;
      if (!hasDocText && !hasDocPages) {
        return { error: `Document at index ${i} must include non-empty "text" or "pages".` };
      }
      if (hasDocText) {
        totalDocsChars += doc.text.length;
      }
      if (hasDocPages) {
        for (const p of doc.pages) {
          if (typeof p?.text === 'string') {
            totalDocsChars += p.text.length;
          }
        }
      }
      if (totalDocsChars > maxInlineTextChars) {
        return {
          error: `Combined documents text cannot exceed ${maxInlineTextChars.toLocaleString()} characters.`,
          code: 'INPUT_TOO_LARGE',
          statusCode: 413,
        };
      }
    }
  }

  if (body.chunks !== undefined) {
    if (!Array.isArray(body.chunks) || body.chunks.length === 0 || body.chunks.length > 100) {
      return { error: 'chunks must be a non-empty array of at most 100 embedded chunk objects.' };
    }
    for (let i = 0; i < body.chunks.length; i += 1) {
      const chunk = body.chunks[i];
      if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk)) {
        return { error: `Chunk at index ${i} must be an object.` };
      }
      if (typeof chunk.content !== 'string' || !chunk.content.trim()) {
        return { error: `Chunk at index ${i} must include non-empty content.` };
      }
      if (
        !Array.isArray(chunk.embedding) ||
        chunk.embedding.length === 0 ||
        chunk.embedding.some((val) => typeof val !== 'number' || !Number.isFinite(val))
      ) {
        return { error: `Chunk at index ${i} must include a non-empty numeric embedding array.` };
      }
      if (chunk.pageNumber !== undefined && (!Number.isInteger(chunk.pageNumber) || chunk.pageNumber < 1)) {
        return { error: `Chunk at index ${i} pageNumber must be a positive integer.` };
      }
    }
  }

  return {
    data: {
      question: cleanQuestion,
      topK,
      minSimilarity,
      maxTokens,
      temperature,
      documentIds,
      chunkSize: part1.data.chunkSize,
      chunkOverlap: part1.data.chunkOverlap,
      pages: part1.data.pages,
      documents: body.documents,
      chunks: body.chunks,
    },
  };
}

const DOCUMENT_ID_PATTERN = /^[a-zA-Z0-9_-]{3,80}$/;
const SESSION_ID_PATTERN = /^[a-zA-Z0-9_-]{3,100}$/;
const USERNAME_REGEX = /^[a-zA-Z0-9_]+$/;
const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

/**
 * Escapes special RegExp characters for safe MongoDB $regex searches.
 */
export function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Validates signup payload (reused from Track A auth pattern).
 */
export function validateSignupInput(body) {
  const { username, email, password } = body || {};

  if (username === undefined || email === undefined || password === undefined) {
    return {
      error: 'Please provide all required fields: username, email, and password.',
    };
  }

  if (
    typeof username !== 'string' ||
    typeof email !== 'string' ||
    typeof password !== 'string'
  ) {
    return {
      error: 'Username, email, and password must be text strings.',
    };
  }

  const trimmedUsername = username.trim().toLowerCase();
  if (trimmedUsername.length < 3) {
    return { error: 'Username must be at least 3 characters long.' };
  }
  if (trimmedUsername.length > 30) {
    return { error: 'Username cannot exceed 30 characters.' };
  }
  if (!USERNAME_REGEX.test(trimmedUsername)) {
    return { error: 'Username can only contain alphanumeric characters and underscores.' };
  }

  const trimmedEmail = email.trim().toLowerCase();
  if (trimmedEmail.length > 254 || !EMAIL_REGEX.test(trimmedEmail)) {
    return { error: 'Please provide a valid email address.' };
  }

  if (!password.trim()) {
    return { error: 'Password cannot be empty or whitespace only.' };
  }
  if (password.length < 6) {
    return { error: 'Password must be at least 6 characters long.' };
  }
  if (password.length > 128) {
    return { error: 'Password cannot exceed 128 characters.' };
  }

  return {
    data: {
      username: trimmedUsername,
      email: trimmedEmail,
      password,
    },
  };
}

/**
 * Validates login payload supporting email or username (reused from Track A auth pattern).
 */
export function validateLoginInput(body) {
  const { email, username, password } = body || {};
  const identifier = email !== undefined ? email : username;

  if (identifier === undefined || password === undefined) {
    return { error: 'Please provide email/username and password.' };
  }

  if (typeof identifier !== 'string' || typeof password !== 'string') {
    return { error: 'Email/username and password must be text strings.' };
  }

  const trimmedIdentifier = identifier.trim().toLowerCase();
  if (!trimmedIdentifier || !password) {
    return { error: 'Please provide email/username and password.' };
  }

  return {
    data: {
      identifier: trimmedIdentifier,
      password,
    },
  };
}

function validateIdToken(rawId, label, pattern) {
  if (typeof rawId !== 'string' || !rawId.trim()) {
    return { error: `${label} is required.` };
  }
  const cleanId = rawId.trim();
  if (!pattern.test(cleanId)) {
    return { error: `Invalid ${label} format.` };
  }
  return { data: cleanId };
}

/**
 * Validates a document ID route parameter.
 */
export function validateDocumentIdParam(rawId) {
  return validateIdToken(rawId, 'document ID', DOCUMENT_ID_PATTERN);
}

/**
 * Validates a chat session ID route parameter.
 */
export function validateSessionIdParam(rawId) {
  return validateIdToken(rawId, 'session ID', SESSION_ID_PATTERN);
}

/**
 * Validates pagination and search query parameters for list endpoints.
 */
function validatePaginatedSearchQuery(query = {}) {
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 120) : '';

  let page = 1;
  if (query.page !== undefined && query.page !== '') {
    const parsedPage = Number(query.page);
    if (!Number.isInteger(parsedPage) || parsedPage < 1) {
      return { error: 'page must be a positive integer.' };
    }
    page = parsedPage;
  }

  let limit = 10;
  if (query.limit !== undefined && query.limit !== '') {
    const parsedLimit = Number(query.limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 50) {
      return { error: 'limit must be an integer between 1 and 50.' };
    }
    limit = parsedLimit;
  }

  return {
    data: {
      search,
      page,
      limit,
    },
  };
}

/**
 * Validates pagination and search query parameters for GET /api/documents.
 */
export function validateDocumentListQuery(query = {}) {
  return validatePaginatedSearchQuery(query);
}

/**
 * Validates pagination and search query parameters for GET /api/chat/history.
 */
export function validateHistoryListQuery(query = {}) {
  return validatePaginatedSearchQuery(query);
}

/**
 * Validates parameters for POST /api/chat/ask (indexed library or inline context).
 */
export function validateChatAskInput(body = {}, { hasFile = false } = {}) {
  const rag = validateRagPipelineInput(body);
  if (rag.error) {
    return {
      error: rag.error,
      ...(rag.code ? { code: rag.code } : {}),
      ...(rag.statusCode ? { statusCode: rag.statusCode } : {}),
    };
  }

  if (body.documentIds !== undefined) {
    if (!Array.isArray(body.documentIds) || body.documentIds.length === 0) {
      return { error: 'documentIds must be a non-empty array of document identifiers when provided.' };
    }
    const uniqueIds = [];
    const seenIds = new Set();
    for (let i = 0; i < body.documentIds.length; i += 1) {
      const idCheck = validateDocumentIdParam(body.documentIds[i]);
      if (idCheck.error) {
        return { error: `documentIds[${i}]: ${idCheck.error}` };
      }
      if (!seenIds.has(idCheck.data)) {
        seenIds.add(idCheck.data);
        uniqueIds.push(idCheck.data);
      }
    }
    rag.data.documentIds = uniqueIds;
  }

  let sessionId = null;
  if (body.sessionId !== undefined && body.sessionId !== null && body.sessionId !== '') {
    const sessionCheck = validateSessionIdParam(body.sessionId);
    if (sessionCheck.error) {
      return { error: sessionCheck.error };
    }
    sessionId = sessionCheck.data;
  }

  const hasText = body.text !== undefined;
  const hasPages = Array.isArray(rag.data.pages);
  const hasDocuments = Array.isArray(rag.data.documents);
  const hasChunks = Array.isArray(rag.data.chunks);
  const inlineSourceCount = [hasFile, hasText, hasPages, hasDocuments, hasChunks].filter(Boolean).length;

  if (inlineSourceCount > 1) {
    return {
      error: 'Provide only one inline document source: uploaded file, "text", "pages", "documents", or "chunks".',
    };
  }

  if (inlineSourceCount > 0 && rag.data.documentIds && rag.data.documentIds.length > 0) {
    return {
      error: 'Provide either "documentIds" (to query indexed documents) or an inline document source, not both.',
    };
  }

  return {
    data: {
      ...rag.data,
      sessionId,
      hasInlineSource: inlineSourceCount === 1,
    },
  };
}
