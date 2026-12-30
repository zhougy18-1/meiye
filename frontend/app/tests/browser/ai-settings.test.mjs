// DOM tests run with an external jsdom install, no live server or browser profile.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {setImmediate} from 'node:timers/promises';
import process from 'node:process';

const {JSDOM}=await import(pathToFileURL(process.env.JSDOM_MODULE_PATH).href);
const {window}=new JSDOM('<div id="app"></div>',{url:'http://127.0.0.1/'});
for(const k of ['window','document','Document','ShadowRoot','HTMLElement','SVGElement','Element','Node'])globalThis[k]=window[k];
const {createApp,h,nextTick}=await import('vue');
const {parse,compileScript}=await import('vue/compiler-sfc');
const url=s=>'data:text/javascript;charset=utf-8,'+encodeURIComponent(s);
const compiled=path=>compileScript(parse(readFileSync(new URL(path,import.meta.url),'utf8')).descriptor,
  {id:'ai-unit',inlineTemplate:true}).content;
const stub=url([
  'export const getAiSettings=async()=>structuredClone(globalThis.qa.row);',
  'export const saveAiSettings=async data=>globalThis.qa.save(data);',
  'export const testAiSettings=async revision=>globalThis.qa.probe(revision);',
  'export const setPolicy=async data=>globalThis.qa.policy(data);',
  'export const ElMessageBox={confirm:async()=>true};',
  'export const useRoute=()=>({query:{tab:"ai"}});',
  'export const useUserStore=()=>({userRole:globalThis.qa.role});',
  'export default {render:()=>null};'
].join('\n'));
const component=async path=>(await import(url(compiled(path).replace(/from ['"]([^'"]+)['"]/g,
  (_,name)=>'from "'+(name==='vue'?import.meta.resolve('vue'):stub)+'"')))).default;
const Panel=await component('../../src/components/settings/AiSettings.vue');
const View=await component('../../src/views/SettingsView.vue');
const settle=async()=>{await nextTick();await setImmediate();};
const $=s=>window.document.querySelector(s);
const all=s=>[...window.document.querySelectorAll(s)];
const button=name=>all('button').find(b=>b.textContent.includes(name));
const trigger=async (el,type,value)=>{
  if (value!==undefined)el.value=value;
  el.dispatchEvent(new window.Event(type,{bubbles:true,cancelable:true}));
  await settle();
};
const catalog=[{provider:'bailian',model:'qwen3.7-flash'},{provider:'deepseek',model:'deepseek-flash'}];
const fresh=()=>({revision:1,masterReady:false,serverEnabled:false,keySaved:false,keyMask:'',catalog,
  provider:'bailian',workspace:'',model:catalog[0].model,imageRatio:'3:4',tierMask:4,intervalDays:14,
  dailySendLimit:5,replyHours:48,dailyCents:100,monthlyCents:500,enabled:false,modelEnabled:false,
  usage:{dailyUsed:0,used:0,reserved:0,dailyLimit:1000000,limit:5000000,month:0,today:0,local:0,failures:0}});
async function mount(t,qa,comp=Panel){
  globalThis.qa=qa;
  const app=createApp(comp);
  app.directive('loading',{});
  for(const widget of ['el-tabs','el-tab-pane','el-button','el-alert','el-switch']){
    app.component(widget,{inheritAttrs:false,setup:(_,ctx)=>()=>{
      const a=ctx.attrs;
      if(widget==='el-button')return h('button',{type:a['native-type']||'button',disabled:a.disabled,onClick:a.onClick},ctx.slots.default?.());
      if(widget==='el-alert')return h('p',a.title);
      if(widget==='el-switch')return h('button',{disabled:a.disabled,onClick:()=>a.onChange(!a.modelValue)},a['aria-label']);
      return h('div',[a.label,ctx.slots.default?.()]);
    }});
  }
  app.mount('#app');
  t.after(()=>{app.unmount();delete globalThis.qa;});
  await settle();
}
for(const role of ['ADMIN','MANAGER','CASHIER','STYLIST']){
  test('设置页标签与深链接权限 '+role,async t=>{
    await mount(t,{role},View);
    assert.equal($('#app').textContent.includes('AI 助手设置'),role==='ADMIN');
  });
}
test('缺主密钥时密钥栏可见且禁用，可保存频控和画幅，不可试连',async t=>{
  const row=fresh();let sent;
  await mount(t,{row,save:data=>{sent={...data};}});
  assert.ok($('input[type=password]').disabled && button('测试连接').disabled);
  assert.match($('#app').textContent,/主密钥/);
  await trigger(all('input[type=number]')[0],'input','0.25');
  await trigger(all('select').at(-1),'change','9:16');
  all('.tier input')[3].click();await settle();
  button('保存设置').click();await settle();
  assert.equal(sent.tierMask,12);assert.equal(sent.dailyCents,25);assert.equal(sent.imageRatio,'9:16');
  assert.equal(sent.keyAction,'keep');assert.ok(!('apiKey' in sent));
});
test('更换供应商、保存和失败后不保留密钥，试连只发版本号，开关单独确认',async t=>{
  const row={...fresh(),masterReady:true,serverEnabled:true};
  const secret='sk-'+'x'.repeat(23)+'1234';
  let written=0,probed,change;
  const qa={row,save:data=>{
    written++;assert.ok(data.apiKey===secret);assert.equal(data.provider,'deepseek');
    if(written===1)throw Error('offline');
    Object.assign(row,{revision:2,provider:'deepseek',model:catalog[1].model,keySaved:true,keyMask:'•••• 1234',
      configured:true,canTest:true});
  },probe:revision=>{probed=revision;return {ok:true,listed:true};},policy:data=>{change=data;}};
  await mount(t,qa);
  const input=()=>$('input[type=password]');
  await trigger(input(),'input',secret);
  await trigger($('select'),'change','deepseek');assert.equal(input().value,'');
  assert.equal(all('select')[1].value,catalog[1].model);
  for(const n of [1,2]){
    await trigger(input(),'input',secret);assert.ok(button('测试连接').disabled);
    button('保存设置').click();await settle();
    assert.equal(written,n);assert.equal(input().value,'');
    assert.ok(!$('#app').innerHTML.includes(secret));
  }
  assert.match($('#app').textContent,/•••• 1234/);
  button('测试连接').click();await settle();assert.equal(probed,2);
  assert.match($('#app').textContent,/未测试生成/);
  assert.ok(button('外部文字模型').disabled);
  button('本店回访').click();await settle();
  assert.deepEqual(change,{revision:2,enabled:true,modelEnabled:false});
  assert.equal(window.localStorage.length+window.sessionStorage.length,0);
});
