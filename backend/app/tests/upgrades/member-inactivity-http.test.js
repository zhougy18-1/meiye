import { before,after,test } from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import jwt from 'jsonwebtoken';
import db from '../../src/db/prisma.js';
import {credentialVersion} from '../../src/utils/shopIdentity.js';
const url=new URL(process.env.DATABASE_URL);
assert.equal(process.env.NODE_ENV,'test');assert.equal(url.hostname,'127.0.0.1');assert.equal(url.port,'13371');assert.equal(url.pathname,'/m77_upgrade_test_20261225');assert.equal(process.env.SMS_PROVIDER,'mock');assert.equal(process.env.WECHAT_MOCK_ENABLED,'false');
const base=process.env.M77_UPGRADE_API_BASE, prefix=`rank-${randomUUID().slice(0,8)}`, ids=['a','b','deleted','inactive'].map(x=>`${prefix}-${x}`);let tokens={};
const request=async(path,token=tokens.ADMIN)=>{const r=await fetch(base+path,{headers:token?{authorization:`Bearer ${token}`}:{}});return {status:r.status,body:await r.json(),cache:r.headers.get('cache-control')}};
const sign=u=>jwt.sign({id:u.id,username:u.username,role:u.role,credentialVersion:credentialVersion(u)},process.env.JWT_SECRET,{expiresIn:'1h'});
before(async()=>{
 for(const [role,username] of [['ADMIN',process.env.ADMIN_USERNAME],['MANAGER',process.env.MANAGER_USERNAME]])tokens[role]=sign(await db.user.findUniqueOrThrow({where:{username}}));
 for(const role of ['STYLIST','CASHIER']){const staffId=`${prefix}-${role}`;await db.staff.create({data:{id:staffId,name:'虚构排行员工',position:'测试',canPerformService:true}});const u=await db.user.create({data:{username:staffId,password:'unused-local-fixture',role,staffId}});tokens[role]=sign(u);}
 await db.member.createMany({data:ids.map((id,i)=>({id,name:`${prefix}虚构同名会员`,phone:`0000000000${i}`,status:i===2?'DELETED':i===3?'INACTIVE':'ACTIVE',registrationDate:new Date(Date.now()-(i+1)*86400000)}))});
 await db.transaction.create({data:{id:`${prefix}-tx`,memberId:ids[0],totalAmount:20,actualPaidAmount:20,discountAmount:0,paymentMethod:'CASH',transactionType:'NORMAL'}});
});
after(async()=>{
 await db.transaction.deleteMany({where:{id:{startsWith:prefix}}});await db.member.deleteMany({where:{id:{in:ids}}});
 const users=await db.user.findMany({where:{username:{startsWith:prefix}},select:{id:true}});await db.user.deleteMany({where:{id:{in:users.map(x=>x.id)}}});await db.staff.deleteMany({where:{id:{startsWith:prefix}}});await db.$disconnect();
});
test('DB-backed ranking includes no-balance and inactive members, excludes deleted list/search/count',async()=>{
 const r=await request(`/packages/inactivity?search=${prefix}`);assert.equal(r.status,200);assert.equal(r.body.total,3);assert.equal(r.body.items.some(x=>x.memberId===ids[2]),false);assert.equal(Object.values(r.body.counts).reduce((a,b)=>a+b,0),3);assert.ok(r.body.items.every(x=>x.name===`${prefix}虚构同名会员`));
 const a=r.body.items.find(x=>x.memberId===ids[0]);assert.equal(a.neverVisited,false);assert.equal(a.daysAbsent,0);
 const b=r.body.items.find(x=>x.memberId===ids[1]);assert.equal(b.neverVisited,true);assert.equal(b.hasRemaining,false);
});
test('owner and manager search full phone but list returns last4 only',async()=>{
 for(const token of [tokens.ADMIN,tokens.MANAGER]){const r=await request('/packages/inactivity?search=00000000000',token);assert.equal(r.status,200);assert.equal(r.body.items.length,1);assert.equal(r.body.items[0].phoneLast4,'0000');assert.equal(JSON.stringify(r.body).includes('00000000000'),false);}
});
test('full phone detail narrowly authorized and non-cacheable, deleted details excluded',async()=>{
 for(const token of [tokens.ADMIN,tokens.MANAGER]){const r=await request(`/packages/inactivity/${ids[0]}`,token);assert.equal(r.status,200);assert.equal(r.body.phone,'00000000000');assert.equal(r.cache,'no-store');assert.equal((await request(`/packages/inactivity/${ids[2]}`,token)).status,404);}
 const ordinary=await request(`/members/${ids[0]}`,tokens.MANAGER);assert.equal(ordinary.status,200);assert.notEqual(ordinary.body.phone,'00000000000');
});
test('stylist/cashier denied both endpoints, anonymous unauthorized, query validation',async()=>{
 for(const role of ['STYLIST','CASHIER'])for(const path of ['/packages/inactivity',`/packages/inactivity/${ids[0]}`])assert.equal((await request(path,tokens[role])).status,403);
 assert.equal((await request('/packages/inactivity',null)).status,401);
 for(const query of ['page=0','pageSize=101','tier=wrong','balance=wrong'])assert.equal((await request(`/packages/inactivity?${query}`)).status,400);
});
test('ranking and details do not change business rows',async()=>{
 const snapshot=async()=>JSON.stringify(await Promise.all([db.member.findMany({where:{id:{in:ids}},orderBy:{id:'asc'}}),db.transaction.findMany({where:{id:{startsWith:prefix}}}),db.packageUsage.count(),db.packageHolding.count()]));
 const before=await snapshot();await request(`/packages/inactivity?search=${prefix}&balance=without&pageSize=1&page=2`);await request(`/packages/inactivity/${ids[0]}`,tokens.MANAGER);assert.equal(await snapshot(),before);
});
test('real query aggregates multiple valid cards, separates pauses and ignores reversed latest usage',async()=>{
 const memberId=`${prefix}-mixed`, serviceId=`${prefix}-service`, planId=`${prefix}-plan`;
 const days=n=>new Date(Date.now()-n*86400000);
 try {
  await db.member.create({data:{id:memberId,name:`${prefix}多卡虚构会员`,registrationDate:days(90)}});
  await db.service.create({data:{id:serviceId,name:'模板当前项目',standardPrice:10}});
  await db.packagePlan.create({data:{id:planId,name:'虚构模板',serviceId,totalUses:10,price:10,createdBy:prefix}});
  for(const [i,status,remainingUses,expiresAt] of [[0,'ACTIVE',3,null],[1,'ACTIVE',4,null],[2,'PAUSED',5,null],[3,'ACTIVE',8,days(1)],[4,'VOID',9,null],[5,'REFUNDED',9,null]]) {
   await db.packageHolding.create({data:{id:`${prefix}-holding-${i}`,memberId,planId,planName:'虚构历史卡',serviceIdSnapshot:serviceId,serviceNameSnapshot:'售出时虚构项目',planActiveSnapshot:true,totalUses:10,remainingUses,paidAmount:10,paymentMethod:'CASH',status,expiresAt,createdBy:prefix,createdByName:prefix,requestKey:`${prefix}-purchase-${i}`}});
  }
  for(const [i,usedAt,reversedAt] of [[0,days(2),null],[1,days(1),days(0)]])await db.packageUsage.create({data:{holdingId:`${prefix}-holding-4`,requestKey:`${prefix}-usage-${i}`,usedAt,usedBy:prefix,usedByName:prefix,staffName:'虚构快照美容师',reversedAt}});
  const r=await request(`/packages/inactivity?search=${encodeURIComponent(`${prefix}多卡`)}`);assert.equal(r.status,200);assert.equal(r.body.total,1);
  const row=r.body.items[0];assert.equal(row.remainingUses,7);assert.equal(row.cardCount,2);assert.equal(row.pausedUses,5);assert.equal(row.pausedCardCount,1);assert.equal(row.daysAbsent,2);assert.equal(row.lastServiceName,'售出时虚构项目');assert.equal(row.lastStaffName,'虚构快照美容师');
  assert.equal((await request(`/packages/inactivity?search=${encodeURIComponent(`${prefix}多卡`)}&balance=without`)).body.total,0);
 } finally {
  await db.packageUsage.deleteMany({where:{holding:{memberId}}});await db.packageHolding.deleteMany({where:{memberId}});await db.packagePlan.deleteMany({where:{id:planId}});await db.service.deleteMany({where:{id:serviceId}});await db.member.deleteMany({where:{id:memberId}});
 }
});
