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
  export const useUserStore=()=>({userRole:globalThis.drawTest.role||'MANAGER'});
  export const ElMessage={success(){}}, ElMessageBox={confirm:async()=>true};
  export const getOutreach=()=>globalThis.drawTest.ctx;
  export const markCopy=(_,action,reason)=>{
    if(globalThis.drawTest.lost)throw Error('offline');
    globalThis.drawTest.reason=reason;
    globalThis.drawTest.events.push(action);
  };
  export const checkCopy=()=>globalThis.drawTest.check();
  export const generateCopy=async data=>{
    const t=globalThis.drawTest;
    t.requests.push(data);
    return {id:'test', source:'local',scene:t.ctx.scene,template:t.ctx.neverVisited?'想跟你打个招呼。有什么想了解的，随时给我留言就好。':'上次做的{{SERVICE}}，还舒服吗？'};
  };
  export const getAiUsage=async()=>({policy:{revision:2}}), setPreference=async(_,data)=>globalThis.drawTest.grants.push(data);
  export const getPending=async()=>globalThis.drawTest.queue;
  export const setPolicy=async val=>globalThis.drawTest.events.push(val);
`);
const imports = { vue:import.meta.resolve('vue'), '@vueuse/core':import.meta.resolve('@vueuse/core'),
  '@/config/app':new URL('../src/config/app.js',import.meta.url).href,
  '@/utils/outreach':new URL('../src/utils/outreach.js',import.meta.url).href };
const Drawer=(await import(data(compiled.replace(/from ['"]([^'"]+)['"]/g,
  (_,path)=>'from "'+(imports[path] || stub)+'"')))).default;

const queueSource=readFileSync(new URL('../src/components/OutreachQueue.vue',import.meta.url),'utf8');
const queueCode=compileScript(parse(queueSource).descriptor,{id:'queue',inlineTemplate:true}).content;
const Queue=(await import(data(queueCode.replace(/from ['"]([^'"]+)['"]/g,
  (_,path)=>'from "'+(imports[path] || stub)+'"')))).default;

async function mount(t,check,role,scenario) {
  const calls=[];
  globalThis.drawTest={ctx:scenario?.ctx || ctx,requests:[],grants:[],events:calls,check,role:scenario?.role || role,queue:{sent:0,limit:5,pending:1,remaining:4,enabled:false,
    items:[{id:'x',memberId:'demo',name:'虚构顾客',own:false,copied:false,at:new Date()}]}};
  const old=Object.getOwnPropertyDescriptor(navigator,'clipboard');
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>calls.push(text)}});
  const root=node('root');
  const app=role?renderer.createApp(Queue):renderer.createApp(Drawer,{row:{memberId:'demo',name:'虚构顾客',...scenario?.row}});
  app.directive('loading',{});
  app.component('router-link',{setup:(_,c)=>()=>h('a',c.attrs,c.slots.default?.())});
  for (const tag of new Set([...(role?queueSource:source).matchAll(/<(el-[a-z-]+)/g)].map(m=>m[1])))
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
  if(role || scenario)return {click, calls, byText, fields:()=>flatten(root), ...globalThis.drawTest};
  await click('生成回访文案');
  byText('el-checkbox','已核实').props['onUpdate:modelValue'](true);
  await nextTick();
  return { click, calls, byText, draft:()=>flatten(root).find(el=>el.props.type==='textarea') };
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

test('浏览器禁止剪贴板时保留已复核文案，手动复制前不记录，不能自动登记发送',async t=>{
  const {click,calls,byText}=await mount(t,()=>globalThis.drawTest.events.push('check'));
  navigator.clipboard.writeText=async()=>{throw new Error('access denied')};
  await click('复核并复制');
  assert.deepEqual(calls,['check']);
  assert.ok(!byText('el-button','我已手动发送'));
  assert.ok(byText('el-button','我已手动复制'));
  assert.ok(!byText('el-button','再次复制'));
  await click('我已手动复制');
  assert.deepEqual(calls,['check','COPIED']);
  await click('未发送');
  assert.deepEqual(calls,['check','COPIED','DISMISS']);
});

test('待回标清单中店长无开关，也不能替同事解除待核实记录',async t=>{
  const {byText}=await mount(t,null,'MANAGER');
  assert.ok(byText('el-button','核对会员'));
  for(const label of ['核实未发','老板补登已发','开启本店回访'])assert.ok(!byText('el-button',label));
});
test('老板可补登微信实际结果，开启本店回访不连带启用模型',async t=>{
  const {click,calls}=await mount(t,null,'ADMIN');
  await click('老板补登已发');
  await click('开启本店回访');
  assert.deepEqual(calls,['RECONCILE_SENT',{enabled:true,modelEnabled:false,revision:2}]);
});

test('弱网复核中连续点击只发送一次，超时不复制并提示核实待回标',async t=>{
  const gate=Promise.withResolvers();
  const {byText,calls}=await mount(t,()=>{globalThis.drawTest.events.push('check');return gate.promise;});
  const action=byText('el-button','复核并复制').props.onClick;
  const first=action();await action();
  assert.deepEqual(calls,['check']);
  gate.reject(Error('timeout'));await first;await nextTick();
  assert.deepEqual(calls,['check']);
  assert.ok(byText('el-button','重新核对'));
});
test('复制写入后回执丢失，清空草稿并阻止继续点发送',async t=>{
  const {click,calls,byText,draft}=await mount(t,()=>globalThis.drawTest.events.push('check'));
  globalThis.drawTest.lost=true;
  await click('复核并复制');
  assert.equal(calls.length,2);
  assert.equal(draft(),undefined);
  assert.ok(!byText('el-button','我已手动发送'));
  assert.ok(byText('el-button','重新核对'));
});
test('复制失败仅在人工确认未发后释放，并提交原因',async t=>{
  const {click,calls}=await mount(t,()=>globalThis.drawTest.events.push('check'));
  navigator.clipboard.writeText=async()=>{throw Error('denied');};
  await click('复核并复制');
  assert.deepEqual(calls,['check']);
  await click('复制失败，核实未发送');
  assert.equal(globalThis.drawTest.reason,'COPY_FAILED');
  assert.deepEqual(calls,['check','DISMISS']);
});
test('手改后原勾选失效，擅改项目即使重新勾选也不能复制',async t=>{
  const {byText,draft}=await mount(t,()=>{});
  const input=draft().props;
  input['onUpdate:modelValue'](input.modelValue.replace('水润补水护理','个性项目'));
  input.onInput();
  await nextTick();
  const agree=byText('el-checkbox','已核实');
  assert.equal(agree.props.modelValue,false);
  agree.props['onUpdate:modelValue'](true);
  await nextTick();
  assert.ok(byText('el-button','复核并复制').props.disabled);
});

const first={...ctx, scene:'FIRST_CARE',neverVisited:true,canRegister:true,defaultServiceId:null,
  options:[],revision:0,consentCheck:'stub',state:'READY'};
test('首次关怀只有明确点击生成才请求，空项目、不可编辑、保留退订文字',async t=>{
  const {fields,requests,byText}=await mount(t,()=>{},null,{ctx:first,row:{scene:first.scene,autoGenerate:true}});
  assert.equal(requests.length,1);
  assert.equal('serviceId' in requests[0],false);
  const input=fields().find(e=>e.props.type==='textarea');
  assert.equal(input.props.readonly,true);
  assert.doesNotMatch(input.props.modelValue,/上次|护理|余次|到店/);
  assert.match(input.props.modelValue,/不想再收提醒/);
  assert.ok(byText('el-checkbox','首次关怀授权'));
  assert.ok(!byText('el-checkbox','余次'));
});
for(const [label,context,row] of [
  ['只点姓名', first, {scene:first.scene}],
  ['用途变化',first,{scene:'FOLLOWUP',autoGenerate:true}],
  ['授权已撤回',{...first,eligible:false,consent:'OPTED_OUT'},{scene:first.scene,autoGenerate:true}],
  ['需核对项目',{...ctx,defaultServiceId:null,scene:'FOLLOWUP'},{scene:'FOLLOWUP',autoGenerate:true}]
])test(label+'不自动生成',async t=>{
  const {requests}=await mount(t,()=>{},null,{ctx:context,row});
  assert.equal(requests.length,0);
});
test('老板主动确认真实凭证后才提交首次关怀授权，店长不可代办',async t=>{
  const {fields,click,byText,grants,requests}=await mount(t,()=>{},null,{role:'ADMIN',
    ctx:{...first,eligible:false,consent:'UNKNOWN',grantPurpose:'FOLLOWUP',state:'ACTION'}});
  const save=()=>byText('el-button','登记首次关怀同意');
  assert.equal(save().props.disabled,true);
  await click('刚刚当面同意');
  fields().find(e=>e.props['aria-label']==='凭证编号').props['onUpdate:modelValue']('DEMO-01');
  await nextTick();
  assert.equal(save().props.disabled,true);
  byText('el-checkbox','已告知').props['onUpdate:modelValue'](true);
  await nextTick();
  await click('登记首次关怀同意');
  assert.equal(grants[0].noticeVersion,'wechat-first-v1');
  assert.equal(grants[0].action,'ALLOW_FIRST');
  assert.equal(grants[0].source,'IN_STORE');
  assert.equal(grants[0].visitCheck,'demo');
  assert.equal(requests.length,0);
});
test('店长可登记拒收，不能办理首次关怀同意',async t=>{
  const {byText}=await mount(t,()=>{},null,{role:'MANAGER',ctx:{...first,eligible:false,consent:'UNKNOWN',state:'ACTION'}});
  assert.ok(!byText('el-button','登记首次关怀同意'));
  assert.ok(byText('el-button','登记拒收'));
});
