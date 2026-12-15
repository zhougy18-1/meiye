import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

test('staff access is scoped, cashier cannot use reports or refund, disabled sessions fail', async () => {
  const dbUrl = new URL(process.env.DATABASE_URL || '');
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(dbUrl.hostname, '127.0.0.1');
  assert.match(dbUrl.pathname, /(?:^|[_-])test(?:$|[_-])/i);
  const { default: db } = await import('../../src/db/prisma.js');
  const base = 'http://127.0.0.1:13372/api', marker = randomUUID();
  const staffIds = [`a-${marker}`, `b-${marker}`], usernames = [`stylist-${marker}`, `cashier-${marker}`];
  const call = (path, method = 'GET', body, token) => fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  try {
    const login = await call('/auth/login', 'POST', { username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD });
    assert.equal(login.status, 200); const admin = (await login.json()).accessToken;
    for (const [i, id] of staffIds.entries()) await db.staff.create({ data: { id, name: `虚构员工${i}`, position: '美容师', canPerformService: true } });
    for (const [i, role] of ['STYLIST', 'CASHIER'].entries()) {
      const response = await call('/users/staff-accounts', 'POST', { username: usernames[i], password: 'test-password-123', role, staffId: staffIds[i] }, admin);
      assert.equal(response.status, 200);
    }
    let stylist = (await (await call('/auth/login', 'POST', { username: usernames[0], password: 'test-password-123' })).json()).accessToken;
    const cashier = (await (await call('/auth/login', 'POST', { username: usernames[1], password: 'test-password-123' })).json()).accessToken;
    for (const [i, id] of staffIds.entries()) await db.appointment.create({ data: { id: `appt-${i}-${marker}`, customerName: '测试', customerPhone: '13800000000', appointmentTime: new Date(), assignedStaffId: id } });
    const holdingId = `holding-${marker}`;
    await db.packageHolding.create({ data: { id: holdingId, memberId: 'm7700001', planId: 'demo-plan-001', planName: '测试项目', totalUses: 3, remainingUses: 1, paidAmount: 1, paymentMethod: 'CASH', createdBy: 'test', createdByName: 'test', requestKey: `purchase-${marker}` } });
    for (const [i, id] of staffIds.entries()) await db.packageUsage.create({ data: { holdingId, requestKey: `usage-${i}-${marker}`, usedBy: 'test', usedByName: 'test', staffId: id, staffName: `虚构员工${i}`, remainingAfter: 2 - i } });
    const result = await call(`/appointments?staffId=${staffIds[1]}`, 'GET', null, stylist);
    assert.equal(result.status, 200);
    const appointments = await result.json();
    assert.ok(appointments.some(row => row.id === `appt-0-${marker}`));
    assert.ok(appointments.every(row => row.assignedStaffId === staffIds[0]));
    const recordsResponse = await call(`/packages/service-records?staffId=${staffIds[1]}`, 'GET', null, stylist);
    assert.equal(recordsResponse.status, 200);
    const records = await recordsResponse.json();
    assert.ok(records.some(row => row.holdingId === holdingId));
    assert.ok(records.every(row => row.staffId === staffIds[0]));
    assert.equal((await call('/reports', 'GET', null, cashier)).status, 403);
    assert.equal((await call('/users/staff-accounts', 'GET', null, cashier)).status, 403);
    assert.equal((await call('/audit-logs', 'GET', null, cashier)).status, 403);
    assert.equal((await call('/packages/holdings/some-id/refund', 'POST', {}, cashier)).status, 403);
    const redeem = await call(`/packages/holdings/${holdingId}/redeem`, 'POST', { requestKey: `cashier-redeem-${marker}`, staffId: staffIds[0] }, cashier);
    assert.equal(redeem.status, 200);
    assert.equal((await db.packageHolding.findUnique({ where: { id: holdingId } })).remainingUses, 0);
    const checkout = await call('/transactions', 'POST', { serviceIds: ['svc00001'], paymentMethod: 'CASH', requestKey: `cashier-sale-${marker}` }, cashier);
    assert.equal(checkout.status, 200);
    assert.equal((await call('/appointments', 'POST', {}, stylist)).status, 403);
    assert.equal((await call(`/staff/${staffIds[0]}`, 'PUT', { status: 'INACTIVE' }, admin)).status, 200);
    assert.equal((await call('/appointments', 'GET', null, stylist)).status, 401);
    assert.equal((await call(`/staff/${staffIds[0]}`, 'PUT', { status: 'ACTIVE' }, admin)).status, 200);
    assert.equal((await call('/appointments', 'GET', null, stylist)).status, 401);
    stylist = (await (await call('/auth/login', 'POST', { username: usernames[0], password: 'test-password-123' })).json()).accessToken;
    const user = await db.user.findUnique({ where: { username: usernames[0] } });
    assert.equal((await call(`/users/staff-accounts/${user.id}`, 'PATCH', { active: false }, admin)).status, 200);
    assert.equal((await call('/appointments', 'GET', null, stylist)).status, 401);
    assert.equal((await call(`/users/staff-accounts/${user.id}`, 'PATCH', { active: true }, admin)).status, 200);
    assert.equal((await call('/appointments', 'GET', null, stylist)).status, 401);
    const logsResponse = await call('/audit-logs?take=100', 'GET', null, admin);
    assert.equal(logsResponse.status, 200);
    const logs = await logsResponse.json();
    assert.ok(logs.some(item => item.path === '/api/users/staff-accounts/:id' && item.method === 'PATCH'));
    const change = logs.find(item => item.targetId === user.id && item.beforeState?.active === true && item.afterState?.active === false);
    assert.ok(change?.completedAt);
    assert.ok(!JSON.stringify(logs).includes('test-password-123'));
  } finally {
    const checkout = await db.checkoutRequest.findUnique({ where: { requestKey: `cashier-sale-${marker}` } });
    if (checkout?.transactionId) {
      await db.smsNotification.deleteMany({ where: { transactionId: checkout.transactionId } });
      await db.transactionItem.deleteMany({ where: { transactionId: checkout.transactionId } });
      await db.transactionCardLink.deleteMany({ where: { transactionId: checkout.transactionId } });
      await db.transaction.deleteMany({ where: { id: checkout.transactionId } });
    }
    await db.checkoutRequest.deleteMany({ where: { requestKey: `cashier-sale-${marker}` } });
    await db.packageUsage.deleteMany({ where: { holdingId: `holding-${marker}` } });
    await db.packageHolding.deleteMany({ where: { id: `holding-${marker}` } });
    await db.appointment.deleteMany({ where: { id: { in: [`appt-0-${marker}`, `appt-1-${marker}`] } } });
    const users = await db.user.findMany({ where: { username: { in: usernames } }, select: { id: true } });
    await db.refreshToken.deleteMany({ where: { userId: { in: users.map(u => u.id) } } });
    await db.user.deleteMany({ where: { username: { in: usernames } } });
    await db.staff.deleteMany({ where: { id: { in: staffIds } } });
    await db.$disconnect();
  }
});
