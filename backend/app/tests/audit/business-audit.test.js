import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

test('package business audits are atomic, have exact before/after and preserve retry semantics', async () => {
  const url = new URL(process.env.DATABASE_URL || '');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(url.hostname, '127.0.0.1'); assert.equal(url.port, '13371');
  assert.equal(url.pathname, '/m77_audit2_test');
  const { default: db } = await import('../../src/db/prisma.js');
  const { createPackageService } = await import('../../src/services/packages.js');
  const marker = randomUUID(), staffId = `audit-staff-${marker}`;
  const actor = { id: `audit-actor-${marker}`, username: '审计测试', role: 'ADMIN' };
  const service = createPackageService(db);
  const purchase = { memberId: 'm7700001', planId: 'demo-plan-001', paidAmount: '60.00', paymentMethod: 'CASH', requestKey: `buy-${marker}` };
  let holding, usage;
  const failAudit = async path => {
    assert.match(path, /^business:package-(purchase|reverse|closeout)$/);
    await db.$executeRawUnsafe(`CREATE TRIGGER test_audit_atomic BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path = '${path}' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'test audit failure'; END IF; END`);
  };
  const restoreAudit = () => db.$executeRawUnsafe('DROP TRIGGER IF EXISTS test_audit_atomic');
  try {
    await db.staff.create({ data: { id: staffId, name: '虚构员工', position: '美容师', canPerformService: true } });
    await failAudit('business:package-purchase');
    await assert.rejects(service.purchase(purchase, actor));
    assert.equal(await db.packageHolding.count({ where: { requestKey: purchase.requestKey } }), 0);
    await restoreAudit();
    holding = await service.purchase(purchase, actor);
    assert.equal((await service.purchase(purchase, actor)).id, holding.id);
    const purchaseLogs = await db.actionLog.findMany({ where: { path: 'business:package-purchase', targetId: holding.id } });
    assert.equal(purchaseLogs.length, 1); assert.equal(purchaseLogs[0].afterState.remainingUses, 3);
    assert.equal(purchaseLogs[0].afterState.paidAmount, '60');
    usage = (await service.redeem(holding.id, { requestKey: `use-${marker}`, staffId }, actor)).usage;
    await failAudit('business:package-reverse');
    await assert.rejects(service.reverse(usage.id, '测试撤销', actor));
    assert.equal((await db.packageUsage.findUnique({ where: { id: usage.id } })).reversedAt, null);
    assert.equal((await db.packageHolding.findUnique({ where: { id: holding.id } })).remainingUses, 2);
    await restoreAudit();
    await service.reverse(usage.id, '测试撤销', actor);
    const reverse = await db.actionLog.findFirst({ where: { path: 'business:package-reverse', targetId: holding.id } });
    assert.equal(reverse.beforeState.remainingUses, 2); assert.equal(reverse.afterState.remainingUses, 3);
    const closeout = { action: 'REFUND', requestKey: `refund-${marker}`, refundAmount: '10.00', reason: '测试退款', approvedBy: '测试' };
    await failAudit('business:package-closeout');
    await assert.rejects(service.closeout(holding.id, closeout, actor));
    assert.equal((await db.packageHolding.findUnique({ where: { id: holding.id } })).status, 'ACTIVE');
    assert.equal(await db.packageRefundAudit.count({ where: { requestKey: closeout.requestKey } }), 0);
    await restoreAudit();
    const retries = await Promise.all([service.closeout(holding.id, closeout, actor), service.closeout(holding.id, closeout, actor)]);
    assert.equal(retries[0].audit.id, retries[1].audit.id);
    const closeoutLogs = await db.actionLog.findMany({ where: { path: 'business:package-closeout', targetId: holding.id } });
    assert.equal(closeoutLogs.length, 1); assert.deepEqual(closeoutLogs[0].beforeState, { status: 'ACTIVE', remainingUses: 3 });
    assert.equal(closeoutLogs[0].afterState.status, 'REFUNDED'); assert.equal(closeoutLogs[0].afterState.remainingUses, 0);
  } finally {
    await restoreAudit();
    if (holding) {
      await db.actionLog.deleteMany({ where: { targetId: holding.id } });
      await db.packageRefundAudit.deleteMany({ where: { holdingId: holding.id } });
      await db.packageUsage.deleteMany({ where: { holdingId: holding.id } });
      await db.packageHolding.deleteMany({ where: { id: holding.id } });
    }
    await db.staff.deleteMany({ where: { id: staffId } });
    await db.$disconnect();
  }
});
