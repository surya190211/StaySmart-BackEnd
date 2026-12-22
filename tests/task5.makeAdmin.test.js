import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { store } from '../src/db/store.js';
import { env } from '../src/config/env.js';
import { signAccessToken } from '../src/utils/jwt.js';

function createMockPrisma({ connectError = null, users = [] } = {}) {
  const dbUsers = new Map(users.map((u) => [u.email.toLowerCase(), { ...u }]));
  let createCalls = 0;
  let upsertCalls = 0;
  let disconnected = false;

  const client = {
    $connect: async () => {
      if (connectError) throw connectError;
    },
    $disconnect: async () => {
      disconnected = true;
    },
    user: {
      findUnique: async ({ where }) => {
        if (where.email) return dbUsers.get(where.email.toLowerCase()) || null;
        if (where.id) {
          for (const u of dbUsers.values()) {
            if (u.id === where.id) return u;
          }
        }
        return null;
      },
      create: async () => {
        createCalls += 1;
        throw new Error('makeAdmin must NEVER create users');
      },
      upsert: async () => {
        upsertCalls += 1;
        throw new Error('makeAdmin must NEVER create/upsert users');
      },
      update: async ({ where, data, select }) => {
        for (const [key, u] of dbUsers.entries()) {
          if (u.id === where.id) {
            const updated = { ...u, ...data };
            dbUsers.set(key, updated);
            if (!select) return updated;
            const picked = {};
            for (const field of Object.keys(select)) {
              if (select[field]) picked[field] = updated[field];
            }
            return picked;
          }
        }
        throw new Error('User not found during update');
      },
    },
  };

  return {
    client,
    getUserByEmail: (email) => dbUsers.get(email.toLowerCase()) || null,
    getCreateCalls: () => createCalls,
    getUpsertCalls: () => upsertCalls,
    isDisconnected: () => disconnected,
  };
}

test('Task 5: scripts/makeAdmin.js promotes existing user in PostgreSQL only, fails cleanly on missing user/DB, and has no HTTP route', async () => {
  const mod = await import('../scripts/makeAdmin.js');
  assert.equal(typeof mod.promoteUserToAdmin, 'function');

  // 1. CLI fails clearly when email argument is missing or DATABASE_URL is unset/placeholder
  const missingArgProc = spawnSync(process.execPath, ['scripts/makeAdmin.js'], {
    cwd: path.resolve('.'),
    env: { ...process.env, DATABASE_URL: '' },
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.notEqual(missingArgProc.status, 0);
  assert.match(missingArgProc.stderr || missingArgProc.stdout, /email/i);

  // 2. Fails clearly when DATABASE_URL is missing/placeholder (never uses dev fallback store)
  await assert.rejects(
    () => mod.promoteUserToAdmin('elena.rostova@studio-mail.com', { databaseUrl: '' }),
    /PostgreSQL|DATABASE_URL|unavailable/i
  );

  // 3. Fails clearly when PostgreSQL connection fails
  const brokenMock = createMockPrisma({ connectError: new Error('ECONNREFUSED 127.0.0.1:5432') });
  await assert.rejects(
    () =>
      mod.promoteUserToAdmin('admin-candidate@example.com', {
        databaseUrl: 'postgresql://postgres:test@127.0.0.1:5432/staysmart_test',
        prismaClient: brokenMock.client,
      }),
    /ECONNREFUSED|unavailable|database/i
  );
  assert.equal(brokenMock.isDisconnected(), true);

  // 4. Fails clearly when user does not exist; NEVER creates a user
  const emptyDbMock = createMockPrisma({ users: [] });
  await assert.rejects(
    () =>
      mod.promoteUserToAdmin('missing-user@example.com', {
        databaseUrl: 'postgresql://postgres:test@127.0.0.1:5432/staysmart_test',
        prismaClient: emptyDbMock.client,
      }),
    /not found/i
  );
  assert.equal(emptyDbMock.getCreateCalls(), 0);
  assert.equal(emptyDbMock.getUpsertCalls(), 0);
  assert.equal(emptyDbMock.isDisconnected(), true);

  // 5. Promotes an existing user by email (case-insensitive) to role="admin"
  const seededMock = createMockPrisma({
    users: [
      {
        id: 'usr-promote-1',
        fullName: 'Founder User',
        email: 'founder@example.com',
        hashedPassword: 'hashed-secret-value',
        role: 'user',
      },
    ],
  });
  const result = await mod.promoteUserToAdmin('  FOUNDER@Example.com ', {
    databaseUrl: 'postgresql://postgres:test@127.0.0.1:5432/staysmart_test',
    prismaClient: seededMock.client,
  });
  assert.equal(result.user.role, 'admin');
  assert.equal(result.user.email, 'founder@example.com');
  assert.equal(seededMock.getUserByEmail('founder@example.com').role, 'admin');
  assert.equal(seededMock.getUserByEmail('founder@example.com').hashedPassword, 'hashed-secret-value');
  assert.equal(seededMock.getCreateCalls(), 0);
  assert.equal(seededMock.getUpsertCalls(), 0);
  assert.equal(seededMock.isDisconnected(), true);

  // 6. Verify no HTTP route exists to promote admin (using an authenticated user so requireAuth passes to router)
  const savedDb = env.databaseUrl;
  env.databaseUrl = '';
  const authUser = await store.createUser({
    fullName: 'Route Probe User',
    email: `route-probe-${Date.now()}@example.com`,
    hashedPassword: 'hashed-password',
  });
  const app = createApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const token = signAccessToken(authUser);
    for (const routePath of ['/api/v1/admin/make-admin', '/api/v1/users/make-admin', '/api/v1/auth/make-admin']) {
      const r = await fetch(`http://127.0.0.1:${port}${routePath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ email: 'founder@example.com' }),
      });
      assert.equal(r.status, 404, `Expected no HTTP route at ${routePath}`);
    }
  } finally {
    env.databaseUrl = savedDb;
    await new Promise((resolve) => server.close(resolve));
  }
});
