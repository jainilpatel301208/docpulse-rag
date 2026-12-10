import path from 'path';
import { extractText, getDocumentProxy } from 'unpdf';

export const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MIN_TEXT_LENGTH = 20;
export const MAX_TEXT_LENGTH = 100000;
export const MAX_TITLE_LENGTH = 120;

const PDF_MIME_TYPES = new Set(['application/pdf', 'application/x-pdf', 'application/octet-stream', '']);
const TEXT_MIME_TYPES = new Set([
  'text/plain',
  'text/markdown',
  'text/x-markdown',
  'application/octet-stream',
  '',
]);

export class DocumentParseError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.name = 'DocumentParseError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Normalizes extracted PDF or plain text for downstream chunking & RAG.
 * Strips BOM, control bytes, soft hyphens, and collapses noisy whitespace
 * while preserving paragraph breaks.
 *
 * @param {string} rawText
 * @returns {string}
 */
export function cleanExtractedText(rawText) {
  if (rawText === undefined || rawText === null) {
    return '';
  }

  return String(rawText)
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00A0/g, ' ')
    .replace(/\u00AD/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\t+/g, ' ')
    .split('\n')
    .map((line) => line.replace(/ {2,}/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Verifies the PDF magic signature (`%PDF-`) within the file header bytes.
 * @param {Buffer|Uint8Array} buffer
 * @returns {boolean}
 */
export function hasPdfMagicHeader(buffer) {
  if (!buffer || buffer.length < 5) {
    return false;
  }
  const head = Buffer.from(buffer.subarray(0, 1024)).toString('latin1');
  return head.includes('%PDF-');
}

/**
 * Detects binary content masquerading as UTF-8 plain text (null bytes or
 * excessive UTF-8 replacement characters).
 * @param {Buffer} buffer
 * @returns {boolean}
 */
export function isLikelyBinaryBuffer(buffer) {
  if (!buffer || buffer.length === 0) {
    return false;
  }
  if (buffer.includes(0)) {
    return true;
  }
  const decoded = buffer.toString('utf8');
  if (!decoded) {
    return false;
  }
  let replacementCount = 0;
  for (let i = 0; i < decoded.length; i += 1) {
    if (decoded.charCodeAt(i) === 0xfffd) {
      replacementCount += 1;
    }
  }
  return replacementCount > 10 || replacementCount / decoded.length > 0.05;
}

/**
 * Resolves and validates a human-readable document title.
 */
export function resolveDocumentTitle({ rawTitle, originalFilename, fallback = 'Untitled Note' } = {}) {
  if (rawTitle !== undefined && rawTitle !== null) {
    if (typeof rawTitle !== 'string') {
      throw new DocumentParseError(400, 'INVALID_TITLE', 'Document title must be a text string.');
    }
    const trimmed = rawTitle.trim();
    if (trimmed.length > MAX_TITLE_LENGTH) {
      throw new DocumentParseError(
        400,
        'TITLE_TOO_LONG',
        `Document title cannot exceed ${MAX_TITLE_LENGTH} characters.`
      );
    }
    if (trimmed.length > 0) {
      return trimmed;
    }
  }

  if (typeof originalFilename === 'string' && originalFilename.trim()) {
    const base = path.basename(originalFilename.trim(), path.extname(originalFilename.trim()));
    const normalized = base.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (normalized) {
      return normalized.slice(0, MAX_TITLE_LENGTH);
    }
  }

  return fallback;
}

function countWords(text) {
  if (!text) return 0;
  return text.split(/\s+/).filter(Boolean).length;
}

function assertTextLengthBounds(cleanedText, { underflowStatus = 400 } = {}) {
  if (!cleanedText) {
    throw new DocumentParseError(
      underflowStatus,
      'EMPTY_EXTRACTED_TEXT',
      'No readable text could be extracted from the provided input.'
    );
  }
  if (cleanedText.length < MIN_TEXT_LENGTH) {
    throw new DocumentParseError(
      underflowStatus,
      'TEXT_TOO_SHORT',
      `Extracted text must be at least ${MIN_TEXT_LENGTH} characters long.`
    );
  }
  if (cleanedText.length > MAX_TEXT_LENGTH) {
    throw new DocumentParseError(
      413,
      'TEXT_TOO_LONG',
      `Extracted text exceeds the maximum limit of ${MAX_TEXT_LENGTH.toLocaleString()} characters.`
    );
  }
}

/**
 * Extracts and cleans per-page text from a PDF buffer.
 * @param {Buffer} buffer
 */
export async function extractTextFromPdfBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new DocumentParseError(400, 'EMPTY_FILE', 'Uploaded PDF file is empty (0 bytes).');
  }
  if (!hasPdfMagicHeader(buffer)) {
    throw new DocumentParseError(
      400,
      'INVALID_PDF_HEADER',
      'File does not have a valid PDF signature (%PDF-).'
    );
  }

  let pdfProxy;
  let extracted;
  try {
    pdfProxy = await getDocumentProxy(new Uint8Array(buffer), { verbosity: 0 });
    extracted = await extractText(pdfProxy, { mergePages: false });
  } catch (error) {
    const name = error?.name || '';
    const message = error?.message || '';
    if (name === 'PasswordException' || /password/i.test(message)) {
      throw new DocumentParseError(
        422,
        'ENCRYPTED_PDF',
        'Encrypted or password-protected PDFs are not supported.'
      );
    }
    throw new DocumentParseError(
      422,
      'CORRUPTED_PDF',
      'Unable to parse PDF file. The file may be corrupted or malformed.'
    );
  } finally {
    if (pdfProxy && typeof pdfProxy.destroy === 'function') {
      await pdfProxy.destroy().catch(() => {});
    }
  }

  const rawPages = Array.isArray(extracted?.text) ? extracted.text : [];
  const pages = rawPages.map((pageText, index) => {
    const cleaned = cleanExtractedText(pageText);
    return {
      pageNumber: index + 1,
      charCount: cleaned.length,
      text: cleaned,
    };
  });

  const nonEmptyPages = pages.filter((p) => p.text.length > 0);
  if (nonEmptyPages.length === 0) {
    throw new DocumentParseError(
      422,
      'EMPTY_EXTRACTED_TEXT',
      'PDF contains no extractable text (it may be empty or a scanned image-only PDF).'
    );
  }

  const cleanedText = nonEmptyPages.map((p) => p.text).join('\n\n');
  assertTextLengthBounds(cleanedText, { underflowStatus: 422 });

  return {
    sourceType: 'pdf',
    pageCount: extracted?.totalPages || pages.length,
    pages,
    cleanedText,
  };
}

/**
 * Extracts and cleans text from a UTF-8 plain text / markdown buffer.
 * @param {Buffer} buffer
 */
export function extractTextFromPlainBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new DocumentParseError(400, 'EMPTY_FILE', 'Uploaded text file is empty (0 bytes).');
  }
  if (isLikelyBinaryBuffer(buffer)) {
    throw new DocumentParseError(
      422,
      'BINARY_FILE_NOT_TEXT',
      'File appears to contain binary or invalid UTF-8 bytes instead of plain text.'
    );
  }

  const cleanedText = cleanExtractedText(buffer.toString('utf8'));
  assertTextLengthBounds(cleanedText, { underflowStatus: 400 });

  return {
    sourceType: 'text',
    pageCount: 1,
    pages: [
      {
        pageNumber: 1,
        charCount: cleanedText.length,
        text: cleanedText,
      },
    ],
    cleanedText,
  };
}

function classifyUploadedFile(file) {
  const originalName = typeof file.originalname === 'string' ? file.originalname.trim() : '';
  const ext = path.extname(originalName).toLowerCase();
  const mimeType = typeof file.mimetype === 'string' ? file.mimetype.split(';')[0].trim().toLowerCase() : '';

  const isPdfExt = ext === '.pdf';
  const isTextExt = ext === '.txt' || ext === '.md';
  const isPdfMime = mimeType === 'application/pdf' || mimeType === 'application/x-pdf';
  const isTextMime =
    mimeType === 'text/plain' || mimeType === 'text/markdown' || mimeType === 'text/x-markdown';

  if (isPdfExt || (!ext && isPdfMime)) {
    if (!PDF_MIME_TYPES.has(mimeType)) {
      throw new DocumentParseError(
        400,
        'UNSUPPORTED_FILE_TYPE',
        `Unsupported MIME type "${mimeType}" for PDF upload.`
      );
    }
    return { kind: 'pdf', mimeType: 'application/pdf' };
  }

  if (isTextExt || (!ext && isTextMime)) {
    if (!TEXT_MIME_TYPES.has(mimeType)) {
      throw new DocumentParseError(
        400,
        'UNSUPPORTED_FILE_TYPE',
        `Unsupported MIME type "${mimeType}" for plain text upload.`
      );
    }
    return { kind: 'text', mimeType: isTextMime ? mimeType : 'text/plain' };
  }

  throw new DocumentParseError(
    400,
    'UNSUPPORTED_FILE_TYPE',
    'Unsupported file type. Please upload a .pdf, .txt, or .md file.'
  );
}

/**
 * Parses an uploaded file (Multer memoryStorage file object) and returns cleaned text.
 */
export async function parseDocumentFile(file, { title } = {}) {
  if (!file || !Buffer.isBuffer(file.buffer)) {
    throw new DocumentParseError(400, 'MISSING_FILE', 'Uploaded file payload is missing.');
  }

  const sizeBytes = Number.isFinite(file.size) ? file.size : file.buffer.length;
  if (sizeBytes === 0 || file.buffer.length === 0) {
    throw new DocumentParseError(400, 'EMPTY_FILE', 'Uploaded file is empty (0 bytes).');
  }
  if (sizeBytes > MAX_FILE_SIZE_BYTES || file.buffer.length > MAX_FILE_SIZE_BYTES) {
    throw new DocumentParseError(
      413,
      'FILE_TOO_LARGE',
      `File exceeds the maximum allowed size of ${MAX_FILE_SIZE_BYTES / (1024 * 1024)} MB.`
    );
  }

  const { kind, mimeType } = classifyUploadedFile(file);
  const resolvedTitle = resolveDocumentTitle({
    rawTitle: title,
    originalFilename: file.originalname,
    fallback: 'Untitled Document',
  });

  const extracted =
    kind === 'pdf'
      ? await extractTextFromPdfBuffer(file.buffer)
      : extractTextFromPlainBuffer(file.buffer);

  return {
    title: resolvedTitle,
    sourceType: extracted.sourceType,
    mimeType,
    filename: path.basename(file.originalname || (kind === 'pdf' ? 'document.pdf' : 'document.txt')),
    sizeBytes,
    pageCount: extracted.pageCount,
    charCount: extracted.cleanedText.length,
    wordCount: countWords(extracted.cleanedText),
    cleanedText: extracted.cleanedText,
    pages: extracted.pages,
  };
}

/**
 * Cleans and validates raw plain text submitted directly via JSON or form field.
 */
export function parsePlainTextInput({ text, title } = {}) {
  if (typeof text !== 'string') {
    throw new DocumentParseError(
      400,
      'INVALID_TEXT_INPUT',
      'Text input must be a non-empty string.'
    );
  }

  const resolvedTitle = resolveDocumentTitle({
    rawTitle: title,
    fallback: 'Untitled Note',
  });

  const cleanedText = cleanExtractedText(text);
  assertTextLengthBounds(cleanedText, { underflowStatus: 400 });

  return {
    title: resolvedTitle,
    sourceType: 'text',
    mimeType: 'text/plain',
    filename: null,
    sizeBytes: Buffer.byteLength(text, 'utf8'),
    pageCount: 1,
    charCount: cleanedText.length,
    wordCount: countWords(cleanedText),
    cleanedText,
    pages: [
      {
        pageNumber: 1,
        charCount: cleanedText.length,
        text: cleanedText,
      },
    ],
  };
}
