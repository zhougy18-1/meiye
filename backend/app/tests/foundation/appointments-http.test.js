import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

test('appointment overlap, state flow and package redemption are atomic', async () => {
  const url = new URL(process.env.DATABASE_URL || '');
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(url.hostname, '127.0.0.1');
  assert.match(url.pathname, /(?:^|[_-])test(?:$|[_-])/i);
  const { default: db } = await import('../../src/db/prisma.js');
  const marker = randomUUID(), staffId = `s-${marker}`, holdingId = `h-${marker}`;
  const base = 'http://127.0.0.1:13372/api';
  const call = (path, method='GET', body, token) => fetch(base+path,{method,headers:{'content-type':'application/json',...(token?{authorization:`Bearer ${token}`}:{})},...(body?{body:JSON.stringify(body)}:{})});
  try {
    const login = await call('/auth/login','POST',{username:process.env.ADMIN_USERNAME,password:process.env.ADMIN_PASSWORD});
    assert.equal(login.status,200); const token=(await login.json()).accessToken;
    await db.staff.create({data:{id:staffId,name:'测试美容师',position:'美容师',canPerformService:true}});
    await db.packageHolding.create({data:{id:holdingId,memberId:'m7700001',planId:'demo-plan-001',planName:'测试套餐',totalUses:2,remainingUses:2,paidAmount:99,paymentMethod:'CASH',createdBy:'test',createdByName:'test',requestKey:`purchase-${marker}`}});
    const body={requestKey:`booking-${marker}`,memberId:'m7700001',customerName:'演示客户',customerPhone:'13800000001',appointmentTime:'2030-05-01T02:00:00.000Z',endTime:'2030-05-01T03:00:00.000Z',assignedStaffId:staffId,serviceIds:['svc00001'],packageHoldingId:holdingId};
    const initial=await Promise.all([call('/appointments','POST',body,token),call('/appointments','POST',{...body,requestKey:`other-${marker}`},token)]);
    assert.deepEqual(initial.map(r=>r.status).sort(),[200,409]);
    const booked=await initial.find(r=>r.status===200).json();
    const adjacent=await call('/appointments','POST',{...body,requestKey:`adjacent-${marker}`,appointmentTime:'2030-05-01T03:00:00.000Z',endTime:'2030-05-01T04:00:00.000Z',packageHoldingId:null},token);
    assert.equal(adjacent.status,200);
    const later=await adjacent.json();
    assert.equal((await call(`/appointments/${booked.id}/status`,'PATCH',{status:'COMPLETED'},token)).status,409);
    for (const status of ['CONFIRMED','ARRIVED','IN_SERVICE','COMPLETED']) assert.equal((await call(`/appointments/${booked.id}/status`,'PATCH',{status},token)).status,200);
    const payload={requestKey:`redeem-${marker}`,staffId,appointmentId:booked.id};
    const redeem=()=>call(`/packages/holdings/${holdingId}/redeem`,'POST',payload,token);
    const first=await redeem(), retry=await redeem(); assert.equal(first.status,200); assert.equal(retry.status,200);
    const firstUsage=(await first.json()).usage; assert.equal(firstUsage.id,(await retry.json()).usage.id);
    assert.equal((await db.packageHolding.findUnique({where:{id:holdingId}})).remainingUses,1);
    assert.equal((await db.appointment.findUnique({where:{id:booked.id}})).status,'BILLED');
    assert.equal((await call(`/packages/holdings/${holdingId}/redeem`,'POST',{...payload,requestKey:`different-${marker}`},token)).status,409);
    assert.equal((await call(`/packages/usages/${firstUsage.id}/reverse`,'POST',{reason:'测试误扣'},token)).status,200);
    assert.equal((await db.appointment.findUnique({where:{id:booked.id}})).status,'COMPLETED');
    assert.equal((await call(`/packages/holdings/${holdingId}/redeem`,'POST',{...payload,requestKey:`redo-${marker}`},token)).status,200);
    assert.equal(await db.packageUsage.count({where:{appointmentId:booked.id}}),2);
    for (const status of ['CONFIRMED','ARRIVED','IN_SERVICE','COMPLETED']) assert.equal((await call(`/appointments/${later.id}/status`,'PATCH',{status},token)).status,200);
    assert.equal((await call(`/packages/holdings/${holdingId}/redeem`,'POST',{requestKey:`late-${marker}`,staffId,appointmentId:later.id},token)).status,200);
    assert.equal((await db.appointment.findUnique({where:{id:later.id}})).packageHoldingId,holdingId);
  } finally {
    await db.appointmentRequest.deleteMany({where:{requestKey:{in:[`booking-${marker}`,`other-${marker}`,`adjacent-${marker}`]}}});
    await db.packageUsage.deleteMany({where:{holdingId}});
    await db.appointment.deleteMany({where:{assignedStaffId:staffId}});
    await db.packageHolding.deleteMany({where:{id:holdingId}});
    await db.staff.deleteMany({where:{id:staffId}});
    await db.$disconnect();
  }
});
