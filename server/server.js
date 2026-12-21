import express from 'express';
import dotenv from 'dotenv';
import cors from 'cors';
import { createCorsOptions, validateProductionEnv } from './config/env.js';
import { connectDB } from './config/db.js';
import healthRoutes from './routes/healthRoutes.js';
import authRoutes from './routes/authRoutes.js';
import aiRoutes from './routes/aiRoutes.js';
import documentRoutes from './routes/documentRoutes.js';
import chatRoutes from './routes/chatRoutes.js';
import usageRoutes from './routes/usageRoutes.js';
import { notFound, errorHandler } from './middlewares/errorHandler.js';
import { securityHeaders } from './middlewares/securityMiddleware.js';

dotenv.config();
const envValidation = validateProductionEnv();
if (process.env.NODE_ENV !== 'test') {
  for (const warning of envValidation.warnings || []) {
    console.warn(`⚠️ [DocPulse Env] ${warning}`);
  }
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use(securityHeaders);
app.use(cors(createCorsOptions()));
app.use(express.json({ limit: '256kb' }));

app.get('/', (_req, res) => {
  res.status(200).json({
    name: 'DocPulse API',
    description: 'Document Q&A (RAG) backend with JWT auth, MongoDB persistence, and grounded source citations',
    version: '1.0.0',
    endpoints: {
      health: 'GET /health',
      signup: 'POST /api/auth/signup',
      login: 'POST /api/auth/login',
      me: 'GET /api/auth/me',
      uploadDocument: 'POST /api/documents/upload',
      listDocuments: 'GET /api/documents',
      getDocument: 'GET /api/documents/:id',
      deleteDocument: 'DELETE /api/documents/:id',
      askQuestion: 'POST /api/chat/ask',
      askQuestionStream: 'POST /api/chat/ask/stream',
      chatHistory: 'GET /api/chat/history',
      chatHistorySession: 'GET /api/chat/history/:sessionId',
      deleteChatHistorySession: 'DELETE /api/chat/history/:sessionId',
      usageSummary: 'GET /api/usage',
      clearUsageCache: 'DELETE /api/usage/cache',
      aiTest: 'POST /api/ai/test',
      promptTest: 'POST /api/ai/prompt-test',
      parseDocument: 'POST /api/ai/documents/parse',
      chunkAndEmbed: 'POST /api/ai/pipeline/chunk-embed',
      fullRagPipeline: 'POST /api/ai/pipeline/rag',
    },
  });
});

app.use('/', healthRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/usage', usageRoutes);
app.use('/api/ai', aiRoutes);

app.use(notFound);
app.use(errorHandler);

const PORT = process.env.PORT || 5002;

if (process.env.NODE_ENV !== 'test') {
  connectDB();
  app.listen(PORT, () => {
    console.log(
      `[DocPulse Server] Running on http://localhost:${PORT} in ${process.env.NODE_ENV || 'development'} mode`
    );
  });
}

export { app };
export default app;
