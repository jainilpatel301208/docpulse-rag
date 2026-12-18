import express from 'express';
import { getApiTimeoutConfig } from '../config/env.js';
import { protect } from '../middlewares/authMiddleware.js';
import { aiRateLimiter } from '../middlewares/rateLimitMiddleware.js';
import { handleDocumentUpload } from '../middlewares/uploadMiddleware.js';
import { createRequestTimeout } from '../middlewares/timeoutMiddleware.js';
import {
  askQuestion,
  askQuestionStream,
  deleteChatHistorySession,
  getChatHistory,
  getChatHistorySession,
} from '../controllers/chatController.js';

const router = express.Router();
const aiRouteTimeout = createRequestTimeout(
  (req) => req.app?.locals?.requestTimeoutMs ?? getApiTimeoutConfig().aiTimeoutMs
);

router.use(protect);

router.post('/ask', aiRateLimiter, handleDocumentUpload, aiRouteTimeout, askQuestion);
router.post('/ask/stream', aiRateLimiter, handleDocumentUpload, aiRouteTimeout, askQuestionStream);
router.get('/history', getChatHistory);
router.get('/history/:sessionId', getChatHistorySession);
router.delete('/history/:sessionId', deleteChatHistorySession);

export default router;
