// Run between mysql8-rehearsal.mjs and http-smoke.mjs, on disposable fixtures only.
import {before,after,afterEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync,chmodSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import Fastify from 'fastify';
import outreachRoutes from '../../src/routes/outreach.js';
import {readMaster} from '../../src/services/aiSettings.js';
import {fallback} from '../../src/services/outreachWriter.js';
import {logRequest} from '../../src/utils/logRequest.js';
import {contactHistory} from '../../src/services/outreachPolicy.js';
import {getOutreachEligibility,DAY} from '../../src/services/outreachContext.js';

const url=new URL(process.env.DATABASE_URL);
assert.equal(url.protocol+'//'+url.host+url.pathname+url.search+url.hash,'mysql://127.0.0.1:13439/m77_ai_test');
assert.equal(process.env.NODE_ENV,'test');
assert.equal(process.env.M77_AI_ENABLED,'false');
assert.ok(!process.env.M77_AI_MASTER_KEY_FILE && !process.env.M77_AI_KEY);
const {default:db}=await import('../../src/db/prisma.js');
const id='settings-'+randomUUID(), key='sk-'+randomBytes(20).toString('hex'),master=randomBytes(32);
let initial,oldPolicy,logs='',sent=[],response;
const fake=async (url,config)=>{
  sent.push({url,config});
  return response();
};
const apps=[];
function client(options={}) {
  const app=Fastify({logger:{serializers:{req:logRequest},stream:{write(line){logs+=line;}}}});
  app.decorate('authenticate',async(req,reply)=>{
    const role=req.headers.role;
    if(role==='ANON')return reply.code(401).send({message:'登录'});
    req.user={id,username:'虚构老板',role};
    return true;
  });
  app.register(outreachRoutes,{prefix:'/api/ai',db,runtime:{master,enabled:true,...options,transport:fake}});
  apps.push(app);
  return async (method,path,payload,status=200,role='ADMIN')=>{
    const res=await app.inject({method,url:'/api/ai'+path,headers:{role,...(payload && {'content-type':'application/json'})},payload});
    if(Array.isArray(status))assert.ok(status.includes(res.statusCode));
    else assert.equal(res.statusCode,status,method+' '+path);
    assert.ok(!res.body.includes(key) && !res.body.includes('sealedKey'));
    assert.equal(res.headers['cache-control'],'no-store');
    return res.json();
  };
}
const api=client(), state=()=>api('GET','/settings');
const save=async(patch={},status=200,send=api)=>{
  const row=await state();
  const fields=['provider','workspace','model','revision','tierMask','dailySendLimit','replyHours','intervalDays','dailyCents','monthlyCents','imageRatio'];
  return send('PUT','/settings',{...Object.fromEntries(fields.map(k=>[k,row[k]])),keyAction:'keep',...patch},status);
};
const credential={workspace:'llm-demo',apiKey:key,keyAction:'replace'};
const change=(revision,status=200)=>api('PATCH','/policy',{revision,enabled:true,modelEnabled:true},status);
const probe=(revision,status=200,send=api)=>send('POST','/settings/test',{revision},status);
const current=()=>db.aiSettings.findUniqueOrThrow({where:{id:1}});
before(async()=>{
  const [info]=await db.$queryRawUnsafe('SELECT VERSION() AS version');
  assert.match(info.version,/^8\./);
  assert.equal(await db.user.count(),0);
  assert.equal(await db.member.count(),1);
  assert.equal((await db.member.findUniqueOrThrow({where:{id:'m77probe'}})).name,'虚构迁移探针');
  const config=await current(),p=await db.outreachPolicy.findUniqueOrThrow({where:{id:1}});
  assert.ok(!config.sealedKey && !p.enabled && !p.modelEnabled);
  initial=config;
  oldPolicy=p;
});
afterEach(async()=>{
  if(!initial)return;
  const audit=await db.actionLog.findMany({where:{actorId:id}});
  const clean=!logs.includes(key) && !JSON.stringify(audit).includes(key) && !JSON.stringify(audit).includes('sealedKey');
  await db.outreachConsentEvent.deleteMany({where:{recordedBy:id}});
  await db.aiCall.deleteMany({where:{actorId:id}});
  await db.actionLog.deleteMany({where:{actorId:id}});
  await db.transaction.deleteMany({where:{memberId:id}});
  await db.member.deleteMany({where:{id}});
  await db.aiSettings.update({where:{id:1},data:initial});
  await db.outreachPolicy.update({where:{id:1},data:oldPolicy});
  sent=[];logs='';response=undefined;
  assert.ok(clean,'Credential or ciphertext in logs / audit');
});
after(async()=>{await Promise.all(apps.map(app=>app.close()));await db.$disconnect();});

test('主密钥只读独立文件，拒绝相对路径、宽权限、软链接与错误长度',()=>{
  const dir=mkdtempSync(join(tmpdir(),'m77-fake-master-')),path=join(dir,'key');
  try {
    assert.equal(readMaster('key'),null);
    writeFileSync(path,'bad',{mode:0o600});
    assert.equal(readMaster(path),null);
    writeFileSync(path,master.toString('base64')+'\n');
    assert.ok(readMaster(path).equals(master));
    symlinkSync(path,path+'.link');assert.equal(readMaster(path+'.link'),null);
    chmodSync(path,0o644);assert.equal(readMaster(path),null);
  } finally{rmSync(dir,{recursive:true,force:true});}
});
test('三接口独立鉴权，错误 JSON 与额外字段均无回显，缺失主密钥不存不调',async()=>{
  for(const role of ['ANON','CASHIER','STYLIST','MANAGER']){
    for(const [method,path] of [['GET','/settings'],['PUT','/settings'],['POST','/settings/test']])
      await api(method,path,method==='GET'?undefined:{apiKey:key},role==='ANON'?401:403,role);
  }
  await api('PUT','/settings','{"apiKey":"'+key+'"bad}',400);
  for (const patch of [{apiKey:key},{tierMask:16},{tierMask:0},{intervalDays:0},{dailySendLimit:51},
    {dailyCents:'1'},{monthlyCents:-1},{replyHours:0},{workspace:'llm-ab.example.com'},
    {model:'constructor'},{provider:'other'},{enabled:true},{imageRatio:'other'}, {...credential,workspace:''}])
    await save(patch,400);
  const missing=client({master:null});
  await save(credential,409,missing);
  const s=await save({imageRatio:'1:1'},200,missing);
  assert.equal(s.masterReady,false);assert.equal(s.imageRatio,'1:1');
  await probe(s.revision,409,missing);await change(s.revision,409);
  assert.equal((await current()).sealedKey,null);assert.equal(sent.length,0);
});
test('随机密文、脱敏、保留、跨供应商隔离、主密钥损坏与清除',async()=>{
  const s=await save(credential);
  assert.equal(s.keyMask,'•••• '+key.slice(-4));assert.ok(!s.modelEnabled && !s.enabled);
  const a=(await current()).sealedKey;
  assert.ok(a.startsWith('v1.') && !a.includes(key));
  await save({intervalDays:17});assert.equal((await current()).sealedKey,a);
  await save(credential);assert.notEqual((await current()).sealedKey,a);
  await save({provider:'deepseek',model:'deepseek-flash',workspace:''},409);
  await save({workspace:'llm-different'},409);
  const wrong=client({master:randomBytes(32)});
  const locked=await wrong('GET','/settings');
  assert.ok(!locked.configured && locked.keySaved && !locked.keyMask);
  await save(credential,409,wrong);
  await probe(locked.revision,409,wrong);
  await db.aiSettings.update({where:{id:1},data:{workspace:'llm-changed'}});
  assert.equal((await state()).configured,false);
  await probe(locked.revision,409);
  const clear=await save({keyAction:'clear'});
  assert.ok(!clear.keySaved && !clear.configured);
  assert.equal((await current()).sealedKey,null);
  assert.equal(sent.length,0);
});
test('并发保存仅一次成功，旧页面不能试连或误开启，审计没有密钥',async()=>{
  const {revision}=await state();
  const submit=()=>save({...credential,revision},[200,409]);
  const results=await Promise.all([submit(),submit()]);
  assert.equal(results.filter(r=>r.keySaved).length,1);
  assert.equal((await state()).revision,revision+1);
  await save({revision},409);await probe(revision,409);await change(revision,409);
  const entries=await db.actionLog.findMany({where:{actorId:id}});
  assert.equal(entries.length,1);assert.equal(entries[0].afterState.keyAction,'replace');
  assert.equal(sent.length,0);
});
test('两家仅测试目录，拒绝重定向和错误透传，服务器禁用时零请求',async()=>{
  const s=await save(credential);
  const off=client({enabled:false});
  await probe(s.revision,409,off);
  assert.equal((await off('GET','/settings')).configured,false);
  assert.equal(sent.length,0);
  response=()=>Response.json({success:true,output:{models:[{model:s.model}]}});
  assert.deepEqual(await probe(s.revision),{ok:true,listed:true});
  assert.match(sent[0].url,/^https:\/\/llm-demo\.cn-beijing\.maas\.aliyuncs\.com\/api\/v1\/models\?/);
  const on=await change(s.revision);
  assert.equal(on.modelEnabled,true);
  const d=await save({...credential,workspace:'',provider:'deepseek',model:'deepseek-flash'});
  assert.equal(d.modelEnabled,false);
  response=()=>Response.json({data:[{id:'other'}]});
  assert.deepEqual(await probe(d.revision),{ok:true,listed:false});
  assert.equal(sent[1].url,'https://api.deepseek.com/models');
  response=()=>new Response(key,{status:401});
  assert.equal((await probe(d.revision)).reason,'AUTH');
  response=()=>{throw Error(key);};
  assert.equal((await probe(d.revision)).reason,'NETWORK');
  for(const {config} of sent){
    assert.equal(config.method,'GET');assert.equal(config.body,undefined);
    assert.equal(config.redirect,'error');assert.ok(config.headers.Authorization==='Bearer '+key);
  }
  assert.equal((await state()).usage.month,0);
});
const member=()=>api('GET','/outreach/'+id);
async function fixture() {
  await db.member.create({data:{id,name:'虚构会员',phone:'13900000001'}});
  await db.transaction.create({data:{id,memberId:id,transactionTime:new Date(Date.now()-38*DAY),
    transactionType:'NORMAL',totalAmount:20,actualPaidAmount:20,discountAmount:0,paymentMethod:'CASH'}});
  const allow=async(action,noticeVersion,revision)=>{
    const ctx=await member();
    await api('PATCH','/outreach/'+id,{action,revision,noticeVersion,consentCheck:ctx.consentCheck,
      ...(revision && {visitCheck:ctx.snapshot}),source:'IN_STORE',consentedAt:new Date().toISOString(),
      evidenceRef:'qa-'+randomBytes(14).toString('hex').replace(/\d/g,'x')});
  };
  await allow('ALLOW','wechat-v2',0);
  await new Promise(resolve=>setTimeout(resolve,10));
  await allow('ALLOW_LIMITED','wechat-limited-v1',1);
}
test('阶梯、未回时间、最短间隔和全店名额由后端实际执行，旧草稿失效',async()=>{
  await fixture();
  const s=await save({...credential,tierMask:8,intervalDays:22,replyHours:72,dailySendLimit:1});
  await change(s.revision);
  assert.match((await member()).reason,/此档/);
  const queue=await api('GET','/pending');assert.deepEqual(queue.tiers,['risk']);assert.equal(queue.limit,1);
  const p=await save({tierMask:12,dailySendLimit:0});
  assert.match((await member()).reason,/名额/);
  const old=(await member()).snapshot;
  await save({dailySendLimit:1});
  const c=await member();assert.equal(c.eligible,true);assert.notEqual(old,c.snapshot);assert.equal(c.replyHours,72);
  await api('POST','/copy',{memberId:id,requestKey:randomUUID(),tone:'brief',snapshot:old},409);
  const now=new Date(),visit={tier:'risk',daysAbsent:100},pref={consent:'OPTED_IN',consentAt:now,evidenceRef:'qa',lastSentAt:new Date(+now-21*DAY)};
  assert.match(getOutreachEligibility({status:'ACTIVE',visit,pref,policy:p},now),/22 天/);
  const stub={outreachConsentEvent:{findMany:async()=>[]},aiCall:{findMany:async()=>[{sentAt:new Date(+now-2*DAY)}],findFirst:async()=>null}};
  assert.equal((await contactHistory(stub,{id},visit,now,null,p)).pref.silentCount,0);
  assert.equal((await contactHistory(stub,{id},visit,new Date(+now+DAY),null,p)).pref.silentCount,1);
});
test('双预算并发预占，模型请求无会员信息，超额转本地，统计和零预算生效',async()=>{
  await fixture();
  const s=await save({...credential,provider:'deepseek',model:'deepseek-v4-pro',workspace:'',dailyCents:3,monthlyCents:10});
  await change(s.revision);
  const generate=async()=>api('POST','/copy',{memberId:id,requestKey:randomUUID(),tone:'brief',snapshot:(await member()).snapshot});
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  response=async()=>{
    entered.resolve();
    await release.promise;
    return Response.json({choices:[{message:{content:JSON.stringify({body:fallback.brief})}}],
      usage:{prompt_tokens:500,completion_tokens:100}});
  };
  const first=generate();
  try{
    await Promise.race([entered.promise,first.then(()=>assert.fail('no simulated request'))]);
    assert.equal((await state()).usage.reserved,25344);
    assert.equal((await generate()).source,'local');
    assert.equal(sent.length,1);
  } finally {release.resolve();}
  assert.equal((await first).source,'model');
  assert.equal(sent[0].url,'https://api.deepseek.com/chat/completions');
  const body=sent[0].config.body;
  assert.doesNotMatch(body,/13900000001|虚构会员|sk-/);
  assert.ok(!body.includes(id));assert.equal(JSON.parse(body).thinking.type,'disabled');
  const usage=(await state()).usage;
  assert.equal(usage.used,7200);assert.equal(usage.dailyUsed,7200);assert.equal(usage.local,1);
  await save({dailyCents:10,monthlyCents:3});
  assert.equal((await generate()).source,'local');
  const disabled=await save({monthlyCents:0});
  assert.equal(disabled.modelEnabled,false);await change(disabled.revision,409);
  assert.equal((await generate()).source,'local');assert.equal(sent.length,1);
});
