import { createHash } from 'node:crypto';

const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
export function appointmentRequestHash(body) {
  const { requestKey, ...payload } = body;
  return createHash('sha256').update(JSON.stringify(canonical(payload))).digest('hex');
}
export async function appointmentReplay(db, requestKey, actorId, requestHash) {
  const previous = await db.appointmentRequest.findUnique({ where: { requestKey } });
  if (!previous) return null;
  if (previous.actorId !== actorId || previous.requestHash !== requestHash) return { conflict: true };
  if (!previous.appointmentId) return { conflict: true };
  const appointment = await db.appointment.findUnique({ where: { id: previous.appointmentId }, include: { member: true, staff: true, services: true } });
  return appointment && !appointment.deletedAt ? { appointment } : { conflict: true };
}
