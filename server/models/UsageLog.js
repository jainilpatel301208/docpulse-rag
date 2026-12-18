import mongoose from 'mongoose';

const usageLogSchema = new mongoose.Schema(
  {
    userId: {
      type: String,
      default: null,
      trim: true,
      index: true,
    },
    endpoint: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    operation: {
      type: String,
      default: 'rag_query',
      trim: true,
      maxlength: 64,
    },
    model: {
      type: String,
      default: null,
      trim: true,
    },
    provider: {
      type: String,
      default: null,
      trim: true,
    },
    promptTokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    completionTokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    embeddingTokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    totalTokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    savedTokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    cached: {
      type: Boolean,
      default: false,
    },
    statusCode: {
      type: Number,
      default: 200,
    },
    latencyMs: {
      type: Number,
      default: 0,
      min: 0,
    },
    createdAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  {
    versionKey: false,
  }
);

usageLogSchema.index({ userId: 1, createdAt: -1 });

const UsageLog = mongoose.models.UsageLog || mongoose.model('UsageLog', usageLogSchema);

export default UsageLog;
