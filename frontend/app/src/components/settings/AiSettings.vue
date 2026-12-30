<template>
  <section v-loading="busy" class="ai-settings" aria-label="AI 助手设置">
    <header class="line">
      <div>
        <h3>AI 助手设置</h3>
        <p>仅老板可管理。回访文案由员工核对后手动发送。</p>
      </div>
      <el-button :disabled="busy" @click="refresh">刷新</el-button>
    </header>
    <el-alert v-if="message && !nearSave" :type="messageType" :title="message" :closable="false" role="status" />
    <template v-if="saved">
      <div class="switches">
        <div class="line">
          <div><b>本店回访</b><p>{{ saved.enabled ? '允许按规则生成和复制' : '已关闭，仍可登记拒收和回标' }}</p></div>
          <el-switch aria-label="本店回访" :model-value="saved.enabled" :disabled="busy || dirty"
            @change="changePolicy($event, false)" />
        </div>
        <div class="line">
          <div><b>外部文字模型</b><p>{{ modelStatus }}</p></div>
          <el-switch aria-label="外部文字模型" :model-value="saved.modelEnabled"
            :disabled="busy || dirty || (!saved.modelEnabled && (!saved.enabled || !saved.configured))"
            @change="changePolicy(saved.enabled, $event)" />
        </div>
      </div>
      <form autocomplete="off" @submit.prevent="save">
        <fieldset :disabled="busy" class="credentials">
          <legend>文字模型与密钥</legend>
          <div class="grid">
            <label>供应商
              <select v-model="form.provider" @change="switchProvider">
                <option value="bailian">阿里云百炼 · 北京</option>
                <option value="deepseek">DeepSeek</option>
              </select>
            </label>
            <label>文字模型
              <select v-model="form.model">
                <option v-for="item in models" :key="item.model" :value="item.model">{{ item.model }}</option>
              </select>
            </label>
            <label v-if="form.provider === 'bailian'">百炼工作空间 ID
              <input v-model.trim="form.workspace" placeholder="llm-…" maxlength="63" pattern="llm-[a-z0-9-]{1,59}" :required="action==='replace'" />
            </label>
            <label>API Key · {{ saved.keyMask || (saved.keySaved ? '已保存，暂不可解密' : '未配置') }}
              <input ref="keyInput" type="password" autocomplete="new-password" autocapitalize="off"
                :disabled="!canReplace || action==='clear'" :spellcheck="false"
                :placeholder="!secure ? '请使用 HTTPS' : !canReplace ? '等待服务器配置主密钥' : saved.keySaved ? '留空保留，输入新密钥可替换' : '输入 sk- 开头的密钥'"
                maxlength="256" pattern="sk-[a-zA-Z0-9_\-]{16,253}" :required="action==='replace'"
                @input="action = $event.target.value ? 'replace' : 'keep'" />
            </label>
          </div>
          <label v-if="saved.keySaved" class="delete">
            <input type="checkbox" :checked="action==='clear'" @change="toggleClear" />
            保存时清除原密钥并关闭外部模型
          </label>
          <p v-if="!secure" class="notice">录入 API Key 需要通过 HTTPS 安全连接访问。</p>
          <p v-else-if="!saved.masterReady" class="notice">服务器尚未就绪，需单独配置加密主密钥后才能输入 API Key。其他设置可以保存。</p>
          <p v-else-if="!canReplace" class="notice">原密钥无法解密，请先核对主密钥。清除后需重新录入。</p>
          <p v-if="!saved.serverEnabled" class="notice">服务器已禁止外部调用，连接测试和模型调用均已停用。</p>
          <p v-if="moved && saved.keySaved">切换供应商或工作空间，须同时更换或清除密钥。每次仅保存一家供应商的密钥。</p>
          <div class="line">
            <p>连接测试仅读取已保存供应商的模型目录，不发送会员数据，不生成内容。</p>
            <el-button :disabled="busy || dirty || !saved.canTest" @click="test">测试连接</el-button>
          </div>
        </fieldset>
        <fieldset :disabled="busy">
          <legend>费用上限</legend>
          <div class="grid">
            <label>每天（元）<input v-model.number="form.daily" type="number" required min="0" max="1000" step="0.01" /></label>
            <label>每月（元）<input v-model.number="form.monthly" type="number" required min="0" max="1000" step="0.01" /></label>
          </div>
          <p>任一额度为 0 会关闭外部模型。每天最多调用 10 次，预算不足时使用本地模板。</p>
        </fieldset>
        <fieldset :disabled="busy">
          <legend>微信回访规则</legend>
          <p>按未到店天数选择允许回访的阶梯，至少选一档。</p>
          <div class="tiers">
            <label v-for="tier in tiers" :key="tier.bit" :class="['tier', tier.color]">
              <input type="checkbox" :checked="!!(form.tierMask & tier.bit)" @change="form.tierMask ^= tier.bit" />
              {{ tier.label }}
            </label>
          </div>
          <div class="grid">
            <label>同号最短间隔（天）<input v-model.number="form.intervalDays" type="number" required min="1" max="90" /></label>
            <label>已发后多久计未回（小时）<input v-model.number="form.replyHours" type="number" required min="1" max="168" /></label>
            <label>全店每日上限（条）<input v-model.number="form.dailySendLimit" type="number" required min="0" max="50" /></label>
          </div>
          <p>按北京时间统计，待回标跨日占位，设为 0 暂停新增。近 30 天最多 2 次，连续两次未回暂停。拒收和授权限制始终生效。</p>
        </fieldset>
        <fieldset :disabled="busy">
          <legend>海报生图 · 预留</legend>
          <div class="line">
            <label>默认画幅
              <select v-model="form.imageRatio">
                <option value="3:4">竖版 3∶4</option><option value="1:1">方形 1∶1</option><option value="9:16">全屏 9∶16</option>
              </select>
            </label>
            <p>仅保存画幅，暂不调用生图接口。</p>
          </div>
        </fieldset>
        <div class="line save">
          <p>{{ dirty ? '保存后旧草稿需重新生成。更换密钥、工作空间或模型将关闭外部模型。' : '保存设置不会自动开启回访或模型。' }}</p>
          <el-button native-type="submit" type="primary" :disabled="!dirty || busy || !form.tierMask || (moved && saved.keySaved && action==='keep')">保存设置</el-button>
        </div>
        <el-alert v-if="message && nearSave" :type="messageType" :title="message" :closable="false" role="status" />
      </form>
      <section class="usage">
        <h4>使用统计 · 北京时间</h4>
        <div class="grid">
          <div v-for="item in stats" :key="item.label">
            <p>{{ item.label }}</p><strong>{{ item.value }}</strong>
          </div>
        </div>
        <p :class="{notice:saved.usage.warning}">预估费用含待核实的 ¥{{ amount(saved.usage.reserved) }}，实际以供应商账单为准。</p>
      </section>
    </template>
  </section>
</template>

<script setup>
import {ref,computed,onMounted,onBeforeUnmount} from 'vue';
import {ElMessageBox} from 'element-plus';
import {getAiSettings,saveAiSettings,testAiSettings,setPolicy} from '@/api/outreach';

const saved=ref(null),form=ref({}),action=ref('keep'),keyInput=ref(null),busy=ref(false);
const message=ref(''),messageType=ref('info'),nearSave=ref(false);
const tiers=[
  {bit:1,color:'green',label:'0–7 天'},{bit:2,color:'yellow',label:'8–30 天'},
  {bit:4,color:'orange',label:'31–60 天'},{bit:8,color:'red',label:'61 天及以上'}
];
const values=s=>({provider:s.provider,model:s.model,workspace:s.workspace,imageRatio:s.imageRatio,
  tierMask:s.tierMask,intervalDays:s.intervalDays,replyHours:s.replyHours,dailySendLimit:s.dailySendLimit,
  daily:s.dailyCents/100,monthly:s.monthlyCents/100});
const dirty=computed(()=>!!saved.value && (action.value!=='keep' ||
  Object.entries(values(saved.value)).some(([name,v])=>form.value[name]!==v)));
const models=computed(()=>saved.value.catalog.filter(m=>m.provider===form.value.provider));
const moved=computed(()=>saved.value.provider!==form.value.provider || saved.value.workspace!==form.value.workspace);
const secure=window.location.protocol==='https:' || ['127.0.0.1','localhost'].includes(window.location.hostname);
const canReplace=computed(()=>secure && saved.value.masterReady && (!saved.value.keySaved || !!saved.value.keyMask));
const modelStatus=computed(()=>{
  const s=saved.value;
  if (!s.configured) return '当前不可用，请核对服务器、密钥与预算';
  if (!s.enabled) return '开启本店回访后可单独启用';
  return s.modelEnabled ? s.model+' · 按调用计费' : '已关闭，使用本地模板';
});
const amount=n=>(n/1000000).toFixed(6).replace(/0{1,4}$/,'');
const stats=computed(()=>{
  const u=saved.value.usage;
  return [
    {label:'今日预估 / 上限（元）',value:amount(u.dailyUsed)+' / '+amount(u.dailyLimit)},
    {label:'本月预估 / 上限（元）',value:amount(u.used)+' / '+amount(u.limit)},
    {label:'调用次数 · 今日 / 本月',value:u.today+' / '+u.month},
    {label:'本月失败 / 本地模板',value:u.failures+' / '+u.local}
  ];
});
function clearInput(){ if(keyInput.value) keyInput.value.value=''; }
function toggleClear(e){
  clearInput();
  action.value=e.target.checked ? 'clear' : 'keep';
}
onBeforeUnmount(clearInput);
function switchProvider(){
  clearInput();
  form.value.workspace=form.value.provider===saved.value.provider ? saved.value.workspace : '';
  form.value.model=models.value[0].model;
  action.value='keep';
}
function notify(text,type='success'){message.value=text;messageType.value=type;}
async function run(fn,atSave=false){
  if(busy.value)return;
  busy.value=true;
  nearSave.value=atSave;
  message.value='';
  try{await fn();}
  catch(e){
    const status=e.response?.status;
    notify(status===409?'设置有变化或密钥不可用，请刷新核对。':
      status===400?'请核对各项限额、工作空间和密钥格式。':
      status===401?'登录已过期，请重新登录。':'操作未完成，请刷新核对。','error');
  } finally{busy.value=false;}
}
async function load(){
  clearInput();
  saved.value=await getAiSettings();
  form.value=values(saved.value);
  action.value='keep';
}
const confirm=text=>ElMessageBox.confirm(text,'请确认',{confirmButtonText:'确认',cancelButtonText:'取消'}).then(()=>true,()=>false);
async function refresh(){
  if(!dirty.value || await confirm('放弃未保存的修改并重新加载？')) await run(load);
}
async function save(){
  if(!dirty.value || !form.value.tierMask || busy.value)return;
  if(action.value==='clear' && !await confirm('永久清除已保存的 API Key 并关闭模型？'))return;
  await run(async()=>{
    const {daily,monthly,...fields}=form.value;
    const data={...fields,revision:saved.value.revision,keyAction:action.value,
      dailyCents:Math.round(daily*100),monthlyCents:Math.round(monthly*100)};
    if(action.value==='replace'){
      data.apiKey=keyInput.value.value;
      clearInput();
    }
    try{ await saveAiSettings(data); } finally {
      delete data.apiKey;
      if(action.value==='replace')action.value='keep';
    }
    await load();
    notify('已保存，请核对开关状态。');
  },true);
}
async function test(){
  if(dirty.value || !saved.value.canTest)return;
  await run(async()=>{
    const result=await testAiSettings(saved.value.revision);
    if(!result.ok)notify(result.reason==='AUTH'?'鉴权失败，请核对密钥与工作空间权限。':'未能读取模型目录，请稍后重试。','error');
    else notify(result.listed?'连接成功，目录中已找到所选模型。未测试生成。':'连接成功，返回的目录中未见所选模型，请核对权限。',result.listed?'success':'warning');
  });
}
async function changePolicy(enabled,modelEnabled){
  if(busy.value || dirty.value)return;
  const revision=saved.value.revision;
  if(!await confirm(modelEnabled?'启用外部模型可能产生 API 费用，继续吗？':
    enabled?'使用本地模板回访，继续吗？':'暂停回访及模型调用，历史回标与拒收仍可登记。继续吗？'))return;
  await run(async()=>{await setPolicy({enabled,modelEnabled,revision});await load();notify('开关已更新。');});
}
onMounted(refresh);
</script>

<style scoped>
.ai-settings{display:grid;gap:18px;max-width:940px;min-height:160px;color:#403e36;line-height:1.55;font-size:14px}
h3,h4,p{margin:0}h3{font-size:20px}h4,legend{font-size:16px;font-weight:600}
p{font-size:13px;color:#706a62;line-height:1.65}
.line,.tiers{display:flex;gap:12px;flex-wrap:wrap;align-items:center;justify-content:space-between}
.switches,.usage{padding:18px;border-radius:14px;background:#f8f5ef}
.switches,.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,250px),1fr));gap:18px}
.switches .line{flex-wrap:nowrap}.usage .grid{margin:14px 0;grid-template-columns:repeat(auto-fit,minmax(min(100%,185px),1fr))}
.usage strong{font-size:19px;font-variant-numeric:tabular-nums;color:#38574e}
fieldset{border:0;border-bottom:1px solid #eae5dd;display:grid;gap:12px;padding:12px 0 20px;margin:0 0 20px;min-width:0}
legend{padding:0}label{display:grid;gap:6px;font-size:13px;min-width:0}
input:not([type=checkbox]),select{width:100%;max-width:100%;padding:9px 12px;font:inherit;font-size:15px;color:#373b33;border:1px solid #dcd9d1;background:#fff;border-radius:8px;box-sizing:border-box;height:42px}
.delete{display:flex;align-items:center;color:#973f32;cursor:pointer}
.credentials .grid{grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr))}
input[type=password]:disabled{background:#f6f5f2;cursor:not-allowed}
input:focus-visible,select:focus-visible{outline:2px solid #986147;outline-offset:2px}
.tiers{justify-content:flex-start;gap:8px}.tier{display:flex;align-items:center;cursor:pointer;border-radius:8px;padding:9px 12px;font-weight:500}
.tier input{accent-color:currentColor;margin:0;width:15px;height:15px}
.green{color:#27653d;background:#e7f4eb}.yellow{color:#786000;background:#fff8d5}.orange{color:#9b500b;background:#fff0de}.red{color:#9c3030;background:#fce8e8}
.notice{color:#94501c}.save{margin-bottom:10px}.save p{max-width:650px}
@media(max-width:600px){.tiers,.usage .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.save .el-button{width:100%}.usage strong{font-size:16px;overflow-wrap:anywhere}.grid{gap:12px}}
</style>
