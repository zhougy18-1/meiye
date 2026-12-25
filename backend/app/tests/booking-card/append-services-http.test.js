import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import db from '../../src/db/prisma.js';

const url = new URL(process.env.DATABASE_URL || '');
assert.equal(process.env.NODE_ENV, 'test'); assert.equal(url.hostname, '127.0.0.1'); assert.equal(url.port, '13371');
assert.equal(url.pathname, '/m77_booking_card_test_20261224'); assert.equal(process.env.SMS_PROVIDER, 'mock');
assert.equal(process.env.WECHAT_MOCK_ENABLED, 'false');
const base = 'http://127.0.0.1:13372/api', marker = `append-${randomUUID().slice(0, 12)}`;
const staffId = `${marker}-staff`, serviceIds = [0,1,2].map(i => `${marker}-svc-${i}`), ids = [];
const fixturePassword = randomUUID();
let owner, manager, stylist, cashier;
const call = async (path, method = 'GET', body, token = owner) => {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, ...(body && { body: JSON.stringify(body) }) });
  return { status: res.status, body: await res.json() };
};
const snapshot = row => ({ appointmentTime: new Date(row.appointmentTime).toISOString(), endTime: row.endTime ? new Date(row.endTime).toISOString() : null, assignedStaffId: row.assignedStaffId || null, status: row.status, serviceIds: row.services.map(s => s.id).sort() });
const time = (day, hour) => new Date(`2045-08-${String(day).padStart(2,'0')}T${String(hour).padStart(2,'0')}:00:00.000Z`);
async function make(extra = {}) {
  const id = `${marker}-${ids.length}`; ids.push(id);
  return db.appointment.create({ data: { id, customerName: '虚构追加客户', customerPhone: '00000000000', appointmentTime: time(1,1), endTime: time(1,2), services: { connect: [{ id: serviceIds[0] }] }, ...extra }, include: { services: true } });
}
const payload = (row, extra = {}) => ({ serviceIds: [serviceIds[1]], additionalMinutes: 30, expectedAppointment: snapshot(row), ...extra });
const append = (row, body = payload(row), token = owner) => call(`/appointments/${row.id}/services`, 'PATCH', body, token);
const unchanged = async row => assert.deepEqual(snapshot(await db.appointment.findUnique({ where: { id: row.id }, include: { services: true } })), snapshot(row));
before(async () => {
  for (const [username, password, assign] of [[process.env.ADMIN_USERNAME,process.env.ADMIN_PASSWORD,t=>{owner=t;}],[process.env.MANAGER_USERNAME,process.env.MANAGER_PASSWORD,t=>{manager=t;}]]) {
    const r=await call('/auth/login','POST',{username,password},null); assert.equal(r.status,200); assign(r.body.accessToken);
  }
  await db.staff.createMany({data:[{id:staffId,name:'虚构追加美容师',position:'美容师',canPerformService:true},{id:`${staffId}-cashier`,name:'虚构追加收银员',position:'收银员',canPerformService:false}]});
  await db.service.createMany({data:serviceIds.map((id,i)=>({id,name:`${marker}-虚构项目${i}`,standardPrice:100+i*50,status:i===2?'UNAVAILABLE':'AVAILABLE'}))});
  for (const role of ['STYLIST','CASHIER']) {
    const username=`${marker}-${role}`;
    await db.user.create({data:{username,password:await bcrypt.hash(fixturePassword,4),role,staffId:role==='STYLIST'?staffId:`${staffId}-cashier`}});
    const r=await call('/auth/login','POST',{username,password:fixturePassword},null); assert.equal(r.status,200);
    if(role==='STYLIST')stylist=r.body.accessToken;else cashier=r.body.accessToken;
  }
});
after(async()=>{
  await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS append_audit_failure');
  await db.actionLog.deleteMany({where:{targetId:{in:ids}}});
  await db.appointmentRequest.deleteMany({where:{appointmentId:{in:ids}}});
  await db.appointment.deleteMany({where:{id:{in:ids}}});
  const users=await db.user.findMany({where:{username:{startsWith:marker}},select:{id:true}});
  await db.refreshToken.deleteMany({where:{userId:{in:users.map(u=>u.id)}}});
  await db.user.deleteMany({where:{id:{in:users.map(u=>u.id)}}});
  await db.staff.deleteMany({where:{id:{in:[staffId,`${staffId}-cashier`]}}});
  await db.service.deleteMany({where:{id:{in:serviceIds}}});
  assert.equal(await db.appointment.count({where:{id:{in:ids}}}),0);
  await db.$disconnect();
});

test('in-service appointment gains a project on the same row, extends duration and records before/after audit',async()=>{
  const row=await make({status:'IN_SERVICE',assignedStaffId:staffId});
  const count=await db.appointment.count();
  const r=await append(row); assert.equal(r.status,200);
  assert.equal(r.body.id,row.id); assert.equal(r.body.status,'IN_SERVICE');
  assert.deepEqual(r.body.services.map(s=>s.id).sort(),serviceIds.slice(0,2).sort());
  assert.equal(r.body.endTime,'2045-08-01T02:30:00.000Z'); assert.equal(r.body.appointmentTime,row.appointmentTime.toISOString());
  assert.equal(await db.appointment.count(),count);
  assert.deepEqual([...r.body.settlement.pendingServiceIds].sort(),serviceIds.slice(0,2).sort());
  const audit=await db.actionLog.findFirst({where:{targetId:row.id,path:'business:appointment-append-services'}});
  assert.deepEqual(audit.beforeState,snapshot(row)); assert.equal(audit.afterState.additionalMinutes,30);
  assert.deepEqual(audit.afterState.addedServiceIds,[serviceIds[1]]); assert.ok(audit.completedAt);
});
test('pending, confirmed and arrived can append; manager has the same permission as rescheduling',async()=>{
  for(const status of ['PENDING','CONFIRMED','ARRIVED']) {
    const row=await make({status}); const r=await append(row,payload(row),manager);
    assert.equal(r.status,200); assert.equal(r.body.status,status); assert.equal(r.body.assignedStaffId,null);
  }
});
test('completed, billed, cancelled, expired and no-show cannot append',async()=>{
  for(const status of ['COMPLETED','BILLED','CANCELLED','EXPIRED','NO_SHOW']) {
    const row=await make({status}); assert.equal((await append(row)).status,409); await unchanged(row);
  }
});
test('stylist, cashier and anonymous cannot append projects',async()=>{
  const row=await make();
  for(const token of [stylist,cashier])assert.equal((await append(row,payload(row),token)).status,403);
  assert.equal((await append(row,payload(row),null)).status,401); await unchanged(row);
});
test('six simultaneous retries append once and extend once, with one business audit',async()=>{
  const row=await make(); const body=payload(row);
  const results=await Promise.all(Array.from({length:6},()=>append(row,body)));
  assert.deepEqual(results.map(r=>r.status),Array(6).fill(200));
  assert.equal(new Set(results.map(r=>r.body.endTime)).size,1);
  assert.equal(results[0].body.endTime,'2045-08-01T02:30:00.000Z');
  assert.equal(await db.actionLog.count({where:{targetId:row.id,path:'business:appointment-append-services'}}),1);
});
test('a stale append cannot overwrite changed schedule, status, staff or service list',async()=>{
  const row=await make(); const first=await append(row); assert.equal(first.status,200);
  const stale=await append(row,payload(row,{additionalMinutes:60})); assert.equal(stale.status,409);
  assert.equal((await db.appointment.findUnique({where:{id:row.id}})).endTime.toISOString(),'2045-08-01T02:30:00.000Z');
  const other=await make(); await db.appointment.update({where:{id:other.id},data:{status:'IN_SERVICE'}});
  assert.equal((await append(other)).status,409);
});
test('extension checks the full stylist interval and leaves booking unchanged when it clashes',async()=>{
  const row=await make({assignedStaffId:staffId,appointmentTime:time(3,1),endTime:time(3,2)});
  await make({assignedStaffId:staffId,appointmentTime:time(3,2),endTime:time(3,3)});
  const r=await append(row); assert.equal(r.status,409); assert.match(r.body.message,/美容师/); await unchanged(row);
});
test('extending exactly up to the next stylist booking is permitted',async()=>{
  const row=await make({assignedStaffId:staffId,appointmentTime:time(4,1),endTime:time(4,2)});
  await make({assignedStaffId:staffId,appointmentTime:time(4,3),endTime:time(4,4)});
  assert.equal((await append(row,payload(row,{additionalMinutes:60}))).status,200);
});
test('concurrent append and new booking cannot double-book the same stylist',async()=>{
  const row=await make({assignedStaffId:staffId,appointmentTime:time(5,1),endTime:time(5,2)});
  const createdId=`${marker}-created`; ids.push(createdId);
  const results=await Promise.all([
    append(row,payload(row,{additionalMinutes:60})),
    call('/appointments','POST',{requestKey:`${marker}-create`,customerName:marker,customerPhone:'00000000000',appointmentTime:time(5,2).toISOString(),endTime:time(5,3).toISOString(),assignedStaffId:staffId,serviceIds:[serviceIds[0]]}),
  ]);
  const made=results[1]; if(made.status===200)ids.push(made.body.id);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
});
test('missing, unavailable, duplicate and already-present projects are rejected without partial change',async()=>{
  const row=await make();
  for(const addIds of [['absent'],[serviceIds[2]],[serviceIds[1],serviceIds[1]],[serviceIds[0]]]) {
    assert.equal((await append(row,payload(row,{serviceIds:addIds}))).status,400); await unchanged(row);
  }
});
test('invalid minute counts and a cross-day extension are rejected',async()=>{
  const row=await make();
  for(const additionalMinutes of [0,-1,1.5,1441])assert.equal((await append(row,payload(row,{additionalMinutes}))).status,400);
  const late=await make({appointmentTime:time(6,14),endTime:time(6,15)});
  assert.equal((await append(late,payload(late,{additionalMinutes:120}))).status,400); await unchanged(late);
});
test('legacy missing end time explicitly uses one hour plus the entered extra minutes',async()=>{
  const row=await make({endTime:null}); const r=await append(row);
  assert.equal(r.status,200); assert.equal(r.body.endTime,'2045-08-01T02:30:00.000Z');
});
test('unassigned bookings check the extended bed interval rather than only the old start window',async()=>{
  const row=await make({appointmentTime:time(7,1),endTime:time(7,2),bedId:'B1'});
  await make({appointmentTime:new Date('2045-08-07T03:30:00Z'),endTime:time(7,5),bedId:'B1'});
  const r=await append(row,payload(row,{additionalMinutes:120}));
  assert.equal(r.status,409); assert.match(r.body.message,/床位/); await unchanged(row);
});
test('audit failure rolls back project links and end time, then the same request can recover',async()=>{
  const row=await make(); const body=payload(row);
  await db.$executeRawUnsafe("CREATE TRIGGER append_audit_failure BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path = 'business:appointment-append-services' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'isolated append audit failure'; END IF; END");
  try {assert.equal((await append(row,body)).status,500);await unchanged(row);}
  finally {await db.$executeRawUnsafe('DROP TRIGGER append_audit_failure');}
  assert.equal((await append(row,body)).status,200);
});
