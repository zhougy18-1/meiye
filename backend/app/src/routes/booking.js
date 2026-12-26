// backend/app/src/routes/booking.js

import prisma from '../db/prisma.js';
import { generateUniqueId } from '../utils/id.js';
import { checkRateLimit, recordRequest } from '../utils/rateLimit.js';
import { sendNotification, formatAppointmentNotification } from '../utils/wxpush.js';
import { bookingOptionsSchema, createBookingSchema } from '../schemas/booking.js';
import { P0_GAP_POLICIES } from '../config/p0GapPolicies.js';
import { computeDailyCapacity, assertNoBedConflict, BedConflictError } from '../utils/bookingCapacity.js';
import { reserveStaff, SchedulingError } from '../services/appointmentScheduling.js';
import { appointmentRequestHash, appointmentReplay } from '../services/appointmentRequest.js';
import { writeBusinessAudit } from '../services/auditBusiness.js';

async function verifyBookingCode(code) {
  if (!code || code.length < 2) return false;

  const config = await prisma.systemConfig.findUnique({
    where: { id: 1 },
    select: { bookingCode: true }
  });

  return config?.bookingCode === code;
}

export default async function (fastify, opts) {

  // Anonymous intent is durably recorded before processing. Never store query
  // parameters, customer data or the booking access code.
  fastify.addHook('onRequest', async (request, reply) => {
    if (request.method !== 'POST') return;
    try {
      const entry = await prisma.actionLog.create({ data: { actorId: 'anonymous', actorName: 'anonymous', actorRole: 'PUBLIC', method: 'POST', path: '/api/public/booking', statusCode: 0 } });
      request.publicBookingAuditId = entry.id;
    } catch (error) {
      request.log.error({ err: error }, '公开预约审计不可用');
      return reply.code(503).send({ error: '服务暂不可用，请稍后重试' });
    }
  });
  fastify.addHook('onSend', async (request, reply, payload) => {
    if (request.publicBookingAuditId) {
      try { await prisma.actionLog.update({ where: { id: request.publicBookingAuditId }, data: { statusCode: reply.statusCode, completedAt: new Date() } }); }
      catch (error) { request.log.error({ err: error, auditId: request.publicBookingAuditId }, '公开预约审计待核查'); }
    }
    return payload;
  });

  // 获取预约选项（服务、员工、可用时段）
  // P0 缺口补齐 EP-13：新增可选 date，返回 beds + capacity（床位 × 时段剩余可约）。
  fastify.get('/options', { schema: bookingOptionsSchema }, async (request, reply) => {
    const { code, date } = request.query;

    if (!await verifyBookingCode(code)) {
      return reply.code(404).send({ error: '链接无效或已过期' });
    }

    const [services, staff, capacity] = await Promise.all([
      prisma.service.findMany({
        where: { status: 'AVAILABLE' },
        select: { id: true, name: true, standardPrice: true },
        orderBy: { sortOrder: 'asc' }
      }),
      prisma.staff.findMany({
        where: { status: 'ACTIVE' },
        select: { id: true, name: true },
        orderBy: { sortOrder: 'asc' }
      }),
      computeDailyCapacity(date),
    ]);

    return { services, staff, beds: [...P0_GAP_POLICIES.BEDS], capacity };
  });

  // 创建预约
  fastify.post('/', { schema: createBookingSchema }, async (request, reply) => {
    const { code } = request.query;

    if (!await verifyBookingCode(code)) {
      return reply.code(404).send({ error: '链接无效或已过期' });
    }

    const { requestKey } = request.body, requestHash = appointmentRequestHash(request.body), actorId = 'public-booking';
    const replay = async () => {
      const prior = await appointmentReplay(prisma, requestKey, actorId, requestHash);
      if (!prior) return null;
      if (prior.conflict) return reply.code(409).send({ error: '请求编号已用于其他预约或原预约不可用' });
      return reply.send({ success: true, message: '预约成功，我们会尽快与您确认', appointmentId: prior.appointment.id });
    };
    if (await replay()) return reply;

    // T-07：新字段加入白名单式解构；公开预约不向顾客询问，三字段留空由店长补录。
    const { customerName, customerPhone, appointmentTime, serviceIds, assignedStaffId, notes,
      customerType, sourceChannel, bedId } = request.body;

    // 频率限制检查 (IP + 手机号)
    const clientIp = request.ip || 'unknown';
    const rateLimitKey = `booking:${clientIp}:${customerPhone}`;
    const rateCheck = checkRateLimit(rateLimitKey);
    if (!rateCheck.allowed) {
      if (await replay()) return reply;
      return reply.code(429).send({
        error: `请稍后再试，${rateCheck.remainingSeconds}秒后可再次提交`
      });
    }

    // 预约时间验证
    const appointmentDate = new Date(appointmentTime);
    const now = new Date();
    if (!Number.isFinite(appointmentDate.getTime()) || appointmentDate <= now) {
      return reply.code(400).send({ error: '预约时间必须在当前时间之后' });
    }

    // 冲突检测: 同手机号+同时段(前后1小时内)
    const timeRangeStart = new Date(appointmentDate.getTime() - 60 * 60 * 1000);
    const timeRangeEnd = new Date(appointmentDate.getTime() + 60 * 60 * 1000);

    const phoneConflict = await prisma.appointment.findFirst({
      where: {
        deletedAt: null,
        customerPhone,
        appointmentTime: { gte: timeRangeStart, lte: timeRangeEnd },
        status: { in: ['PENDING', 'CONFIRMED', 'ARRIVED', 'IN_SERVICE'] }
      }
    });

    if (phoneConflict) {
      if (await replay()) return reply;
      return reply.code(409).send({ error: '您在该时段已有预约' });
    }


    // P0 缺口补齐：新增「同床位同时段不可重复占用」，复用既有 ±1h 窗口；
    // 既有手机号 / 员工冲突检测零改动。
    try {
      await assertNoBedConflict(prisma, bedId, { start: timeRangeStart, end: timeRangeEnd });
    } catch (error) {
      if (error instanceof BedConflictError) { if (await replay()) return reply; return reply.code(error.statusCode).send({ error: error.message }); }
      throw error;
    }

    // 验证服务ID有效性
    const validServices = await prisma.service.findMany({
      where: { id: { in: serviceIds }, status: 'AVAILABLE' },
      select: { id: true }
    });

    if (validServices.length !== serviceIds.length) {
      return reply.code(400).send({ error: '所选服务不存在或已下架' });
    }

    // 验证员工ID有效性
    if (assignedStaffId) {
      const validStaff = await prisma.staff.findUnique({
        where: { id: assignedStaffId, status: 'ACTIVE' }
      });
      if (!validStaff) {
        return reply.code(400).send({ error: '所选员工不存在或已离职' });
      }
    }

    // 创建预约
    let appointment;
    try {
    const endDate = new Date(appointmentDate.getTime() + 60 * 60 * 1000);
    appointment = await prisma.$transaction(async tx => {
      await tx.appointmentRequest.create({ data: { requestKey, actorId, requestHash } });
      await reserveStaff(tx, assignedStaffId, appointmentDate, endDate);
      const created = await tx.appointment.create({
      data: {
        id: await generateUniqueId(tx.appointment),
        customerName: customerName || '用户',
        customerPhone,
        appointmentTime: appointmentDate,
        endTime: endDate,
        notes,
        status: 'PENDING',
        services: { connect: serviceIds.map(id => ({ id })) },
        ...(assignedStaffId && { staff: { connect: { id: assignedStaffId } } }),
        // T-07：三个新字段加入 create data，全部可空（旧记录显示「未标注」）。
        customerType: customerType || null,
        sourceChannel: sourceChannel || null,
        bedId: bedId || null,
      },
      include: {
        services: { select: { id: true, name: true } },
        staff: { select: { id: true, name: true } },
      }
    });
      await writeBusinessAudit(tx, { id: 'anonymous', username: 'anonymous', role: 'PUBLIC' }, { action: 'public-appointment-create', targetType: 'appointment', targetId: created.id, method: 'POST', before: { exists: false }, after: { status: created.status, appointmentTime: created.appointmentTime, assignedStaffId: created.assignedStaffId || null } });
      await tx.appointmentRequest.update({ where: { requestKey }, data: { appointmentId: created.id } });
      return created;
    }, { isolationLevel: 'ReadCommitted' });
    } catch (error) {
      if (error.code === 'P2002' && await replay()) return;
      if (error instanceof SchedulingError) return reply.code(error.statusCode).send({ error: error.message });
      throw error;
    }
    recordRequest(rateLimitKey);

    // 异步发送微信通知
    const notificationData = formatAppointmentNotification(appointment);
    sendNotification(notificationData).catch(err => {
      console.error('[Booking] Notification failed:', err);
    });

    return {
      success: true,
      message: '预约成功，我们会尽快与您确认',
      appointmentId: appointment.id
    };
  });
}
