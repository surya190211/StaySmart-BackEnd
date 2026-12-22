import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { store } from '../src/db/store.js';
import { registerSchema } from '../src/utils/validation.js';

test('Task 2: DPDP consent requires explicit opt-in (off by default across backend & frontend) while registration & dashboard toggle work', async () => {
  const savedDb = env.databaseUrl;
  env.databaseUrl = '';
  let server;

  try {
    // 1. Zod registerSchema without dpdpConsent must default to false (not true)
    const parsedOmitted = registerSchema.parse({
      fullName: 'No Consent User',
      email: 'no-consent-zod@example.com',
      password: 'Password#123',
    });
    assert.equal(parsedOmitted.dpdpConsent, false);

    // 2. Direct store.createUser without dpdpConsentAt must store null (not new Date())
    const directUser = await store.createUser({
      fullName: 'Direct Create User',
      email: `direct-${Date.now()}@example.com`,
      hashedPassword: 'hashed-password',
    });
    assert.equal(directUser.dpdpConsentAt, null);

    // 3. Frontend defaults in authService.js and Register.jsx must be unticked/false by default
    const frontendDir = path.resolve('..', 'frontend', 'src');
    const authServiceSrc = fs.readFileSync(path.join(frontendDir, 'services', 'authService.js'), 'utf8');
    const registerSrc = fs.readFileSync(path.join(frontendDir, 'pages', 'Register.jsx'), 'utf8');
    assert.doesNotMatch(authServiceSrc, /dpdpConsent\s*=\s*true/);
    assert.match(authServiceSrc, /dpdpConsent\s*=\s*false/);
    assert.doesNotMatch(registerSrc, /useState\(true\)/);
    assert.match(registerSrc, /const\s+\[dpdpConsent,\s*setDpdpConsent\]\s*=\s*useState\(false\)/);

    // 4. HTTP POST /api/v1/auth/register without dpdpConsent succeeds with dpdpConsentAt: null,
    //    and dashboard PUT /api/v1/users/profile can later grant & withdraw consent cleanly.
    const app = createApp();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    const omittedRegRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Unticked Default User',
        email: `unticked-${Date.now()}@example.com`,
        password: 'Password#123',
      }),
    });
    assert.equal(omittedRegRes.status, 201);
    const omittedRegJson = await omittedRegRes.json();
    assert.equal(omittedRegJson.user.dpdpConsentAt, null);

    // Dashboard grant consent
    const grantRes = await fetch(`http://127.0.0.1:${port}/api/v1/users/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${omittedRegJson.token}`,
      },
      body: JSON.stringify({ dpdpConsent: true }),
    });
    assert.equal(grantRes.status, 200);
    const grantJson = await grantRes.json();
    assert.ok(grantJson.user.dpdpConsentAt, 'Dashboard grant must set dpdpConsentAt');

    // Dashboard withdraw consent
    const withdrawRes = await fetch(`http://127.0.0.1:${port}/api/v1/users/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${omittedRegJson.token}`,
      },
      body: JSON.stringify({ dpdpConsent: false }),
    });
    assert.equal(withdrawRes.status, 200);
    const withdrawJson = await withdrawRes.json();
    assert.equal(withdrawJson.user.dpdpConsentAt, null, 'Dashboard withdrawal must clear dpdpConsentAt');

    // Explicit opt-in at registration still records consent
    const optedInRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Explicit OptIn User',
        email: `optin-${Date.now()}@example.com`,
        password: 'Password#123',
        dpdpConsent: true,
      }),
    });
    assert.equal(optedInRes.status, 201);
    const optedInJson = await optedInRes.json();
    assert.ok(optedInJson.user.dpdpConsentAt, 'Explicit dpdpConsent: true must store dpdpConsentAt');
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    env.databaseUrl = savedDb;
  }
});
