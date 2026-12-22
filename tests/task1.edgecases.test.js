import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { disconnectDatabase, getPrismaClient, initializeDatabase } from '../src/db/prisma.js';
import { generateResetToken, signRefreshToken } from '../src/utils/jwt.js';

function setupTransactionalMockPostgres() {
  let dbUsers = new Map();
  let dbResetTokens = new Map();
  let dbRevokedTokens = new Map();
  const state = {
    failRevokeWrite: false,
    asyncDelayMs: 0,
  };

  const delay = () =>
    state.asyncDelayMs > 0 ? new Promise((r) => setTimeout(r, state.asyncDelayMs)) : Promise.resolve();

  const prisma = getPrismaClient();
  prisma.$connect = async () => {};
  prisma.$disconnect = async () => {};
  prisma.$queryRaw = async () => [{ '?column?': 1 }];

  prisma.$transaction = async (opsOrFn) => {
    const usersBackup = new Map(Array.from(dbUsers.entries()).map(([k, v]) => [k, { ...v }]));
    const resetBackup = new Map(Array.from(dbResetTokens.entries()).map(([k, v]) => [k, { ...v }]));
    const revokedBackup = new Map(Array.from(dbRevokedTokens.entries()).map(([k, v]) => [k, { ...v }]));
    try {
      if (typeof opsOrFn === 'function') {
        return await opsOrFn(prisma);
      }
      const results = [];
      for (const op of opsOrFn) {
        results.push(await (typeof op === 'function' ? op() : op));
      }
      return results;
    } catch (err) {
      dbUsers = usersBackup;
      dbResetTokens = resetBackup;
      dbRevokedTokens = revokedBackup;
      throw err;
    }
  };

  prisma.user = {
    findUnique: async ({ where }) => {
      await delay();
      if (where.id) return dbUsers.get(where.id) || null;
      if (where.email) {
        for (const u of dbUsers.values()) {
          if (u.email === where.email) return u;
        }
      }
      return null;
    },
    update: ({ where, data }) => async () => {
      const existing = dbUsers.get(where.id);
      if (!existing) throw new Error('User not found');
      const updated = { ...existing, ...data, updatedAt: new Date() };
      dbUsers.set(where.id, updated);
      return updated;
    },
  };

  prisma.passwordResetToken = {
    findUnique: async ({ where }) => {
      return dbResetTokens.get(where.tokenHash) || null;
    },
    update: ({ where, data }) => async () => {
      for (const [hash, row] of dbResetTokens.entries()) {
        if (row.id === where.id) {
          const updated = { ...row, ...data };
          dbResetTokens.set(hash, updated);
          return updated;
        }
      }
      throw new Error('Reset token not found');
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const [hash, row] of dbResetTokens.entries()) {
        if (
          row.id === where.id &&
          (where.usedAt !== null || row.usedAt === null) &&
          (!where.expiresAt?.gt || row.expiresAt > where.expiresAt.gt)
        ) {
          dbResetTokens.set(hash, { ...row, ...data });
          count += 1;
        }
      }
      return { count };
    },
  };

  prisma.revokedToken = {
    findUnique: async ({ where }) => {
      await delay();
      return dbRevokedTokens.get(where.jti) || null;
    },
    create: async ({ data }) => {
      await delay();
      if (state.failRevokeWrite) {
        throw new Error('Simulated DB error on revokedToken.create');
      }
      if (dbRevokedTokens.has(data.jti)) {
        const err = new Error('Unique constraint failed on the fields: (`jti`)');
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
    upsert: ({ where, create, update }) => {
      const exec = async () => {
        await delay();
        if (state.failRevokeWrite) {
          throw new Error('Simulated DB error on revokedToken.upsert');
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
      };
      return {
        then: (resolve, reject) => exec().then(resolve, reject),
      };
    },
  };

  return {
    prisma,
    getUser: (id) => dbUsers.get(id),
    setUser: (u) => dbUsers.set(u.id, u),
    getResetToken: (h) => dbResetTokens.get(h),
    setResetToken: (h, row) => dbResetTokens.set(h, row),
    getRevoked: (jti) => dbRevokedTokens.get(jti),
    state,
  };
}

test('Task 1 Edge Case 1: reset-password updates password, consumes token, and revokes cutoff atomically', async () => {
  const savedDatabaseUrl = env.databaseUrl;
  let server;
  await disconnectDatabase();

  try {
    env.databaseUrl = 'postgresql://test:test@127.0.0.1:5432/staysmart_mock';
    const mock = setupTransactionalMockPostgres();
    await initializeDatabase({
      databaseUrl: env.databaseUrl,
      isProd: false,
      client: mock.prisma,
    });

    const oldHash = await bcrypt.hash('OldPassword#123', 10);
    const user = {
      id: 'usr-edge-1',
      fullName: 'Edge Case User',
      email: 'edge-case1@example.com',
      hashedPassword: oldHash,
      phoneNumber: '+919876543210',
      role: 'user',
      dpdpConsentAt: null,
      createdAt: new Date(),
      profile: {
        preferredCurrency: 'INR',
        preferredDestinations: [],
        travelPreferences: { preferredStays: 'both', aiRadius: '300', priceDropAlert: true },
        budgetPreferences: {},
      },
    };
    mock.setUser(user);

    const { rawToken, tokenHash } = generateResetToken();
    mock.setResetToken(tokenHash, {
      id: 'rst-edge-1',
      userId: user.id,
      tokenHash,
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      usedAt: null,
      createdAt: new Date(),
    });

    const app = createApp();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    mock.state.failRevokeWrite = true;
    const failedResetRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: rawToken, newPassword: 'NewStrongPassword#99' }),
    });
    assert.ok(failedResetRes.status >= 500, `Expected reset-password error on revocation failure, got ${failedResetRes.status}`);

    assert.equal(mock.getUser(user.id).hashedPassword, oldHash, 'Password must NOT change when revocation fails');
    assert.equal(mock.getResetToken(tokenHash).usedAt, null, 'Reset token must remain unused when revocation fails');

    mock.state.failRevokeWrite = false;
    const priorRefreshToken = signRefreshToken(user);
    const retryResetRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: rawToken, newPassword: 'NewStrongPassword#99' }),
    });
    assert.equal(retryResetRes.status, 200);
    assert.ok(mock.getRevoked(`user-cutoff:${user.id}`), 'Cutoff revocation must exist after successful reset');

    const staleSessionRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: priorRefreshToken }),
    });
    assert.equal(staleSessionRes.status, 401);
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await disconnectDatabase();
    env.databaseUrl = savedDatabaseUrl;
  }
});

test('Task 1 Edge Case 2: concurrent /auth/refresh requests with the same token only allow one success', async () => {
  const savedDatabaseUrl = env.databaseUrl;
  let server;
  await disconnectDatabase();

  try {
    env.databaseUrl = 'postgresql://test:test@127.0.0.1:5432/staysmart_mock';
    const mock = setupTransactionalMockPostgres();
    await initializeDatabase({
      databaseUrl: env.databaseUrl,
      isProd: false,
      client: mock.prisma,
    });

    const user = {
      id: 'usr-edge-2',
      fullName: 'Concurrent User',
      email: 'edge-case2@example.com',
      hashedPassword: 'hashed',
      phoneNumber: '+919876543211',
      role: 'user',
      dpdpConsentAt: null,
      createdAt: new Date(),
      profile: {
        preferredCurrency: 'INR',
        preferredDestinations: [],
        travelPreferences: { preferredStays: 'both', aiRadius: '300', priceDropAlert: true },
        budgetPreferences: {},
      },
    };
    mock.setUser(user);

    const app = createApp();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    const concurrentRefreshToken = signRefreshToken(user);
    mock.state.asyncDelayMs = 20;

    const [resA, resB] = await Promise.all([
      fetch(`http://127.0.0.1:${port}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: concurrentRefreshToken }),
      }),
      fetch(`http://127.0.0.1:${port}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: concurrentRefreshToken }),
      }),
    ]);

    const statuses = [resA.status, resB.status].sort();
    assert.deepEqual(
      statuses,
      [200, 401],
      `Expected exactly one 200 and one 401 for concurrent /refresh, got [${resA.status}, ${resB.status}]`
    );
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await disconnectDatabase();
    env.databaseUrl = savedDatabaseUrl;
  }
});
