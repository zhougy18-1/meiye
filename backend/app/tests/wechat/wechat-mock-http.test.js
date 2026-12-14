import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createWechatMock } from '../../src/services/wechatMock.js';

test('mock adapter refuses non-test environments and missing explicit switch', () => {
  const previousMode = process.env.NODE_ENV, previousFlag = process.env.WECHAT_MOCK_ENABLED;
  try {
    process.env.NODE_ENV = 'production'; process.env.WECHAT_MOCK_ENABLED = 'true';
    assert.throws(() => createWechatMock({}), /restricted/);
    process.env.NODE_ENV = 'test'; process.env.WECHAT_MOCK_ENABLED = 'false';
    assert.throws(() => createWechatMock({}), /restricted/);
  } finally { process.env.NODE_ENV = previousMode; process.env.WECHAT_MOCK_ENABLED = previousFlag; }
});

test('test-only WeChat binding, one-shot authorization and SMS fallback', async () => {
  const dbUrl = new URL(process.env.DATABASE_URL || '');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.WECHAT_MOCK_ENABLED, 'true');
  assert.equal(dbUrl.hostname, '127.0.0.1'); assert.equal(dbUrl.port, '13371');
  assert.equal(dbUrl.pathname, '/m77_wechat_test');
  const base = process.env.WECHAT_TEST_URL || 'http://127.0.0.1:13429/api';
  assert.equal(new URL(base).hostname, '127.0.0.1');
  const { default: db } = await import('../../src/db/prisma.js');
  const marker = randomUUID(), a = `w-a-${marker}`, b = `w-b-${marker}`, appt = `w-p-${marker}`, other = `w-o-${marker}`, serviceId = `w-s-${marker}`;
  const call = (path, method='GET', data, token) => fetch(`${base}${path}`, { method, headers: { ...(data ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(data ? { body: JSON.stringify(data) } : {}) });
  const payload = (memberId, appointmentId, suffix, extra={}) => ({memberId, appointmentId, requestKey: `${marker}-${suffix}`, ...extra});
  try {
    await db.member.createMany({data:[{id:a,name:'模拟会员甲'},{id:b,name:'模拟会员乙'}]});
    await db.service.create({data:{id:serviceId,name:`模拟项目-${marker}`,standardPrice:1}});
    await db.appointment.createMany({data:[{id:appt,memberId:a,customerName:'模拟甲',customerPhone:'13800000000',appointmentTime:new Date()},{id:other,memberId:b,customerName:'模拟乙',customerPhone:'13800000000',appointmentTime:new Date()}]});
    assert.equal((await call('/test/wechat/tickets','POST',{})).status,401);
    const adminLogin = await call('/auth/login','POST',{username:process.env.ADMIN_USERNAME,password:process.env.ADMIN_PASSWORD});
    assert.equal(adminLogin.status,200); const admin=(await adminLogin.json()).accessToken;
    const managerLogin = await call('/auth/login','POST',{username:process.env.MANAGER_USERNAME,password:process.env.MANAGER_PASSWORD});
    assert.equal(managerLogin.status,200); const manager=(await managerLogin.json()).accessToken;
    assert.equal((await call('/test/wechat/tickets','POST',{},manager)).status,403);
    const ticket = async (memberId, mockOpenId) => { const response=await call('/test/wechat/tickets','POST',{memberId,mockOpenId},admin); assert.equal(response.status,200); return (await response.json()).ticket; };
    const bind = (memberId, code) => call('/test/wechat/bindings','POST',{memberId,ticket:code},admin);
    const authorize = async memberId => { const r=await call('/test/wechat/grants','POST',{memberId},admin); assert.equal(r.status,200); return r.json(); };
    const send = async data => { const r=await call('/test/wechat/deliveries','POST',data,admin); assert.equal(r.status,200); return r.json(); };
    const code=await ticket(a,`mock_${marker}`);
    assert.equal((await bind(b,code)).status,401); // ticket is bound to its intended member
    assert.equal((await bind(a,code)).status,200);
    assert.equal((await bind(a,code)).status,401); // one-time ticket
    assert.equal((await bind(a,await ticket(a,`mock_other_${marker}`))).status,409);
    assert.equal((await bind(b,await ticket(b,`mock_${marker}`))).status,409);
    const expired=await ticket(b,`mock_expired_${marker}`);
    await db.wechatMockTicket.update({where:{tokenHash:createHash('sha256').update(expired).digest('hex')},data:{expiresAt:new Date(Date.now()-1000)}});
    assert.equal((await bind(b,expired)).status,401);
    await authorize(a);
    const p=payload(a,appt,'once');
    const concurrent=await Promise.all([send(p),send(p)]);
    assert.equal(concurrent[0].id,concurrent[1].id); assert.equal(concurrent[0].outcome,'WECHAT_SIMULATED');
    assert.equal(await db.wechatMockDelivery.count({where:{requestKey:p.requestKey}}),1);
    assert.equal((await send(payload(a,appt,'no-grant'))).outcome,'SMS_SIMULATED');
    await authorize(a);
    const raced=await Promise.all([send(payload(a,appt,'race-1')),send(payload(a,appt,'race-2'))]);
    assert.deepEqual(raced.map(item=>item.outcome).sort(),['SMS_SIMULATED','WECHAT_SIMULATED']);
    const grant=await authorize(a);
    await db.wechatMockGrant.update({where:{id:grant.grantId},data:{expiresAt:new Date(Date.now()-1000)}});
    assert.equal((await send(payload(a,appt,'expired'))).outcome,'SMS_SIMULATED');
    await authorize(a);
    const failed=await send(payload(a,appt,'fail',{simulatedFailure:true}));
    assert.equal(failed.outcome,'SMS_SIMULATED'); assert.ok(failed.grantId);
    assert.equal((await send(payload(a,appt,'after-fail'))).outcome,'SMS_SIMULATED');
    assert.equal((await call('/test/wechat/deliveries','POST',payload(a,other,'wrong-member'),admin)).status,409);
    assert.equal((await call('/test/wechat/deliveries','POST',{...p,simulatedFailure:true},admin)).status,409);
    await authorize(a);
    const pending=await ticket(a,`mock_new_${marker}`);
    assert.equal((await call(`/test/wechat/bindings/${a}`,'DELETE',null,admin)).status,200);
    assert.equal((await bind(a,pending)).status,401);
    assert.equal((await send(payload(a,appt,'unbound'))).outcome,'SMS_SIMULATED');
    assert.equal((await bind(a,await ticket(a,`mock_new_${marker}`))).status,200);
    assert.equal((await send(payload(a,appt,'rebound-no-grant'))).outcome,'SMS_SIMULATED');
    await authorize(a);
    const bookingData={requestKey:`${marker}-booking`,memberId:a,customerName:'模拟甲',customerPhone:'13800000000',appointmentTime:'2035-05-01T02:00:00.000Z',endTime:'2035-05-01T03:00:00.000Z',serviceIds:[serviceId]};
    const booked=await call('/appointments','POST',bookingData,admin);
    assert.equal(booked.status,200);
    const appointment=await booked.json();
    const waitDelivery = async id => {
      for (let attempt=0; attempt<80; attempt++) {
        const found=await db.wechatMockDelivery.findUnique({where:{requestKey:`appointment-created:${id}`}});
        if (found) return found;
        await new Promise(resolve => setTimeout(resolve,100));
      }
      throw new Error('模拟待发队列未完成');
    };
    const delivery=await waitDelivery(appointment.id);
    assert.equal(delivery.outcome,'WECHAT_SIMULATED');
    assert.equal((await send({memberId:a,appointmentId:appointment.id,requestKey:`appointment-created:${appointment.id}`})).id,delivery.id);
    // Remove the mock delivery table temporarily to prove a notification failure
    // cannot turn a committed appointment into an apparent booking failure.
    await db.$executeRawUnsafe('RENAME TABLE `WechatMockDelivery` TO `WechatMockDelivery_unavailable`');
    let outageBooking;
    try { outageBooking=await call('/appointments','POST',{...bookingData,requestKey:`${marker}-booking-after-outage`,appointmentTime:'2035-05-02T02:00:00.000Z',endTime:'2035-05-02T03:00:00.000Z'},admin); }
    finally { await db.$executeRawUnsafe('RENAME TABLE `WechatMockDelivery_unavailable` TO `WechatMockDelivery`'); }
    assert.equal(outageBooking.status,200);
    const outage=await outageBooking.json();
    assert.equal(await db.appointment.count({where:{id:outage.id}}),1);
    assert.ok(await db.wechatMockOutbox.findUnique({where:{appointmentId:outage.id}}));
    assert.ok(await waitDelivery(outage.id));
  } finally {
    await db.wechatMockDelivery.deleteMany({where:{memberId:{in:[a,b]}}});
    await db.wechatMockGrant.deleteMany({where:{memberId:{in:[a,b]}}});
    await db.wechatMockTicket.deleteMany({where:{memberId:{in:[a,b]}}});
    await db.wechatMockBinding.deleteMany({where:{memberId:{in:[a,b]}}});
    const appointmentIds=(await db.appointment.findMany({where:{memberId:{in:[a,b]}},select:{id:true}})).map(item=>item.id);
    await db.wechatMockOutbox.deleteMany({where:{appointmentId:{in:appointmentIds}}});
    await db.appointmentRequest.deleteMany({where:{appointmentId:{in:appointmentIds}}});
    await db.appointment.deleteMany({where:{memberId:{in:[a,b]}}});
    await db.service.deleteMany({where:{id:serviceId}});
    await db.member.deleteMany({where:{id:{in:[a,b]}}});
    await db.$disconnect();
  }
});
