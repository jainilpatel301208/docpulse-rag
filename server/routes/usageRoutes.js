import express from 'express';
import { protect } from '../middlewares/authMiddleware.js';
import { clearMyResponseCache, getMyUsage } from '../controllers/usageController.js';

const router = express.Router();

router.use(protect);

router.get('/', getMyUsage);
router.get('/summary', getMyUsage);
router.delete('/cache', clearMyResponseCache);

export default router;
