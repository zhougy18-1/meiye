import { test } from 'node:test';
import assert from 'node:assert/strict';
import { logRequest } from '../../src/utils/logRequest.js';

test('request logs omit booking code, tokens and other query data', () => {
  const result = logRequest({ method: 'POST', url: '/api/public/booking?code=secret-test-code&token=secret-test-token', headers: { authorization: 'secret-test-header' }, socket: { remoteAddress: '127.0.0.1' } });
  assert.equal(result.url, '/api/public/booking');
  assert.doesNotMatch(JSON.stringify(result), /secret-test/);
});
