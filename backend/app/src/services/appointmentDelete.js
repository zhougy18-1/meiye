import { SchedulingError } from './appointmentScheduling.js';
import { writeBusinessAudit } from './auditBusiness.js';

// Preserve the original appointment and financial/audit history. The same row lock
// used by status, scheduling and checkout makes deletion race-safe.
export async function deleteExpiredAppointment(db, id, actor) {
  if (!['ADMIN', 'MANAGER'].includes(actor?.role)) throw new SchedulingError('仅老板或店长可删除已失效预约', 403);
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM Appointment WHERE id = ${id} FOR UPDATE`;
    const current = await tx.appointment.findUnique({ where: { id } });
    if (!current) throw new SchedulingError('预约不存在', 404);
    if (current.deletedAt) return { id, deleted: true };
    if (current.status !== 'EXPIRED') throw new SchedulingError('仅已失效预约可以删除', 409);
    const hasUsage = await tx.packageUsage.count({ where: { appointmentId: id } });
    const priorCheckout = await tx.actionLog.findFirst({ where: {
      path: 'business:checkout', afterState: { path: '$.appointmentId', equals: id },
    }, select: { id: true } });
    if (current.transactionId || hasUsage || priorCheckout) {
      throw new SchedulingError('预约有关联收银或扣次历史，不能删除', 409);
    }
    const deletedAt = new Date();
    await tx.appointment.update({ where: { id }, data: { deletedAt, deletedBy: actor.id } });
    await writeBusinessAudit(tx, actor, {
      action: 'appointment-delete', targetType: 'appointment', targetId: id, method: 'DELETE',
      before: { status: current.status, deletedAt: null, memberId: current.memberId, appointmentTime: current.appointmentTime, assignedStaffId: current.assignedStaffId },
      after: { status: current.status, deletedAt, deletedBy: actor.id },
    });
    return { id, deleted: true };
  }, { isolationLevel: 'ReadCommitted' });
}
