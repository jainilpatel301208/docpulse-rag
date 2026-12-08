import express from 'express';
import { runLlmTest } from '../controllers/aiController.js';

const router = express.Router();

router.post('/test', runLlmTest);

export default router;
