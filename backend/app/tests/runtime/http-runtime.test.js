import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import prisma from '../../src/db/prisma.js';

// This suite launches the real app and uses a dedicated, synthetic database.
const url = new URL(process.env.DATABASE_URL || '');
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.port, '13371');
assert.equal(url.pathname, '/m77_runtime_test_20261224');
assert.equal(process.env.SMS_PROVIDER, 'mock');
assert.equal(process.env.WECHAT_MOCK_ENABLED, 'false');
const cwd = fileURLToPath(new URL('../../', import.meta.url));
const allowed = 'http://127.0.0.1:15176';
const children = [];
let app, token;

async function launch(port, max) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.js'], {
    cwd, env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), RATE_LIMIT_MAX: String(max), CORS_ORIGIN: allowed },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const item = { child, logs: '', base: `http://127.0.0.1:${port}/api` };
  children.push(item);
  child.stdout.on('data', chunk => { item.logs += chunk; });
  child.stderr.on('data', chunk => { item.logs += chunk; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { clearInterval(poll); reject(new Error('Local app startup timed out')); }, 15000);
    const poll = setInterval(() => {
      if (item.logs.includes('服务器启动成功')) { clearTimeout(timer); clearInterval(poll); resolve(); }
      else if (child.exitCode !== null) { clearTimeout(timer); clearInterval(poll); reject(new Error('Local app exited before listening')); }
    }, 20);
  });
  return item;
}

before(async () => {
  app = await launch(13472, 10000);
  const response = await fetch(`${app.base}/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD }),
  });
  assert.equal(response.status, 200);
  token = (await response.json()).accessToken;
  assert.ok(token);
});

after(async () => {
  for (const { child } of children) {
    if (child.exitCode !== null) continue;
    const closed = once(child, 'exit');
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    await closed;
    clearTimeout(timer);
  }
  await prisma.$disconnect();
});

test('member pagination survives 40 simultaneous responses with real async onSend hooks', async () => {
  const responses = await Promise.all(Array.from({ length: 40 }, (_, i) => fetch(`${app.base}/members?page=${i % 2 + 1}&pageSize=2`, { headers: { authorization: `Bearer ${token}` } })));
  for (const response of responses) {
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(Array.isArray(body.data));
    assert.equal(body.total, 3);
  }
});

test('captcha SVG and session cookies survive 20 async audit writes, completed before response', async () => {
  const responses = await Promise.all(Array.from({ length: 20 }, () => fetch(`${app.base}/auth/captcha`)));
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /image\/svg\+xml/);
    assert.ok(response.headers.get('set-cookie')?.includes('sessionId='));
    assert.match(await response.text(), /<svg/);
  }
  assert.ok(await prisma.actionLog.count({ where: { path: '/api/auth/captcha', statusCode: 200, completedAt: { not: null } } }) >= 20);
});

test('disallowed CORS origin gets 403 for refresh and preflight without permitting that origin', async () => {
  for (const method of ['POST', 'OPTIONS']) {
    const response = await fetch(`${app.base}/auth/refresh`, { method, headers: { origin: 'https://untrusted.invalid', ...(method === 'OPTIONS' ? { 'access-control-request-method': 'POST' } : {}) } });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
    assert.match((await response.json()).message, /Not allowed by CORS/);
  }
});

test('allowed origin retains CORS credentials; unauthenticated refresh is 401 rather than CORS failure', async () => {
  const response = await fetch(`${app.base}/auth/refresh`, { method: 'POST', headers: { origin: allowed, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('access-control-allow-origin'), allowed);
  assert.equal(response.headers.get('access-control-allow-credentials'), 'true');
  await response.arrayBuffer();
  const direct = await fetch(`${app.base}/auth/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(direct.status, 401);
  await direct.arrayBuffer();
});

test('server rate limit is still enforced and returns Retry-After', async () => {
  const limited = await launch(13473, 5);
  // Health is registered on the root scope; use the real public config plugin
  // route to exercise the existing global API rate limiter.
  const responses = await Promise.all(Array.from({ length: 7 }, () => fetch(`${limited.base}/configs`)));
  assert.equal(responses.filter(response => response.status === 200).length, 5);
  assert.equal(responses.filter(response => response.status === 429).length, 2);
  for (const response of responses) {
    if (response.status === 429) assert.ok(Number(response.headers.get('retry-after')) > 0);
    await response.arrayBuffer();
  }
});

test('real server logs have no repeated response errors or internal completion 500s', async () => {
  assert.doesNotMatch(app.logs, /ERR_HTTP_HEADERS_SENT|FST_ERR_REP_ALREADY_SENT|headers after they are sent|Reply was already sent/i);
  const entries = app.logs.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  assert.equal(entries.filter(entry => entry.res?.statusCode >= 500).length, 0);
  assert.ok(entries.some(entry => entry.code === 'CORS_ORIGIN_DENIED' && entry.level === 40));
});
