import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import db from '../../src/db/prisma.js';
import { getAppointmentSettlement, getAppointmentSettlements } from '../../src/services/appointmentSettlement.js';

const database = new URL(process.env.DATABASE_URL || '');
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(database.hostname, '127.0.0.1'); assert.equal(database.port, '13371');
assert.equal(database.pathname, '/m77_booking_card_test_20261224');
assert.equal(process.env.SMS_PROVIDER, 'mock'); assert.equal(process.env.WECHAT_MOCK_ENABLED, 'false');
const base = 'http://127.0.0.1:13372/api', marker = `settle-${randomUUID().slice(0,12)}`;
const memberId = `${marker}-member`, staffId = `${marker}-staff`, typeId = `${marker}-type`, cardId = `${marker}-card`;
const services = [`${marker}-service-a`, `${marker}-service-b`], plans = [`${marker}-plan-a`, `${marker}-plan-b`];
const appointmentIds = [], holdingIds = [];
let owner;
const call = async (path, method = 'GET', body) => {
  const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(owner && { authorization: `Bearer ${owner}` }) }, ...(body && { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json() };
};
const snapshot = row => ({ appointmentTime: row.appointmentTime.toISOString(), endTime: row.endTime?.toISOString() || null, assignedStaffId: row.assignedStaffId, status: row.status, serviceIds: row.services.map(service => service.id) });
async function readyAppointment() {
  const id = `${marker}-appt-${appointmentIds.length}`; appointmentIds.push(id);
  const day = String(appointmentIds.length).padStart(2, '0');
  const initial = await db.appointment.create({ data: {
    id, memberId, assignedStaffId: staffId, customerName: '虚构追加结算客户', customerPhone: '00000000000',
    appointmentTime: new Date(`2038-09-${day}T02:00:00Z`), endTime: new Date(`2038-09-${day}T03:00:00Z`),
    status: 'IN_SERVICE', services: { connect: [{ id: services[0] }] },
  }, include: { services: true } });
  const appended = await call(`/appointments/${id}/services`, 'PATCH', {
    serviceIds: [services[1]], additionalMinutes: 30, expectedAppointment: snapshot(initial),
  });
  assert.equal(appended.status, 200, appended.body.message);
  assert.equal(appended.body.id, initial.id);
  assert.equal((await call(`/appointments/${id}/status`, 'PATCH', { status: 'COMPLETED' })).status, 200);
  return db.appointment.findUnique({ where: { id }, include: { services: true } });
}
async function holding(serviceIndex = 0) {
  const id = `${marker}-holding-${holdingIds.length}`; holdingIds.push(id);
  return db.packageHolding.create({ data: {
    id, memberId, planId: plans[serviceIndex], planName: `虚构项目${serviceIndex}次卡`, totalUses: 5, remainingUses: 5,
    paidAmount: 100, paymentMethod: 'CASH', createdBy: 'local-test', createdByName: 'local-test', requestKey: `${id}-purchase`,
  } });
}
const redeem = (appt, card, suffix) => call(`/packages/holdings/${card.id}/redeem`, 'POST', {
  requestKey: `${marker}-${suffix}`, appointmentId: appt.id, staffId,
});
const checkoutBody = (appt, serviceIds, suffix, extra = {}) => ({
  requestKey: `${marker}-${suffix}`, appointmentId: appt.id, memberId, staffId, serviceIds,
  paymentMethod: 'CASH', ...extra,
});
const settlement = async id => getAppointmentSettlement(db, await db.appointment.findUnique({ where: { id }, include: { services: true } }));
const setEquals = (actual, expected) => assert.deepEqual([...actual].sort(), [...expected].sort());
const dropTrigger = () => db.$executeRawUnsafe('DROP TRIGGER IF EXISTS append_settlement_audit');

before(async () => {
  const login = await call('/auth/login', 'POST', { username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD });
  assert.equal(login.status, 200); owner = login.body.accessToken; assert.ok(owner);
  await db.member.create({ data: { id: memberId, name: `${marker}-虚构结算会员`, phone: '00000000000' } });
  await db.staff.create({ data: { id: staffId, name: '虚构结算美容师', position: '美容师', canPerformService: true, countsCommission: true } });
  await db.service.createMany({ data: services.map((id, i) => ({ id, name: `${marker}-护理${i}`, standardPrice: [100, 50][i], status: 'AVAILABLE' })) });
  await db.packagePlan.createMany({ data: plans.map((id, i) => ({ id, name: `${marker}-套餐${i}`, serviceId: services[i], totalUses: 5, price: 100, createdBy: 'local-test' })) });
  await db.cardType.create({ data: { id: typeId, name: `${marker}-储值卡`, initialPrice: 400, discountRate: 1 } });
  await db.card.create({ data: { id: cardId, memberId, cardTypeId: typeId, balance: 400 } });
});
after(async () => {
  await dropTrigger();
  const transactions = await db.transaction.findMany({ where: { memberId }, select: { id: true } });
  const voids = await db.voidLog.findMany({ where: { memberId }, select: { id: true, originalTxId: true } });
  const tids = [...new Set([...transactions.map(row => row.id), ...voids.map(row => row.originalTxId)])];
  await db.actionLog.deleteMany({ where: { targetId: { in: [...appointmentIds, ...holdingIds, ...tids, ...voids.map(row => row.id), memberId, staffId, cardId, typeId, ...plans, ...services] } } });
  await db.voidLog.deleteMany({ where: { memberId } });
  await db.appointmentRequest.deleteMany({ where: { appointmentId: { in: appointmentIds } } });
  await db.packageUsage.deleteMany({ where: { holdingId: { in: holdingIds } } });
  await db.appointment.deleteMany({ where: { id: { in: appointmentIds } } });
  await db.checkoutRequest.deleteMany({ where: { OR: [{ transactionId: { in: tids } }, { requestKey: { startsWith: marker } }] } });
  await db.smsNotification.deleteMany({ where: { memberId } });
  await db.transactionCardLink.deleteMany({ where: { transactionId: { in: tids } } });
  await db.transactionItem.deleteMany({ where: { transactionId: { in: tids } } });
  await db.transaction.deleteMany({ where: { id: { in: tids } } });
  await db.packageHolding.deleteMany({ where: { id: { in: holdingIds } } });
  await db.packagePlan.deleteMany({ where: { id: { in: plans } } });
  await db.card.deleteMany({ where: { memberId } });
  await db.cardType.deleteMany({ where: { id: typeId } });
  await db.member.deleteMany({ where: { id: memberId } });
  await db.staff.deleteMany({ where: { id: staffId } });
  await db.service.deleteMany({ where: { id: { in: services } } });
  assert.equal(await db.appointment.count({ where: { id: { in: appointmentIds } } }), 0);
  assert.equal(await db.packageUsage.count({ where: { holdingId: { in: holdingIds } } }), 0);
  await db.$disconnect();
});

test('in-service original appointment appends one project and cash checkout charges both exactly once', async () => {
  const appt = await readyAppointment();
  assert.equal(appointmentIds.filter(id => id === appt.id).length, 1);
  setEquals((await settlement(appt.id)).pendingServiceIds, services);
  const body = checkoutBody(appt, services, 'all-cash');
  const paid = await call('/transactions', 'POST', body); assert.equal(paid.status, 200, paid.body.message);
  assert.equal(paid.body.actualPaidAmount, '150.00'); assert.equal(paid.body.items.length, 2);
  assert.equal((await db.appointment.findUnique({ where: { id: appt.id } })).status, 'BILLED');
  setEquals((await settlement(appt.id)).settledServiceIds, services);
  assert.deepEqual((await settlement(appt.id)).pendingServiceIds, []);
  const retry = await call('/transactions', 'POST', body); assert.equal(retry.status, 200); assert.equal(retry.body.id, paid.body.id);
  assert.equal(await db.transaction.count({ where: { appointment: { id: appt.id } } }), 1);
});
test('missing, duplicated or already covered checkout projects and wrong stylist are rejected without debit', async () => {
  const appt = await readyAppointment();
  const before = (await db.card.findUnique({ where: { id: cardId } })).balance.toString();
  for (const [suffix, ids, extra] of [
    ['missing', [services[0]], {}], ['duplicate', [services[0], services[0], services[1]], {}],
    ['wrong-staff', services, { staffId: 'staff001' }],
  ]) {
    const result = await call('/transactions', 'POST', checkoutBody(appt, ids, suffix, { paymentMethod: 'MEMBER_CARD', cardId, ...extra }));
    assert.equal(result.status, 409, result.body.message);
    assert.equal(await db.checkoutRequest.count({ where: { requestKey: `${marker}-${suffix}` } }), 0);
  }
  assert.equal((await db.card.findUnique({ where: { id: cardId } })).balance.toString(), before);
  assert.equal(await db.transaction.count({ where: { appointment: { id: appt.id } } }), 0);
});
test('package original project stays partially completed and cash only collects the appended project', async () => {
  const appt = await readyAppointment(), pack = await holding();
  await db.appointment.update({ where: { id: appt.id }, data: { packageHoldingId: pack.id } });
  const consumed = await redeem(appt, pack, 'mixed-package'); assert.equal(consumed.status, 200);
  assert.equal((await db.appointment.findUnique({ where: { id: appt.id } })).status, 'COMPLETED');
  const pending = await settlement(appt.id); setEquals(pending.packageServiceIds, [services[0]]); setEquals(pending.pendingServiceIds, [services[1]]);
  assert.equal((await call('/transactions', 'POST', checkoutBody(appt, services, 'mixed-double-charge'))).status, 409);
  const paid = await call('/transactions', 'POST', checkoutBody(appt, [services[1]], 'mixed-cash'));
  assert.equal(paid.status, 200); assert.equal(paid.body.actualPaidAmount, '50.00'); assert.equal(paid.body.items[0].serviceId, services[1]);
  assert.equal((await db.appointment.findUnique({ where: { id: appt.id } })).status, 'BILLED');
  assert.deepEqual((await settlement(appt.id)).pendingServiceIds, []);
  const retry = await redeem(appt, pack, 'mixed-package'); assert.equal(retry.status, 200); assert.equal(retry.body.usage.id, consumed.body.usage.id);
  assert.equal((await db.packageHolding.findUnique({ where: { id: pack.id } })).remainingUses, 4);
  const reverse = await call(`/packages/usages/${consumed.body.usage.id}/reverse`, 'POST', { reason: '虚构混合冲正校验' });
  assert.equal(reverse.status, 409); assert.match(reverse.body.message, /先.*撤销.*收银/);
  assert.equal((await db.packageHolding.findUnique({ where: { id: pack.id } })).remainingUses, 4);
});
test('two matching package cards cover separate projects; reversal reopens only the reversed project', async () => {
  const appt = await readyAppointment(), a = await holding(0), b = await holding(1);
  await db.appointment.update({ where: { id: appt.id }, data: { packageHoldingId: a.id } });
  const first = await redeem(appt, a, 'two-a'); assert.equal(first.status, 200);
  assert.equal((await db.appointment.findUnique({ where: { id: appt.id } })).status, 'COMPLETED');
  const second = await redeem(appt, b, 'two-b'); assert.equal(second.status, 200, second.body.message);
  const current = await db.appointment.findUnique({ where: { id: appt.id } });
  assert.equal(current.status, 'BILLED'); assert.equal(current.packageHoldingId, a.id);
  assert.equal((await redeem(appt, b, 'two-b')).status, 200);
  const records = await call('/packages/service-records'); assert.equal(records.status, 200);
  const linked = records.body.filter(row => row.appointmentId === appt.id && !row.reversedAt);
  assert.equal(linked.length, 2); assert.ok(linked.every(row => row.staffId === staffId && row.staffName === '虚构结算美容师' && row.remainingAfter === 4));
  setEquals(linked.map(row => row.holding.plan.service.name), [`${marker}-护理0`, `${marker}-护理1`]);
  assert.equal((await call(`/packages/usages/${first.body.usage.id}/reverse`, 'POST', { reason: '虚构单项目冲正' })).status, 200);
  assert.equal((await db.appointment.findUnique({ where: { id: appt.id } })).status, 'COMPLETED');
  setEquals((await settlement(appt.id)).pendingServiceIds, [services[0]]);
  assert.equal((await db.packageHolding.findUnique({ where: { id: a.id } })).remainingUses, 5);
  assert.equal((await db.packageHolding.findUnique({ where: { id: b.id } })).remainingUses, 4);
  assert.equal((await redeem(appt, a, 'two-a-again')).status, 200);
  assert.equal((await db.appointment.findUnique({ where: { id: appt.id } })).status, 'BILLED');
});
test('two different cards for the same project race to one deduction, not two', async () => {
  const appt = await readyAppointment(), a = await holding(0), duplicate = await holding(0);
  const results = await Promise.all([redeem(appt, a, 'race-a'), redeem(appt, duplicate, 'race-b')]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  const rows = await db.packageHolding.findMany({ where: { id: { in: [a.id, duplicate.id] } } });
  assert.equal(rows.reduce((sum, row) => sum + row.remainingUses, 0), 9);
  assert.equal(await db.packageUsage.count({ where: { appointmentId: appt.id, reversedAt: null } }), 1);
  assert.equal((await db.appointment.findUnique({ where: { id: appt.id } })).status, 'COMPLETED');
});
test('checkout versus package redemption serializes against the same original appointment', async () => {
  const appt = await readyAppointment(), pack = await holding(0);
  const results = await Promise.all([call('/transactions', 'POST', checkoutBody(appt, services, 'race-cash')), redeem(appt, pack, 'race-package')]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  const state = await db.appointment.findUnique({ where: { id: appt.id } });
  if (results[0].status === 200) {
    assert.equal(state.status, 'BILLED'); assert.equal((await db.packageHolding.findUnique({ where: { id: pack.id } })).remainingUses, 5);
  } else {
    assert.equal(state.status, 'COMPLETED'); assert.equal((await db.packageHolding.findUnique({ where: { id: pack.id } })).remainingUses, 4);
    setEquals((await settlement(appt.id)).pendingServiceIds, [services[1]]);
  }
});
test('package audit failure rolls back usage, remaining count and partial settlement; same key recovers', async () => {
  const appt = await readyAppointment(), pack = await holding();
  await db.$executeRawUnsafe("CREATE TRIGGER append_settlement_audit BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path = 'business:package-redeem' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'isolated appended package audit failure'; END IF; END");
  try {
    assert.equal((await redeem(appt, pack, 'fault-package')).status, 500);
    assert.equal(await db.packageUsage.count({ where: { appointmentId: appt.id } }), 0);
    assert.equal((await db.packageHolding.findUnique({ where: { id: pack.id } })).remainingUses, 5);
    setEquals((await settlement(appt.id)).pendingServiceIds, services);
  } finally { await dropTrigger(); }
  assert.equal((await redeem(appt, pack, 'fault-package')).status, 200);
});
test('checkout audit failure restores stored-card balance and complete original appointment before retry', async () => {
  const appt = await readyAppointment(), before = (await db.card.findUnique({ where: { id: cardId } })).balance.toString();
  const body = checkoutBody(appt, services, 'fault-checkout', { paymentMethod: 'MEMBER_CARD', cardId });
  await db.$executeRawUnsafe("CREATE TRIGGER append_settlement_audit BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path = 'business:checkout' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'isolated appended checkout audit failure'; END IF; END");
  try {
    assert.equal((await call('/transactions', 'POST', body)).status, 500);
    assert.equal((await db.card.findUnique({ where: { id: cardId } })).balance.toString(), before);
    assert.equal(await db.checkoutRequest.count({ where: { requestKey: body.requestKey } }), 0);
    const current = await db.appointment.findUnique({ where: { id: appt.id } });
    assert.equal(current.status, 'COMPLETED'); assert.equal(current.transactionId, null);
    assert.equal(await db.transaction.count({ where: { appointment: { id: appt.id } } }), 0);
  } finally { await dropTrigger(); }
  const retry = await call('/transactions', 'POST', body); assert.equal(retry.status, 200);
  assert.equal(retry.body.actualPaidAmount, '150.00'); assert.deepEqual((await settlement(appt.id)).pendingServiceIds, []);
});
test('batched appointment response exposes pending project ids from real settlement records', async () => {
  const appt = await readyAppointment(), pack = await holding(); assert.equal((await redeem(appt, pack, 'read-package')).status, 200);
  const response = await call('/appointments'); assert.equal(response.status, 200);
  const current = response.body.find(row => row.id === appt.id); assert.ok(current);
  setEquals(current.settlement.packageServiceIds, [services[0]]); setEquals(current.settlement.pendingServiceIds, [services[1]]);
  const batch = await getAppointmentSettlements(db, [await db.appointment.findUnique({ where: { id: appt.id }, include: { services: true } })]);
  assert.deepEqual(batch.get(appt.id), current.settlement);
});

test('owner can void mixed cash first, reverse package, and settle the reopened projects without stale charges', async () => {
  const appt = await readyAppointment(), pack = await holding();
  const consumed = await redeem(appt, pack, 'void-path-package'); assert.equal(consumed.status, 200);
  const cashBody = checkoutBody(appt, [services[1]], 'void-path-cash');
  const paid = await call('/transactions', 'POST', cashBody); assert.equal(paid.status, 200);
  const config = await db.systemConfig.findUniqueOrThrow({ where: { id: 1 }, select: { enableTransactionVoid: true, voidEnabledAt: true } });
  try {
    await db.systemConfig.update({ where: { id: 1 }, data: { enableTransactionVoid: true, voidEnabledAt: new Date() } });
    const reversedCash = await call(`/transactions/${paid.body.id}/void`, 'POST', { reason: '虚构追加项目混合结算撤销' });
    assert.equal(reversedCash.status, 200, reversedCash.body.message);
    const current = await db.appointment.findUnique({ where: { id: appt.id } });
    assert.equal(current.status, 'COMPLETED'); assert.equal(current.transactionId, null);
    setEquals((await settlement(appt.id)).pendingServiceIds, [services[1]]);
    assert.equal((await call('/transactions', 'POST', cashBody)).status, 409, 'voided checkout key must not charge again');
    const reversedPackage = await call(`/packages/usages/${consumed.body.usage.id}/reverse`, 'POST', { reason: '先撤现金后撤套餐的虚构校验' });
    assert.equal(reversedPackage.status, 200);
    setEquals((await settlement(appt.id)).pendingServiceIds, services);
    assert.equal((await db.packageHolding.findUnique({ where: { id: pack.id } })).remainingUses, 5);
    const paidAgain = await call('/transactions', 'POST', checkoutBody(appt, services, 'void-path-new-cash'));
    assert.equal(paidAgain.status, 200); assert.equal(paidAgain.body.actualPaidAmount, '150.00');
    assert.equal((await db.appointment.findUnique({ where: { id: appt.id } })).status, 'BILLED');
  } finally { await db.systemConfig.update({ where: { id: 1 }, data: config }); }
});
