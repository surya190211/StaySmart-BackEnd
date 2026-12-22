import { Router } from 'express';
import { optionalAuth, requireAdmin, requireAuth } from '../middleware/authMiddleware.js';
import { analyticsEventSchema } from '../utils/validation.js';
import { store } from '../db/store.js';

export const publicAnalyticsRouter = Router();

publicAnalyticsRouter.post('/event', optionalAuth, async (req, res, next) => {
  try {
    const data = analyticsEventSchema.parse(req.body);
    const recorded = await store.recordAnalyticsEvent({
      ...data,
      userId: req.user?.id || null,
    });
    return res.status(201).json({ recordedId: recorded.id });
  } catch (err) {
    return next(err);
  }
});

export const adminAnalyticsRouter = Router();
adminAnalyticsRouter.use(requireAuth, requireAdmin);

adminAnalyticsRouter.get('/referrals', async (_req, res, next) => {
  try {
    const summary = await store.getStartupAnalytics();
    return res.json(summary);
  } catch (err) {
    return next(err);
  }
});
