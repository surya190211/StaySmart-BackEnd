import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { authLimiter, generalLimiter } from '../src/middleware/rateLimiter.js';

function resetLimitersForTest() {
  for (const key of [
    '127.0.0.1',
    '::1',
    '::ffff:127.0.0.1',
    '198.51.100.1',
    '198.51.100.2',
    '203.0.113.10',
    '203.0.113.20',
  ]) {
    authLimiter.resetKey(key);
    generalLimiter.resetKey(key);
  }
}

test('Task 4: TRUST_PROXY rejects invalid values at startup, blocks X-Forwarded-For spoofing when off, and separates client IPs at 1 hop', async () => {
  const savedTrustProxy = env.trustProxy;
  let server;

  try {
    // 1. Documentation checks (.env.example and DEPLOYMENT_CHECKLIST.md)
    const envExample = fs.readFileSync(path.resolve('.env.example'), 'utf8');
    assert.match(envExample, /TRUST_PROXY=/, 'backend/.env.example must include TRUST_PROXY=');

    const checklist = fs.readFileSync(path.resolve('..', 'DEPLOYMENT_CHECKLIST.md'), 'utf8');
    assert.match(checklist, /TRUST_PROXY/i, 'DEPLOYMENT_CHECKLIST.md must document TRUST_PROXY hop configuration');

    // 2. Startup must reject TRUST_PROXY=true and non-whole-number values with a clear message
    for (const invalidVal of ['true', 'false', '-1', '1.5', 'loopback']) {
      const proc = spawnSync(process.execPath, ['src/config/env.js'], {
        cwd: path.resolve('.'),
        env: { ...process.env, TRUST_PROXY: invalidVal },
        encoding: 'utf8',
        timeout: 5000,
      });
      assert.notEqual(proc.status, 0, `Startup must reject TRUST_PROXY="${invalidVal}"`);
      assert.match(
        proc.stderr || proc.stdout,
        /TRUST_PROXY/i,
        `Expected clear TRUST_PROXY error message for "${invalidVal}"`
      );
    }

    // 3. When TRUST_PROXY is off (0), fake X-Forwarded-For headers must NOT bypass rate limiting
    resetLimitersForTest();
    env.trustProxy = 0;
    const appOff = createApp();
    assert.equal(appOff.get('trust proxy'), false);

    server = http.createServer(appOff);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const offPort = server.address().port;

    for (let i = 0; i < 40; i++) {
      const r = await fetch(`http://127.0.0.1:${offPort}/api/v1/auth/me`, {
        headers: { 'X-Forwarded-For': `203.0.113.${(i % 200) + 1}` },
      });
      assert.equal(r.status, 401);
    }
    const spoofedRes = await fetch(`http://127.0.0.1:${offPort}/api/v1/auth/me`, {
      headers: { 'X-Forwarded-For': '203.0.113.20' },
    });
    assert.equal(spoofedRes.status, 429, 'Fake X-Forwarded-For must be rate-limited when TRUST_PROXY is off');
    await new Promise((resolve) => server.close(resolve));
    server = null;

    // 4. When TRUST_PROXY=1 (1 hop), two different client IPs get separate limits
    resetLimitersForTest();
    env.trustProxy = 1;
    const appOneHop = createApp();
    assert.equal(appOneHop.get('trust proxy'), 1);

    server = http.createServer(appOneHop);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const hopPort = server.address().port;

    for (let i = 0; i < 40; i++) {
      const r = await fetch(`http://127.0.0.1:${hopPort}/api/v1/auth/me`, {
        headers: { 'X-Forwarded-For': '198.51.100.1' },
      });
      assert.equal(r.status, 401);
    }
    const ipALimited = await fetch(`http://127.0.0.1:${hopPort}/api/v1/auth/me`, {
      headers: { 'X-Forwarded-For': '198.51.100.1' },
    });
    assert.equal(ipALimited.status, 429, 'Client A should be rate-limited after 40 requests');

    const ipBAllowed = await fetch(`http://127.0.0.1:${hopPort}/api/v1/auth/me`, {
      headers: { 'X-Forwarded-For': '198.51.100.2' },
    });
    assert.equal(ipBAllowed.status, 401, 'Client B with a different IP should have its own separate limit');
  } finally {
    resetLimitersForTest();
    env.trustProxy = savedTrustProxy;
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  }
});
