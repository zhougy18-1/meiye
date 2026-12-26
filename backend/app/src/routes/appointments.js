// backend/app/src/routes/appointments.js

import prisma from '../db/prisma.js';
import { generateUniqueId } from '../utils/id.js';
import {
  createAppointmentSchema,
  updateAppointmentStatusSchema,
  updateAppointmentScheduleSchema,
  appendAppointmentServicesSchema,
  appointmentsQuerySchema,
  capacityQuerySchema,
} from '../schemas/appointments.js';
import { applyAuth } from '../utils/applyAuth.js';
import { shopDayRange, shopTodayRange } from '../utils/shopTime.js';
import { computeDailyCapacity, assertNoBedConflict, BedConflictError } from '../utils/bookingCapacity.js';
import { reserveStaff, SchedulingError } from '../services/appointmentScheduling.js';
import { processMockOutbox } from '../services/wechatMockOutbox.js';
import { appointmentRequestHash, appointmentReplay } from '../services/appointmentRequest.js';
import { writeBusinessAudit } from '../services/auditBusiness.js';
import { rescheduleAppointment } from '../services/appointmentReschedule.js';
import { appendAppointmentServices } from '../services/appointmentAppend.js';
import { getAppointmentSettlements } from '../services/appointmentSettlement.js';
import { deleteExpiredAppointment } from '../services/appointmentDelete.js';

export default async function (fastify, opts) {
  applyAuth(fastify, opts);

  fastify.get('/count/today', async (request, reply) => {
    const { start: startOfToday, end: endOfToday } = shopTodayRange();

    const count = await prisma.appointment.count({
      where: {
        deletedAt: null,
        appointmentTime: {
          gte: startOfToday,
          lte: endOfToday,
        },
        // --- 核心修改：只统计“待确认”和“已确认”的预约 ---
        status: {
          in: ['PENDING', 'CONFIRMED']
        }
      }
    });

    return { count };
  });

  // P0 缺口补齐 EP-11：可约容量（四级可读，仅返回聚合占用数，不含会员手机号 / 完整经营数据）。
  fastify.get('/capacity', { schema: capacityQuerySchema }, async request => {
    return computeDailyCapacity(request.query.date);
  });

  fastify.post('/', { schema: createAppointmentSchema }, async (request, reply) => {
    const hash = appointmentRequestHash(request.body), requestKey = request.body.requestKey, actorId = request.user.id;
    const replay = async () => {
      const prior = await appointmentReplay(prisma, requestKey, actorId, hash);
      if (!prior) return null;
      if (prior.conflict) return reply.code(409).send({ message: '请求编号已用于其他预约或原预约不可用' });
      return reply.send(prior.appointment);
    };
    if (await replay()) return reply;

    const {
        memberId,
        customerName,
        customerPhone,
        appointmentTime,
        endTime,
        assignedStaffId,
        packageHoldingId,
        serviceIds,
        notes,
        customerType,
        sourceChannel,
        bedId,
      } = request.body;

    // 已保存会员的号码对店长只显示脱敏值，入库时须从会员资料取真实号码。
    const linkedMember = memberId ? await prisma.member.findUnique({
      where: { id: memberId }, select: { phone: true },
    }) : null;
    if (memberId && !linkedMember) return reply.code(404).send({ message: '会员不存在' });

    // 陷阱 T-06：店内 POST 原无任何冲突检测，本轮只新增床位冲突，
    // 不补手机号/员工 ±1h 检测（既有检测只在公开 booking.js，属不变更项）。
    const appointmentDate = new Date(appointmentTime);
    const endDate = new Date(endTime);
    if (!Number.isFinite(appointmentDate.getTime()) || !Number.isFinite(endDate.getTime()) || endDate <= appointmentDate) {
      return reply.code(400).send({ message: '请选择有效的开始与结束时间' });
    }
    const timeRangeStart = new Date(appointmentDate.getTime() - 60 * 60 * 1000);
    const timeRangeEnd = new Date(appointmentDate.getTime() + 60 * 60 * 1000);
      try {
      const newAppointment = await prisma.$transaction(async tx => {
        await tx.appointmentRequest.create({ data: { requestKey, actorId, requestHash: hash } });
        await assertNoBedConflict(tx, bedId, { start: timeRangeStart, end: timeRangeEnd });
        await reserveStaff(tx, assignedStaffId, appointmentDate, endDate);
        if (packageHoldingId) {
          const holding = await tx.packageHolding.findUnique({ where: { id: packageHoldingId }, include: { plan: true } });
          if (!holding || !memberId || holding.memberId !== memberId || holding.status !== 'ACTIVE' || holding.remainingUses < 1 || (holding.expiresAt && holding.expiresAt <= appointmentDate) || !serviceIds.includes(holding.serviceIdSnapshot || holding.plan.serviceId)) {
            throw new SchedulingError('请选择属于该客户且可用于所选项目的有效套餐', 400);
          }
        }
        const created = await tx.appointment.create({
        data: {
          id: await generateUniqueId(tx.appointment),
          customerName: customerName || '非会员用户',
          customerPhone: linkedMember?.phone || customerPhone,
          appointmentTime: appointmentDate,
          endTime: endDate,
          packageHoldingId: packageHoldingId || null,
          notes,
          status: 'PENDING',
          services: { connect: serviceIds.map(id => ({ id })) },
          ...(memberId && { member: { connect: { id: memberId } } }),
          ...(assignedStaffId && { staff: { connect: { id: assignedStaffId } } }),
          // T-07：三个新字段加入 create data，全部可空。
          customerType: customerType || null,
          sourceChannel: sourceChannel || null,
          bedId: bedId || null,
        },
        include: {
          member: true,
          staff: true,
          services: true,
        },
      });
        await tx.actionLog.create({ data: {
          actorId, actorName: request.user.username, actorRole: request.user.role,
          method: 'POST', path: 'business:appointment-create', statusCode: 200,
          targetType: 'appointment', targetId: created.id,
          afterState: { status: created.status, memberId: created.memberId, assignedStaffId: created.assignedStaffId, appointmentTime: created.appointmentTime.toISOString(), endTime: created.endTime?.toISOString() || null },
          completedAt: new Date(),
        } });
        await tx.appointmentRequest.update({ where: { requestKey }, data: { appointmentId: created.id } });
        if (process.env.NODE_ENV === 'test' && process.env.WECHAT_MOCK_ENABLED === 'true' && created.memberId) {
          await tx.wechatMockOutbox.create({ data: { appointmentId: created.id, memberId: created.memberId } });
        }
        return created;
      }, { isolationLevel: 'ReadCommitted' });
      if (process.env.NODE_ENV === 'test' && process.env.WECHAT_MOCK_ENABLED === 'true' && newAppointment.memberId) {
        try {
          await processMockOutbox(prisma, newAppointment.id);
        } catch (error) {
          request.log.error({ err: error }, 'test-only simulated appointment notification failed');
        }
      }
      return newAppointment;
      } catch (error) {
        if (error.code === 'P2002' && await replay()) return reply;
        if (error instanceof BedConflictError) return reply.code(error.statusCode).send({ message: error.message });
        if (error instanceof SchedulingError) return reply.code(error.statusCode).send({ message: error.message });
        throw error;
      }

  });

  fastify.get('/', { schema: appointmentsQuerySchema }, async (request, reply) => {
    const { startDate, endDate, staffId, status } = request.query;
    const where = { deletedAt: null };

    if (startDate && endDate) {
        const { start, end } = shopDayRange(startDate, endDate);
        where.appointmentTime = { gte: start, lte: end };
    }
    if (staffId) {
        where.assignedStaffId = staffId;
    }
    if (status) {
        where.status = status;
    }

      if (request.user.role === 'STYLIST') where.assignedStaffId = request.user.staffId;
      const appointments = await prisma.appointment.findMany({
        where,
        include: {
          member: { select: { id: true, name: true, phone: true } },
          staff: { select: { id: true, name: true } },
          services: { select: { id: true, name: true } },
        },
        orderBy: { appointmentTime: 'asc' },
      });
      const settlements = await getAppointmentSettlements(prisma, appointments);
      return appointments.map(appointment => ({ ...appointment, settlement: settlements.get(appointment.id) }));

  });

  fastify.patch('/:id/schedule', {
    onRequest: [fastify.hasRole(['ADMIN', 'MANAGER'])], schema: updateAppointmentScheduleSchema,
  }, async (request, reply) => {
    try {
      return await rescheduleAppointment(prisma, request.params.id, request.body, request.user);
    } catch (error) {
      if (error instanceof SchedulingError || error instanceof BedConflictError) return reply.code(error.statusCode).send({ message: error.message });
      if (error.code === 'P2034') return reply.code(409).send({ message: '预约同时被修改，请刷新后重试' });
      throw error;
    }
  });

  fastify.patch('/:id/services', {
    onRequest: [fastify.hasRole(['ADMIN', 'MANAGER'])], schema: appendAppointmentServicesSchema,
  }, async (request, reply) => {
    try {
      return await appendAppointmentServices(prisma, request.params.id, request.body, request.user);
    } catch (error) {
      if (error instanceof SchedulingError) return reply.code(error.statusCode).send({ message: error.message });
      if (error.code === 'P2034') return reply.code(409).send({ message: '预约同时被修改，请刷新后重新追加' });
      throw error;
    }
  });

  fastify.delete('/:id', {
    onRequest: [fastify.hasRole(['ADMIN', 'MANAGER'])],
    schema: { params: { type: 'object', required: ['id'], additionalProperties: false, properties: { id: { type: 'string', minLength: 1, maxLength: 191, pattern: '^[a-zA-Z0-9_-]+$' } } } },
  }, async (request, reply) => {
    try { return await deleteExpiredAppointment(prisma, request.params.id, request.user); }
    catch (error) {
      if (error instanceof SchedulingError) return reply.code(error.statusCode).send({ message: error.message });
      if (error.code === 'P2034') return reply.code(409).send({ message: '预约同时被修改，请刷新后重试' });
      throw error;
    }
  });

  fastify.patch('/:id/status', { schema: updateAppointmentStatusSchema }, async (request, reply) => {
      const { id } = request.params;
      const { status } = request.body;

      const transitions = { PENDING: ['CONFIRMED', 'EXPIRED'], CONFIRMED: ['ARRIVED', 'EXPIRED'], ARRIVED: ['IN_SERVICE', 'EXPIRED'], IN_SERVICE: ['COMPLETED'], COMPLETED: [] };
      const result = await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM Appointment WHERE id = ${id} FOR UPDATE`;
        const current = await tx.appointment.findUnique({ where: { id } });
        if (!current || current.deletedAt) return { error: 404, message: '预约不存在或已删除' };
        if (current.status === status) return { appointment: current };
        if (!transitions[current.status]?.includes(status)) return { error: 409, message: '预约状态不能这样变更' };
        const updated = await tx.appointment.update({ where: { id }, data: { status } });
        await writeBusinessAudit(tx, request.user, { action: 'appointment-status', targetType: 'appointment', targetId: id, before: { status: current.status }, after: { status: updated.status } });
        return { appointment: updated };
      });
      if (result.error) return reply.code(result.error).send({ message: result.message });
      return result.appointment;

  });
}
