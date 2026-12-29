import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import db from '../../src/db/prisma.js';
import transactionRoutes from '../../src/routes/transactions.js';
import { createPackageService } from '../../src/services/packages.js';
import memberRoutes from '../../src/routes/members.js';
import outreachRoutes from '../../src/routes/outreach.js';
import { enforceShopAccess } from '../../src/utils/shopAccess.js';
import { fallback } from '../../src/services/outreachWriter.js';
import { DAY } from '../../src/services/outreachContext.js';

const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.pathname,'/m77_ai_test');
assert.equal(process.env.NODE_ENV,'test');
assert.equal(process.env.M77_AI_ENABLED,'false');
const app = Fastify();
const prefix = 'fixture-' + randomUUID().slice(0,8);
const memberId = prefix + '-member', serviceId = prefix + '-service', planId = prefix + '-plan';
const past = days => new Date(Date.now()-days*DAY);
const find = () => db.aiCall.findMany({ where: { actorId: { startsWith: prefix } } });
let calls, mode;
const actor = role => prefix + role;
const api = async (method, path, payload, role = 'ADMIN') => {
  const res = await app.inject({ method, url: '/api/ai'+path, headers: { 'x-test-role': role }, payload });
  return { status: res.statusCode, body: res.json(), cache: res.headers['cache-control'] };
};
const read = () => api('GET','/outreach/'+memberId);
const consent = (action='ALLOW',revision=0,role='ADMIN') => api('PATCH','/outreach/'+memberId,
  { action, revision, ...(action === 'ALLOW' && { evidenceRef:'demo-agree', source:'IN_STORE' }) },role);
const draft = async (data={}, role='ADMIN') => api('POST','/copy',{
  memberId, requestKey: randomUUID(), tone: 'natural', snapshot: (await read()).body.snapshot,
  serviceId, ...data },role);
const check = (id, role='ADMIN', extra={}) => api('POST','/copy/'+id+'/check',{ serviceId, staff:false, uses:true,...extra },role);
const event = (id,action,role='ADMIN') => api('POST','/copy/'+id+'/event',{ action },role);
const ok = r => { assert.equal(r.status,200,JSON.stringify(r.body)); return r.body; };
async function clear() {
  await db.actionLog.deleteMany({where:{actorId:{startsWith:prefix}}});
  await db.aiCall.deleteMany({where:{actorId:{startsWith:prefix}}});
  await db.checkoutRequest.deleteMany({where:{actorId:{startsWith:prefix}}});
  await db.transaction.deleteMany({where:{memberId}});
  await db.appointment.deleteMany({where:{memberId}});
  await db.packageUsage.deleteMany({where:{holdingId:prefix}});
  await db.packageHolding.deleteMany({where:{id:prefix}});
  await db.packagePlan.deleteMany({where:{id:planId}});
  await db.staff.deleteMany({where:{id:prefix}});
  await db.service.deleteMany({where:{id:serviceId}});
  await db.member.deleteMany({where:{id:memberId}});
}
before(async () => {
  app.decorate('authenticate', async (req,reply) => {
    const role = req.headers['x-test-role'];
    if (role === 'ANON') return reply.code(401).send({message:'未登录'});
    req.user = { id:actor(role), role, username: '虚构操作员' };
    return true;
  });
  app.addHook('onRequest', (req,reply) => enforceShopAccess(req,reply,app.authenticate));
  app.decorate('hasRole',roles=>async(req,reply)=>{
    if (![roles].flat().includes(req.user.role)) return reply.code(403).send({message:'无权限'});
  });
  app.register(transactionRoutes,{prefix:'/api/transactions'});
  app.register(memberRoutes,{prefix:'/api/members'});
  app.register(outreachRoutes,{prefix:'/api/ai', db, writer:async tone=>{
    calls.push(tone);
    if (typeof mode === 'function') await mode();
    if(mode === 'timeout') throw new Error('do not log');
    if(mode === 'review') return {state:'FAILED',errorCode:'REVIEW'};
    return { state:'SUCCEEDED',template:fallback[tone], inputTokens:100,outputTokens:60,costMicros:68 };
  }});
  await app.ready();
});
beforeEach(async()=>{
  calls=[];mode='ok';
  await clear();
  await db.member.create({data:{id:memberId,name:'虚构会员',notes:'不得外传',phone:'00000000001',registrationDate:past(200)}});
  await db.service.create({data:{id:serviceId,name:'水润补水护理',standardPrice:20}});
  await db.packagePlan.create({data:{id:planId,serviceId,name:prefix,totalUses:12,price:100,createdBy:prefix}});
  await db.packageHolding.create({data:{id:prefix,memberId,planId,serviceIdSnapshot:serviceId,serviceNameSnapshot:'水润补水护理',planActiveSnapshot:true,
    planName:'不可用作项目名',status:'ACTIVE',remainingUses:5,totalUses:12,paidAmount:100,paymentMethod:'CASH',createdBy:prefix,createdByName:'虚构',requestKey:prefix}});
  for(const n of [80,60,38]){
    await db.packageUsage.create({data:{holdingId:prefix,requestKey:prefix+n,usedBy:prefix,usedByName:'虚构',staffName:'小美',usedAt:past(n),quantity:2}});
  }
});
after(async()=>{await app.close();await clear();await db.$disconnect()});

test('橙档识别、默认拒绝、老板凭证授权、回访到回复的完整路径',async()=>{
  const first=await read();
  assert.equal(first.cache,'no-store');
  assert.equal(first.body.eligible,false);
  assert.equal((await draft()).status,409);
  assert.equal(calls.length,0);
  ok(await consent());
  const ctx=ok(await read());
  assert.equal(ctx.average,21);
  assert.equal(ctx.defaultServiceId,serviceId);
  assert.equal(ctx.frequent,'水润补水护理');
  assert.equal(ctx.options[0].staff,'小美');
  assert.doesNotMatch(JSON.stringify(ctx),/00000000001|不得外传|demo-agree/);
  const copy=ok(await draft({},'MANAGER'));
  assert.match(copy.body,/水润补水护理/);
  assert.deepEqual(calls,['natural']);
  assert.equal((await check(copy.id)).status,403);
  ok(await check(copy.id,'MANAGER'));
  ok(await event(copy.id,'COPIED','MANAGER'));
  assert.equal((await read()).body.lastSentAt,null);
  assert.equal((await draft()).status,409);
  ok(await event(copy.id,'SENT_MANUALLY','MANAGER'));
  ok(await event(copy.id,'SENT_MANUALLY','MANAGER'));
  assert.match(ok(await read()).reason,/14 天/);
  assert.equal((await db.memberOutreach.findUnique({where:{memberId}})).silentCount,1);
  ok(await consent('REPLY',2,'MANAGER'));
  assert.ok(ok(await read()).lastReplyAt);
  assert.doesNotMatch(JSON.stringify(await find()),/小美|水润补水|虚构会员|不得外传/);
});
test('权限、拒收优先、拒绝越权及额外字段',async()=>{
  for(const [role,status] of [['ANON',401],['CASHIER',403],['STYLIST',403]]){
    assert.equal((await api('GET','/outreach/'+memberId,undefined,role)).status,status);
    assert.equal((await draft({},role)).status,status);
  }
  assert.equal((await api('GET','/usage',undefined,'MANAGER')).status,403);
  assert.equal((await consent('ALLOW',0,'MANAGER')).status,403);
  assert.equal((await draft({notes:'额外内容'})).status,400);
  ok(await consent());const copy=ok(await draft());
  ok(await consent('STOP',0,'MANAGER'));
  assert.equal((await check(copy.id)).status,409);
  assert.equal((await consent('ALLOW',1)).status,409);
  assert.equal(ok(await read()).consent,'OPTED_OUT');
  assert.equal((await draft()).status,409);
  assert.equal(calls.length,1);
});
test('相同请求号最多一次外调，同号异参拒绝，未发不计联系',async()=>{
  ok(await consent());const requestKey=randomUUID();
  const c=ok(await draft({requestKey}));
  const replay=ok(await draft({requestKey}));
  assert.ok(replay.replay);assert.equal(c.id,replay.id);
  assert.equal((await draft({requestKey,tone:'brief'})).status,409);
  assert.equal(calls.length,1);
  assert.equal((await event(c.id,'SENT_MANUALLY')).status,409);
  ok(await check(c.id));ok(await event(c.id,'DISMISS'));
  assert.equal(ok(await read()).eligible,true);
});
test('其他员工的待复制草稿被互斥，会员新预约阻止复制及生成',async()=>{
  ok(await consent());
  const c=ok(await draft()),d=ok(await draft({},'MANAGER'));
  ok(await check(c.id));
  assert.equal((await check(d.id,'MANAGER')).status,409);
  ok(await event(c.id,'DISMISS'));
  await db.appointment.create({data:{id:prefix,memberId,customerName:'虚构',customerPhone:'00000000001',appointmentTime:past(-1),status:'CONFIRMED'}});
  assert.equal((await check(d.id,'MANAGER')).status,409);
  assert.equal((await draft()).status,409);assert.equal(calls.length,2);
});
test('持卡变化导致旧稿失效、无余次不能加权益提示、拒绝伪造项目',async()=>{
  ok(await consent());
  const c=ok(await draft());
  await db.packageHolding.update({where:{id:prefix},data:{remainingUses:0}});
  assert.equal((await check(c.id)).status,409);
  assert.equal((await draft({serviceId:'unrelated'})).status,409);
  const d=ok(await draft());
  assert.equal((await check(d.id)).status,409);
  ok(await check(d.id,'ADMIN',{uses:false}));
});
test('超时保留费用预占，内容拒绝不能降级',async()=>{
  ok(await consent());mode='timeout';
  assert.equal(ok(await draft()).source,'local');
  const usage=ok(await api('GET','/usage'));
  assert.equal(usage.reserved,1000);
  mode='review';
  assert.equal((await draft()).status,422);
  assert.equal((await find()).find(r=>r.errorCode==='REVIEW').usedFallback,false);
});
test('全店每日达到 10 次后直接给本地模板',async()=>{
  ok(await consent());
  for (let i=0;i<10;i++)assert.equal(ok(await draft()).source,'model');
  assert.equal(ok(await draft()).reason,'LIMIT');assert.equal(calls.length,10);
});
test('手动暂缓与无效授权凭据',async()=>{
  assert.equal((await api('PATCH','/outreach/'+memberId,{action:'ALLOW',revision:0})).status,400);
  ok(await consent());ok(await consent('PAUSE',1,'MANAGER'));
  assert.match(ok(await read()).reason,/暂缓/);
  assert.equal((await draft()).status,409);
});

test('会员注销恢复不会恢复营销同意，彻底清除同时断开 AI 关联',async()=>{
  const memberOp=(method,path='')=>app.inject({method,url:'/api/members/'+memberId+path,headers:{'x-test-role':'ADMIN'}});
  ok(await consent());ok(await draft());
  assert.equal((await memberOp('DELETE')).statusCode,200);
  assert.equal((await read()).status,404);
  assert.equal((await memberOp('POST','/restore')).statusCode,200);
  assert.equal(ok(await read()).consent,'UNKNOWN');
  assert.equal((await draft()).status,409);
  assert.equal((await memberOp('DELETE')).statusCode,200);
  assert.equal((await memberOp('DELETE','/purge')).statusCode,200);
  assert.equal(await db.memberOutreach.count({where:{memberId}}),0);
  assert.equal((await find())[0].memberId,null);
  assert.equal((await read()).status,404);
});

test('同日扣次和消费混合结算聚合，交易项目来自明细',async()=>{
  await db.transaction.create({data:{id:prefix,memberId,transactionTime:past(38),transactionType:'PENDING',
    totalAmount:20,actualPaidAmount:0,discountAmount:0,paymentMethod:'CASH',
    items:{create:{id:prefix,serviceId,quantity:1,price:20}}}});
  ok(await consent());const ctx=ok(await read());
  assert.equal(ctx.visitDays,3);
  assert.equal(ctx.options.length,1);
  assert.equal(ctx.options[0].source,'消费、扣次');
  await db.packageUsage.updateMany({where:{holdingId:prefix},data:{reversedAt:new Date()}});
  const only=ok(await read());assert.equal(only.options[0].source,'消费');
  assert.equal(only.options[0].confirm,true);
  assert.equal(only.defaultServiceId,null);
  assert.match(ok(await draft()).body,/水润补水护理/);
});

test('真实本地模板模式不使用凭据，费用为零',async()=>{
  const local=Fastify();
  local.decorate('authenticate',app.authenticate);
  local.register(outreachRoutes,{prefix:'/api/ai',db,writer:null});
  try {
    ok(await consent());
    const res=await local.inject({method:'POST',url:'/api/ai/copy',headers:{'x-test-role':'ADMIN'},
      payload:{memberId,serviceId,tone:'brief',requestKey:randomUUID(),snapshot:ok(await read()).snapshot}});
    assert.equal(res.statusCode,200);assert.equal(res.json().source,'local');
    assert.equal((await find())[0].costMicros,0);assert.equal(calls.length,0);
  }finally{await local.close()}
});

test('生成期间重复请求不再调用，撤回授权后不返回草稿',async()=>{
  ok(await consent());
  const requestKey=randomUUID();
  const started=Promise.withResolvers(), resume=Promise.withResolvers();
  mode=async()=>{started.resolve();await resume.promise};
  const first=draft({requestKey});
  await Promise.race([started.promise,first.then(()=>assert.fail('未进入模拟模型'))]);
  try {
    const replay=ok(await draft({requestKey}));
    assert.equal(replay.state,'RESERVED');
    assert.equal(replay.replay,true);
    assert.equal(calls.length,1);
    ok(await consent('STOP',1,'MANAGER'));
  }finally{resume.resolve()}
  const result=await first;
  assert.equal(result.status,409);
  assert.equal(result.body.template,undefined);
  assert.equal((await find()).length,1);
});
test('预算达到提醒阈值且本次预占将超额时，仅允许本地模板',async()=>{
  ok(await consent());
  const c=ok(await draft());
  await db.aiCall.update({where:{id:c.id},data:{costMicros:4999001}});
  const usage=ok(await api('GET','/usage'));
  assert.equal(usage.warning,true);
  assert.equal(usage.used,4999001);
  assert.equal(ok(await draft()).reason,'LIMIT');
  assert.equal(calls.length,1);
  assert.equal(ok(await api('GET','/usage')).used,4999001);
});
test('联系方式变化使旧稿失效，刷新只返回当前尾号',async()=>{
  ok(await consent());
  const c=ok(await draft());
  await db.member.update({where:{id:memberId},data:{phone:'00000000002'}});
  assert.equal((await check(c.id)).status,409);
  const info=ok(await read());
  assert.equal(info.phoneLast4,'0002');
  assert.doesNotMatch(JSON.stringify(info),/00000000002/);
});

test('新扣次成功把橙档转回绿档，重试不多扣，旧草稿失效',async()=>{
  ok(await consent());
  mode='timeout';
  const c=ok(await draft());
  assert.equal(c.source,'local');
  await db.staff.create({data:{id:prefix,name:'小美',position:'美容师',canPerformService:true}});
  const service=createPackageService(db);
  const operator={id:actor('MANAGER'),username:'虚构店长',role:'MANAGER'};
  const data={requestKey:randomUUID(),staffId:prefix};
  const result=await service.redeem(prefix,data,operator);
  assert.equal(result.holding.remainingUses,4);
  assert.equal((await service.redeem(prefix,data,operator)).usage.id,result.usage.id);
  const info=ok(await read());
  assert.equal(info.remainingUses,4);
  assert.equal(info.tier,'normal');
  assert.equal((await check(c.id)).status,409);
  assert.equal((await draft()).status,409);
  assert.equal(calls.length,1);
});
test('现金收银仍可正常记账，重试不重复开单，旧草稿失效',async()=>{
  ok(await consent());
  const c=ok(await draft());
  const payload={memberId,serviceIds:[serviceId],paymentMethod:'CASH',requestKey:randomUUID()};
  const checkout=()=>app.inject({method:'POST',url:'/api/transactions',headers:{'x-test-role':'MANAGER'},payload});
  const r=await checkout();
  assert.equal(r.statusCode,200,r.body);
  assert.equal(r.json().actualPaidAmount,'20.00');
  assert.equal(r.json().smsNotification,null);
  assert.equal((await checkout()).json().id,r.json().id);
  assert.equal(await db.transaction.count({where:{memberId}}),1);
  assert.equal((await check(c.id)).status,409);
  const info=ok(await read());
  assert.equal(info.daysAbsent,0);
  assert.equal(info.remainingUses,5);
});
