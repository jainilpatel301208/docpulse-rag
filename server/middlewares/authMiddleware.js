import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { getJwtSecret } from '../config/env.js';
import User from '../models/User.js';

export class AuthError extends Error {
  constructor(message, statusCode = 401, code = 'UNAUTHORIZED') {
    super(message);
    this.name = 'AuthError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Verify a raw JWT and load the corresponding user without password (reused from Track A).
 * @param {string} token
 */
export async function verifyAuthToken(token) {
  if (!token || typeof token !== 'string') {
    throw new AuthError('Not authorized: Access denied, no token provided.');
  }

  let decoded;
  try {
    const secret = getJwtSecret();
    decoded = jwt.verify(token, secret);
  } catch (error) {
    if (process.env.NODE_ENV !== 'test') {
      console.error('JWT Verification Error:', error.message);
    }
    throw new AuthError('Not authorized: Invalid or expired token.');
  }

  if (!decoded || !decoded.id) {
    throw new AuthError('Not authorized: Invalid token payload.');
  }

  if (mongoose.connection.readyState !== 1) {
    throw new AuthError(
      'Database is not connected yet. Please configure MONGODB_URI to authenticate.',
      503,
      'DB_NOT_CONNECTED'
    );
  }

  const user = await User.findById(decoded.id).select('-password');
  if (!user) {
    throw new AuthError('Not authorized: User belonging to this token no longer exists.');
  }

  return user;
}

/**
 * Express middleware protecting private routes via Bearer JWT.
 */
export const protect = async (req, res, next) => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      code: 'UNAUTHORIZED',
      message: 'Not authorized: Access denied, no token provided.',
    });
  }

  try {
    const token = header.slice(7).trim();
    req.user = await verifyAuthToken(token);
    return next();
  } catch (error) {
    return res.status(error.statusCode || 401).json({
      success: false,
      code: error.code || 'UNAUTHORIZED',
      message: error.message || 'Not authorized: Invalid or expired token.',
    });
  }
};
