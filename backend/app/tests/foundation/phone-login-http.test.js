import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';

test('phone login mock enforces uniqueness, rate, expiry, attempts and one-time use', async () => {
  const url=new URL(process.env.DATABASE_URL || ''); assert.equal(process.env.NODE_ENV,'test'); assert.equal(url.hostname,'127.0.0.1'); assert.match(url.pathname,/(?:^|[_-])test(?:$|[_-])/i);
  const { default:db }=await import('../../src/db/prisma.js'); const marker=randomUUID();
  const base='http://127.0.0.1:13372/api', staffIds=Array.from({length:3},(_,i)=>`phone-staff-${i}-${marker}`), users=[];
  const phones=Array.from({length:3},(_,i)=>`138${String((randomInt(0, 99999999)+i)%100000000).padStart(8,'0')}`);
  const call=(path,body,token,ip='10.1.0.1',method='POST')=>fetch(base+path,{method,headers:{'content-type':'application/json','x-forwarded-for':ip,...(token?{authorization:`Bearer ${token}`}:{})},body:JSON.stringify(body)});
  try {
    const adminLogin=await call('/auth/login',{username:process.env.ADMIN_USERNAME,password:process.env.ADMIN_PASSWORD}); assert.equal(adminLogin.status,200); const admin=(await adminLogin.json()).accessToken;
    for (const [i,id] of staffIds.entries()) {
      await db.staff.create({data:{id,name:'虚构员工',position:'美容师',canPerformService:true}});
      users.push(await db.user.create({data:{username:`phone-test-${i}-${marker}`,password:await bcrypt.hash('phone-test-password',10),role:'STYLIST',staffId:id}}));
      const bind=await call('/users/phone-binding',{userId:users[i].id,phone:phones[i],ownerPassword:process.env.ADMIN_PASSWORD},admin,'10.1.0.1','PATCH'); assert.equal(bind.status,200);
    }
    const duplicate=await call('/users/phone-binding',{userId:users[1].id,phone:phones[0],ownerPassword:process.env.ADMIN_PASSWORD},admin,'10.1.0.1','PATCH'); assert.equal(duplicate.status,409);
    const password=await call('/auth/login',{username:phones[0],password:'phone-test-password',mode:'phone'},null,'10.2.0.1'); assert.equal(password.status,200);
    const send=await call('/auth/phone-code',{phone:phones[0]},null,'10.2.0.2'); assert.equal(send.status,200); const code=(await send.json()).testCode; assert.match(code,/^\d{6}$/);
    assert.equal((await call('/auth/phone-code',{phone:phones[0]},null,'10.2.0.3')).status,429);
    const wrong=code==='000000'?'111111':'000000'; assert.equal((await call('/auth/phone-login',{phone:phones[0],code:wrong},null,'10.2.0.4')).status,401);
    const valid=await call('/auth/phone-login',{phone:phones[0],code},null,'10.2.0.5'); assert.equal(valid.status,200); assert.ok((await valid.json()).accessToken);
    assert.equal((await call('/auth/phone-login',{phone:phones[0],code},null,'10.2.0.6')).status,401);
    const second=await call('/auth/phone-code',{phone:phones[1]},null,'10.3.0.1'); const secondCode=(await second.json()).testCode; const other=secondCode==='000000'?'111111':'000000';
    for(let i=0;i<5;i++) assert.equal((await call('/auth/phone-login',{phone:phones[1],code:other},null,`10.3.1.${i+1}`)).status,401);
    assert.equal((await call('/auth/phone-login',{phone:phones[1],code:secondCode},null,'10.3.1.9')).status,401);
    const third=await call('/auth/phone-code',{phone:phones[2]},null,'10.4.0.1'); const thirdCode=(await third.json()).testCode;
    await db.loginCode.updateMany({where:{userId:users[2].id},data:{expiresAt:new Date(Date.now()-1000)}});
    assert.equal((await call('/auth/phone-login',{phone:phones[2],code:thirdCode},null,'10.4.0.2')).status,401);
  } finally {
    const ids=users.map(u=>u.id); await db.loginCode.deleteMany({where:{userId:{in:ids}}}); await db.refreshToken.deleteMany({where:{userId:{in:ids}}});
    await db.user.deleteMany({where:{id:{in:ids}}}); await db.staff.deleteMany({where:{id:{in:staffIds}}}); await db.$disconnect();
  }
});
