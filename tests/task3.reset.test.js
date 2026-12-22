import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { env, validateEnvironment } from '../src/config/env.js';
import { store } from '../src/db/store.js';

test('Task 3: Password reset sends email via mockable mailer, hides existence/timing, invalidates prior tokens, and gates dev token flag', async () => {
  const savedDb = env.databaseUrl;
  const savedNodeEnv = env.nodeEnv;
  const savedIsProd = env.isProd;
  const savedExpose = env.exposeDevResetToken;
  const savedSmtp = env.smtp ? { ...env.smtp } : undefined;
  env.databaseUrl = '';

  let server;
  let mailMod = null;
  try {
    mailMod = await import('../src/utils/mailer.js');
  } catch {
    mailMod = null;
  }

  try {
    // 1. In production, validateEnvironment must clearly report missing SMTP settings
    const prodCheck = validateEnvironment({
      ...env,
      nodeEnv: 'production',
      isProd: true,
      smtp: { host: '', port: 587, secure: false, user: '', pass: '', from: '' },
    });
    const prodMessages = [...(prodCheck.errors || []), ...(prodCheck.warnings || [])].join(' ');
    assert.match(prodMessages, /SMTP/i, 'Production env validation must report missing SMTP settings');

    // 2. .env.example must document SMTP & EXPOSE_DEV_RESET_TOKEN placeholders cleanly
    const envExample = fs.readFileSync(path.resolve('.env.example'), 'utf8');
    for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'EXPOSE_DEV_RESET_TOKEN']) {
      assert.ok(envExample.includes(`${key}=`), `.env.example must contain ${key}=`);
    }

    // 3. Frontend Login.jsx must allow opening the token-entry form directly without re-requesting a reset email
    const loginSrc = fs.readFileSync(path.resolve('..', 'frontend', 'src', 'pages', 'Login.jsx'), 'utf8');
    assert.match(loginSrc, /Have a reset token/i, 'Login.jsx should let users enter an emailed reset token directly');

    // 4. Register a test user and boot app
    const testEmail = `reset-flow-${Date.now()}@example.com`;
    const user = await store.createUser({
      fullName: 'Reset Flow User',
      email: testEmail,
      hashedPassword: await bcrypt.hash('OldPassword#123', 10),
    });
    assert.ok(user?.id);

    const app = createApp();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    // Mock mailer if present (capturing sent emails & testing slow/failing SMTP)
    const sentEmails = [];
    let mailShouldFail = false;
    let mailDelayMs = 0;
    const origError = console.error;
    const origLog = console.log;
    const loggedLines = [];
    console.error = (...args) => loggedLines.push(args.map(String).join(' '));
    console.log = (...args) => loggedLines.push(args.map(String).join(' '));

    try {
      if (mailMod?.setMailSenderForTesting) {
        mailMod.setMailSenderForTesting(async ({ to, resetToken, subject, text }) => {
          if (mailDelayMs > 0) await new Promise((r) => setTimeout(r, mailDelayMs));
          if (mailShouldFail) throw new Error('Simulated SMTP connection error');
          sentEmails.push({ to, resetToken, subject, text });
        });
      }

      // 5. Default development mode WITHOUT EXPOSE_DEV_RESET_TOKEN=true:
      //    must NOT return devResetToken, must return identical payload for unknown email, and must call mailer
      env.nodeEnv = 'development';
      env.isProd = false;
      env.exposeDevResetToken = false;

      const existingRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: testEmail }),
      });
      const unknownRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'nobody-registered@example.com' }),
      });
      assert.equal(existingRes.status, 200);
      assert.equal(unknownRes.status, 200);
      const existingJson = await existingRes.json();
      const unknownJson = await unknownRes.json();
      assert.equal(existingJson.devResetToken, undefined, 'Must not return devResetToken unless EXPOSE_DEV_RESET_TOKEN=true');
      assert.deepEqual(existingJson, unknownJson, 'Response body must not reveal whether account exists');

      // Allow fire-and-forget microtask to invoke mock sender
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(sentEmails.length, 1, 'Mailer must be called once for existing account');
      const token1 = sentEmails[0].resetToken;
      assert.ok(token1 && token1.length >= 16);

      // 6. Slow / failing SMTP must NOT return 500 AND must NOT delay HTTP response
      mailDelayMs = 250;
      mailShouldFail = true;
      const t0 = Date.now();
      const slowFailRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: testEmail }),
      });
      const elapsed = Date.now() - t0;
      assert.equal(slowFailRes.status, 200);
      assert.deepEqual(await slowFailRes.json(), unknownJson, 'Failed SMTP must still return identical response');
      assert.ok(elapsed < 180, `SMTP delay (${elapsed}ms) must not block HTTP response`);

      await new Promise((r) => setTimeout(r, 280));
      mailShouldFail = false;
      mailDelayMs = 0;

      // 7. EXPOSE_DEV_RESET_TOKEN=true returns devResetToken ONLY when NODE_ENV !== 'production'
      env.exposeDevResetToken = true;
      env.nodeEnv = 'development';
      env.isProd = false;
      const devExposeRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: testEmail }),
      });
      await new Promise((r) => setTimeout(r, 20));
      const devExposeJson = await devExposeRes.json();
      assert.ok(devExposeJson.devResetToken, 'Expected devResetToken when EXPOSE_DEV_RESET_TOKEN=true and not production');
      const token2 = devExposeJson.devResetToken;

      // Production MUST suppress devResetToken even if EXPOSE_DEV_RESET_TOKEN=true
      env.nodeEnv = 'production';
      env.isProd = true;
      const prodRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: testEmail }),
      });
      await new Promise((r) => setTimeout(r, 20));
      const prodJson = await prodRes.json();
      assert.equal(prodJson.devResetToken, undefined, 'Production must NEVER expose devResetToken');
      const latestSentToken = sentEmails[sentEmails.length - 1].resetToken;

      // 8. Earlier unused tokens (token1, token2) MUST be invalidated by newer reset request
      const staleResetRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: token1, newPassword: 'BrandNewPassword#1' }),
      });
      assert.equal(staleResetRes.status, 400);

      const stale2Res = await fetch(`http://127.0.0.1:${port}/api/v1/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: token2, newPassword: 'BrandNewPassword#1' }),
      });
      assert.equal(stale2Res.status, 400);

      const validResetRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: latestSentToken, newPassword: 'BrandNewPassword#1' }),
      });
      assert.equal(validResetRes.status, 200);

      // 9. Verify zero logs ever printed any reset token or email body
      const allLogs = loggedLines.join('\n');
      assert.equal(allLogs.includes(token1), false);
      assert.equal(allLogs.includes(latestSentToken), false);
    } finally {
      console.error = origError;
      console.log = origLog;
      if (mailMod?.resetMailSenderForTesting) mailMod.resetMailSenderForTesting();
    }
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    env.databaseUrl = savedDb;
    env.nodeEnv = savedNodeEnv;
    env.isProd = savedIsProd;
    env.exposeDevResetToken = savedExpose;
    if (savedSmtp !== undefined) env.smtp = savedSmtp;
  }
});
