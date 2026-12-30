import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editedMessageIssue, composeMessage, messageIssue, verifiedClipboard } from '../src/utils/outreach.js';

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
  for(const value of [text.split('\n')[0],text+'保证见效',text+'13800000000',text+'{{SERVICE}}',text+'还剩3次',text+'私密护理',text+'过敏史'])
    assert.ok(messageIssue(value));
  assert.equal(composeMessage('无占位符',selected,{},brand),'');
});

test('支持 ClipboardItem 时在点击的同步阶段请求写入，复核前拿不到文案',async()=>{
  const gate=Promise.withResolvers();let blob;
  class Item { constructor(parts) {this.parts=parts;} }
  const clipboard={write:([item])=>{blob=item.parts['text/plain'];return blob.then(()=>{});}};
  const result=verifiedClipboard('虚构文案',()=>gate.promise,clipboard,Item);
  assert.ok(blob instanceof Promise);
  gate.resolve();
  assert.equal(await result,true);
  assert.equal(await (await blob).text(),'虚构文案');
  await assert.rejects(verifiedClipboard('不可复制',async()=>{throw Error('已拒收')},clipboard,Item),/已拒收/);
  await assert.rejects(blob,/已拒收/);
});
test('微信环境无剪贴板、同步权限拒绝和异步权限拒绝均不报成功',async()=>{
  class Item {}
  for(const clipboard of [{},{write(){throw Error('denied')}},{write:async()=>{throw Error('denied')}}]){
    let checks=0;
    assert.equal(await verifiedClipboard('虚构文案',async()=>checks++,clipboard,Item),false);
    assert.equal(checks,1);
  }
});

test('受限容器拒绝读取剪贴板能力时仍先复核，绝不报告复制成功',async()=>{
  const blocked={get write(){throw new Error('denied')}};
  let checks=0;
  assert.equal(await verifiedClipboard('虚构文本',async()=>checks++,blocked,class Item {}),false);
  assert.equal(checks,1);
  await assert.rejects(verifiedClipboard('虚构文本',async()=>{throw Error('拒收')},blocked,class Item {}),/拒收/);
  for(const label of ['祛痘','问题肌','产后护理','敏感肌'])
    assert.ok(messageIssue(composeMessage(template,selected,{},brand)+label));
});

test('手改仅允许问候和标点，不能新增未分类项目、虚构次卡和营销用语',()=>{
  const text=composeMessage(template,selected,{},brand);
  assert.equal(editedMessageIssue(text.replace('你好，','您好，\n'),text,false),'');
  for(const replacement of ['痘肌平衡修复','护理','送你体验卡','次卡还有可用次数','特别护理']){
    assert.ok(editedMessageIssue(text.replace(selected.name,replacement),text,false));
  }
  assert.ok(editedMessageIssue(text+'多做一次吧',text,false));
  assert.ok(editedMessageIssue(text.replace('你好','您好'),text,true));
});
test('异步复核拒绝时 ClipboardItem 不能读取正文',async()=>{
  let payload;
  class Item {constructor(parts){payload=parts['text/plain'];}}
  await assert.rejects(verifiedClipboard('虚构文案',async()=>{throw Error('停止联系');},
    {write:async()=>{await payload;}},Item),/停止联系/);
  await assert.rejects(payload,/停止联系/);
});

test('工作台区分可生成、待处理、待回标及原因，搜索尾号不会串人',async()=>{
  const {workbenchRows,outreachAction,outreachSelection,composeFirstCare}=await import('../src/utils/outreach.js');
  const items=['BLOCKED','PENDING','ACTION','READY'].map((state,i)=>({state,name:'示例',phoneLast4:'000'+i,scene:'FIRST_CARE'}));
  assert.deepEqual(workbenchRows(items,'ALL','').map(r=>r.state),['READY','ACTION','PENDING','BLOCKED']);
  assert.deepEqual(workbenchRows(items,'READY','0001'),[]);
  assert.deepEqual(workbenchRows(items,'ALL',' 0001 '),[items[1]]);
  assert.equal(outreachAction(items[2],false),'交老板核实');
  assert.equal(outreachAction(items[3],false),'生成关怀文案');
  assert.equal(outreachAction({...items[3],scene:'FOLLOWUP'},true),'生成回访文案');
  assert.deepEqual(items.map(r=>outreachSelection(r).autoGenerate),[false,false,false,true]);
  assert.equal(outreachSelection({...items[3],needsChoice:true}).autoGenerate,false);
  assert.equal(composeFirstCare('上次做的{{SERVICE}}','门店'),'');
});
