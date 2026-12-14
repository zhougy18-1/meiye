import { createHash, randomBytes } from 'node:crypto';

// This is a deterministic local simulation, not a WeChat or SMS provider.
// Calling code must be unreachable unless NODE_ENV=test AND WECHAT_MOCK_ENABLED=true.
class MockError extends Error {
  constructor(message, statusCode = 400) { super(message); this.statusCode = statusCode; }
}
const hash = value => createHash('sha256').update(value).digest('hex');
const text = (value, limit = 191) => typeof value === 'string' && value.length > 0 && value.length <= limit;
const ttl = value => Number.isInteger(value) && value > 0 && value <= 3600;
const expires = seconds => new Date(Date.now() + seconds * 1000);
async function lockMember(tx, memberId) {
  const rows = await tx.$queryRaw`SELECT id FROM Member WHERE id = ${memberId} FOR UPDATE`;
  if (!rows.length) throw new MockError('会员不存在', 404);
}
export function createWechatMock(db) {
  if (process.env.NODE_ENV !== 'test' || process.env.WECHAT_MOCK_ENABLED !== 'true') throw new Error('WeChat mock is restricted to explicit test mode');
  return {
    async issueTicket({ memberId, mockOpenId, ttlSeconds = 300 }) {
      if (!text(memberId) || !text(mockOpenId) || !mockOpenId.startsWith('mock_') || !ttl(ttlSeconds)) throw new MockError('模拟身份参数无效');
      const ticket = randomBytes(32).toString('base64url');
      await db.$transaction(async tx => {
        await lockMember(tx, memberId);
        await tx.wechatMockTicket.create({ data: { tokenHash: hash(ticket), memberId, mockOpenId, expiresAt: expires(ttlSeconds) } });
      });
      return { ticket }; // Only this test-only endpoint exposes a simulated provider ticket.
    },
    async bind({ memberId, ticket }) {
      if (!text(memberId) || !text(ticket, 128)) throw new MockError('绑定参数无效');
      try {
        return await db.$transaction(async tx => {
          await lockMember(tx, memberId);
          const tokenHash = hash(ticket);
          const auth = await tx.wechatMockTicket.findUnique({ where: { tokenHash } });
          if (!auth || auth.memberId !== memberId || auth.consumedAt || auth.expiresAt <= new Date()) throw new MockError('授权凭证无效或已过期', 401);
          if (await tx.wechatMockBinding.findUnique({ where: { memberId } }) || await tx.wechatMockBinding.findUnique({ where: { mockOpenId: auth.mockOpenId } })) throw new MockError('会员或模拟身份已绑定', 409);
          await tx.wechatMockBinding.create({ data: { memberId, mockOpenId: auth.mockOpenId } });
          await tx.wechatMockTicket.update({ where: { id: auth.id }, data: { consumedAt: new Date() } });
          return { memberId, bound: true };
        });
      } catch (error) { if (error.code === 'P2002') throw new MockError('会员或模拟身份已绑定', 409); throw error; }
    },
    async unbind(memberId) {
      if (!text(memberId)) throw new MockError('会员参数无效');
      return db.$transaction(async tx => {
        await lockMember(tx, memberId);
        const deleted = await tx.wechatMockBinding.deleteMany({ where: { memberId } });
        await tx.wechatMockGrant.deleteMany({ where: { memberId } });
        await tx.wechatMockTicket.updateMany({ where: { memberId, consumedAt: null }, data: { consumedAt: new Date() } });
        return { memberId, bound: false, existed: deleted.count === 1 };
      });
    },
    async authorize({ memberId, ttlSeconds = 300 }) {
      if (!text(memberId) || !ttl(ttlSeconds)) throw new MockError('授权参数无效');
      return db.$transaction(async tx => {
        await lockMember(tx, memberId);
        const binding = await tx.wechatMockBinding.findUnique({ where: { memberId } });
        if (!binding) throw new MockError('尚未绑定模拟身份', 409);
        const grant = await tx.wechatMockGrant.create({ data: { memberId, mockOpenId: binding.mockOpenId, expiresAt: expires(ttlSeconds) } });
        return { grantId: grant.id, expiresAt: grant.expiresAt };
      });
    },
    async send({ memberId, appointmentId, requestKey, simulatedFailure = false }) {
      if (!text(memberId) || !text(appointmentId) || !text(requestKey, 128) || typeof simulatedFailure !== 'boolean') throw new MockError('推送参数无效');
      return db.$transaction(async tx => {
        await lockMember(tx, memberId);
        const old = await tx.wechatMockDelivery.findUnique({ where: { requestKey } });
        if (old) {
          if (old.memberId !== memberId || old.appointmentId !== appointmentId || old.simulatedFailure !== simulatedFailure) throw new MockError('请求编号已用于其他推送', 409);
          return old;
        }
        const appointment = await tx.appointment.findUnique({ where: { id: appointmentId }, select: { memberId: true } });
        if (!appointment || appointment.memberId !== memberId) throw new MockError('预约与会员不匹配', 409);
        const binding = await tx.wechatMockBinding.findUnique({ where: { memberId } });
        const grant = binding && await tx.wechatMockGrant.findFirst({ where: { memberId, mockOpenId: binding.mockOpenId, consumedAt: null, expiresAt: { gt: new Date() } }, orderBy: { expiresAt: 'asc' } });
        if (grant) await tx.wechatMockGrant.update({ where: { id: grant.id }, data: { consumedAt: new Date() } });
        const outcome = grant && !simulatedFailure ? 'WECHAT_SIMULATED' : 'SMS_SIMULATED';
        return tx.wechatMockDelivery.create({ data: { requestKey, memberId, appointmentId, simulatedFailure, outcome, grantId: grant?.id || null } });
      }, { isolationLevel: 'ReadCommitted' }).catch(error => { if (error.code === 'P2002') throw new MockError('请求编号冲突', 409); throw error; });
    },
  };
}
