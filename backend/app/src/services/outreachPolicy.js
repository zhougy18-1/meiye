import { createHash } from 'node:crypto';
import { httpError } from '../utils/httpError.js';
import { memberAudit } from './memberAudit.js';
import { shopTodayRange } from '../utils/shopTime.js';

export const DAY = 86400000;
export const RESPONSE_WINDOW = 2 * DAY;
export const DAILY_SEND_LIMIT = 5;
const tiers = {normal:1,attention:2,followup:4,risk:8};
export const allowedTiers = policy => Object.keys(tiers).filter(t=>tiers[t] & (policy?.tierMask ?? 4));
export const NOTICE = 'wechat-v2';
export const FIRST_NOTICE='wechat-first-v1';
export const FIRST_SCOPE='REGISTRATION_GAP_ONLY';
export const LIMITED_NOTICE='wechat-limited-v1';
export const LIMITED_SCOPE='THIS_VISIT_DATE_ONLY';
export const SCOPE = 'ALIAS,VISIT_GAP,ORDINARY_SERVICE,STAFF,AVAILABLE_USES';
const hash = text => createHash('sha256').update(text).digest('hex');
export const subjectKey = id => hash('member|' + id);
export const evidenceKey = ref => hash('proof|' + ref.trim().toUpperCase());
export const canonicalPhone = raw => {
  const phone = raw?.normalize('NFKC').replace(/[\s()‐‑–—-]/gu,'')
    .replace(/^(?:\+86|0086|86)(?=1[3-9]\d{9}$)/,'');
  return /^1[3-9]\d{9}$/.test(phone) ? phone : null;
};
// Pseudonymous, not anonymous. Keep these stable matching keys server-side.
export const contactKey = member => {
  const phone = canonicalPhone(member.phone);
  return hash(phone ? 'wechat|' + phone : 'unverified|' + member.id);
};
export const pendingWhere = { kind:'COPY', sentAt:null, dismissedAt:null, copyCheckedAt:{not:null} };
export async function lockPolicy(tx) {
  // A missing seed must never reopen the store. This is a current write, not a snapshot.
  await tx.$executeRaw`INSERT INTO OutreachPolicy (id) VALUES (1) ON DUPLICATE KEY UPDATE id=1`;
  const rows = await tx.$queryRaw`SELECT id FROM OutreachPolicy WHERE id = 1 FOR UPDATE`;
  if (!rows.length) throw httpError(503,'回访设置异常，请停止联系并线下登记拒收');
}
export async function lockMember(tx,id) {
  // Always acquire the same locks in the same order, before the first snapshot read.
  await lockPolicy(tx);
  await tx.$queryRaw`SELECT id FROM Member WHERE id = ${id} FOR UPDATE`;
}
export async function readPolicy(db) {
  // Keep the refusal and reconciliation UI accessible even before a missing row is repaired.
  return (await db.outreachPolicy.findUnique({where:{id:1}})) ??
    {id:1,enabled:false,modelEnabled:false,revision:0};
}
export async function setPolicy(db,req,configured) {
  const { enabled,modelEnabled,revision } = req.body;
  if (req.user.role !== 'ADMIN') throw httpError(403,'仅老板可调整回访设置');
  return db.$transaction(async tx=>{
    await lockPolicy(tx);
    const before = await readPolicy(tx);
    if (before.revision !== revision) throw httpError(409,'门店设置已更新，请刷新');
    if (modelEnabled && (!enabled || !(await configured(tx)))) throw httpError(409,'外部模型未配置、预算为零或回访未开启');
    const after = await tx.outreachPolicy.update({ where:{id:1}, data:{enabled,modelEnabled,revision:{increment:1}} });
    await memberAudit(tx,req,'outreach-policy','outreach-policy','1',before,after);
    return after;
  });
}

export async function sendSummary(db, ignoreId, policy) {
  const limit=policy?.dailySendLimit ?? DAILY_SEND_LIMIT;
  const { start, end } = shopTodayRange();
  const sent = await db.aiCall.count({ where:{ kind:'COPY', sentAt:{gte:start,lte:end} } });
  // Unresolved attempts from previous days still reserve capacity until reconciled.
  const pending = await db.aiCall.count({where:{ ...pendingWhere, ...(ignoreId && {id:{not:ignoreId}}) }});
  return { sent, pending, limit, remaining: Math.max(0, limit-sent-pending) };
}

export async function queue(db, actor) {
  const rows = await db.aiCall.findMany({where:pendingWhere, orderBy:{copyCheckedAt:'asc'},
    select:{id:true, actorId:true, copiedAt:true, copyCheckedAt:true, contactKey:true,
      member:{select:{id:true,name:true,phone:true,status:true}}}});
  const policy = await readPolicy(db);
  return { ...await sendSummary(db,undefined,policy), tiers:allowedTiers(policy), enabled:policy.enabled, items:rows.map(row=>{
    const member = row.member?.status==='ACTIVE' && contactKey(row.member)===row.contactKey ? row.member : null;
    return { id:row.id, own:row.actorId===actor.id, at:row.copiedAt || row.copyCheckedAt,
      copied:!!row.copiedAt, memberId:member?.id || null, name:member?.name || '档案已变更或已清除',
      phoneLast4:canonicalPhone(member?.phone)?.slice(-4) || '' };
  })};
}

const eventFields = { id:true, contactKey:true, action:true, happenedAt:true, noticeVersion:true,
  allowedInfo:true, subjectKey:true, purpose:true, channel:true };

export async function consentHistory(tx, member) {
  const events = await tx.outreachConsentEvent.findMany({where:{contactKey:contactKey(member)},
    orderBy:{id:'desc'}, select:eventFields});
  return resolveConsent(member,events);
}

function resolveConsent(member,events) {
  const key = contactKey(member);
  const stop = events.find(e=>e.action==='STOP');
  // An opt-in belongs to one profile, one channel and one explicit purpose.
  const grant = events.find(e=>e.id===member.outreach?.grantId && e.channel==='WECHAT' &&
    e.subjectKey===subjectKey(member.id) && (
      (e.action==='ALLOW' && e.purpose==='FOLLOWUP' && e.noticeVersion===NOTICE && e.allowedInfo===SCOPE) ||
      (e.action==='ALLOW_FIRST' && e.purpose==='FIRST_CARE' && e.noticeVersion===FIRST_NOTICE && e.allowedInfo===FIRST_SCOPE)
    ));
  const refused = member.outreach?.consent==='OPTED_OUT' || (stop && (!grant || stop.id>grant.id || stop.happenedAt >= grant.happenedAt));
  const approved = grant && member.outreach?.consent==='OPTED_IN' && canonicalPhone(member.phone);
  const limitedStop=events.find(e=>e.action==='STOP_LIMITED');
  const limited=events.find(e=>e.action==='ALLOW_LIMITED' && e.channel==='WECHAT' && e.purpose==='FOLLOWUP' && e.noticeVersion===LIMITED_NOTICE &&
    e.allowedInfo===LIMITED_SCOPE && e.id>Math.max(grant?.id||0,limitedStop?.id||0));
  return { key, stop,limitedStop, limited, grantPurpose:approved && !refused ? grant.purpose : null, consent:refused?'OPTED_OUT':approved?'OPTED_IN':'UNKNOWN',
    pausedAt:events.find(e=>e.action==='PAUSE')?.happenedAt,
    replyAt:events.find(e=>e.action==='REPLY')?.happenedAt };
}
export async function contactHistory(tx,member,visit,now,ignoreId,policy) {
  const history = await consentHistory(tx,member);
  const match = { kind:'COPY', OR:[{contactKey:history.key},{memberId:member.id}] };
  const rows = await tx.aiCall.findMany({where:{...match,sentAt:{not:null}},orderBy:{sentAt:'desc'},
    select:{sentAt:true}});
  const unresolved = await tx.aiCall.findFirst({where:{...match,...pendingWhere,
    ...(ignoreId && {id:{not:ignoreId}})}, orderBy:{copyCheckedAt:'desc'},
    select:{id:true,actorId:true,memberId:true,copiedAt:true,copyCheckedAt:true}});
  return resolveContact(member,visit,now,policy,history,rows,unresolved);
}

// Rows are newest first. Pending and frequency checks follow BOTH profile and normalized phone.
function resolveContact(member,visit,now,policy,history,rows,unresolved) {
  const pref=member.outreach;
  const purpose=visit.neverVisited ? 'FIRST_CARE' : 'FOLLOWUP';
  const consent=history.consent==='OPTED_IN' && history.grantPurpose!==purpose ? 'UNKNOWN' : history.consent;
  const latest=(a,b)=>a && (!b || a>b) ? a : b || null;
  const lastReplyAt=latest(history.replyAt,pref?.lastReplyAt);
  const lastSentAt=latest(rows[0]?.sentAt,pref?.lastSentAt);
  const pausedUntil=latest(history.pausedAt && new Date(+history.pausedAt+14*DAY),pref?.pausedUntil);
  const reset=Math.max(+lastReplyAt || 0,+visit.lastVisitAt || 0);
  const silentCount = rows.filter(r=>+r.sentAt>reset && now-r.sentAt>=(policy?.replyHours*3600000 || RESPONSE_WINDOW)).length;
  return { limited:history.limited, rawConsent:history.consent, pref:{...pref,consent,grantPurpose:history.grantPurpose,pausedUntil,lastSentAt,lastReplyAt,silentCount},
    rollingUntil:rows[1] && new Date(+rows[1].sentAt+30*DAY),
    sentCount:rows.filter(r=>now-r.sentAt<30*DAY).length,unresolved };
}

export async function batchHistory(tx,members,now,policy) {
  const keys=[...new Set(members.map(contactKey))];
  const events=await tx.outreachConsentEvent.findMany({where:{contactKey:{in:keys}},
    orderBy:{id:'desc'},select:eventFields});
  const calls=await tx.aiCall.findMany({where:{kind:'COPY',
    OR:[{contactKey:{in:keys}},{memberId:{in:members.map(m=>m.id)}}],
    AND:[{OR:[{sentAt:{not:null}},pendingWhere]}]},
    orderBy:[{sentAt:'desc'},{copyCheckedAt:'desc'}],
    select:{id:true,memberId:true,contactKey:true,sentAt:true,actorId:true,copiedAt:true,copyCheckedAt:true}});
  const groups=new Map(keys.map(key=>[key,{events:[],sent:[],pending:null}]));
  const profiles=new Map(members.map(m=>[m.id,contactKey(m)]));
  for (const event of events) groups.get(event.contactKey).events.push(event);
  // Index separately: a historical phone on a member must not leak that member's
  // unrelated old calls to every other profile sharing its current phone.
  const byProfile=new Map();
  for (const row of calls) {
    if (profiles.has(row.memberId) && profiles.get(row.memberId)!==row.contactKey) {
      if (!byProfile.has(row.memberId)) byProfile.set(row.memberId,[]);
      byProfile.get(row.memberId).push(row);
    }
    const group=groups.get(row.contactKey);
    if (!group) continue;
    if (row.sentAt) group.sent.push(row);
    else group.pending ??= row;
  }
  return (member,visit)=>{
    const group=groups.get(contactKey(member));
    const old=byProfile.get(member.id) || [];
    const sent=old.length ? group.sent.concat(old.filter(r=>r.sentAt)).sort((a,b)=>b.sentAt-a.sentAt) : group.sent;
    const pending=old.find(r=>!r.sentAt);
    const latest=pending && (!group.pending || pending.copyCheckedAt>group.pending.copyCheckedAt) ? pending : group.pending;
    return resolveContact(member,visit,now,policy,resolveConsent(member,group.events),sent,latest);
  };
}
