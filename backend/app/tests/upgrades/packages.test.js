import 'dotenv/config';
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import db from '../../src/db/prisma.js';
import packagesRoutes from '../../src/routes/packages.js';
import salaryRoutes from '../../src/routes/salaries.js';
import { createPackageService } from '../../src/services/packages.js';
import { getAppointmentSettlement } from '../../src/services/appointmentSettlement.js';

const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, '127.0.0.1'); assert.equal(url.port, '13371');
assert.equal(url.pathname, '/m77_upgrade_test_20261225'); assert.equal(process.env.NODE_ENV, 'test');
const key = `upgrade-${randomUUID().slice(0, 10)}`;
const ids = { member: `${key}-member`, staff: `${key}-staff`, a: `${key}-a`, b: `${key}-b`, plan: `${key}-plan`, appointment: `${key}-appointment` };
const actor = { id: key, username: '虚构老板', role: 'ADMIN' };
const app = Fastify();
app.decorate('authenticate', async (req, reply) => {
  if (req.headers['x-role'] === 'ANON') return reply.code(401).send({ message: '未登录' });
  req.user = { ...actor, role: req.headers['x-role'] || 'ADMIN' };
});
const service = createPackageService(db);
const call = (path, method = 'GET', payload, role = 'ADMIN') => app.inject({ url: path, method, payload, headers: { 'x-role': role } });
const editBody = (extra = {}) => ({ name: '虚构新套餐', serviceId: ids.b, totalUses: 12, price: '120.00', active: true, expectedRevision: 1, ...extra });
let old;
before(async () => {
  await app.register(packagesRoutes, { prefix: '/packages', db });
  await app.register(salaryRoutes, { prefix: '/salaries' }); await app.ready();
  await db.member.create({ data: { id: ids.member, name: '虚构会员', registrationDate: new Date() } });
  await db.staff.create({ data: { id: ids.staff, name: '虚构美容师', position: '美容师', canPerformService: true, countsCommission: true } });
  await db.service.createMany({ data: [ids.a, ids.b].map((id, i) => ({ id, name: `虚构护理${i}`, standardPrice: 10, status: 'AVAILABLE' })) });
  await db.packagePlan.create({ data: { id: ids.plan, name: '虚构原套餐', serviceId: ids.a, totalUses: 10, price: 100, createdBy: key } });
  await db.serviceCommission.createMany({ data: [{ serviceId: ids.a, commissionAmount: 7 }, { serviceId: ids.b, commissionAmount: 99 }] });
  old = await service.purchase({ memberId: ids.member, planId: ids.plan, paidAmount: '100', paymentMethod: 'CASH', requestKey: `${key}-buy-old` }, actor);
});
after(async () => {
  await db.actionLog.deleteMany({ where: { actorId: key } });
  await db.packageUsage.deleteMany({ where: { holding: { memberId: ids.member } } });
  await db.appointment.deleteMany({ where: { id: ids.appointment } });
  await db.packageHolding.deleteMany({ where: { memberId: ids.member } });
  await db.packagePlan.deleteMany({ where: { id: ids.plan } });
  await db.serviceCommission.deleteMany({ where: { serviceId: { in: [ids.a, ids.b] } } });
  await db.service.deleteMany({ where: { id: { in: [ids.a, ids.b] } } });
  await db.staff.deleteMany({ where: { id: ids.staff } });
  await db.member.deleteMany({ where: { id: ids.member } });
  await app.close(); await db.$disconnect();
});
test('template edit rejects non-owner, anonymous and invalid quantities/prices', async () => {
  for (const role of ['MANAGER', 'CASHIER', 'STYLIST']) assert.equal((await call(`/packages/plans/${ids.plan}`, 'PATCH', editBody(), role)).statusCode, 403);
  assert.equal((await call(`/packages/plans/${ids.plan}`, 'PATCH', editBody(), 'ANON')).statusCode, 401);
  for (const patch of [{ totalUses: 0 }, { totalUses: 1.1 }, { totalUses: 1001 }, { price: '0' }, { price: '1.234' }, { price: '-1' }, { name: '   ' }]) {
    const result = await call(`/packages/plans/${ids.plan}`, 'PATCH', editBody(patch)); assert.equal(result.statusCode, 400, result.body);
  }
});
test('template edits snapshot legacy holdings, preserve purchased card and apply only to new cards', async () => {
  // A directly imported legacy row is frozen before the template changes too.
  await db.packageHolding.update({ where: { id: old.id }, data: { serviceIdSnapshot: null, serviceNameSnapshot: null, planActiveSnapshot: null } });
  const response = await call(`/packages/plans/${ids.plan}`, 'PATCH', editBody()); assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().revision, 2);
  const retained = (await service.listHoldings(ids.member)).find(row => row.id === old.id);
  assert.equal(retained.planName, '虚构原套餐'); assert.equal(retained.totalUses, 10); assert.equal(retained.paidAmount.toString(), '100');
  assert.equal(retained.plan.serviceId, ids.a); assert.equal(retained.plan.service.name, '虚构护理0');
  assert.equal(retained.serviceIdSnapshot, ids.a);
  const fresh = await service.purchase({ memberId: ids.member, planId: ids.plan, paidAmount: '120', paymentMethod: 'CASH', requestKey: `${key}-buy-new` }, actor);
  assert.equal(fresh.totalUses, 12); assert.equal(fresh.serviceIdSnapshot, ids.b);
  assert.equal((await call(`/packages/plans/${ids.plan}`, 'PATCH', editBody())).statusCode, 409);
  const off = await call(`/packages/plans/${ids.plan}`, 'PATCH', editBody({ expectedRevision: 2, active: false })); assert.equal(off.statusCode, 200);
  assert.equal((await service.listHoldings(ids.member)).find(row => row.id === old.id).plan.active, true);
  await assert.rejects(service.purchase({ memberId: ids.member, planId: ids.plan, paidAmount: '120', paymentMethod: 'CASH', requestKey: `${key}-off` }, actor), /停用/);
});
test('multi-use redemption is idempotent, visible, counted in salary, and reverses exact quantity', async () => {
  const input = { requestKey: `${key}-redeem`, staffId: ids.staff, quantity: 3 };
  const results = await Promise.all([service.redeem(old.id, input, actor), service.redeem(old.id, input, actor)]);
  assert.equal(results[0].usage.id, results[1].usage.id); assert.equal(results[0].usage.quantity, 3);
  assert.equal(results[0].holding.remainingUses, 7);
  await assert.rejects(service.redeem(old.id, { ...input, quantity: 2 }, actor), /请求编号/);
  const mismatch = await call(`/packages/holdings/${old.id}/redeem`, 'POST', { ...input, quantity: 2 });
  assert.equal(mismatch.statusCode, 409); assert.equal(mismatch.json().code, undefined);
  const records = await call('/packages/service-records'); const record = records.json().find(row => row.id === results[0].usage.id);
  assert.equal(record.quantity, 3); assert.equal(record.holding.serviceNameSnapshot, '虚构护理0');
  const month = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7);
  const salary = await call(`/salaries/monthly?month=${month}`); assert.equal(salary.statusCode, 200, salary.body);
  const person = salary.json().data.find(row => row.staffId === ids.staff); assert.equal(person.packageCommission, '21.00');
  assert.equal(person.packageDetails[0].count, 3); assert.equal(person.packageDetails[0].serviceId, ids.a);
  assert.ok((await service.summary()).redeemedUses >= 3);
  await service.reverse(results[0].usage.id, '虚构撤销', actor);
  assert.equal((await db.packageHolding.findUnique({ where: { id: old.id } })).remainingUses, 10);
  await assert.rejects(service.reverse(results[0].usage.id, '再撤销', actor), /已经撤销/);
  const salaryAfter = (await call(`/salaries/monthly?month=${month}`)).json(); assert.equal(salaryAfter.data.find(row => row.staffId === ids.staff).packageCommission, '0.00');
});
test('quantity validation and concurrent different requests cannot overdraw', async () => {
  for (const quantity of [0, -1, 1.2, '2', 2147483648]) await assert.rejects(service.redeem(old.id, { requestKey: `${key}-bad-${quantity}`, staffId: ids.staff, quantity }, actor), /正整数/);
  for (const quantity of [0, -1, 1.2]) assert.equal((await call(`/packages/holdings/${old.id}/redeem`, 'POST', { requestKey: `${key}-http-bad`, staffId: ids.staff, quantity })).statusCode, 400);
  await assert.rejects(service.redeem(old.id, { requestKey: `${key}-over`, staffId: ids.staff, quantity: 11 }, actor), /剩余次数/);
  const insufficient = await call(`/packages/holdings/${old.id}/redeem`, 'POST', { requestKey: `${key}-http-over`, staffId: ids.staff, quantity: 11 });
  assert.equal(insufficient.statusCode, 409); assert.equal(insufficient.json().code, 'REDEEM_REJECTED');
  assert.equal(await db.packageUsage.count({ where: { requestKey: `${key}-http-over` } }), 0);
  const calls = await Promise.allSettled([0, 1, 2].map(n => service.redeem(old.id, { requestKey: `${key}-parallel-${n}`, staffId: ids.staff, quantity: 4 }, actor)));
  assert.equal(calls.filter(row => row.status === 'fulfilled').length, 2); assert.equal(calls.filter(row => row.status === 'rejected').length, 1);
  assert.equal((await db.packageHolding.findUnique({ where: { id: old.id } })).remainingUses, 2);
  await service.redeem(old.id, { requestKey: `${key}-last`, staffId: ids.staff, quantity: 2 }, actor);
  assert.equal((await db.packageHolding.findUnique({ where: { id: old.id } })).remainingUses, 0);
});
test('appointment settlement retains old service after template edit and disallows quantity expansion', async () => {
  await db.packageHolding.update({ where: { id: old.id }, data: { remainingUses: 2 } });
  const appointment = await db.appointment.create({ data: { id: ids.appointment, memberId: ids.member, assignedStaffId: ids.staff, customerName: '虚构会员', customerPhone: '00000000000', appointmentTime: new Date(), status: 'COMPLETED', services: { connect: { id: ids.a } } }, include: { services: true } });
  await assert.rejects(service.redeem(old.id, { requestKey: `${key}-appt-bad`, staffId: ids.staff, appointmentId: appointment.id, quantity: 2 }, actor), /只能扣 1/);
  await service.redeem(old.id, { requestKey: `${key}-appt`, staffId: ids.staff, appointmentId: appointment.id }, actor);
  assert.deepEqual((await getAppointmentSettlement(db, appointment)).settledServiceIds, [ids.a]);
});
test('concurrent template editors cannot overwrite a committed revision', async () => {
  const current = await db.packagePlan.findUnique({ where: { id: ids.plan } });
  const results = await Promise.all([0, 1].map(n => call(`/packages/plans/${ids.plan}`, 'PATCH', editBody({ name: `虚构并发${n}`, expectedRevision: current.revision }))));
  assert.deepEqual(results.map(row => row.statusCode).sort(), [200, 409]);
  assert.equal((await db.packagePlan.findUnique({ where: { id: ids.plan } })).revision, current.revision + 1);
});
test('audit failure rolls back template edit and legacy snapshot backfill', async () => {
  const before = await db.packagePlan.findUnique({ where: { id: ids.plan } });
  await db.packageHolding.update({ where: { id: old.id }, data: { serviceIdSnapshot: null, serviceNameSnapshot: null, planActiveSnapshot: null } });
  try {
    await db.$executeRawUnsafe("CREATE TRIGGER upgrade_template_audit_fail BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path = 'business:package-plan-edit' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'isolated expected audit failure'; END IF; END");
    const result = await call(`/packages/plans/${ids.plan}`, 'PATCH', editBody({ expectedRevision: before.revision })); assert.equal(result.statusCode, 500);
    assert.deepEqual(await db.packagePlan.findUnique({ where: { id: ids.plan } }), before);
    assert.equal((await db.packageHolding.findUnique({ where: { id: old.id } })).serviceIdSnapshot, null);
  } finally {
    await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS upgrade_template_audit_fail');
    await db.packageHolding.update({ where: { id: old.id }, data: { serviceIdSnapshot: ids.a, serviceNameSnapshot: '虚构护理0', planActiveSnapshot: true } });
  }
});
test('multi-use deduction and reversal roll back fully on audit failure', async () => {
  await db.packageHolding.update({ where: { id: old.id }, data: { remainingUses: 5 } });
  const input = { requestKey: `${key}-fault`, staffId: ids.staff, quantity: 3 };
  try {
    await db.$executeRawUnsafe("CREATE TRIGGER upgrade_quantity_audit_fail BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path IN ('business:package-redeem', 'business:package-reverse') THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'isolated expected audit failure'; END IF; END");
    await assert.rejects(service.redeem(old.id, input, actor));
    assert.equal((await db.packageHolding.findUnique({ where: { id: old.id } })).remainingUses, 5);
    assert.equal(await db.packageUsage.count({ where: { requestKey: input.requestKey } }), 0);
  } finally { await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS upgrade_quantity_audit_fail'); }
  const result = await service.redeem(old.id, input, actor);
  try {
    await db.$executeRawUnsafe("CREATE TRIGGER upgrade_quantity_audit_fail BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path = 'business:package-reverse' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'isolated expected audit failure'; END IF; END");
    await assert.rejects(service.reverse(result.usage.id, '虚构故障撤销', actor));
    assert.equal((await db.packageHolding.findUnique({ where: { id: old.id } })).remainingUses, 2);
    assert.equal((await db.packageUsage.findUnique({ where: { id: result.usage.id } })).reversedAt, null);
  } finally { await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS upgrade_quantity_audit_fail'); }
});
