import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

test('member, card and pending operations roll back on audit failure and record key changes', async () => {
  const url = new URL(process.env.DATABASE_URL || '');
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.port, '13371'); assert.equal(url.pathname, '/m77_memberaudit_test');
  const { default: db } = await import('../../src/db/prisma.js');
  const marker = randomUUID(), name = `虚构会员-${marker}`, typeId = `audit-t-${marker}`;
  let memberId, normalCardId, purchaseCardId;
  const api = (path, method, body, token) => fetch(`http://127.0.0.1:13377/api${path}`, {
    method, headers: { ...(body && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) }, ...(body && { body: JSON.stringify(body) }),
  });
  const trigger = async path => { assert.match(path, /^business:[a-z-]+$/); await db.$executeRawUnsafe(`CREATE TRIGGER test_member_audit BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path = '${path}' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'test audit failure'; END IF; END`); };
  const drop = () => db.$executeRawUnsafe('DROP TRIGGER IF EXISTS test_member_audit');
  const failure = async (path, run) => { await trigger(path); try { assert.equal((await run()).status, 500, path); } finally { await drop(); } };
  try {
    const login = await api('/auth/login','POST',{username:process.env.ADMIN_USERNAME,password:process.env.ADMIN_PASSWORD});
    assert.equal(login.status,200); const { accessToken: token } = await login.json();
    const createBody = { name, phone: '13800000231', smsNotificationEnabled: true };
    await failure('business:member-create', () => api('/members','POST',createBody,token));
    assert.equal(await db.member.count({where:{name}}),0);
    let result = await api('/members','POST',createBody,token); assert.equal(result.status,200); memberId=(await result.json()).id;
    let log = await db.actionLog.findFirst({where:{path:'business:member-create',targetId:memberId}}); assert.equal(log.afterState.name,name); assert.ok(!JSON.stringify(log).includes('13800000231'));
    await failure('business:member-update', () => api(`/members/${memberId}`,'PUT',{name:'改名'},token));
    assert.equal((await db.member.findUnique({where:{id:memberId}})).name,name);
    result=await api(`/members/${memberId}`,'PUT',{name:'虚构更名'},token); assert.equal(result.status,200);
    log=await db.actionLog.findFirst({where:{path:'business:member-update',targetId:memberId}}); assert.equal(log.beforeState.name,name); assert.equal(log.afterState.name,'虚构更名');
    await db.cardType.create({data:{id:typeId,name:`虚构卡-${marker}`,initialPrice:100,discountRate:1}});
    await failure('business:card-issue',()=>api(`/members/${memberId}/cards`,'POST',{cardTypeId:typeId},token));
    assert.equal(await db.card.count({where:{memberId}}),0);
    result=await api(`/members/${memberId}/cards`,'POST',{cardTypeId:typeId},token); assert.equal(result.status,200); normalCardId=(await result.json()).id;
    log=await db.actionLog.findFirst({where:{path:'business:card-issue',targetId:normalCardId}}); assert.equal(log.afterState.balance,'100');
    await failure('business:card-purchase',()=>api('/cards/issue-with-transaction','POST',{memberId,cardTypeId:typeId,paymentMethod:'CASH'},token));
    assert.equal(await db.card.count({where:{memberId}}),1); assert.equal(await db.transaction.count({where:{memberId}}),0);
    assert.equal(await db.smsNotification.count({where:{memberId}}),0);
    result=await api('/cards/issue-with-transaction','POST',{memberId,cardTypeId:typeId,paymentMethod:'CASH'},token); assert.equal(result.status,200); purchaseCardId=(await result.json()).newCard.id;
    log=await db.actionLog.findFirst({where:{path:'business:card-purchase',targetId:purchaseCardId}}); assert.equal(log.afterState.amount,'100');
    await failure('business:pending-create',()=>api(`/members/${memberId}/pending`,'POST',{amount:10},token));
    assert.equal(await db.transaction.count({where:{memberId,isPending:true}}),0);
    result=await api(`/members/${memberId}/pending`,'POST',{amount:10},token); assert.equal(result.status,200); const pendingId=(await result.json()).pendingPayment.id;
    log=await db.actionLog.findFirst({where:{path:'business:pending-create',targetId:pendingId}}); assert.equal(log.afterState.amount,'10.00');
    await failure('business:pending-clear',()=>api(`/members/${memberId}/pending/${pendingId}`,'DELETE',{paymentMethod:'MEMBER_CARD',cardId:normalCardId},token));
    assert.equal((await db.transaction.findUnique({where:{id:pendingId}})).isPending,true); assert.equal((await db.card.findUnique({where:{id:normalCardId}})).balance.toString(),'100');
    result=await api(`/members/${memberId}/pending/${pendingId}`,'DELETE',{paymentMethod:'MEMBER_CARD',cardId:normalCardId},token); assert.equal(result.status,200);
    log=await db.actionLog.findFirst({where:{path:'business:pending-clear',targetId:pendingId}}); assert.equal(log.beforeState.balance,'100.00'); assert.equal(log.afterState.balance,'90.00');
    for (const amount of [11,12]) assert.equal((await api(`/members/${memberId}/pending`,'POST',{amount},token)).status,200);
    await failure('business:pending-clear-all',()=>api(`/members/${memberId}/pending`,'DELETE',{paymentMethod:'CASH'},token));
    assert.equal(await db.transaction.count({where:{memberId,isPending:true}}),2);
    result=await api(`/members/${memberId}/pending`,'DELETE',{paymentMethod:'CASH'},token); assert.equal(result.status,200);
    log=await db.actionLog.findFirst({where:{path:'business:pending-clear-all',targetId:memberId}}); assert.equal(log.beforeState.totalAmount,'23.00'); assert.equal(log.afterState.pendingIds.length,0);
    await db.smsNotification.deleteMany({where:{memberId}});
    await db.card.updateMany({where:{memberId},data:{balance:0}});
    await failure('business:member-deactivate',()=>api(`/members/${memberId}`,'DELETE',null,token));
    assert.equal((await db.member.findUnique({where:{id:memberId}})).status,'ACTIVE');
    result=await api(`/members/${memberId}`,'DELETE',null,token); assert.equal(result.status,200);
    log=await db.actionLog.findFirst({where:{path:'business:member-deactivate',targetId:memberId}}); assert.equal(log.beforeState.status,'ACTIVE'); assert.equal(log.afterState.status,'DELETED');
    await failure('business:member-purge',()=>api(`/members/${memberId}/purge`,'DELETE',null,token));
    assert.ok(await db.member.findUnique({where:{id:memberId}}));
    result=await api(`/members/${memberId}/purge`,'DELETE',null,token); assert.equal(result.status,200);
    const purged=await db.member.findUnique({where:{id:memberId}});
    assert.equal(purged.status,'DELETED'); assert.equal(purged.phone,null); assert.match(purged.name,/^已删除会员-/);
    log=await db.actionLog.findFirst({where:{path:'business:member-purge',targetId:memberId}}); assert.equal(log.afterState.anonymized,true); assert.equal(log.afterState.historicalRecordsPreserved,true);
  } finally {
    await drop();
    if (memberId) {
      await db.smsNotification.deleteMany({where:{memberId}}); await db.transaction.deleteMany({where:{memberId}}); await db.card.deleteMany({where:{memberId}}); await db.member.deleteMany({where:{id:memberId}});
      await db.actionLog.deleteMany({where:{targetId:{in:[memberId,normalCardId,purchaseCardId].filter(Boolean)}}});
    }
    await db.cardType.deleteMany({where:{id:typeId}}); await db.$disconnect();
  }
});
