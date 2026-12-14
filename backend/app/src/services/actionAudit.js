// Only non-secret, explicitly reviewed business fields are captured.
const entities = [
  { prefix: '/api/appointments', model: 'appointment', type: 'appointment', fields: ['status', 'assignedStaffId', 'memberId', 'appointmentTime', 'endTime', 'packageHoldingId', 'transactionId'] },
  { prefix: '/api/staff', model: 'staff', type: 'staff', fields: ['name', 'position', 'shift', 'status', 'canPerformService'] },
  { prefix: '/api/users/staff-accounts', model: 'user', type: 'user', fields: ['username', 'role', 'staffId', 'active'] },
  { prefix: '/api/packages/holdings', model: 'packageHolding', type: 'packageHolding', fields: ['memberId', 'planId', 'status', 'remainingUses', 'totalUses'] },
  { prefix: '/api/transactions', model: 'transaction', type: 'transaction', fields: ['memberId', 'transactionType', 'paymentMethod', 'totalAmount', 'actualPaidAmount', 'isPending'] },
];

function descriptor(path) { return entities.find(item => path === item.prefix || path.startsWith(`${item.prefix}/`)); }
function safeId(value) { return typeof value === 'string' && value.length <= 191 ? value : null; }
function selectFields(data, fields) {
  if (!data || typeof data !== 'object') return null;
  const result = {};
  for (const key of fields) if (data[key] !== undefined) result[key] = data[key];
  return Object.keys(result).length ? JSON.parse(JSON.stringify(result)) : null;
}
async function snapshot(prisma, entity, id) {
  if (!entity || !id) return null;
  // Reading complete rows is confined to the server; only allowlisted values are stored.
  return selectFields(await prisma[entity.model].findUnique({ where: { id } }), entity.fields);
}

export async function beginActionAudit(prisma, request) {
  const path = (request.routeOptions?.url || '').split('?')[0];
  if (!request.user?.id || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) || !path.startsWith('/api/') || path.startsWith('/api/auth/') || path.startsWith('/api/public/')) return null;
  const entity = descriptor(path), targetId = safeId(request.params?.id);
  const beforeState = await snapshot(prisma, entity, targetId);
  const record = await prisma.actionLog.create({ data: {
    actorId: request.user.id, actorName: request.user.username, actorRole: request.user.role,
    method: request.method, path: path.slice(0, 255), statusCode: 0,
    targetType: entity?.type || null, targetId, ...(beforeState && { beforeState }),
  } });
  return { id: record.id, entity, targetId };
}

export async function finishActionAudit(prisma, audit, reply, payload) {
  if (!audit) return;
  let response;
  try { response = typeof payload === 'string' ? JSON.parse(payload) : payload; } catch { response = null; }
  const targetId = audit.targetId || safeId(response?.id) || safeId(response?.holding?.id);
  const afterState = await snapshot(prisma, audit.entity, targetId);
  await prisma.actionLog.update({ where: { id: audit.id }, data: {
    targetId, statusCode: reply.statusCode, completedAt: new Date(), ...(afterState && { afterState }),
  } });
}
