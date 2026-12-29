// Exercise the compiled Vue component in memory. Element Plus widgets and the clipboard
// are test doubles. This does not claim CSS or native browser clipboard coverage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { createRenderer, h, nextTick } from 'vue';
import { parse, compileScript } from 'vue/compiler-sfc';

const node = (type, text = '') => ({type,text,props:{},children:[]});
const remove = child => {
  const parent = child.parent;
  if (parent) parent.children.splice(parent.children.indexOf(child),1);
};
const renderer = createRenderer({
  createElement: t=>node(t), createText: t=>node('#text',t), createComment: ()=>node('#comment'),
  patchProp(el, key, _, value) { el.props[key] = value; },
  insert(el,parent,anchor) {
    remove(el); el.parent = parent;
    parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length,0,el);
  },
  remove, setElementText(el,t) { el.text=t; el.children=[]; }, setText(el,t) { el.text=t; },
  parentNode: el=>el.parent, nextSibling: el=>el.parent?.children[el.parent.children.indexOf(el)+1],
  setScopeId() {}
});
const ctx = { memberId:'demo', consent:'OPTED_IN', eligible:true, daysAbsent:38,
  defaultServiceId:'p', options:[{id:'p', name:'水润补水护理',hasUses:true}], snapshot:'demo' };
const source=readFileSync(new URL('../src/components/OutreachDrawer.vue',import.meta.url),'utf8');
const compiled=compileScript(parse(source).descriptor,{id:'unit',inlineTemplate:true}).content;
const data = text=>'data:text/javascript;charset=utf-8,'+encodeURIComponent(text);
const stub = data(`
  export const useUserStore=()=>({userRole:'MANAGER'});
  export const ElMessage={success(){}}, ElMessageBox={confirm:async()=>true};
  export const getOutreach=()=>globalThis.drawTest.ctx;
  export const markCopy=(_,action)=>globalThis.drawTest.events.push(action);
  export const checkCopy=()=>globalThis.drawTest.check();
  export const generateCopy=async()=>({id:'test', source:'local',template:'上次做的{{SERVICE}}，还舒服吗？'});
  export const getAiUsage=async()=>({}), setPreference=async()=>({});
`);
const imports = { vue:import.meta.resolve('vue'), '@vueuse/core':import.meta.resolve('@vueuse/core'),
  '@/config/app':new URL('../src/config/app.js',import.meta.url).href,
  '@/utils/outreach':new URL('../src/utils/outreach.js',import.meta.url).href };
const Drawer=(await import(data(compiled.replace(/from ['"]([^'"]+)['"]/g,
  (_,path)=>'from "'+(imports[path] || stub)+'"')))).default;

async function mount(t,check) {
  const calls=[];
  globalThis.drawTest={ctx,events:calls,check};
  const old=Object.getOwnPropertyDescriptor(navigator,'clipboard');
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>calls.push(text)}});
  const root=node('root');
  const app=renderer.createApp(Drawer,{row:{memberId:'demo',name:'虚构顾客'}});
  app.directive('loading',{});
  for (const tag of new Set([...source.matchAll(/<(el-[a-z-]+)/g)].map(m=>m[1])))
    app.component(tag,{inheritAttrs:false,setup:(_,c)=>()=>h(tag,c.attrs,c.slots.default?.())});
  app.mount(root);
  t.after(()=>{
    app.unmount(); delete globalThis.drawTest;
    if(old) Object.defineProperty(navigator,'clipboard',old); else delete navigator.clipboard;
  });
  const flatten=n=>[n,...n.children.flatMap(flatten)];
  const byText=(tag,text)=>flatten(root).find(n=>n.type===tag&&flatten(n).some(c=>c.text.includes(text)));
  const click=async text=>{
    const el=byText('el-button',text);
    assert.ok(el,text);assert.ok(!el.props.disabled);
    await el.props.onClick();await setImmediate();await nextTick();
  };
  await setImmediate();await nextTick();
  await click('生成回访文案');
  byText('el-checkbox','已核实').props['onUpdate:modelValue'](true);
  await nextTick();
  return { click, calls, byText };
}
test('Vue 抽屉生成后复核、复制、手动确认分别执行',async t=>{
  const {click,calls}=await mount(t,()=>globalThis.drawTest.events.push('check'));
  await click('复核并复制');
  assert.equal(calls[0],'check');
  assert.match(calls[1],/水润补水护理/);
  assert.equal(calls[2],'COPIED');
  assert.equal(calls.length,3);
  await click('我已手动发送');
  assert.equal(calls[3],'SENT_MANUALLY');
});
test('复核发现会员状态变化时清空草稿，不访问剪贴板',async t=>{
  const {click,calls,byText}=await mount(t,()=>{throw Error('授权已撤回')});
  await click('复核并复制');
  assert.equal(calls.length,0);
  assert.ok(byText('el-button','重新核对'));
});

test('浏览器禁止剪贴板时保留已复核文案，重试前重新查验，不能自动登记发送',async t=>{
  const {click,calls,byText}=await mount(t,()=>globalThis.drawTest.events.push('check'));
  navigator.clipboard.writeText=async()=>{throw new Error('access denied')};
  await click('复核并复制');
  assert.deepEqual(calls,['check']);
  assert.ok(!byText('el-button','我已手动发送'));
  assert.ok(byText('el-button','我已手动复制'));
  await click('再次复制');
  assert.deepEqual(calls,['check','check']);
  await click('我已手动复制');
  assert.deepEqual(calls,['check','check','COPIED']);
  await click('未发送');
  assert.deepEqual(calls,['check','check','COPIED','DISMISS']);
});
