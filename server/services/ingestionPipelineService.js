import {
  chunkDocumentPages,
  DEFAULT_CHUNK_OVERLAP,
  DEFAULT_CHUNK_SIZE,
} from './chunkingService.js';
import { parsePlainTextInput } from './documentParserService.js';
import { embedChunks } from './embeddingService.js';

/**
 * Executes Part 1 of the DocPulse RAG AI pipeline:
 *   Parsed document (pages or text) -> overlapping page-tagged chunks -> vector embeddings.
 *
 * Accepts an optional `embedChunksFn` override for deterministic `--mock` sample runs and tests.
 */
export async function runChunkAndEmbedPipeline(
  {
    parsedDocument,
    text,
    title,
    pages,
    documentId = null,
    userId = null,
    chunkSize = DEFAULT_CHUNK_SIZE,
    chunkOverlap = DEFAULT_CHUNK_OVERLAP,
    embeddingModel,
    batchSize,
  } = {},
  runtimeOptions = {}
) {
  let resolvedDoc = parsedDocument;
  if (!resolvedDoc) {
    if (Array.isArray(pages) && pages.length > 0) {
      resolvedDoc = {
        title: typeof title === 'string' && title.trim() ? title.trim() : 'Untitled Document',
        sourceType: 'pages',
        pageCount: pages.length,
        pages,
      };
    } else {
      resolvedDoc = parsePlainTextInput({ text, title });
    }
  }

  const chunked = chunkDocumentPages({
    pages: resolvedDoc.pages,
    cleanedText: resolvedDoc.cleanedText,
    documentTitle: resolvedDoc.title || title || 'Untitled Document',
    documentId,
    userId,
    chunkSize,
    chunkOverlap,
  });

  const embedder = typeof runtimeOptions.embedChunksFn === 'function' ? runtimeOptions.embedChunksFn : embedChunks;
  const embedded = await embedder(
    chunked.chunks,
    { model: embeddingModel, batchSize },
    runtimeOptions
  );

  return {
    document: {
      title: chunked.documentTitle,
      sourceType: resolvedDoc.sourceType || 'text',
      pageCount: resolvedDoc.pageCount || chunked.pageCount,
      charCount: resolvedDoc.charCount ?? chunked.chunks.reduce((sum, c) => sum + c.charCount, 0),
      wordCount: resolvedDoc.wordCount ?? chunked.chunks.reduce((sum, c) => sum + c.wordCount, 0),
      chunkCount: chunked.totalChunks,
    },
    chunking: {
      chunkSize: chunked.chunkSize,
      chunkOverlap: chunked.chunkOverlap,
      totalChunks: chunked.totalChunks,
    },
    embedding: embedded.stats,
    chunks: embedded.chunks,
  };
}
