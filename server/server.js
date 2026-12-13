import express from 'express';
import dotenv from 'dotenv';
import cors from 'cors';
import { createCorsOptions } from './config/env.js';
import healthRoutes from './routes/healthRoutes.js';
import aiRoutes from './routes/aiRoutes.js';
import documentRoutes from './routes/documentRoutes.js';
import chatRoutes from './routes/chatRoutes.js';
import { notFound, errorHandler } from './middlewares/errorHandler.js';

dotenv.config();

const app = express();
app.set('trust proxy', 1);

app.use(cors(createCorsOptions()));
app.use(express.json({ limit: '256kb' }));

app.get('/', (_req, res) => {
  res.status(200).json({
    name: 'DocPulse API',
    description: 'Document Q&A (RAG) backend with grounded source citations',
    version: '1.0.0',
    endpoints: {
      health: 'GET /health',
      uploadDocument: 'POST /api/documents/upload',
      listDocuments: 'GET /api/documents',
      getDocument: 'GET /api/documents/:id',
      deleteDocument: 'DELETE /api/documents/:id',
      askQuestion: 'POST /api/chat/ask',
      aiTest: 'POST /api/ai/test',
      promptTest: 'POST /api/ai/prompt-test',
      parseDocument: 'POST /api/ai/documents/parse',
      chunkAndEmbed: 'POST /api/ai/pipeline/chunk-embed',
      fullRagPipeline: 'POST /api/ai/pipeline/rag',
    },
  });
});

app.use('/', healthRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/ai', aiRoutes);

app.use(notFound);
app.use(errorHandler);

const PORT = process.env.PORT || 5002;

if (process.env.NODE_ENV !== 'test') {
  app.listen(PORT, () => {
    console.log(
      `[DocPulse Server] Running on http://localhost:${PORT} in ${process.env.NODE_ENV || 'development'} mode`
    );
  });
}

export { app };
export default app;
