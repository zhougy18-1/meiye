import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeMessage, messageIssue } from '../src/utils/outreach.js';

const template = '上次做的{{SERVICE}}，还舒服吗？';
const selected = { name:'水润补水护理', hasUses:true, staff:'小美' };
const brand = 'M.77美肤空间';
test('项目、称呼及操作人可在本地开关，保留退出方式', () => {
  const text = composeMessage(template, selected, {address:'小禾',sender:'小叶',staff:true},brand);
  assert.match(text,/小禾你好，我是M.77美肤空间的小叶/);
  assert.match(text,/小美/);
  assert.equal(text.split('水润补水护理').length,2);
  assert.equal(messageIssue(text),'');
  assert.doesNotMatch(composeMessage(template,null,{uses:true,staff:true},brand),/水润|次数|小美|SERVICE/);
});
test('权益仅限已核实的同项目有效次卡', () => {
  const text = composeMessage(template,selected,{uses:true},brand);
  assert.match(text,/水润补水护理，还舒服吗？这个项目的次卡还有可用次数/);
  assert.equal(text.split('水润补水护理').length,2);
  assert.equal(messageIssue(text),'');
  assert.doesNotMatch(composeMessage(template,{...selected,hasUses:false},{uses:true},brand),/次数/);
});
test('编辑后缺少退出方式或加入宣传承诺、电话、未替换占位符会提示', () => {
  const text=composeMessage(template,selected,{},brand);
  for(const value of [text.split('\n')[0],text+'保证见效',text+'13800000000',text+'{{SERVICE}}',text+'还剩3次'])
    assert.ok(messageIssue(value));
  assert.equal(composeMessage('无占位符',selected,{},brand),'');
});
