import { getApiTimeoutConfig } from '../config/env.js';

/**
 * Middleware enforcing an upper-bound execution timeout per HTTP request.
 * Attaches `req.abortController`, `req.abortSignal`, and `req.isTimedOut()` so
 * downstream LLM/embedding calls abort cleanly when a route times out.
 *
 * @param {number | ((req: import('express').Request) => number)} [timeoutMsOrResolver]
 */
export function createRequestTimeout(timeoutMsOrResolver) {
  return (req, res, next) => {
    const resolvedTimeout =
      typeof timeoutMsOrResolver === 'function'
        ? Number(timeoutMsOrResolver(req))
        : timeoutMsOrResolver !== undefined
          ? Number(timeoutMsOrResolver)
          : getApiTimeoutConfig().aiTimeoutMs;

    const timeoutMs =
      Number.isFinite(resolvedTimeout) && resolvedTimeout > 0
        ? Math.trunc(resolvedTimeout)
        : getApiTimeoutConfig().aiTimeoutMs;

    const controller = new AbortController();
    let timedOut = false;

    req.abortController = controller;
    req.abortSignal = controller.signal;
    req.isTimedOut = () => timedOut;

    const timer = setTimeout(() => {
      if (res.headersSent || res.writableEnded) {
        return;
      }
      timedOut = true;
      const timeoutError = new Error(`Request timed out after ${timeoutMs}ms.`);
      timeoutError.name = 'TimeoutError';
      timeoutError.statusCode = 504;
      timeoutError.code = 'REQUEST_TIMEOUT';
      controller.abort(timeoutError);

      res.status(504).json({
        success: false,
        code: 'REQUEST_TIMEOUT',
        message: `Request timed out after ${timeoutMs}ms.`,
      });
    }, timeoutMs);

    const cleanup = () => clearTimeout(timer);
    res.on('finish', cleanup);
    res.on('close', cleanup);

    next();
  };
}
