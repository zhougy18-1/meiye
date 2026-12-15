import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

test('appointment status and anonymous booking audit failures prevent business changes', async () => {
  const url = new URL(process.env.DATABASE_URL || '');
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(url.hostname, '127.0.0.1'); assert.equal(url.port, '13371'); assert.equal(url.pathname, '/m77_final_test');
  const { default: db } = await import('../../src/db/prisma.js');
  const marker = randomUUID(), id = `audit-appt-${marker}`, key = `audit-public-${marker}`, code = `audit${marker.replaceAll('-', '').slice(0, 12)}`;
  const base = 'http://127.0.0.1:13372/api';
  const call = (path, method, body, token) => fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const config = await db.systemConfig.findUnique({ where: { id: 1 }, select: { bookingCode: true } });
  let publicId;
  try {
    const login = await call('/auth/login', 'POST', { username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD });
    assert.equal(login.status, 200); const token = (await login.json()).accessToken;
    await db.appointment.create({ data: { id, customerName: '虚构测试', customerPhone: '13800000000', appointmentTime: new Date('2038-02-01T02:00:00Z'), status: 'PENDING' } });
    await db.systemConfig.update({ where: { id: 1 }, data: { bookingCode: code } });
    await db.$executeRawUnsafe("CREATE TRIGGER audit_appt_test_failure BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path IN ('business:appointment-status','business:public-appointment-create') THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'isolated audit failure'; END IF; END");
    assert.equal((await call(`/appointments/${id}/status`, 'PATCH', { status: 'CONFIRMED' }, token)).status, 500);
    assert.equal((await db.appointment.findUnique({ where: { id } })).status, 'PENDING');
    const body = { requestKey: key, customerName: '虚构匿名', customerPhone: '13800000002', appointmentTime: '2038-02-02T02:00:00Z', serviceIds: ['svc00001'] };
    assert.equal((await call(`/public/booking?code=${code}`, 'POST', body)).status, 500);
    assert.equal(await db.appointmentRequest.count({ where: { requestKey: key } }), 0);
    await db.$executeRawUnsafe('DROP TRIGGER audit_appt_test_failure');
    await db.$executeRawUnsafe("CREATE TRIGGER audit_appt_test_failure BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path = '/api/public/booking' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'isolated intent failure'; END IF; END");
    assert.equal((await call(`/public/booking?code=${code}`, 'POST', body)).status, 503);
    assert.equal(await db.appointmentRequest.count({ where: { requestKey: key } }), 0);
    await db.$executeRawUnsafe('DROP TRIGGER audit_appt_test_failure');
    assert.equal((await call(`/appointments/${id}/status`, 'PATCH', { status: 'CONFIRMED' }, token)).status, 200);
    const statusAudit = await db.actionLog.findFirst({ where: { path: 'business:appointment-status', targetId: id } });
    assert.deepEqual(statusAudit.beforeState, { status: 'PENDING' }); assert.deepEqual(statusAudit.afterState, { status: 'CONFIRMED' });
    const booked = await call(`/public/booking?code=${code}`, 'POST', body); assert.equal(booked.status, 200); publicId = (await booked.json()).appointmentId;
    const publicAudit = await db.actionLog.findFirst({ where: { path: 'business:public-appointment-create', targetId: publicId } });
    assert.equal(publicAudit.beforeState.exists, false); assert.equal(publicAudit.afterState.status, 'PENDING');
    const anonymous = await db.actionLog.findMany({ where: { path: '/api/public/booking', actorId: 'anonymous' }, orderBy: { occurredAt: 'desc' }, take: 3 });
    assert.ok(anonymous.some(item => item.statusCode === 200));
    assert.ok(!JSON.stringify([publicAudit, anonymous]).includes(code)); assert.ok(!JSON.stringify([publicAudit, anonymous]).includes(body.customerPhone));
  } finally {
    await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS audit_appt_test_failure');
    await db.actionLog.deleteMany({ where: { targetId: { in: [id, publicId].filter(Boolean) } } });
    await db.appointmentRequest.deleteMany({ where: { requestKey: key } });
    await db.appointment.deleteMany({ where: { id: { in: [id, publicId].filter(Boolean) } } });
    if (config) await db.systemConfig.update({ where: { id: 1 }, data: { bookingCode: config.bookingCode } });
    await db.$disconnect();
  }
});
