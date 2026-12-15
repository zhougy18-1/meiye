// Only explicitly selected, non-secret values may be passed to this helper.
// The caller must use the same interactive transaction as the business mutation.
const json = value => value == null ? undefined : JSON.parse(JSON.stringify(value));
export async function writeBusinessAudit(tx, actor, { action, targetType, targetId, before, after, method = 'PATCH' }) {
  return tx.actionLog.create({ data: {
    actorId: actor.id, actorName: actor.username, actorRole: actor.role || 'UNKNOWN',
    method, path: `business:${action}`, statusCode: 200, targetType, targetId: String(targetId),
    ...(before != null ? { beforeState: json(before) } : {}),
    ...(after != null ? { afterState: json(after) } : {}), completedAt: new Date(),
  } });
}
