import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

test('same checkout request cannot charge a card twice, even concurrently', async () => {
  const url = new URL(process.env.DATABASE_URL || '');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.SMS_PROVIDER, 'mock');
  assert.equal(process.env.SMS_ENABLED, 'true');
  assert.equal(url.hostname, '127.0.0.1');
  assert.match(url.pathname, /(?:^|[_-])test(?:$|[_-])/i);
  const base = 'http://127.0.0.1:13372/api';
  const { default: db } = await import('../../src/db/prisma.js');
  const key = `test-${randomUUID()}`;
  const login = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD }) });
  assert.equal(login.status, 200);
  const { accessToken } = await login.json();
  const marker = randomUUID();
  const extraKeys = Array.from({ length: 8 }, (_, i) => `test-independent-${marker}-${i}`);
  const memberId = `m-${marker}`, cardId = `c-${marker}`, typeId = `t-${marker}`, serviceId = `s-${marker}`;
  try {
    await db.member.create({ data: { id: memberId, name: '虚构测试会员', phone: '13800000001', smsNotificationEnabled: true } });
    await db.cardType.create({ data: { id: typeId, name: `测试卡-${marker}`, initialPrice: 100, discountRate: 1 } });
    await db.card.create({ data: { id: cardId, memberId, cardTypeId: typeId, balance: 10 } });
    await db.service.create({ data: { id: serviceId, name: `测试项目-${marker}`, standardPrice: 10 } });
    const body = { memberId, cardId, serviceIds: [serviceId], paymentMethod: 'MEMBER_CARD', requestKey: key };
    const send = payload => fetch(`${base}/transactions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` }, body: JSON.stringify(payload) });
    const responses = await Promise.all(Array.from({ length: 8 }, () => send(body)));
    assert.deepEqual(responses.map(r => r.status), Array(8).fill(200));
    const rows = await Promise.all(responses.map(r => r.json()));
    assert.equal(new Set(rows.map(r => r.id)).size, 1);
    assert.equal(await db.actionLog.count({ where: { path: 'business:checkout', targetId: rows[0].id } }), 1);
    assert.equal((await db.card.findUnique({ where: { id: cardId } })).balance.toString(), '0');
    assert.equal((await send({ ...body, notes: 'changed' })).status, 409);
    assert.equal((await send(body)).status, 200);
    let notification;
    for (let attempt = 0; attempt < 30; attempt++) {
      notification = await db.smsNotification.findUnique({ where: { transactionId: rows[0].id } });
      if (notification?.status === 'SIMULATED') break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(notification?.status, 'SIMULATED');
    assert.equal(await db.smsNotification.count({ where: { transactionId: rows[0].id } }), 1);
    // Simulate provider failure in the isolated test database without sending a real SMS.
    await db.smsNotification.update({ where: { id: notification.id }, data: { status: 'PENDING', provider: 'unsupported-test-provider', attemptCount: 0 } });
    const { dispatchSmsNotification } = await import('../../src/services/sms.js');
    const failedSms = await dispatchSmsNotification(notification.id, { force: true });
    assert.equal(failedSms.status, 'FAILED');
    assert.ok(await db.transaction.findUnique({ where: { id: rows[0].id } }));
    // A failed related-record write must roll back both the debit and request claim.
    await db.card.update({ where: { id: cardId }, data: { balance: 10 } });
    const failedKey = `test-failed-${marker}`;
    const failed = await send({ ...body, requestKey: failedKey, appointmentId: `missing-${marker}` });
    assert.ok(failed.status >= 400);
    assert.equal((await db.card.findUnique({ where: { id: cardId } })).balance.toString(), '10');
    assert.equal(await db.checkoutRequest.findUnique({ where: { requestKey: failedKey } }), null);
    await db.card.update({ where: { id: cardId }, data: { balance: 30 } });
    const independent = await Promise.all(extraKeys.map(requestKey => send({ ...body, requestKey })));
    const details = await Promise.all(independent.map(response => response.clone().json()));
    assert.equal(independent.filter(response => response.status === 200).length, 3, `statuses: ${independent.map((response, i) => `${response.status}:${details[i].message || ''}`).join(',')}`);
    assert.equal(independent.filter(response => response.status === 400).length, 5);
    assert.equal((await db.card.findUnique({ where: { id: cardId } })).balance.toString(), '0');
  } finally {
    const entries = await db.checkoutRequest.findMany({ where: { requestKey: { in: [key, ...extraKeys] } } });
    for (const entry of entries.filter(entry => entry.transactionId)) {
      await db.smsNotification.deleteMany({ where: { transactionId: entry.transactionId } });
      await db.transactionItem.deleteMany({ where: { transactionId: entry.transactionId } });
      await db.actionLog.deleteMany({ where: { targetId: entry.transactionId } });
      await db.transactionCardLink.deleteMany({ where: { transactionId: entry.transactionId } });
      await db.transaction.deleteMany({ where: { id: entry.transactionId } });
    }
    await db.checkoutRequest.deleteMany({ where: { requestKey: { in: [key, ...extraKeys] } } });
    await db.card.deleteMany({ where: { id: cardId } });
    await db.cardType.deleteMany({ where: { id: typeId } });
    await db.service.deleteMany({ where: { id: serviceId } });
    await db.member.deleteMany({ where: { id: memberId } });
    await db.$disconnect();
  }
});
