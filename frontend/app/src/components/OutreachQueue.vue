<template>
  <details :open="expanded" class="queue" v-loading="busy">
    <summary>微信回访 · {{ queue ? (queue.enabled ? '已开启' : '已关闭') : (error ? '加载失败，展开重试' : '加载中') }}
      <b v-if="queue?.pending">待回标 {{ queue.pending }}</b>
      <span v-else-if="queue">今日已登记 {{ queue.sent }}/{{ queue.limit }}</span>
    </summary>
    <div class="queue-body">
      <div class="row">
        <strong>微信回访</strong>
        <router-link v-if="admin" to="/settings?tab=ai">AI 助手设置</router-link>
        <span v-if="queue">今日已登记 {{ queue.sent }}/{{ queue.limit }} · 待回标 {{ queue.pending }} · 可用 {{ queue.remaining }}</span>
        <el-button link type="primary" @click="refresh">刷新待回标</el-button>
      </div>
      <el-alert v-if="error" :title="error" type="error" :closable="false" />
      <template v-if="queue">
        <strong v-if="expanded && !queue.items.length">没有待回标记录</strong>
        <div v-if="!expanded && admin && usage" class="row">
          <el-button size="small" @click="change(!queue.enabled,false)">{{ queue.enabled?'暂停本店回访':'开启本店回访' }}</el-button>
          <span>{{ usage.enabled?'已启用外部模型':'外部模型关闭' }}</span>
          <el-button v-if="queue.enabled && (usage.configured || usage.policy.modelEnabled)" size="small"
            @click="change(true,!usage.policy.modelEnabled)">{{ usage.policy.modelEnabled?'关闭外部模型':'启用外部模型' }}</el-button>
        </div>
        <small>按北京时间登记当天全店合计。复核通过即占位，跨天不自动释放。复制失败请先核对微信，漏记已发由老板补登。</small>
        <small v-if="!queue.enabled">本店回访未开启。仍可核对历史记录、登记拒收。</small>
        <details v-if="queue.items.length" open>
          <summary>待回标清单 · 请核对实际微信记录，跨日继续占用名额</summary>
          <div v-for="row in queue.items" :key="row.id" class="item">
            <div class="row">
              <b>{{ row.name }} {{ row.phoneLast4 ? '尾号 '+row.phoneLast4 : '' }}</b>
              <span>{{ date(row.at) }} · {{row.own?'本人':'同事'}} · {{row.copied?'已复制':'复制结果待核实'}}</span>
            </div>
            <div class="row">
              <el-button v-if="row.memberId" link type="primary" @click="$emit('open',row)">核对会员</el-button>
              <template v-if="admin || (row.own && row.memberId)">
                <el-button v-if="!row.copied" size="small" @click="resolve(row,'DISMISS','COPY_FAILED')">复制失败且未发</el-button>
                <el-button size="small" @click="resolve(row,'DISMISS')">核实未发</el-button>
                <el-button v-if="row.copied || admin" size="small" @click="resolve(row,row.copied?'SENT_MANUALLY':'RECONCILE_SENT')">
                  {{ row.copied?'登记已发':'老板补登已发' }}
                </el-button>
              </template>
            </div>
          </div>
        </details>
      </template>
    </div>
  </details>
</template>
<script setup>
import {ref,onMounted} from 'vue';
import {ElMessageBox} from 'element-plus';
import {useUserStore} from '@/stores/user';
import {getPending,getAiUsage,markCopy,setPolicy} from '@/api/outreach';
defineProps({expanded:Boolean});
const emit=defineEmits(['open','tiers','changed']);
const admin=useUserStore().userRole==='ADMIN';
const queue=ref(null),usage=ref(null),busy=ref(false),error=ref('');
const date=value=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'short'}).format(new Date(value));
async function refresh(write) {
  if(busy.value)return;
  busy.value=true; error.value='';
  try {
    if(typeof write==='function')await write();
    queue.value=await getPending();
    emit('tiers',queue.value.tiers || []);
    if(typeof write==='function')emit('changed');
    if(admin)usage.value=await getAiUsage().catch(()=>null);
  } catch(err) {
    emit('tiers',[]);
    queue.value=usage.value=null;
    error.value=err.response?.data?.message || '回访状态未核实，请刷新。拒收请先线下登记并停止联系。';
  } finally { busy.value=false; }
}
async function confirm(text){
  return ElMessageBox.confirm(text,'确认回访操作',{confirmButtonText:'确认',cancelButtonText:'取消'}).then(()=>true,()=>false);
}
async function change(enabled,modelEnabled) {
  const revision=usage.value.policy.revision;
  if(!await confirm(modelEnabled?'启用后，生成文案可能产生外部 API 费用。确认已获批准？':
    enabled?'仅使用本地模板进行回访，继续吗？':'停止新的回访生成和复制，历史回标及拒收仍可登记。继续吗？'))return;
  await refresh(()=>setPolicy({enabled,modelEnabled,revision}));
}
async function resolve(row,action,reason) {
  if(!await confirm(action==='DISMISS'?'已核对微信，确认没有发送并释放占用？':'已核对微信实际发出记录？此次仅登记，并从现在开始计算间隔。'))return;
  await refresh(()=>markCopy(row.id,action,action==='DISMISS' ? reason || 'CHECKED_UNSENT' : undefined));
}
defineExpose({refresh});
onMounted(refresh);
</script>
<style scoped>
.queue-body{display:grid;gap:10px;padding-top:10px}
.queue > summary span,.queue > summary b{display:inline-block;margin-left:8px}
.queue > summary b{color:#9b3e19}
.queue{margin-bottom:10px;padding:8px 12px;border-radius:12px;background:#fbf7f1;color:#514438;font-size:13px}
.row{display:flex;gap:9px;align-items:center;flex-wrap:wrap}
.row .el-button{margin:0}
.item{display:grid;gap:6px;padding-top:10px;overflow-wrap:anywhere}
small,.item span{color:#73685b;line-height:1.6}
summary{cursor:pointer;line-height:1.6;color:#905220}
</style>
