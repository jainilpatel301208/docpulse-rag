import { getCostControlConfig } from '../config/env.js';
import { getCacheStats, invalidateUserCache } from '../services/cacheService.js';
import { getUserUsageSummary } from '../services/usageLogService.js';

/**
 * @desc   Get authenticated user's API usage summary, daily quota, cache stats, and recent logs
 * @route  GET /api/usage
 * @access Private (JWT)
 */
export const getMyUsage = async (req, res, next) => {
  try {
    const userId = req.user?._id ? String(req.user._id) : null;
    const rawLimit = req.query?.limit;
    let limit = 20;
    if (rawLimit !== undefined && rawLimit !== '') {
      const parsed = Number(rawLimit);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_QUERY_PARAMS',
          message: 'limit must be an integer between 1 and 100.',
        });
      }
      limit = parsed;
    }

    const baseConfig = req.app?.locals?.costConfig || getCostControlConfig();
    const dailyLimitOverride = req.app?.locals?.dailyTokenLimit;
    const rateOverride = req.app?.locals?.rateLimitConfig?.ai;
    const effectiveConfig = {
      ...baseConfig,
      ...(dailyLimitOverride !== undefined ? { dailyTokenLimit: dailyLimitOverride } : {}),
      ...(rateOverride?.maxRequests !== undefined
        ? { rateLimitMaxRequests: rateOverride.maxRequests }
        : {}),
      ...(rateOverride?.windowMs !== undefined ? { rateLimitWindowMs: rateOverride.windowMs } : {}),
    };

    const summary = await getUserUsageSummary({
      userId,
      limit,
      costConfig: effectiveConfig,
      cacheStats: getCacheStats({
        ttlMs: effectiveConfig.cacheTtlMs,
        maxEntries: effectiveConfig.cacheMaxEntries,
      }),
    });

    return res.status(200).json({
      success: true,
      message: 'API usage summary fetched successfully.',
      data: summary,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * @desc   Invalidate the authenticated user's cached RAG responses
 * @route  DELETE /api/usage/cache
 * @access Private (JWT)
 */
export const clearMyResponseCache = async (req, res, next) => {
  try {
    const userId = req.user?._id ? String(req.user._id) : null;
    const removedEntries = invalidateUserCache(userId);
    return res.status(200).json({
      success: true,
      message: `Cleared ${removedEntries} cached response${removedEntries === 1 ? '' : 's'}.`,
      data: { removedEntries },
    });
  } catch (error) {
    return next(error);
  }
};
