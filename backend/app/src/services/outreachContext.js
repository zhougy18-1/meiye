import { createHash } from 'node:crypto';
import { rankMemberInactivity } from './memberInactivity.js';
import { httpError } from '../utils/httpError.js';

export const DAY = 86400000;
const day = date => Math.floor((+date + 8 * 3600000) / DAY);
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Only ordinary, non-sensitive service wording may appear in customer-facing copy.
// No free-form notes, plan labels, raw service descriptions or customer details.
function publicName(name) {
  const label = name?.trim();
  return label && label.length <= 20 && /^(?:面部|水润|基础|深层|清洁|舒缓|补水|保湿|滋润|焕亮|温和|日常|水润透亮|深度|润泽|舒润|补湿|滋养|舒适|柔润|焕新|舒压|亮泽|洁净|洁面|修护|轻柔|放松|水氧|清透|亮肤|水光感|水漾|莹润|润肤|净肤|嫩肤|清润|锁水|精华|香氛|肩颈|手部|眼部|护理|管理|体验|小气泡|SPA)+$/u.test(label)
    ? label : null;
}

export function resolveVisitContext(member, services, now) {
  const [rank] = rankMemberInactivity([member], { now }).items;
  const visits = new Map();
  function add(at, serviceId, name, source, staff, appointmentId) {
    if (!at || at > now) return;
    const key = day(at);
    if (!visits.has(key)) visits.set(key, []);
    visits.get(key).push({ at, serviceId, name, source, staff, appointmentId });
  }
  for (const sale of member.transactions) {
    if (!['NORMAL', 'PENDING'].includes(sale.transactionType)) continue;
    if (!sale.items.length) add(sale.transactionTime, null, null, '消费');
    for (const item of sale.items) add(sale.transactionTime, item.serviceId, item.service?.name,
      '消费', null, sale.appointment?.id);
  }
  for (const card of member.packageHoldings) {
    for (const usage of card.usages) {
      if (!usage.reversedAt) add(usage.usedAt, card.serviceIdSnapshot, card.serviceNameSnapshot,
        '扣次', usage.staffName, usage.appointmentId);
    }
  }
  const days = [...visits.keys()].sort((a,b) => b-a);
  const latest = visits.get(days[0]) || [];
  const recent = days.filter(value => value > day(now) - 180).slice(0, 6);
  const counts = new Map();
  for (const date of recent) {
    for (const id of new Set(visits.get(date).map(entry => entry.serviceId).filter(Boolean))) {
      counts.set(id, (counts.get(id) || 0) + 1);
    }
  }
  const [first, second] = [...counts].sort((a,b) => b[1]-a[1]);
  const average = recent.length >= 3 ? Math.round((recent[0]-recent.at(-1))/(recent.length-1)) : null;
  const frequent = average && first?.[1] >= 2 && first[1] !== second?.[1]
    ? publicName(services.get(first[0])?.name) : null;
  const options = [];
  for (const id of new Set(latest.map(v => v.serviceId).filter(Boolean))) {
    const rows = latest.filter(v => v.serviceId === id);
    const current = services.get(id);
    const name = publicName(rows[0].name);
    if (!name || !current || rows.some(row => row.name !== name)) continue;
    const hasUses = current.status === 'AVAILABLE' && current.name === name &&
      member.packageHoldings.some(card => card.serviceIdSnapshot === id &&
        card.serviceNameSnapshot === name && card.status === 'ACTIVE' && card.planActiveSnapshot === true &&
        card.remainingUses > 0 && (!card.expiresAt || card.expiresAt > now));
    const staff = [...new Set(rows.map(v => v.staff).filter(Boolean))];
    options.push({ id, name, hasUses, at: new Date(Math.max(...rows.map(v => +v.at))),
      source: [...new Set(rows.map(v => v.source))].join('、'),
      staff: staff.length === 1 && /^[\p{Script=Han}]{2,6}$/u.test(staff[0]) ? staff[0] : null,
      confirm: current.name !== name || !rows.some(v => v.source === '扣次') });
  }
  const definite = options.length === 1 && !options[0].confirm &&
    latest.every(v => v.serviceId === options[0].id) &&
    new Set(latest.map(v => v.appointmentId).filter(Boolean)).size <= 1;
  return { daysAbsent: rank.daysAbsent, lastVisitAt: rank.lastVisitAt, tier: rank.tier,
    neverVisited: rank.neverVisited, pausedOnly: !rank.hasRemaining && rank.pausedCardCount > 0,
    hasRemaining: rank.hasRemaining, remainingUses: rank.remainingUses, average, frequent, visitDays: recent.length,
    options, defaultServiceId: definite ? options[0].id : null };
}

export function getOutreachEligibility({ status, visit, pref, booked, sentCount, unresolved }, now) {
  if (status !== 'ACTIVE') return '会员非正常状态，暂停回访';
  if (pref?.consent === 'OPTED_OUT') return '会员已拒收，停止联系';
  if (pref?.consent !== 'OPTED_IN' || !pref.consentAt || !pref.evidenceRef) return '尚未核实微信回访授权';
  if (pref.pausedUntil > now) return '当前处于暂缓联系期';
  if (visit.neverVisited || visit.daysAbsent == null) return '没有可靠的到店记录，请先人工核对';
  if (booked) return '已有预约或服务待核实，暂不邀约';
  if (visit.pausedOnly) return '仅有暂停卡，请先核实情况';
  if (unresolved) return '上次复制结果待确认，请先核对是否已发送';
  if (pref.lastSentAt && now - pref.lastSentAt < 14*DAY) return '距上次主动联系未满 14 天';
  if (sentCount >= 2) return '近 30 天已主动联系 2 次';
  if (pref.silentCount >= 2 && pref.lastSentAt >= visit.lastVisitAt && (!pref.lastReplyAt || pref.lastSentAt >= pref.lastReplyAt))
    return '连续两次未回复，暂停主动联系';
  if (visit.tier !== 'followup') return '首版仅开放 31–60 天橙档邀约';
  return null;
}

export async function outreachContext(tx, memberId, actor, now, { lock = false, ignoreId } = {}) {
  if (lock) await tx.$queryRaw`SELECT id FROM Member WHERE id = ${memberId} FOR UPDATE`;
  const member = await tx.member.findUnique({ where: { id: memberId }, select: {
    id: true, name: true, phone: true, status: true, registrationDate: true, outreach: true,
    appointments: { where: { deletedAt: null, status: { in: ['PENDING','CONFIRMED','ARRIVED','IN_SERVICE','COMPLETED'] } },
      select: { id: true }, take: 1 },
    transactions: { where: { transactionType: { in: ['NORMAL','PENDING'] }, transactionTime: { lte: now } },
      orderBy: { id: 'asc' }, select: { id: true, transactionType: true, transactionTime: true,
        appointment: { select: { id: true } },
        items: { orderBy: { id: 'asc' }, select: { serviceId: true, service: { select: { name: true } } } } } },
    packageHoldings: { orderBy: { id: 'asc' }, select: {
      id: true, status: true, expiresAt: true, remainingUses: true, planActiveSnapshot: true,
      serviceIdSnapshot: true, serviceNameSnapshot: true,
      usages: { where: { usedAt: { lte: now }, reversedAt: null }, orderBy: { id: 'asc' },
        select: { id: true, usedAt: true, appointmentId: true, staffName: true } } } }
  } });
  if (!member || member.id !== memberId || member.status === 'DELETED' || member.name.startsWith('已删除会员-'))
    throw httpError(404, '会员不可用');
  const serviceIds = [...new Set([...member.packageHoldings.map(c => c.serviceIdSnapshot),
    ...member.transactions.flatMap(t => t.items.map(i => i.serviceId))].filter(Boolean))];
  const services = await tx.service.findMany({ where: { id: { in: serviceIds } }, select: { id: true, name: true, status: true } });
  const visit = resolveVisitContext(member, new Map(services.map(s => [s.id,s])), now);
  const pref = member.outreach;
  const sentCount = await tx.aiCall.count({ where: { memberId, kind: 'COPY', sentAt: { gt: new Date(+now-30*DAY) } } });
  const unresolved = await tx.aiCall.findFirst({ where: { memberId, kind: 'COPY', sentAt: null, dismissedAt: null,
    ...(ignoreId && { id: { not: ignoreId } }),
    OR: [{ copiedAt: { not: null } }, { copyCheckedAt: { gt: new Date(+now-600000) } }] },
    orderBy: { copyCheckedAt: 'desc' }, select: { id: true, actorId: true, copiedAt: true, copyCheckedAt: true } });
  const reason = getOutreachEligibility({ status: member.status, visit, pref, booked: member.appointments.length > 0,
    sentCount, unresolved }, now);
  const snapshot = digest([member, visit]);
  return { memberId, name: member.name, phoneLast4: member.phone?.slice(-4) || '', ...visit, snapshot, reason, eligible: !reason,
    consent: pref?.consent || 'UNKNOWN', revision: pref?.revision || 0, pausedUntil: pref?.pausedUntil || null,
    lastSentAt: pref?.lastSentAt || null, lastReplyAt: pref?.lastReplyAt || null,
    pending: unresolved ? { id: unresolved.id, at: unresolved.copiedAt || unresolved.copyCheckedAt,
      own: unresolved.actorId === actor.id, copied: !!unresolved.copiedAt } : null };
}
