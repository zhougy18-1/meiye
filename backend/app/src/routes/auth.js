// backend/app/src/routes/auth.js

import prisma from '../db/prisma.js';
import bcrypt from 'bcryptjs';
import svgCaptcha from 'svg-captcha';
import { randomBytes, createHash, createHmac, randomInt, timingSafeEqual } from 'crypto';
import { loginSchema, refreshSchema, logoutSchema } from '../schemas/auth.js';
import { credentialVersion, isConfiguredShopAccount, ownerUsername } from '../utils/shopIdentity.js';
import { recordAuthChange } from '../services/staffAccountAudit.js';

// 高熵 refresh token 用 SHA256 hash 存储；数据库不保留可被直接复用的明文。
const hashRefreshToken = (token) => createHash('sha256').update(token).digest('hex');

// refresh token 的 cookie 选项：httpOnly 让 JS 读不到（防 XSS 窃取），路径限定到 /api/auth
const refreshCookieOptions = (maxAgeSeconds) => {
  const isProduction = process.env.NODE_ENV === 'production';
  const secureCookie = process.env.SECURE_COOKIE === 'true' || isProduction;
  return {
    httpOnly: true,
    secure: secureCookie,
    sameSite: 'lax',
    path: '/api/auth',
    ...(maxAgeSeconds ? { maxAge: maxAgeSeconds } : {}),
  };
};

export default async function (fastify, opts) {
  // Durable anonymous intent precedes the handler, including failed attempts.
  // Only route and outcome are recorded; no body, query, address or credentials.
  fastify.addHook('onRequest', async (request, reply) => {
    try {
      const path = (request.routeOptions?.url || '').split('?')[0];
      const intent = await prisma.actionLog.create({ data: { actorId: 'anonymous', actorName: 'authentication', actorRole: 'ANONYMOUS', method: request.method, path, statusCode: 0, targetType: 'authentication' } });
      request.authAuditIntent = intent.id;
    } catch (error) {
      request.log.error({ code: error.code || 'AUDIT_WRITE_FAILED' }, '认证审计不可用');
      return reply.code(503).send({ message: '认证服务暂时不可用' });
    }
  });
  fastify.addHook('onSend', async (request, reply, payload) => {
    if (request.authAuditIntent) {
      try { await prisma.actionLog.update({ where: { id: request.authAuditIntent }, data: { statusCode: reply.statusCode, completedAt: new Date(), afterState: { outcome: reply.statusCode < 400 ? 'success' : 'rejected' } } }); }
      catch (error) { request.log.error({ code: error.code || 'AUDIT_WRITE_FAILED', auditId: request.authAuditIntent }, '认证审计未完成'); }
    }
    return payload;
  });

  // 每分钟限流配置：防爆破必须挂在 per-route 的 config.rateLimit 上，
  // 挂在 register 选项里不会下沉到 plugin 内的路由（@fastify/rate-limit 只读 per-route config）
  const loginRateLimit = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
  const captchaRateLimit = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
  // 续期不是爆破面（拿不到 cookie 就必然 401），限额跟登录共用会让同门店多设备互相挤掉线
  const refreshRateLimit = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };
  const phoneCodeRateLimit = { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } };
  const mockSmsEnabled = () => process.env.NODE_ENV === 'test' && process.env.SMS_LOGIN_PROVIDER === 'mock' && (process.env.SMS_LOGIN_SECRET?.length || 0) >= 32;
  const codeDigest = value => createHmac('sha256', process.env.SMS_LOGIN_SECRET).update(value).digest('hex');
  const phoneField = { type: 'string', pattern: '^1[3-9][0-9]{9}$' };

  fastify.get('/captcha', captchaRateLimit, async (request, reply) => {
    const captcha = svgCaptcha.create({
      size: 4,
      ignoreChars: '0o1i',
      noise: 2,
      color: true,
      background: '#f4f4f4'
    });
    request.session.captcha = captcha.text.toLowerCase();
    reply.type('image/svg+xml');
    return reply.send(captcha.data);
  });
  
  fastify.post('/login', { schema: loginSchema, ...loginRateLimit }, async (request, reply) => {
    const { username, password, captchaText, trustDevice, mode = 'username' } = request.body;
    if (mode === 'username' && process.env.LEGACY_ACCOUNT_LOGIN_ENABLED === 'false') return reply.code(403).send({ message: '请使用手机号登录' });

    const config = await prisma.systemConfig.findUnique({ where: { id: 1 } });
    if (config?.enableLoginCaptcha) {
      if (!captchaText || !request.session.captcha || captchaText.toLowerCase() !== request.session.captcha) {
        request.session.captcha = null;
        return reply.code(400).send({ message: '验证码不正确' });
      }
      request.session.captcha = null;
    }
    const user = await prisma.user.findUnique({ where: mode === 'phone' ? { phone: username } : { username }, include: { staff: true } });
    if (!isConfiguredShopAccount(user)) {
      return reply.code(401).send({ message: '用户名或密码错误' });
    }
    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) {
      return reply.code(401).send({ message: '用户名或密码错误' });
    }
    if (user.role === 'MANAGER') {
      const owner = await prisma.user.findUnique({ where: { username: ownerUsername() } });
      if (owner && await bcrypt.compare(password, owner.password)) {
        return reply.code(403).send({ message: '请由老板为店长设置独立密码' });
      }
    }

    const accessToken = fastify.jwt.sign(
      { id: user.id, username: user.username, role: user.role, credentialVersion: credentialVersion(user) },
      { expiresIn: '1h' }
    );
    
    const refreshTokenValue = randomBytes(64).toString('hex');
    const refreshTokenValidityDays = trustDevice ? 7 : 1; 
    const refreshTokenExpiresAt = new Date(Date.now() + refreshTokenValidityDays * 24 * 60 * 60 * 1000);

    await prisma.$transaction(async tx => {
      await tx.refreshToken.create({
      data: {
        token: hashRefreshToken(refreshTokenValue),
        expiresAt: refreshTokenExpiresAt,
        validityDays: refreshTokenValidityDays,
        userId: user.id,
      },
      });
      await recordAuthChange(tx, user, 'login', { sessionCreated: false }, { sessionCreated: true });
    });

    // refresh token 通过 httpOnly cookie 下发，不放进响应体（JS 读不到，避免 XSS 窃取长期凭证）
    reply.setCookie('refreshToken', refreshTokenValue, refreshCookieOptions(refreshTokenValidityDays * 24 * 60 * 60));

    return { accessToken };
  });
  
  // Test-only mock: real SMS is unavailable until provider integration is reviewed.
  fastify.post('/phone-code', { ...phoneCodeRateLimit, schema: { body: { type: 'object', additionalProperties: false, required: ['phone'], properties: { phone: phoneField } } } }, async (request, reply) => {
    if (!mockSmsEnabled()) return reply.code(503).send({ message: '短信登录暂未启用' });
    const user = await prisma.user.findUnique({ where: { phone: request.body.phone }, include: { staff: true } });
    if (!isConfiguredShopAccount(user)) return { message: '如账号可用，验证码已发送' };
    const phoneHash = codeDigest(`phone:${request.body.phone}`), ipHash = codeDigest(`ip:${request.ip}`);
    const code = String(randomInt(0, 1000000)).padStart(6, '0');
    const result = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM User WHERE id = ${user.id} FOR UPDATE`;
      const now = new Date(), hourAgo = new Date(now.getTime()-3600000), minuteAgo = new Date(now.getTime()-60000);
      const recent = await tx.loginCode.count({ where: { phoneHash, createdAt: { gte: minuteAgo } } });
      const hourly = await tx.loginCode.count({ where: { phoneHash, createdAt: { gte: hourAgo } } });
      if (recent || hourly >= 5) return false;
      await tx.loginCode.updateMany({ where: { userId: user.id, consumedAt: null }, data: { consumedAt: now } });
      await tx.loginCode.create({ data: { userId: user.id, phoneHash, ipHash, codeHash: codeDigest(`code:${request.body.phone}:${code}`), expiresAt: new Date(now.getTime()+300000) } });
      await recordAuthChange(tx, user, 'phone-code', { pendingCodeReplaced: false }, { pendingCodeReplaced: true });
      return true;
    }, { isolationLevel: 'ReadCommitted' });
    if (!result) return reply.code(429).send({ message: '请求过于频繁，请稍后再试' });
    return { message: '测试验证码已生成', testCode: code };
  });

  fastify.post('/phone-login', { ...phoneCodeRateLimit, schema: { body: { type: 'object', additionalProperties: false, required: ['phone', 'code'], properties: { phone: phoneField, code: { type: 'string', pattern: '^[0-9]{6}$' }, trustDevice: { type: 'boolean' } } } } }, async (request, reply) => {
    if (!mockSmsEnabled()) return reply.code(503).send({ message: '短信登录暂未启用' });
    const { phone, code, trustDevice } = request.body;
    const phoneHash = codeDigest(`phone:${phone}`), digest = codeDigest(`code:${phone}:${code}`);
    const user = await prisma.user.findUnique({ where: { phone }, include: { staff: true } });
    if (!isConfiguredShopAccount(user)) return reply.code(401).send({ message: '手机号或验证码无效' });
    const refreshTokenValue = randomBytes(64).toString('hex'), days = trustDevice ? 7 : 1;
    const validUser = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM User WHERE id = ${user.id} FOR UPDATE`;
      const current = await tx.user.findUnique({ where: { id: user.id }, include: { staff: true } });
      if (!isConfiguredShopAccount(current) || current.phone !== phone) return null;
      const latest = await tx.loginCode.findFirst({ where: { phoneHash, userId: user.id }, orderBy: { createdAt: 'desc' } });
      if (!latest) return null;
      await tx.$queryRaw`SELECT id FROM LoginCode WHERE id = ${latest.id} FOR UPDATE`;
      const row = await tx.loginCode.findUnique({ where: { id: latest.id } });
      if (!row || row.consumedAt || row.attempts >= 5 || row.expiresAt <= new Date()) return null;
      const equal = timingSafeEqual(Buffer.from(row.codeHash, 'hex'), Buffer.from(digest, 'hex'));
      await tx.loginCode.update({ where: { id: row.id }, data: equal ? { consumedAt: new Date() } : { attempts: { increment: 1 } } });
      if (!equal) {
        await recordAuthChange(tx, current, 'phone-code-rejected', { attempts: row.attempts }, { attempts: row.attempts + 1 });
        return null;
      }
      await tx.refreshToken.create({ data: { token: hashRefreshToken(refreshTokenValue), expiresAt: new Date(Date.now() + days * 86400000), validityDays: days, userId: current.id } });
      await recordAuthChange(tx, current, 'phone-login', { codeUsed: false }, { codeUsed: true, sessionCreated: true });
      return current;
    }, { isolationLevel: 'ReadCommitted' });
    if (!validUser) return reply.code(401).send({ message: '手机号或验证码无效' });
    const accessToken = fastify.jwt.sign({ id: validUser.id, username: validUser.username, role: validUser.role, credentialVersion: credentialVersion(validUser) }, { expiresIn: '1h' });
    reply.setCookie('refreshToken', refreshTokenValue, refreshCookieOptions(days * 86400));
    return { accessToken };
  });

  fastify.post('/refresh', { schema: refreshSchema, ...refreshRateLimit }, async (request, reply) => {
    // 优先从 httpOnly cookie 读取，body 仅兼容旧客户端
    const refreshToken = request.cookies?.refreshToken || request.body?.refreshToken;
    if (!refreshToken) {
      return reply.code(401).send({ message: '刷新令牌缺失，请重新登录' });
    }

    const storedToken = await prisma.refreshToken.findUnique({
      where: { token: hashRefreshToken(refreshToken) },
      include: { user: { include: { staff: true } } }
    });

    if (!storedToken || storedToken.expiresAt < new Date() || !isConfiguredShopAccount(storedToken.user)
      || (storedToken.user.role === 'MANAGER' && process.env.ADMIN_PASSWORD
        && await bcrypt.compare(process.env.ADMIN_PASSWORD, storedToken.user.password))) {
      if (storedToken) {
        await prisma.$transaction(async tx => { await tx.refreshToken.delete({ where: { id: storedToken.id }}); await recordAuthChange(tx, storedToken.user, 'expired-session', { active: true }, { active: false }); });
      }
      reply.clearCookie('refreshToken', refreshCookieOptions());
      return reply.code(401).send({ message: '刷新令牌无效或已过期' });
    }

    // 滑动续期：每次续期把有效期顺延回完整时长，持续使用就不会因固定期限到点被踢
    const validitySeconds = storedToken.validityDays * 24 * 60 * 60;
    await prisma.$transaction(async tx => {
      await tx.refreshToken.update({
      where: { id: storedToken.id },
      data: { expiresAt: new Date(Date.now() + validitySeconds * 1000) },
      });
      await recordAuthChange(tx, storedToken.user, 'refresh', { renewed: false }, { renewed: true });
    });
    reply.setCookie('refreshToken', refreshToken, refreshCookieOptions(validitySeconds));

    const user = storedToken.user;
    const newAccessToken = fastify.jwt.sign(
      { id: user.id, username: user.username, role: user.role, credentialVersion: credentialVersion(user) },
      { expiresIn: '1h' }
    );

    return { accessToken: newAccessToken };
  });

  fastify.post('/logout', { schema: logoutSchema }, async (request, reply) => {
    const refreshToken = request.cookies?.refreshToken || request.body?.refreshToken;
    if (refreshToken) {
      await prisma.$transaction(async tx => {
        const stored = await tx.refreshToken.findUnique({ where: { token: hashRefreshToken(refreshToken) }, include: { user: true } });
        await tx.refreshToken.deleteMany({ where: { token: hashRefreshToken(refreshToken) } });
        await recordAuthChange(tx, stored?.user, 'logout', { sessionPresent: Boolean(stored) }, { sessionPresent: false });
      });
    }
    reply.clearCookie('refreshToken', refreshCookieOptions());
    return { message: '登出成功' };
  });
}
