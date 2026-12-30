<template>
  <section class="workbench" aria-label="AI 回访工作台">
    <header class="title">
      <div><h2>AI 回访</h2><p>逐人生成微信文案，核对后自行发送</p></div>
      <div class="tools">
        <el-button :icon="Reading" @click="demo=true">看示例</el-button>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
      </div>
    </header>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <section v-if="board" class="overview">
      <div class="today">
        <span class="ready-icon"><el-icon><ChatLineRound /></el-icon></span>
        <div><p>今日可生成</p><b>{{ ready }}</b> 人</div>
      </div>
      <div><p>微信已登记</p><b>{{ board.sent }}</b> / {{ board.limit }} 条</div>
      <div><p>剩余名额</p><b>{{ board.remaining }}</b> 条</div>
      <button class="pending" @click="changeTab('PENDING')">待回标 {{ board.pending }} 条 <span>›</span></button>
    </section>
    <div class="bar">
      <nav aria-label="筛选回访状态">
        <button v-for="item in tabs" :key="item.key" :aria-pressed="tab===item.key" @click="changeTab(item.key)">
          {{ item.label }}<small v-if="item.count!=null">{{ item.count }}</small>
        </button>
      </nav>
      <el-input v-if="tab!=='PENDING'" v-model="search" clearable :prefix-icon="Search"
        placeholder="姓名或手机尾号" aria-label="搜索会员" @input="page=1" />
    </div>
    <OutreachQueue v-if="tab==='PENDING'" ref="queue" expanded @changed="load" @open="openRow=$event" />
    <div v-else v-loading="loading" class="list">
      <div v-if="!rows.length && board && !loading" class="empty">
        <el-icon :size="28"><ChatLineRound /></el-icon>
        <strong>{{ emptyTitle }}</strong>
        <p v-if="search">可以切换到全部会员，查看暂不能生成的原因。</p>
        <p v-else-if="!board.enabled">本店回访已关闭，仍可登记拒收和处理待回标。</p>
        <p v-else-if="!board.remaining">今日名额已用完，跨日未回标会继续占用名额。</p>
        <p v-else-if="actionable">{{ actionable }} 人需核实微信授权，其中 {{ firstCount }} 人需核实首次关怀授权。</p>
        <p v-else>可在全部会员中核对预约、授权、联系间隔及门店开放档位。</p>
        <div class="tools">
          <el-button v-if="actionable && !search" type="primary" @click="changeTab('ACTION')">查看待处理</el-button>
          <el-button v-if="board.pending && !search" @click="changeTab('PENDING')">核实发送结果</el-button>
          <el-button @click="changeTab('ALL')">查看全部</el-button>
        </div>
      </div>
      <template v-if="rows.length">
        <div class="columns labels"><span>会员</span><span>联系依据</span><span>当前状态</span><span>下一步</span></div>
        <article v-for="row in rows.slice((page-1)*15,page*15)" :key="row.memberId" class="columns member">
          <button class="name" @click="openRow=row"><strong>{{ row.name }}</strong><small>{{ row.phoneLast4 ? '尾号 '+row.phoneLast4 : '未留电话' }}</small></button>
          <div class="basis">
            <span :class="['badge',{first:row.scene==='FIRST_CARE'}]">{{ row.scene==='FIRST_CARE' ? '首次关怀' : '护理回访' }}</span>
            <span>{{ row.daysAbsent==null ? '日期待核实' : row.scene==='FIRST_CARE' ? '建档至今 '+row.daysAbsent+' 天' : row.daysAbsent+' 天未到店' }}</span>
          </div>
          <div class="status" :class="row.state">
            <span>{{ row.reason || (row.needsChoice ? '微信已授权，请核对上次项目' : '微信已授权') }}</span>
            <small v-if="row.contactAfter">间隔限制至 {{ date(row.contactAfter) }}</small>
          </div>
          <el-button :type="row.state==='READY' ? 'primary' : 'default'" @click="openRow=outreachSelection(row)">
            {{ outreachAction(row,admin) }}
          </el-button>
        </article>
        <el-pagination v-if="rows.length>15" v-model:current-page="page" small layout="prev,pager,next"
          :pager-count="5" :total="rows.length" :page-size="15" />
      </template>
    </div>
    <footer>
      <span>复核即占用名额，跨日保留至核实发送结果。</span>
      <span v-if="usage">{{ usage.enabled ? 'AI 调用' : '门店模板 · 今日调用' }} {{ usage.today }}/{{ usage.dayLimit }} 次 · 今日含预占 ¥{{ (usage.dailyUsed/1e6).toFixed(4) }} / {{ usage.dailyLimit/1e6 }}</span>
      <router-link v-if="admin" to="/settings?tab=ai">AI 助手设置</router-link>
    </footer>
    <OutreachDrawer v-if="openRow" :key="openRow.memberId" :row="openRow" @close="closeDrawer"/>
    <el-dialog v-model="demo" title="用虚构会员看示例" width="min(460px,94vw)" append-to-body>
      <div class="demo-copy">
        <el-radio-group v-model="example">
          <el-radio-button value="follow">护理回访</el-radio-button>
          <el-radio-button value="first">首次关怀</el-radio-button>
        </el-radio-group>
        <strong>{{ example==='first' ? '示例乙 · 建档 35 天，已授权首次关怀' : '示例甲 · 38 天未到店，已授权护理回访' }}</strong>
        <p>{{ example==='first' ? demoFirst : demoFollow }}</p>
        <span>正式使用时，先复核并复制，手动发微信，再回来登记已发或未发。</span>
        <small>此处仅展示固定示例，不调用模型、不占名额。</small>
      </div>
    </el-dialog>
  </section>
</template>

<script setup>
import {computed, onMounted, ref} from 'vue';
import {ChatLineRound, Reading, Refresh, Search} from '@element-plus/icons-vue';
import {useUserStore} from '@/stores/user';
import {getWorkbench,getAiUsage} from '@/api/outreach';
import OutreachDrawer from '@/components/OutreachDrawer.vue';
import OutreachQueue from '@/components/OutreachQueue.vue';
import {composeFirstCare,composeMessage,workbenchRows,outreachAction,outreachSelection} from '@/utils/outreach';
import config from '@/config/app';

const admin=useUserStore().userRole==='ADMIN';
const board=ref(null),usage=ref(null),loading=ref(false),error=ref('');
const tab=ref('READY'),search=ref(''),page=ref(1),openRow=ref(null),queue=ref(null);
const demo=ref(false),example=ref('follow');
const demoFirst=composeFirstCare('想跟你打个招呼。有什么想了解的，随时给我留言就好。',config.brandName);
const demoFollow=composeMessage('上次做的{{SERVICE}}，感觉还舒服吗？最近想再安排的话，我帮你看看时间。',{name:'基础清洁'},{},config.brandName);
const items=computed(()=>board.value?.items || []);
const ready=computed(()=>items.value.filter(r=>r.state==='READY').length);
const actionable=computed(()=>items.value.filter(r=>r.state==='ACTION').length);
const firstCount=computed(()=>items.value.filter(r=>r.state==='ACTION' && r.scene==='FIRST_CARE').length);
const tabs=computed(()=>[
  {key:'READY',label:'可生成',count:ready.value},{key:'ACTION',label:'待处理',count:actionable.value},
  {key:'PENDING',label:'待回标',count:board.value?.pending},{key:'ALL',label:'全部'}
]);
const rows=computed(()=>workbenchRows(items.value,tab.value,search.value));
const emptyTitle=computed(()=>search.value ? '当前分组没有匹配的会员' :
  tab.value==='READY' ? '当前没有可生成文案的会员' : tab.value==='ACTION' ? '暂无需要处理的授权' : '暂无会员');
const date=value=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'short'}).format(new Date(value));
function changeTab(key) {
  tab.value=key;
  page.value=1;
  search.value='';
}
function closeDrawer() {
  openRow.value=null;
  load();
}
let version=0;
async function load() {
  const current=++version;
  loading.value=true;
  error.value='';
  queue.value?.refresh();
  try {
    const [data,stats]=await Promise.all([getWorkbench(),admin ? getAiUsage().catch(()=>null) : null]);
    if (current!==version) return;
    board.value=data;
    usage.value=stats;
    page.value=Math.min(page.value,Math.ceil(rows.value.length/15) || 1);
  } catch {
    if (current!==version) return;
    board.value=usage.value=null;
    error.value='回访状态加载失败，请刷新。仍可从会员列表登记拒收。';
  } finally { if (current===version) loading.value=false; }
}
onMounted(load);
</script>

<style scoped>
.workbench{color:var(--brand-ink);font-size:14px;min-width:0;container-type:inline-size}
.title,.tools,.overview,.bar,nav,footer,.today,.basis{display:flex;align-items:center}
.title,.bar{justify-content:space-between;flex-wrap:wrap;gap:12px}
.title h2{font-size:23px;letter-spacing:.04em;margin:0 0 6px}
p{margin:0;line-height:1.65}
.title p,.overview p,small,footer,.labels{color:#756e64;font-size:13px}
.tools{flex-wrap:wrap;gap:8px}
.tools .el-button{margin:0}
.overview{background:linear-gradient(105deg,#f7f2e7,#fbf9f5);border:1px solid #ede5d5;border-radius:16px;padding:20px 24px;gap:6%;margin:22px 0;color:#685942}
.overview b{font-size:28px;font-weight:600;color:#413728;font-variant-numeric:tabular-nums}
.today{gap:14px}
.ready-icon{display:grid;place-items:center;color:#826528;background:#eee3cb;width:48px;height:48px;border-radius:50%;font-size:25px}
button:where(:not(.el-button)){cursor:pointer;font:inherit;background:none;border:0;color:inherit;padding:0}
.pending{margin-left:auto;color:#79581b;background:#fff9;border:1px solid #e4d6bd;border-radius:20px;padding:8px 14px}
.pending span{margin-left:6px}
.bar{margin-bottom:16px}
nav{gap:24px}
nav button{padding:10px 0;color:#706b62;border-bottom:2px solid transparent}
nav button[aria-pressed=true]{color:#79591d;border-color:#ad883d;font-weight:600}
nav small{margin-left:5px;color:inherit;font-variant-numeric:tabular-nums}
.bar .el-input{width:min(245px,100%)}
.list{min-height:80px}
.columns{display:grid;grid-template-columns:1fr 1.6fr 1.5fr 130px;gap:16px;align-items:center;padding:18px 20px;overflow-wrap:anywhere}
.labels{padding-block:11px;background:#f8f7f4;border-radius:9px}
.columns>:last-child{justify-self:end}
.member{border-bottom:1px solid var(--brand-border)}
.member:hover{background:#fcfbf8}
.name,.status,.demo-copy,.empty{display:grid;gap:6px;line-height:1.55;text-align:left;min-width:0}
.name strong{font-size:16px}
.name:hover{text-decoration:underline}
.basis{gap:10px;flex-wrap:wrap;color:#5e584f;font-size:13px}
.badge{border-radius:6px;color:#785423;background:#f8f0df;padding:4px 8px;font-size:12px}
.first{color:#426357;background:#eaf3ef}
.status{font-size:13px;color:#766653}
.READY{color:#386a51}
.READY span:before{content:'';display:inline-block;border-radius:50%;width:6px;height:6px;background:#639676;margin-right:8px;vertical-align:2px}
.member .el-button{min-height:36px;min-width:116px}
.el-pagination{justify-content:center;margin-top:16px}
footer{gap:8px 18px;flex-wrap:wrap;line-height:1.6;margin:20px 0 4px}
footer a{margin-left:auto;color:#826528}
.empty{justify-items:center;text-align:center;gap:14px;background:#fbfaf8;border-radius:14px;padding:40px 16px;color:#74695b}
.empty strong{font-size:17px;color:#4a4235}
.demo-copy{gap:15px}
.demo-copy p{background:#f8f5ef;padding:16px;border-radius:10px;white-space:pre-line}
@container(max-width:760px){
  .overview{gap:18px;padding:14px;flex-wrap:wrap}
  .ready-icon,.labels{display:none}
  .bar .el-input{width:100%}
  .columns.member{grid-template-columns:minmax(0,1fr) auto;padding:16px 0;gap:12px 8px}
  .basis{justify-self:end;align-items:flex-end;flex-direction:column;gap:5px}
  .member .el-button{min-width:108px;padding:0 10px;min-height:40px}
  .title h2{font-size:20px;margin:0}
  .title p{display:none}
  nav{justify-content:space-between;width:100%;gap:0}
  .tools .el-button{padding:8px}
  footer a{margin-left:0}
}
@container(max-width:490px){
  .overview{display:grid;grid-template-columns:repeat(3,1fr);gap:10px 6px;margin:14px 0}
  .overview p,.overview,.status,nav small{font-size:12px}
  .overview b{font-size:22px}
  .pending{grid-column:1/-1;width:100%;padding:8px;border-radius:8px}
  .overview>div:nth-child(2){white-space:nowrap}
  .overview>div:nth-child(3){text-align:right}
  nav{font-size:13px}
  nav small{margin-left:2px}
}
</style>
