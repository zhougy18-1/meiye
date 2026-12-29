import { httpError } from '../utils/httpError.js';
import { shopTodayRange, shopMonthWindow } from '../utils/shopTime.js';
import { memberAudit } from './memberAudit.js';
import { DAY, digest, outreachContext } from './outreachContext.js';
import { fallback, MODEL } from './outreachWriter.js';

const RESERVE = 1000; // micro-yuan per short, bounded request
const LIMIT = 5000000;
const stale = () => httpError(409, '回访信息已变化，请刷新后重新核对');
const auditState = pref => pref && ({ consent: pref.consent, revision: pref.revision,
  pausedUntil: pref.pausedUntil?.toISOString() || null, silentCount: pref.silentCount });
const audit = (tx, req, action, id, before, after) =>
  memberAudit(tx, req, 'outreach-' + action, 'outreach', id, auditState(before), auditState(after));

export async function updatePreference(db, req) {
  const { memberId } = req.params;
  const { action, revision, evidenceRef, source } = req.body;
  const actor = req.user;
  if (action === 'ALLOW' && actor.role !== 'ADMIN') throw httpError(403,'仅老板可登记同意');
  if (action === 'ALLOW' && (!source || !evidenceRef || /\d{11}/.test(evidenceRef)))
    throw httpError(400,'请填写授权来源及凭证编号，不要填写手机号');
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM Member WHERE id = ${memberId} FOR UPDATE`;
    const member = await tx.member.findUnique({ where: { id: memberId },
      select: { id: true, status: true, name: true, outreach: true } });
    if (!member || member.id !== memberId || member.status === 'DELETED' || member.name.startsWith('已删除会员-'))
      throw httpError(404, '会员不可用');
    const pref = member.outreach;
    const now = new Date();
    // An opt-out always wins, including over a stale screen.
    if (action !== 'STOP' && (pref?.revision || 0) !== revision) throw stale();
    let patch;
    if (action === 'ALLOW') {
      if (member.status !== 'ACTIVE') throw httpError(409,'会员已停用');
      patch = { consent: 'OPTED_IN', consentAt: now, consentSource: source, noticeVersion: 'wechat-v1', evidenceRef };
    } else if (action === 'STOP') {
      patch = { consent: 'OPTED_OUT', consentAt: now, consentSource: 'MANUAL', evidenceRef: null };
    } else if (action === 'PAUSE') {
      patch = { pausedUntil: new Date(Math.max(+pref?.pausedUntil || 0, +now + 14*DAY)) };
    } else {
      if (!pref?.lastSentAt || pref.lastReplyAt >= pref.lastSentAt) throw stale();
      patch = { lastReplyAt: now, silentCount: 0 };
    }
    const after = await tx.memberOutreach.upsert({ where: { memberId },
      create: { memberId, ...patch, updatedBy: actor.id, revision: 1 },
      update: { ...patch, updatedBy: actor.id, revision: { increment: 1 } } });
    await audit(tx, req, action, memberId, pref, after);
    return { consent: after.consent, revision: after.revision };
  });
}

export async function usageSummary(db) {
  const { start, end } = shopMonthWindow(1);
  const { start: today } = shopTodayRange();
  const rows = await db.aiCall.findMany({ where: { createdAt: { gte: start, lte: end }, model: { not: null } },
    select: { costMicros: true, reservedMicros: true, createdAt: true, errorCode: true } });
  const used = rows.reduce((n,r) => n + (r.costMicros ?? r.reservedMicros), 0);
  return { used, limit: LIMIT, today: rows.filter(r => r.createdAt >= today).length, dayLimit: 10,
    reserved: rows.reduce((n,r) => n + (r.costMicros == null ? r.reservedMicros : 0), 0),
    failures: rows.filter(r => r.errorCode).length, warning: used >= LIMIT*0.8 };
}

function eligible(context, snapshot) {
  if (context.reason) throw httpError(409, context.reason);
  if (context.snapshot !== snapshot) throw stale();
}
export async function generateCopy(db, req, writer) {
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
    const budget = writer ? await usageSummary(tx) : null;
    const paid = budget && budget.today < budget.dayLimit && budget.used + RESERVE <= LIMIT;
    const row = await tx.aiCall.create({ data: { requestKey, memberId, actorId: req.user.id,
      kind: 'COPY', scene: 'followup', promptVersion: 'orange-1', contextDigest: snapshot, paramsDigest,
      ...(paid ? { state: 'RESERVED', model: MODEL, reservedMicros: RESERVE, priceVersion: 'bj-202612' }
        : { state: 'LOCAL', costMicros: 0, errorCode: writer ? 'LIMIT' : null, usedFallback: true }) } });
    return { row, paid };
  }, { isolationLevel: 'Serializable' });
  const { row } = plan;
  if (plan.previous) return { id: row.id, replay: true, state: row.state };
  let template = fallback[tone];
  let source = 'local', reason = row.errorCode;
  if (plan.paid) {
    const result = await writer(tone).catch(() => ({ state: 'UNKNOWN', errorCode: 'NETWORK' }));
    const { template: body, ...meta } = result;
    const blocked = meta.errorCode === 'REVIEW';
    await db.aiCall.update({ where: { id: row.id }, data: { ...meta, usedFallback: !body && !blocked } });
    if (blocked) throw httpError(422,'内容未通过审核，已停止生成');
    if (body) { template = body; source = 'model'; }
    reason = meta.errorCode;
  }
  const selected = ctxService(await outreachContext(db, memberId, req.user, new Date()), snapshot, serviceId);
  return { id: row.id, template, source, reason: reason || null, body: template.replace('{{SERVICE}}', selected?.name || '护理') };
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
  if (!hint?.memberId) throw httpError(404, '草稿不存在');
  const memberId = hint.memberId;
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM Member WHERE id = ${memberId} FOR UPDATE`;
    const row = await tx.aiCall.findUnique({ where: { id } });
    if (!row || row.memberId !== memberId || row.kind !== 'COPY' || row.id !== id) throw stale();
    // Only an owner can reconcile a colleague's unresolved copy, never read or copy their draft.
    if (row.actorId !== actor.id && !(actor.role === 'ADMIN' && ['DISMISS','SENT_MANUALLY'].includes(action)))
      throw httpError(403, '不能操作其他人的草稿');
    if (row.sentAt || row.dismissedAt) {
      if ((row.sentAt && action === 'SENT_MANUALLY') || (row.dismissedAt && action === 'DISMISS')) return { ok: true };
      throw stale();
    }
    const now = new Date();
    const ctx = await outreachContext(tx, memberId, actor, now, { ignoreId: row.id });
    const mark = data => tx.aiCall.update({ where: { id }, data });
    if (action === 'CHECK') {
      if (!['SUCCEEDED','LOCAL'].includes(row.state) && !row.usedFallback) throw stale();
      if (now - row.createdAt > 30*60000 || row.copiedAt) throw stale();
      const selected = ctxService(ctx, row.contextDigest, req.body.serviceId);
      if (req.body.uses && !selected?.hasUses) throw stale();
      if (req.body.staff && !selected?.staff) throw stale();
      await mark({ copyCheckedAt: now });
    } else if (action === 'DISMISS') {
      if (!row.copyCheckedAt) throw stale();
      await mark({ dismissedAt: now });
    } else {
      if (!row.copyCheckedAt) throw stale();
      if (action === 'COPIED') {
        if (row.copiedAt) return { ok: true };
        eligible(ctx, row.contextDigest);
        if (now - row.copyCheckedAt > 600000) throw stale();
        await mark({ copiedAt: now });
      } else {
        if (!row.copiedAt || action !== 'SENT_MANUALLY') throw stale();
        // Record an already-completed offline action even after a subsequent opt-out.
        // This never grants permission, sends anything, or reopens a draft.
        const before = await tx.memberOutreach.findUnique({ where: { memberId } });
        if (!before || (before.lastSentAt && before.lastSentAt >= row.copiedAt)) throw stale();
        const silent = before.lastSentAt && before.lastSentAt >= ctx.lastVisitAt &&
          (!before.lastReplyAt || before.lastReplyAt < before.lastSentAt) ? before.silentCount : 0;
        const after = await tx.memberOutreach.update({ where: { memberId }, data: {
          lastSentAt: now, silentCount: silent+1, updatedBy: actor.id, revision: { increment: 1 } } });
        await mark({ sentAt: now, sentBy: actor.id });
        await audit(tx, req, 'SENT_MANUALLY', id, before, after);
      }
    }
    return { ok: true };
  });
}
