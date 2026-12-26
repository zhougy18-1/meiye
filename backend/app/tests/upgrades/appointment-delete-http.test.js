import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { credentialVersion } from '../../src/utils/shopIdentity.js';
import db from '../../src/db/prisma.js';
import { appointmentRequestHash } from '../../src/services/appointmentRequest.js';

const url = new URL(process.env.DATABASE_URL || '');
assert.equal(process.env.NODE_ENV, 'test'); assert.equal(url.hostname, '127.0.0.1'); assert.equal(url.port, '13371');
assert.equal(url.pathname, '/m77_upgrade_test_20261225'); assert.equal(process.env.SMS_PROVIDER, 'mock');
assert.equal(process.env.WECHAT_MOCK_ENABLED, 'false');
const base = process.env.M77_UPGRADE_API_BASE || 'http://127.0.0.1:13382/api';
const marker = `delete-${randomUUID().slice(0,12)}`, memberId = `${marker}-member`, staffId = `${marker}-staff`, serviceId = `${marker}-svc`, planId = `${marker}-plan`, holdingId = `${marker}-holding`;
const ids = [], userIds = [], requestKeys = [], transactionIds = [];
let owner, manager, stylist, cashier;
const call = async (path, method = 'GET', body, token = owner) => {
  const r = await fetch(base + path, { method, headers: { ...(body && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) }, ...(body && { body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json() };
};
async function make(status = 'EXPIRED', extra = {}) {
  const id = `${marker}-${ids.length}`; ids.push(id);
  return db.appointment.create({ data: { id, status, customerName: '虚构删除客户', customerPhone: '00000000000', appointmentTime: new Date('2047-02-01T01:00:00Z'), endTime: new Date('2047-02-01T02:00:00Z'), services: { connect: [{ id: serviceId }] }, ...extra }, include: { services: true } });
}
const remove = (row, token = owner) => call(`/appointments/${row.id}`, 'DELETE', undefined, token);
before(async () => {
  for (const [username,save] of [[process.env.ADMIN_USERNAME,t=>owner=t],[process.env.MANAGER_USERNAME,t=>manager=t]]) {
    const user = await db.user.findUnique({where:{username}}); assert.ok(user);
    save(jwt.sign({id:user.id,username:user.username,role:user.role,credentialVersion:credentialVersion(user)},process.env.JWT_SECRET,{expiresIn:'1h'}));
  }
  await db.member.create({ data: { id: memberId, name: '虚构删除会员', phone: '00000000000' } });
  await db.staff.create({ data: { id: staffId, name: '虚构删除美容师', position: '美容师', canPerformService: true } });
  await db.service.create({ data: { id: serviceId, name: `${marker}-虚构项目`, standardPrice: 10 } });
  await db.packagePlan.create({ data: { id: planId, serviceId, name: '虚构删除套餐', totalUses: 5, price: 50, createdBy: 'fixture' } });
  await db.packageHolding.create({ data: { id: holdingId, memberId, planId, planName: '虚构删除套餐', totalUses: 5, remainingUses: 4, paidAmount: 50, paymentMethod: 'CASH', createdBy: 'fixture', createdByName: 'fixture', requestKey: `${marker}-purchase` } });
  for (const role of ['STYLIST','CASHIER']) {
    const password=randomUUID(),username=`${marker}-${role}`;
    if(role==='CASHIER')await db.staff.create({data:{id:`${staffId}-cashier`,name:'虚构删除收银员',position:'收银员',canPerformService:false}});
    const user=await db.user.create({data:{username,password:await bcrypt.hash(password,4),role,staffId:role==='STYLIST'?staffId:`${staffId}-cashier`}});userIds.push(user.id);
    const token=jwt.sign({id:user.id,username:user.username,role:user.role,credentialVersion:credentialVersion(user)},process.env.JWT_SECRET,{expiresIn:'1h'});
    if(role==='STYLIST')stylist=token;else cashier=token;
  }
});
after(async () => {
  await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS upgrade_delete_audit_failure');
  await db.actionLog.deleteMany({where:{OR:[{targetId:{in:ids}},{targetId:marker}]}});
  await db.appointmentRequest.deleteMany({where:{requestKey:{in:requestKeys}}});
  await db.packageUsage.deleteMany({where:{holdingId}});
  await db.appointment.deleteMany({where:{id:{in:ids}}});
  await db.transaction.deleteMany({where:{id:{in:transactionIds}}});
  await db.packageHolding.delete({where:{id:holdingId}});await db.packagePlan.delete({where:{id:planId}});
  await db.refreshToken.deleteMany({where:{userId:{in:userIds}}});await db.user.deleteMany({where:{id:{in:userIds}}});
  await db.staff.deleteMany({where:{id:{in:[staffId,`${staffId}-cashier`]}}});await db.service.delete({where:{id:serviceId}});await db.member.delete({where:{id:memberId}});
  await db.$disconnect();
});
test('owner and manager soft-delete expired rows; original remains and list excludes it',async()=>{
  for(const token of [owner,manager]){
    const row=await make();assert.equal((await call('/appointments?status=EXPIRED')).body.some(a=>a.id===row.id),true);
    const r=await remove(row,token);assert.equal(r.status,200);assert.equal(r.body.deleted,true);
    const kept=await db.appointment.findUnique({where:{id:row.id}});assert.ok(kept.deletedAt);assert.equal(kept.status,'EXPIRED');assert.ok(kept.deletedBy);
    assert.equal((await call('/appointments?status=EXPIRED')).body.some(a=>a.id===row.id),false);
    assert.equal(await db.actionLog.count({where:{targetId:row.id,path:'business:appointment-delete'}}),1);
  }
});
test('stylist, cashier and anonymous cannot delete; missing id returns 404',async()=>{
  const row=await make();
  for(const token of [stylist,cashier])assert.equal((await remove(row,token)).status,403);
  assert.equal((await remove(row,null)).status,401);assert.equal((await remove({id:`${marker}-absent`})).status,404);
  assert.equal((await db.appointment.findUnique({where:{id:row.id}})).deletedAt,null);
});
test('every non-expired state is rejected including legacy cancelled and no-show',async()=>{
  for(const status of ['PENDING','CONFIRMED','ARRIVED','IN_SERVICE','COMPLETED','BILLED','CANCELLED','NO_SHOW']){
    const row=await make(status);assert.equal((await remove(row)).status,409);
    assert.equal((await db.appointment.findUnique({where:{id:row.id}})).deletedAt,null);
  }
});
test('valid and reversed usage both protect their expired appointment and remaining balance',async()=>{
  for(const reversedAt of [null,new Date()]){
    const row=await make('EXPIRED',{memberId});
    await db.packageUsage.create({data:{holdingId,requestKey:`${row.id}-usage`,appointmentId:row.id,usedBy:'fixture',usedByName:'fixture',reversedAt}});
    assert.equal((await remove(row)).status,409);
  }
  assert.equal((await db.packageHolding.findUnique({where:{id:holdingId}})).remainingUses,4);
});
test('historical checkout audit blocks removal even after the transaction was voided',async()=>{
  const row=await make();
  await db.actionLog.create({data:{actorId:'fixture',actorName:'fixture',actorRole:'ADMIN',method:'POST',path:'business:checkout',statusCode:200,targetId:marker,targetType:'transaction',afterState:{appointmentId:row.id}}});
  assert.equal((await remove(row)).status,409);
});
test('six concurrent deletion retries produce one audit',async()=>{
  const row=await make();const r=await Promise.all(Array.from({length:6},()=>remove(row)));
  assert.deepEqual(r.map(x=>x.status),Array(6).fill(200));
  assert.equal(await db.actionLog.count({where:{targetId:row.id,path:'business:appointment-delete'}}),1);
});
test('deleted appointment rejects status updates, rescheduling, appending and original create replay',async()=>{
  const row=await make();
  const body={requestKey:`${row.id}-create`,customerName:row.customerName,customerPhone:row.customerPhone,appointmentTime:row.appointmentTime.toISOString(),endTime:row.endTime.toISOString(),serviceIds:[serviceId]};
  requestKeys.push(body.requestKey);
  const claims=JSON.parse(Buffer.from(owner.split('.')[1],'base64url').toString());
  await db.appointmentRequest.create({data:{requestKey:body.requestKey,actorId:claims.id,requestHash:appointmentRequestHash(body),appointmentId:row.id}});
  assert.equal((await remove(row)).status,200);
  assert.equal((await call(`/appointments/${row.id}/status`,'PATCH',{status:'EXPIRED'})).status,404);
  const schedule={appointmentTime:body.appointmentTime,endTime:body.endTime,assignedStaffId:null,status:'EXPIRED'};
  const scheduleBody={appointmentTime:body.appointmentTime,endTime:body.endTime,assignedStaffId:null,expectedSchedule:schedule};
  assert.equal((await call(`/appointments/${row.id}/schedule`,'PATCH',scheduleBody)).status,404);
  assert.equal((await call(`/appointments/${row.id}/services`,'PATCH',{serviceIds:[`${marker}-other`],additionalMinutes:30,expectedAppointment:{...schedule,serviceIds:[serviceId]}})).status,404);
  assert.equal((await call('/appointments','POST',body)).status,409);
});
test('audit insertion failure rolls deletion back; retry succeeds after trigger removal',async()=>{
  const row=await make();
  await db.$executeRawUnsafe("CREATE TRIGGER upgrade_delete_audit_failure BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path = 'business:appointment-delete' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'isolated deletion audit failure'; END IF; END");
  try {assert.equal((await remove(row)).status,500);assert.equal((await db.appointment.findUnique({where:{id:row.id}})).deletedAt,null);}
  finally {await db.$executeRawUnsafe('DROP TRIGGER upgrade_delete_audit_failure');}
  assert.equal((await remove(row)).status,200);
});

test('an existing linked checkout is retained unchanged and blocks deletion',async()=>{
  const transactionId=`${marker}-sale`;transactionIds.push(transactionId);
  await db.transaction.create({data:{id:transactionId,memberId,totalAmount:20,actualPaidAmount:20,discountAmount:0,paymentMethod:'CASH'}});
  const row=await make('EXPIRED',{memberId,transactionId});
  assert.equal((await remove(row)).status,409);
  assert.equal((await db.transaction.findUnique({where:{id:transactionId}})).actualPaidAmount.toString(),'20');
  assert.equal((await db.appointment.findUnique({where:{id:row.id}})).deletedAt,null);
});
test('concurrent delete and stale status retry never resurrect the expired row',async()=>{
  const row=await make();
  const responses=await Promise.all([remove(row),call(`/appointments/${row.id}/status`,'PATCH',{status:'EXPIRED'})]);
  assert.equal(responses[0].status,200);assert.ok([200,404].includes(responses[1].status));
  assert.ok((await db.appointment.findUnique({where:{id:row.id}})).deletedAt);
  assert.equal(await db.actionLog.count({where:{targetId:row.id,path:'business:appointment-delete'}}),1);
});
test('deleted rows remain excluded from today count and capacity even if a stale external status is active',async()=>{
  const date=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  const beforeCount=await call('/appointments/count/today');const beforeCapacity=await call(`/appointments/capacity?date=${date}`);
  const row=await make('PENDING',{appointmentTime:new Date(`${date}T02:00:00Z`),endTime:new Date(`${date}T03:00:00Z`),bedId:'B1',deletedAt:new Date(),deletedBy:'fixture'});
  assert.equal((await call('/appointments/count/today')).body.count,beforeCount.body.count);
  assert.deepEqual((await call(`/appointments/capacity?date=${date}`)).body,beforeCapacity.body);
  assert.equal((await call('/appointments')).body.some(a=>a.id===row.id),false);
});
