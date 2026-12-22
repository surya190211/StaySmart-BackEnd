import { verifyAccessToken } from '../utils/jwt.js';
import { sanitizeUser, store } from '../db/store.js';

export async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    if (!token) {
      return res.status(401).json({
        error: 'Authentication required. Please sign in to continue.',
        code: 'AUTH_REQUIRED',
      });
    }

    let payload;
    try {
      payload = verifyAccessToken(token);
    } catch (error) {
      return res.status(401).json({
        error:
          error.name === 'TokenExpiredError'
            ? 'Your session has expired. Please sign in again.'
            : 'Invalid authentication token.',
        code: 'INVALID_TOKEN',
      });
    }

    if (await store.isTokenRevokedAsync(payload.jti, payload.sub, payload.iat)) {
      return res.status(401).json({
        error: 'Session has been signed out or revoked. Please sign in again.',
        code: 'TOKEN_REVOKED',
      });
    }
    const user = await store.findUserById(payload.sub);

    if (!user) {
      return res.status(401).json({
        error: 'Session is no longer valid. Please sign in again.',
        code: 'USER_NOT_FOUND',
      });
    }

    req.user = sanitizeUser(user, user.profile);
    return next();
  } catch (error) {
    return next(error);
  }
}

export async function optionalAuth(req, _res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (token) {
      let payload = null;
      try {
        payload = verifyAccessToken(token);
      } catch {
        // Optional auth ignores expired/invalid tokens without blocking public routes
      }
      if (payload && !(await store.isTokenRevokedAsync(payload.jti, payload.sub, payload.iat))) {
        const user = await store.findUserById(payload.sub);
        if (user) {
          req.user = sanitizeUser(user, user.profile);
        }
      }
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

export function requireAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({
      error: 'Authentication required to access administrative analytics.',
      code: 'AUTH_REQUIRED',
    });
  }
  if (req.user.role !== 'admin') {
    return res.status(403).json({
      error: 'Administrator privileges required to view startup analytics.',
      code: 'FORBIDDEN',
    });
  }
  return next();
}
