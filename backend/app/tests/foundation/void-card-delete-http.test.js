import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

test('老板可删除办理后作废且有作废审计的次卡，审计保留；店长拒绝', async () => {
  const dbUrl = new URL(process.env.DATABASE_URL || '');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(dbUrl.hostname, '127.0.0.1');
  assert.match(dbUrl.pathname, /(?:^|[_-])test(?:$|[_-])/i);
  const { default: db } = await import('../../src/db/prisma.js');
  const base = 'http://127.0.0.1:13372/api';
  const marker = randomUUID();
  const holdingIds = [`holding-${marker}-owner`, `holding-${marker}-manager`];
  const call = (path, method = 'GET', body, token) => fetch(base + path, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let adminToken, managerToken;
  try {
    // 使用与隔离测试相同的本地 JWT 夹具，避免触发登录限流；不接触生产凭据。
    const jwt = (await import('jsonwebtoken')).default;
    const { credentialVersion } = await import('../../src/utils/shopIdentity.js');
    const admin = await db.user.findUniqueOrThrow({ where: { username: process.env.ADMIN_USERNAME } });
    const manager = await db.user.findUniqueOrThrow({ where: { username: process.env.MANAGER_USERNAME } });
    const token = user => jwt.sign({ id: user.id, username: user.username, role: user.role, credentialVersion: credentialVersion(user) }, process.env.JWT_SECRET, { expiresIn: '1h' });
    adminToken = token(admin);
    managerToken = token(manager);
    for (const id of holdingIds) await db.packageHolding.create({ data: {
      id, memberId: 'm7700001', planId: 'demo-plan-001', planName: `QA 作废可删 ${marker}`,
      totalUses: 1, remainingUses: 1, paidAmount: '1.00', paymentMethod: 'CASH',
      createdBy: 'qa-owner', createdByName: 'QA老板', requestKey: `purchase-${id}`,
    } });
    const voidBody = id => ({ requestKey: `void-${id}`, reason: 'QA 办理后作废', approvedBy: 'QA老板' });
    for (const id of holdingIds) {
      const response = await call(`/packages/holdings/${id}/void`, 'POST', voidBody(id), adminToken);
      assert.equal(response.status, 200, `作废应成功: ${response.status}`);
    }
    const blocked = await call(`/packages/holdings/${holdingIds[1]}`, 'DELETE', undefined, managerToken);
    assert.equal(blocked.status, 403, `店长删除应拒绝: ${blocked.status}`);
    const deleted = await call(`/packages/holdings/${holdingIds[0]}`, 'DELETE', undefined, adminToken);
    assert.equal(deleted.status, 200, `老板删除应成功: ${deleted.status} ${await deleted.text()}`);
    assert.equal(await db.packageHolding.findUnique({ where: { id: holdingIds[0] } }), null);
    const audit = await db.packageRefundAudit.findFirst({ where: { requestKey: `void-${holdingIds[0]}` } });
    assert.ok(audit, '作废审计必须保留');
    assert.equal(audit.holdingId, null, '删除后审计关联应置空');
    assert.equal(audit.holdingSnapshot?.id, holdingIds[0]);
  } finally {
    await db.actionLog.deleteMany({ where: { targetId: { in: holdingIds } } });
    await db.packageRefundAudit.deleteMany({ where: { requestKey: { in: holdingIds.map(id => `void-${id}`) } } });
    await db.packageHolding.deleteMany({ where: { id: { in: holdingIds } } });
    await db.$disconnect();
  }
});
