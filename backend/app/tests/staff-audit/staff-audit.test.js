import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

test('staff, account and authentication audit is fail-closed and excludes secrets', async () => {
  const u = new URL(process.env.DATABASE_URL || '');
  assert.equal(process.env.NODE_ENV,'test'); assert.equal(u.hostname,'127.0.0.1'); assert.equal(u.port,'13371'); assert.equal(u.pathname,'/m77_staff_audit_test');
  const { default: db } = await import('../../src/db/prisma.js');
  const { default: bcrypt } = await import('bcryptjs');
  const base='http://127.0.0.1:13452/api', suffix=randomUUID(), username=`staff-${suffix}`, pass='temporary-test-password-777', ownerUsername=process.env.ADMIN_USERNAME, managerUsername=process.env.MANAGER_USERNAME, ownerPass='test-only-owner-password-234';
  let ip=1;
  const call=(path,method='GET',data,token,cookie)=>fetch(base+path,{method,headers:{'x-forwarded-for':`10.91.0.${ip++}`,...(data?{'content-type':'application/json'}:{}),...(token?{authorization:`Bearer ${token}`}:{ }),...(cookie?{cookie}:{})},...(data?{body:JSON.stringify(data)}:{})});
  const fail = async path => db.$executeRawUnsafe(`CREATE TRIGGER staff_audit_inject BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path = '${path}' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'test audit failure'; END IF; END`);
  const clear = () => db.$executeRawUnsafe('DROP TRIGGER IF EXISTS staff_audit_inject');
  let staffId, userId;
  try {
    await db.user.upsert({where:{username:ownerUsername},update:{password:await bcrypt.hash(ownerPass,10),role:'ADMIN',active:true},create:{username:ownerUsername,password:await bcrypt.hash(ownerPass,10),role:'ADMIN',active:true}});
    await db.user.upsert({where:{username:managerUsername},update:{password:await bcrypt.hash('test-only-manager-password-234',10),role:'MANAGER',active:true},create:{username:managerUsername,password:await bcrypt.hash('test-only-manager-password-234',10),role:'MANAGER',active:true}});
    const login=await call('/auth/login','POST',{username:ownerUsername,password:ownerPass}); assert.equal(login.status,200); const token=(await login.json()).accessToken;
    await fail('business:staff-create');
    assert.ok((await call('/staff','POST',{name:`虚构-${suffix}`,position:'美容师'},token)).status>=500);
    assert.equal(await db.staff.count({where:{name:`虚构-${suffix}`}}),0); await clear();
    const created=await call('/staff','POST',{name:`虚构-${suffix}`,position:'美容师',phone:'13800000000'},token); assert.equal(created.status,200); staffId=(await created.json()).id;
    await fail('business:staff-update'); assert.ok((await call(`/staff/${staffId}`,'PUT',{position:'店长'},token)).status>=500);
    assert.equal((await db.staff.findUnique({where:{id:staffId}})).position,'美容师'); await clear();
    assert.equal((await call(`/staff/${staffId}`,'PUT',{position:'店长'},token)).status,200);
    let log=await db.actionLog.findFirst({where:{path:'business:staff-update',targetId:staffId}}); assert.equal(log.beforeState.position,'美容师'); assert.equal(log.afterState.position,'店长');
    await fail('business:account-create'); assert.ok((await call('/users/staff-accounts','POST',{username,password:pass,role:'STYLIST',staffId},token)).status>=500); assert.equal(await db.user.count({where:{username}}),0); await clear();
    const createdUser=await call('/users/staff-accounts','POST',{username,password:pass,role:'STYLIST',staffId},token); assert.equal(createdUser.status,200); userId=(await createdUser.json()).id;
    for (const [path,endpoint,body,check] of [
      ['business:account-active',`/users/staff-accounts/${userId}`,{active:false}, async()=>assert.equal((await db.user.findUnique({where:{id:userId}})).active,true)],
      ['business:account-phone-binding','/users/phone-binding',{userId,phone:'13900000000',ownerPassword:ownerPass},async()=>assert.equal((await db.user.findUnique({where:{id:userId}})).phone,null)],
      ['business:account-password-reset',`/users/staff-accounts/${userId}/password`,{ownerPassword:ownerPass,newPassword:'other-test-password-777'},async()=>assert.equal((await call('/auth/login','POST',{username,password:pass})).status,200)],
      ['business:account-manager-password','/users/manager/password',{ownerPassword:ownerPass,newPassword:'different-test-manager-password'},async()=>assert.equal((await call('/auth/login','POST',{username:managerUsername,password:'test-only-manager-password-234'})).status,200)],
      ['business:account-password-change','/users/password',{oldPassword:ownerPass,newPassword:'other-test-owner-password'},async()=>assert.equal((await call('/auth/login','POST',{username:ownerUsername,password:ownerPass})).status,200)],
    ]) {
      await fail(path); assert.ok((await call(endpoint,'PATCH',body,token)).status>=500,path); await check(); await clear();
    }
    assert.equal((await call(`/users/staff-accounts/${userId}`,'PATCH',{active:false},token)).status,200);
    log=await db.actionLog.findFirst({where:{path:'business:account-active',targetId:userId}}); assert.equal(log.beforeState.active,true); assert.equal(log.afterState.active,false);
    await db.refreshToken.deleteMany({where:{userId}}); await db.user.delete({where:{id:userId}}); userId=null;
    assert.equal((await call(`/staff/${staffId}`,'PUT',{status:'INACTIVE'},token)).status,200);
    await fail('business:staff-delete'); assert.ok((await call(`/staff/${staffId}`,'DELETE',null,token)).status>=500); assert.ok(await db.staff.findUnique({where:{id:staffId}})); await clear();
    assert.equal((await call(`/staff/${staffId}`,'DELETE',null,token)).status,200); staffId=null;
    const before=await db.refreshToken.count();
    await fail('auth:login'); assert.ok((await call('/auth/login','POST',{username:ownerUsername,password:ownerPass})).status>=500); assert.equal(await db.refreshToken.count(),before); await clear();
    assert.equal((await call('/auth/login','POST',{username:ownerUsername,password:'wrong-password'})).status,401);
    const rows=await db.actionLog.findMany(); const serialized=JSON.stringify(rows);
    for (const secret of [pass,ownerPass,'wrong-password','13800000000','13900000000','other-test-password-777']) assert.ok(!serialized.includes(secret), 'audit must omit secrets');
    assert.ok(rows.some(x=>x.path==='/api/auth/login'&&x.statusCode===401));
  } finally {
    await clear(); if(userId){await db.refreshToken.deleteMany({where:{userId}}); await db.user.deleteMany({where:{id:userId}});} if(staffId) await db.staff.deleteMany({where:{id:staffId}}); await db.$disconnect();
  }
});

test('mock phone login, refresh and logout roll back if audit fails', async () => {
  const u=new URL(process.env.DATABASE_URL||''); assert.equal(process.env.NODE_ENV,'test'); assert.equal(u.hostname,'127.0.0.1'); assert.equal(u.port,'13371'); assert.equal(u.pathname,'/m77_staff_audit_test');
  const {default:db}=await import('../../src/db/prisma.js'), {default:bcrypt}=await import('bcryptjs');
  const suffix=randomUUID(), staffId=`s-${suffix}`, username=`u-${suffix}`, phone='13900000001', password='local-fixture-password-2026';
  let ip=101;
  const call=(path,data,cookie)=>fetch(`http://127.0.0.1:13452/api/auth${path}`,{method:'POST',headers:{'content-type':'application/json','x-forwarded-for':`10.92.0.${ip++}`,...(cookie?{cookie}:{})},body:JSON.stringify(data)});
  const fail=async path=>db.$executeRawUnsafe(`CREATE TRIGGER staff_audit_inject BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path = '${path}' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'test audit failure'; END IF; END`);
  const clear=()=>db.$executeRawUnsafe('DROP TRIGGER IF EXISTS staff_audit_inject'); let user;
  try {
    await db.staff.create({data:{id:staffId,name:'虚构员工',position:'美容师',canPerformService:true}});
    user=await db.user.create({data:{username,password:await bcrypt.hash(password,10),phone,role:'STYLIST',staffId}});
    await fail('auth:phone-code'); assert.ok((await call('/phone-code',{phone})).status>=500); assert.equal(await db.loginCode.count({where:{userId:user.id}}),0); await clear();
    const issued=await call('/phone-code',{phone}); assert.equal(issued.status,200); const code=(await issued.json()).testCode;
    await fail('auth:phone-code-rejected'); assert.ok((await call('/phone-login',{phone,code:code==='000000'?'000001':'000000'})).status>=500); assert.equal((await db.loginCode.findFirst({where:{userId:user.id}})).attempts,0); await clear();
    await fail('auth:phone-login'); assert.ok((await call('/phone-login',{phone,code})).status>=500); assert.equal((await db.loginCode.findFirst({where:{userId:user.id}})).consumedAt,null); assert.equal(await db.refreshToken.count({where:{userId:user.id}}),0); await clear();
    const login=await call('/phone-login',{phone,code}); assert.equal(login.status,200); const cookie=login.headers.get('set-cookie').split(';')[0];
    const original=(await db.refreshToken.findFirst({where:{userId:user.id}})).expiresAt.getTime();
    await fail('auth:refresh'); assert.ok((await call('/refresh',{},cookie)).status>=500); assert.equal((await db.refreshToken.findFirst({where:{userId:user.id}})).expiresAt.getTime(),original); await clear();
    assert.equal((await call('/refresh',{},cookie)).status,200);
    await fail('auth:logout'); assert.ok((await call('/logout',{},cookie)).status>=500); assert.equal(await db.refreshToken.count({where:{userId:user.id}}),1); await clear();
    assert.equal((await call('/logout',{},cookie)).status,200); assert.equal(await db.refreshToken.count({where:{userId:user.id}}),0);
    const rows=await db.actionLog.findMany({where:{OR:[{targetId:user.id},{path:{startsWith:'/api/auth/'}}]}}); const serialized=JSON.stringify(rows);
    for(const secret of [phone,password,code,cookie]) assert.ok(!serialized.includes(secret),'authentication audit must omit sensitive fields');
  } finally { await clear(); if(user){await db.refreshToken.deleteMany({where:{userId:user.id}});await db.loginCode.deleteMany({where:{userId:user.id}});await db.user.deleteMany({where:{id:user.id}});} await db.staff.deleteMany({where:{id:staffId}}); await db.$disconnect(); }
});
