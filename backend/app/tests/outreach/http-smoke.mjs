// Run only against the freshly rehearsed, disposable MySQL instance. No production .env.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import bcrypt from 'bcryptjs';
const input=process.env, url=new URL(input.DATABASE_URL);
assert.equal(input.NODE_ENV,'test');
assert.equal(input.M77_AI_ENABLED,'false');
assert.ok(!input.M77_AI_KEY && !existsSync('.env') && !input.NODE_OPTIONS);
assert.equal(url.protocol+'//'+url.host+url.pathname+url.search+url.hash,'mysql://127.0.0.1:13439/m77_ai_test');
const {default:db}=await import('../../src/db/prisma.js');
const token=()=>randomBytes(32).toString('hex');
const prefix='qa-'+randomUUID().slice(0,10);
const roles=['ADMIN','MANAGER','STYLIST','CASHIER'], sessions={};
const env={PATH:input.PATH, NODE_ENV:'test', DATABASE_URL:input.DATABASE_URL, LOG_LEVEL:'silent',
  HOST:'127.0.0.1',PORT:'13372',TRUST_PROXY:'127.0.0.1',M77_AI_ENABLED:'false',WECHAT_MOCK_ENABLED:'false',
  ADMIN_USERNAME:prefix+'ADMIN',MANAGER_USERNAME:prefix+'MANAGER',ADMIN_PASSWORD:token().slice(0,26),
  JWT_SECRET:token(),SESSION_SECRET:token(),SMS_LOGIN_SECRET:token(),SMS_ENABLED:'true',
  SMS_PROVIDER:'mock',SMS_LOGIN_PROVIDER:'mock'};
const base='http://127.0.0.1:13372/api';
const endpoint=async(role,method,path,body,status=200,cookie)=>{
  const response=await fetch(base+path,{method,redirect:'error',signal:AbortSignal.timeout(8000),
    headers:{...(body && {'content-type':'application/json'}),...(sessions[role] && {authorization:'Bearer '+sessions[role].access}),
      ...(cookie && {cookie})},body:JSON.stringify(body)});
  assert.equal(response.status,status,[role,method,path,response.status,'expected',status].join(' '));
  return response;
};
const ai=async(role,method,path,body,status)=>(await endpoint(role,method,'/ai'+path,body,status)).json();
const owner='ADMIN', manager='MANAGER';
let server;
try {
  const [info]=await db.$queryRaw`SELECT VERSION() AS v`;
  assert.match(info.v,/^8[.]/);
  assert.equal((await db.member.findUniqueOrThrow({where:{id:'m77probe'}})).name,'虚构迁移探针');
  assert.equal(await db.user.count(),0);
  assert.equal(await db.member.count(),1);
  assert.equal((await db.outreachPolicy.findUniqueOrThrow({where:{id:1}})).modelEnabled,false);
  const passwords={};
  for(const role of roles){
    const staffId=prefix+role;
    if(['STYLIST','CASHIER'].includes(role))await db.staff.create({data:{id:staffId,name:'虚构员工',position:role}});
    passwords[role]=role===owner?env.ADMIN_PASSWORD:token().slice(0,26);
    await db.user.create({data:{username:prefix+role,role,password:await bcrypt.hash(passwords[role],10),
      ...(['STYLIST','CASHIER'].includes(role) && {staffId})}});
  }
  server=spawn(process.execPath,['--import','tsx','src/server.js'],{env,stdio:['ignore','pipe','ignore']});
  let ready=false;
  server.stdout.on('data',chunk=>{if(chunk.toString().includes('服务器启动成功'))ready=true;});
  for(let n=0;!ready && n<120 && server.exitCode===null;n++)await delay(100);
  assert.ok(ready,'Local test server could not start');
  for(const role of roles){
    const res=await endpoint(null,'POST','/auth/login',{username:prefix+role,password:passwords[role]});
    const header=res.headers.getSetCookie().find(v=>v.startsWith('refreshToken='));
    assert.ok(header && /httponly/i.test(header));
    const cookie=header.split(';')[0];
    assert.ok((await res.json()).accessToken);
    const refresh=await endpoint(null,'POST','/auth/refresh',{},200,cookie);
    const access=(await refresh.json()).accessToken;
    assert.ok(access);
    sessions[role]={access,cookie};
  }
  const id=prefix+'member', serviceId=prefix+'service', path='/outreach/'+id;
  await db.member.create({data:{id,name:'虚构验收',phone:'13900000099'}});
  await db.service.create({data:{id:serviceId,name:'虚构清洁',outreachApprovedName:'虚构清洁',standardPrice:20}});
  await db.transaction.create({data:{id:prefix,memberId:id,transactionTime:new Date(Date.now()-38*86400000),
    transactionType:'NORMAL',totalAmount:20,actualPaidAmount:20,discountAmount:0,paymentMethod:'CASH',
    items:{create:{id:prefix,serviceId,quantity:1,price:20}}}});
  const params={memberId:id,serviceId,tone:'brief',requestKey:randomUUID(),snapshot:'0'.repeat(64)};
  const check={uses:false,staff:false,serviceId};
  const policy={enabled:true,modelEnabled:false,revision:99999};
  for(const role of [...roles,'ANON']){
    for(const [method,route,body,allowed,ownerOnly] of [
      ['GET','/settings',undefined,200,true],['PUT','/settings',{},400,true],
      ['POST','/settings/test',{revision:(await db.outreachPolicy.findUniqueOrThrow({where:{id:1}})).revision},409,true],
      ['GET','/workbench',undefined,200],['GET',path,undefined,200],['GET','/pending',undefined,200],['GET','/usage',undefined,200,true],
      ['PATCH',path,{action:'REPLY',revision:0},409],['PATCH','/policy',policy,409,true],
      ['POST','/copy',params,409],['POST','/copy/absent/check',check,404],
      ['POST','/copy/absent/event',{action:'COPIED'},404]]){
      const status=role==='ANON'?401:role===owner || (role===manager && !ownerOnly)?allowed:403;
      await ai(role,method,route,body,status);
    }
  }
  const current=await ai(owner,'GET','/settings');
  assert.ok(!current.keySaved && !current.masterReady && !current.canTest && !current.serverEnabled);
  const fields=['provider','workspace','model','revision','tierMask','dailySendLimit','replyHours','intervalDays','dailyCents','monthlyCents','imageRatio'];
  const update={...Object.fromEntries(fields.map(k=>[k,current[k]])),keyAction:'keep'};
  const sentinel='sk-'+token();
  const denied=await ai(owner,'PUT','/settings',{...update,keyAction:'replace',workspace:'llm-test',apiKey:sentinel},409);
  assert.ok(!JSON.stringify(denied).includes(sentinel));
  const saved=await ai(owner,'PUT','/settings',{...update,dailyCents:50});
  assert.ok(saved.dailyCents===50 && !saved.enabled && !saved.modelEnabled);
  assert.ok(!JSON.stringify(await db.actionLog.findMany({where:{path:'/api/ai/settings'}})).includes(sentinel));
  const usage=await ai(owner,'GET','/usage');
  assert.equal(usage.configured,false);
  assert.equal(usage.policy.enabled,false);
  const revision=usage.policy.revision;
  await ai(owner,'PATCH','/policy',{...policy,revision,modelEnabled:true},409);
  const on=await ai(owner,'PATCH','/policy',{...policy,revision});
  const grant={action:'ALLOW',revision:0,source:'IN_STORE',noticeVersion:'wechat-v2',evidenceRef:prefix,
    consentedAt:new Date().toISOString(),consentCheck:(await ai(owner,'GET',path)).consentCheck};
  await ai(manager,'PATCH',path,grant,403);
  await ai(owner,'PATCH',path,grant);
  // Verify the same workbench and grant payload through real authenticated HTTP.
  const firstId=prefix+'first', firstPath='/outreach/'+firstId;
  await db.member.create({data:{id:firstId,name:'虚构关怀',phone:'13900000089',
    registrationDate:new Date(Date.now()-38*86400000)}});
  const initial=await ai(owner,'GET',firstPath);
  assert.equal(initial.state,'ACTION');
  const firstGrant={...grant,action:'ALLOW_FIRST',noticeVersion:'wechat-first-v1',evidenceRef:prefix+'-first',
    consentCheck:initial.consentCheck,visitCheck:initial.snapshot};
  await ai(manager,'PATCH',firstPath,firstGrant,403);
  await ai(owner,'PATCH',firstPath,firstGrant);
  const workbench=await ai(manager,'GET','/workbench');
  assert.equal(workbench.items.find(r=>r.memberId===firstId).state,'READY');
  const firstCopy=await ai(manager,'POST','/copy',{memberId:firstId,tone:'brief',requestKey:randomUUID(),
    snapshot:(await ai(manager,'GET',firstPath)).snapshot});
  assert.equal(firstCopy.scene,'FIRST_CARE');
  assert.equal(firstCopy.source,'local');
  assert.doesNotMatch(firstCopy.body,/上次|项目|护理|到店|次数|美容师/);
  await ai(manager,'POST','/copy/'+firstCopy.id+'/check',{uses:false,staff:false});
  await ai(manager,'POST','/copy/'+firstCopy.id+'/event',{action:'DISMISS',reason:'CHECKED_UNSENT'});
  const draft=async (role,status)=>ai(role,'POST','/copy',{...params,requestKey:randomUUID(),
    snapshot:(await ai(role,'GET',path)).snapshot},status);
  const held=await draft(owner);
  const disabled=await ai(owner,'PATCH','/policy',{enabled:false,modelEnabled:false,revision:on.revision});
  for(const role of [owner,manager]){
    assert.match((await draft(role,409)).message,/尚未开启/);
  }
  assert.match((await ai(owner,'POST','/copy/'+held.id+'/check',check,409)).message,/尚未开启/);
  const reopened=await ai(owner,'PATCH','/policy',{...policy,revision:disabled.revision});
  const a=await draft(owner),b=await draft(manager);
  assert.equal(a.source,'local');assert.equal(b.source,'local');
  await ai(manager,'POST','/copy/'+b.id+'/check',check);
  await ai(manager,'POST','/copy/'+b.id+'/event',{action:'COPIED'});
  const off=await ai(owner,'PATCH','/policy',{enabled:false,modelEnabled:false,revision:reopened.revision});
  assert.equal(off.enabled,false);
  await ai(manager,'PATCH',path,{action:'STOP',revision:1,source:'STAFF_RELAY'});
  await ai(manager,'POST','/copy/'+b.id+'/event',{action:'SENT_MANUALLY'});
  assert.equal((await ai(owner,'GET',path)).consent,'OPTED_OUT');
  assert.equal((await ai(owner,'GET','/pending')).sent,1);
  await draft(owner,409);
  await ai(owner,'POST','/copy/'+a.id+'/check',check,409);
  assert.equal(await db.aiCall.count({where:{model:{not:null}}}),0);
  for(const role of roles){
    const {cookie}=sessions[role];
    await endpoint(role,'POST','/auth/logout',{},200,cookie);
    await endpoint(null,'POST','/auth/refresh',{},401,cookie);
  }
  console.log('HTTP login, HttpOnly refresh, 5 identities x 12 endpoints, FIRST_CARE + FOLLOWUP local copy, off/stop/receipt, logout OK');
  execFileSync(process.execPath,['--import','tsx','--test','--test-concurrency=1',
    'tests/foundation/checkout-http.test.js','tests/foundation/phone-login-http.test.js'],{env,stdio:'inherit'});
  // The first public config read creates a captcha-enabled row. Verify this
  // after the existing login fixtures, which require a pristine test database.
  const publicConfig=await (await endpoint(null,'GET','/configs')).text();
  assert.doesNotMatch(publicConfig,/sealedKey|apiKey|keyMask|masterReady|dailyCents|qwen3/);
  assert.equal(JSON.parse(publicConfig).enableLoginCaptcha,true);
  console.log('Public config excludes AI settings and initializes captcha OK');
} finally {
  if(server && server.exitCode===null){const exited=once(server,'exit');server.kill('SIGTERM');await exited;}
  await db.$disconnect();
}
