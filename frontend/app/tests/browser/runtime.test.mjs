import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import process from 'node:process';

// Use an existing Playwright installation explicitly; never connect to a real
// user's browser profile or a production origin.
const base = 'http://127.0.0.1:15176';
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(new URL(process.env.DATABASE_URL).pathname, '/m77_runtime_test_20261224');
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
let browser, context, page;
const assetFailures = [], pageErrors = [], auditRequests = [];

before(async () => {
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {}) });
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const login = await context.request.post(`${base}/api/auth/login`, { data: { username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD } });
  assert.equal(login.status(), 200);
  const { accessToken } = await login.json();
  assert.ok(accessToken);
  await context.addInitScript(token => localStorage.setItem('accessToken', token), accessToken);
  page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('response', response => {
    if (/\.(css|js)(\?|$)/.test(response.url()) && response.status() >= 400) assetFailures.push({ url: response.url(), status: response.status() });
  });
  page.on('request', request => { if (/\/api\/packages\/holdings\/[^/]+\/audits/.test(request.url())) auditRequests.push(request.url()); });
});
after(async () => { await context?.close(); await browser?.close(); });

test('built site loads nine lazy routes without /js/css, /js/js, missing assets or page errors', async () => {
  await page.goto(`${base}/members`, { waitUntil: 'networkidle' });
  for (const route of ['/appointments', '/transactions', '/packages', '/reports', '/salaries', '/settings', '/sms-notifications', '/member-migrations']) {
    await page.evaluate(route => window.document.querySelector('#app').__vue_app__.config.globalProperties.$router.push(route), route);
    await page.waitForURL(base + route);
    await page.waitForLoadState('networkidle');
  }
  assert.deepEqual(assetFailures, []);
  assert.deepEqual(pageErrors, []);
  assert.equal(auditRequests.length, 0, 'visiting packages must not preload every audit ledger');
});

test('desktop card audit opens on demand, caches success and does not refetch on reopen', async () => {
  await page.goto(`${base}/packages`, { waitUntil: 'networkidle' });
  await page.locator('.holdings-table').getByRole('button', { name: '审计', exact: true }).first().click();
  await page.getByRole('dialog', { name: '套餐退款 / 作废审计记录' }).waitFor();
  await page.waitForLoadState('networkidle');
  assert.equal(auditRequests.length, 1);
  const dialog = page.getByRole('dialog', { name: '套餐退款 / 作废审计记录' });
  await dialog.locator('.el-dialog__headerbtn').click();
  await page.locator('.holdings-table').getByRole('button', { name: '审计', exact: true }).first().click();
  await page.waitForLoadState('networkidle');
  assert.equal(auditRequests.length, 1);
  await dialog.locator('.el-dialog__headerbtn').click();
});

test('mobile 429 backs off once, shows failure after a repeated limit, then permits explicit recovery', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}/packages`, { waitUntil: 'networkidle' });
  let attempts = 0;
  await page.route('**/api/packages/holdings/*/audits', async route => {
    attempts++;
    if (attempts <= 2) return route.fulfill({ status: 429, contentType: 'application/json', headers: { 'retry-after': '1' }, body: JSON.stringify({ message: 'isolated test rate limit' }) });
    return route.continue();
  });
  await page.locator('.holding-card').getByRole('button', { name: '审计', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: '套餐退款 / 作废审计记录' });
  await dialog.getByText('审计记录加载失败，请稍后重试').waitFor();
  assert.equal(attempts, 2, 'only one automatic retry');
  assert.equal(await dialog.getByText('暂无退款或作废记录').count(), 0, 'failure is not presented as an empty ledger');
  const rect = await dialog.boundingBox();
  assert.ok(rect.x >= 0 && rect.x + rect.width <= 391);
  await dialog.getByRole('button', { name: '重新加载', exact: true }).click();
  await page.waitForLoadState('networkidle');
  assert.equal(attempts, 3);
  assert.equal(await dialog.getByText('审计记录加载失败，请稍后重试').count(), 0);
  assert.ok(await page.evaluate(() => !!localStorage.getItem('accessToken')));
  assert.deepEqual(pageErrors, []);
  await page.unroute('**/api/packages/holdings/*/audits');
});
