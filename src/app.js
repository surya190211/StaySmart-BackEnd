import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { env, parseTrustProxy } from './config/env.js';
import { generalLimiter } from './middleware/rateLimiter.js';
import { errorHandler, notFoundHandler } from './middleware/errorMiddleware.js';
import healthRoutes from './routes/healthRoutes.js';
import authRoutes from './routes/authRoutes.js';
import hotelRoutes from './routes/hotelRoutes.js';
import aiRoutes from './routes/aiRoutes.js';
import mapsRoutes from './routes/mapsRoutes.js';
import userRoutes from './routes/userRoutes.js';
import referralRoutes from './routes/referralRoutes.js';
import { adminAnalyticsRouter, publicAnalyticsRouter } from './routes/analyticsRoutes.js';

export function createApp() {
  const app = express();
  const trustProxyHops = parseTrustProxy(env.trustProxy);
  app.set('trust proxy', trustProxyHops > 0 ? trustProxyHops : false);

  app.use(helmet());
  app.use(
    cors({
      origin: (origin, callback) => {
        const devOrigins = env.isProd ? [] : ['http://localhost:5173', 'http://127.0.0.1:5173'];
        const allowed = Array.from(new Set([env.frontendUrl, ...devOrigins].filter(Boolean)));
        if (!origin || allowed.includes(origin)) {
          return callback(null, true);
        }
        return callback(new Error(`Origin ${origin} not allowed by CORS policy.`));
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '256kb' }));
  app.use((req, res, next) => {
    const rawCorr = String(req.headers['x-correlation-id'] || '').trim();
    req.correlationId = /^[A-Za-z0-9._-]{8,64}$/.test(rawCorr) ? rawCorr : crypto.randomUUID();
    res.setHeader('X-Correlation-Id', req.correlationId);
    next();
  });
  app.use(generalLimiter);

  // Request logger without exposing sensitive headers, tokens, or passwords
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      if (env.nodeEnv !== 'test') {
        console.info(`${req.method} ${req.path} ${res.statusCode} ${Date.now() - start}ms`);
      }
    });
    next();
  });

  app.use('/api/v1/health', healthRoutes);
  app.use('/api/v1/auth', authRoutes);
  app.use('/api/v1/hotels', hotelRoutes);
  app.use('/api/v1/ai', aiRoutes);
  app.use('/api/v1/maps', mapsRoutes);
  app.use('/api/v1/users', userRoutes);
  app.use('/api/v1/referrals', referralRoutes);
  app.use('/api/v1/analytics', publicAnalyticsRouter);
  app.use('/api/v1/admin/analytics', adminAnalyticsRouter);
  // Convenient path aliases without disrupting v1 contracts
  app.use('/api/referrals', referralRoutes);
  app.use('/api/admin/analytics', adminAnalyticsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
