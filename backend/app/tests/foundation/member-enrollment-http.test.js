import { triggerDDL } from '../mysql-trigger.js';
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import prisma from '../../src/db/prisma.js';

const database = new URL(process.env.DATABASE_URL || '');
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '13371');
assert.equal(database.pathname, '/m77_booking_card_test_20261224');
assert.equal(process.env.SMS_PROVIDER, 'mock');
assert.equal(process.env.WECHAT_MOCK_ENABLED, 'false');
const base = 'http://127.0.0.1:13372/api';
const marker = randomUUID();
const prefix = `虚构办卡-${marker.slice(0, 12)}`;
const cardTypeId = `enroll-type-${marker}`, unavailableId = `enroll-off-${marker}`;
const staffId = `enroll-staff-${marker}`, inactiveId = `enroll-inactive-${marker}`;
const actorUsernames = [`enroll-stylist-${marker.slice(0, 12)}`, `enroll-cashier-${marker.slice(0, 12)}`];
const requestKeys = [];
let owner, manager, stylist, cashier;
const call = (path, method, body, token = owner) => fetch(base + path, {
  method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const post = (body, token) => call('/members', 'POST', body, token);
const bodyFor = suffix => {
  const requestKey = `enroll-${suffix}-${marker}`;
  requestKeys.push(`member-enroll:${createHash('sha256').update(JSON.stringify(requestKey)).digest('hex')}`);
  return { name: `${prefix}-${suffix}`, phone: '00000000000', cardTypeId, quotedPrice: '250.00', requestKey, paymentMethod: 'CASH', staffId };
};
const dropTrigger = () => triggerDDL('DROP TRIGGER IF EXISTS test_enrollment_audit');

before(async () => {
  for (const [username, password, assign] of [
    [process.env.ADMIN_USERNAME, process.env.ADMIN_PASSWORD, value => { owner = value; }],
    [process.env.MANAGER_USERNAME, process.env.MANAGER_PASSWORD, value => { manager = value; }],
  ]) {
    const response = await call('/auth/login', 'POST', { username, password }, null);
    assert.equal(response.status, 200);
    assign((await response.json()).accessToken);
  }
  await prisma.cardType.createMany({ data: [
    { id: cardTypeId, name: `${prefix}-可售等级`, initialPrice: 250, discountRate: 0.85, status: 'AVAILABLE' },
    { id: unavailableId, name: `${prefix}-停售等级`, initialPrice: 100, discountRate: 1, status: 'UNAVAILABLE' },
  ] });
  await prisma.staff.createMany({ data: [
    { id: staffId, name: `${prefix}-员工`, position: '美容师', canPerformService: true, countsCommission: true },
    { id: inactiveId, name: `${prefix}-离职`, position: '美容师', status: 'INACTIVE', countsCommission: true },
  ] });
  for (const [index, role] of ['STYLIST', 'CASHIER'].entries()) {
    const linkedStaff = index ? inactiveId : staffId;
    // Use active employees for login; the inactive case is checked separately.
    if (index) await prisma.staff.update({ where: { id: linkedStaff }, data: { status: 'ACTIVE' } });
    const created = await call('/users/staff-accounts', 'POST', { username: actorUsernames[index], password: 'isolated-enrollment-test-password', role, staffId: linkedStaff });
    assert.equal(created.status, 200);
    const login = await call('/auth/login', 'POST', { username: actorUsernames[index], password: 'isolated-enrollment-test-password' }, null);
    assert.equal(login.status, 200);
    const token = (await login.json()).accessToken;
    if (index) cashier = token; else stylist = token;
  }
});

after(async () => {
  await dropTrigger();
  const members = await prisma.member.findMany({ where: { name: { startsWith: prefix } }, select: { id: true } });
  const memberIds = members.map(item => item.id);
  const cards = await prisma.card.findMany({ where: { memberId: { in: memberIds } }, select: { id: true } });
  const transactions = await prisma.transaction.findMany({ where: { memberId: { in: memberIds } }, select: { id: true } });
  const users = await prisma.user.findMany({ where: { username: { in: actorUsernames } }, select: { id: true } });
  const ids = [...memberIds, ...cards.map(item => item.id), ...transactions.map(item => item.id), ...users.map(item => item.id), staffId, inactiveId];
  await prisma.smsNotification.deleteMany({ where: { memberId: { in: memberIds } } });
  await prisma.checkoutRequest.deleteMany({ where: { requestKey: { in: requestKeys } } });
  await prisma.transaction.deleteMany({ where: { memberId: { in: memberIds } } });
  await prisma.card.deleteMany({ where: { memberId: { in: memberIds } } });
  await prisma.member.deleteMany({ where: { id: { in: memberIds } } });
  await prisma.refreshToken.deleteMany({ where: { userId: { in: users.map(item => item.id) } } });
  await prisma.user.deleteMany({ where: { username: { in: actorUsernames } } });
  await prisma.staff.deleteMany({ where: { id: { in: [staffId, inactiveId] } } });
  await prisma.cardType.deleteMany({ where: { id: { in: [cardTypeId, unavailableId] } } });
  await prisma.actionLog.deleteMany({ where: { targetId: { in: ids } } });
  assert.equal(await prisma.member.count({ where: { name: { startsWith: prefix } } }), 0);
  await prisma.$disconnect();
});

test('owner and manager can still create an ordinary member without cards or income', async () => {
  for (const [suffix, token] of [['owner-plain', owner], ['manager-plain', manager]]) {
    const response = await post({ name: `${prefix}-${suffix}`, phone: '00000000000' }, token);
    assert.equal(response.status, 200);
    const member = await response.json();
    assert.equal(await prisma.card.count({ where: { memberId: member.id } }), 0);
    assert.equal(await prisma.transaction.count({ where: { memberId: member.id } }), 0);
  }
});

test('selecting an existing level atomically creates member, priced card, income, staff attribution and audits', async () => {
  const body = bodyFor('purchase');
  const response = await post(body);
  assert.equal(response.status, 200);
  const member = await response.json();
  assert.equal(member.cards.length, 1);
  const card = member.cards[0];
  assert.equal(card.cardTypeId, cardTypeId);
  assert.equal(card.balance, '250');
  assert.equal(card.cardType.discountRate, '0.85');
  assert.equal(member.classification, null, 'import classification is not a purchased card level');
  const transaction = await prisma.transaction.findFirst({ where: { memberId: member.id } });
  assert.equal(transaction.transactionType, 'CARD_PURCHASE');
  assert.equal(transaction.actualPaidAmount.toString(), '250');
  assert.equal(transaction.notes, `ISSUE_CARD:${card.id}`);
  assert.equal(transaction.staffId, staffId);
  const audits = await prisma.actionLog.findMany({ where: { targetId: { in: [member.id, card.id] }, path: { startsWith: 'business:' } } });
  assert.equal(audits.filter(row => row.path === 'business:member-create').length, 1);
  const purchase = audits.find(row => row.path === 'business:card-purchase');
  assert.equal(purchase.afterState.cardTypeId, cardTypeId);
  assert.equal(purchase.afterState.amount, '250');
  assert.ok(!JSON.stringify(audits).includes(body.phone));
});

test('owner can enroll without staff when the optional list is unavailable', async () => {
  const body = { ...bodyFor('no-staff'), staffId: null, gender: 'UNKNOWN', birthday: null, notes: null, smsNotificationEnabled: false };
  const response = await post(body);
  assert.equal(response.status, 200);
  const member = await response.json();
  assert.equal(member.cards.length, 1);
  const rows = await prisma.transaction.findMany({ where: { memberId: member.id } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].staffId, null);
  assert.equal(rows[0].actualPaidAmount.toString(), '250');
});

test('eight concurrent requests and a later retry return one member, one card and one payment', async () => {
  const body = bodyFor('concurrent');
  const responses = await Promise.all(Array.from({ length: 8 }, () => post(body)));
  const members = await Promise.all(responses.map(async response => { assert.equal(response.status, 200); return response.json(); }));
  assert.equal(new Set(members.map(item => item.id)).size, 1);
  assert.equal(new Set(members.map(item => item.cards[0].id)).size, 1);
  const retry = await post(body);
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).id, members[0].id);
  assert.equal(await prisma.member.count({ where: { name: body.name } }), 1);
  assert.equal(await prisma.card.count({ where: { memberId: members[0].id } }), 1);
  assert.equal(await prisma.transaction.count({ where: { memberId: members[0].id } }), 1);
});

test('reusing a successful request key for different member details is rejected without a second payment', async () => {
  const body = bodyFor('changed');
  assert.equal((await post(body)).status, 200);
  const changed = { ...body, name: `${prefix}-changed-other` };
  assert.equal((await post(changed)).status, 409);
  assert.equal(await prisma.member.count({ where: { name: changed.name } }), 0);
});

test('manager, stylist and cashier cannot turn member creation into card issuing', async () => {
  for (const [suffix, token] of [['manager', manager], ['stylist', stylist], ['cashier', cashier]]) {
    const body = bodyFor(`forbidden-${suffix}`);
    assert.equal((await post(body, token)).status, 403);
    assert.equal(await prisma.member.count({ where: { name: body.name } }), 0);
  }
});

test('unavailable, missing or repriced levels and inactive staff leave no partial member', async () => {
  await prisma.staff.update({ where: { id: inactiveId }, data: { status: 'INACTIVE' } });
  for (const [suffix, overrides, expected] of [
    ['unavailable', { cardTypeId: unavailableId }, 400],
    ['missing', { cardTypeId: `missing-${marker}` }, 400],
    ['price', { quotedPrice: '200.00' }, 409],
    ['staff', { staffId: inactiveId }, 400],
  ]) {
    const body = { ...bodyFor(suffix), ...overrides };
    assert.equal((await post(body)).status, expected);
    assert.equal(await prisma.member.count({ where: { name: body.name } }), 0);
  }
});

test('card enrollment requires a key, a quoted price and an external payment method', async () => {
  for (const [suffix, change] of [
    ['no-key', body => { delete body.requestKey; }],
    ['no-price', body => { delete body.quotedPrice; }],
    ['no-payment', body => { delete body.paymentMethod; }],
    ['circular-payment', body => { body.paymentMethod = 'MEMBER_CARD'; }],
  ]) {
    const body = bodyFor(suffix); change(body);
    assert.equal((await post(body)).status, 400);
    assert.equal(await prisma.member.count({ where: { name: body.name } }), 0);
  }
});

test('member-create and card-purchase audit failures roll back member, card, payment and idempotency reservation', async () => {
  for (const action of ['member-create', 'card-purchase']) {
    const body = bodyFor(`audit-${action}`);
    triggerDDL(`CREATE TRIGGER test_enrollment_audit BEFORE INSERT ON ActionLog FOR EACH ROW BEGIN IF NEW.path = 'business:${action}' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'isolated enrollment audit failure'; END IF; END`);
    try {
      assert.equal((await post(body)).status, 500);
      assert.equal(await prisma.member.count({ where: { name: body.name } }), 0);
      assert.equal(await prisma.card.count({ where: { cardTypeId, member: { name: body.name } } }), 0);
      assert.equal(await prisma.checkoutRequest.count({ where: { requestKey: requestKeys.at(-1) } }), 0);
    } finally { await dropTrigger(); }
    const retry = await post(body);
    assert.equal(retry.status, 200, 'same request can retry after atomic rollback');
    const member = await retry.json();
    assert.equal(await prisma.transaction.count({ where: { memberId: member.id } }), 1);
  }
});
