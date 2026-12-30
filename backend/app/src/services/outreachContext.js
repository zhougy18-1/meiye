import { createHash } from 'node:crypto';
import { rankMemberInactivity } from './memberInactivity.js';
import { httpError } from '../utils/httpError.js';

import { DAY, allowedTiers, batchHistory, contactHistory, lockMember, readPolicy, sendSummary, contactKey, canonicalPhone } from './outreachPolicy.js';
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

function restrictions({ status, visit, pref, booked, sentCount, unresolved, policy }, now) {
  const gap=policy?.intervalDays ?? 14;
  return [
    pref?.consent === 'OPTED_OUT' && '会员已拒收，停止联系',
    status !== 'ACTIVE' && '会员非正常状态，暂停回访',
    unresolved && '上次复制结果待确认，请先核对是否已发送',
    visit.daysAbsent == null && '缺少可靠的建档或到店日期',
    pref?.pausedUntil > now && '当前处于暂缓联系期',
    booked && '已有预约或服务待核实，暂不邀约',
    visit.pausedOnly && '仅有暂停卡，请先核实情况',
    pref?.silentCount >= 2 && pref.lastSentAt >= visit.lastVisitAt &&
      (!pref.lastReplyAt || pref.lastSentAt >= pref.lastReplyAt) && '连续两次未回复，暂停主动联系',
    pref?.lastSentAt && now - pref.lastSentAt < gap*DAY && '距上次主动联系未满 '+gap+' 天',
    sentCount >= 2 && '近 30 天已主动联系 2 次',
    !allowedTiers(policy).includes(visit.tier) && '本店未开放此档回访',
  ].filter(Boolean);
}

function authorization(visit,pref) {
  if (pref?.consent==='OPTED_OUT') return null;
  if (visit.neverVisited && pref?.grantPurpose!=='FIRST_CARE')
    return '无有效到店记录，需另行核实微信首次关怀授权';
  if (pref?.consent !== 'OPTED_IN' || !pref.consentAt || !pref.evidenceRef ||
    (!visit.neverVisited && pref.grantPurpose==='FIRST_CARE')) return '尚未核实微信护理回访授权';
  return null;
}

export function getOutreachEligibility(input,now) {
  return restrictions(input,now)[0] || authorization(input.visit,input.pref);
}

function memberFields(now) {
  return {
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
  };
}
const serviceFields = { id:true,name:true,status:true,outreachApprovedName:true };
function relevantIds(member) {
  return new Set([...member.packageHoldings.map(c => c.serviceIdSnapshot),
    ...member.transactions.flatMap(t => t.items.map(i => i.serviceId))].filter(Boolean));
}

export async function outreachContext(tx, memberId, actor, now, { lock = false, ignoreId, forConsent=false } = {}) {
  if (lock) {
    await lockMember(tx,memberId);
    now = new Date();
  }
  const member = await tx.member.findUnique({ where: { id: memberId }, select:memberFields(now) });
  if (!member || member.id !== memberId || member.status === 'DELETED' || member.name.startsWith('已删除会员-'))
    throw httpError(404, '会员不可用');
  const services = await tx.service.findMany({where:{id:{in:[...relevantIds(member)]}},orderBy:{id:'asc'},select:serviceFields});
  const visit = resolveVisitContext(member, new Map(services.map(s => [s.id,s])), now);
  const policy = await readPolicy(tx);
  const history=await contactHistory(tx,member,visit,now,ignoreId,policy);
  const summary=await sendSummary(tx,ignoreId,policy);
  return evaluate({member,actor,now,services,visit,policy,history,summary,lock,forConsent});
}

function evaluate({member,actor,now,services,visit,policy,history,summary,lock,forConsent}) {
  const memberId=member.id;
  const {pref,sentCount,unresolved,limited,rawConsent,rollingUntil}=history;
  // Bind a separate, narrow consent to this visit and this member only.
  const limitedKey=visit.sensitive ? digest(['visit',member.id,visit.lastVisitAt,member.outreach?.grantId,
    services,member.transactions.map(t=>[t.id,t.items]),member.packageHoldings.map(c=>[
      c.serviceIdSnapshot,c.serviceNameSnapshot,c.usages.map(u=>[u.id,u.usedAt])])]) : null;
  const limitedApproved=Boolean(limitedKey && limited?.subjectKey===limitedKey && pref.consent==='OPTED_IN');
  const checks=restrictions({status:member.status,visit,pref,booked:member.appointments.length>0,
    sentCount,unresolved,policy},now);
  if (!canonicalPhone(member.phone)) checks.push('缺少可核实的联系电话');
  if (!policy.enabled) checks.push('老板尚未开启本店回访');
  if (!summary.remaining) checks.push('全店今日微信回访名额已用完，请先核对待回标');
  const grantReason=authorization(visit,pref) ||
    (visit.sensitive && !limitedApproved && pref.consent==='OPTED_IN' && '这次到店需单独同意，仅可用日期做通用回访');
  const state=unresolved ? 'PENDING' : checks.length ? 'BLOCKED' : grantReason ? 'ACTION' : 'READY';
  if (grantReason) checks.push(grantReason);
  const reason=checks[0] || null;
  const next=Math.max(+pref.pausedUntil || 0,+rollingUntil || 0,
    pref.lastSentAt ? +pref.lastSentAt+(policy.intervalDays ?? 14)*DAY : 0);
  const scene=visit.neverVisited ? 'FIRST_CARE' : 'FOLLOWUP';
  const snapshot = digest([member,visit,pref,policy.revision,limitedApproved]);
  const visibleVisit=visit.sensitive || visit.neverVisited ? {
    sensitive:visit.sensitive, daysAbsent:visit.daysAbsent, lastVisitAt:visit.lastVisitAt,
    tier:visit.tier,neverVisited:visit.neverVisited,options:[],defaultServiceId:null,frequent:null
  } : visit;
  return { memberId, scene, state, checks, grantPurpose:pref.grantPurpose,
    contactAfter:next>now && pref.consent!=='OPTED_OUT' ? new Date(next) : null, name: member.name, phoneLast4: canonicalPhone(member.phone)?.slice(-4) || '', ...visibleVisit, snapshot, reason, eligible: !reason,
    ...(lock && {contactKey:contactKey(member), modelEnabled:policy.modelEnabled}),
    replyHours:policy.replyHours, consent: pref.consent, revision: pref.revision || 0, pausedUntil: pref.pausedUntil,
    canRegister: !!canonicalPhone(member.phone) && member.status === 'ACTIVE',
    ...(actor.role==='ADMIN' && {consentCheck:digest([member.id,member.phone,member.name,rawConsent,pref.revision])}),
    ...(forConsent && {limitedKey}), limitedApproved,
    lastSentAt: pref.lastSentAt, lastReplyAt: pref.lastReplyAt, silentCount: pref.silentCount,
    pending: unresolved?.memberId===member.id ? { id: unresolved.id, at: unresolved.copiedAt || unresolved.copyCheckedAt,
      own: unresolved.actorId === actor.id, copied: !!unresolved.copiedAt } : null };
}

// Single-store snapshot for a small membership. No per-member requests, generation or reservations.
export async function outreachWorkbench(tx,actor,now) {
  const policy=await readPolicy(tx);
  const summary=await sendSummary(tx,undefined,policy);
  const members=await tx.member.findMany({where:{status:{not:'DELETED'},NOT:{name:{startsWith:'已删除会员-'}}},
    orderBy:{id:'asc'},select:memberFields(now)});
  const catalog=await tx.service.findMany({orderBy:{id:'asc'},select:serviceFields});
  const byId=new Map(catalog.map(s=>[s.id,s]));
  const historyFor=await batchHistory(tx,members,now,policy);
  const items=members.map(member=>{
    const visit=resolveVisitContext(member,byId,now);
    const ids=relevantIds(member);
    const services=visit.sensitive ? catalog.filter(s=>ids.has(s.id)) : [];
    const ctx=evaluate({member,actor,now,services,visit,policy,history:historyFor(member,visit),summary});
    const {memberId,name,phoneLast4,scene,state,tier,daysAbsent,reason,contactAfter,consent}=ctx;
    return {memberId,name,phoneLast4,scene,state,tier,daysAbsent,reason,contactAfter,consent,
      needsChoice:ctx.options.length>0 && !ctx.defaultServiceId,
      needsLimited:ctx.sensitive && consent==='OPTED_IN' && !ctx.limitedApproved};
  });
  return {...summary,enabled:policy.enabled,tiers:allowedTiers(policy),items};
}
