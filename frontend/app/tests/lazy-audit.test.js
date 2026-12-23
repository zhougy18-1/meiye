import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLazyAuditLoader } from '../src/utils/lazyAudit.js';

const state = () => ({ data: {}, errors: {}, loading: {} });
test('creating an audit loader for a page makes zero requests; opening the same card deduplicates', async () => {
  let calls = 0;
  const s = state(), loader = createLazyAuditLoader(async id => { calls++; return [{ id }]; }, s);
  assert.equal(calls, 0);
  const a = loader.load('test-card'), b = loader.load('test-card');
  assert.equal(a, b);
  await Promise.all([a, b]);
  await loader.load('test-card');
  assert.equal(calls, 1);
  assert.equal(s.loading['test-card'], false);
});
test('successful empty audits are cached without refetching every time a row expands', async () => {
  let calls = 0;
  const s = state(), loader = createLazyAuditLoader(async () => { calls++; return []; }, s);
  await loader.load('test-card'); await loader.load('test-card');
  assert.equal(calls, 1);
  assert.deepEqual(s.data['test-card'], []);
});
test('failed audits remain visibly failed and a manual retry can recover', async () => {
  let calls = 0;
  const s = state(), loader = createLazyAuditLoader(async () => {
    if (++calls === 1) throw new Error('HTTP 429');
    return [{ action: 'VOID' }];
  }, s);
  await assert.rejects(loader.load('test-card'));
  assert.ok(s.errors['test-card']);
  assert.equal(Object.hasOwn(s.data, 'test-card'), false);
  await loader.load('test-card', { force: true });
  assert.equal(s.errors['test-card'], undefined);
  assert.equal(s.data['test-card'][0].action, 'VOID');
});
test('refresh invalidates cached audits and prevents an older response overwriting new data', async () => {
  let resolveOld, calls = 0;
  const s = state(), loader = createLazyAuditLoader(() => {
    if (++calls === 1) return new Promise(resolve => { resolveOld = resolve; });
    return Promise.resolve([{ id: 'new' }]);
  }, s);
  const old = loader.load('test-card');
  await Promise.resolve();
  loader.reset();
  await loader.load('test-card');
  resolveOld([{ id: 'old' }]); await old;
  assert.equal(s.data['test-card'][0].id, 'new');
});
