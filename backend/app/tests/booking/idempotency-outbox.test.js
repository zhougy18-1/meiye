import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

test('store/public booking retry and crash-recovery mock outbox', async () => {
  const url = new URL(process.env.DATABASE_URL || '');
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(url.hostname, '127.0.0.1'); assert.equal(url.port, '13371'); assert.equal(url.pathname, '/m77_booking_test');
  const { default: db } = await import('../../src/db/prisma.js');
  const marker = randomUUID(), memberId = `bm-${marker}`, serviceId = `bs-${marker}`, requestKey = `store-${marker}`, publicKey = `public-${marker}`;
  const base = 'http://127.0.0.1:13440/api', code = `book${marker.replaceAll('-', '').slice(0, 20)}`;
  let server, renamed = false, appointmentId, publicId;
  const start = async () => {
    server = spawn(process.execPath, ['src/server.js'], { env: { ...process.env, HOST: '127.0.0.1', PORT: '13440', SMS_ENABLED: 'false', WECHAT_MOCK_ENABLED: 'true', WXPUSH_URL: '', WXPUSH_TOKEN: '' }, stdio: 'ignore' });
    for (let i = 0; i < 100; i++) { if (server.exitCode != null) throw new Error('test server exited'); try { if ((await fetch(`${base}/health`)).ok) return; } catch {} await delay(50); }
    throw new Error('test server did not start');
  };
  const stop = async () => { if (server && server.exitCode == null && !server.killed) { server.kill('SIGKILL'); await once(server, 'exit'); } server = null; };
  const post = (path, body, token) => fetch(`${base}${path}`, { method:'POST', headers:{'content-type':'application/json', ...(token ? { authorization:`Bearer ${token}` } : {})}, body:JSON.stringify(body) });
  const poll = async fn => { for (let i=0;i<100;i++) { if (await fn()) return; await delay(100); } throw new Error('mock outbox did not recover'); };
  const oldConfig = await db.systemConfig.findUnique({where:{id:1}});
  try {
    await db.member.create({data:{id:memberId,name:'虚构会员',phone:'13800000001'}});
    await db.service.create({data:{id:serviceId,name:`测试-${marker}`,standardPrice:1}});
    await db.systemConfig.upsert({where:{id:1},create:{id:1,bookingCode:code},update:{bookingCode:code}});
    await start();
    const login=await post('/auth/login',{username:process.env.ADMIN_USERNAME,password:process.env.ADMIN_PASSWORD}); assert.equal(login.status,200); const token=(await login.json()).accessToken;
    const body={requestKey,memberId,customerName:'虚构会员',customerPhone:'13800000001',appointmentTime:'2036-03-01T02:00:00.000Z',endTime:'2036-03-01T03:00:00.000Z',serviceIds:[serviceId]};
    // Simulate outage after booking commits but before mock delivery is persisted.
    await db.$executeRawUnsafe('RENAME TABLE WechatMockDelivery TO WechatMockDelivery_test_outage'); renamed=true;
    const replies=await Promise.all(Array.from({length:8},()=>post('/appointments',body,token)));
    assert.deepEqual(replies.map(r=>r.status),Array(8).fill(200));
    const results=await Promise.all(replies.map(r=>r.json())); appointmentId=results[0].id;
    assert.equal(new Set(results.map(item=>item.id)).size,1);
    assert.equal(await db.actionLog.count({where:{path:'business:appointment-create',targetId:appointmentId}}),1);
    assert.equal((await post('/appointments',{...body,customerName:'不同内容'},token)).status,409);
    assert.equal((await db.wechatMockOutbox.findUnique({where:{appointmentId}})).status,'PENDING');
    await stop();
    await db.$executeRawUnsafe('RENAME TABLE WechatMockDelivery_test_outage TO WechatMockDelivery'); renamed=false;
    await start(); // onReady worker must recover without an HTTP retry
    await poll(async()=> (await db.wechatMockOutbox.findUnique({where:{appointmentId}}))?.status === 'DONE');
    assert.equal(await db.wechatMockDelivery.count({where:{appointmentId}}),1);
    // Model a crash after delivery was committed but before the outbox was marked done.
    await db.wechatMockOutbox.update({where:{appointmentId},data:{status:'PENDING',completedAt:null}});
    const { processMockOutbox } = await import('../../src/services/wechatMockOutbox.js');
    await Promise.all(Array.from({length:8},()=>processMockOutbox(db,appointmentId)));
    assert.equal(await db.wechatMockDelivery.count({where:{appointmentId}}),1);
    assert.equal((await db.wechatMockOutbox.findUnique({where:{appointmentId}})).status,'DONE');
    const publicBody={requestKey:publicKey,customerName:'虚构用户',customerPhone:'13800000002',appointmentTime:'2036-03-02T02:00:00.000Z',serviceIds:[serviceId]};
    const publicResponses=await Promise.all(Array.from({length:8},()=>post(`/public/booking?code=${code}`,publicBody)));
    assert.deepEqual(publicResponses.map(r=>r.status),Array(8).fill(200));
    const publicResults=await Promise.all(publicResponses.map(r=>r.json())); publicId=publicResults[0].appointmentId;
    assert.equal(new Set(publicResults.map(item=>item.appointmentId)).size,1);
    assert.equal((await post(`/public/booking?code=${code}`,{...publicBody,customerName:'改动'})).status,409);
    await db.$executeRawUnsafe("CREATE TRIGGER test_reject_booking_audit BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path = 'business:appointment-create' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'test appointment audit failure'; END IF; END");
    const failedKey = `failed-${marker}`;
    const failed = await post('/appointments',{...body,requestKey:failedKey,appointmentTime:'2036-03-03T02:00:00.000Z',endTime:'2036-03-03T03:00:00.000Z'},token);
    assert.equal(failed.status,500);
    assert.equal(await db.appointmentRequest.count({where:{requestKey:failedKey}}),0);
    assert.equal(await db.appointment.count({where:{memberId,appointmentTime:new Date('2036-03-03T02:00:00.000Z')}}),0);
  } finally {
    await stop();
    await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS test_reject_booking_audit');
    if (renamed) await db.$executeRawUnsafe('RENAME TABLE WechatMockDelivery_test_outage TO WechatMockDelivery');
    await db.wechatMockDelivery.deleteMany({where:{memberId}});
    await db.wechatMockOutbox.deleteMany({where:{memberId}});
    await db.appointmentRequest.deleteMany({where:{requestKey:{in:[requestKey,publicKey]}}});
    await db.appointment.deleteMany({where:{id:{in:[appointmentId,publicId].filter(Boolean)}}});
    await db.service.deleteMany({where:{id:serviceId}});
    await db.member.deleteMany({where:{id:memberId}});
    if (oldConfig) await db.systemConfig.update({where:{id:1},data:{bookingCode:oldConfig.bookingCode}});
    await db.$disconnect();
  }
});
