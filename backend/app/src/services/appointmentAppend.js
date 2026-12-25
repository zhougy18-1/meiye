import { reserveStaff, SchedulingError, occupyingStatuses } from './appointmentScheduling.js';
import { writeBusinessAudit } from './auditBusiness.js';
import { getAppointmentSettlement } from './appointmentSettlement.js';

const editable = new Set(['PENDING', 'CONFIRMED', 'ARRIVED', 'IN_SERVICE']);
const serviceIds = row => [...(row.serviceIds || row.services.map(item => item.id))].sort();
const state = row => ({
  appointmentTime: new Date(row.appointmentTime).toISOString(),
  endTime: row.endTime ? new Date(row.endTime).toISOString() : null,
  assignedStaffId: row.assignedStaffId || null, status: row.status, serviceIds: serviceIds(row),
});
const details = {
  services: { select: { id: true, name: true } },
  member: { select: { id: true, name: true, phone: true } },
  staff: { select: { id: true, name: true } },
};

export async function appendAppointmentServices(db, id, body, actor) {
  const expected = state(body.expectedAppointment);
  const start = new Date(expected.appointmentTime);
  const originalEnd = expected.endTime ? new Date(expected.endTime) : new Date(start.getTime() + 3600000);
  const end = new Date(originalEnd.getTime() + body.additionalMinutes * 60000);
  if (originalEnd <= start || !Number.isFinite(end.getTime()) || end <= originalEnd) throw new SchedulingError('预约时间无效，请刷新核对', 400);
  const shopDay = date => new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 10);
  if (shopDay(start) !== shopDay(end)) throw new SchedulingError('追加后的结束时间须在同一天，请核对增加时长', 400);
  if (body.serviceIds.some(item => expected.serviceIds.includes(item))) throw new SchedulingError('只能追加未在原预约中的项目', 400);
  const wantedIds = [...expected.serviceIds, ...body.serviceIds].sort();
  if (wantedIds.length > 20) throw new SchedulingError('一条预约最多包含20个项目', 400);
  const wanted = { ...expected, endTime: end.toISOString(), serviceIds: wantedIds };
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM Appointment WHERE id = ${id} FOR UPDATE`;
    const current = await tx.appointment.findUnique({ where: { id }, include: details });
    if (!current || current.deletedAt) throw new SchedulingError('预约不存在或已删除', 404);
    if (!editable.has(current.status) || current.transactionId) throw new SchedulingError('仅未结束的预约可追加项目，已完成、已开单或已取消的预约不能追加');
    const before = state(current);
    // Retry an already applied absolute result without appending a second time
    // or extending the end time again. A stale, different edit must be refreshed.
    if (JSON.stringify(before) === JSON.stringify(wanted)) return { ...current, settlement: await getAppointmentSettlement(tx, current) };
    if (JSON.stringify(before) !== JSON.stringify(expected)) throw new SchedulingError('预约已被其他人修改，请刷新后重新追加');
    const services = await tx.service.findMany({ where: { id: { in: body.serviceIds }, status: 'AVAILABLE' }, select: { id: true } });
    if (services.length !== body.serviceIds.length) throw new SchedulingError('追加项目不存在或已下架，请重新选择', 400);
    await reserveStaff(tx, current.assignedStaffId, start, end, id);
    if (current.bedId) {
      // Include the extended interval; checking just the old start-time window
      // would miss a later bed booking. Legacy end times retain the one-hour rule.
      const conflict = await tx.appointment.findFirst({ where: {
        id: { not: id }, deletedAt: null, bedId: current.bedId, status: { in: occupyingStatuses }, appointmentTime: { lt: end },
        OR: [{ endTime: { gt: start } }, { endTime: null, appointmentTime: { gt: new Date(start.getTime() - 3600000) } }],
      }, select: { id: true } });
      if (conflict) throw new SchedulingError('追加后的时段与该床位其他预约冲突，请先协调安排');
    }
    const updated = await tx.appointment.update({ where: { id }, data: {
      endTime: end, services: { connect: body.serviceIds.map(serviceId => ({ id: serviceId })) },
    }, include: details });
    await writeBusinessAudit(tx, actor, {
      action: 'appointment-append-services', targetType: 'appointment', targetId: id,
      before, after: { ...state(updated), addedServiceIds: [...body.serviceIds].sort(), additionalMinutes: body.additionalMinutes },
    });
    return { ...updated, settlement: await getAppointmentSettlement(tx, updated) };
  }, { isolationLevel: 'ReadCommitted' });
}
