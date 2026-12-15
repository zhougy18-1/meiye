import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

test('audit write failure rolls back package debit and usage', async () => {
  const url = new URL(process.env.DATABASE_URL || '');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(url.hostname, '127.0.0.1');
  assert.match(url.pathname, /(?:^|[_-])test(?:$|[_-])/i);
  const { default: db } = await import('../../src/db/prisma.js');
  const { createPackageService } = await import('../../src/services/packages.js');
  const marker = randomUUID(), staffId = `audit-s-${marker}`, holdingId = `audit-h-${marker}`;
  try {
    await db.staff.create({ data: { id: staffId, name: '虚构员工', position: '美容师', canPerformService: true } });
    await db.packageHolding.create({ data: { id: holdingId, memberId: 'm7700001', planId: 'demo-plan-001', planName: '测试套餐', totalUses: 1, remainingUses: 1, paidAmount: 1, paymentMethod: 'CASH', createdBy: 'test', createdByName: 'test', requestKey: `buy-${marker}` } });
    await db.$executeRawUnsafe("CREATE TRIGGER test_reject_audit BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path = 'business:package-redeem' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'test audit failure'; END IF; END");
    await assert.rejects(createPackageService(db).redeem(holdingId, { requestKey: `use-${marker}`, staffId }, { id: 'test', username: 'test', role: 'ADMIN' }));
    assert.equal((await db.packageHolding.findUnique({ where: { id: holdingId } })).remainingUses, 1);
    assert.equal(await db.packageUsage.count({ where: { holdingId } }), 0);
  } finally {
    await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS test_reject_audit');
    await db.packageUsage.deleteMany({ where: { holdingId } });
    await db.packageHolding.deleteMany({ where: { id: holdingId } });
    await db.staff.deleteMany({ where: { id: staffId } });
    await db.$disconnect();
  }
});

test('a failed audit intent blocks the staff mutation before execution', async () => {
  const url = new URL(process.env.DATABASE_URL || '');
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(url.hostname, '127.0.0.1'); assert.match(url.pathname, /(?:^|[_-])test(?:$|[_-])/i);
  const { default: db } = await import('../../src/db/prisma.js');
  const staffId = `audit-intent-${randomUUID()}`;
  try {
    const login = await fetch('http://127.0.0.1:13372/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD }) });
    assert.equal(login.status, 200); const { accessToken } = await login.json();
    await db.staff.create({ data: { id: staffId, name: '虚构员工', position: '美容师', status: 'ACTIVE' } });
    await db.$executeRawUnsafe("CREATE TRIGGER test_reject_audit BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path = '/api/staff/:id' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'test intent failure'; END IF; END");
    const result = await fetch(`http://127.0.0.1:13372/api/staff/${staffId}`, { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ status: 'INACTIVE' }) });
    assert.equal(result.status, 503);
    assert.equal((await db.staff.findUnique({ where: { id: staffId } })).status, 'ACTIVE');
  } finally {
    await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS test_reject_audit');
    await db.staff.deleteMany({ where: { id: staffId } });
    await db.$disconnect();
  }
});
