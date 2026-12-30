import { createHash } from 'node:crypto';
import { rankMemberInactivity } from './memberInactivity.js';
import { httpError } from '../utils/httpError.js';

import { DAY, allowedTiers, contactHistory, lockMember, readPolicy, sendSummary, contactKey, canonicalPhone } from './outreachPolicy.js';
export { DAY };
const day = date => Math.floor((+date + 8 * 3600000) / DAY);
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Only ordinary, non-sensitive service wording may appear in customer-facing copy.
// No free-form notes, plan labels, raw service descriptions or customer details.
function publicName(service, snapshot) {
  const label = service?.outreachApprovedName;
  if (!label || label !== service.name || snapshot !== label) return null;
  return /^[\p{Script=Han}A-Za-z0-9（）()· ]{1,20}$/u.test(label) ? label : null;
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
    ? publicName(services.get(first[0]), services.get(first[0])?.name) : null;
  // A single unknown or renamed service makes the whole visit date-only.
  const sensitive=latest.some(v=>!publicName(services.get(v.serviceId),v.name));
  const options = [];
  for (const id of new Set(latest.map(v => v.serviceId).filter(Boolean))) {
    const rows = latest.filter(v => v.serviceId === id);
    const current = services.get(id);
    const name = publicName(current,rows[0].name);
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
  return { sensitive, daysAbsent: rank.daysAbsent, lastVisitAt: rank.lastVisitAt, tier: rank.tier,
    neverVisited: rank.neverVisited, pausedOnly: !rank.hasRemaining && rank.pausedCardCount > 0,
    hasRemaining: rank.hasRemaining, remainingUses: rank.remainingUses, average, frequent:sensitive?null:frequent, visitDays: recent.length,
    options:sensitive?[]:options, defaultServiceId: definite && !sensitive ? options[0].id : null };
}

export function getOutreachEligibility({ status, visit, pref, booked, sentCount, unresolved, policy }, now) {
  if (status !== 'ACTIVE') return '会员非正常状态，暂停回访';
  if (pref?.consent === 'OPTED_OUT') return '会员已拒收，停止联系';
  if (pref?.consent !== 'OPTED_IN' || !pref.consentAt || !pref.evidenceRef) return '尚未核实微信回访授权';
  if (pref.pausedUntil > now) return '当前处于暂缓联系期';
  if (visit.neverVisited || visit.daysAbsent == null) return '没有可靠的到店记录，请先人工核对';
  if (booked) return '已有预约或服务待核实，暂不邀约';
  if (visit.pausedOnly) return '仅有暂停卡，请先核实情况';
  if (unresolved) return '上次复制结果待确认，请先核对是否已发送';
  const gap=policy?.intervalDays ?? 14;
  if (pref.lastSentAt && now - pref.lastSentAt < gap*DAY) return '距上次主动联系未满 '+gap+' 天';
  if (sentCount >= 2) return '近 30 天已主动联系 2 次';
  if (pref.silentCount >= 2 && pref.lastSentAt >= visit.lastVisitAt && (!pref.lastReplyAt || pref.lastSentAt >= pref.lastReplyAt))
    return '连续两次未回复，暂停主动联系';
  if (!allowedTiers(policy).includes(visit.tier)) return '本店未开放此档回访';
  return null;
}

export async function outreachContext(tx, memberId, actor, now, { lock = false, ignoreId, forConsent=false } = {}) {
  if (lock) {
    await lockMember(tx,memberId);
    now = new Date();
  }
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
  const services = await tx.service.findMany({ where: { id: { in: serviceIds } }, orderBy:{id:"asc"}, select: { id: true, name: true, status: true, outreachApprovedName:true } });
  const visit = resolveVisitContext(member, new Map(services.map(s => [s.id,s])), now);
  const policy = await readPolicy(tx);
  const { pref, sentCount, unresolved, limited } = await contactHistory(tx,member,visit,now,ignoreId,policy);
  // Bind a separate, narrow consent to this visit and this member only.
  const limitedKey=visit.sensitive ? digest(['visit',member.id,visit.lastVisitAt,member.outreach?.grantId,
    services,member.transactions.map(t=>[t.id,t.items]),member.packageHoldings.map(c=>[
      c.serviceIdSnapshot,c.serviceNameSnapshot,c.usages.map(u=>[u.id,u.usedAt])])]) : null;
  const limitedApproved=Boolean(limitedKey && limited?.subjectKey===limitedKey && pref.consent==='OPTED_IN');
  const summary = await sendSummary(tx,ignoreId,policy);
  const reason = getOutreachEligibility({ status: member.status, visit, pref, booked: member.appointments.length > 0,
    sentCount, unresolved, policy }, now) || (!canonicalPhone(member.phone) && '缺少可核实的联系电话') ||
    (visit.sensitive && !limitedApproved && '这次到店需单独同意，仅可用日期做通用回访') ||
    (!policy.enabled && '老板尚未开启本店回访') || (!summary.remaining && '全店今日微信回访名额已用完，请先核对待回标') || null;
  const snapshot = digest([member,visit,pref,policy.revision,limitedApproved]);
  const visibleVisit=visit.sensitive ? {
    sensitive:true, daysAbsent:visit.daysAbsent, lastVisitAt:visit.lastVisitAt,
    tier:visit.tier,neverVisited:visit.neverVisited,options:[],defaultServiceId:null,frequent:null
  } : visit;
  return { memberId, name: member.name, phoneLast4: canonicalPhone(member.phone)?.slice(-4) || '', ...visibleVisit, snapshot, reason, eligible: !reason,
    ...(lock && {contactKey:contactKey(member), modelEnabled:policy.modelEnabled}),
    replyHours:policy.replyHours, consent: pref.consent, revision: pref.revision || 0, pausedUntil: pref.pausedUntil,
    canRegister: !!canonicalPhone(member.phone) && member.status === 'ACTIVE',
    ...(actor.role==='ADMIN' && {consentCheck:digest([member.id,member.phone,member.name,pref.consent,pref.revision])}),
    ...(forConsent && {limitedKey}), limitedApproved,
    lastSentAt: pref.lastSentAt, lastReplyAt: pref.lastReplyAt, silentCount: pref.silentCount,
    pending: unresolved?.memberId===member.id ? { id: unresolved.id, at: unresolved.copiedAt || unresolved.copyCheckedAt,
      own: unresolved.actorId === actor.id, copied: !!unresolved.copiedAt } : null };
}
