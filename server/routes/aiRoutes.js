import express from 'express';
import { runLlmTest, testStructuredPrompt } from '../controllers/aiController.js';

const router = express.Router();

router.post('/test', runLlmTest);
router.post('/prompt-test', testStructuredPrompt);

export default router;
