import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

test('redeem requires active staff and stores one service record on retry', async () => {
  const url = new URL(process.env.DATABASE_URL || '');
  assert.equal(url.hostname, '127.0.0.1');
  assert.match(url.pathname, /test/i);
  const { default: db } = await import('../../src/db/prisma.js');
  const { createPackageService } = await import('../../src/services/packages.js');
  const marker = randomUUID();
  const staffId = `test-${marker}`;
  const actor = { id: `actor-${marker}`, username: 'test-actor' };
  const holdingId = `holding-${marker}`;
  const requestKey = `redeem-${marker}`;
  try {
    await db.staff.create({ data: { id: staffId, name: '测试美容师', position: '美容师', canPerformService: true } });
    await db.packageHolding.create({ data: { id: holdingId, memberId: 'm7700001', planId: 'demo-plan-001', planName: '测试套餐', totalUses: 3, remainingUses: 1, paidAmount: '99', paymentMethod: 'CASH', createdBy: actor.id, createdByName: actor.username, requestKey: `purchase-${marker}` } });
    const service = createPackageService(db);
    await assert.rejects(service.redeem(holdingId, { requestKey: `missing-${marker}` }, actor), /美容师/);
    const input = { requestKey, staffId, note: '测试' };
    const results = await Promise.all([service.redeem(holdingId, input, actor), service.redeem(holdingId, input, actor)]);
    assert.equal(results[0].usage.id, results[1].usage.id);
    const holding = await db.packageHolding.findUnique({ where: { id: holdingId } });
    const usages = await db.packageUsage.findMany({ where: { holdingId } });
    assert.equal(holding.remainingUses, 0);
    assert.equal(usages.length, 1);
    assert.equal(usages[0].staffName, '测试美容师');
    assert.equal(usages[0].remainingAfter, 0);
    const audit = await db.actionLog.findFirst({ where: { path: 'business:package-redeem', targetId: holdingId } });
    assert.equal(audit.beforeState.remainingUses, 1);
    assert.equal(audit.afterState.remainingUses, 0);
    assert.equal(audit.afterState.staffId, staffId);
    await assert.rejects(service.redeem(holdingId, { ...input, note: 'different' }, actor), /请求编号/);
    await db.packageHolding.update({ where: { id: holdingId }, data: { remainingUses: 3 } });
    const independent = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => service.redeem(holdingId, { requestKey: `independent-${marker}-${i}`, staffId }, actor)));
    assert.equal(independent.filter(result => result.status === 'fulfilled').length, 3);
    assert.equal(independent.filter(result => result.status === 'rejected').length, 5);
    assert.ok(independent.filter(result => result.status === 'rejected').every(result => result.reason?.statusCode === 409), '超出剩余次数应返回业务错误');
    assert.equal((await db.packageHolding.findUnique({ where: { id: holdingId } })).remainingUses, 0);
    await service.reverse(results[0].usage.id, '测试撤销', actor);
    await assert.rejects(service.reverse(results[0].usage.id, '再次撤销', actor), /已经撤销/);
    assert.equal((await db.packageHolding.findUnique({ where: { id: holdingId } })).remainingUses, 1);
    const closeout = { action: 'REFUND', requestKey: `refund-${marker}`, refundAmount: '10.00', reason: '测试退款', approvedBy: '测试老板' };
    const first = await service.closeout(holdingId, closeout, actor);
    const repeat = await service.closeout(holdingId, closeout, actor);
    assert.equal(first.audit.id, repeat.audit.id);
    assert.equal((await db.packageHolding.findUnique({ where: { id: holdingId } })).status, 'REFUNDED');
    await assert.rejects(service.redeem(holdingId, { requestKey: `closed-${marker}`, staffId }, actor), /暂停|退款|扣次/);
  } finally {
    await db.actionLog.deleteMany({ where: { targetId: holdingId } });
    await db.packageRefundAudit.deleteMany({ where: { holdingId } });
    await db.packageUsage.deleteMany({ where: { holdingId } });
    await db.packageHolding.deleteMany({ where: { id: holdingId } });
    await db.staff.deleteMany({ where: { id: staffId } });
    await db.$disconnect();
  }
});
