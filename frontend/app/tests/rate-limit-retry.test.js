import { test } from 'node:test';
import assert from 'node:assert/strict';
import axios from 'axios';
import { createRateLimitPolicy, retryAfterMs } from '../src/utils/rateLimitRetry.js';

const limited = (config, value = '2') => Object.assign(new Error('limited'), {
  config, response: { status: 429, headers: { 'retry-after': value } },
});
function fixture() {
  let time = 0;
  const notices = [], delays = [];
  const policy = createRateLimitPolicy({
    now: () => time, notify: message => notices.push(message),
    pause: async ms => { delays.push(ms); time += ms; },
  });
  return { policy, notices, delays };
}

test('Retry-After supports seconds, HTTP dates, missing and malformed headers', () => {
  assert.equal(retryAfterMs({ 'retry-after': '17' }, 0), 17000);
  assert.equal(retryAfterMs({ 'Retry-After': new Date(30000).toUTCString() }, 0), 30000);
  assert.equal(retryAfterMs(new axios.AxiosHeaders({ 'retry-after': '3' }), 0), 3000);
  assert.equal(retryAfterMs({}, 0), 2000);
  assert.equal(retryAfterMs({ 'retry-after': 'invalid' }, 0), 2000);
  assert.equal(retryAfterMs({ 'retry-after': '0' }, 0), 1000);
});

test('ordinary GET retries once after the server delay using the same query and token', async () => {
  const f = fixture();
  const config = { method: 'get', url: '/members', params: { page: 1 }, headers: { Authorization: 'test-token' } };
  const result = await f.policy.handle(limited(config, '17'), async next => {
    assert.equal(next._rateLimitRetries, 1);
    assert.deepEqual(next.params, config.params);
    assert.deepEqual(next.headers, config.headers);
    return 'ok';
  });
  assert.equal(result, 'ok');
  assert.deepEqual(f.delays, [17000]);
  assert.equal(f.notices.length, 1);
});

test('a second 429 is rejected instead of forming a retry loop', async () => {
  const f = fixture();
  const error = limited({ method: 'get', url: '/members', _rateLimitRetries: 1 });
  await assert.rejects(f.policy.handle(error, () => assert.fail('must not retry')), e => e === error);
  assert.deepEqual(f.delays, []);
});

test('purchase, debit, refunds and all writes are never automatically replayed', async () => {
  const f = fixture();
  for (const method of ['post', 'put', 'patch', 'delete']) {
    const config = { method, url: '/packages/holdings/test/redeem', data: { requestKey: 'same-operation' } };
    const error = limited(config);
    await assert.rejects(f.policy.handle(error, () => assert.fail('write replay')), e => e === error);
    assert.equal(config.data.requestKey, 'same-operation');
  }
  assert.equal(f.notices.length, 1, 'concurrent failures show one notice per cooldown');
  assert.deepEqual(f.delays, []);
});

test('auth refresh and captcha limits neither retry nor emit a login-state-changing action', async () => {
  const f = fixture();
  for (const config of [{ method: 'post', url: '/auth/refresh' }, { method: 'get', url: '/auth/captcha' }]) {
    await assert.rejects(f.policy.handle(limited(config), () => assert.fail('auth replay')));
  }
  assert.equal(f.notices.length, 0);
  assert.deepEqual(f.delays, []);
});

test('long cooldowns and errors without a request config fail without timers', async () => {
  const f = fixture();
  await assert.rejects(f.policy.handle(limited({ method: 'get', url: '/members' }, '120'), () => assert.fail('long retry')));
  await assert.rejects(f.policy.handle(limited(undefined), () => assert.fail('missing config')));
  assert.deepEqual(f.delays, []);
});

test('an aborted read is not replayed after backoff', async () => {
  const f = fixture();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(f.policy.handle(limited({ method: 'get', url: '/members', signal: controller.signal }),
    () => assert.fail('cancelled retry')), { code: 'ERR_CANCELED' });
});

test('real Axios interceptor obeys backoff, unwraps the retry result and stops after two attempts', async () => {
  const f = fixture();
  let attempts = 0;
  const client = axios.create({ adapter: async config => {
    attempts++;
    if (attempts === 1) throw limited(config, '4');
    return { status: 200, data: { ok: true }, config, headers: {} };
  } });
  client.interceptors.response.use(r => r.data, e => f.policy.handle(e, config => client(config)));
  assert.deepEqual(await client.get('/members'), { ok: true });
  assert.equal(attempts, 2);
  assert.deepEqual(f.delays, [4000]);
});
