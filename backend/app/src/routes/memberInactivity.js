import { queryMemberInactivity } from '../services/memberInactivity.js';

export default async function memberInactivityRoutes(fastify, opts) {
  const db = opts.db || (await import('../db/prisma.js')).default;
  fastify.addHook('onRequest', fastify.authenticate);
  fastify.addHook('preHandler', async (request, reply) => {
    if (!['ADMIN', 'MANAGER'].includes(request.user?.role)) return reply.code(403).send({ message: '仅老板或店长可查看久未到店排行' });
  });
  fastify.get('/inactivity', { schema: { querystring: { type: 'object', additionalProperties: false, properties: {
    search: { type: 'string', maxLength: 100 }, balance: { type: 'string', enum: ['all', 'with', 'without'], default: 'all' },
    tier: { type: 'string', enum: ['all', 'normal', 'attention', 'followup', 'risk', 'unknown'], default: 'all' },
    page: { type: 'integer', minimum: 1, maximum: 100000, default: 1 }, pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
  } } } }, request => queryMemberInactivity(db, request.query));
  fastify.get('/inactivity/:id', { schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 191, minLength: 1, pattern: '^[a-zA-Z0-9_-]+$' } } } } }, async (request, reply) => {
    const member = await db.member.findFirst({ where: { id: request.params.id, status: { not: 'DELETED' } }, select: { id: true, name: true, phone: true, status: true } });
    if (!member) return reply.code(404).send({ message: '会员不存在或已注销' });
    reply.header('Cache-Control', 'no-store');
    return member;
  });
}
