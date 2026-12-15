import prisma from '../db/prisma.js';
import { createWechatMock } from '../services/wechatMock.js';

// Never register this plugin outside explicitly enabled local test mode.
export default async function wechatMockRoutes(fastify) {
  if (process.env.NODE_ENV !== 'test' || process.env.WECHAT_MOCK_ENABLED !== 'true') throw new Error('WeChat mock routes require explicit test mode');
  const mock = createWechatMock(prisma);
  fastify.addHook('onRequest', fastify.authenticate);
  fastify.addHook('onRequest', fastify.hasRole('ADMIN'));
  const route = (method, path, action) => fastify[method](path, async (request, reply) => {
    try { return await action(request); }
    catch (error) { if (error.statusCode) return reply.code(error.statusCode).send({ message: error.message }); throw error; }
  });
  route('post', '/tickets', req => mock.issueTicket(req.body || {}));
  route('post', '/bindings', req => mock.bind(req.body || {}));
  route('delete', '/bindings/:memberId', req => mock.unbind(req.params.memberId));
  route('post', '/grants', req => mock.authorize(req.body || {}));
  route('post', '/deliveries', req => mock.send(req.body || {}));
}
