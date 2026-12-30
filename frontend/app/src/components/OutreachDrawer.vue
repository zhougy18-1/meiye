<template>
  <el-drawer :model-value="true" :direction="mobile ? 'btt' : 'rtl'" :size="mobile ? '92%' : '480px'"
    :close-on-click-modal="false" :before-close="close" append-to-body class="outreach-drawer">
    <template #header>
      <div class="header"><strong>{{ firstCare ? '微信首次关怀' : '会员回访' }}</strong><span>{{ identity.name }} · {{ identity.phoneLast4 ? '尾号 ' + identity.phoneLast4 : '未留电话' }}</span></div>
    </template>
    <section v-loading="busy" class="outreach">
      <el-alert v-if="error" :title="error" type="error" :closable="false" />
      <el-button v-if="!ctx" :disabled="busy" @click="run(refresh)">重新核对</el-button>
      <template v-else>
        <div class="facts">
          <div class="line">
            <strong>{{ ctx.daysAbsent==null ? '日期待核实' : firstCare ? '建档至今 '+ctx.daysAbsent+' 天' : ctx.daysAbsent+' 天未到店' }}</strong>
            <span>{{ firstCare ? '微信首次关怀' : '微信护理回访' }} · {{ consentLabel }}</span>
          </div>
          <small v-if="firstCare && !showForm">暂无有效到店记录。只作问候，不提项目、到店经历、美容师或余次。</small>
          <small v-else-if="ctx.lastVisitAt">上次到店 {{ date(ctx.lastVisitAt) }}{{ selected ? ' · '+selected.name : '' }}</small>
          <small v-if="ctx.grantPurpose && ctx.grantPurpose!==ctx.scene" class="danger">
            {{ firstCare ? '已有护理回访授权，未覆盖首次关怀。' : '已有首次关怀授权，未覆盖护理回访。' }}新授权会替换原用途。
          </small>
          <details>
            <summary>查看联系记录与限制</summary>
            <template v-if="!ctx.sensitive && !firstCare">
              <div class="line"><span>全部有效余次</span><b>{{ ctx.remainingUses }} 次</b></div>
              <div class="line"><span>常做项目</span><b>{{ ctx.frequent || '暂无明确记录' }}</b></div>
              <div class="line"><span>平均间隔 · {{ ctx.visitDays }} 个到店日</span><b>{{ ctx.average ? ctx.average + ' 天' : '样本不足' }}</b></div>
            </template>
          <div class="line"><span>上次手动发送</span><b>{{ date(ctx.lastSentAt) }}</b></div>
          <div class="line"><span>连续未回复</span><b>{{ ctx.silentCount || 0 }} 次</b></div>
          <small>从登记已发开始，满 {{ ctx.replyHours ?? 48 }} 小时才计未回。连续两次后暂停，收到真实回复请登记。</small>
            <div v-for="msg in ctx.checks?.slice(1)" :key="msg"><small>{{ msg }}</small></div>
          </details>
          <small v-if="!ctx.sensitive && ctx.average && ctx.daysAbsent < ctx.average">还没到平时的到店间隔，建议暂缓联系。</small>
        </div>
        <el-alert v-if="ctx.reason && !(showForm && ctx.state==='ACTION')" type="warning" :title="ctx.reason" :closable="false" />
        <small v-if="ctx.contactAfter">联系间隔限制至 {{ date(ctx.contactAfter) }}，届时仍需核对其他条件。</small>
        <template v-if="ctx.pending">
          <div class="group">
            <strong>{{ ctx.pending.copied ? '已复制，等待确认' : '复制结果待核实' }}</strong>
            <small>{{ date(ctx.pending.at) }} · {{ ctx.pending.own ? '本人操作' : '其他同事操作' }}。请先核对微信记录，系统不会代发。</small>
            <div v-if="ctx.pending.own || admin" class="actions">
              <el-button v-if="ctx.pending.copied" type="primary" @click="resolve(ctx.pending.id,'SENT_MANUALLY')">已手动发送</el-button>
              <el-button @click="resolve(ctx.pending.id,'DISMISS')">确认未发送</el-button>
            </div>
          </div>
        </template>
        <template v-if="ctx.eligible">
          <details v-if="!firstCare && !ctx.sensitive && !checked" :open="needsChoice && !draft">
            <summary>{{ needsChoice && !draft ? '核对上次项目' : '调整文案' }}</summary>
            <div class="group">
            <strong>上次护理项目</strong>
            <el-radio-group v-model="serviceId" class="choices" :disabled="!!checked || edited" @change="clearExtras">
              <el-radio value="">仅写“上次护理”</el-radio>
              <el-radio v-for="item in ctx.options" :key="item.id" :value="item.id">
                {{ item.name }} · {{ item.source }} {{ item.confirm ? '（请核实）' : '' }}
              </el-radio>
            </el-radio-group>
            <small v-if="ctx.options.length > 1">上次有多项服务，请核对后只选一项。</small>
            <small v-else-if="!ctx.options.length">没有可安全引用的名称，已用通用称呼。</small>
            <small v-else-if="selected">{{ date(selected.at) }} · {{ selected.source }}记录。请核对项目与会员。</small>
            <div v-if="!ctx.sensitive" class="inputs">
              <el-select v-model="options.address" placeholder="客户称呼（可选）" clearable :disabled="locked">
                <el-option v-for="label in ['姐姐','女士']" :key="label" :value="label" :label="label" />
              </el-select>
              <el-checkbox v-model="options.sign" :disabled="locked">署名{{ admin ? '负责人' : '店长' }}</el-checkbox>
            </div>
            <div class="actions">
              <el-checkbox v-model="options.uses" :disabled="locked || !selected?.hasUses">提醒对应项目余次</el-checkbox>
              <el-checkbox v-model="options.staff" :disabled="locked || !selected?.staff">提及美容师{{ selected?.staff || '' }}</el-checkbox>
              <el-checkbox v-if="!ctx.sensitive" v-model="options.days" :disabled="locked">提及间隔天数</el-checkbox>
            </div>
            <small v-if="selected && !selected.hasUses">没有核实到同项目的可用余次，文案不提次卡。</small>
            </div>
          </details>
          <div v-if="!checked" class="line">
            <el-radio-group v-model="tone" size="small" :disabled="edited">
              <el-radio-button value="natural">自然</el-radio-button>
              <el-radio-button value="brief">简短</el-radio-button>
            </el-radio-group>
            <el-button type="primary" :disabled="edited || busy" @click="run(generate)">{{ draft ? (draft.source === 'local' ? '切换模板' : '换一版') : firstCare ? '生成关怀文案' : '生成回访文案' }}</el-button>
          </div>
          <div v-if="draft" class="group draft" @copy="blockUnverified" @cut="blockUnverified">
            <small v-if="firstCare">仅使用已核实的问候语，可切换语气。</small>
            <small v-else-if="ctx.sensitive">本次只提供通用文案，不可手动增加项目详情。</small>
            <small v-else>允许把“你好”改成“您好”或“你好呀”，也可调整标点和换行。改后请重新核对。</small>
            <div class="line">
              <strong>{{ draft.source === 'model' ? 'AI 草稿' : '门店固定模板' }}</strong>
              <el-button v-if="edited && !checked" link type="primary" @click="restore">恢复自动文案</el-button>
            </div>
            <small v-if="draft.reason">{{ draft.reason === 'LIMIT' ? '已达费用或次数限制' : '模型暂不可用或返回异常' }}，已改用门店模板。</small>
            <small v-if="edited">手动编辑中。恢复自动文案后可重新选择项目。</small>
            <el-input v-model="body" type="textarea" :rows="5" :maxlength="220" :readonly="!!checked || busy || ctx.sensitive || firstCare"
              aria-label="回访草稿" @input="edited = true" />
            <small v-if="issue" class="danger">{{ issue }}</small>
            <template v-if="!checked">
              <el-checkbox v-model="reviewed">{{ firstCare ? '已核实微信对象和首次关怀授权，无待处理的预约或投诉' : '已核实微信对象、上次项目和授权，无待处理的预约或投诉' }}</el-checkbox>
              <el-button type="primary" :disabled="!!issue || !reviewed || busy" @click="run(copy)">复核并复制</el-button>
              <small>复核通过即占一个名额。复制失败也要核实未发才能释放。请自行微信发送并回标。</small>
            </template>
            <template v-else>
              <strong>{{ copied ? '已复制，请自行发送' : '复制未确认，名额已保留。可长按手动复制并登记，或核实未发后释放' }}</strong>
              <div class="actions">
                <el-button v-if="!copied" @click="run(recordCopy)">我已手动复制</el-button>
                <el-button v-if="copied" type="primary" @click="resolve(draft.id,'SENT_MANUALLY')">我已手动发送</el-button>
                <el-button v-if="!copied" @click="resolve(draft.id,'DISMISS','COPY_FAILED')">复制失败，核实未发送</el-button>
                <el-button @click="resolve(draft.id,'DISMISS')">确认未发送</el-button>
              </div>
            </template>
          </div>
        </template>
        <div v-if="!checked" class="group controls">
          <strong v-if="!showForm">联系偏好</strong>
          <small v-if="ctx.canRegister === false">请先核实会员身份和联系电话，不能用占位号授权。</small>
          <details v-if="showForm" :open="ctx.state==='ACTION' || (!ctx.state && ctx.consent!=='OPTED_OUT')">
            <summary v-if="ctx.consent==='OPTED_OUT'">顾客重新同意后，凭新依据登记</summary>
            <summary v-else>{{ firstCare ? '登记首次关怀授权' : needsLimited ? '登记本次单独同意' : '登记护理回访授权' }}</summary>
            <div class="group">
            <small v-if="firstCare">仅同意微信一对一首次关怀。用建档间隔判断联系时机，不提到店经历或护理项目，可随时拒收。</small>
            <div class="source-line">
            <el-select v-model="source" placeholder="授权来源" aria-label="授权来源">
              <el-option label="当面明确同意" value="IN_STORE" />
              <el-option label="微信明确同意" value="WECHAT" />
            </el-select>
            <el-button link type="primary" @click="justNow">刚刚当面同意</el-button>
            </div>
            <el-date-picker v-model="consentedAt" type="datetime" placeholder="实际同意时间（本机时区）" style="width:100%" />
            <el-input v-model="evidenceRef" aria-label="凭证编号" placeholder="可追溯凭证编号" :maxlength="64" />
            <small>3–64 位字母、数字、短横线或下划线。勿填手机号或聊天原文。</small>
            <small v-if="needsLimited">本次服务须单独同意，仅允许使用此次到店日期判断回访时机。不引用项目名、美容师或余次。须另填新凭证，可随时撤回。</small>
            <small v-else-if="!firstCare">微信一对一护理回访。使用称呼、到店间隔、普通项目、美容师及有无可用余次，可随时拒收。敏感项目不开放。</small>
            <el-checkbox v-model="scopeChecked">已告知以上用途和范围，并取得明确同意</el-checkbox>
            <el-button type="primary" :disabled="!canSave || busy" @click="preference(grantAction)">
              {{ firstCare ? '登记首次关怀同意' : needsLimited ? '登记本次单独同意' : '登记护理回访同意' }}
            </el-button>
            </div>
          </details>
          <el-button v-if="ctx.limitedApproved" @click="preference('STOP_LIMITED')">撤回本次单独同意</el-button>
          <small v-if="!admin && (ctx.consent !== 'OPTED_IN' || needsLimited)">仅老板可凭授权记录登记同意。</small>
          <div class="actions">
            <el-button v-if="ctx.lastSentAt && (!ctx.lastReplyAt || ctx.lastReplyAt < ctx.lastSentAt)" @click="preference('REPLY')">已收到回复</el-button>
            <el-button v-if="ctx.consent === 'OPTED_IN'" @click="preference('PAUSE')">暂缓 14 天</el-button>
          </div>
        </div>
        <small>美容师或收银员听到拒收，应立即停止邀约，当面转交店长或老板核对并登记，交接前不得再联系。</small>
        <el-checkbox v-if="ctx.consent !== 'OPTED_OUT'" v-model="staffRelay">本次拒收由同事转达</el-checkbox>
        <el-button v-if="ctx.consent !== 'OPTED_OUT'" class="stop" type="danger" plain @click="preference('STOP')">登记拒收 · 不再联系</el-button>
        <small v-if="usage" :class="{danger:usage.warning}">
          {{ usage.enabled ? '外部模型已启用' : '仅本地模板' }} · 今日调用 {{ usage.today }}/{{ usage.dayLimit }} 次 ·
          {{ usage.warning ? '日或月预算已用至少 80% · ' : '' }}本月含预占 ¥{{ (usage.used / 1e6).toFixed(4) }} / {{ usage.limit / 1e6 }}
        </small>
      </template>
    </section>
  </el-drawer>
</template>

<script setup>
import { computed, onMounted, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { useMediaQuery } from '@vueuse/core';
import { ElMessage, ElMessageBox } from 'element-plus';
import { useUserStore } from '@/stores/user';
import { getOutreach, setPreference, generateCopy, checkCopy, markCopy, getAiUsage } from '@/api/outreach';
import { composeFirstCare, composeMessage, editedMessageIssue, verifiedClipboard } from '@/utils/outreach';
import config from '@/config/app';

const props = defineProps({ row: { type: Object, required: true } });
const emit = defineEmits(['close']);
const mobile = useMediaQuery('(max-width: 767px)');
const admin = useUserStore().userRole === 'ADMIN';
const memberId = props.row.memberId;
const ctx = ref(null), busy = ref(false), error = ref(''), usage = ref(null);
const firstCare=computed(()=>ctx.value?.scene==='FIRST_CARE');
const needsChoice=computed(()=>ctx.value?.options?.length && !ctx.value.defaultServiceId);
const needsLimited=computed(()=>ctx.value?.consent==='OPTED_IN' && ctx.value.sensitive && !ctx.value.limitedApproved);
const showForm=computed(()=>admin && ctx.value?.canRegister && (ctx.value.consent!=='OPTED_IN' || needsLimited.value));
const identity = computed(() => ctx.value || props.row);
const draft = ref(null), serviceId = ref(''), body = ref(''), tone = ref('natural');
const source = ref(''), evidenceRef = ref('');
const consentedAt=ref(null), scopeChecked=ref(false), staffRelay=ref(false);
const grantAction=computed(()=>firstCare.value?'ALLOW_FIRST':needsLimited.value?'ALLOW_LIMITED':'ALLOW');
const canSave=computed(()=>source.value && /^[A-Za-z0-9_-]{3,64}$/.test(evidenceRef.value.trim()) &&
  consentedAt.value && scopeChecked.value);
function justNow() {
  source.value='IN_STORE';
  consentedAt.value=new Date();
  scopeChecked.value=false;
}
const edited = ref(false), reviewed = ref(false), checked = ref(false), copied = ref(false);
const options = reactive({ uses: false, staff: false, days: false, address: '', sign: false });
const locked = computed(() => edited.value || checked.value || busy.value);
const selected = computed(() => ctx.value?.options.find(item => item.id === serviceId.value));
const consentLabel = computed(() => ({ OPTED_IN: '已同意', UNKNOWN: '待核实', OPTED_OUT: '已拒收' })[ctx.value?.consent]);
const issue = computed(() => body.value.includes(config.brandName) ? editedMessageIssue(body.value, automatic.value, firstCare.value || ctx.value?.sensitive) : '请保留真实门店名称');
const date = value => value ? new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '暂无';
const automatic = computed(() => !draft.value ? '' : firstCare.value ?
  composeFirstCare(draft.value.template, config.brandName) : composeMessage(draft.value.template, selected.value,
  { ...options, sender: options.sign ? (admin ? '负责人' : '店长') : '', daysAbsent: ctx.value.daysAbsent }, config.brandName));
watch(automatic, value => { if (!edited.value && !checked.value) body.value = value; });
watch(body, () => { reviewed.value = false; });
let active = true;
onBeforeUnmount(() => { active = false; });
function close() { if (!busy.value) emit('close'); }
function restore() { edited.value = false; body.value = automatic.value; }
function clearExtras() { options.staff = false; options.uses = false; }
function blockUnverified(e) {
  if (!checked.value || busy.value) { e.preventDefault(); ElMessage.warning('请先复核并复制'); }
}
function resetInputs() {
  evidenceRef.value = source.value = options.address = '';
  options.sign=false;
  consentedAt.value=null;
  scopeChecked.value=staffRelay.value=options.days=false;
}
function clearDraft() {
  draft.value = null;
  checked.value = copied.value = edited.value = reviewed.value = false;
  body.value = '';
}
async function run(task) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try { await task(); }
  catch (err) {
    clearDraft();
    resetInputs();
    ctx.value = null;
    error.value = err.response?.data?.message || err.message || '请重新核对回访状态';
  } finally { busy.value = false; }
}
async function refresh() {
  clearDraft();
  clearExtras();
  resetInputs();
  ctx.value = await getOutreach(memberId);
  serviceId.value = ctx.value.defaultServiceId || '';
  if (admin) usage.value = await getAiUsage().catch(() => null);
}
async function confirm(text) {
  return ElMessageBox.confirm(text, '核对回访记录', { confirmButtonText: '确认', cancelButtonText: '取消' })
    .then(() => true, () => false);
}
async function preference(action) {
  const granting=action===grantAction.value;
  const questions = {
    STOP_LIMITED:'确认撤回这次到店的单独授权并停止使用本次记录？', STOP: '登记拒收后将停止回访，确认继续？',
    REPLY: '确认顾客已经回复上一次消息？', PAUSE: '接下来 14 天暂不主动联系？' };
  if (granting) {
    if (!canSave.value) return;
  } else if (!questions[action] || !await confirm(questions[action])) return;
  await run(async () => {
    await setPreference(memberId, { action, revision: ctx.value.revision,
      ...(action === 'STOP' && { source:staffRelay.value?'STAFF_RELAY':'DIRECT' }),
      ...(['ALLOW_LIMITED','ALLOW_FIRST'].includes(action) && {visitCheck:ctx.value.snapshot}),
      ...(granting && { source:source.value, evidenceRef:evidenceRef.value.trim(),
        consentCheck:ctx.value.consentCheck,consentedAt:consentedAt.value.toISOString(), noticeVersion:firstCare.value?'wechat-first-v1':action==='ALLOW_LIMITED'?'wechat-limited-v1':'wechat-v2' }) });
    evidenceRef.value = source.value = '';
    await refresh();
  });
}
async function generate() {
  if (draft.value?.source === 'local' && tone.value === draft.value.tone) {
    tone.value = tone.value === 'brief' ? 'natural' : 'brief';
  }
  clearDraft();
  const result = await generateCopy({ memberId, snapshot: ctx.value.snapshot, tone: tone.value,
    requestKey: crypto.randomUUID(), ...(serviceId.value && { serviceId: serviceId.value }) });
  if (result.replay) throw new Error('本次操作已处理，未重复生成。请重新核对。');
  if (result.scene!==ctx.value.scene) throw new Error('回访用途已变化，请重新核对');
  draft.value = { ...result, tone: tone.value };
  body.value = automatic.value;
  if (admin) usage.value = await getAiUsage().catch(() => null);
}
async function copy() {
  if (!reviewed.value || issue.value) return;
  const text=body.value;
  const wrote=await verifiedClipboard(text,async()=>{
    try {
      await checkCopy(draft.value.id,{uses:options.uses,staff:options.staff,
        ...(serviceId.value && {serviceId:serviceId.value})});
    } catch(err) {
      if(err.response?.status && err.response.status<500)throw err;
      throw new Error('复核结果未确认，请勿发送。刷新待回标清单，核实是否已占名额。',{cause:err});
    }
    if (!active || body.value!==text) throw new Error('草稿已变化，请在待回标清单核对结果');
    checked.value=true;
  });
  if (wrote && active) await recordCopy();
}
async function recordCopy() {
  try { await markCopy(draft.value.id, 'COPIED'); }
  catch { throw new Error('复制回执未确认，先不要发送。请在待回标清单核对微信记录。'); }
  copied.value = true;
}
async function resolve(id, action, reason) {
  if (!await confirm(action === 'DISMISS' ? '已核对微信，确认没有发送并释放名额？' : '确认已手动发出？按登记当天计数，从现在开始计算间隔和未回复时间。')) return;
  await run(async () => {
    await markCopy(id, action, action==='DISMISS' ? reason || 'CHECKED_UNSENT' : undefined);
    ElMessage.success('已登记');
    await refresh();
  });
}
onMounted(() => run(async()=>{
  await refresh();
  // Only an explicit generate button may start a charge. Never retry on refresh.
  if (active && props.row.autoGenerate && ctx.value.eligible && props.row.scene===ctx.value.scene && !needsChoice.value)
    await generate();
}));
</script>

<style scoped>
:global(.outreach-drawer .el-drawer__header){margin-bottom:0}
.source-line{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px}
summary{cursor:pointer;color:#81632a;font-size:14px;line-height:1.65}
details[open] summary{margin-bottom:10px}
details .line{margin-block:8px;font-size:13px}
.outreach details{min-width:0}
.outreach :deep(.el-checkbox__label){white-space:normal;line-height:1.55;min-width:0}
.header,.line,.actions,.inputs{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.line,.header{justify-content:space-between}
.header strong{font-size:19px;color:#493c33}
.header span,.outreach small{font-size:13px;color:#746b65;line-height:1.6}
.outreach,.facts,.group{display:grid;gap:12px;min-width:0;grid-template-columns:minmax(0,1fr)}
.outreach{gap:18px;min-height:100px;font-size:14px;color:#423d39;padding-bottom:env(safe-area-inset-bottom);overflow-wrap:anywhere}
.facts,.draft{background:#faf7f1;border:1px solid #ede3d4;border-radius:14px;padding:15px}
.facts .line:first-child strong{font-size:18px;color:#955122}
.facts span{color:#776b61}
.choices{align-items:flex-start;flex-direction:column}
.choices :deep(.el-radio){height:auto;margin:4px 0;white-space:normal;line-height:1.55}
.inputs>*{flex:1 1 110px}
.outreach :deep(.el-checkbox){height:auto;margin:3px 0;white-space:normal;line-height:1.5}
.actions :deep(.el-button){margin:0}
.controls{border-top:1px solid #ede3d4;padding-top:16px}
.draft :deep(textarea){font-size:15px;line-height:1.7}
.outreach small.danger{color:#a63a2d}
</style>
