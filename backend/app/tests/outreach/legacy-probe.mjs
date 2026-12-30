// Run from a temporary checkout of v1.0.12 with its own generated Prisma client.
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
const url=new URL(process.env.DATABASE_URL);
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.port,'13439');
assert.equal(url.pathname,'/m77_ai_test');
assert.equal(process.env.NODE_ENV,'test');
assert.equal(process.env.M77_AI_ENABLED,'false');
const base=pathToFileURL(process.cwd()+'/src/');
const {default:db}=await import(new URL('db/prisma.js',base));
const {default:members}=await import(new URL('routes/members.js',base));
const {queryMemberInactivity}=await import(new URL('services/memberInactivity.js',base));
assert.equal(db.aiCall,undefined,'Must use the old generated client');
const app=Fastify(), marker='qa-'+randomUUID();
app.decorate('authenticate',async req=>{req.user={id:marker,role:'ADMIN',username:'虚构老板'};return true;});
app.decorate('hasRole',()=>async()=>{});
app.addHook('onRequest',app.authenticate);
app.register(members,{prefix:'/api/members'});
const invoke=async(method,path,payload)=>{
  const r=await app.inject({method,url:'/api/members'+path,payload});
  assert.equal(r.statusCode,200,r.body);return r.json();
};
let id;
try {
  const existing=process.env.M77_QA_MEMBER;
  if(existing){
    assert.match(existing,/^fixture-[a-f0-9]{8}-member$/);
    assert.equal((await invoke('GET','/'+existing)).name,'虚构会员');
    await invoke('DELETE','/'+existing);
    if(process.env.M77_QA_PURGE==='1')await invoke('DELETE','/'+existing+'/purge');
    else await invoke('POST','/'+existing+'/restore');
    console.log('v1.0.12 changed the previously authorized synthetic profile');
  } else {
  id=(await invoke('POST','',{name:'虚构旧版',phone:'00000000000'})).id;
  assert.equal((await invoke('GET','/'+id)).name,'虚构旧版');
  await invoke('PUT','/'+id,{name:'虚构修改',phone:'00000000000'});
  assert.ok((await queryMemberInactivity(db,{search:'虚构修改'})).items.some(r=>r.memberId===id));
  await invoke('DELETE','/'+id);
  await invoke('POST','/'+id+'/restore');
  assert.equal((await invoke('GET','/'+id)).status,'ACTIVE');
  await invoke('DELETE','/'+id);
  await invoke('DELETE','/'+id+'/purge');
  assert.equal((await db.member.findUnique({where:{id}})).phone,null);
  console.log('v1.0.12 member create/read/update/ranking/deactivate/restore/purge OK');
  }
} finally {
  await app.close();
  if(id)await db.member.delete({where:{id}});
  await db.actionLog.deleteMany({where:{actorId:marker}});
  await db.$disconnect();
}
