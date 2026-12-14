import jwt from 'jsonwebtoken';
import { getJwtSecret } from '../config/env.js';

/**
 * Generate a JSON Web Token (JWT) for an authenticated user (reused from Track A).
 * @param {string} userId - User ID to encode in token payload
 * @returns {string} Signed JWT
 */
export const generateToken = (userId) => {
  const secret = getJwtSecret();
  const expiresIn = process.env.JWT_EXPIRES_IN || '7d';

  return jwt.sign({ id: String(userId) }, secret, {
    expiresIn,
  });
};
