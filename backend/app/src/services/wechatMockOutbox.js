import { createWechatMock } from './wechatMock.js';

function requireIsolatedMock() {
  if (process.env.NODE_ENV !== 'test' || process.env.WECHAT_MOCK_ENABLED !== 'true') throw new Error('Mock outbox disabled');
  const url = new URL(process.env.DATABASE_URL || '');
  if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !/(?:^|[_-])test(?:$|[_-])/i.test(url.pathname)) throw new Error('Mock outbox requires an isolated local test database');
}

// Delivery has a durable idempotency key. If the process exits after delivery
// but before marking DONE, the next worker reuses that key and completes it.
export async function processMockOutbox(db, appointmentId) {
  requireIsolatedMock();
  const row = await db.wechatMockOutbox.findUnique({ where: { appointmentId } });
  if (!row || row.status === 'DONE') return row;
  await db.wechatMockOutbox.updateMany({ where: { appointmentId, status: 'PENDING' }, data: { attempts: { increment: 1 } } });
  await createWechatMock(db).send({ memberId: row.memberId, appointmentId, requestKey: `appointment-created:${appointmentId}` });
  await db.wechatMockOutbox.updateMany({ where: { appointmentId, status: 'PENDING' }, data: { status: 'DONE', completedAt: new Date() } });
  return db.wechatMockOutbox.findUnique({ where: { appointmentId } });
}

export async function drainMockOutbox(db, log = console) {
  requireIsolatedMock();
  const pending = await db.wechatMockOutbox.findMany({ where: { status: 'PENDING' }, select: { appointmentId: true }, orderBy: [{ attempts: 'asc' }, { createdAt: 'asc' }], take: 30 });
  for (const item of pending) {
    try { await processMockOutbox(db, item.appointmentId); }
    catch (error) { log.error({ err: error, appointmentId: item.appointmentId }, '模拟通知待重试'); }
  }
  return pending.length;
}
