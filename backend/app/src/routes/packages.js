import Decimal from 'decimal.js';
import { createPackageService, PackageError } from '../services/packages.js';
import { P0_GAP_POLICIES } from '../config/p0GapPolicies.js';
import { shopDayRange } from '../utils/shopTime.js';
import { writeBusinessAudit } from '../services/auditBusiness.js';

const id = { type: 'string', minLength: 1, maxLength: 191, pattern: '^[a-zA-Z0-9_-]+$' };
const money = { type: 'string', pattern: '^(0|[1-9][0-9]{0,7})(\\.[0-9]{1,2})?$' };
const requestKey = { type: 'string', minLength: 8, maxLength: 128, pattern: '^[a-zA-Z0-9_-]+$' };
const params = { type: 'object', required: ['id'], properties: { id } };
const body = (properties, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, required, properties });
const paymentMethods = ['CASH', 'WECHAT_PAY', 'ALIPAY', 'DOUYIN', 'MEITUAN', 'CARD_SWIPE', 'OTHER'];
// 退款/作废审计必填项：原因 + 审批人（时间由系统记录，操作人取 request.user）。
const reasonField = { type: 'string', minLength: 1, maxLength: 500 };
const approverField = { type: 'string', minLength: 1, maxLength: 191 };

export default async function packagesRoutes(fastify, opts) {
  const db = opts.db || (await import('../db/prisma.js')).default;
  const service = createPackageService(db);
  // 此模块自己强制鉴权，不依赖 register options 是否正确传入。
  fastify.addHook('onRequest', fastify.authenticate);
  const manager = async (request, reply) => {
    if (!['ADMIN', 'MANAGER'].includes(request.user?.role)) return reply.code(403).send({ message: '仅店长或管理员可以执行此操作' });
  };
  const ownerOnly = async (request, reply) => {
    if (request.user?.role !== 'ADMIN') return reply.code(403).send({ message: '此操作仅限老板执行' });
  };
  const handle = action => async (request, reply) => {
    try { return await action(request, reply); }
    catch (error) {
      if (error instanceof PackageError) return reply.code(error.statusCode).send({ message: error.message, ...(error.code === 'REDEEM_REJECTED' && { code: error.code }) });
      throw error;
    }
  };

  fastify.get('/services', async () => db.service.findMany({ where: { status: 'AVAILABLE' },
    select: { id: true, name: true, standardPrice: true, status: true }, orderBy: { sortOrder: 'asc' } }));
  fastify.get('/plans', async () => db.packagePlan.findMany({ include: { service: { select: { id: true, name: true } } }, orderBy: { createdAt: 'desc' } }));
  fastify.post('/plans', { preHandler: manager, schema: { body: body({
    name: { type: 'string', minLength: 1, maxLength: 100 }, serviceId: id,
    totalUses: { type: 'integer', minimum: 1, maximum: 1000 }, price: money,
    validDays: { type: ['integer', 'null'], minimum: 1, maximum: 3650 },
  }, ['name', 'serviceId', 'totalUses', 'price']) } }, handle(async request => {
    const input = request.body;
    if (!input.name.trim() || !new Decimal(input.price).greaterThan(0)) throw new PackageError('套餐名称不能为空，价格必须大于 0', 400);
    const item = await db.service.findUnique({ where: { id: input.serviceId } });
    if (!item || item.status !== 'AVAILABLE') throw new PackageError('请选择可用的护理项目', 400);
    return db.$transaction(async tx => {
      const plan = await tx.packagePlan.create({ data: { ...input, name: input.name.trim(), price: new Decimal(input.price).toFixed(2), createdBy: request.user.id }, include: { service: true } });
      await writeBusinessAudit(tx, request.user, { action:'package-plan-create', targetType:'packagePlan', targetId:plan.id, method:'POST', after:{name:plan.name,serviceId:plan.serviceId,totalUses:plan.totalUses,price:plan.price,validDays:plan.validDays,active:plan.active} });
      return plan;
    });
  }));

  fastify.patch('/plans/:id', { preHandler: ownerOnly, schema: { params, body: body({
    name: { type: 'string', minLength: 1, maxLength: 100 }, serviceId: id,
    totalUses: { type: 'integer', minimum: 1, maximum: 1000 }, price: money,
    active: { type: 'boolean' }, expectedRevision: { type: 'integer', minimum: 1 },
  }) } }, handle(async request => {
    const input = request.body;
    if (!input.name.trim() || !new Decimal(input.price).greaterThan(0)) throw new PackageError('套餐名称不能为空，价格必须大于 0', 400);
    return db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM PackagePlan WHERE id = ${request.params.id} FOR UPDATE`;
      const before = await tx.packagePlan.findUnique({ where: { id: request.params.id }, include: { service: true } });
      if (!before) throw new PackageError('套餐模板不存在', 404);
      if (before.revision !== input.expectedRevision) throw new PackageError('套餐模板已被修改，请刷新后重试', 409);
      const service = await tx.service.findUnique({ where: { id: input.serviceId } });
      // An existing retired project can be retained while editing other fields.
      if (!service || (input.serviceId !== before.serviceId && service.status !== 'AVAILABLE')) throw new PackageError('请选择可用的护理项目', 400);
      // Cover legacy/directly imported holdings too; acquire the same plan lock as purchase.
      await tx.packageHolding.updateMany({ where: { planId: before.id, serviceIdSnapshot: null }, data: {
        serviceIdSnapshot: before.serviceId, serviceNameSnapshot: before.service.name, planActiveSnapshot: before.active,
      } });
      const after = await tx.packagePlan.update({ where: { id: before.id }, data: {
        name: input.name.trim(), serviceId: input.serviceId, totalUses: input.totalUses,
        price: new Decimal(input.price).toFixed(2), active: input.active, revision: { increment: 1 },
      }, include: { service: true } });
      const snapshot = row => ({ name: row.name, serviceId: row.serviceId, serviceName: row.service.name, totalUses: row.totalUses, price: row.price.toString(), active: row.active, validDays: row.validDays, revision: row.revision });
      await writeBusinessAudit(tx, request.user, { action: 'package-plan-edit', targetType: 'packagePlan', targetId: before.id, method: 'PATCH', before: snapshot(before), after: snapshot(after) });
      return after;
    });
  }));
  fastify.delete('/plans/:id', { preHandler: ownerOnly, schema: { params } }, handle(async request => {
    return db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM PackagePlan WHERE id = ${request.params.id} FOR UPDATE`;
      const plan = await tx.packagePlan.findUnique({ where: { id: request.params.id }, include: { service: { select: { name: true } } } });
      if (!plan) throw new PackageError('套餐模板不存在', 404);
      const holdingCount = await tx.packageHolding.count({ where: { planId: plan.id } });
      if (holdingCount > 0) throw new PackageError('该套餐模板已有已售次卡，不能删除；请保留模板以维护历史台账', 409);
      await tx.packagePlan.delete({ where: { id: plan.id } });
      await writeBusinessAudit(tx, request.user, {
        action: 'package-plan-delete', targetType: 'packagePlan', targetId: plan.id, method: 'DELETE',
        before: { name: plan.name, serviceId: plan.serviceId, serviceName: plan.service?.name, totalUses: plan.totalUses, price: plan.price, validDays: plan.validDays, active: plan.active },
        after: { deleted: true },
      });
      return { message: '套餐模板已删除' };
    });
  }));
  fastify.get('/holdings', { schema: { querystring: body({ memberId: id }, []) } }, request => service.listHoldings(request.query.memberId));
  fastify.get('/service-records', { schema: { querystring: body({
    date: { type: 'string', format: 'date' }, staffId: id,
  }, []) } }, async request => {
    const { date } = request.query;
    const staffId = request.user.role === 'STYLIST' ? request.user.staffId : request.query.staffId;
    const day = date ? shopDayRange(date, date) : null;
    return db.packageUsage.findMany({
      where: { ...(staffId ? { staffId } : {}), ...(day ? { usedAt: { gte: day.start, lte: day.end } } : {}) },
      include: { holding: { select: { planName: true, serviceIdSnapshot: true, serviceNameSnapshot: true, member: { select: { id: true, name: true } }, plan: { select: { service: { select: { name: true } } } } } } },
      orderBy: { usedAt: 'desc' }, take: 500,
    });
  });
  fastify.post('/holdings', { preHandler: manager, schema: { body: body({ memberId: id, planId: id, paidAmount: money,
    paymentMethod: { type: 'string', enum: paymentMethods }, requestKey }) } }, handle(request => service.purchase(request.body, request.user)));
  fastify.post('/holdings/:id/redeem', { schema: { params, body: body({ requestKey, staffId: id, quantity: { type: 'integer', minimum: 1, maximum: 2147483647 }, appointmentId: id, note: { type: 'string', maxLength: 500 } }, ['requestKey', 'staffId']) } },
    handle(request => service.redeem(request.params.id, request.body, request.user)));
  fastify.post('/usages/:id/reverse', { preHandler: manager, schema: { params, body: body({ reason: { type: 'string', minLength: 1, maxLength: 500 } }) } },
    handle(request => {
      if (!request.body.reason.trim()) throw new PackageError('请填写撤销原因', 400);
      return service.reverse(request.params.id, request.body.reason.trim(), request.user);
    }));
  fastify.patch('/holdings/:id/status', { preHandler: manager, schema: { params, body: body({ status: { type: 'string', enum: ['ACTIVE', 'PAUSED'] } }) } },
    handle(async request => {
      return db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM PackageHolding WHERE id = ${request.params.id} FOR UPDATE`;
      const holding = await tx.packageHolding.findUnique({ where: { id: request.params.id } });
      if (!holding) throw new PackageError('次卡不存在', 404);
      // 终态不可逆：已退款/作废的套餐不允许通过暂停/恢复接口回到 ACTIVE 后再扣次。
      if (P0_GAP_POLICIES.CLOSED_STATUSES.includes(holding.status)) {
        throw new PackageError('已退款或作废的套餐不可再变更状态');
      }
      const updated = await tx.packageHolding.update({ where: { id: request.params.id }, data: { status: request.body.status } });
      await writeBusinessAudit(tx, request.user, { action:'package-status', targetType:'packageHolding', targetId:holding.id, before:{status:holding.status,remainingUses:holding.remainingUses}, after:{status:updated.status,remainingUses:updated.remainingUses} });
      return updated;
      }, { isolationLevel: 'ReadCommitted' });
    }));
  fastify.get('/summary', service.summary);

  // --- 退款 / 作废仅限老板；店长可继续管理套餐与查看台账 ---
  fastify.post('/holdings/:id/refund', {
    preHandler: ownerOnly,
    schema: { params, body: body({ requestKey, refundAmount: money, reason: reasonField, approvedBy: approverField }) },
  }, handle(request => service.closeout(request.params.id, {
    ...request.body,
    reason: request.body.reason.trim(),
    approvedBy: request.body.approvedBy.trim(),
    action: 'REFUND',
  }, request.user)));

  fastify.post('/holdings/:id/void', {
    preHandler: ownerOnly,
    schema: { params, body: body({ requestKey, reason: reasonField, approvedBy: approverField }) },
  }, handle(request => service.closeout(request.params.id, {
    ...request.body,
    reason: request.body.reason.trim(),
    approvedBy: request.body.approvedBy.trim(),
    action: 'VOID',
  }, request.user)));

  // 已作废/已退款的次卡仅老板可删除；扣次记录仍阻止删除，作废/退款审计则在置空关联后保留快照台账。
  fastify.delete('/holdings/:id', { preHandler: ownerOnly, schema: { params } }, handle(async request => {
    return db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM PackageHolding WHERE id = ${request.params.id} FOR UPDATE`;
      const holding = await tx.packageHolding.findUnique({ where: { id: request.params.id } });
      if (!holding) throw new PackageError('次卡不存在', 404);
      if (!P0_GAP_POLICIES.CLOSED_STATUSES.includes(holding.status)) throw new PackageError('仅已退款或已作废的次卡可以删除', 400);
      const [usageCount, auditCount] = await Promise.all([
        tx.packageUsage.count({ where: { holdingId: holding.id } }),
        tx.packageRefundAudit.count({ where: { holdingId: holding.id } }),
      ]);
      if (usageCount) throw new PackageError('该次卡已有扣次记录，不能删除；请保留台账', 409);
      if (auditCount) {
        await tx.packageRefundAudit.updateMany({
          where: { holdingId: holding.id },
          data: { holdingSnapshot: {
            id: holding.id,
            memberId: holding.memberId,
            planId: holding.planId,
            planName: holding.planName,
            paidAmount: holding.paidAmount.toString(),
            status: holding.status,
            totalUses: holding.totalUses,
            remainingUses: holding.remainingUses,
            purchasedAt: holding.purchasedAt.toISOString(),
          } },
        });
      }
      await tx.packageHolding.delete({ where: { id: holding.id } });
      await writeBusinessAudit(tx, request.user, { action:'package-holding-delete', targetType:'packageHolding', targetId:holding.id, before:{status:holding.status,memberId:holding.memberId,planName:holding.planName,paidAmount:holding.paidAmount}, after:{deleted:true} });
      return { message: '已作废次卡已删除' };
    });
  }));

  // --- P0 缺口补齐 EP-03：审计记录（只读留痕，四级可读，仅模块级 authenticate）---
  fastify.get('/holdings/:id/audits', { schema: { params } }, handle(request => service.listAudits(request.params.id)));
}
