// backend/app/src/routes/services.js

import prisma from '../db/prisma.js';
import { generateId } from '../utils/id.js';
import { createServiceSchema, updateServiceSchema } from '../schemas/services.js';
import { writeBusinessAudit } from '../services/auditBusiness.js';
const state = ({ name, standardPrice, status, sortOrder, noDiscount }) => ({ name, standardPrice, status, sortOrder, noDiscount });

export default async function (fastify, opts) {
  const adminOnlyAccess = { onRequest: [fastify.authenticate, fastify.hasRole('ADMIN')] };

  // 创建新服务项目
  fastify.post('/', { ...adminOnlyAccess, schema: createServiceSchema }, async (request, reply) => {
    const { name, standardPrice, status, sortOrder, noDiscount } = request.body;
    const newService = await prisma.$transaction(async tx => { const created = await tx.service.create({
      data: {
        id: generateId(),
        name,
        standardPrice,
        status,
        sortOrder: sortOrder || 99,
        noDiscount: noDiscount || false,
      },
    }); await writeBusinessAudit(tx, request.user, { action:'service-create', targetType:'service', targetId:created.id, after:state(created), method:'POST' }); return created; });
    return newService;
  });

  // 获取所有服务项目列表
  fastify.get('/', { onRequest: [fastify.authenticate] }, async (request, reply) => {
    const { status } = request.query;
    const where = {};
    if (status) {
      where.status = status;
    }
    const services = await prisma.service.findMany({
      where,
      orderBy: [
        { sortOrder: 'asc' },
        { name: 'asc' }
      ],
    });
    return services;
  });

  // 更新服务项目信息
  fastify.put('/:id', { ...adminOnlyAccess, schema: updateServiceSchema }, async (request, reply) => {
    const { id } = request.params;
    const { name, standardPrice, status, sortOrder, noDiscount } = request.body;
    const updatedService = await prisma.$transaction(async tx => { await tx.$queryRaw`SELECT id FROM Service WHERE id = ${id} FOR UPDATE`; const before = await tx.service.findUniqueOrThrow({where:{id}}); const updated = await tx.service.update({
      where: { id },
      data: {
        name,
        standardPrice,
        status,
        sortOrder: sortOrder !== undefined ? sortOrder : 99,
        noDiscount: noDiscount !== undefined ? noDiscount : false,
      },
    }); await writeBusinessAudit(tx, request.user, { action:'service-update', targetType:'service', targetId:id, before:state(before), after:state(updated), method:'PUT' }); return updated; });
    return updatedService;
  });

  // --- 新增：物理删除服务项目 ---
  fastify.delete('/:id', adminOnlyAccess, async (request, reply) => {
    const { id } = request.params;
    
    // 安全检查：确保服务项目存在且已下架
    return prisma.$transaction(async tx => { await tx.$queryRaw`SELECT id FROM Service WHERE id = ${id} FOR UPDATE`; const service = await tx.service.findUnique({ where: { id } });
    if (!service) {
      throw Object.assign(new Error('服务项目不存在'), { statusCode: 404 });
    }
    if (service.status !== 'UNAVAILABLE') {
      throw Object.assign(new Error('删除失败：必须先将服务项目下架。'), { statusCode: 400 });
    }

    // 有历史引用时不能物理删除：保留收银、预约、工资和审计链，只做下架归档。
    const [relatedTransactions, relatedAppointments, relatedPlans, relatedHoldings] = await Promise.all([
      tx.transactionItem.count({ where: { serviceId: id } }),
      tx.appointment.count({ where: { services: { some: { id } } } }),
      tx.packagePlan.count({ where: { serviceId: id } }),
      tx.packageHolding.count({ where: { serviceIdSnapshot: id } }),
    ]);
    if (relatedTransactions || relatedAppointments || relatedPlans || relatedHoldings) {
      const archived = await tx.service.update({ where: { id }, data: { status: 'UNAVAILABLE' } });
      await writeBusinessAudit(tx, request.user, { action:'service-archive', targetType:'service', targetId:id, before:state(service), after:state(archived), method:'DELETE' });
      return { message: '该服务已有历史引用，已安全下架归档，历史记录保持不变。', archived: true };
    }
    await tx.service.delete({ where: { id } });
    await writeBusinessAudit(tx, request.user, { action:'service-delete', targetType:'service', targetId:id, before:state(service), after:{deleted:true}, method:'DELETE' });
    return { message: '服务项目已删除', deleted: true };
    });
  });
}
