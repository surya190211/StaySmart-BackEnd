import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { disconnectDatabase, getPrismaClient, initializeDatabase } from '../src/db/prisma.js';
import { signAccessToken, signRefreshToken, verifyRefreshToken } from '../src/utils/jwt.js';

function setupMockPostgres() {
  const dbUsers = new Map();
  const dbRevokedTokens = new Map();
  const state = {
    failRevokeWrite: false,
    failRevokeRead: false,
  };

  const prisma = getPrismaClient();
  prisma.$connect = async () => {};
  prisma.$disconnect = async () => {};
  prisma.$queryRaw = async () => [{ '?column?': 1 }];

  prisma.user = {
    findUnique: async ({ where }) => {
      if (where.id) return dbUsers.get(where.id) || null;
      if (where.email) {
        for (const u of dbUsers.values()) {
          if (u.email === where.email) return u;
        }
      }
      return null;
    },
  };

  prisma.revokedToken = {
    create: async ({ data }) => {
      if (state.failRevokeWrite) {
        throw new Error('Simulated PostgreSQL revocation write error');
      }
      if (dbRevokedTokens.has(data.jti)) {
        const err = new Error('Unique constraint failed on jti');
        err.code = 'P2002';
        throw err;
      }
      const record = {
        id: `rev-${dbRevokedTokens.size + 1}`,
        jti: data.jti,
        userId: data.userId ?? null,
        expiresAt: data.expiresAt,
        revokedAt: data.revokedAt || new Date(),
      };
      dbRevokedTokens.set(data.jti, record);
      return record;
    },
    upsert: async ({ where, create, update }) => {
      if (state.failRevokeWrite) {
        throw new Error('Simulated PostgreSQL revocation write error');
      }
      const existing = dbRevokedTokens.get(where.jti);
      const record = existing
        ? { ...existing, ...update }
        : {
            id: `rev-${dbRevokedTokens.size + 1}`,
            jti: create.jti,
            userId: create.userId ?? null,
            expiresAt: create.expiresAt,
            revokedAt: create.revokedAt || new Date(),
          };
      dbRevokedTokens.set(where.jti, record);
      return record;
    },
    findUnique: async ({ where }) => {
      if (state.failRevokeRead) {
        throw new Error('Simulated PostgreSQL revocation lookup error');
      }
      return dbRevokedTokens.get(where.jti) || null;
    },
  };

  return { prisma, dbUsers, dbRevokedTokens, state };
}

test('Task 1: Revoked refresh tokens remain rejected after restart and DB revocation errors are never swallowed', async () => {
  const savedDatabaseUrl = env.databaseUrl;
  let server;
  await disconnectDatabase();

  try {
    env.databaseUrl = 'postgresql://test:test@127.0.0.1:5432/staysmart_mock';
    const { prisma, dbUsers, dbRevokedTokens, state } = setupMockPostgres();
    await initializeDatabase({
      databaseUrl: env.databaseUrl,
      isProd: false,
      client: prisma,
    });

    const user = {
      id: 'usr-restart-1',
      fullName: 'Restart Test User',
      email: 'restart-test@example.com',
      hashedPassword: 'hashed',
      phoneNumber: '+919876543210',
      role: 'user',
      dpdpConsentAt: new Date(),
      createdAt: new Date(),
      profile: {
        preferredCurrency: 'INR',
        preferredDestinations: [],
        travelPreferences: { preferredStays: 'both', aiRadius: '300', priceDropAlert: true },
        budgetPreferences: {},
      },
    };
    dbUsers.set(user.id, user);

    const app = createApp();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    // 1. Simulate restart: refresh token was revoked in DB by previous process, in-memory Map is empty
    const loggedOutRefresh = signRefreshToken(user);
    const decodedLoggedOut = verifyRefreshToken(loggedOutRefresh);
    dbRevokedTokens.set(decodedLoggedOut.jti, {
      id: 'rev-preexisting',
      jti: decodedLoggedOut.jti,
      userId: user.id,
      expiresAt: new Date(decodedLoggedOut.exp * 1000),
      revokedAt: new Date(),
    });

    const refreshAfterRestartRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: loggedOutRefresh }),
    });
    assert.equal(refreshAfterRestartRes.status, 401);
    const refreshAfterRestartJson = await refreshAfterRestartRes.json();
    assert.equal(refreshAfterRestartJson.code, 'TOKEN_REVOKED');

    // 2. Database write failure on /logout must return an error instead of reporting success
    const freshRefresh = signRefreshToken(user);
    state.failRevokeWrite = true;
    const failedLogoutRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: freshRefresh }),
    });
    assert.ok(
      failedLogoutRes.status >= 500,
      `Expected /logout DB failure to return >=500 error, got ${failedLogoutRes.status}`
    );

    // 3. Database write failure during /refresh rotation must return an error instead of issuing new tokens
    const failedRotateRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: freshRefresh }),
    });
    assert.ok(
      failedRotateRes.status >= 500,
      `Expected /refresh DB write failure to return >=500 error, got ${failedRotateRes.status}`
    );

    // 4. Database read failure during revocation lookup must fail closed on /refresh and requireAuth
    state.failRevokeWrite = false;
    state.failRevokeRead = true;

    const failedCheckRefreshRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: freshRefresh }),
    });
    assert.ok(
      failedCheckRefreshRes.status >= 500,
      `Expected /refresh DB read failure to return >=500 error, got ${failedCheckRefreshRes.status}`
    );

    const accessToken = signAccessToken(user);
    const failedMeRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    assert.ok(
      failedMeRes.status >= 500,
      `Expected /me DB read failure to return >=500 error, got ${failedMeRes.status}`
    );
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await disconnectDatabase();
    env.databaseUrl = savedDatabaseUrl;
  }
});
