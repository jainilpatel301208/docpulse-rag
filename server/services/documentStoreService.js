import crypto from 'crypto';
import { isDatabaseConnected } from '../config/db.js';
import Document from '../models/Document.js';
import Chunk from '../models/Chunk.js';
import { escapeRegex } from '../utils/validation.js';

const memoryDocuments = new Map();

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
  const embedding = Array.isArray(chunk.embedding) ? chunk.embedding : [];
  return {
    chunkId: chunk.chunkId,
    chunkIndex: chunk.chunkIndex,
    documentId: chunk.documentId ?? null,
    pageNumber: chunk.pageNumber,
    documentTitle: chunk.documentTitle,
    charCount: chunk.charCount,
    wordCount: chunk.wordCount,
    content: chunk.content,
    embeddingDimensions: chunk.embeddingDimensions ?? embedding.length,
    embeddingPreview: embedding.slice(0, 6),
    ...(includeVectors && embedding.length > 0 ? { embedding } : {}),
  };
}

function normalizeUserId(userId) {
  if (userId === undefined || userId === null) return null;
  const str = String(userId).trim();
  return str || null;
}

function toPublicDocumentMetadata(record) {
  const createdAt =
    record.createdAt instanceof Date
      ? record.createdAt.toISOString()
      : record.createdAt || new Date().toISOString();

  return {
    documentId: record.documentId,
    userId: record.userId ? String(record.userId) : null,
    title: record.title,
    filename: record.filename ?? null,
    sourceType: record.sourceType || 'text',
    mimeType: record.mimeType || 'text/plain',
    sizeBytes: record.sizeBytes ?? 0,
    pageCount: record.pageCount ?? 1,
    charCount: record.charCount ?? 0,
    wordCount: record.wordCount ?? 0,
    chunkCount: record.chunkCount ?? 0,
    status: record.status || 'indexed',
    chunking: record.chunking || null,
    embedding: record.embedding || null,
    createdAt,
  };
}

function matchesUserScope(record, userId) {
  const scoped = normalizeUserId(userId);
  if (!scoped) return false;
  return String(record.userId || '') === scoped;
}

function buildDocumentPayload({
  documentId,
  userId,
  filename,
  mimeType,
  sizeBytes,
  pipelineResult,
}) {
  const docInfo = pipelineResult?.document || {};
  const rawChunks = Array.isArray(pipelineResult?.chunks) ? pipelineResult.chunks : [];
  const normalizedUserId = normalizeUserId(userId);

  const documentData = {
    documentId,
    userId: normalizedUserId,
    title: docInfo.title || 'Untitled Document',
    filename: filename || null,
    sourceType: docInfo.sourceType || 'text',
    mimeType: mimeType || 'text/plain',
    sizeBytes: Number(sizeBytes) || docInfo.charCount || 0,
    pageCount: docInfo.pageCount || 1,
    charCount: docInfo.charCount || 0,
    wordCount: docInfo.wordCount || 0,
    chunkCount: rawChunks.length,
    status: 'indexed',
    chunking: pipelineResult?.chunking || {
      chunkSize: 600,
      chunkOverlap: 100,
      totalChunks: rawChunks.length,
    },
    embedding: pipelineResult?.embedding || null,
  };

  const chunkDocs = rawChunks.map((chunk) => ({
    chunkId: chunk.chunkId,
    documentId,
    userId: normalizedUserId,
    documentTitle: chunk.documentTitle || documentData.title,
    pageNumber: chunk.pageNumber || 1,
    chunkIndex: chunk.chunkIndex ?? 0,
    charCount: chunk.charCount || chunk.content?.length || 0,
    wordCount: chunk.wordCount || 0,
    content: chunk.content,
    embedding: Array.isArray(chunk.embedding) ? chunk.embedding : [],
    embeddingDimensions:
      chunk.embeddingDimensions ?? (Array.isArray(chunk.embedding) ? chunk.embedding.length : 0),
  }));

  return { documentData, chunkDocs };
}

/**
 * Saves an indexed document and its embedded chunks to MongoDB (when connected)
 * or the in-memory fallback store, always scoped to the authenticated user.
 */
export async function saveDocumentRecord({
  documentId = createDocumentId(),
  userId,
  filename = null,
  mimeType = 'text/plain',
  sizeBytes = 0,
  pipelineResult,
}) {
  const { documentData, chunkDocs } = buildDocumentPayload({
    documentId,
    userId,
    filename,
    mimeType,
    sizeBytes,
    pipelineResult,
  });

  if (isDatabaseConnected()) {
    const createdDoc = await Document.create(documentData);
    if (chunkDocs.length > 0) {
      await Chunk.insertMany(
        chunkDocs.map((chunk) => ({
          ...chunk,
          documentRef: createdDoc._id || null,
        }))
      );
    }

    return {
      document: toPublicDocumentMetadata(createdDoc),
      chunks: chunkDocs,
    };
  }

  const record = {
    ...documentData,
    chunks: chunkDocs,
    createdAt: new Date().toISOString(),
  };

  memoryDocuments.set(documentId, record);
  return {
    document: toPublicDocumentMetadata(record),
    chunks: record.chunks,
  };
}

/**
 * Lists indexed documents owned by `userId` with optional search and pagination.
 */
export async function listDocuments({ userId, search = '', page = 1, limit = 10 } = {}) {
  const scopedUserId = normalizeUserId(userId);
  const normalizedSearch = typeof search === 'string' ? search.trim() : '';

  if (isDatabaseConnected()) {
    const filter = { userId: scopedUserId };
    if (normalizedSearch) {
      const pattern = new RegExp(escapeRegex(normalizedSearch), 'i');
      filter.$or = [{ title: pattern }, { filename: pattern }, { sourceType: pattern }];
    }

    const totalDocuments = await Document.countDocuments(filter);
    const totalPages = Math.ceil(totalDocuments / limit) || 1;
    const skip = (page - 1) * limit;

    const docs = await Document.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit);

    const items = docs.map(toPublicDocumentMetadata);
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

  const lowerSearch = normalizedSearch.toLowerCase();
  const all = Array.from(memoryDocuments.values())
    .filter((record) => matchesUserScope(record, scopedUserId))
    .filter((record) => {
      if (!lowerSearch) return true;
      return (
        record.title.toLowerCase().includes(lowerSearch) ||
        (record.filename && record.filename.toLowerCase().includes(lowerSearch)) ||
        record.sourceType.toLowerCase().includes(lowerSearch)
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
 * Retrieves a single indexed document and its chunks by ID, strictly scoped to `userId`.
 */
export async function getDocumentRecord(documentId, { userId, includeVectors = false } = {}) {
  const cleanId = String(documentId || '').trim();
  const scopedUserId = normalizeUserId(userId);

  if (isDatabaseConnected()) {
    const doc = await Document.findOne({ documentId: cleanId, userId: scopedUserId });
    if (!doc) return null;

    const chunks = await Chunk.find({ documentId: cleanId, userId: scopedUserId }).sort({
      chunkIndex: 1,
    });

    return {
      document: toPublicDocumentMetadata(doc),
      chunks: chunks.map((chunk) => formatChunkSummary(chunk, { includeVectors })),
    };
  }

  const record = memoryDocuments.get(cleanId);
  if (!record || !matchesUserScope(record, scopedUserId)) {
    return null;
  }
  return {
    document: toPublicDocumentMetadata(record),
    chunks: record.chunks.map((chunk) => formatChunkSummary(chunk, { includeVectors })),
  };
}

/**
 * Deletes a single indexed document and its chunks by ID, strictly scoped to `userId`.
 */
export async function deleteDocumentRecord(documentId, { userId } = {}) {
  const cleanId = String(documentId || '').trim();
  const scopedUserId = normalizeUserId(userId);

  if (isDatabaseConnected()) {
    const doc = await Document.findOne({ documentId: cleanId, userId: scopedUserId });
    if (!doc) return null;

    const summary = toPublicDocumentMetadata(doc);
    await Chunk.deleteMany({ documentId: cleanId, userId: scopedUserId });
    await Document.deleteOne({ documentId: cleanId, userId: scopedUserId });
    return summary;
  }

  const record = memoryDocuments.get(cleanId);
  if (!record || !matchesUserScope(record, scopedUserId)) {
    return null;
  }
  memoryDocuments.delete(cleanId);
  return toPublicDocumentMetadata(record);
}

/**
 * Collects embedded chunks owned by `userId` for RAG retrieval.
 * Reports missing or unauthorized document IDs when explicit `documentIds` are requested.
 */
export async function getIndexedChunksForQuery({ documentIds = null, userId } = {}) {
  const scopedUserId = normalizeUserId(userId);
  const uniqueDocumentIds = Array.isArray(documentIds)
    ? [...new Set(documentIds.map((id) => String(id || '').trim()).filter(Boolean))]
    : null;

  if (isDatabaseConnected()) {
    const userDocs = await Document.find({ userId: scopedUserId }).sort({ createdAt: 1 });
    const docMap = new Map(userDocs.map((doc) => [doc.documentId, doc]));

    if (Array.isArray(uniqueDocumentIds) && uniqueDocumentIds.length > 0) {
      const matchedDocumentIds = [];
      const missingDocumentIds = [];
      for (const id of uniqueDocumentIds) {
        if (docMap.has(id)) {
          matchedDocumentIds.push(id);
        } else {
          missingDocumentIds.push(id);
        }
      }

      const chunks =
        matchedDocumentIds.length > 0
          ? await Chunk.find({
              userId: scopedUserId,
              documentId: { $in: matchedDocumentIds },
            }).sort({ chunkIndex: 1 })
          : [];

      return {
        chunks,
        matchedDocumentIds,
        missingDocumentIds,
        indexedDocumentCount: userDocs.length,
      };
    }

    const allIds = userDocs.map((doc) => doc.documentId);
    const chunks =
      allIds.length > 0
        ? await Chunk.find({ userId: scopedUserId }).sort({ chunkIndex: 1 })
        : [];

    return {
      chunks,
      matchedDocumentIds: allIds,
      missingDocumentIds: [],
      indexedDocumentCount: userDocs.length,
    };
  }

  const scopedRecords = Array.from(memoryDocuments.values()).filter((record) =>
    matchesUserScope(record, scopedUserId)
  );

  if (Array.isArray(uniqueDocumentIds) && uniqueDocumentIds.length > 0) {
    const matchedRecords = [];
    const missingDocumentIds = [];
    for (const id of uniqueDocumentIds) {
      const rec = memoryDocuments.get(id);
      if (!rec || !matchesUserScope(rec, scopedUserId)) {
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
 * Clears all records from the in-memory fallback store (used by automated tests).
 */
export function clearDocumentStore() {
  memoryDocuments.clear();
}
