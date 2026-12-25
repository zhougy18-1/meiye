import Decimal from 'decimal.js';
import { holdingServiceId } from '../services/packageSnapshot.js';
import prisma from '../db/prisma.js';
import { shopDayRange, shopMonthKey } from '../utils/shopTime.js';

const money = value => new Decimal(value || 0).toFixed(2);
const rate = value => new Decimal(value || 0).toFixed(4);
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;

async function ensureServiceCommissions() {
  const services = await prisma.service.findMany({ select: { id: true, name: true } });
  for (const service of services) {
    await prisma.serviceCommission.upsert({
      where: { serviceId: service.id },
      update: {},
      create: { serviceId: service.id, commissionAmount: service.name === '大白肌护理' ? 20 : 0 },
    });
  }
}

function chooseTier(tiers, total) {
  return tiers.find(t => total.greaterThanOrEqualTo(t.minAmount)
    && (t.maxAmount == null || total.lessThanOrEqualTo(t.maxAmount))) || tiers[tiers.length - 1];
}

export default async function salaryRoutes(fastify) {
  fastify.addHook('onRequest', fastify.authenticate);
  const ownerOnly = async (request, reply) => {
    if (request.user?.role !== 'ADMIN') return reply.code(403).send({ message: '工资规则仅限老板修改' });
  };

  fastify.get('/config', async () => {
    await ensureServiceCommissions();
    const [tiers, commissions, systemConfig] = await Promise.all([
      prisma.salaryTier.findMany({ where: { active: true }, orderBy: { sortOrder: 'asc' } }),
      prisma.serviceCommission.findMany({ include: { service: { select: { id: true, name: true } } }, orderBy: { service: { sortOrder: 'asc' } } }),
      prisma.systemConfig.findUnique({ where: { id: 1 }, select: { fullAttendanceBonus: true } }),
    ]);
    return { tiers, commissions, fullAttendanceBonus: money(systemConfig?.fullAttendanceBonus || 0) };
  });

  fastify.put('/config', { preHandler: ownerOnly }, async (request, reply) => {
    const { tiers, commissions, fullAttendanceBonus } = request.body || {};
    if (!Array.isArray(tiers) || tiers.length === 0 || !Array.isArray(commissions)) return reply.code(400).send({ message: '工资规则格式无效' });
    for (const tier of tiers) {
      if (!tier.id || !tier.name || new Decimal(tier.minAmount).isNegative() || new Decimal(tier.baseSalary).isNegative() || new Decimal(tier.commissionRate).isNegative()) return reply.code(400).send({ message: '工资档位金额或比例无效' });
    }
    await prisma.$transaction(async tx => {
      for (const tier of tiers) await tx.salaryTier.upsert({ where: { id: tier.id }, update: { name: tier.name, minAmount: tier.minAmount, maxAmount: tier.maxAmount ?? null, baseSalary: tier.baseSalary, commissionRate: tier.commissionRate, sortOrder: tier.sortOrder ?? 0, active: tier.active !== false }, create: { id: tier.id, name: tier.name, minAmount: tier.minAmount, maxAmount: tier.maxAmount ?? null, baseSalary: tier.baseSalary, commissionRate: tier.commissionRate, sortOrder: tier.sortOrder ?? 0, active: tier.active !== false } });
      for (const item of commissions) await tx.serviceCommission.upsert({ where: { serviceId: item.serviceId }, update: { commissionAmount: item.commissionAmount }, create: { serviceId: item.serviceId, commissionAmount: item.commissionAmount } });
      if (fullAttendanceBonus !== undefined) await tx.systemConfig.update({ where: { id: 1 }, data: { fullAttendanceBonus: money(fullAttendanceBonus) } });
    });
    return { ok: true };
  });

  fastify.put('/attendance/:staffId', { preHandler: ownerOnly }, async (request, reply) => {
    const month = request.body?.month;
    if (!monthPattern.test(month || '') || typeof request.body?.fullAttendance !== 'boolean') return reply.code(400).send({ message: '全勤标记参数无效' });
    const staff = await prisma.staff.findUnique({ where: { id: request.params.staffId }, select: { id: true } });
    if (!staff) return reply.code(404).send({ message: '员工不存在' });
    return prisma.salaryAttendance.upsert({ where: { staffId_month: { staffId: staff.id, month } }, update: { fullAttendance: request.body.fullAttendance, updatedBy: request.user.id }, create: { staffId: staff.id, month, fullAttendance: request.body.fullAttendance, updatedBy: request.user.id } });
  });

  fastify.get('/monthly', async (request, reply) => {
    const month = request.query?.month;
    if (!monthPattern.test(month || '')) return reply.code(400).send({ message: '月份格式应为 YYYY-MM' });
    await ensureServiceCommissions();
    const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const { start, end } = shopDayRange(`${month}-01`, lastDay);
    const [staff, tiers, commissions, transactions, usages, attendance, systemConfig] = await Promise.all([
      prisma.staff.findMany({ where: { countsCommission: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      prisma.salaryTier.findMany({ where: { active: true }, orderBy: { sortOrder: 'asc' } }),
      prisma.serviceCommission.findMany(),
      prisma.transaction.findMany({ where: { transactionTime: { gte: start, lte: end }, transactionType: 'CARD_PURCHASE', staffId: { not: null } }, select: { staffId: true, actualPaidAmount: true } }),
      prisma.packageUsage.findMany({ where: { usedAt: { gte: start, lte: end }, staffId: { not: null }, reversedAt: null }, include: { holding: { include: { plan: { include: { service: true } } } } } }),
      prisma.salaryAttendance.findMany({ where: { month } }),
      prisma.systemConfig.findUnique({ where: { id: 1 }, select: { fullAttendanceBonus: true } }),
    ]);
    const commissionMap = new Map(commissions.map(item => [item.serviceId, new Decimal(item.commissionAmount)]));
    return { month, data: staff.map(person => {
      const recharge = transactions.filter(t => t.staffId === person.id).reduce((sum, t) => sum.plus(t.actualPaidAmount), new Decimal(0));
      const rows = usages.filter(u => u.staffId === person.id).map(u => ({ serviceId: holdingServiceId(u.holding), serviceName: u.holding.serviceNameSnapshot || u.holding.plan.service.name, quantity: u.quantity ?? 1, amount: (commissionMap.get(holdingServiceId(u.holding)) || new Decimal(0)).mul(u.quantity ?? 1) }));
      const packageCommission = rows.reduce((sum, row) => sum.plus(row.amount), new Decimal(0));
      const tier = chooseTier(tiers, recharge);
      const rechargeCommission = tier ? recharge.mul(tier.commissionRate) : new Decimal(0);
      const fullAttendance = attendance.find(item => item.staffId === person.id)?.fullAttendance === true;
      const fullAttendanceBonus = fullAttendance ? new Decimal(systemConfig?.fullAttendanceBonus || 0) : new Decimal(0);
      const totalSalary = new Decimal(tier?.baseSalary || 0).plus(rechargeCommission).plus(packageCommission).plus(fullAttendanceBonus);
      return { staffId: person.id, staffName: person.name, position: person.position, rechargeTotal: money(recharge), tier: tier ? { id: tier.id, name: tier.name, baseSalary: money(tier.baseSalary), commissionRate: rate(tier.commissionRate) } : null, rechargeCommission: money(rechargeCommission), packageCommission: money(packageCommission), fullAttendance, fullAttendanceBonus: money(fullAttendanceBonus), totalSalary: money(totalSalary), packageDetails: Object.values(rows.reduce((acc, row) => { const key = row.serviceId; acc[key] ||= { serviceId: key, serviceName: row.serviceName, count: 0, amount: new Decimal(0) }; acc[key].count += row.quantity; acc[key].amount = acc[key].amount.plus(row.amount); return acc; }, {})).map(row => ({ ...row, amount: money(row.amount) })) };
    }) };
  });
}
