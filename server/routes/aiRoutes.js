import express from 'express';
import { handleDocumentUpload } from '../middlewares/uploadMiddleware.js';
import {
  parseDocument,
  runLlmTest,
  runPipelinePart1,
  testStructuredPrompt,
} from '../controllers/aiController.js';

const router = express.Router();

router.post('/test', runLlmTest);
router.post('/prompt-test', testStructuredPrompt);
router.post('/documents/parse', handleDocumentUpload, parseDocument);
router.post('/pipeline/chunk-embed', handleDocumentUpload, runPipelinePart1);

export default router;
