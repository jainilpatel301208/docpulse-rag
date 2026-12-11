import { cleanExtractedText } from './documentParserService.js';

export const DEFAULT_CHUNK_SIZE = 600;
export const DEFAULT_CHUNK_OVERLAP = 100;
export const MIN_CHUNK_SIZE = 100;
export const MAX_CHUNK_SIZE = 2000;
export const MAX_CHUNKS_PER_DOCUMENT = 500;

export class ChunkingError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.name = 'ChunkingError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function countWords(text) {
  if (!text) return 0;
  return text.split(/\s+/).filter(Boolean).length;
}

/**
 * Validates chunking window bounds and overlap constraints.
 */
export function resolveChunkingOptions({
  chunkSize = DEFAULT_CHUNK_SIZE,
  chunkOverlap = DEFAULT_CHUNK_OVERLAP,
} = {}) {
  if (!Number.isInteger(chunkSize) || chunkSize < MIN_CHUNK_SIZE || chunkSize > MAX_CHUNK_SIZE) {
    throw new ChunkingError(
      400,
      'INVALID_CHUNK_SIZE',
      `chunkSize must be an integer between ${MIN_CHUNK_SIZE} and ${MAX_CHUNK_SIZE}.`
    );
  }

  if (!Number.isInteger(chunkOverlap) || chunkOverlap < 0 || chunkOverlap >= chunkSize) {
    throw new ChunkingError(
      400,
      'INVALID_CHUNK_OVERLAP',
      'chunkOverlap must be a non-negative integer strictly less than chunkSize.'
    );
  }

  return { chunkSize, chunkOverlap };
}

/**
 * Finds a natural split point (paragraph, newline, sentence, or space) inside the
 * second half of the candidate window so words/sentences are preserved when possible.
 */
function findNaturalSplitIndex(text, start, maxEnd) {
  if (maxEnd >= text.length) {
    return text.length;
  }

  const windowLength = maxEnd - start;
  const searchFloor = start + Math.floor(windowLength * 0.5);

  const paragraphBreak = text.lastIndexOf('\n\n', maxEnd);
  if (paragraphBreak > searchFloor) {
    return paragraphBreak;
  }

  const lineBreak = text.lastIndexOf('\n', maxEnd);
  if (lineBreak > searchFloor) {
    return lineBreak;
  }

  for (let i = maxEnd; i > searchFloor; i -= 1) {
    const ch = text[i - 1];
    const next = text[i];
    if ((ch === '.' || ch === '?' || ch === '!') && (!next || /\s/.test(next))) {
      return i;
    }
  }

  const spaceBreak = text.lastIndexOf(' ', maxEnd);
  if (spaceBreak > searchFloor) {
    return spaceBreak;
  }

  return maxEnd;
}

/**
 * Splits a single cleaned text block into overlapping segments with exact character offsets.
 */
export function splitTextIntoChunks(text, options = {}) {
  const { chunkSize, chunkOverlap } = resolveChunkingOptions(options);
  const cleaned = cleanExtractedText(text);
  if (!cleaned) {
    return [];
  }

  const segments = [];
  let start = 0;

  while (start < cleaned.length) {
    while (start < cleaned.length && /\s/.test(cleaned[start])) {
      start += 1;
    }
    if (start >= cleaned.length) {
      break;
    }

    const maxEnd = Math.min(start + chunkSize, cleaned.length);
    const end = findNaturalSplitIndex(cleaned, start, maxEnd);
    const slice = cleaned.slice(start, end).trim();

    if (slice.length > 0) {
      segments.push({
        content: slice,
        charStart: start,
        charEnd: end,
        charCount: slice.length,
        wordCount: countWords(slice),
      });
    }

    if (end >= cleaned.length) {
      break;
    }

    // Guarantee forward progress even if natural break landed close to start,
    // and snap to the next word boundary so overlap chunks don't start mid-word.
    let nextStart = Math.max(end - chunkOverlap, start + 1);
    if (nextStart > start && nextStart < end && !/\s/.test(cleaned[nextStart - 1])) {
      const nextSpace = cleaned.indexOf(' ', nextStart);
      if (nextSpace !== -1 && nextSpace + 1 < end) {
        nextStart = nextSpace + 1;
      }
    }
    start = nextStart;
  }

  return segments;
}

/**
 * Chunks multi-page document output (from documentParserService) or raw cleaned text
 * into page-indexed, overlapping chunks ready for embedding and vector storage.
 */
export function chunkDocumentPages({
  pages,
  cleanedText,
  documentTitle = 'Untitled Document',
  documentId = null,
  userId = null,
  chunkSize = DEFAULT_CHUNK_SIZE,
  chunkOverlap = DEFAULT_CHUNK_OVERLAP,
} = {}) {
  const resolved = resolveChunkingOptions({ chunkSize, chunkOverlap });
  const normalizedTitle =
    typeof documentTitle === 'string' && documentTitle.trim()
      ? documentTitle.trim()
      : 'Untitled Document';

  let normalizedPages = [];
  if (Array.isArray(pages) && pages.length > 0) {
    normalizedPages = pages
      .map((page, index) => {
        const pageNumber =
          Number.isInteger(page?.pageNumber) && page.pageNumber >= 1 ? page.pageNumber : index + 1;
        const text = cleanExtractedText(page?.text ?? page?.content ?? '');
        return { pageNumber, text };
      })
      .filter((page) => page.text.length > 0);
  } else if (typeof cleanedText === 'string' && cleanExtractedText(cleanedText)) {
    normalizedPages = [{ pageNumber: 1, text: cleanExtractedText(cleanedText) }];
  }

  if (normalizedPages.length === 0) {
    throw new ChunkingError(
      400,
      'EMPTY_DOCUMENT_TEXT',
      'Cannot chunk an empty document. Provide non-empty pages or cleanedText.'
    );
  }

  const chunks = [];
  for (const page of normalizedPages) {
    const pageSegments = splitTextIntoChunks(page.text, resolved);
    for (const segment of pageSegments) {
      if (chunks.length >= MAX_CHUNKS_PER_DOCUMENT) {
        throw new ChunkingError(
          413,
          'TOO_MANY_CHUNKS',
          `Document exceeds the maximum limit of ${MAX_CHUNKS_PER_DOCUMENT} chunks.`
        );
      }

      const chunkIndex = chunks.length;
      chunks.push({
        chunkId: `C${chunkIndex + 1}`,
        chunkIndex,
        documentId,
        userId,
        documentTitle: normalizedTitle,
        pageNumber: page.pageNumber,
        content: segment.content,
        charStart: segment.charStart,
        charEnd: segment.charEnd,
        charCount: segment.charCount,
        wordCount: segment.wordCount,
      });
    }
  }

  return {
    documentTitle: normalizedTitle,
    chunkSize: resolved.chunkSize,
    chunkOverlap: resolved.chunkOverlap,
    pageCount: normalizedPages.length,
    totalChunks: chunks.length,
    chunks,
  };
}
