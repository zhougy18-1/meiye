// Whitelist only. Never persist phone numbers, passwords, token material or codes.
export const staffState = value => value && ({ name: value.name, position: value.position, shift: value.shift, status: value.status, canPerformService: value.canPerformService, countsCommission: value.countsCommission, sortOrder: value.sortOrder });
export const accountState = value => value && ({ role: value.role, active: value.active, staffId: value.staffId, phoneBound: Boolean(value.phone), authVersion: value.authVersion });
export async function recordStaffAccountAudit(tx, actor, action, targetType, targetId, beforeState, afterState) {
  await tx.actionLog.create({ data: {
    actorId: actor.id, actorName: 'authenticated-user', actorRole: actor.role,
    method: 'POST', path: `business:${action}`, statusCode: 200, targetType, targetId,
    ...(beforeState && { beforeState }), ...(afterState && { afterState }), completedAt: new Date(),
  } });
}
export async function recordAuthChange(tx, user, path, beforeState, afterState) {
  await tx.actionLog.create({ data: { actorId: user?.id || 'anonymous', actorName: 'authentication', actorRole: user?.role || 'ANONYMOUS', method: 'POST', path: `auth:${path}`, statusCode: 200, targetType: 'session', targetId: user?.id || null, ...(beforeState && { beforeState }), ...(afterState && { afterState }), completedAt: new Date() } });
}
