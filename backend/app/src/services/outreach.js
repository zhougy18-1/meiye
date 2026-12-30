import { httpError } from '../utils/httpError.js';
import { shopTodayRange, shopMonthWindow } from '../utils/shopTime.js';
import { memberAudit } from './memberAudit.js';
import { DAY, digest, outreachContext } from './outreachContext.js';
import { consentHistory, contactHistory, canonicalPhone, lockMember, subjectKey, evidenceKey, NOTICE, SCOPE, FIRST_NOTICE, FIRST_SCOPE, LIMITED_NOTICE, LIMITED_SCOPE } from './outreachPolicy.js';
import { fallback, firstFallback, safeFirstBody } from './outreachWriter.js';

const stale = () => httpError(409, '回访信息已变化，请刷新后重新核对');
const auditState = pref => pref && ({ consent: pref.consent, revision: pref.revision,
  pausedUntil: pref.pausedUntil?.toISOString() || null });
const audit = (tx, req, action, id, before, after) =>
  memberAudit(tx, req, 'outreach-' + action, 'outreach', id, auditState(before), auditState(after));

export async function updatePreference(db, req) {
  const { memberId } = req.params;
  const { action, revision, evidenceRef, source, consentedAt, noticeVersion, consentCheck } = req.body;
  const actor = req.user;
  const limited=action==='ALLOW_LIMITED', first=action==='ALLOW_FIRST', allow=action==='ALLOW'||limited||first;
  const notice=first ? FIRST_NOTICE : limited || action==='STOP_LIMITED' ? LIMITED_NOTICE : NOTICE;
  if (allow && actor.role !== 'ADMIN') throw httpError(403,'仅老板可登记同意');
  if (allow && (!['IN_STORE','WECHAT'].includes(source) || !evidenceRef ||
    /\d{11}/.test(evidenceRef.replace(/[-_]/g,'')) || noticeVersion!==notice ||
    !consentedAt || !consentCheck || !Number.isFinite(Date.parse(consentedAt))))
    throw httpError(400,'请完整核对告知版本、授权时间、来源和凭证编号，不要填写手机号');
  if (Boolean(req.body.visitCheck)!==(limited || first)) throw httpError(400,'请重新核对授权场景');
  if (!allow && (consentedAt || noticeVersion || consentCheck || evidenceRef ||
    (source && (action!=='STOP' || !['DIRECT','STAFF_RELAY'].includes(source)))))
    throw httpError(400,'登记内容与操作不符');
  return db.$transaction(async tx => {
    await lockMember(tx,memberId);
    const member = await tx.member.findUnique({ where: { id: memberId },
      select: { id: true, status: true, name: true, phone:true, outreach: true } });
    if (!member || member.id !== memberId || member.status === 'DELETED' || member.name.startsWith('已删除会员-'))
      throw httpError(404,'会员不可用');
    const pref=member.outreach, history=await consentHistory(tx,member);
    const now=new Date();
    let limitedKey;
    if (!['STOP','STOP_LIMITED'].includes(action) && (pref?.revision||0)!==revision) throw stale();
    if (allow) {
      if (member.status!=='ACTIVE' || !canonicalPhone(member.phone)) throw httpError(409,'请先核实会员身份和联系电话');
      if (consentCheck!==digest([member.id,member.phone,member.name,history.consent,pref?.revision])) throw stale();
      if (Date.parse(consentedAt)>+now || Date.parse(consentedAt)<=Math.max(+history.stop?.happenedAt||0,+pref?.consentAt||0,+pref?.reverifyAfter||0))
        throw httpError(409,'须填写真实的同意时间，重新同意必须晚于上次拒收、授权或档案变更');
      if (first) {
        const ctx=await outreachContext(tx,memberId,actor,now);
        if (!ctx.neverVisited || ctx.snapshot!==req.body.visitCheck) throw stale();
      }
      if (limited) {
        const ctx=await outreachContext(tx,memberId,actor,now,{forConsent:true});
        if (ctx.consent!=='OPTED_IN' || !ctx.sensitive || ctx.snapshot!==req.body.visitCheck ||
          Date.parse(consentedAt)<=Math.max(+history.limitedStop?.happenedAt||0,+ctx.lastVisitAt||0))
          throw httpError(409,'单独同意必须对应当前到店记录，并晚于撤回时间');
        limitedKey=ctx.limitedKey;
      }
      if (await tx.outreachConsentEvent.findUnique({where:{ evidenceDigest:evidenceKey(evidenceRef) }}))
        throw httpError(409,'凭证已登记，重新同意需要新的凭证');
    }
    let patch={};
    if (action==='REPLY') {
      const {pref: shared} = await contactHistory(tx,member,{},now);
      if (!shared.lastSentAt || shared.lastReplyAt>=shared.lastSentAt) throw stale();
      patch={lastReplyAt:now,silentCount:0};
    } else if (action==='PAUSE') {
      patch={pausedUntil:new Date(Math.max(+pref?.pausedUntil||0,+now+14*DAY))};
    } else if (action==='STOP') {
      patch={consent:'OPTED_OUT',grantId:null,consentAt:now,consentSource:source||'DIRECT',evidenceRef:null};
      // Never let an earlier opt-in on another profile override this stop.
      if (canonicalPhone(member.phone)) await tx.memberOutreach.updateMany({where:{memberId:{not:memberId},consent:'OPTED_IN',
        member:{phone:member.phone}},data:{consent:'UNKNOWN',grantId:null,consentAt:null,consentSource:null,
        evidenceRef:null,revision:{increment:1},updatedBy:actor.id}});
    }
    const record=await tx.outreachConsentEvent.create({data:{
      contactKey:history.key,subjectKey:limitedKey||subjectKey(memberId),action,recordedBy:actor.id,
      happenedAt:allow?new Date(consentedAt):now,channel:'WECHAT',purpose:first ? 'FIRST_CARE' : allow || action==='STOP_LIMITED' ? 'FOLLOWUP' : 'CONTACT',
      noticeVersion:notice,
      allowedInfo:first?FIRST_SCOPE:limited?LIMITED_SCOPE:allow?SCOPE:'NONE',source:source||'DIRECT',
      evidenceDigest:allow?evidenceKey(evidenceRef):null,
    }});
    if (action==='ALLOW' || first) patch={consent:'OPTED_IN',consentAt:new Date(consentedAt),consentSource:source,
      noticeVersion:notice,evidenceRef,grantId:record.id};
    const after=await tx.memberOutreach.upsert({where:{memberId},
      create:{memberId,...patch,updatedBy:actor.id,revision:1},
      update:{...patch,updatedBy:actor.id,revision:{increment:1}}});
    await audit(tx,req,action,memberId,pref,after);
    return {consent:after.consent,revision:after.revision};
  });
}

export async function usageSummary(db) {
  const { start, end } = shopMonthWindow(1);
  const { start: today } = shopTodayRange();
  const {dailyCents,monthlyCents}=await db.aiSettings.findUniqueOrThrow({where:{id:1},
    select:{dailyCents:true,monthlyCents:true}});
  const rows = await db.aiCall.findMany({ where: { createdAt: { gte: start, lte: end } },
    select: { model:true, usedFallback:true, costMicros: true, reservedMicros: true, createdAt: true, errorCode: true } });
  const paid=rows.filter(r=>r.model);
  const daily=paid.filter(r=>r.createdAt>=today);
  const cost=list=>list.reduce((n,r) => n + (r.costMicros ?? r.reservedMicros), 0);
  const used=cost(paid), dailyUsed=cost(daily), dailyLimit=dailyCents*10000, limit=monthlyCents*10000;
  return { used, limit, dailyUsed,dailyLimit,month:paid.length,today:daily.length,dayLimit:10,
    local:rows.filter(r=>r.usedFallback).length,
    reserved:cost(paid.filter(r=>r.costMicros==null)),failures:paid.filter(r=>r.errorCode).length,
    warning:(limit>0 && used>=limit*0.8) || (dailyLimit>0 && dailyUsed>=dailyLimit*0.8) };
}

function eligible(context, snapshot) {
  if (context.reason) throw httpError(409, context.reason);
  if (context.snapshot !== snapshot) throw stale();
}
export async function generateCopy(db, req, getPlan) {
  const { memberId, requestKey, tone, snapshot, serviceId } = req.body;
  const paramsDigest = digest([req.user.id, memberId, tone, snapshot, serviceId || null]);
  // A serializable range read protects the per-store allowance. No network I/O inside the transaction.
  const plan = await db.$transaction(async tx => {
    const now = new Date();
    const ctx = await outreachContext(tx, memberId, req.user, now, { lock: true });
    eligible(ctx, snapshot);
    if (serviceId && !ctx.options.some(item => item.id === serviceId)) throw stale();
    const previous = await tx.aiCall.findUnique({ where: { requestKey } });
    if (previous) {
      if (previous.paramsDigest !== paramsDigest || previous.actorId !== req.user.id)
        throw httpError(409, '请求编号已使用，请核对操作');
      return { previous: true, row: previous };
    }
    const settings=ctx.modelEnabled ? await getPlan(tx) : null;
    const budget=settings ? await usageSummary(tx) : null;
    const paid=budget && budget.today<budget.dayLimit && budget.used+settings.reserve<=budget.limit &&
      budget.dailyUsed+settings.reserve<=budget.dailyLimit;
    const row = await tx.aiCall.create({ data: { requestKey, memberId, actorId: req.user.id,
      contactKey:ctx.contactKey, kind: 'COPY', scene: ctx.neverVisited ? 'FIRST_CARE' : ctx.tier, promptVersion: ctx.neverVisited ? 'first-care-1' : 'outreach-2', contextDigest: snapshot, paramsDigest,
      ...(paid ? { state: 'RESERVED', model: settings.model, reservedMicros: settings.reserve, priceVersion: 'cn-202612' }
        : { state: 'LOCAL', costMicros: 0, errorCode: budget ? 'LIMIT' : null, usedFallback: true }) } });
    return { row, writer:paid ? settings.writer : null };
  }, { isolationLevel: 'Serializable' });
  const { row } = plan;
  if (plan.previous) return { id: row.id, replay: true, state: row.state };
  const firstCare=row.scene==='FIRST_CARE';
  let template = (firstCare ? firstFallback : fallback)[tone];
  let source = 'local', reason = row.errorCode;
  if (plan.writer) {
    const result = await plan.writer(tone,firstCare ? 'FIRST_CARE' : 'FOLLOWUP').catch(() => ({ state: 'UNKNOWN', errorCode: 'NETWORK' }));
    let { template: body, ...meta } = result;
    if (firstCare && body && !safeFirstBody(body)) {
      body=null;
      meta.state='FAILED';
      meta.errorCode='INVALID_BODY';
    }
    const blocked = meta.errorCode === 'REVIEW';
    await db.aiCall.update({ where: { id: row.id }, data: { ...meta, usedFallback: !body && !blocked } });
    if (blocked) throw httpError(422,'内容未通过审核，已停止生成');
    if (body) { template = body; source = 'model'; }
    reason = meta.errorCode;
  }
  // Recheck under fresh locks after the writer has finished, even for a local fallback.
  const selected = await db.$transaction(async tx => {
    const current=await outreachContext(tx,memberId,req.user,new Date(),{lock:true});
    return ctxService(current,snapshot,serviceId);
  });
  return { id: row.id, scene:firstCare ? 'FIRST_CARE' : 'FOLLOWUP', template, source, reason: reason || null, body: template.replace('{{SERVICE}}', selected?.name || '护理') };
}

function ctxService(ctx, snapshot, id) {
  eligible(ctx, snapshot);
  if (!id) return null;
  const selected = ctx.options.find(item => item.id === id);
  if (!selected) throw stale();
  return selected;
}

export async function copyAction(db, req, action) {
  const { id } = req.params;
  const actor = req.user;
  const hint = await db.aiCall.findUnique({ where: { id }, select: { memberId: true } });
  if (!hint) throw httpError(404, '草稿不存在');
  const memberId = hint.memberId;
  return db.$transaction(async tx => {
    await lockMember(tx,memberId || '');
    const row = await tx.aiCall.findUnique({ where: { id } });
    if (!row || row.memberId !== memberId || row.kind !== 'COPY' || row.id !== id) throw stale();
    if ((row.actorId !== actor.id || !memberId) && !(actor.role === 'ADMIN' && ['DISMISS','SENT_MANUALLY','RECONCILE_SENT'].includes(action)))
      throw httpError(403,'不能操作其他人的草稿');
    if (action==='RECONCILE_SENT' && actor.role!=='ADMIN') throw httpError(403,'请老板核对实际微信记录');
    const reason=req.body.reason;
    if (action==='DISMISS' ? !['COPY_FAILED','CHECKED_UNSENT'].includes(reason) : reason!==undefined)
      throw httpError(400,'请核实未发原因');
    if (row.sentAt || row.dismissedAt) {
      if ((row.sentAt && action === 'SENT_MANUALLY') || (row.dismissedAt && action === 'DISMISS' && row.dismissReason===reason)) return { ok: true };
      throw stale();
    }
    const now = new Date();
    const ctx = ['CHECK','COPIED'].includes(action)
      ? await outreachContext(tx, memberId, actor, now, { ignoreId: row.id }) : null;
    const mark = data => tx.aiCall.update({ where: { id }, data });
    if (action === 'CHECK') {
      if (!['SUCCEEDED','LOCAL'].includes(row.state) && !row.usedFallback) throw stale();
      if (now - row.createdAt > 30*60000 || row.copyCheckedAt || row.copiedAt) throw stale();
      const selected = ctxService(ctx, row.contextDigest, req.body.serviceId);
      if (req.body.uses && !selected?.hasUses) throw stale();
      if (req.body.staff && !selected?.staff) throw stale();
      await mark({ copyCheckedAt: now });
    } else if (action === 'DISMISS') {
      if (!row.copyCheckedAt) throw stale();
      if (reason==='COPY_FAILED' && row.copiedAt) throw httpError(409,'已有复制回执，请核对实际发送结果');
      await mark({ dismissedAt:now, dismissedBy:actor.id, dismissReason:reason });
      await audit(tx,req,'DISMISS',id,null,null);
    } else {
      if (!row.copyCheckedAt) throw stale();
      if (action === 'COPIED') {
        eligible(ctx, row.contextDigest);
        if (now - row.copyCheckedAt > 600000) throw stale();
        if (row.copiedAt) return { ok: true };
        await mark({ copiedAt: now });
      } else {
        const reconcile = action==='RECONCILE_SENT' && !row.copiedAt && actor.role==='ADMIN';
        if (!reconcile && (!row.copiedAt || action!=='SENT_MANUALLY')) throw stale();
        // Never turn a delayed manual receipt into a new authorization.
        const before = memberId && await tx.memberOutreach.findUnique({where:{memberId}});
        let after=null;
        if (before) {
          after=await tx.memberOutreach.update({where:{memberId},data:{
            lastSentAt:now,updatedBy:actor.id,revision:{increment:1}}});
        }
        await mark({sentAt:now,sentBy:actor.id});
        await audit(tx,req,action,id,before,after);
      }
    }
    return {ok:true};
  });
}
