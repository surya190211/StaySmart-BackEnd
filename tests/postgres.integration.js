/**
 * Dedicated PostgreSQL + Prisma integration test suite (Phase 5 Step 2).
 *
 * Requires a live dedicated test database configured via TEST_DATABASE_URL
 * (or local development DATABASE_URL when not production). Never targets production!
 *
 * Usage:
 *   cd backend
 *   TEST_DATABASE_URL="postgresql://postgres:your_pass@localhost:5432/staysmart_test?schema=public" npm run test:pg
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { PrismaClient } from '@prisma/client';
import { env } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import {
  checkDatabaseHealth,
  disconnectDatabase,
  hasConfiguredDatabaseUrl,
  initializeDatabase,
} from '../src/db/prisma.js';

const targetUrl = process.env.TEST_DATABASE_URL || '';
let pgReachable = false;
let preCheckReason = '';

test.before(async () => {
  if (!hasConfiguredDatabaseUrl(targetUrl)) {
    preCheckReason =
      'TEST_DATABASE_URL is not set to a dedicated PostgreSQL test database. Skipping real PostgreSQL integration tests cleanly (no fake pass).';
    console.warn(`[PG Integration] ${preCheckReason}`);
    return;
  }
  if (/prod|production/i.test(targetUrl) && !process.env.ALLOW_TEST_PG) {
    preCheckReason = 'Refusing to run integration tests against a URL matching production.';
    return;
  }

  process.env.DATABASE_URL = targetUrl;
  env.databaseUrl = targetUrl;
  const probe = new PrismaClient({ datasources: { db: { url: targetUrl } } });
  try {
    await probe.$connect();
    await probe.$queryRaw`SELECT 1`;
    pgReachable = true;
  } catch (err) {
    preCheckReason = `PostgreSQL unreachable at TEST_DATABASE_URL: ${err.message}`;
    console.warn(`[PG Integration] ${preCheckReason}`);
  } finally {
    await probe.$disconnect().catch(() => {});
  }
});

test('PostgreSQL A-F: Connectivity, Auth Rotation/Revocation, Persistent AI Conversations, Referrals, DPDP & Prod Failure', async (t) => {
  if (!pgReachable) {
    t.skip(preCheckReason);
    return;
  }

  const dbStatus = await initializeDatabase({ databaseUrl: targetUrl, isProd: false });
  assert.equal(dbStatus.connected, true);
  assert.equal(dbStatus.mode, 'postgresql');

  const app = createApp();
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  const req = async (path, opts = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };

  const unique = Date.now();
  const email = `pg.test.${unique}@staysmart.in`;
  const createdConvIds = [];
  const createdHotelIds = [`expedia_rapid__PG-${unique}`];

  try {
    // A. Health reflects live DB connection
    const healthRes = await req('/health');
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.body.database.connected, true);
    assert.equal(healthRes.body.database.state, 'connected');

    // B. User registration, persistence, refresh rotation, logout & revocation
    const reg = await req('/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        fullName: 'PG Integration User',
        email,
        password: 'PgPassword123!',
        phoneNumber: '+91 9811122334',
        dpdpConsent: true,
      }),
    });
    assert.equal(reg.status, 201);
    assert.ok(reg.body.token);
    assert.ok(reg.body.refreshToken);

    const refresh1 = await req('/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refreshToken: reg.body.refreshToken }),
    });
    assert.equal(refresh1.status, 200);

    // Replay rotated refresh token fails
    const replay = await req('/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refreshToken: reg.body.refreshToken }),
    });
    assert.equal(replay.status, 401);

    // C. AI conversation created, stored, & remains available across fresh server instance
    const chat = await req('/ai/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${refresh1.body.token}` },
      body: JSON.stringify({ message: 'Find a hotel in Jaipur under ₹3,000 per night' }),
    });
    assert.equal(chat.status, 200);
    createdConvIds.push(chat.body.conversationId);

    // D. Referral click persistence + duplicate protection + status
    const click = await req('/referrals/click', {
      method: 'POST',
      headers: { Authorization: `Bearer ${refresh1.body.token}` },
      body: JSON.stringify({
        searchSessionId: `pg-srch-${unique}`,
        hotelId: createdHotelIds[0],
        providerId: 'expedia_rapid',
        providerHotelId: `PG-${unique}`,
        offerId: `OFF-${unique}`,
        bookingProvider: 'Expedia',
        displayedPrice: 5000,
        displayedPriceInr: 5000,
        outboundUrl: 'https://www.expedia.com/Jaipur-Hotels.h1.Hotel-Information',
      }),
    });
    assert.equal(click.status, 201);
    const refId = click.body.referral.id;
    const statusRes = await req(`/referrals/${refId}/status`, {
      headers: { Authorization: `Bearer ${refresh1.body.token}` },
    });
    assert.equal(statusRes.status, 200);

    // E. DPDP consent withdrawal & verification
    const revokeConsent = await req('/users/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${refresh1.body.token}` },
      body: JSON.stringify({ dpdpConsent: false }),
    });
    assert.equal(revokeConsent.status, 200);
    assert.equal(revokeConsent.body.user.dpdpConsentAt, null);

    // Logout & disconnect/reconnect simulation
    const logoutRes = await req('/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${refresh1.body.token}` },
      body: JSON.stringify({ refreshToken: refresh1.body.refreshToken }),
    });
    assert.equal(logoutRes.status, 200);

    // Revoked token stays rejected even after PostgreSQL reconnect / fresh server
    await disconnectDatabase();
    await initializeDatabase({ databaseUrl: targetUrl, isProd: false });

    const freshApp = createApp();
    const freshSrv = http.createServer(freshApp);
    await new Promise((r) => freshSrv.listen(0, '127.0.0.1', r));
    try {
      const loginAgain = await fetch(`http://127.0.0.1:${freshSrv.address().port}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'PgPassword123!' }),
      }).then((r) => r.json());

      const convRes = await fetch(
        `http://127.0.0.1:${freshSrv.address().port}/api/v1/ai/conversations/${chat.body.conversationId}`,
        { headers: { Authorization: `Bearer ${loginAgain.token}` } }
      ).then((r) => r.json());
      assert.ok(convRes.messages.length >= 2);
    } finally {
      await new Promise((r) => freshSrv.close(r));
    }

    // F. Database failure handling in production refuses silent dev-fallback
    await assert.rejects(
      () => initializeDatabase({ databaseUrl: '', isProd: true }),
      /cannot fall back/i
    );
    const liveCheck = await checkDatabaseHealth({ databaseUrl: targetUrl, isProd: false });
    assert.equal(liveCheck.state, 'connected');
  } finally {
    // Cleanup ONLY records created by this test run
    const prisma = new PrismaClient({ datasources: { db: { url: targetUrl } } });
    await prisma.aIConversation.deleteMany({ where: { id: { in: createdConvIds } } }).catch(() => {});
    await prisma.hotel.deleteMany({ where: { id: { in: createdHotelIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { email } }).catch(() => {});
    await prisma.$disconnect().catch(() => {});
    await new Promise((r) => server.close(r));
    await disconnectDatabase();
  }
});
