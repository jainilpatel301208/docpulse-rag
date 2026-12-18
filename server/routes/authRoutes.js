import express from 'express';
import { getMe, login, signup } from '../controllers/authController.js';
import { protect } from '../middlewares/authMiddleware.js';
import { authRateLimiter } from '../middlewares/rateLimitMiddleware.js';

const router = express.Router();

router.post('/signup', authRateLimiter, signup);
router.post('/register', authRateLimiter, signup);
router.post('/login', authRateLimiter, login);

router.get('/me', protect, getMe);
router.get('/profile', protect, getMe);

export default router;
