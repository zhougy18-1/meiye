import { test } from 'node:test';
import assert from 'node:assert/strict';

test('existing WeChat publisher cannot send from test environment even with configured URL', async () => {
  const saved = { mode: process.env.NODE_ENV, url: process.env.WXPUSH_URL, token: process.env.WXPUSH_TOKEN, fetch: globalThis.fetch };
  try {
    process.env.NODE_ENV = 'test';
    process.env.WXPUSH_URL = 'https://invalid.example.test/send';
    process.env.WXPUSH_TOKEN = 'fictional-test-token';
    globalThis.fetch = () => { throw new Error('network must not be called'); };
    const { sendNotification } = await import('../../src/utils/wxpush.js');
    assert.deepEqual(await sendNotification({ name: 'fictional' }), {success:false,reason:'disabled_in_test'});
  } finally {
    if (saved.mode === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved.mode;
    if (saved.url === undefined) delete process.env.WXPUSH_URL; else process.env.WXPUSH_URL = saved.url;
    if (saved.token === undefined) delete process.env.WXPUSH_TOKEN; else process.env.WXPUSH_TOKEN = saved.token;
    globalThis.fetch = saved.fetch;
  }
});
