import { Router } from 'express';
import bcrypt from 'bcryptjs';
import {
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
} from '../utils/validation.js';
import {
  generateResetToken,
  hashResetToken,
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
} from '../utils/jwt.js';
import { sanitizeUser, store } from '../db/store.js';
import { requireAuth } from '../middleware/authMiddleware.js';
import { authLimiter } from '../middleware/rateLimiter.js';
import { env } from '../config/env.js';
import { sendPasswordResetEmail } from '../utils/mailer.js';

const router = Router();
router.use(authLimiter);

router.post('/register', async (req, res, next) => {
  try {
    const data = registerSchema.parse(req.body);
    const existing = await store.findUserByEmail(data.email);
    if (existing) {
      return res.status(409).json({
        error: 'An account with this email address already exists. Please sign in.',
        code: 'EMAIL_EXISTS',
      });
    }

    const hashedPassword = await bcrypt.hash(data.password, 10);
    const created = await store.createUser({
      fullName: data.fullName,
      email: data.email,
      hashedPassword,
      phoneNumber: data.phoneNumber || null,
      dpdpConsentAt: data.dpdpConsent ? new Date() : null,
    });

    const token = signAccessToken(created);
    const refreshToken = signRefreshToken(created);
    return res.status(201).json({
      message: 'Account created successfully.',
      token,
      refreshToken,
      user: sanitizeUser(created, created.profile),
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/login', async (req, res, next) => {
  try {
    const data = loginSchema.parse(req.body);
    const user = await store.findUserByEmail(data.email);

    if (!user) {
      return res.status(401).json({
        error: 'Invalid email address or password.',
        code: 'INVALID_CREDENTIALS',
      });
    }

    const isMatch = await bcrypt.compare(data.password, user.hashedPassword);
    if (!isMatch) {
      return res.status(401).json({
        error: 'Invalid email address or password.',
        code: 'INVALID_CREDENTIALS',
      });
    }

    const token = signAccessToken(user);
    const refreshToken = signRefreshToken(user);
    return res.json({
      message: 'Signed in successfully.',
      token,
      refreshToken,
      user: sanitizeUser(user, user.profile),
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/refresh', async (req, res, next) => {
  try {
    const rawRefresh = String(req.body?.refreshToken || '').trim();
    if (!rawRefresh) {
      return res.status(400).json({
        error: 'refreshToken is required.',
        code: 'REFRESH_TOKEN_REQUIRED',
      });
    }

    let payload;
    try {
      payload = verifyRefreshToken(rawRefresh);
    } catch {
      return res.status(401).json({
        error: 'Invalid or expired refresh token.',
        code: 'INVALID_REFRESH_TOKEN',
      });
    }

    const user = await store.findUserById(payload.sub);
    if (!user) {
      return res.status(401).json({
        error: 'User account not found.',
        code: 'USER_NOT_FOUND',
      });
    }

    // Atomically verify & consume refresh token JTI before issuing a new token pair
    const consumed = await store.consumeRefreshTokenOnce({
      jti: payload.jti,
      userId: payload.sub,
      issuedAtSec: payload.iat,
      expEpochSec: payload.exp,
    });
    if (!consumed) {
      return res.status(401).json({
        error: 'Refresh token has been revoked. Please sign in again.',
        code: 'TOKEN_REVOKED',
      });
    }

    const token = signAccessToken(user);
    const refreshToken = signRefreshToken(user);

    return res.json({
      token,
      refreshToken,
      user: sanitizeUser(user, user.profile),
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/logout', async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (bearer) {
      let decoded = null;
      try {
        decoded = verifyAccessToken(bearer);
      } catch {
        // ignore invalid/expired bearer token during logout
      }
      if (decoded) {
        await store.revokeToken(decoded.jti, decoded.exp, decoded.sub);
      }
    }

    const rawRefresh = String(req.body?.refreshToken || '').trim();
    if (rawRefresh) {
      let decodedRefresh = null;
      try {
        decodedRefresh = verifyRefreshToken(rawRefresh);
      } catch {
        // ignore invalid refresh token during logout
      }
      if (decodedRefresh) {
        await store.revokeToken(decodedRefresh.jti, decodedRefresh.exp, decodedRefresh.sub);
      }
    }

    return res.json({
      message: 'Signed out. Active session tokens have been revoked.',
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/me', requireAuth, (req, res) => {
  return res.json({ user: req.user });
});

router.post('/forgot-password', async (req, res, next) => {
  try {
    const { email } = forgotPasswordSchema.parse(req.body);
    const user = await store.findUserByEmail(email);
    const genericMessage =
      'If an account exists for that email, password reset instructions have been sent.';

    if (!user) {
      return res.json({ message: genericMessage });
    }

    const { rawToken, tokenHash } = generateResetToken();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    await store.createPasswordResetToken({ userId: user.id, tokenHash, expiresAt });

    // Dispatch asynchronously so SMTP latency or send errors never reveal registered emails
    void sendPasswordResetEmail({ to: user.email, resetToken: rawToken }).catch(() => {
      console.error('[StaySmart Mail Error] Password reset email dispatch failed.');
    });

    const exposeDevToken = env.exposeDevResetToken === true && env.nodeEnv !== 'production';
    return res.json({
      message: genericMessage,
      ...(exposeDevToken ? { devResetToken: rawToken } : {}),
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/reset-password', async (req, res, next) => {
  try {
    const { token, newPassword } = resetPasswordSchema.parse(req.body);
    const tokenHash = hashResetToken(token);
    const newHashedPassword = await bcrypt.hash(newPassword, 10);

    const updatedUserId = await store.consumePasswordResetToken(tokenHash, newHashedPassword);
    if (!updatedUserId) {
      return res.status(400).json({
        error: 'Reset token is invalid or has expired.',
        code: 'INVALID_RESET_TOKEN',
      });
    }

    return res.json({
      message: 'Your password has been updated. You may now sign in with your new password.',
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
