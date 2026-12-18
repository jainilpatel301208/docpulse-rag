import express from 'express';
import { getApiTimeoutConfig } from '../config/env.js';
import { aiRateLimiter } from '../middlewares/rateLimitMiddleware.js';
import { handleDocumentUpload } from '../middlewares/uploadMiddleware.js';
import { createRequestTimeout } from '../middlewares/timeoutMiddleware.js';
import {
  parseDocument,
  runLlmTest,
  runPipelinePart1,
  runPipelinePart2,
  testStructuredPrompt,
} from '../controllers/aiController.js';

const router = express.Router();
const aiRouteTimeout = createRequestTimeout(
  (req) => req.app?.locals?.requestTimeoutMs ?? getApiTimeoutConfig().aiTimeoutMs
);

router.use(aiRateLimiter);

router.post('/test', aiRouteTimeout, runLlmTest);
router.post('/prompt-test', aiRouteTimeout, testStructuredPrompt);
router.post('/documents/parse', handleDocumentUpload, aiRouteTimeout, parseDocument);
router.post('/pipeline/chunk-embed', handleDocumentUpload, aiRouteTimeout, runPipelinePart1);
router.post('/pipeline/rag', handleDocumentUpload, aiRouteTimeout, runPipelinePart2);

export default router;
