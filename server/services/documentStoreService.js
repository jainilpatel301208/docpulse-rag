import crypto from 'crypto';

const documents = new Map();

/**
 * Generates a compact URL-safe document identifier.
 */
export function createDocumentId() {
  return `doc_${crypto.randomBytes(6).toString('hex')}`;
}

/**
 * Formats an embedded chunk for API responses without dumping full embedding vectors by default.
 */
export function formatChunkSummary(chunk, { includeVectors = false } = {}) {
  return {
    chunkId: chunk.chunkId,
    chunkIndex: chunk.chunkIndex,
    documentId: chunk.documentId ?? null,
    pageNumber: chunk.pageNumber,
    documentTitle: chunk.documentTitle,
    charCount: chunk.charCount,
    wordCount: chunk.wordCount,
    content: chunk.content,
    embeddingDimensions: chunk.embeddingDimensions ?? (Array.isArray(chunk.embedding) ? chunk.embedding.length : 0),
    embeddingPreview: Array.isArray(chunk.embedding) ? chunk.embedding.slice(0, 6) : [],
    ...(includeVectors && Array.isArray(chunk.embedding) ? { embedding: chunk.embedding } : {}),
  };
}

function toPublicDocumentMetadata(record) {
  return {
    documentId: record.documentId,
    userId: record.userId,
    title: record.title,
    filename: record.filename,
    sourceType: record.sourceType,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    pageCount: record.pageCount,
    charCount: record.charCount,
    wordCount: record.wordCount,
    chunkCount: record.chunkCount,
    status: record.status,
    chunking: record.chunking,
    embedding: record.embedding,
    createdAt: record.createdAt,
  };
}

function matchesUserScope(record, userId) {
  if (userId === undefined || userId === null || String(userId).trim() === '') {
    return true;
  }
  return String(record.userId || '') === String(userId).trim();
}

/**
 * Saves an indexed document and its embedded chunks to the Day 22 in-memory store
 * (replaced/backed by MongoDB persistence in Day 23).
 */
export function saveDocumentRecord({
  documentId = createDocumentId(),
  userId = null,
  filename = null,
  mimeType = 'text/plain',
  sizeBytes = 0,
  pipelineResult,
}) {
  const docInfo = pipelineResult?.document || {};
  const chunks = Array.isArray(pipelineResult?.chunks)
    ? pipelineResult.chunks.map((chunk) => ({
        ...chunk,
        documentId,
        userId,
      }))
    : [];

  const record = {
    documentId,
    userId,
    title: docInfo.title || 'Untitled Document',
    filename: filename || null,
    sourceType: docInfo.sourceType || 'text',
    mimeType,
    sizeBytes: Number(sizeBytes) || docInfo.charCount || 0,
    pageCount: docInfo.pageCount || 1,
    charCount: docInfo.charCount || 0,
    wordCount: docInfo.wordCount || 0,
    chunkCount: chunks.length,
    status: 'indexed',
    chunking: pipelineResult?.chunking || { chunkSize: 600, chunkOverlap: 100, totalChunks: chunks.length },
    embedding: pipelineResult?.embedding || null,
    chunks,
    createdAt: new Date().toISOString(),
  };

  documents.set(documentId, record);
  return {
    document: toPublicDocumentMetadata(record),
    chunks: record.chunks,
  };
}

/**
 * Lists indexed documents with optional search and pagination.
 */
export function listDocuments({ userId = null, search = '', page = 1, limit = 10 } = {}) {
  const normalizedSearch = typeof search === 'string' ? search.trim().toLowerCase() : '';
  const all = Array.from(documents.values())
    .filter((record) => matchesUserScope(record, userId))
    .filter((record) => {
      if (!normalizedSearch) return true;
      return (
        record.title.toLowerCase().includes(normalizedSearch) ||
        (record.filename && record.filename.toLowerCase().includes(normalizedSearch)) ||
        record.sourceType.toLowerCase().includes(normalizedSearch)
      );
    })
    .reverse();

  const totalDocuments = all.length;
  const totalPages = Math.ceil(totalDocuments / limit) || 1;
  const skip = (page - 1) * limit;
  const items = all.slice(skip, skip + limit).map(toPublicDocumentMetadata);

  return {
    documents: items,
    count: items.length,
    pagination: {
      page,
      limit,
      totalDocuments,
      totalPages,
      hasMore: page < totalPages,
    },
  };
}

/**
 * Retrieves a single indexed document record by ID (with optional user isolation).
 */
export function getDocumentRecord(documentId, { userId = null, includeVectors = false } = {}) {
  const record = documents.get(String(documentId || '').trim());
  if (!record || !matchesUserScope(record, userId)) {
    return null;
  }
  return {
    document: toPublicDocumentMetadata(record),
    chunks: record.chunks.map((chunk) => formatChunkSummary(chunk, { includeVectors })),
  };
}

/**
 * Deletes a single indexed document record by ID.
 */
export function deleteDocumentRecord(documentId, { userId = null } = {}) {
  const id = String(documentId || '').trim();
  const record = documents.get(id);
  if (!record || !matchesUserScope(record, userId)) {
    return null;
  }
  documents.delete(id);
  return toPublicDocumentMetadata(record);
}

/**
 * Collects embedded chunks from the document store for RAG retrieval.
 * Reports missing document IDs when explicit `documentIds` are requested.
 */
export function getIndexedChunksForQuery({ documentIds = null, userId = null } = {}) {
  const scopedRecords = Array.from(documents.values()).filter((record) =>
    matchesUserScope(record, userId)
  );

  if (Array.isArray(documentIds) && documentIds.length > 0) {
    const matchedRecords = [];
    const missingDocumentIds = [];
    for (const id of documentIds) {
      const rec = documents.get(id);
      if (!rec || !matchesUserScope(rec, userId)) {
        missingDocumentIds.push(id);
      } else {
        matchedRecords.push(rec);
      }
    }

    return {
      chunks: matchedRecords.flatMap((rec) => rec.chunks),
      matchedDocumentIds: matchedRecords.map((rec) => rec.documentId),
      missingDocumentIds,
      indexedDocumentCount: scopedRecords.length,
    };
  }

  return {
    chunks: scopedRecords.flatMap((rec) => rec.chunks),
    matchedDocumentIds: scopedRecords.map((rec) => rec.documentId),
    missingDocumentIds: [],
    indexedDocumentCount: scopedRecords.length,
  };
}

/**
 * Clears all records from the in-memory store (used by automated tests).
 */
export function clearDocumentStore() {
  documents.clear();
}
