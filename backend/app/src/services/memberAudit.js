// Only explicitly selected business facts: never record phone numbers or notes.
export const memberState = member => member && ({
  name: member.name, gender: member.gender, status: member.status,
  phoneSet: Boolean(member.phone), birthdaySet: Boolean(member.birthday), smsNotificationEnabled: member.smsNotificationEnabled,
});
export const cardState = card => card && ({
  memberId: card.memberId, cardTypeId: card.cardTypeId, status: card.status,
  balance: card.balance.toString(), expiryDate: card.expiryDate?.toISOString() || null,
});
export async function memberAudit(tx, request, path, targetType, targetId, beforeState, afterState) {
  await tx.actionLog.create({ data: {
    actorId: request.user.id, actorName: request.user.username, actorRole: request.user.role,
    method: request.method, path: `business:${path}`, statusCode: 200, targetType, targetId,
    ...(beforeState && { beforeState }), ...(afterState && { afterState }), completedAt: new Date(),
  } });
}
