import { getLlmConfig } from '../config/env.js';
import { isDatabaseConnected } from '../config/db.js';

/**
 * @desc   Check DocPulse server, database, and LLM configuration status (never exposes secrets)
 * @route  GET /health
 * @access Public
 */
export const checkHealth = (_req, res) => {
  const llmConfig = getLlmConfig();
  const dbConnected = isDatabaseConnected();

  res.status(200).json({
    status: 'OK',
    service: 'DocPulse RAG API',
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
    environment: process.env.NODE_ENV || 'development',
    database: {
      connected: dbConnected,
      status: dbConnected ? 'connected' : 'disconnected',
    },
    llm: {
      configured: llmConfig.configured,
      provider: llmConfig.provider,
      model: llmConfig.model,
    },
  });
};
