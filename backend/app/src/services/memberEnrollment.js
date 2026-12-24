import { createHash } from 'node:crypto';
import Decimal from 'decimal.js';
import { generateUniqueId } from '../utils/id.js';
import { httpError } from '../utils/httpError.js';
import { memberAudit, memberState, cardState } from './memberAudit.js';
import { queueTransactionSms } from './sms.js';

const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const hash = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

// Existing CheckoutRequest's unique key provides atomic deduplication without a
// schema change. A separate namespace and hash domain prevent checkout replays.
export async function enrollMemberWithCard(db, request) {
  if (request.user.role !== 'ADMIN') throw httpError(403, '只有老板可以在新增会员时同时办卡');
  const { requestKey: clientKey, ...payload } = request.body;
  const requestKey = `member-enroll:${hash(clientKey)}`;
  const requestHash = hash({ operation: 'member-enrollment', payload });
  const actorId = request.user.id;
  const replay = async () => {
    const prior = await db.checkoutRequest.findUnique({ where: { requestKey } });
    if (!prior) return null;
    if (prior.actorId !== actorId || prior.requestHash !== requestHash || !prior.transactionId) {
      throw httpError(409, '请求编号已用于其他操作，请先核对会员与收款记录');
    }
    const transaction = await db.transaction.findUnique({ where: { id: prior.transactionId } });
    if (!transaction?.memberId || transaction.transactionType !== 'CARD_PURCHASE') throw httpError(409, '原办卡记录已变更，请先核对收款记录');
    const cardId = transaction.notes?.match(/^ISSUE_CARD:([a-z0-9]+)$/)?.[1];
    const member = await db.member.findUnique({ where: { id: transaction.memberId } });
    const card = cardId && await db.card.findUnique({ where: { id: cardId }, include: { cardType: true } });
    if (!member || member.status === 'DELETED' || !card || card.memberId !== member.id) {
      throw httpError(409, '原会员或会员卡记录已变更，请先核对收款记录');
    }
    return { member: { ...member, cards: [card] }, replayed: true };
  };
  const existing = await replay();
  if (existing) return existing;
  try {
    return await db.$transaction(async tx => {
      await tx.checkoutRequest.create({ data: { requestKey, requestHash, actorId } });
      // Serialize a type's availability/price changes against this purchase.
      await tx.$queryRaw`SELECT id FROM CardType WHERE id = ${payload.cardTypeId} FOR UPDATE`;
      const type = await tx.cardType.findUnique({ where: { id: payload.cardTypeId } });
      if (!type || type.status !== 'AVAILABLE') throw httpError(400, '请选择在售的会员卡等级');
      if (new Decimal(type.initialPrice.toString()).lt(0)) throw httpError(400, '会员卡金额无效，请联系老板核对');
      if (!new Decimal(type.initialPrice.toString()).eq(payload.quotedPrice)) throw httpError(409, '会员卡售价已变更，请重新加载并核对实收金额');
      if (payload.staffId) {
        const staff = await tx.staff.findUnique({ where: { id: payload.staffId } });
        if (!staff || staff.status !== 'ACTIVE' || !staff.countsCommission) throw httpError(400, '请选择在职且参与业绩的归属员工');
      }
      if (payload.phone !== '00000000000' && await tx.member.findFirst({ where: { phone: payload.phone } })) {
        throw httpError(400, '该手机号已被使用');
      }
      const member = await tx.member.create({ data: {
        id: await generateUniqueId(tx.member), name: payload.name, phone: payload.phone,
        gender: payload.gender, birthday: payload.birthday ? new Date(payload.birthday) : null,
        notes: payload.notes, smsNotificationEnabled: payload.smsNotificationEnabled ?? false,
        registrationDate: new Date(),
      } });
      const card = await tx.card.create({ data: {
        id: await generateUniqueId(tx.card), memberId: member.id, cardTypeId: type.id,
        balance: type.initialPrice, status: 'ACTIVE', discountSource: 'card_type',
      }, include: { cardType: true } });
      const transaction = await tx.transaction.create({ data: {
        id: await generateUniqueId(tx.transaction), memberId: member.id, staffId: payload.staffId || null,
        summary: `办理【${type.name} ${new Decimal(type.discountRate.toString()).times(10).toString()}折】`,
        notes: `ISSUE_CARD:${card.id}`, totalAmount: type.initialPrice, actualPaidAmount: type.initialPrice,
        discountAmount: 0, paymentMethod: payload.paymentMethod, transactionType: 'CARD_PURCHASE',
      } });
      await memberAudit(tx, request, 'member-create', 'member', member.id, null, memberState(member));
      await memberAudit(tx, request, 'card-purchase', 'card', card.id, null, {
        ...cardState(card), transactionId: transaction.id, paymentMethod: transaction.paymentMethod,
        amount: transaction.actualPaidAmount.toString(), staffId: transaction.staffId,
      });
      const sms = await queueTransactionSms(tx, transaction);
      await tx.checkoutRequest.update({ where: { requestKey }, data: { transactionId: transaction.id } });
      return { member: { ...member, cards: [card] }, smsNotificationId: sms?.id, replayed: false };
    }, { isolationLevel: 'ReadCommitted' });
  } catch (error) {
    if (error.code === 'P2002') {
      const prior = await replay();
      if (prior) return prior;
    }
    throw error;
  }
}
