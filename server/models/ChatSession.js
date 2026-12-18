import mongoose from 'mongoose';

const citationSchema = new mongoose.Schema(
  {
    chunkId: { type: String, default: '' },
    documentId: { type: String, default: null },
    documentTitle: { type: String, default: '' },
    pageNumber: { type: Number, default: 1 },
    excerpt: { type: String, default: '' },
  },
  { _id: false }
);

const chatMessageSchema = new mongoose.Schema(
  {
    messageId: {
      type: String,
      required: true,
      trim: true,
    },
    role: {
      type: String,
      enum: ['user', 'assistant'],
      required: true,
    },
    content: {
      type: String,
      required: true,
    },
    citations: {
      type: [citationSchema],
      default: [],
    },
    grounded: {
      type: Boolean,
      default: null,
    },
    unanswerable: {
      type: Boolean,
      default: null,
    },
    fallbackTriggered: {
      type: Boolean,
      default: null,
    },
    cached: {
      type: Boolean,
      default: false,
    },
    confidence: {
      type: String,
      default: null,
    },
    scoring: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    models: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    usage: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    retrieval: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const chatSessionSchema = new mongoose.Schema(
  {
    sessionId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 140,
    },
    documentIds: {
      type: [String],
      default: [],
    },
    messages: {
      type: [chatMessageSchema],
      default: [],
    },
    lastMessageAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

chatSessionSchema.index({ userId: 1, lastMessageAt: -1 });

const ChatSession =
  mongoose.models.ChatSession || mongoose.model('ChatSession', chatSessionSchema);

export default ChatSession;
