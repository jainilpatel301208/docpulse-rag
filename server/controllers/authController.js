import mongoose from 'mongoose';
import User from '../models/User.js';
import { generateToken } from '../utils/generateToken.js';
import { validateLoginInput, validateSignupInput } from '../utils/validation.js';

function formatUserResponse(user) {
  return {
    _id: user._id,
    username: user.username,
    email: user.email,
    createdAt: user.createdAt,
  };
}

/**
 * @desc   Register a new user with hashed password & return JWT
 * @route  POST /api/auth/signup
 * @access Public
 */
export const signup = async (req, res, next) => {
  try {
    const { data, error } = validateSignupInput(req.body);
    if (error) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_AUTH_INPUT',
        message: error,
      });
    }

    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({
        success: false,
        code: 'DB_NOT_CONNECTED',
        message: 'Database is not connected yet. Please set a valid MONGODB_URI in your server/.env file.',
      });
    }

    const { username: trimmedUsername, email: trimmedEmail, password } = data;

    const existingUser = await User.findOne({
      $or: [{ email: trimmedEmail }, { username: trimmedUsername }],
    });

    if (existingUser) {
      const field = existingUser.email === trimmedEmail ? 'Email' : 'Username';
      return res.status(409).json({
        success: false,
        code: 'USER_ALREADY_EXISTS',
        message: `${field} is already taken. Please choose another one.`,
      });
    }

    const newUser = await User.create({
      username: trimmedUsername,
      email: trimmedEmail,
      password,
    });

    const token = generateToken(newUser._id);

    return res.status(201).json({
      success: true,
      message: 'User registered successfully! Welcome to DocPulse.',
      token,
      user: formatUserResponse(newUser),
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * @desc   Authenticate user & return JWT token
 * @route  POST /api/auth/login
 * @access Public
 */
export const login = async (req, res, next) => {
  try {
    const { data, error } = validateLoginInput(req.body);
    if (error) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_AUTH_INPUT',
        message: error,
      });
    }

    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({
        success: false,
        code: 'DB_NOT_CONNECTED',
        message: 'Database is not connected yet. Please set a valid MONGODB_URI in your server/.env file.',
      });
    }

    const { identifier: trimmedIdentifier, password } = data;

    const user = await User.findOne({
      $or: [{ email: trimmedIdentifier }, { username: trimmedIdentifier }],
    }).select('+password');

    if (!user) {
      return res.status(401).json({
        success: false,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email/username or password.',
      });
    }

    const isMatch = await user.matchPassword(password);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email/username or password.',
      });
    }

    const token = generateToken(user._id);

    return res.status(200).json({
      success: true,
      message: 'Login successful!',
      token,
      user: formatUserResponse(user),
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * @desc   Get current logged-in user profile
 * @route  GET /api/auth/me
 * @access Private (JWT)
 */
export const getMe = async (req, res, next) => {
  try {
    return res.status(200).json({
      success: true,
      message: 'Authenticated user profile retrieved successfully.',
      user: req.user,
    });
  } catch (error) {
    return next(error);
  }
};
