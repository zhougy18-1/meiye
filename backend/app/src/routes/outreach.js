import { queue, setPolicy, readPolicy } from '../services/outreachPolicy.js';
import { outreachContext, outreachWorkbench } from '../services/outreachContext.js';
import { aiRuntime, SettingsError } from '../services/aiSettings.js';
import { MODEL } from '../services/outreachWriter.js';
import { copyAction, generateCopy, updatePreference, usageSummary } from '../services/outreach.js';

const id = { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,191}$' };
const object = (properties, required = Object.keys(properties)) =>
  ({ type: 'object', properties, required, additionalProperties: false });
const callParams = object({ id });
const preferences = object({
  action: { enum: ['ALLOW','ALLOW_FIRST','ALLOW_LIMITED','STOP_LIMITED','STOP','PAUSE','REPLY'] }, revision: { type: 'integer', minimum: 0 },
  source: { enum: ['IN_STORE','WECHAT','DIRECT','STAFF_RELAY'] },
  noticeVersion: {enum:['wechat-v2','wechat-first-v1','wechat-limited-v1']},
  visitCheck:{type:'string',pattern:'^[a-f0-9]{64}$'},
  consentCheck:{type:'string',pattern:'^[a-f0-9]{64}$'},
  consentedAt:{type:'string',format:'date-time'},
  evidenceRef: { type: 'string', pattern: '^[A-Za-z0-9_-]{3,64}$' }
}, ['action','revision']);
const draft = object({
  memberId: id, serviceId: id, tone: { enum: ['natural','brief'] },
  snapshot: { type: 'string', pattern: '^[a-f0-9]{64}$' },
  requestKey: { type: 'string', pattern: '^[a-zA-Z0-9_-]{16,64}$' }
}, ['memberId','tone','snapshot','requestKey']);
const check = object({ serviceId: id, uses: { type: 'boolean' }, staff: { type: 'boolean' } }, ['uses','staff']);
const event = object({ action: { enum: ['COPIED','DISMISS','SENT_MANUALLY','RECONCILE_SENT'] },
  reason:{enum:['COPY_FAILED','CHECKED_UNSENT']} },['action']);

export default async function outreachRoutes(app, options) {
  const db = options.db || (await import('../db/prisma.js')).default;
  const runtime=aiRuntime(options.runtime);
  const getPlan=options.writer===undefined ? runtime.plan :
    async ()=>options.writer && {writer:options.writer,model:MODEL,reserve:1000};
  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!request.user && await app.authenticate(request, reply) !== true) return;
    if (!request.user?.id) return reply.code(401).send({message:'需要登录'});
    if (!['ADMIN','MANAGER'].includes(request.user.role)) return reply.code(403).send({ message: '无回访权限' });
  });
  // Reject extra keys before Fastify's default validator can silently discard them.
  app.addHook('preValidation', async (request, reply) => {
    const schema = request.routeOptions.schema?.body;
    if (Object.keys(request.query || {}).length ||
      (schema && Object.keys(request.body || {}).some(k => !Object.hasOwn(schema.properties,k))))
      return reply.code(400).send({ message: '存在不支持的字段' });
  });
  app.setErrorHandler((error, request, reply) => {
    if (error.validation) return reply.code(400).send({ message: '回访参数不正确' });
    if (error.statusCode >= 400 && error.statusCode < 500)
      return reply.code(error.statusCode).send({ message: error.message });
    if (['P2034','P2002'].includes(error.code))
      return reply.code(409).send({ message: '操作冲突，请刷新核对，切勿重复生成' });
    request.log.error({ code: error.code || 'OUTREACH_FAILURE' }, '回访操作未完成');
    return reply.code(503).send({ message: '回访操作未完成，请核对状态。拒收请先线下登记并停止联系' });
  });
  app.register(async settings=>{
    settings.addHook('onRequest',async (req,reply)=>{
      if(req.user.role!=='ADMIN') return reply.code(403).send({message:'仅老板可管理 AI 设置'});
    });
    // Never echo parser diagnostics, invalid input or upstream response bodies.
    settings.setErrorHandler((error,req,reply)=>{
      if (error instanceof SettingsError) return reply.code(error.statusCode).send({message:error.message});
      if (error.statusCode>=400 && error.statusCode<500)
        return reply.code(error.statusCode).send({message:'请求无效或操作过于频繁'});
      return reply.code(503).send({message:'AI 设置操作未完成，请刷新核对'});
    });
    settings.get('/settings',()=>db.$transaction(async tx=>({
      ...await runtime.read(tx),usage:await usageSummary(tx)
    })));
    settings.put('/settings',{bodyLimit:4096},req=>runtime.save(db,req));
    settings.post('/settings/test',{bodyLimit:256,config:{rateLimit:{max:5,timeWindow:'1 minute'}}},
      req=>runtime.test(db,req.body));
  });
  app.get('/workbench', request => db.$transaction(tx=>outreachWorkbench(tx,request.user,new Date())));
  app.get('/outreach/:memberId', { schema: { params: object({ memberId: id }) } },
    request => outreachContext(db, request.params.memberId, request.user, new Date()));
  app.patch('/outreach/:memberId', { schema: { params: object({ memberId: id }), body: preferences } },
    request => updatePreference(db, request));
  app.post('/copy', { schema: { body: draft } }, request => generateCopy(db, request, getPlan));
  app.post('/copy/:id/check', { schema: { params: callParams, body: check } },
    request => copyAction(db, request, 'CHECK'));
  app.post('/copy/:id/event', { schema: { params: callParams, body: event } },
    request => copyAction(db, request, request.body.action));
  app.get('/pending', request => queue(db,request.user));
  app.patch('/policy', {schema:{body:object({enabled:{type:'boolean'},modelEnabled:{type:'boolean'},
    revision:{type:'integer',minimum:0}})}}, request=>setPolicy(db,request,getPlan));
  app.get('/usage', async (request, reply) => {
    if (request.user.role !== 'ADMIN') return reply.code(403).send({ message: '仅老板可查看用量' });
    const policy=await readPolicy(db);
    const configured=!!(await getPlan(db));
    return { ...await usageSummary(db), enabled: configured && policy.enabled && policy.modelEnabled,
      configured,policy };
  });
}
