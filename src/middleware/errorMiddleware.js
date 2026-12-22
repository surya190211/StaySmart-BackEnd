import { ZodError } from 'zod';
import { env } from '../config/env.js';

export function notFoundHandler(req, res) {
  res.status(404).json({
    error: `Route ${req.method} ${req.originalUrl} not found.`,
    code: 'NOT_FOUND',
  });
}

export function errorHandler(err, _req, res, _next) {
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: err.errors[0]?.message || 'Validation failed.',
      code: 'VALIDATION_ERROR',
      details: err.errors.map((e) => ({ path: e.path.join('.'), message: e.message })),
    });
  }

  const status = err.statusCode || err.status || 500;
  if (status >= 500) {
    console.error('[StaySmart API Error]', err.message);
  }

  res.status(status).json({
    error: status >= 500 && env.isProd && !err.providerId ? 'An unexpected server error occurred.' : err.message || 'Server error.',
    code: err.code || (status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR'),
    ...(err.providerId ? { providerId: err.providerId } : {}),
  });
}
