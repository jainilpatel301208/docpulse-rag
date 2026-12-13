import express from 'express';
import { getApiTimeoutConfig } from '../config/env.js';
import { handleDocumentUpload } from '../middlewares/uploadMiddleware.js';
import { createRequestTimeout } from '../middlewares/timeoutMiddleware.js';
import { askQuestion } from '../controllers/chatController.js';

const router = express.Router();
const aiRouteTimeout = createRequestTimeout(
  (req) => req.app?.locals?.requestTimeoutMs ?? getApiTimeoutConfig().aiTimeoutMs
);

router.post('/ask', handleDocumentUpload, aiRouteTimeout, askQuestion);

export default router;
