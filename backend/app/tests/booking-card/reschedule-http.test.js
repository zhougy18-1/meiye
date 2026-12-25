import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import db from '../../src/db/prisma.js';

const url = new URL(process.env.DATABASE_URL || '');
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(url.hostname, '127.0.0.1'); assert.equal(url.port, '13371');
assert.equal(url.pathname, '/m77_booking_card_test_20261224');
assert.equal(process.env.SMS_PROVIDER, 'mock');
const base = 'http://127.0.0.1:13372/api', marker = `resch-${randomUUID().slice(0, 16)}`;
const staffIds = [0, 1, 2].map(i => `${marker}-staff-${i}`), ids = [];
let admin, manager, stylist, cashier;
const call = async (path, method = 'GET', body, token = admin) => {
  const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, ...(body && { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json() };
};
const snapshot = row => ({ appointmentTime: new Date(row.appointmentTime).toISOString(), endTime: row.endTime ? new Date(row.endTime).toISOString() : null, assignedStaffId: row.assignedStaffId || null, status: row.status });
const time = hour => `2035-08-15T${String(hour).padStart(2, '0')}:00:00.000Z`;
async function make(extra = {}) {
  const id = `${marker}-${ids.length}`; ids.push(id);
  return db.appointment.create({ data: { id, customerName: '虚构改期客户', customerPhone: '00000000000', appointmentTime: new Date(time(1)), endTime: new Date(time(2)), services: { connect: [{ id: 'svc00001' }] }, ...extra } });
}
const payload = (row, extra = {}) => ({ appointmentTime: time(4), endTime: time(5), assignedStaffId: staffIds[0], expectedSchedule: snapshot(row), ...extra });
before(async () => {
  admin = (await call('/auth/login', 'POST', { username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD }, null)).body.accessToken;
  manager = (await call('/auth/login', 'POST', { username: process.env.MANAGER_USERNAME, password: process.env.MANAGER_PASSWORD }, null)).body.accessToken;
  assert.ok(admin); assert.ok(manager);
  for (const [i, id] of staffIds.entries()) await db.staff.create({ data: { id, name: `虚构改期美容师${i}`, position: '美容师', canPerformService: true, ...(i === 2 && { status: 'INACTIVE' }) } });
  for (const role of ['STYLIST', 'CASHIER']) {
    const username = `${marker}-${role}`;
    await db.user.create({ data: { username, password: await bcrypt.hash('local-test-only-123', 4), role, staffId: staffIds[role === 'STYLIST' ? 0 : 1] } });
    const token = (await call('/auth/login', 'POST', { username, password: 'local-test-only-123' }, null)).body.accessToken;
    assert.ok(token); if (role === 'STYLIST') stylist = token; else cashier = token;
  }
});
after(async () => {
  await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS reschedule_audit_failure');
  const owned = await db.appointment.findMany({ where: { OR: [{ id: { in: ids } }, { customerName: marker }] }, select: { id: true } });
  const allIds = owned.map(row => row.id);
  await db.appointmentRequest.deleteMany({ where: { appointmentId: { in: allIds } } });
  await db.actionLog.deleteMany({ where: { targetId: { in: allIds } } });
  await db.appointment.deleteMany({ where: { id: { in: allIds } } });
  await db.packageHolding.deleteMany({ where: { requestKey: `${marker}-holding` } });
  const users = await db.user.findMany({ where: { username: { startsWith: marker } }, select: { id: true } });
  await db.refreshToken.deleteMany({ where: { userId: { in: users.map(u => u.id) } } });
  await db.user.deleteMany({ where: { id: { in: users.map(u => u.id) } } });
  await db.staff.deleteMany({ where: { id: { in: staffIds } } });
  assert.equal(await db.appointment.count({ where: { id: { in: allIds } } }), 0);
  await db.$disconnect();
});

test('owner changes date/time/stylist atomically; retry has one before/after audit', async () => {
  const row = await make({ assignedStaffId: staffIds[0] });
  const data = payload(row, { appointmentTime: '2035-08-16T04:00:00.000Z', endTime: '2035-08-16T05:00:00.000Z', assignedStaffId: staffIds[1] });
  const changed = await call(`/appointments/${row.id}/schedule`, 'PATCH', data);
  assert.equal(changed.status, 200); assert.equal(changed.body.assignedStaffId, staffIds[1]);
  assert.equal(changed.body.appointmentTime, data.appointmentTime); assert.equal(changed.body.services[0].id, 'svc00001');
  assert.equal((await call(`/appointments/${row.id}/schedule`, 'PATCH', data)).status, 200);
  const logs = await db.actionLog.findMany({ where: { targetId: row.id, path: 'business:appointment-reschedule' } });
  assert.equal(logs.length, 1); assert.deepEqual(logs[0].beforeState, snapshot(row));
  assert.equal(logs[0].afterState.assignedStaffId, staffIds[1]); assert.ok(logs[0].completedAt);
});
test('manager may move to unassigned, named staff remains available, own slot is excluded', async () => {
  const row = await make({ assignedStaffId: staffIds[0] });
  let result = await call(`/appointments/${row.id}/schedule`, 'PATCH', payload(row, { appointmentTime: time(1), endTime: '2035-08-15T02:30:00.000Z' }), manager);
  assert.equal(result.status, 200);
  result = await call(`/appointments/${row.id}/schedule`, 'PATCH', payload(result.body, { appointmentTime: time(1), endTime: time(2), assignedStaffId: null }), manager);
  assert.equal(result.status, 200); assert.equal(result.body.assignedStaffId, null);
});
test('stylist, cashier and anonymous cannot reschedule; manager status flow is retained', async () => {
  const row = await make();
  for (const token of [stylist, cashier]) assert.equal((await call(`/appointments/${row.id}/schedule`, 'PATCH', payload(row), token)).status, 403);
  assert.equal((await call(`/appointments/${row.id}/schedule`, 'PATCH', payload(row), null)).status, 401);
  assert.equal((await call(`/appointments/${row.id}/status`, 'PATCH', { status: 'CONFIRMED' }, manager)).status, 200);
});
test('overlap is rejected without changes; adjacent slot is permitted', async () => {
  await make({ appointmentTime: new Date(time(6)), endTime: new Date(time(7)), assignedStaffId: staffIds[0] });
  const row = await make();
  assert.equal((await call(`/appointments/${row.id}/schedule`, 'PATCH', payload(row, { appointmentTime: time(6), endTime: time(7) }))).status, 409);
  assert.equal((await db.appointment.findUnique({ where: { id: row.id } })).assignedStaffId, null);
  assert.equal((await call(`/appointments/${row.id}/schedule`, 'PATCH', payload(row, { appointmentTime: time(7), endTime: time(8) }))).status, 200);
});
test('two concurrent updates competing for a stylist produce one success and one conflict', async () => {
  const rows = await Promise.all([make(), make()]);
  const results = await Promise.all(rows.map(row => call(`/appointments/${row.id}/schedule`, 'PATCH', payload(row, { appointmentTime: time(9), endTime: time(10) }))));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.equal(await db.appointment.count({ where: { id: { in: rows.map(row => row.id) }, assignedStaffId: staffIds[0] } }), 1);
});
test('concurrent create and reschedule share the staff lock', async () => {
  const row = await make();
  const results = await Promise.all([
    call(`/appointments/${row.id}/schedule`, 'PATCH', payload(row, { appointmentTime: time(11), endTime: time(12) })),
    call('/appointments', 'POST', { requestKey: `${marker}-create`, customerName: marker, customerPhone: '00000000000', appointmentTime: time(11), endTime: time(12), assignedStaffId: staffIds[0], serviceIds: ['svc00001'] }),
  ]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
});
test('stale form cannot overwrite a later edit', async () => {
  const row = await make();
  const initial = payload(row, { assignedStaffId: staffIds[1], appointmentTime: time(13), endTime: time(14) });
  assert.equal((await call(`/appointments/${row.id}/schedule`, 'PATCH', initial)).status, 200);
  const stale = await call(`/appointments/${row.id}/schedule`, 'PATCH', payload(row, { assignedStaffId: null }));
  assert.equal(stale.status, 409); assert.match(stale.body.message, /其他人修改/);
});
test('finished, expired and in-service bookings cannot change financial/service history', async () => {
  for (const status of ['IN_SERVICE', 'COMPLETED', 'BILLED', 'EXPIRED', 'CANCELLED', 'NO_SHOW']) {
    const row = await make({ status });
    assert.equal((await call(`/appointments/${row.id}/schedule`, 'PATCH', payload(row))).status, 409);
  }
});
test('invalid times and staff are rejected; extra fields cannot change customer or project', async () => {
  const row = await make();
  for (const data of [payload(row, { endTime: time(3) }), payload(row, { appointmentTime: 'not-a-date' }), payload(row, { assignedStaffId: staffIds[2] }), payload(row, { assignedStaffId: 'absent' })]) {
    assert.equal((await call(`/appointments/${row.id}/schedule`, 'PATCH', data)).status, 400);
  }
  const protectedFields = await call(`/appointments/${row.id}/schedule`, 'PATCH', payload(row, { memberId: 'change-customer', serviceIds: ['absent'] }));
  assert.equal(protectedFields.status, 200);
  assert.equal(protectedFields.body.memberId, null);
  assert.equal(protectedFields.body.services[0].id, 'svc00001');
  assert.equal((await call('/appointments/absent/schedule', 'PATCH', payload(row))).status, 404);
});
test('legacy end-time null is supported and original bed conflict excludes self', async () => {
  const row = await make({ endTime: null, bedId: 'B1' });
  assert.equal((await call(`/appointments/${row.id}/schedule`, 'PATCH', payload(row, { appointmentTime: time(1), endTime: time(2), assignedStaffId: null }))).status, 200);
  const other = await make({ appointmentTime: new Date(time(4)), bedId: 'B1' });
  const result = await call(`/appointments/${row.id}/schedule`, 'PATCH', payload(await db.appointment.findUnique({ where: { id: row.id } }), { assignedStaffId: null }));
  assert.equal(result.status, 409); assert.match(result.body.message, /床位/);
  assert.ok(other.id);
});
test('audit failure rolls back schedule, then recovery saves before and after', async () => {
  const row = await make();
  const data = payload(row, { appointmentTime: '2035-08-17T04:00:00.000Z', endTime: '2035-08-17T05:00:00.000Z' });
  await db.$executeRawUnsafe("CREATE TRIGGER reschedule_audit_failure BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path = 'business:appointment-reschedule' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'isolated audit failure'; END IF; END");
  try {
    assert.equal((await call(`/appointments/${row.id}/schedule`, 'PATCH', data)).status, 500);
    assert.deepEqual(snapshot(await db.appointment.findUnique({ where: { id: row.id } })), snapshot(row));
  } finally { await db.$executeRawUnsafe('DROP TRIGGER reschedule_audit_failure'); }
  assert.equal((await call(`/appointments/${row.id}/schedule`, 'PATCH', data)).status, 200);
});

test('moving a linked package past expiry is refused without changing remaining uses', async () => {
  const holding = await db.packageHolding.create({ data: {
    id: `${marker}-holding`, memberId: 'm7700001', planId: 'demo-plan-001', planName: '虚构改期套餐',
    totalUses: 2, remainingUses: 2, paidAmount: 100, paymentMethod: 'CASH',
    createdBy: 'test', createdByName: 'test', requestKey: `${marker}-holding`, expiresAt: new Date('2035-08-20T00:00:00Z'),
  } });
  const row = await make({ memberId: 'm7700001', packageHoldingId: holding.id });
  const result = await call(`/appointments/${row.id}/schedule`, 'PATCH', payload(row, {
    appointmentTime: '2035-08-21T01:00:00.000Z', endTime: '2035-08-21T02:00:00.000Z',
  }));
  assert.equal(result.status, 409); assert.match(result.body.message, /套餐/);
  assert.equal((await db.packageHolding.findUnique({ where: { id: holding.id } })).remainingUses, 2);
  assert.deepEqual(snapshot(await db.appointment.findUnique({ where: { id: row.id } })), snapshot(row));
});

test('concurrent retries of one appointment creation complete once with one business audit', async () => {
  const body = { requestKey: `${marker}-replay`, customerName: marker, customerPhone: '00000000000',
    appointmentTime: '2035-08-25T01:00:00.000Z', endTime: '2035-08-25T02:00:00.000Z',
    assignedStaffId: staffIds[1], serviceIds: ['svc00001'] };
  const results = await Promise.all(Array.from({ length: 6 }, () => call('/appointments', 'POST', body)));
  assert.deepEqual(results.map(result => result.status), Array(6).fill(200));
  const appointmentId = results[0].body.id;
  assert.equal(new Set(results.map(result => result.body.id)).size, 1);
  assert.equal(await db.appointmentRequest.count({ where: { requestKey: body.requestKey } }), 1);
  assert.equal(await db.actionLog.count({ where: { targetId: appointmentId, path: 'business:appointment-create' } }), 1);
});
