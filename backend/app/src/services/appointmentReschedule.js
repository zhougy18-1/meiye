import { reserveStaff, SchedulingError } from './appointmentScheduling.js';
import { assertNoBedConflict } from '../utils/bookingCapacity.js';
import { writeBusinessAudit } from './auditBusiness.js';

const editable = new Set(['PENDING', 'CONFIRMED', 'ARRIVED']);
const state = row => ({
  appointmentTime: new Date(row.appointmentTime).toISOString(),
  endTime: row.endTime ? new Date(row.endTime).toISOString() : null,
  assignedStaffId: row.assignedStaffId || null, status: row.status,
});

// An absolute update plus the caller's original snapshot permits safe retries
// while refusing stale edits. The appointment, resource locks and audit share a transaction.
export async function rescheduleAppointment(db, id, body, actor) {
  const start = new Date(body.appointmentTime), end = new Date(body.endTime);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) {
    throw new SchedulingError('结束时间必须晚于开始时间', 400);
  }
  const shopStart = new Date(start.getTime() + 8 * 3600000).toISOString().slice(0, 10);
  const shopEnd = new Date(end.getTime() + 8 * 3600000).toISOString().slice(0, 10);
  if (shopStart !== shopEnd) throw new SchedulingError('开始与结束时间必须在同一天', 400);
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM Appointment WHERE id = ${id} FOR UPDATE`;
    const current = await tx.appointment.findUnique({ where: { id }, include: { services: { select: { id: true } } } });
    if (!current || current.deletedAt) throw new SchedulingError('预约不存在或已删除', 404);
    if (!editable.has(current.status) || current.transactionId) throw new SchedulingError('仅待确认、生效中或已到店的预约可以改期；服务及结算记录不能改动');
    const before = state(current);
    const after = state({ ...current, appointmentTime: start, endTime: end, assignedStaffId: body.assignedStaffId });
    // Return an already-applied request without adding another business audit.
    if (JSON.stringify(before) === JSON.stringify(after)) return current;
    if (JSON.stringify(before) !== JSON.stringify(state(body.expectedSchedule))) {
      throw new SchedulingError('预约已被其他人修改，请刷新后重新调整');
    }
    await reserveStaff(tx, body.assignedStaffId, start, end, id);
    await assertNoBedConflict(tx, current.bedId, {
      start: new Date(start.getTime() - 3600000), end: new Date(start.getTime() + 3600000),
    }, id);
    if (current.packageHoldingId) {
      const holding = await tx.packageHolding.findUnique({ where: { id: current.packageHoldingId }, include: { plan: true } });
      if (!holding || holding.memberId !== current.memberId || holding.status !== 'ACTIVE' || holding.remainingUses < 1
        || (holding.expiresAt && holding.expiresAt <= start) || !current.services.some(service => service.id === (holding.serviceIdSnapshot || holding.plan.serviceId))) {
        throw new SchedulingError('预约关联套餐在新时段不可用，请先核对套餐有效期及剩余次数');
      }
    }
    const updated = await tx.appointment.update({ where: { id }, data: {
      appointmentTime: start, endTime: end, assignedStaffId: body.assignedStaffId,
    }, include: { member: { select: { id: true, name: true, phone: true } }, staff: true, services: true } });
    await writeBusinessAudit(tx, actor, { action: 'appointment-reschedule', targetType: 'appointment', targetId: id, before, after });
    return updated;
  }, { isolationLevel: 'ReadCommitted' });
}
