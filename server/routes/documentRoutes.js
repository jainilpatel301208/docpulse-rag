import express from 'express';
import { getApiTimeoutConfig } from '../config/env.js';
import { protect } from '../middlewares/authMiddleware.js';
import { aiRateLimiter } from '../middlewares/rateLimitMiddleware.js';
import { handleDocumentUpload } from '../middlewares/uploadMiddleware.js';
import { createRequestTimeout } from '../middlewares/timeoutMiddleware.js';
import {
  deleteDocument,
  getDocumentById,
  getDocuments,
  uploadDocument,
} from '../controllers/documentController.js';

const router = express.Router();
const aiRouteTimeout = createRequestTimeout(
  (req) => req.app?.locals?.requestTimeoutMs ?? getApiTimeoutConfig().aiTimeoutMs
);

router.use(protect);

router.post('/upload', aiRateLimiter, handleDocumentUpload, aiRouteTimeout, uploadDocument);
router.get('/', getDocuments);
router.get('/:id', getDocumentById);
router.delete('/:id', deleteDocument);

export default router;
