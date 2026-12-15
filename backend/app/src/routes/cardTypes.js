// backend/app/src/routes/cardTypes.js

import prisma from '../db/prisma.js';
import { generateId } from '../utils/id.js';
import { createCardTypeSchema, updateCardTypeSchema } from '../schemas/cardTypes.js';
import { writeBusinessAudit } from '../services/auditBusiness.js';
const state = ({name, initialPrice, discountRate, status}) => ({name, initialPrice, discountRate, status});

export default async function (fastify, opts) {
  const adminOnlyAccess = { onRequest: [fastify.authenticate, fastify.hasRole('ADMIN')] };

  // 创建新卡类型
  fastify.post('/', { ...adminOnlyAccess, schema: createCardTypeSchema }, async (request, reply) => {
    let { name, initialPrice, discountRate, status } = request.body;
    initialPrice = parseFloat(initialPrice);
    discountRate = parseFloat(discountRate);
    if (isNaN(initialPrice) || isNaN(discountRate)) {
        return reply.code(400).send({ message: '金额或折扣率格式不正确' });
    }
    const newCardType = await prisma.$transaction(async tx => { const created = await tx.cardType.create({
      data: { id: generateId(), name, initialPrice, discountRate, status },
    }); await writeBusinessAudit(tx, request.user, { action:'card-type-create', targetType:'cardType', targetId:created.id, after:state(created), method:'POST' }); return created; });
    return newCardType;
  });
  
  // 获取卡类型列表
  fastify.get('/', { onRequest: [fastify.authenticate] }, async (request, reply) => {
    const { status } = request.query;
    const where = {};
    if (status) {
        where.status = status;
    }
    const cardTypes = await prisma.cardType.findMany({
        where,
        orderBy: { initialPrice: 'asc' },
    });
    return cardTypes;
  });

  // 更新卡类型
  fastify.put('/:id', { ...adminOnlyAccess, schema: updateCardTypeSchema }, async (request, reply) => {
    const { id } = request.params;
    let { name, initialPrice, discountRate, status } = request.body;
    initialPrice = parseFloat(initialPrice);
    discountRate = parseFloat(discountRate);
    if (isNaN(initialPrice) || isNaN(discountRate)) {
        return reply.code(400).send({ message: '金额或折扣率格式不正确' });
    }
    const updatedCardType = await prisma.$transaction(async tx => { await tx.$queryRaw`SELECT id FROM CardType WHERE id = ${id} FOR UPDATE`; const before = await tx.cardType.findUniqueOrThrow({where:{id}}); const updated = await tx.cardType.update({
      where: { id },
      data: { name, initialPrice, discountRate, status },
    }); await writeBusinessAudit(tx, request.user, { action:'card-type-update', targetType:'cardType', targetId:id, before:state(before), after:state(updated), method:'PUT' }); return updated; });
    return updatedCardType;
  });

  // --- 新增：物理删除会员卡类型 ---
  fastify.delete('/:id', adminOnlyAccess, async (request, reply) => {
    const { id } = request.params;
    
    return prisma.$transaction(async tx => { await tx.$queryRaw`SELECT id FROM CardType WHERE id = ${id} FOR UPDATE`; const cardType = await tx.cardType.findUnique({ where: { id } });
    if (!cardType) {
      throw Object.assign(new Error('卡类型不存在'), { statusCode: 404 });
    }
    if (cardType.status !== 'UNAVAILABLE') {
      throw Object.assign(new Error('删除失败：必须先将卡类型下架。'), { statusCode: 400 });
    }

    const relatedCards = await tx.card.count({
        where: { cardTypeId: id }
    });
    if (relatedCards > 0) {
        throw Object.assign(new Error('删除失败：已有会员办理了该类型的卡，无法删除。'), { statusCode: 400 });
    }
    
    await tx.cardType.delete({ where: { id } });
    await writeBusinessAudit(tx, request.user, { action:'card-type-delete', targetType:'cardType', targetId:id, before:state(cardType), after:{deleted:true}, method:'DELETE' });
    
    return { message: '会员卡类型已删除' }; });
  });
}
