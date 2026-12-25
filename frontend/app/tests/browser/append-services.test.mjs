import { before, after, test } from 'node:test';
import process from 'node:process';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import db from '../../../../backend/app/src/db/prisma.js';

const url = new URL(process.env.DATABASE_URL || '');
assert.equal(process.env.NODE_ENV, 'test'); assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.port, '13371'); assert.equal(url.pathname, '/m77_booking_card_test_20261224');
assert.equal(process.env.SMS_PROVIDER, 'mock'); assert.equal(process.env.WECHAT_MOCK_ENABLED, 'false');
const base = 'http://127.0.0.1:15176', marker = `appui-${randomUUID().slice(0, 10)}`;
const evidence = new URL('../../../../docs/evidence/appointment-append-20261224/', import.meta.url);
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const day = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const memberId = `${marker}-member`, staffId = `${marker}-staff`;
const serviceA = `${marker}-svc-a`, serviceB = `${marker}-svc-b`;
const planA = `${marker}-plan-a`, planB = `${marker}-plan-b`, holdingA = `${marker}-hold-a`, holdingB = `${marker}-hold-b`;
const mainId = `${marker}-main`, conflictId = `${marker}-conflict`, unassignedId = `${marker}-unassigned`;
const appointmentIds = [mainId, conflictId, unassignedId];
let browser, ownerContext, page, managerContext, stylistContext, ownerToken;
const pageErrors = [], writes = [];
const at = time => new Date(`${day}T${time}:00+08:00`);
async function login(username, password, viewport = { width: 1440, height: 1000 }) {
  const context = await browser.newContext({ locale: 'zh-CN', viewport });
  const response = await context.request.post(base + '/api/auth/login', { data: { username, password } });
  assert.equal(response.status(), 200);
  const { accessToken } = await response.json(); assert.ok(accessToken);
  await context.addInitScript(token => localStorage.setItem('accessToken', token), accessToken);
  return { context, token: accessToken };
}
async function openDetail(name, target = page) {
  await target.locator('.booking-card').filter({ hasText: name }).click();
  const dialog = target.getByRole('dialog', { name: '预约详情', exact: true });
  await dialog.waitFor(); return dialog;
}
async function openAppend(name, target = page) {
  const detail = await openDetail(name, target);
  await detail.getByRole('button', { name: '追加项目', exact: true }).click();
  const dialog = target.getByRole('dialog', { name: '追加项目', exact: true });
  await dialog.getByRole('button', { name: '保存追加', exact: true }).waitFor();
  await target.waitForLoadState('networkidle'); return dialog;
}
async function chooseExtra(dialog, target = page) {
  await dialog.locator('.el-select').click();
  assert.equal(await target.getByRole('option', { name: `${marker}虚构原护理`, exact: true }).count(), 0);
  await target.getByRole('option', { name: `${marker}虚构追加护理`, exact: true }).click();
  await dialog.locator('.el-dialog__title').click();
  await target.getByRole('option', { name: `${marker}虚构追加护理`, exact: true }).waitFor({ state: 'hidden' });
}
async function fillMinutes(dialog, value) {
  await dialog.getByRole('spinbutton', { name: '预计增加时长（分钟）' }).fill(String(value));
  await dialog.getByRole('spinbutton', { name: '预计增加时长（分钟）' }).press('Tab');
}
async function closeDetail(target = page) {
  const dialog = target.getByRole('dialog', { name: '预约详情', exact: true });
  await dialog.locator('.el-dialog__headerbtn').click(); await dialog.waitFor({ state: 'hidden' });
}
before(async () => {
  await mkdir(evidence, { recursive: true });
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH });
  const result = await login(process.env.ADMIN_USERNAME, process.env.ADMIN_PASSWORD);
  ownerContext = result.context; ownerToken = result.token;
  page = await ownerContext.newPage(); page.setDefaultTimeout(10000);
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => { if (/\/api\/appointments\/[^/]+\/services/.test(request.url()) && request.method() === 'PATCH') writes.push(request.url()); });
  await db.member.create({ data: { id: memberId, name: `${marker}虚构会员`, phone: '00000000000' } });
  await db.staff.create({ data: { id: staffId, name: `${marker}虚构美容师`, position: '美容师', canPerformService: true, countsCommission: true } });
  await db.service.createMany({ data: [
    { id: serviceA, name: `${marker}虚构原护理`, standardPrice: 100, status: 'AVAILABLE' },
    { id: serviceB, name: `${marker}虚构追加护理`, standardPrice: 80, status: 'AVAILABLE' },
  ] });
  await db.packagePlan.createMany({ data: [
    { id: planA, serviceId: serviceA, name: `${marker}原护理次卡`, totalUses: 3, price: 200, createdBy: 'isolated-test' },
    { id: planB, serviceId: serviceB, name: `${marker}追加护理次卡`, totalUses: 3, price: 150, createdBy: 'isolated-test' },
  ] });
  await db.packageHolding.createMany({ data: [
    { id: holdingA, memberId, planId: planA, planName: `${marker}原护理次卡`, totalUses: 3, remainingUses: 3, paidAmount: 200, paymentMethod: 'CASH', createdBy: 'isolated-test', createdByName: 'isolated-test', requestKey: `${marker}-purchase-a` },
    { id: holdingB, memberId, planId: planB, planName: `${marker}追加护理次卡`, totalUses: 3, remainingUses: 3, paidAmount: 150, paymentMethod: 'CASH', createdBy: 'isolated-test', createdByName: 'isolated-test', requestKey: `${marker}-purchase-b` },
  ] });
  for (const [id, name, start, end, staff, status] of [
    [mainId, `${marker}虚构服务中客户`, '10:00', '11:00', staffId, 'IN_SERVICE'],
    [conflictId, `${marker}虚构后续预约`, '11:30', '12:30', staffId, 'CONFIRMED'],
    [unassignedId, `${marker}虚构未指定客户`, '14:00', '15:00', null, 'PENDING'],
  ]) await db.appointment.create({ data: { id, memberId, customerName: name, customerPhone: '00000000000', appointmentTime: at(start), endTime: at(end), assignedStaffId: staff, status, ...(id === mainId && { packageHoldingId: holdingA }), services: { connect: [{ id: serviceA }] } } });
});
after(async () => {
  await stylistContext?.close(); await managerContext?.close(); await ownerContext?.close(); await browser?.close();
  const users = await db.user.findMany({ where: { username: { startsWith: marker } }, select: { id: true } });
  const anonymousAppointments = await db.appointment.findMany({ where: { id: { in: appointmentIds } }, select: { transactionId: true } });
  const linkedIds = anonymousAppointments.map(row => row.transactionId).filter(Boolean);
  const transactions = await db.transaction.findMany({ where: { OR: [{ memberId }, { id: { in: linkedIds } }] }, select: { id: true } });
  const transactionIds = transactions.map(row => row.id);
  const usages = await db.packageUsage.findMany({ where: { holdingId: { in: [holdingA, holdingB] } }, select: { id: true } });
  await db.checkoutRequest.deleteMany({ where: { transactionId: { in: transactionIds } } });
  await db.smsNotification.deleteMany({ where: { memberId } });
  await db.packageUsage.deleteMany({ where: { holdingId: { in: [holdingA, holdingB] } } });
  await db.appointmentRequest.deleteMany({ where: { appointmentId: { in: appointmentIds } } });
  await db.appointment.deleteMany({ where: { id: { in: appointmentIds } } });
  await db.transactionItem.deleteMany({ where: { transactionId: { in: transactionIds } } });
  await db.transactionCardLink.deleteMany({ where: { transactionId: { in: transactionIds } } });
  await db.transaction.deleteMany({ where: { id: { in: transactionIds } } });
  await db.packageHolding.deleteMany({ where: { id: { in: [holdingA, holdingB] } } });
  await db.packagePlan.deleteMany({ where: { id: { in: [planA, planB] } } });
  await db.service.deleteMany({ where: { id: { in: [serviceA, serviceB] } } });
  await db.member.deleteMany({ where: { id: memberId } });
  await db.refreshToken.deleteMany({ where: { userId: { in: users.map(row => row.id) } } });
  await db.user.deleteMany({ where: { id: { in: users.map(row => row.id) } } });
  await db.staff.deleteMany({ where: { id: staffId } });
  await db.actionLog.deleteMany({ where: { targetId: { in: [...appointmentIds, ...transactionIds, ...usages.map(row => row.id), memberId, staffId, holdingA, holdingB, planA, planB, serviceA, serviceB, ...users.map(row => row.id)] } } });
  assert.equal(await db.appointment.count({ where: { id: { in: appointmentIds } } }), 0);
  assert.equal(await db.member.count({ where: { id: memberId } }), 0);
  await db.$disconnect();
});

test('in-service appointment has add action; original projects excluded and missing minutes never submits', async () => {
  await page.goto(base + '/appointments', { waitUntil: 'networkidle' });
  const dialog = await openAppend(`${marker}虚构服务中客户`);
  assert.equal(await dialog.getByRole('spinbutton').inputValue(), '');
  await chooseExtra(dialog);
  assert.equal(await page.getByRole('option', { name: `${marker}虚构原护理`, exact: true }).count(), 0);
  await dialog.getByRole('button', { name: '保存追加', exact: true }).click();
  await dialog.getByText('请填写1至1440之间的整数分钟数', { exact: true }).waitFor();
  assert.equal(writes.length, 0);
});
test('extension overlap shows real 409 with inputs retained and original appointment untouched', async () => {
  const dialog = page.getByRole('dialog', { name: '追加项目', exact: true });
  await fillMinutes(dialog, 60);
  const response = page.waitForResponse(r => r.url().endsWith(`/appointments/${mainId}/services`) && r.request().method() === 'PATCH');
  await dialog.getByRole('button', { name: '保存追加', exact: true }).click(); assert.equal((await response).status(), 409);
  await dialog.getByText('该美容师在所选时段已有预约，请更换时间或人员', { exact: true }).waitFor();
  assert.equal(await dialog.getByRole('spinbutton').inputValue(), '60'); assert.match(await dialog.locator('.el-select').textContent(), /虚构追加护理/);
  const stored = await db.appointment.findUnique({ where: { id: mainId }, include: { services: true } });
  assert.equal(stored.endTime.toISOString(), at('11:00').toISOString()); assert.equal(stored.services.length, 1);
  await page.screenshot({ animations: 'disabled', path: new URL('append-desktop-conflict.png', evidence).pathname, fullPage: true });
});
test('390px add preview fits and saves on the original ID, extending to the adjacent slot', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = page.getByRole('dialog', { name: '追加项目', exact: true }); await fillMinutes(dialog, 30);
  await dialog.getByText('该美容师在所选时段已有预约，请更换时间或人员', { exact: true }).waitFor({ state: 'hidden' });
  await dialog.locator('.append-duration').getByText('90 分钟', { exact: true }).waitFor();
  const rect = await dialog.boundingBox(); assert.ok(rect.x >= 0 && rect.x + rect.width <= 391); assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await page.locator('.el-message').last().waitFor({ state: 'hidden' }); await dialog.evaluate(el => { el.parentElement.scrollTop = 0; });
  await page.screenshot({ animations: 'disabled', path: new URL('append-mobile-preview.png', evidence).pathname, fullPage: true });
  const response = page.waitForResponse(r => r.url().endsWith(`/appointments/${mainId}/services`) && r.request().method() === 'PATCH');
  await dialog.getByRole('button', { name: '保存追加', exact: true }).click(); assert.equal((await response).status(), 200);
  await dialog.waitFor({ state: 'hidden' }); await page.waitForLoadState('networkidle');
  const stored = await db.appointment.findUnique({ where: { id: mainId }, include: { services: true } });
  assert.equal(stored.services.length, 2); assert.equal(stored.endTime.toISOString(), at('11:30').toISOString()); assert.equal(stored.status, 'IN_SERVICE');
  assert.equal(await db.appointment.count({ where: { customerName: `${marker}虚构服务中客户` } }), 1);
  const detail = page.getByRole('dialog', { name: '预约详情', exact: true }); assert.match(await detail.textContent(), /11:30/); assert.match(await detail.textContent(), /虚构追加护理/);
  await closeDetail();
});
test('package covers only its project and checkout receives only the remaining project and original stylist', async () => {
  await page.setViewportSize({ width: 1440, height: 1000 }); let detail = await openDetail(`${marker}虚构服务中客户`);
  await detail.getByRole('button', { name: '完成服务', exact: true }).click(); await detail.waitFor({ state: 'hidden' }); await page.waitForLoadState('networkidle'); detail = await openDetail(`${marker}虚构服务中客户`);
  assert.equal(await detail.getByRole('button', { name: '追加项目', exact: true }).count(), 0); await page.waitForLoadState('networkidle');
  await detail.getByRole('button', { name: '套餐扣次', exact: true }).click();
  await page.getByRole('dialog', { name: '套餐扣次', exact: true }).getByRole('button', { name: '确定', exact: true }).click(); await page.waitForLoadState('networkidle');
  await detail.locator('.settlement-service').filter({ hasText: `${marker}虚构原护理` }).getByText('套餐已扣次', { exact: true }).waitFor();
  await detail.locator('.settlement-service').filter({ hasText: `${marker}虚构追加护理` }).getByText('待结算', { exact: true }).waitFor();
  assert.equal((await db.appointment.findUnique({ where: { id: mainId } })).status, 'COMPLETED'); assert.equal((await db.packageHolding.findUnique({ where: { id: holdingA } })).remainingUses, 2);
  await detail.locator('.appointment-package-form .el-select').click();
  assert.equal(await page.getByRole('option').filter({ hasText: `${marker}原护理次卡` }).count(), 0); await page.getByRole('option').filter({ hasText: `${marker}追加护理次卡` }).waitFor(); await detail.locator('.appointment-package-form .el-select').click();
  await page.screenshot({ animations: 'disabled', path: new URL('append-partial-settlement.png', evidence).pathname, fullPage: true });
  await detail.getByRole('button', { name: '去开单（剩余1项）', exact: true }).click(); await page.waitForURL(base + '/transactions'); await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: '确认收款', exact: true }).waitFor();
  await page.screenshot({ animations: 'disabled', path: new URL('append-checkout-remaining.png', evidence).pathname, fullPage: true });
  await page.locator('.receipt-table .service-name').filter({ hasText: '虚构追加护理' }).waitFor();
  assert.equal(await page.locator('.receipt-table .service-name').count(), 1, await page.locator('.receipt-panel').innerText()); assert.match(await page.locator('.receipt-table .service-name').textContent(), /虚构追加护理/);
  const response = page.waitForResponse(r => r.url().endsWith('/api/transactions') && r.request().method() === 'POST');
  await page.getByRole('button', { name: '确认收款', exact: true }).click(); const sale = await response; assert.equal(sale.status(), 200);
  const tx = await sale.json(); assert.equal(tx.actualPaidAmount, '80.00'); assert.equal(tx.staffId, staffId); assert.deepEqual(tx.items.map(item => item.serviceId), [serviceB]);
  assert.equal((await db.appointment.findUnique({ where: { id: mainId } })).status, 'BILLED'); assert.equal((await db.packageHolding.findUnique({ where: { id: holdingB } })).remainingUses, 3);
});
test('manager can append to an unassigned booking and the unassigned column stays last', async () => {
  const result = await login(process.env.MANAGER_USERNAME, process.env.MANAGER_PASSWORD, { width: 390, height: 844 }); managerContext = result.context;
  const managerPage = await managerContext.newPage(); managerPage.setDefaultTimeout(10000); await managerPage.goto(base + '/appointments', { waitUntil: 'networkidle' });
  assert.equal(await managerPage.locator('.staff-heading').last().locator('strong').textContent(), '未指定美容师');
  const dialog = await openAppend(`${marker}虚构未指定客户`, managerPage); await chooseExtra(dialog, managerPage); await fillMinutes(dialog, 20);
  const response = managerPage.waitForResponse(r => r.url().endsWith(`/appointments/${unassignedId}/services`) && r.request().method() === 'PATCH');
  await dialog.getByRole('button', { name: '保存追加', exact: true }).click(); assert.equal((await response).status(), 200); await dialog.waitFor({ state: 'hidden' }); await managerPage.waitForLoadState('networkidle');
  const stored = await db.appointment.findUnique({ where: { id: unassignedId } }); assert.equal(stored.assignedStaffId, null); assert.equal(stored.endTime.toISOString(), at('15:20').toISOString());
  await closeDetail(managerPage); assert.match(await managerPage.locator('.staff-column').last().textContent(), /虚构未指定客户/); assert.ok(await managerPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});
test('completed and cancelled cards offer no add action; stylist has no mutation controls', async () => {
  for (const [status, name] of [['COMPLETED', '虚构已完成'], ['CANCELLED', '虚构已取消']]) {
    const id = `${marker}-${status.toLowerCase()}`; appointmentIds.push(id);
    await db.appointment.create({ data: { id, memberId, customerName: `${marker}${name}`, customerPhone: '00000000000', appointmentTime: at(status === 'COMPLETED' ? '16:00' : '17:00'), endTime: at(status === 'COMPLETED' ? '17:00' : '18:00'), assignedStaffId: staffId, status, services: { connect: [{ id: serviceA }] } } });
  }
  await page.goto(base + '/appointments', { waitUntil: 'networkidle' });
  for (const name of ['虚构已完成', '虚构已取消']) { const detail = await openDetail(`${marker}${name}`); assert.equal(await detail.getByRole('button', { name: '追加项目', exact: true }).count(), 0); await closeDetail(); }
  const username = `${marker}-stylist`, password = 'local-append-ui-test-123';
  const created = await ownerContext.request.post(base + '/api/users/staff-accounts', { headers: { authorization: `Bearer ${ownerToken}` }, data: { username, password, role: 'STYLIST', staffId } }); assert.equal(created.status(), 200);
  const result = await login(username, password); stylistContext = result.context; const stylistPage = await stylistContext.newPage(); stylistPage.setDefaultTimeout(10000);
  await stylistPage.goto(base + '/appointments', { waitUntil: 'networkidle' }); const detail = await openDetail(`${marker}虚构后续预约`, stylistPage);
  assert.equal(await detail.getByRole('button', { name: '追加项目', exact: true }).count(), 0); assert.equal(await detail.getByRole('button', { name: '调整预约', exact: true }).count(), 0); assert.deepEqual(pageErrors, []);
});


test('anonymous completed booking keeps both performed projects, including one newly unavailable, in cash checkout', async () => {
  const id = `${marker}-anonymous`; appointmentIds.push(id);
  await db.appointment.create({ data: { id, customerName: `${marker}虚构散客`, customerPhone: '00000000000', appointmentTime: at('18:00'), endTime: at('19:00'), status: 'IN_SERVICE', services: { connect: [{ id: serviceA }] } } });
  await page.goto(base + '/appointments', { waitUntil: 'networkidle' });
  let dialog = await openAppend(`${marker}虚构散客`); await chooseExtra(dialog); await fillMinutes(dialog, 15);
  const changed = page.waitForResponse(r => r.url().endsWith(`/appointments/${id}/services`) && r.request().method() === 'PATCH');
  await dialog.getByRole('button', { name: '保存追加', exact: true }).click(); assert.equal((await changed).status(), 200);
  await dialog.waitFor({ state: 'hidden' }); await page.waitForLoadState('networkidle');
  dialog = page.getByRole('dialog', { name: '预约详情', exact: true });
  await dialog.getByRole('button', { name: '完成服务', exact: true }).click(); await dialog.waitFor({ state: 'hidden' }); await page.waitForLoadState('networkidle');
  dialog = await openDetail(`${marker}虚构散客`);
  await db.service.update({ where: { id: serviceA }, data: { status: 'UNAVAILABLE' } });
  await dialog.getByRole('button', { name: '去开单（剩余2项）', exact: true }).click(); await page.waitForURL(base + '/transactions'); await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: '确认收款', exact: true }).waitFor();
  await page.locator('.receipt-table .service-name').filter({ hasText: '虚构追加护理' }).waitFor();
  assert.equal(await page.locator('.receipt-table .service-name').count(), 2, await page.locator('.receipt-panel').innerText());
  assert.match(await page.locator('.receipt-member').innerText(), new RegExp(`${marker}虚构散客`));
  const response = page.waitForResponse(r => r.url().endsWith('/api/transactions') && r.request().method() === 'POST');
  await page.getByRole('button', { name: '确认收款', exact: true }).click(); const sale = await response; assert.equal(sale.status(), 200);
  const transaction = await sale.json(); assert.equal(transaction.customerName, `${marker}虚构散客`); assert.equal(transaction.memberId, null); assert.equal(transaction.staffId, null); assert.equal(transaction.actualPaidAmount, '180.00');
  assert.deepEqual(transaction.items.map(item => item.serviceId).sort(), [serviceA, serviceB].sort());
  assert.equal((await db.appointment.findUnique({ where: { id } })).status, 'BILLED');
});
