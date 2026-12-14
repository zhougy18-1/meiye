import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

test('checkout and void audit writes commit or roll back with the ledger', async () => {
  const url = new URL(process.env.DATABASE_URL || '');
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.port, '13371'); assert.equal(url.pathname, '/m77_audit2_test');
  assert.equal(process.env.SMS_PROVIDER, 'mock');
  const { default: db } = await import('../../src/db/prisma.js');
  const marker = randomUUID(), memberId = `a-m-${marker}`, cardId = `a-c-${marker}`, typeId = `a-t-${marker}`, serviceId = `a-s-${marker}`;
  let transactionId, voidLogId, oldConfig;
  const call = (path, method, body, token) => fetch(`http://127.0.0.1:13376/api${path}`, { method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) });
  const trigger = async path => {
    assert.ok(['business:checkout', 'business:checkout-void'].includes(path));
    await db.$executeRawUnsafe(`CREATE TRIGGER test_audit_atomic BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path = '${path}' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'test audit failure'; END IF; END`);
  };
  const drop = () => db.$executeRawUnsafe('DROP TRIGGER IF EXISTS test_audit_atomic');
  try {
    const login = await call('/auth/login', 'POST', { username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD });
    assert.equal(login.status, 200); const { accessToken } = await login.json();
    oldConfig = await db.systemConfig.findUnique({ where: { id: 1 } });
    await db.systemConfig.update({ where: { id: 1 }, data: { enableTransactionVoid: true, voidEnabledAt: new Date() } });
    await db.member.create({ data: { id: memberId, name: '虚构测试会员' } });
    await db.cardType.create({ data: { id: typeId, name: `测试卡-${marker}`, initialPrice: 10, discountRate: 1 } });
    await db.card.create({ data: { id: cardId, memberId, cardTypeId: typeId, balance: 10 } });
    await db.service.create({ data: { id: serviceId, name: `测试项目-${marker}`, standardPrice: 10 } });
    const body = { memberId, cardId, serviceIds: [serviceId], paymentMethod: 'MEMBER_CARD', requestKey: `audit-checkout-${marker}` };
    await trigger('business:checkout');
    assert.ok((await call('/transactions', 'POST', body, accessToken)).status >= 400);
    assert.equal((await db.card.findUnique({ where: { id: cardId } })).balance.toString(), '10');
    assert.equal(await db.checkoutRequest.findUnique({ where: { requestKey: body.requestKey } }), null);
    await drop();
    const response = await call('/transactions', 'POST', body, accessToken);
    assert.equal(response.status, 200); transactionId = (await response.json()).id;
    const sale = await db.actionLog.findFirst({ where: { path: 'business:checkout', targetId: transactionId } });
    assert.deepEqual(sale.beforeState.cards, [{ cardId, balance: '10.00' }]);
    assert.deepEqual(sale.afterState.cards, [{ cardId, balance: '0.00' }]);
    await trigger('business:checkout-void');
    assert.ok((await call(`/transactions/${transactionId}/void`, 'POST', { reason: '测试' }, accessToken)).status >= 400);
    assert.equal((await db.card.findUnique({ where: { id: cardId } })).balance.toString(), '0');
    assert.ok(await db.transaction.findUnique({ where: { id: transactionId } }));
    assert.equal(await db.voidLog.count({ where: { originalTxId: transactionId } }), 0);
    await drop();
    const result = await call(`/transactions/${transactionId}/void`, 'POST', { reason: '测试' }, accessToken);
    assert.equal(result.status, 200);
    assert.equal((await db.card.findUnique({ where: { id: cardId } })).balance.toString(), '10');
    const voided = await db.actionLog.findFirst({ where: { path: 'business:checkout-void', targetId: transactionId } });
    assert.deepEqual(voided.beforeState.cards, [{ cardId, balance: '0.00' }]);
    assert.deepEqual(voided.afterState.cards, [{ cardId, balance: '10.00' }]); voidLogId = voided.afterState.voidLogId;
  } finally {
    await drop();
    if (oldConfig) await db.systemConfig.update({ where: { id: 1 }, data: { enableTransactionVoid: oldConfig.enableTransactionVoid, voidEnabledAt: oldConfig.voidEnabledAt } });
    if (transactionId) {
      await db.smsNotification.deleteMany({ where: { transactionId } });
      await db.transactionItem.deleteMany({ where: { transactionId } });
      await db.transactionCardLink.deleteMany({ where: { transactionId } });
      await db.transaction.deleteMany({ where: { id: transactionId } });
      await db.actionLog.deleteMany({ where: { targetId: transactionId } });
      await db.voidLog.deleteMany({ where: { originalTxId: transactionId } });
    }
    if (voidLogId) await db.voidLog.deleteMany({ where: { id: voidLogId } });
    await db.checkoutRequest.deleteMany({ where: { requestKey: `audit-checkout-${marker}` } });
    await db.card.deleteMany({ where: { id: cardId } }); await db.cardType.deleteMany({ where: { id: typeId } });
    await db.service.deleteMany({ where: { id: serviceId } }); await db.member.deleteMany({ where: { id: memberId } });
    await db.$disconnect();
  }
});
