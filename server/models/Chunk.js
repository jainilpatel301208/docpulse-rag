import mongoose from 'mongoose';

const chunkSchema = new mongoose.Schema(
  {
    chunkId: {
      type: String,
      required: true,
      trim: true,
    },
    documentId: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    documentRef: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Document',
      default: null,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    documentTitle: {
      type: String,
      default: '',
      trim: true,
    },
    pageNumber: {
      type: Number,
      required: true,
      min: 1,
    },
    chunkIndex: {
      type: Number,
      required: true,
      min: 0,
    },
    charCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    wordCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    content: {
      type: String,
      required: true,
    },
    embedding: {
      type: [Number],
      required: true,
    },
    embeddingDimensions: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
  }
);

chunkSchema.index({ userId: 1, documentId: 1, chunkIndex: 1 });

const Chunk = mongoose.models.Chunk || mongoose.model('Chunk', chunkSchema);

export default Chunk;
