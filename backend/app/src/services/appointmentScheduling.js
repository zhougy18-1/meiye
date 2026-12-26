export const occupyingStatuses = ['PENDING', 'CONFIRMED', 'ARRIVED', 'IN_SERVICE', 'COMPLETED', 'BILLED'];

export class SchedulingError extends Error {
  constructor(message, statusCode = 409) { super(message); this.statusCode = statusCode; }
}

// Caller holds a transaction; locking the staff row serializes concurrent bookings.
export async function reserveStaff(tx, staffId, start, end, excludeAppointmentId = null) {
  if (!staffId) return;
  await tx.$queryRaw`SELECT id FROM Staff WHERE id = ${staffId} FOR UPDATE`;
  const staff = await tx.staff.findUnique({ where: { id: staffId } });
  if (!staff || staff.status !== 'ACTIVE' || !staff.canPerformService) throw new SchedulingError('请选择在职美容师', 400);
  const legacyStart = new Date(start.getTime() - 60 * 60 * 1000);
  const conflict = await tx.appointment.findFirst({ where: {
    deletedAt: null,
    ...(excludeAppointmentId && { id: { not: excludeAppointmentId } }),
    assignedStaffId: staffId, status: { in: occupyingStatuses }, appointmentTime: { lt: end },
    OR: [{ endTime: { gt: start } }, { endTime: null, appointmentTime: { gt: legacyStart } }],
  }, select: { id: true } });
  if (conflict) throw new SchedulingError('该美容师在所选时段已有预约，请更换时间或人员');
}
