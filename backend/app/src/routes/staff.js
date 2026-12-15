// backend/app/src/routes/staff.js

import prisma from '../db/prisma.js';
import { generateId } from '../utils/id.js';
import { createStaffSchema, updateStaffSchema, staffListQuerySchema } from '../schemas/staff.js';
import { staffState, recordStaffAccountAudit } from '../services/staffAccountAudit.js';

export default async function (fastify, opts) {
  const managerAndAdminAccess = { onRequest: [fastify.authenticate, fastify.hasRole(['ADMIN', 'MANAGER'])] };
  fastify.get('/me', { onRequest: [fastify.authenticate] }, async (request, reply) => {
    if (!request.user.staffId) return reply.code(404).send({ message: '没有关联员工' });
    return prisma.staff.findUnique({ where: { id: request.user.staffId }, select: { id: true, name: true, position: true, shift: true, canPerformService: true } });
  });

  // 创建新员工
  fastify.post('/', { ...managerAndAdminAccess, schema: createStaffSchema }, async (request, reply) => {
    let { name, position, shift, canPerformService, phone, status, countsCommission, sortOrder } = request.body;

    // --- 核心修复：将空字符串转换为 null ---
    if (phone === '') {
      phone = null;
    }

    const newStaff = await prisma.$transaction(async tx => {
      const created = await tx.staff.create({
      data: {
        id: generateId(), 
        name, 
        position, 
        shift,
        canPerformService: canPerformService === true,
        phone, // 使用预处理后的 phone 值
        status: status || 'ACTIVE',
        countsCommission: countsCommission !== undefined ? countsCommission : true,
        sortOrder: sortOrder || 99,
      },
      });
      await recordStaffAccountAudit(tx, request.user, 'staff-create', 'staff', created.id, null, staffState(created));
      return created;
    });
    return newStaff;
  });

  // 获取所有员工列表
  fastify.get('/', { onRequest: [fastify.authenticate], schema: staffListQuerySchema }, async (request, reply) => {
    const { status } = request.query;
    const where = {};
    if (status) {
      where.status = status;
    }
    const staffList = await prisma.staff.findMany({
      where,
      orderBy: [
        { sortOrder: 'asc' },
        { hireDate: 'desc' }
      ],
    });
    return staffList;
  });

  // 更新员工信息
  fastify.put('/:id', { ...managerAndAdminAccess, schema: updateStaffSchema }, async (request, reply) => {
    const { id } = request.params;
    let { name, position, shift, canPerformService, phone, countsCommission, status, sortOrder } = request.body;
    const dataToUpdate = {};

    if (name !== undefined) dataToUpdate.name = name;
    if (position !== undefined) dataToUpdate.position = position;
    if (shift !== undefined) dataToUpdate.shift = shift;
    if (canPerformService !== undefined) dataToUpdate.canPerformService = canPerformService;
    if (phone !== undefined) {
      // --- 核心修复：将空字符串转换为 null ---
      dataToUpdate.phone = phone === '' ? null : phone;
    }
    if (countsCommission !== undefined) dataToUpdate.countsCommission = countsCommission;
    if (status !== undefined) dataToUpdate.status = status;
    if (sortOrder !== undefined) dataToUpdate.sortOrder = sortOrder;
    
    const updatedStaff = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM Staff WHERE id = ${id} FOR UPDATE`;
      const old = await tx.staff.findUnique({ where: { id } });
      const updated = await tx.staff.update({ where: { id }, data: dataToUpdate });
      if (status !== undefined && old?.status !== status) {
        const user = await tx.user.findUnique({ where: { staffId: id }, select: { id: true } });
        if (user) {
          await tx.user.update({ where: { id: user.id }, data: { authVersion: { increment: 1 } } });
          await tx.refreshToken.deleteMany({ where: { userId: user.id } });
        }
      }
      await recordStaffAccountAudit(tx, request.user, 'staff-update', 'staff', id, staffState(old), staffState(updated));
      return updated;
    });
    return updatedStaff;
  });

  // 删除员工 (保持不变)
  fastify.delete('/:id', managerAndAdminAccess, async (request, reply) => {
    const { id } = request.params;
    
    const outcome = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM Staff WHERE id = ${id} FOR UPDATE`;
        const staff = await tx.staff.findUnique({ where: { id } });
        if (!staff) return 404;
        if (staff.status !== 'INACTIVE') return 400;
        await tx.transaction.updateMany({ where: { staffId: id }, data: { staffId: null } });
        await tx.appointment.updateMany({ where: { assignedStaffId: id }, data: { assignedStaffId: null } });
        await tx.staff.delete({ where: { id } });
        await recordStaffAccountAudit(tx, request.user, 'staff-delete', 'staff', id, staffState(staff), { exists: false });
        return 200;
    });
    if (outcome === 404) return reply.code(404).send({ message: '员工不存在' });
    if (outcome === 400) return reply.code(400).send({ message: '删除失败：必须先将员工状态设为离职。' });

    return { message: '员工已删除' };
  });
}
