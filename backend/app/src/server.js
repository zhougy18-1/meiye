// backend/app/src/server.js

// dotenv 必须用副作用 import：ESM 下所有 import 先于模块体执行，
// 若用 dotenv.config() 则 db/prisma.js 读 DATABASE_URL 时尚未加载
import 'dotenv/config';

import Fastify from 'fastify';
import fastifyJwt from '@fastify/jwt';
import fastifyCors from '@fastify/cors';
import fastifyHelmet from '@fastify/helmet';
import fastifyRateLimit from '@fastify/rate-limit';
import fastifyCookie from '@fastify/cookie';
import fastifySession from '@fastify/session';

// 路由文件
import authRoutes from './routes/auth.js';
import memberRoutes from './routes/members.js';
import serviceRoutes from './routes/services.js';
import cardTypeRoutes from './routes/cardTypes.js';
import transactionRoutes from './routes/transactions.js';
import staffRoutes from './routes/staff.js';
import appointmentRoutes from './routes/appointments.js';
import reportRoutes from './routes/reports.js';
import userRoutes from './routes/users.js';
import configRoutes from './routes/configs.js';
import cardRoutes from './routes/cards.js';
import voidLogRoutes from './routes/voidLogs.js';
import bookingRoutes from './routes/booking.js';
import packagesRoutes from './routes/packages.js';
import outreachRoutes from './routes/outreach.js';
import memberInactivityRoutes from './routes/memberInactivity.js';
import smsNotificationRoutes from './routes/smsNotifications.js';
import memberMigrationRoutes from './routes/memberMigrations.js';
import salaryRoutes from './routes/salaries.js';
import wechatMockRoutes from './routes/wechatMock.js';
import { drainMockOutbox } from './services/wechatMockOutbox.js';
import tokenCleaner from './utils/tokenCleaner.js';
import smsDispatcher from './utils/smsDispatcher.js';
import prisma from './db/prisma.js';
import { credentialVersion, isConfiguredShopAccount } from './utils/shopIdentity.js';
import { enforceShopAccess, maskManagerPayload } from './utils/shopAccess.js';
import { beginActionAudit, finishActionAudit } from './services/actionAudit.js';
import { logRequest } from './utils/logRequest.js';

// Fastify 5.12 起数字跳数一律按不信任处理（校验不了直连的对端），填数字等于没开：
// 生产环境拿不到 https 协议，Secure 的 session cookie 不下发，登录不了。宁可启动时报错
if (/^\d+$/.test(process.env.TRUST_PROXY || '')) {
  throw new Error('TRUST_PROXY no longer accepts a hop count; list the proxy addresses instead, e.g. TRUST_PROXY=loopback,uniquelocal');
}

const fastify = Fastify({
  logger: {
    level: process.env.LOG_LEVEL || 'info',
    serializers: { req: logRequest },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-csrf-token"]',
        'res.headers["set-cookie"]',
        '*.password',
        'apiKey', '*.apiKey', 'req.body.apiKey', 'sealedKey', '*.sealedKey',
        '*.token',
        '*.refreshToken',
        '*.accessToken',
        '*.JWT_SECRET',
        '*.SESSION_SECRET',
      ],
      censor: '[REDACTED]',
    },
  },
  // 直连时为 false（用真实连接 IP，避免伪造 X-Forwarded-For 绕过限流）；
  // 在反代后面时填反代的地址或网段（逗号分隔，支持 loopback、uniquelocal 这类名字），
  // 只信任这些地址带来的 X-Forwarded-*。true 会信任任何来源，客户端能自己伪造 IP
  trustProxy: process.env.TRUST_PROXY === 'true' ? true : (process.env.TRUST_PROXY || false)
});

// CORS配置 - 基于环境变量
const corsOrigins = process.env.CORS_ORIGIN 
  ? process.env.CORS_ORIGIN.split(',').map(origin => origin.trim())
  : ['http://localhost:5173', 'http://localhost:4173'];

fastify.register(fastifyCors, { 
  origin: (origin, cb) => {
    // 开发环境允许无origin的请求（如Postman）
    if (process.env.NODE_ENV === 'development' && !origin) {
      cb(null, true);
      return;
    }
    
    // 检查origin是否在白名单中
    if (!origin || corsOrigins.includes(origin)) {
      cb(null, true);
    } else {
      const error = new Error('Not allowed by CORS');
      error.code = 'CORS_ORIGIN_DENIED';
      error.statusCode = 403;
      cb(error);
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Timezone']
});

// 安全头配置
fastify.register(fastifyHelmet, {
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'https:'],
      connectSrc: ["'self'"],
      fontSrc: ["'self'", 'https:', 'data:'],
      objectSrc: ["'none'"],
      mediaSrc: ["'self'"],
      frameSrc: ["'none'"],
    },
  },
  crossOriginEmbedderPolicy: false, // 根据需要调整
});
fastify.register(fastifyCookie);

// 时区策略：后端始终返回 ISO（UTC）字符串，由前端在显示时按用户时区格式化。
// 日期由前端格式化；M1 的 onSend 仅对店长响应中的手机号字段做脱敏。

// Session配置 - 基于环境的安全设置
const isProduction = process.env.NODE_ENV === 'production';
const secureCookie = process.env.SECURE_COOKIE === 'true' || isProduction;

fastify.register(fastifySession, {
  secret: process.env.SESSION_SECRET,
  cookieName: 'sessionId',
  cookie: { 
    secure: secureCookie, // 生产环境必须为true
    httpOnly: true, // 防止XSS攻击
    sameSite: isProduction ? 'strict' : 'lax', // CSRF防护
    maxAge: 1000 * 60 * 60 * 24, // 24小时
    domain: process.env.COOKIE_DOMAIN || undefined, // 可选：设置cookie域
    path: '/'
  },
  saveUninitialized: false,
  rolling: true // 活动时自动续期
});

fastify.register(fastifyJwt, { secret: process.env.JWT_SECRET });

// 全局速率限制 - 合理化设置
fastify.register(fastifyRateLimit, {
  global: true,
  // 按客户端 IP 计数，同一门店多设备共用出口 IP 时会共享额度，调大靠 RATE_LIMIT_MAX
  max: parseInt(process.env.RATE_LIMIT_MAX || '200', 10),
  timeWindow: process.env.RATE_LIMIT_WINDOW || '1 minute',
  skipSuccessfulRequests: false,
  skipFailedRequests: false,
  addHeaders: {
    'x-ratelimit-limit': true,
    'x-ratelimit-remaining': true,
    'x-ratelimit-reset': true,
    'retry-after': true
  }
});

// --- 认证装饰器 ---
fastify.decorate("authenticate", async function(request, reply) {
  try {
    const tokenUser = await request.jwtVerify();
    const currentUser = await prisma.user.findUnique({ where: { id: tokenUser.id } });
    if (!isConfiguredShopAccount(currentUser)
      || tokenUser.username !== currentUser.username
      || tokenUser.role !== currentUser.role
      || tokenUser.credentialVersion !== credentialVersion(currentUser)) {
      return reply.code(401).send({ message: '会话已失效，请重新登录。' });
    }
    if (currentUser.staffId) {
      const staff = await prisma.staff.findUnique({ where: { id: currentUser.staffId }, select: { status: true } });
      if (!staff || staff.status !== 'ACTIVE') return reply.code(401).send({ message: '员工账号已停用' });
    }
    request.user = { id: currentUser.id, username: currentUser.username, role: currentUser.role, staffId: currentUser.staffId };
    return true;
  } catch (err) {
    return reply.code(401).send({ message: '认证失败：令牌无效或已过期，请重新登录。' });
  }
});

// Apply the two-account boundary to every private API, including legacy routes
// whose plugin options previously failed to install authentication hooks.
fastify.addHook('onRequest', async (request, reply) => {
  return enforceShopAccess(request, reply, fastify.authenticate);
});

fastify.addHook('onSend', async (request, reply, payload) => {
  return maskManagerPayload(request.user?.role, payload, request.url, request.method);
});

// Persist an intent before running a mutation. If completion recording fails,
// the durable pending record remains available for investigation.
fastify.addHook('preHandler', async (request, reply) => {
  try {
    request.actionAudit = await beginActionAudit(prisma, request);
  } catch (error) {
    request.log.error({ err: error }, '操作日志初始化失败，拒绝执行');
    return reply.code(503).send({ message: '操作日志不可用，请稍后重试' });
  }
});
fastify.addHook('onSend', async (request, reply, payload) => {
  try {
    // Authenticated requests rejected before preHandler did not mutate data,
    // but should still leave a record of the denied operation.
    if (!request.actionAudit && reply.statusCode >= 400) request.actionAudit = await beginActionAudit(prisma, request);
    await finishActionAudit(prisma, request.actionAudit, reply, payload);
  }
  catch (error) { request.log.error({ err: error, auditId: request.actionAudit?.id }, '操作日志未完成，请核查'); }
  return payload;
});

// --- RBAC 角色权限校验装饰器 ---
fastify.decorate("hasRole", (requiredRoles) => {
  return async function(request, reply) {
    const rolesToCheck = Array.isArray(requiredRoles) ? requiredRoles : [requiredRoles];
    if (!request.user || !rolesToCheck.includes(request.user.role)) {
      return reply.code(403).send({ message: '权限不足，禁止访问此资源。' });
    }
  }
});

fastify.get('/api/audit-logs', { onRequest: [fastify.authenticate, fastify.hasRole('ADMIN')], schema: { querystring: { type: 'object', properties: { take: { type: 'integer', minimum: 1, maximum: 200, default: 100 } }, additionalProperties: false } } }, async request => {
  return prisma.actionLog.findMany({ orderBy: { occurredAt: 'desc' }, take: request.query.take || 100 });
});

// --- 全局错误处理器 ---
fastify.setErrorHandler(function (error, request, reply) {
  if (error.code === 'CORS_ORIGIN_DENIED') request.log.warn({ code: error.code }, error.message);
  else request.log.error(error);
  // 业务级错误：原子扣减失败（卡余额不足）
  if (error.message === 'INSUFFICIENT_BALANCE') {
    return reply.code(400).send({ message: '卡片余额不足，请刷新后重试' });
  }
  if (error.code && error.code.startsWith('P')) {
    switch (error.code) {
      case 'P2002': {
        if (error.meta && Array.isArray(error.meta.target)) {
          const fields = error.meta.target.join(', ');
          return reply.status(409).send({ message: `操作失败：字段 [${fields}] 的值已存在，不能重复。` });
        }
        return reply.status(409).send({ message: '操作失败：您提交的数据与现有记录冲突。' });
      }
      case 'P2025': {
        const message = error.meta?.cause || '操作失败：一个或多个必需的关联记录不存在。';
        return reply.status(404).send({ message });
      }
      default: {
        return reply.status(500).send({ message: `数据库操作失败，错误码: ${error.code}。请联系管理员。` });
      }
    }
  }
  if (error.validation) {
    return reply.status(400).send({ message: '请求参数无效', errors: error.validation });
  }
  if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
    return reply.code(401).send({ message: '认证失败或已过期，请重新登录。' });
  }
  // 限流（429）、请求体过大（413）等带客户端状态码的错误，按原状态码返回，
  // 否则会被下面的 500 兜底覆盖（曾导致登录限流触发后返回 500 而非 429）
  if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
    return reply.status(error.statusCode).send({ message: error.message });
  }
  const errorMessage = error.message || '服务器内部发生未知错误';
  return reply.status(500).send({ message: errorMessage });
});

// --- 权限配置 ---
const generalAccess = { onRequest: [fastify.authenticate] };
const managerAndAdminAccess = { onRequest: [fastify.authenticate, fastify.hasRole(['ADMIN', 'MANAGER'])] };
const adminOnlyAccess = { onRequest: [fastify.authenticate, fastify.hasRole('ADMIN')] };

// --- 路由注册 (最终版RBAC权限) ---
// 部署探活只返回最小状态，不暴露数据库、版本或密钥信息。
fastify.get('/api/health', async (request, reply) => {
  try {
    await prisma.$queryRawUnsafe('SELECT 1');
    return { status: 'ok' };
  } catch (error) {
    request.log.error({ err: error }, 'health check failed');
    return reply.code(503).send({ status: 'unavailable' });
  }
});

// 认证路由 - 防暴力破解限流在 auth.js 内 per-route 配置
// （register 选项里的 config.rateLimit 不会下沉到 plugin 内的路由，必须挂在每个路由上）
fastify.register(authRoutes, { prefix: '/api/auth' });

if (process.env.NODE_ENV === 'test' && process.env.WECHAT_MOCK_ENABLED === 'true') {
  const dbUrl = new URL(process.env.DATABASE_URL || '');
  if (!['127.0.0.1', 'localhost'].includes(dbUrl.hostname) || !/(?:^|[_-])test(?:$|[_-])/i.test(dbUrl.pathname)) {
    throw new Error('微信模拟仅允许连接本机隔离测试库');
  }
  fastify.register(wechatMockRoutes, { prefix: '/api/test/wechat' });
  let timer, inFlight;
  const drain = () => {
    if (!inFlight) inFlight = drainMockOutbox(prisma, fastify.log).catch(error => fastify.log.error({ err: error }, '模拟通知队列扫描失败')).finally(() => { inFlight = null; });
    return inFlight;
  };
  fastify.addHook('onReady', async () => {
    await drain();
    timer = setInterval(drain, 2000);
    timer.unref();
  });
  fastify.addHook('onClose', async () => { clearInterval(timer); if (inFlight) await inFlight; });
}

// 基础访问权限
fastify.register(memberRoutes, { prefix: '/api/members', ...generalAccess });
fastify.register(transactionRoutes, { prefix: '/api/transactions', ...generalAccess });
fastify.register(appointmentRoutes, { prefix: '/api/appointments', ...generalAccess });
fastify.register(cardRoutes, { prefix: '/api/cards', ...generalAccess });
fastify.register(userRoutes, { prefix: '/api/users', ...generalAccess });

// 具有内部精细化权限的路由
fastify.register(staffRoutes, { prefix: '/api/staff' });
fastify.register(cardTypeRoutes, { prefix: '/api/card-types' });

// 高级权限
fastify.register(reportRoutes, { prefix: '/api/reports', ...managerAndAdminAccess });
fastify.register(serviceRoutes, { prefix: '/api/services', ...adminOnlyAccess });

// 配置路由 - GET 公开访问（登录页需要），PATCH 需要管理员权限（在路由内部控制）
fastify.register(configRoutes, { prefix: '/api/configs' });

// 撤销日志路由 - 需要 MANAGER/ADMIN 权限（在路由内部控制）
fastify.register(voidLogRoutes, { prefix: '/api/void-logs' });

// 公开预约路由 - 无需认证，通过访问码验证
fastify.register(bookingRoutes, { prefix: '/api/public/booking' });

// 次卡/套餐独立台账。路由内部执行鉴权，购买收入不会重复写入原收银流水。
fastify.register(packagesRoutes, { prefix: '/api/packages' });
fastify.register(outreachRoutes, { prefix: '/api/ai' });
fastify.register(memberInactivityRoutes, { prefix: '/api/packages' });

// 短信发送台账和失败重试，仅店长/管理员可查看。
fastify.register(smsNotificationRoutes, { prefix: '/api/sms-notifications' });
fastify.register(memberMigrationRoutes, { prefix: '/api/member-migrations' });
fastify.register(salaryRoutes, { prefix: '/api/salaries' });

// 启动服务
const start = async () => {
  try {
    // 环境变量检查
    console.log('=== 环境变量检查 ===');
    console.log('NODE_ENV:', process.env.NODE_ENV || 'undefined');
    console.log('DATABASE_URL:', process.env.DATABASE_URL ? '已设置' : '未设置');
    console.log('JWT_SECRET:', process.env.JWT_SECRET ? '已设置' : '未设置');
    console.log('SESSION_SECRET:', process.env.SESSION_SECRET ? '已设置' : '未设置');
    
    if (!process.env.JWT_SECRET) {
      fastify.log.error('致命错误: 环境变量 JWT_SECRET 未定义!');
      process.exit(1);
    }
    if (!process.env.SESSION_SECRET) {
      fastify.log.error('致命错误: 环境变量 SESSION_SECRET 未定义!');
      process.exit(1);
    }
    if (!process.env.DATABASE_URL) {
      fastify.log.error('致命错误: 环境变量 DATABASE_URL 未定义!');
      process.exit(1);
    }
    
    console.log('=== 启动 Fastify 服务器 ===');
    const port = Number.parseInt(process.env.PORT || '3000', 10);
    const host = process.env.HOST || '0.0.0.0';
    await fastify.listen({ port, host });
    console.log(`✅ 服务器启动成功: http://${host}:${port}`);
    
    // 启动token清理器
    tokenCleaner.start();
    console.log('✅ Token清理器启动成功');
    smsDispatcher.start();
    console.log('✅ 短信发送队列启动成功');
  } catch (err) {
    console.error('❌ 服务器启动失败:');
    console.error(err);
    fastify.log.error(err);
    process.exit(1);
  }
};
start();

// 停容器时 Docker 发 SIGTERM，Node 默认直接退出，正在处理的请求会被截断。
// prisma.js 的 beforeExit 在 process.exit 时不触发，这里自己断开连接
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, async () => {
    tokenCleaner.stop();
    smsDispatcher.stop();
    await fastify.close();
    await prisma.$disconnect();
    process.exit(0);
  });
}
