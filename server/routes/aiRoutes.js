import express from 'express';
import { handleDocumentUpload } from '../middlewares/uploadMiddleware.js';
import {
  parseDocument,
  runLlmTest,
  runPipelinePart1,
  runPipelinePart2,
  testStructuredPrompt,
} from '../controllers/aiController.js';

const router = express.Router();

router.post('/test', runLlmTest);
router.post('/prompt-test', testStructuredPrompt);
router.post('/documents/parse', handleDocumentUpload, parseDocument);
router.post('/pipeline/chunk-embed', handleDocumentUpload, runPipelinePart1);
router.post('/pipeline/rag', handleDocumentUpload, runPipelinePart2);

export default router;
