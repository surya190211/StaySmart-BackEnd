import { PrismaClient } from '@prisma/client';
import { env, isPlaceholderCredential } from '../config/env.js';

let prismaInstance = null;
let dbStatus = {
  state: env.isProd ? 'disconnected' : 'dev-fallback',
  connected: false,
  mode: env.isProd ? 'uninitialized' : 'dev-fallback',
  reason: 'PostgreSQL connection not initialized yet.',
  checkedAt: null,
};

export function hasConfiguredDatabaseUrl(databaseUrl = env.databaseUrl) {
  const clean = String(databaseUrl || '').trim();
  if (!clean) return false;
  if (isPlaceholderCredential(clean) || /your_password/i.test(clean)) return false;
  return /^postgres(?:ql)?:\/\//i.test(clean);
}

export function getPrismaClient() {
  if (!prismaInstance) {
    prismaInstance = new PrismaClient({
      log: env.nodeEnv === 'development' ? ['warn', 'error'] : ['error'],
    });
  }
  return prismaInstance;
}

export async function initializeDatabase({
  databaseUrl = env.databaseUrl,
  isProd = env.isProd,
  client = null,
} = {}) {
  const configured = hasConfiguredDatabaseUrl(databaseUrl);

  if (!configured) {
    if (isProd) {
      dbStatus = {
        state: 'unavailable',
        connected: false,
        mode: 'unavailable',
        reason: 'DATABASE_URL must be configured for PostgreSQL in production.',
        checkedAt: new Date().toISOString(),
      };
      throw new Error(
        'DATABASE_URL must be configured for PostgreSQL in production. Production cannot fall back to temporary in-memory data.'
      );
    }
    dbStatus = {
      state: 'dev-fallback',
      connected: false,
      mode: 'dev-fallback',
      reason: 'DATABASE_URL not configured; running with clearly labelled development fallback store.',
      checkedAt: new Date().toISOString(),
    };
    console.warn(`[StaySmart DB] ${dbStatus.reason}`);
    return dbStatus;
  }

  try {
    const prisma = client || getPrismaClient();
    await prisma.$connect();
    await prisma.$queryRaw`SELECT 1`;
    dbStatus = {
      state: 'connected',
      connected: true,
      mode: 'postgresql',
      reason: 'Connected to PostgreSQL via Prisma ORM.',
      checkedAt: new Date().toISOString(),
    };
    console.info('[StaySmart DB] Connected to PostgreSQL via Prisma ORM.');
    return dbStatus;
  } catch (error) {
    if (isProd) {
      dbStatus = {
        state: 'unavailable',
        connected: false,
        mode: 'unavailable',
        reason: `PostgreSQL connection failed in production (${error.message}).`,
        checkedAt: new Date().toISOString(),
      };
      throw new Error(
        `PostgreSQL connection failed in production (${error.message}). Refusing silent in-memory fallback.`
      );
    }
    dbStatus = {
      state: 'disconnected',
      connected: false,
      mode: 'dev-fallback',
      reason: `PostgreSQL unavailable (${error.message}); running with development fallback store.`,
      checkedAt: new Date().toISOString(),
    };
    console.warn(`[StaySmart DB] ${dbStatus.reason}`);
    return dbStatus;
  }
}

/**
 * Live database ping used by /api/v1/health so runtime PostgreSQL outages are accurately detected.
 */
export async function checkDatabaseHealth({
  databaseUrl = env.databaseUrl,
  isProd = env.isProd,
  client = null,
} = {}) {
  if (!hasConfiguredDatabaseUrl(databaseUrl)) {
    dbStatus = {
      state: isProd ? 'unavailable' : 'dev-fallback',
      connected: false,
      mode: isProd ? 'unavailable' : 'dev-fallback',
      reason: isProd
        ? 'DATABASE_URL is not configured for production.'
        : 'DATABASE_URL not configured; running with clearly labelled development fallback store.',
      checkedAt: new Date().toISOString(),
    };
    return dbStatus;
  }

  try {
    const prisma = client || getPrismaClient();
    await prisma.$queryRaw`SELECT 1`;
    dbStatus = {
      state: 'connected',
      connected: true,
      mode: 'postgresql',
      reason: 'PostgreSQL live ping succeeded.',
      checkedAt: new Date().toISOString(),
    };
    return dbStatus;
  } catch (error) {
    dbStatus = {
      state: isProd ? 'unavailable' : 'disconnected',
      connected: false,
      mode: isProd ? 'unavailable' : 'postgresql-disconnected',
      reason: `PostgreSQL health check failed: ${error.message}`,
      checkedAt: new Date().toISOString(),
    };
    return dbStatus;
  }
}

export function getDatabaseStatus() {
  return dbStatus;
}

export async function disconnectDatabase() {
  if (prismaInstance) {
    await prismaInstance.$disconnect().catch(() => {});
    prismaInstance = null;
  }
  dbStatus = {
    ...dbStatus,
    state: 'disconnected',
    connected: false,
    checkedAt: new Date().toISOString(),
  };
}
