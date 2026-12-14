import mongoose from 'mongoose';

/**
 * Returns true when Mongoose has an active MongoDB connection.
 */
export function isDatabaseConnected() {
  return mongoose.connection.readyState === 1;
}

/**
 * Connects to MongoDB using MONGODB_URI (reusing Track A's graceful fallback pattern).
 */
export const connectDB = async () => {
  const uri = typeof process.env.MONGODB_URI === 'string' ? process.env.MONGODB_URI.trim() : '';

  if (!uri) {
    console.warn(
      '⚠️ [DocPulse DB] MONGODB_URI not provided in .env. Running without active database connection.'
    );
    return null;
  }

  try {
    const conn = await mongoose.connect(uri);
    console.log(`✅ [DocPulse DB] MongoDB Connected: ${conn.connection.host}`);
    return conn;
  } catch (error) {
    console.error(`❌ [DocPulse DB] Connection Error: ${error.message}`);
    if (process.env.NODE_ENV === 'production') {
      process.exit(1);
    }
    return null;
  }
};
