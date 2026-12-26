import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deleteExpiredAppointment } from '../../src/services/appointmentDelete.js';

const owner = { id: 'test-owner', username: '虚构老板', role: 'ADMIN' };
function fixture(extra = {}, options = {}) {
  const state = { row: { id: 'expired', status: 'EXPIRED', deletedAt: null, memberId: 'fictional-member', appointmentTime: new Date('2045-01-01T01:00:00Z'), ...extra }, audits: [] };
  const db = { $transaction: async callback => {
    const original = structuredClone(state);
    try { return await callback({
      $queryRaw: async () => [],
      appointment: { findUnique: async () => state.row, update: async ({ data }) => (Object.assign(state.row, data)) },
      packageUsage: { count: async () => options.usages || 0 },
      actionLog: { findFirst: async () => options.checkout ? { id: 'history' } : null, create: async ({ data }) => {
        if (options.auditFailure) throw new Error('injected audit failure');
        state.audits.push(data);
      } },
    }); } catch (error) { Object.assign(state, original); throw error; }
  } };
  return { state, db };
}
test('expired appointment soft deletion retains its status, records actor and one audit, and retries safely', async () => {
  const { db, state } = fixture();
  assert.deepEqual(await deleteExpiredAppointment(db, 'expired', owner), { id: 'expired', deleted: true });
  assert.equal(state.row.status, 'EXPIRED'); assert.ok(state.row.deletedAt); assert.equal(state.row.deletedBy, owner.id);
  assert.equal(state.audits[0].path, 'business:appointment-delete'); assert.equal(state.audits[0].method, 'DELETE');
  await deleteExpiredAppointment(db, 'expired', owner); assert.equal(state.audits.length, 1);
});
test('manager may delete; stylist, cashier, anonymous and unknown roles cannot', async () => {
  assert.equal((await deleteExpiredAppointment(fixture().db, 'expired', { ...owner, role: 'MANAGER' })).deleted, true);
  for (const role of ['STYLIST', 'CASHIER', 'ASSISTANT', undefined]) {
    const { db, state } = fixture();
    await assert.rejects(deleteExpiredAppointment(db, 'expired', { ...owner, role }), error => error.statusCode === 403);
    assert.equal(state.row.deletedAt, null);
  }
});
test('all non-EXPIRED states are rejected including legacy cancellation/no-show', async () => {
  for (const status of ['PENDING','CONFIRMED','ARRIVED','IN_SERVICE','COMPLETED','BILLED','CANCELLED','NO_SHOW']) {
    const { db, state } = fixture({ status });
    await assert.rejects(deleteExpiredAppointment(db, 'expired', owner), error => error.statusCode === 409);
    assert.equal(state.row.deletedAt, null); assert.equal(state.audits.length, 0);
  }
});
test('current checkout, any usage including reversed usage, or historical checkout blocks deletion', async () => {
  for (const [row, options] of [[{ transactionId: 'sale' }, {}], [{}, { usages: 1 }], [{}, { checkout: true }]]) {
    const { db, state } = fixture(row, options);
    await assert.rejects(deleteExpiredAppointment(db, 'expired', owner), error => error.statusCode === 409);
    assert.equal(state.row.deletedAt, null); assert.equal(state.audits.length, 0);
  }
});
test('audit failure rolls the deletion back in the same transaction', async () => {
  const { db, state } = fixture({}, { auditFailure: true });
  await assert.rejects(deleteExpiredAppointment(db, 'expired', owner), /injected audit failure/);
  assert.equal(state.row.deletedAt, null); assert.equal(state.audits.length, 0);
});
test('missing appointment returns 404', async () => {
  const { db, state } = fixture(); state.row = null;
  await assert.rejects(deleteExpiredAppointment(db, 'missing', owner), error => error.statusCode === 404);
});
