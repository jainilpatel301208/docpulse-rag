import express from 'express';
import { getMe, login, signup } from '../controllers/authController.js';
import { protect } from '../middlewares/authMiddleware.js';

const router = express.Router();

router.post('/signup', signup);
router.post('/register', signup);
router.post('/login', login);

router.get('/me', protect, getMe);
router.get('/profile', protect, getMe);

export default router;
