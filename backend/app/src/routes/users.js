// backend/app/src/routes/users.js

import prisma from '../db/prisma.js';
import bcrypt from 'bcryptjs';
import { passwordChangeSchema } from '../schemas/auth.js';
import { managerUsername } from '../utils/shopIdentity.js';
import { accountState, recordStaffAccountAudit } from '../services/staffAccountAudit.js';

export default async function (fastify, opts) {
  const admin = { onRequest: [fastify.authenticate, fastify.hasRole('ADMIN')] };
  fastify.patch('/phone-binding', { ...admin, schema: { body: { type: 'object', additionalProperties: false,
    required: ['userId', 'phone', 'ownerPassword'], properties: {
      userId: { type: 'string', minLength: 1, maxLength: 191 }, phone: { type: ['string', 'null'], pattern: '^1[3-9][0-9]{9}$' },
      ownerPassword: { type: 'string', minLength: 1, maxLength: 100 },
    } } } }, async (request, reply) => {
    const owner = await prisma.user.findUnique({ where: { id: request.user.id } });
    if (!owner || !await bcrypt.compare(request.body.ownerPassword, owner.password)) return reply.code(400).send({ message: '老板密码不正确' });
    const target = await prisma.user.findUnique({ where: { id: request.body.userId } });
    if (!target || (target.id !== owner.id && !target.staffId)) return reply.code(404).send({ message: '账号不存在' });
    try {
      await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM User WHERE id = ${target.id} FOR UPDATE`;
        const before = await tx.user.findUniqueOrThrow({ where: { id: target.id } });
        const after = await tx.user.update({ where: { id: target.id }, data: { phone: request.body.phone, authVersion: { increment: 1 } } });
        await tx.refreshToken.deleteMany({ where: { userId: target.id } });
        await tx.loginCode.deleteMany({ where: { userId: target.id } });
        await recordStaffAccountAudit(tx, request.user, 'account-phone-binding', 'user', target.id, accountState(before), accountState(after));
      });
    } catch (error) {
      if (error.code === 'P2002') return reply.code(409).send({ message: '手机号已绑定其他账号' });
      throw error;
    }
    return { message: '手机号已更新，原有会话已失效' };
  });
  fastify.get('/staff-accounts', admin, async () => prisma.user.findMany({
    where: { staffId: { not: null } }, select: { id: true, username: true, role: true, phone: true, active: true, staff: { select: { id: true, name: true, position: true, shift: true, status: true } } },
  }));
  fastify.post('/staff-accounts', { ...admin, schema: { body: { type: 'object', additionalProperties: false,
    required: ['username', 'password', 'role', 'staffId'], properties: {
      username: { type: 'string', minLength: 3, maxLength: 100 }, password: { type: 'string', minLength: 10, maxLength: 100 },
      role: { type: 'string', enum: ['MANAGER', 'STYLIST', 'CASHIER'] }, staffId: { type: 'string', minLength: 1, maxLength: 191 },
    },
  } } }, async (request, reply) => {
    const { username, password, role, staffId } = request.body;
    const staff = await prisma.staff.findUnique({ where: { id: staffId } });
    if (!staff || staff.status !== 'ACTIVE') return reply.code(400).send({ message: '请选择在职员工' });
    const hashed = await bcrypt.hash(password, 12);
    try {
      return await prisma.$transaction(async tx => {
        const created = await tx.user.create({ data: { username, password: hashed, role, staffId } });
        await recordStaffAccountAudit(tx, request.user, 'account-create', 'user', created.id, null, accountState(created));
        return { id: created.id, username: created.username, role: created.role, active: created.active, staffId: created.staffId };
      });
    } catch (error) {
      if (error.code === 'P2002') return reply.code(409).send({ message: '用户名或员工已关联账号' });
      throw error;
    }
  });
  fastify.patch('/staff-accounts/:id', { ...admin, schema: { body: { type: 'object', additionalProperties: false, required: ['active'], properties: { active: { type: 'boolean' } } } } }, async (request, reply) => {
    const account = await prisma.user.findUnique({ where: { id: request.params.id } });
    if (!account || !account.staffId || account.role === 'ADMIN') return reply.code(404).send({ message: '员工账号不存在' });
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM User WHERE id = ${account.id} FOR UPDATE`;
      const before = await tx.user.findUniqueOrThrow({ where: { id: account.id } });
      const after = await tx.user.update({ where: { id: account.id }, data: { active: request.body.active, authVersion: { increment: 1 } } });
      if (!request.body.active) await tx.refreshToken.deleteMany({ where: { userId: account.id } });
      await recordStaffAccountAudit(tx, request.user, 'account-active', 'user', account.id, accountState(before), accountState(after));
    });
    return { active: request.body.active };
  });
  fastify.patch('/staff-accounts/:id/password', { ...admin, schema: { body: { type: 'object', additionalProperties: false,
    required: ['ownerPassword', 'newPassword'], properties: {
      ownerPassword: { type: 'string', minLength: 1, maxLength: 100 }, newPassword: { type: 'string', minLength: 10, maxLength: 100 },
    } } } }, async (request, reply) => {
    const owner = await prisma.user.findUnique({ where: { id: request.user.id } });
    if (!owner || !await bcrypt.compare(request.body.ownerPassword, owner.password)) return reply.code(400).send({ message: '老板密码不正确' });
    const account = await prisma.user.findUnique({ where: { id: request.params.id } });
    if (!account || !account.staffId || account.role === 'ADMIN') return reply.code(404).send({ message: '员工账号不存在' });
    const hash = await bcrypt.hash(request.body.newPassword, 12);
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM User WHERE id = ${account.id} FOR UPDATE`;
      const before = await tx.user.findUniqueOrThrow({ where: { id: account.id } });
      await tx.user.update({ where: { id: account.id }, data: { password: hash } });
      await tx.refreshToken.deleteMany({ where: { userId: account.id } });
      await recordStaffAccountAudit(tx, request.user, 'account-password-reset', 'user', account.id, accountState(before), { ...accountState(before), passwordChanged: true });
    });
    return { message: '密码已重置，旧会话已失效' };
  });

  const routeOptions = {
    onRequest: [fastify.authenticate],
    schema: passwordChangeSchema,
  };

  // --- 优化：修改密码后使其所有设备下线 ---
  fastify.patch('/password', routeOptions, async (request, reply) => {
    const { id: userId } = request.user;
    const { oldPassword, newPassword } = request.body;

    const user = await prisma.user.findUnique({
      where: { id: userId } 
    });

    if (!user) {
      return reply.code(404).send({ message: '用户不存在' });
    }

    const isPasswordValid = await bcrypt.compare(oldPassword, user.password);
    if (!isPasswordValid) {
      return reply.code(400).send({ message: '旧密码不正确' });
    }

    const hashedNewPassword = await bcrypt.hash(newPassword, 10);

    // 使用 Prisma 事务，确保密码更新和令牌删除的原子性
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM User WHERE id = ${userId} FOR UPDATE`;
      const before = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      // 1. 更新密码
      await tx.user.update({
        where: { id: userId },
        data: { password: hashedNewPassword },
      });

      // 2. 删除该用户所有的 Refresh Token，强制所有设备重新登录
      await tx.refreshToken.deleteMany({
        where: { userId: userId },
      });
      await recordStaffAccountAudit(tx, request.user, 'account-password-change', 'user', userId, accountState(before), { ...accountState(before), passwordChanged: true });
    });

    return { message: '密码修改成功，为确保安全，您需要重新登录。' };
  });

  fastify.patch('/manager/password', {
    onRequest: [fastify.authenticate, fastify.hasRole('ADMIN')],
    schema: { body: {
      type: 'object', additionalProperties: false,
      required: ['ownerPassword', 'newPassword'],
      properties: {
        ownerPassword: { type: 'string', minLength: 1, maxLength: 100 },
        newPassword: { type: 'string', minLength: 10, maxLength: 100 },
      },
    } },
  }, async (request, reply) => {
    const owner = await prisma.user.findUnique({ where: { id: request.user.id } });
    if (!owner || !await bcrypt.compare(request.body.ownerPassword, owner.password)) {
      return reply.code(400).send({ message: '老板密码不正确' });
    }
    if (await bcrypt.compare(request.body.newPassword, owner.password)) {
      return reply.code(400).send({ message: '店长密码不能与老板密码相同' });
    }
    const manager = await prisma.user.findUnique({ where: { username: managerUsername() } });
    if (!manager || manager.role !== 'MANAGER') {
      return reply.code(404).send({ message: '店长账号不存在，请先配置店长账号' });
    }
    const newHash = await bcrypt.hash(request.body.newPassword, 12);
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM User WHERE id = ${manager.id} FOR UPDATE`;
      const before = await tx.user.findUniqueOrThrow({ where: { id: manager.id } });
      await tx.user.update({
        where: { id: manager.id },
        data: { password: newHash },
      });
      await tx.refreshToken.deleteMany({ where: { userId: manager.id } });
      await recordStaffAccountAudit(tx, request.user, 'account-manager-password', 'user', manager.id, accountState(before), { ...accountState(before), passwordChanged: true });
    });
    request.log.info({ action: 'MANAGER_PASSWORD_RESET', actorId: owner.id, targetId: manager.id }, 'shop account change');
    return { message: '店长密码已更新，原有会话已失效' };
  });

  fastify.get('/manager', {
    onRequest: [fastify.authenticate, fastify.hasRole('ADMIN')],
  }, async (request, reply) => {
    const manager = await prisma.user.findUnique({
      where: { username: managerUsername() }, select: { id: true, username: true, role: true },
    });
    if (!manager || manager.role !== 'MANAGER') {
      return reply.code(404).send({ message: '店长账号不存在' });
    }
    return { username: manager.username };
  });
}
