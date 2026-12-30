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

export async function consentHistory(tx, member) {
  const key = contactKey(member);
  const events = await tx.outreachConsentEvent.findMany({where:{contactKey:key},orderBy:{id:'desc'},
    select:{id:true,action:true,happenedAt:true,noticeVersion:true,allowedInfo:true,subjectKey:true}});
  const stop = events.find(e=>e.action==='STOP');
  const grant = events.find(e=>e.id===member.outreach?.grantId && e.action==='ALLOW' &&
    e.subjectKey===subjectKey(member.id) && e.noticeVersion===NOTICE && e.allowedInfo===SCOPE);
  const refused = member.outreach?.consent==='OPTED_OUT' || (stop && (!grant || stop.id>grant.id || stop.happenedAt >= grant.happenedAt));
  const approved = grant && member.outreach?.consent==='OPTED_IN' && canonicalPhone(member.phone);
  const limitedStop=events.find(e=>e.action==='STOP_LIMITED');
  const limited=events.find(e=>e.action==='ALLOW_LIMITED' && e.noticeVersion===LIMITED_NOTICE &&
    e.allowedInfo===LIMITED_SCOPE && e.id>Math.max(grant?.id||0,limitedStop?.id||0));
  return { key, stop,limitedStop, limited, consent:refused?'OPTED_OUT':approved?'OPTED_IN':'UNKNOWN',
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
  const pref=member.outreach;
  const latest=(a,b)=>a && (!b || a>b) ? a : b || null;
  const lastReplyAt=latest(history.replyAt,pref?.lastReplyAt);
  const lastSentAt=latest(rows[0]?.sentAt,pref?.lastSentAt);
  const pausedUntil=latest(history.pausedAt && new Date(+history.pausedAt+14*DAY),pref?.pausedUntil);
  const reset=Math.max(+lastReplyAt || 0,+visit.lastVisitAt || 0);
  const silentCount = rows.filter(r=>+r.sentAt>reset && now-r.sentAt>=(policy?.replyHours*3600000 || RESPONSE_WINDOW)).length;
  return { limited:history.limited, pref:{...pref,consent:history.consent,pausedUntil,lastSentAt,lastReplyAt,silentCount},
    sentCount:rows.filter(r=>now-r.sentAt<30*DAY).length,unresolved };
}
