import { execFileSync } from 'node:child_process';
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
import { fallback, firstFallback } from '../../src/services/outreachWriter.js';
import { NOTICE, SCOPE, contactHistory, RESPONSE_WINDOW } from '../../src/services/outreachPolicy.js';
import { shopTodayRange } from '../../src/utils/shopTime.js';
import { DAY } from '../../src/services/outreachContext.js';

const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname,'127.0.0.1');
if(process.env.M77_REAL_MYSQL8==='1')assert.equal(url.port,'13439');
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
const read = (id=memberId) => api('GET','/outreach/'+id);
const phone='13900000001';
const otherId=prefix+'-other';
const proof=async(id=memberId,extra={})=>({source:'IN_STORE',noticeVersion:NOTICE,consentedAt:new Date(Date.now()-5000).toISOString(),
  evidenceRef:'demo-'+randomUUID().replace(/[0-9]/g,'x'),consentCheck:(await read(id)).body.consentCheck,...extra});
const consent = async(action='ALLOW',revision=0,role='ADMIN',id=memberId,extra={}) => api('PATCH','/outreach/'+id,
  { action, revision, ...(['ALLOW','ALLOW_LIMITED'].includes(action) && await proof(id)),...extra },role);
const draft = async (data={}, role='ADMIN') => api('POST','/copy',{
  memberId, requestKey: randomUUID(), tone: 'natural', snapshot: (await read()).body.snapshot,
  serviceId, ...data },role);
const check = (id, role='ADMIN', extra={}) => api('POST','/copy/'+id+'/check',{ serviceId, staff:false, uses:true,...extra },role);
const event = (id,action,role='ADMIN') => api('POST','/copy/'+id+'/event',{ action,...(action==='DISMISS' && {reason:'CHECKED_UNSENT'}) },role);
const ok = r => { assert.equal(r.status,200,JSON.stringify(r.body)); return r.body; };
async function clear() {
  await db.outreachConsentEvent.deleteMany({where:{recordedBy:{startsWith:prefix}}});
  await db.transaction.deleteMany({where:{memberId:otherId}});
  await db.transaction.deleteMany({where:{id:prefix,memberId:null}});
  await db.appointment.deleteMany({where:{id:prefix,memberId:null}});
  await db.member.deleteMany({where:{id:otherId}});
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
  await db.outreachPolicy.update({where:{id:1},data:{enabled:true,modelEnabled:false}});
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
  // Only this in-memory test double sees a simulated writer. The actual switch stays off.
  const simulated=db.$extends({query:{outreachPolicy:{
    async findUnique({args,query}){
      const policy=await query(args);
      return policy && {...policy,modelEnabled:policy.enabled && mode!=='local'};
    }
  }}});
  app.register(outreachRoutes,{prefix:'/api/ai', db:simulated, writer:async (tone,scene)=>{
    calls.push(tone);
    if (typeof mode === 'function') await mode();
    if(mode === 'timeout') throw new Error('do not log');
    if(mode === 'review') return {state:'FAILED',errorCode:'REVIEW'};
    return { state:'SUCCEEDED',template:scene==='FIRST_CARE' && mode!=='bad-first' ? firstFallback[tone] : fallback[tone], inputTokens:100,outputTokens:60,costMicros:68 };
  }});
  await app.ready();
});
beforeEach(async()=>{
  calls=[];mode='ok';
  await clear();
  await db.member.create({data:{id:memberId,name:'虚构会员',notes:'不得外传',phone,registrationDate:past(200)}});
  await db.service.create({data:{id:serviceId,name:'水润补水护理',outreachApprovedName:'水润补水护理',standardPrice:20}});
  await db.packagePlan.create({data:{id:planId,serviceId,name:prefix,totalUses:12,price:100,createdBy:prefix}});
  await db.packageHolding.create({data:{id:prefix,memberId,planId,serviceIdSnapshot:serviceId,serviceNameSnapshot:'水润补水护理',planActiveSnapshot:true,
    planName:'不可用作项目名',status:'ACTIVE',remainingUses:5,totalUses:12,paidAmount:100,paymentMethod:'CASH',createdBy:prefix,createdByName:'虚构',requestKey:prefix}});
  for(const n of [80,60,38]){
    await db.packageUsage.create({data:{holdingId:prefix,requestKey:prefix+n,usedBy:prefix,usedByName:'虚构',staffName:'小美',usedAt:past(n),quantity:2}});
  }
});
after(async()=>{await app.close();await clear();
  await db.outreachPolicy.update({where:{id:1},data:{enabled:false,modelEnabled:false}});
  await db.$disconnect()});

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
  assert.doesNotMatch(JSON.stringify(ctx),/13900000001|不得外传|demo-agree/);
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
  assert.equal(ok(await read()).silentCount,0);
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
    if(process.env.M77_REAL_MYSQL8==='1'){
      await db.$transaction(async tx=>{
        await tx.$queryRaw`SELECT id FROM OutreachPolicy WHERE id=1 FOR UPDATE NOWAIT`;
        await tx.$queryRaw`SELECT id FROM Member WHERE id=${memberId} FOR UPDATE NOWAIT`;
      });
    }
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
  await db.member.update({where:{id:memberId},data:{phone:'13900000002'}});
  assert.equal((await check(c.id)).status,409);
  const info=ok(await read());
  assert.equal(info.phoneLast4,'0002');
  assert.doesNotMatch(JSON.stringify(info),/13900000002/);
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

test('逐接口四角色与匿名矩阵，店长不能恢复授权或开关，越权不落库',async()=>{
  for(const role of ['ANON','CASHIER','STYLIST','MANAGER','ADMIN']){
    const front=role==='ADMIN'||role==='MANAGER';
    const denied=role==='ANON'?401:403;
    for(const [method,path,payload,valid] of [
      ['GET','/outreach/'+memberId,undefined,200],
      ['GET','/pending',undefined,200],
      ['GET','/workbench',undefined,200],
      ['PATCH','/outreach/'+memberId,{action:'REPLY',revision:0},409],
      ['POST','/copy',{memberId,tone:'natural',requestKey:randomUUID(),snapshot:'1'.repeat(64)},409],
      ['POST','/copy/fake/check',{staff:false,uses:false},404],
      ['POST','/copy/fake/event',{action:'DISMISS'},404]
    ]) assert.equal((await api(method,path,payload,role)).status,front?valid:denied,role+' '+method+' '+path);
    assert.equal((await api('GET','/usage',undefined,role)).status,role==='ADMIN'?200:denied);
    assert.equal((await api('PATCH','/policy',{enabled:false,modelEnabled:false,revision:123456},role)).status,
      role==='ADMIN'?409:denied);
    if(role!=='ADMIN')assert.equal((await consent('ALLOW',0,role)).status,denied);
  }
  assert.equal((await find()).length,0);
});
test('授权记录只追加，转述拒收、旧凭证、事前授权和店长重开均受控',async()=>{
  const code='fixture-proof-'+prefix.slice(-8);
  const allow=extra=>consent('ALLOW',2,'ADMIN',memberId,extra);
  assert.equal((await consent('ALLOW',0,'ADMIN',memberId,{consentedAt:past(-1).toISOString()})).status,409);
  assert.equal((await consent('ALLOW',0,'ADMIN',memberId,{noticeVersion:'wechat-v1'})).status,400);
  assert.equal((await consent('ALLOW',0,'ADMIN',memberId,{allowedInfo:'SENSITIVE'})).status,400);
  ok(await consent('ALLOW',0,'ADMIN',memberId,{evidenceRef:code}));
  ok(await consent('STOP',1,'MANAGER',memberId,{source:'STAFF_RELAY'}));
  assert.equal((await consent('ALLOW',2,'MANAGER')).status,403);
  assert.equal((await allow({consentedAt:past(1).toISOString()})).status,409);
  assert.equal((await allow({evidenceRef:code.toUpperCase(),consentedAt:new Date().toISOString()})).status,409);
  ok(await allow({consentedAt:new Date().toISOString()}));
  const log=await db.outreachConsentEvent.findMany({where:{recordedBy:{startsWith:prefix}},orderBy:{id:'asc'}});
  assert.deepEqual(log.map(r=>r.action),['ALLOW','STOP','ALLOW']);
  assert.equal(log[0].channel,'WECHAT');assert.equal(log[0].purpose,'FOLLOWUP');
  assert.equal(log[0].noticeVersion,NOTICE);assert.equal(log[0].allowedInfo,SCOPE);
  assert.equal(log[1].source,'STAFF_RELAY');assert.equal(log[1].recordedBy,actor('MANAGER'));
  assert.ok(log[0].happenedAt<=log[0].recordedAt);
  assert.ok(!JSON.stringify(log).includes(code));
  assert.equal(ok(await read()).eligible,true);
});
test('同号档案共享待回标、频控和拒收，清除后保留拒收及调用，删除无新增限制',async()=>{
  await db.member.create({data:{id:otherId,name:'虚构同号档案',phone}});
  ok(await consent());ok(await consent('ALLOW',0,'ADMIN',otherId));
  const c=ok(await draft());
  ok(await check(c.id));
  assert.equal((await check(c.id)).status,409);
  await db.aiCall.update({where:{id:c.id},data:{copyCheckedAt:past(2)}});
  assert.equal(ok(await read(otherId)).pending,null); // Never reconcile another profile from this drawer.
  const list=ok(await api('GET','/pending',undefined,'MANAGER'));
  assert.equal(list.pending,1);assert.equal(list.remaining,list.limit-1);
  assert.equal(list.items[0].copied,false);assert.ok(!JSON.stringify(list).includes(phone));
  assert.equal((await event(c.id,'COPIED')).status,409);
  assert.equal((await event(c.id,'RECONCILE_SENT','MANAGER')).status,403);
  ok(await event(c.id,'RECONCILE_SENT'));
  assert.ok(ok(await read(otherId)).lastSentAt);
  ok(await consent('STOP',2,'MANAGER'));
  assert.equal(ok(await read(otherId)).consent,'OPTED_OUT');
  await db.member.delete({where:{id:otherId}});
  const op=path=>app.inject({method:'DELETE',url:'/api/members/'+memberId+path,headers:{'x-test-role':'ADMIN'}});
  assert.equal((await op('')).statusCode,200);assert.equal((await op('/purge')).statusCode,200);
  await db.member.create({data:{id:otherId,name:'虚构重建',phone}});
  assert.equal(ok(await read(otherId)).consent,'OPTED_OUT');
  assert.equal((await db.aiCall.findUnique({where:{id:c.id}})).memberId,null);
  assert.equal((await db.memberOutreach.findUnique({where:{memberId}})),null);
  assert.equal((await consent('ALLOW',0,'ADMIN',otherId,{consentedAt:past(1).toISOString()})).status,409);
  ok(await consent('STOP',0,'MANAGER',otherId));
  await db.member.delete({where:{id:otherId}});
  assert.ok(await db.outreachConsentEvent.findFirst({where:{action:'STOP',recordedBy:actor('MANAGER')}}));
});
test('无手机号或公共占位号不能新授权，拒收不污染其他会员',async()=>{
  await db.member.create({data:{id:otherId,name:'虚构占位',phone:'00000000000'}});
  assert.equal((await consent('ALLOW',0,'ADMIN',otherId)).status,409);
  ok(await consent('STOP',0,'MANAGER',otherId));
  ok(await consent());
  assert.equal(ok(await read()).eligible,true);
});
test('未回满 48 小时才计入，两次沉默跨过 30 天仍停，真实回复解除沉默',async()=>{
  ok(await consent());
  const a=ok(await draft()),b=ok(await draft());
  const sent=(id,days)=>db.aiCall.update({where:{id},data:{sentAt:past(days),sentBy:actor('ADMIN')}});
  await sent(a.id,35);await sent(b.id,1);
  assert.equal(ok(await read()).silentCount,1);
  await sent(b.id,2);
  assert.equal(ok(await read()).silentCount,2);
  await sent(b.id,15);
  assert.match(ok(await read()).reason,/连续/);
  ok(await consent('REPLY',1,'MANAGER'));
  assert.equal(ok(await read()).silentCount,0);
  assert.equal(ok(await read()).eligible,true);
});
test('回标前不能用新草稿或其他档案绕开，未发送释放占用，老板可核实丢失回执',async()=>{
  ok(await consent());const a=ok(await draft()),b=ok(await draft());
  ok(await check(a.id));ok(await event(a.id,'COPIED'));
  await db.aiCall.update({where:{id:a.id},data:{copyCheckedAt:past(1),copiedAt:past(1)}});
  assert.equal((await check(b.id)).status,409);
  assert.equal((await draft()).status,409);
  assert.equal(ok(await api('GET','/pending')).pending,1);
  ok(await event(a.id,'DISMISS'));
  assert.equal(ok(await api('GET','/pending')).pending,0);
  ok(await check(b.id));
  assert.equal((await event(b.id,'SENT_MANUALLY')).status,409);
  ok(await event(b.id,'RECONCILE_SENT'));
  assert.equal(ok(await api('GET','/pending')).sent,1);
});
test('全店微信日额与模型预算分开，五条占用后不再生成',async()=>{
  ok(await consent());
  const ids=[];
  for(let i=0;i<5;i++)ids.push(ok(await draft()).id);
  for(const id of ids)await db.aiCall.update({where:{id},data:{memberId:null,contactKey:null,sentAt:new Date()}});
  const summary=ok(await api('GET','/pending'));
  assert.equal(summary.sent,5);assert.equal(summary.remaining,0);
  assert.match(ok(await read()).reason,/微信/);assert.equal((await draft()).status,409);
  assert.equal(calls.length,5);
});
test('关闭回访不阻止拒收，切开关留审计，旧页不能覆写，分开控制外调',async()=>{
  ok(await consent());const c=ok(await draft());
  const state=ok(await api('GET','/usage')).policy;
  const update=(revision,enabled,modelEnabled)=>api('PATCH','/policy',{enabled,modelEnabled,revision});
  const off=ok(await update(state.revision,false,false));
  assert.equal((await update(state.revision,true,true)).status,409);
  assert.equal((await check(c.id)).status,409);assert.equal((await draft()).status,409);
  ok(await consent('STOP',1,'MANAGER'));
  assert.equal(ok(await read()).consent,'OPTED_OUT');
  mode='local';
  const local=ok(await update(off.revision,true,false));
  ok(await consent('ALLOW',2,'ADMIN',memberId,{consentedAt:new Date().toISOString()}));
  assert.equal(ok(await draft()).source,'local');
  assert.equal(calls.length,1);
  ok(await update(local.revision,true,false));
  assert.equal(await db.actionLog.count({where:{actorId:actor('ADMIN'),path:'business:outreach-policy'}}),3);
});

if(process.env.M77_REAL_MYSQL8==='1'){
  test('原生 MySQL 8 多连接同时复核、同标签重试、同号双档案和拒收竞争',async()=>{
    const [v]=await db.$queryRaw`SELECT VERSION() AS version`;
    assert.match(v.version,/^8[.]/);
    const ids=await Promise.all([1,2].map(()=>db.$queryRaw`SELECT CONNECTION_ID() AS cid, SLEEP(0.1) AS waited`));
    assert.notEqual(ids[0][0].cid,ids[1][0].cid);
    ok(await consent());
    const a=ok(await draft()), b=ok(await draft({},'MANAGER'));
    const race=await Promise.all([check(a.id),check(b.id,'MANAGER'),check(a.id)]);
    assert.deepEqual(race.map(r=>r.status).sort(),[200,409,409]);
    const q=ok(await api('GET','/pending'));
    assert.equal(q.pending,1);
    ok(await event(q.items[0].id,'DISMISS'));
    await db.member.create({data:{id:otherId,name:'虚构同号',phone:'＋８６（１３９）００００－０００１'}});
    ok(await consent('ALLOW',0,'ADMIN',otherId));
    await db.transaction.create({data:{id:prefix,memberId:otherId,transactionTime:past(36),
      transactionType:'NORMAL',totalAmount:20,actualPaidAmount:20,discountAmount:0,
      paymentMethod:'CASH',items:{create:{id:prefix,serviceId,quantity:1,price:20}}}});
    try{
      const c=ok(await draft()),d=ok(await draft({memberId:otherId,snapshot:ok(await read(otherId)).snapshot},'MANAGER'));
      const parallel=await Promise.all([check(c.id),check(d.id,'MANAGER',{uses:false})]);
      assert.deepEqual(parallel.map(r=>r.status).sort(),[200,409]);
      const proofNow=await proof();
      await Promise.all([consent('STOP',1,'MANAGER',otherId),consent('ALLOW',1,'ADMIN',memberId,proofNow)]);
      assert.equal(ok(await read()).consent,'OPTED_OUT');
      assert.equal((await draft()).status,409);
    } finally {
      await db.transaction.deleteMany({where:{memberId:otherId}});
    }
  });
}

test('受限服务须另行同意，仅以本次日期通用回访，撤回后旧稿不可用',async()=>{
  await db.packageHolding.update({where:{id:prefix},data:{serviceNameSnapshot:'私密护理'}});
  ok(await consent('ALLOW',0,'ADMIN',memberId,{evidenceRef:'normal-'+prefix.slice(-8)}));
  const blocked=ok(await read());
  assert.equal(blocked.sensitive,true);
  for(const field of ['remainingUses','hasRemaining','average','visitDays'])assert.ok(!(field in blocked));
  assert.equal(blocked.frequent,null);assert.deepEqual(blocked.options,[]);
  assert.ok(!JSON.stringify(blocked).includes('私密护理'));
  assert.equal((await draft({serviceId:undefined})).status,409);
  const details={visitCheck:blocked.snapshot,noticeVersion:'wechat-limited-v1',consentedAt:new Date().toISOString()};
  assert.equal((await consent('ALLOW_LIMITED',1,'MANAGER',memberId,details)).status,403);
  assert.equal((await consent('ALLOW_LIMITED',1,'ADMIN',memberId,{...details,evidenceRef:'normal-'+prefix.slice(-8)})).status,409);
  ok(await consent('ALLOW_LIMITED',1,'ADMIN',memberId,details));
  assert.equal((await draft()).status,409);
  const c=ok(await draft({serviceId:undefined}));
  assert.match(c.body,/护理/);assert.doesNotMatch(c.body,/私密|小美|余次/);
  ok(await consent('STOP_LIMITED',2,'MANAGER'));
  assert.equal((await check(c.id,'ADMIN',{uses:false,serviceId:undefined})).status,409);
  assert.equal(ok(await read()).consent,'OPTED_IN');
  assert.equal(ok(await read()).eligible,false);
  assert.equal(calls.length,1);
});

test('同号两份均可邀约的档案共享占用及发送间隔，硬删档案后保留拒收和费用行',async()=>{
  await db.member.create({data:{id:otherId,name:'虚构同号',phone}});
  await db.transaction.create({data:{id:prefix,memberId:otherId,transactionTime:past(36),
    transactionType:'NORMAL',totalAmount:20,actualPaidAmount:20,discountAmount:0,
    paymentMethod:'CASH',items:{create:{id:prefix,serviceId,quantity:1,price:20}}}});
  ok(await consent());ok(await consent('ALLOW',0,'ADMIN',otherId));
  assert.ok(ok(await read()).eligible);
  const info=ok(await read(otherId));
  assert.ok(info.eligible);
  const c=ok(await draft({memberId:otherId,snapshot:info.snapshot}));
  ok(await check(c.id,'ADMIN',{uses:false}));
  assert.match(ok(await read()).reason,/待确认/);
  assert.equal((await draft()).status,409);
  ok(await event(c.id,'COPIED'));ok(await event(c.id,'SENT_MANUALLY'));
  assert.match(ok(await read()).reason,/14 天/);
  ok(await consent('STOP',2,'MANAGER',otherId));
  await db.transaction.deleteMany({where:{memberId:otherId}});
  await db.member.delete({where:{id:otherId}});
  const row=await db.aiCall.findUniqueOrThrow({where:{id:c.id}});
  assert.equal(row.memberId,null);
  assert.equal(row.costMicros,68);
  assert.equal(ok(await read()).consent,'OPTED_OUT');
});
test('待回标跨注销及清除时隐藏称呼并禁止继续复制，老板可结清历史占用',async()=>{
  ok(await consent());const c=ok(await draft({},'MANAGER'));ok(await check(c.id,'MANAGER'));
  const op=path=>app.inject({method:'DELETE',url:'/api/members/'+memberId+path,headers:{'x-test-role':'ADMIN'}});
  assert.equal((await op('')).statusCode,200);
  assert.equal((await event(c.id,'COPIED','MANAGER')).status,404);
  assert.equal((await op('/purge')).statusCode,200);
  const q=ok(await api('GET','/pending'));
  assert.equal(q.pending,1);assert.equal(q.items[0].memberId,null);
  assert.doesNotMatch(JSON.stringify(q),/虚构会员|小美|水润补水|13900000001|demo-agree/);
  assert.equal((await event(c.id,'DISMISS','MANAGER')).status,403);
  ok(await event(c.id,'DISMISS'));
  assert.equal(ok(await api('GET','/pending')).pending,0);
});

test('会员接口换号再改回、停用再恢复，均不能复活原有授权',async()=>{
  const update=async payload=>{
    const r=await app.inject({method:'PUT',url:'/api/members/'+memberId,
      headers:{'x-test-role':'ADMIN'},payload});
    assert.equal(r.statusCode,200,r.body);
  };
  ok(await consent());
  const first=ok(await draft());
  await update({phone:'13900000002'});
  await update({phone});
  assert.equal(ok(await read()).consent,'UNKNOWN');
  assert.equal((await check(first.id)).status,409);
  const prefs=await db.memberOutreach.findUniqueOrThrow({where:{memberId}});
  assert.equal(prefs.evidenceRef,null);
  assert.equal(prefs.grantId,null);
  assert.equal((await consent('ALLOW',prefs.revision)).status,409);
  ok(await consent('ALLOW',prefs.revision,'ADMIN',memberId,{consentedAt:new Date().toISOString()}));
  await update({status:'INACTIVE'});
  await update({status:'ACTIVE'});
  assert.equal(ok(await read()).consent,'UNKNOWN');
  assert.equal((await draft()).status,409);
});

test('受限项目单独同意不能复用到下一次到店记录',async()=>{
  await db.packageHolding.update({where:{id:prefix},data:{serviceNameSnapshot:'私密护理'}});
  ok(await consent());
  ok(await consent('ALLOW_LIMITED',1,'ADMIN',memberId,{visitCheck:ok(await read()).snapshot,
    noticeVersion:'wechat-limited-v1',consentedAt:new Date().toISOString()}));
  const old=ok(await draft({serviceId:undefined}));
  await db.packageUsage.create({data:{holdingId:prefix,requestKey:randomUUID(),usedBy:prefix,
    usedByName:'虚构员工',staffName:'小美',usedAt:past(32),quantity:1}});
  const updated=ok(await read());
  assert.equal(updated.daysAbsent,32);
  assert.equal(updated.limitedApproved,false);
  assert.equal((await check(old.id,'ADMIN',{uses:false,serviceId:undefined})).status,409);
  assert.equal((await draft({serviceId:undefined})).status,409);
  assert.equal(calls.length,1);
});

test('复核跨日未回执仍占位，核实未发须记录操作人和固定原因，重试不能篡改',async()=>{
  ok(await consent());
  const c=ok(await draft({},'MANAGER'));
  ok(await check(c.id,'MANAGER'));
  const release=reason=>api('POST','/copy/'+c.id+'/event',{action:'DISMISS',reason});
  assert.equal((await release()).status,400);
  assert.equal((await release('自由文字')).status,400);
  await db.aiCall.update({where:{id:c.id},data:{copyCheckedAt:past(1)}});
  const before=ok(await api('GET','/pending'));
  assert.deepEqual([before.sent,before.pending,before.remaining],[0,1,4]);
  assert.equal((await draft()).status,409);
  ok(await release('COPY_FAILED'));ok(await release('COPY_FAILED'));
  assert.equal((await release('CHECKED_UNSENT')).status,409);
  const [r]=await find();
  assert.equal(r.dismissedBy,actor('ADMIN'));
  assert.equal(r.dismissReason,'COPY_FAILED');
  assert.ok(r.dismissedAt && !r.copiedAt && !r.sentAt);
  assert.equal(ok(await api('GET','/pending')).remaining,5);
  const next=ok(await draft());ok(await check(next.id));ok(await event(next.id,'COPIED'));
  assert.equal((await api('POST','/copy/'+next.id+'/event',{action:'DISMISS',reason:'COPY_FAILED'})).status,409);
  ok(await event(next.id,'DISMISS'));
});

test('已复核后撤回阻止复制回执，关闭开关仍可核实释放',async()=>{
  ok(await consent());
  const c=ok(await draft());ok(await check(c.id));
  ok(await consent('STOP',1,'MANAGER'));
  assert.equal((await event(c.id,'COPIED')).status,409);
  assert.equal((await find())[0].copiedAt,null);
  assert.equal(ok(await api('GET','/pending')).pending,1);
  const settings=ok(await api('GET','/usage')).policy;
  const off=ok(await api('PATCH','/policy',{revision:settings.revision,enabled:false,modelEnabled:false}));
  ok(await event(c.id,'DISMISS'));
  assert.equal(ok(await api('GET','/pending')).pending,0);
  ok(await api('PATCH','/policy',{revision:off.revision,enabled:true,modelEnabled:false}));
});

if(process.env.M77_REAL_MYSQL8==='1'){
  test('门店设置行丢失后并发写入只补建关闭行，仍可拒收',async()=>{
    ok(await consent());const c=ok(await draft());
    await db.outreachPolicy.delete({where:{id:1}});
    assert.equal(ok(await api('GET','/pending')).enabled,false);
    assert.equal(ok(await read()).eligible,false);
    const [result,stop]=await Promise.all([check(c.id),consent('STOP',1,'MANAGER')]);
    assert.equal(result.status,409);ok(stop);
    const policies=await db.outreachPolicy.findMany();
    assert.equal(policies.length,1);
    assert.ok(!policies[0].enabled && !policies[0].modelEnabled);
    assert.equal(ok(await read()).consent,'OPTED_OUT');
    await db.outreachPolicy.update({where:{id:1},data:{enabled:true}});
  });
  test('同一请求并发生成只有一次执行，停用与复核、清除与回标并发均可收敛',async()=>{
    ok(await consent());
    const requestKey=randomUUID();
    const results=await Promise.all([draft({requestKey}),draft({requestKey}),draft({requestKey})]);
    assert.equal(new Set(results.map(r=>ok(r).id)).size,1);
    assert.equal(calls.length,1);
    const id=results[0].body.id;
    const remove=(path='')=>app.inject({method:'DELETE',url:'/api/members/'+memberId+path,headers:{'x-test-role':'ADMIN'}});
    const [checked,deleted]=await Promise.all([check(id),remove()]);
    assert.equal(deleted.statusCode,200);
    assert.ok([200,404].includes(checked.status));
    const [purge,receipt]=await Promise.all([remove('/purge'),event(id,'COPIED')]);
    assert.equal(purge.statusCode,200);
    assert.ok([403,404,409].includes(receipt.status));
    const [r]=await find();
    assert.equal(r.memberId,null);assert.equal(r.copiedAt,null);
    if(r.copyCheckedAt)ok(await event(id,'DISMISS'));
    assert.equal(ok(await api('GET','/pending')).pending,0);
  });
  test('项目改名后改回不能恢复白名单，单独授权不能复用到另一快照',async()=>{
    ok(await consent());
    const c=ok(await draft());
    for(const name of ['未核实项目','水润补水护理'])await db.service.update({where:{id:serviceId},data:{name}});
    const ctx=ok(await read());
    assert.equal(ctx.sensitive,true);assert.deepEqual(ctx.options,[]);
    assert.equal((await check(c.id)).status,409);
    ok(await consent('ALLOW_LIMITED',1,'ADMIN',memberId,{visitCheck:ctx.snapshot,
      noticeVersion:'wechat-limited-v1',consentedAt:new Date().toISOString()}));
    assert.equal(ok(await read()).limitedApproved,true);
    await db.packageHolding.update({where:{id:prefix},data:{serviceNameSnapshot:'未核实新项目'}});
    assert.equal(ok(await read()).limitedApproved,false);
  });

  if(process.env.M77_OLD_APP)test('旧版注销恢复后再升级须重新同意，旧版清除不残留回访明文',async()=>{
    const legacy=purge=>{
      execFileSync(process.execPath,['--import','tsx',process.cwd()+'/tests/outreach/legacy-probe.mjs'],{
        cwd:process.env.M77_OLD_APP,env:{...process.env,M77_QA_MEMBER:memberId,M77_QA_PURGE:purge?'1':'0'},stdio:'inherit'});
      execFileSync('node_modules/.bin/prisma',['migrate','deploy'],{stdio:'pipe'});
    };
    const ref='proof-'+prefix;
    ok(await consent('ALLOW',0,'ADMIN',memberId,{evidenceRef:ref}));
    const call=ok(await draft());legacy(false);
    const restored=ok(await read());
    assert.equal(restored.consent,'UNKNOWN');assert.equal(restored.eligible,false);
    assert.equal((await check(call.id)).status,409);
    assert.equal((await consent('ALLOW',restored.revision,'ADMIN',memberId,{consentedAt:past(1).toISOString()})).status,409);
    assert.equal((await consent('ALLOW',restored.revision,'ADMIN',memberId,{evidenceRef:ref,consentedAt:new Date().toISOString()})).status,409);
    ok(await consent('ALLOW',restored.revision,'ADMIN',memberId,{consentedAt:new Date().toISOString()}));
    ok(await consent('STOP',0,'MANAGER'));
    legacy(true);
    assert.equal(await db.memberOutreach.count({where:{memberId}}),0);
    const records=await find();
    assert.equal(records.length,1);assert.equal(records[0].memberId,null);
    const events=await db.outreachConsentEvent.findMany({where:{recordedBy:{startsWith:prefix}}});
    assert.equal(events.filter(e=>e.action==='STOP').length,1);
    const raw=JSON.stringify([events,records]);
    for(const term of [ref,memberId,'小美','虚构会员','水润补水护理','不得外传',phone])assert.ok(!raw.includes(term));
    const profile=await db.member.findUniqueOrThrow({where:{id:memberId}});
    assert.equal(profile.phone,null);assert.equal(profile.notes,null);
    assert.match(profile.name,/^已删除会员-/);
    await db.member.create({data:{id:otherId,name:'虚构新档',phone:'+86 139-0000-0001'}});
    assert.equal(ok(await read(otherId)).consent,'OPTED_OUT');
  });
}

if(process.env.M77_REAL_MYSQL8==='1'){
  test('复制回执与同号拒收并发，拒收后重试不能再收到可发回执',async()=>{
    await db.member.create({data:{id:otherId,name:'虚构同号',phone:'86 139 0000 0001'}});
    ok(await consent());
    const c=ok(await draft());ok(await check(c.id));
    const [receipt,stop]=await Promise.all([event(c.id,'COPIED'),consent('STOP',0,'MANAGER',otherId)]);
    ok(stop);
    assert.ok([200,409].includes(receipt.status));
    assert.equal(ok(await read()).consent,'OPTED_OUT');
    assert.equal((await event(c.id,'COPIED')).status,409);
    assert.equal(ok(await api('GET','/pending')).pending,1);
    ok(await event(c.id,'DISMISS'));
    const [row]=await find();assert.equal(row.sentAt,null);
    assert.equal(!!row.copiedAt,receipt.status===200);
  });
  test('等待门店锁期间发生的拒收应在拿锁后读到，不能沿用等待前快照',async()=>{
    ok(await consent());
    const c=ok(await draft());
    const entered=Promise.withResolvers(),release=Promise.withResolvers();
    const writer=db.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM OutreachPolicy WHERE id=1 FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM Member WHERE id=${memberId} FOR UPDATE`;
      await tx.memberOutreach.update({where:{memberId},data:{consent:'OPTED_OUT',grantId:null}});
      entered.resolve();
      await release.promise;
    });
    await Promise.race([entered.promise,writer]);
    const attempt=check(c.id);
    try {
      let waiting=false;
      for(let n=0;n<50 && !waiting;n++){
        const [info]=await db.$queryRaw`SELECT COUNT(*) AS n FROM performance_schema.data_lock_waits w
          JOIN performance_schema.data_locks l ON l.ENGINE_LOCK_ID=w.REQUESTING_ENGINE_LOCK_ID
          WHERE l.OBJECT_SCHEMA=DATABASE() AND LOWER(l.OBJECT_NAME)='outreachpolicy'`;
        waiting=Number(info.n)>0;
        if(!waiting)await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.ok(waiting,'Expected overlapping InnoDB row locks on the shop setting');
    }finally{release.resolve();await writer;}
    const blocked=await attempt;
    assert.equal(blocked.status,409);assert.match(blocked.body.message,/拒收/);
    assert.equal((await find())[0].copyCheckedAt,null);
  });
}

test('48 小时按已发登记时间算，差 1 毫秒不计，按北京时间午夜切换日额',async()=>{
  ok(await consent());
  const a=ok(await draft()),b=ok(await draft());
  const {start}=shopTodayRange();
  await db.aiCall.update({where:{id:a.id},data:{copyCheckedAt:past(5),copiedAt:past(5),sentAt:start}});
  await db.aiCall.update({where:{id:b.id},data:{memberId:null,contactKey:null,sentAt:new Date(+start-1)}});
  const summary=ok(await api('GET','/pending'));
  assert.equal(summary.sent,1);
  const profile=await db.member.findUniqueOrThrow({where:{id:memberId},include:{outreach:true}});
  for(const delta of [-1,0,1]){
    const {pref}=await contactHistory(db,profile,{},new Date(+start+RESPONSE_WINDOW+delta));
    assert.equal(pref.silentCount,delta<0?0:1);
  }
});
test('清除核查分离回访残留与旧版业务快照，收银预约及审计需另定保留做法',async()=>{
  const evidenceRef='QA-clear-check';
  ok(await consent('ALLOW',0,'ADMIN',memberId,{evidenceRef}));
  const c=ok(await draft());ok(await check(c.id));
  ok(await consent('STOP',1,'MANAGER'));
  await db.appointment.create({data:{id:prefix,memberId,customerName:'虚构',customerPhone:phone,
    appointmentTime:past(38),status:'CONFIRMED'}});
  await db.transaction.create({data:{id:prefix,memberId,transactionTime:past(38),transactionType:'NORMAL',
    totalAmount:20,actualPaidAmount:20,discountAmount:0,paymentMethod:'CASH'}});
  for(const path of ['','/purge']){
    const res=await app.inject({method:'DELETE',url:'/api/members/'+memberId+path,headers:{'x-test-role':'ADMIN'}});
    assert.equal(res.statusCode,200);
  }
  const appointment=await db.appointment.findUniqueOrThrow({where:{id:prefix}});
  const sale=await db.transaction.findUniqueOrThrow({where:{id:prefix}});
  assert.equal(appointment.memberId,null);assert.equal(sale.memberId,null);
  // Characterize the inherited retention boundary. Report newly removed fields as well.
  console.log('Legacy snapshots retain name (sale/appointment), appointment phone:',
    sale.customerName==='虚构会员',appointment.customerName==='虚构会员',appointment.customerPhone===phone);
  const audit=await db.actionLog.findMany({where:{actorId:{startsWith:prefix}}});
  console.log('Legacy audit contains member name:',JSON.stringify(audit).includes('虚构会员'));
  const events=await db.outreachConsentEvent.findMany({where:{recordedBy:{startsWith:prefix}}});
  const calls=await find();
  assert.equal(calls[0].memberId,null);
  assert.equal(await db.memberOutreach.count({where:{memberId}}),0);
  const data=JSON.stringify([events,calls,ok(await api('GET','/pending')),audit.filter(a=>a.targetType==='outreach')]);
  for(const term of ['虚构会员',evidenceRef,phone,'小美','水润补水护理','不得外传'])assert.ok(!data.includes(term));
  ok(await event(c.id,'DISMISS'));
});

const board=async(role='ADMIN')=>ok(await api('GET','/workbench',undefined,role));
const boardRow=async(id=memberId)=>(await board()).items.find(row=>row.memberId===id);
async function noVisits() {
  await db.packageUsage.deleteMany({where:{holdingId:prefix}});
  await db.member.update({where:{id:memberId},data:{registrationDate:past(38)}});
}
async function firstProof(id=memberId) {
  const ctx=ok(await read(id));
  return proof(id,{noticeVersion:'wechat-first-v1',visitCheck:ctx.snapshot,
    consentedAt:new Date(Date.now()-1000).toISOString()});
}
const firstDraft=(extra={})=>draft({serviceId:undefined,...extra});
const firstCheck=(id,extra={})=>check(id,'ADMIN',{uses:false,serviceId:undefined,...extra});

test('工作台只读脱敏，护理授权不能用于首次关怀，重新核实需专门用途和凭证',async()=>{
  const ref='care-proof-'+randomUUID().replace(/[0-9]/g,'x');
  ok(await consent('ALLOW',0,'ADMIN',memberId,{evidenceRef:ref}));
  const list=await board('MANAGER');
  assert.equal(list.items.find(r=>r.memberId===memberId).state,'READY');
  assert.doesNotMatch(JSON.stringify(list),/13900000001|小美|不得外传|水润|care-proof|contactKey|evidence|snapshot|consentCheck/);
  assert.equal((await api('GET','/workbench?memberId=x')).status,400);
  await noVisits();
  const ctx=ok(await read());
  assert.equal(ctx.grantPurpose,'FOLLOWUP');
  assert.equal(ctx.consent,'UNKNOWN');
  assert.equal(ctx.scene,'FIRST_CARE');
  assert.equal(ctx.daysAbsent,38);
  assert.equal(ctx.remainingUses,undefined);
  assert.deepEqual(ctx.options,[]);
  assert.equal((await boardRow()).state,'ACTION');
  assert.equal((await firstDraft()).status,409);
  const record=await firstProof();
  for (const role of ['ANON','CASHIER','STYLIST','MANAGER']) {
    assert.equal((await consent('ALLOW_FIRST',1,role,memberId,record)).status,role==='ANON'?401:403);
  }
  const grant=patch=>consent('ALLOW_FIRST',1,'ADMIN',memberId,{...record,...patch});
  assert.equal((await grant({noticeVersion:NOTICE})).status,400);
  assert.equal((await grant({visitCheck:undefined})).status,400);
  assert.equal((await grant({evidenceRef:ref})).status,409);
  assert.equal((await grant({consentedAt:past(1).toISOString()})).status,409);
  assert.equal((await find()).length,0);
  ok(await grant({}));
  const row=await db.outreachConsentEvent.findFirst({where:{action:'ALLOW_FIRST',recordedBy:actor('ADMIN')}});
  assert.equal(row.channel,'WECHAT');
  assert.equal(row.allowedInfo,'REGISTRATION_GAP_ONLY');
  assert.equal(row.purpose,'FIRST_CARE');
  assert.equal((await boardRow()).state,'READY');
  assert.equal((await draft()).status,409);
  const copy=ok(await firstDraft());
  assert.equal(copy.source,'model');
  assert.equal(copy.scene,'FIRST_CARE');
  assert.doesNotMatch(copy.body,/上次|再来|护理|项目|余次|小美|SERVICE|虚构|到店/);
  for(const extra of [{uses:true},{staff:true},{serviceId}]) assert.equal((await firstCheck(copy.id,extra)).status,409);
  assert.equal((await board()).pending,0);
  ok(await firstCheck(copy.id));
  assert.equal((await boardRow()).state,'PENDING');
  ok(await event(copy.id,'DISMISS'));
  assert.equal((await boardRow()).state,'READY');
});

test('首次关怀与护理回访同号互斥，跨日占位、间隔与拒收共用，拒收优先',async()=>{
  await db.member.create({data:{id:otherId,name:'虚构首访',phone:'+86'+phone,registrationDate:past(38)}});
  ok(await consent());
  ok(await consent('ALLOW_FIRST',0,'ADMIN',otherId,await firstProof(otherId)));
  const regular=ok(await draft());
  const first=ok(await firstDraft({memberId:otherId,snapshot:ok(await read(otherId)).snapshot}));
  const race=await Promise.all([check(regular.id),firstCheck(first.id)]);
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  const id=race[0].status===200 ? regular.id : first.id;
  await db.aiCall.update({where:{id},data:{copyCheckedAt:past(2)}});
  assert.equal((await board()).pending,1);
  for(const mid of [memberId,otherId])assert.equal((await boardRow(mid)).state,'PENDING');
  ok(await event(id,'RECONCILE_SENT'));
  for(const mid of [memberId,otherId]){
    const row=await boardRow(mid);
    assert.equal(row.state,'BLOCKED');
    assert.match(row.reason,/14 天/);
    assert.ok(row.contactAfter);
  }
  ok(await consent('STOP',ok(await read()).revision,'MANAGER'));
  for(const mid of [memberId,otherId]) assert.match((await boardRow(mid)).reason,/拒收/);
});

test('到店发生后首次关怀授权不转为护理授权，旧复核和登记快照均失效',async()=>{
  assert.equal((await consent('ALLOW_FIRST',0,'ADMIN',memberId,await firstProof())).status,409);
  await noVisits();
  ok(await consent('ALLOW_FIRST',0,'ADMIN',memberId,await firstProof()));
  const copy=ok(await firstDraft());
  const proofBefore=await firstProof();
  await db.packageUsage.create({data:{holdingId:prefix,requestKey:prefix+'chg',usedBy:prefix,usedByName:'虚构',usedAt:past(33),quantity:1}});
  assert.equal((await firstCheck(copy.id)).status,409);
  const ctx=ok(await read());
  assert.equal(ctx.scene,'FOLLOWUP');
  assert.equal(ctx.consent,'UNKNOWN');
  assert.equal(ctx.eligible,false);
  assert.equal((await consent('ALLOW_FIRST',1,'ADMIN',memberId,{...proofBefore,consentedAt:new Date().toISOString()})).status,409);
  assert.equal((await draft()).status,409);
  assert.equal((await boardRow()).state,'ACTION');
});

test('首次关怀错误模型内容只降级到安全问候，审核拒绝和生成期间撤回均停止',async()=>{
  await noVisits();
  ok(await consent('ALLOW_FIRST',0,'ADMIN',memberId,await firstProof()));
  for(mode of ['bad-first','timeout','local']){
    const result=ok(await firstDraft());
    assert.equal(result.source,'local');
    assert.equal(result.body,firstFallback.natural);
  }
  mode='review';
  assert.equal((await firstDraft()).status,422);
  mode=async()=>{ok(await consent('STOP',1,'MANAGER'));};
  assert.equal((await firstDraft()).status,409);
  assert.match((await boardRow()).reason,/拒收/);
});

test('百人工作台按状态分组，空候选不触发调用，受限授权与单人判定一致',async()=>{
  const scope=prefix+'-list-';
  try {
    await db.member.createMany({data:Array.from({length:110},(_,n)=>({
      id:scope+n,name:'虚构批量'+n,phone:String(13800000000+n),registrationDate:past(n%2===0?2:40)
    }))});
    await db.service.update({where:{id:serviceId},data:{outreachApprovedName:null}});
    ok(await consent());
    const before=await board('MANAGER');
    assert.equal(before.items.filter(r=>r.memberId.startsWith(scope) && r.state==='ACTION').length,55);
    assert.ok(!before.items.some(r=>r.state==='READY'));
    assert.equal(before.items.find(r=>r.memberId===memberId).needsLimited,true);
    assert.equal(calls.length,0);
    const ctx=ok(await read());
    ok(await consent('ALLOW_LIMITED',1,'ADMIN',memberId,{visitCheck:ctx.snapshot,
      noticeVersion:'wechat-limited-v1',consentedAt:new Date().toISOString()}));
    assert.equal((await boardRow()).state,'READY');
    assert.equal(ok(await read()).eligible,true);
    assert.equal((await find()).length,0);
  } finally {
    await db.member.deleteMany({where:{id:{startsWith:scope}}});
  }
});
