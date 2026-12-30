<template>
  <section class="inactivity-ranking">
    <div class="tier-counts" aria-label="各档会员人数，再次点击已选分档可取消筛选">
      <button v-for="item in inactivityTiers" :key="item.value" :aria-pressed="filters.tier === item.value" :class="['tier-count', item.value, { selected: filters.tier === item.value }]" @click="selectTier(item.value)">
        <span>{{ item.label }}<small>{{ item.days }}</small></span><strong>{{ result.counts[item.value] || 0 }} 人</strong>
      </button>
    </div>
    <el-tag v-if="result.counts.unknown" type="info">日期未记录 {{ result.counts.unknown }} 人</el-tag>
    <el-form class="ranking-filters" @submit.prevent="search">
      <el-input v-model="filters.search" clearable placeholder="搜索会员姓名或手机号" aria-label="搜索排行会员" @clear="search" />
      <el-select v-model="filters.balance" aria-label="按剩余次数筛选" @change="search">
        <el-option label="全部会员" value="all" /><el-option label="有余次" value="with" /><el-option label="无余次" value="without" />
      </el-select>
      <el-select class="tier-select" v-model="filters.tier" aria-label="按未到店天数筛选" @change="search">
        <el-option label="全部分档" value="all" /><el-option v-for="item in inactivityTiers" :key="item.value" :label="`${item.label}（${item.days}）`" :value="item.value" />
      </el-select>
      <el-button native-type="submit" type="primary">查询</el-button>
      <el-button :loading="loading" @click="load">刷新排行</el-button>
    </el-form>
    <OutreachQueue ref="outreachQueue" @changed="load" @open="outreachRow = $event" />
    <details class="ranking-hint">
      <summary>排行说明</summary>
      <p>纳入所有未注销会员，有无余次均展示。按最近有效消费或扣次计算，从未消费或扣次按建档日期计算。</p>
    </details>
    <el-alert v-if="error" :title="error" type="warning" :closable="false" />
    <div class="ranking-list" v-loading="loading">
      <el-empty v-if="!loading && !result.items.length && !error" description="暂无符合条件的会员" :image-size="60" />
      <article v-for="row in result.items" :key="row.memberId" :class="['ranking-row', tierFor(row)?.value]">
        <div class="ranking-person"><strong>{{ row.name }}</strong><span class="ranking-muted">{{ row.phoneLast4 ? `尾号 ${row.phoneLast4}` : '未填写电话' }}</span><el-tag :type="row.hasRemaining ? 'success' : 'info'" size="small">{{ row.hasRemaining ? '有余次' : '无余次' }}</el-tag></div>
        <div class="ranking-duration"><strong>{{ row.daysAbsent == null ? '日期未记录' : row.neverVisited ? `建档至今 ${row.daysAbsent} 天` : `${row.daysAbsent} 天未到店` }}</strong><el-tag v-if="tierFor(row)" :type="tierFor(row).type" :class="tierFor(row).value" size="small">{{ tierFor(row).label }}</el-tag></div>
        <div class="ranking-history">
          <span v-if="row.neverVisited">无有效到店记录 · 建档于 {{ date(row.referenceAt) }}</span>
          <template v-else><span>上次到店：{{ date(row.lastVisitAt) }}</span><span>项目：{{ row.lastServiceName || '未记录' }} · 美容师：{{ row.lastStaffName || '未记录' }}</span></template>
        </div>
        <div class="ranking-balance"><span>有效剩余 {{ row.remainingUses }} 次 / {{ row.cardCount }} 张卡</span><el-tag v-if="row.pausedCardCount" type="warning" size="small">暂停 {{ row.pausedUses }} 次 / {{ row.pausedCardCount }} 张卡</el-tag></div>
        <div class="ranking-actions">
          <el-button link type="primary" @click="openDetail(row)">查看详情</el-button>
          <el-button size="small" :type="statuses.get(row.memberId)?.state==='READY' ? 'primary' : 'default'" round
            @click="openOutreach(row)">
            {{ outreachAction(statuses.get(row.memberId),admin) }}
          </el-button>
        </div>
      </article>
    </div>
    <el-pagination v-if="result.total" class="ranking-pagination" size="small" layout="prev, pager, next, total" :pager-count="5" :page-size="filters.pageSize" :total="result.total" :current-page="filters.page" @current-change="changePage" />
    <OutreachDrawer v-if="outreachRow" :key="outreachRow.memberId" :row="outreachRow" @close="closeOutreach" />
    <el-dialog v-model="detailVisible" title="会员到店详情" width="min(460px, 95vw)" @closed="detail=null">
      <div v-loading="detailLoading" class="ranking-detail">
        <template v-if="detail"><strong>{{ detail.name || detailRow?.name }}</strong><span>联系电话：{{ detail.phone || '未填写' }}</span><span>有效剩余 {{ detail.remainingUses ?? detailRow?.remainingUses }} 次 / {{ detail.cardCount ?? detailRow?.cardCount }} 张卡</span><span v-if="detailRow?.pausedCardCount">暂停卡单列：{{ detailRow.pausedUses }} 次 / {{ detailRow.pausedCardCount }} 张</span></template>
        <el-alert v-if="detailError" :title="detailError" type="warning" :closable="false" />
      </div>
      <template #footer><el-button @click="detailVisible=false">关闭</el-button></template>
    </el-dialog>
  </section>
</template>
<script setup>
import OutreachQueue from './OutreachQueue.vue';
import OutreachDrawer from './OutreachDrawer.vue';
import { onMounted, reactive, ref } from 'vue';
import { getInactivityRanking, getInactivityDetail } from '@/api/package.js';
import { inactivityTiers, inactivityTier } from '@/utils/packageUpgrade.js';
import { getWorkbench } from '@/api/outreach';
import { useUserStore } from '@/stores/user';
import { outreachAction, outreachSelection } from '@/utils/outreach';
const admin=useUserStore().userRole==='ADMIN';
const statuses=ref(new Map());
function openOutreach(row) {
  const entry=statuses.value.get(row.memberId);
  outreachRow.value=entry ? outreachSelection(entry) : row;
}
const outreachRow = ref(null), outreachQueue = ref(null);
function closeOutreach() {
  outreachRow.value=null;
  outreachQueue.value?.refresh();
  load();
}
const filters = reactive({ search: '', balance: 'all', tier: 'all', page: 1, pageSize: 20 });
const result = reactive({ items: [], total: 0, counts: {} });
const loading = ref(false), error = ref('');
const detailVisible = ref(false), detailLoading = ref(false), detail = ref(null), detailRow = ref(null), detailError = ref('');
let generation = 0, detailGeneration = 0;
const tierFor = row => inactivityTier(row.daysAbsent);
const date = value => value ? new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium' }).format(new Date(value)) : '未记录';
async function load() {
  const current = ++generation; loading.value = true; error.value = '';
  try {
    const [response,board]=await Promise.all([
      getInactivityRanking({ ...filters, search: filters.search.trim() }),getWorkbench().catch(()=>null)
    ]);
    if (current===generation) {
      Object.assign(result,response);
      statuses.value=new Map((board?.items || []).map(item=>[item.memberId,item]));
    }
  }
  catch (err) { if (current === generation) { error.value = err.response?.data?.message || '排行加载失败，请重试'; result.items = []; result.total = 0; result.counts = {}; } }
  finally { if (current === generation) loading.value = false; }
}
function search() { filters.page = 1; return load(); }
function selectTier(value) { filters.tier = filters.tier === value ? 'all' : value; return search(); }
function changePage(value) { filters.page = value; return load(); }
async function openDetail(row) {
  const current = ++detailGeneration; detailRow.value = row; detail.value = null; detailError.value = ''; detailVisible.value = true; detailLoading.value = true;
  try { const response = await getInactivityDetail(row.memberId); if (current === detailGeneration) detail.value = response; }
  catch (err) { if (current === detailGeneration) detailError.value = err.response?.data?.message || '详情加载失败，请关闭后重试'; }
  finally { if (current === detailGeneration) detailLoading.value = false; }
}
defineExpose({ refresh: load });
onMounted(load);
</script>
<style scoped>
.inactivity-ranking { min-width: 0; }
.ranking-hint, .ranking-muted { color: #766e64; font-size: 13px; line-height: 1.6; }
.ranking-hint { margin: 0 0 10px; }
.ranking-hint summary { cursor: pointer; }
.tier-counts { display: grid; grid-template-columns: repeat(4, minmax(0,1fr)); gap: 12px; margin-bottom: 16px; }
.tier-count { display: flex; align-items: center; justify-content: space-between; text-align: left; gap: 4px; padding: 12px 16px; border: 1px solid transparent; border-radius: 12px; cursor: pointer; font-size: 14px; }
.tier-count small { display: block; margin-top: 4px; font-size: 12px; }
.tier-count strong { font-size: 19px; font-variant-numeric: tabular-nums; }
.normal { background: #eaf3eb; color: #35674a; }
.attention { background: #fbf4d4; color: #76611e; }
.followup { background: #fcebd9; color: #994e16; }
.risk { background: #fae9e6; color: #963939; }
.tier-count.selected { border-color: currentColor; box-shadow: inset 0 0 0 1px currentColor; }
.ranking-filters { display: grid; grid-template-columns: minmax(0,1fr) 130px 180px auto auto; gap: 10px; margin-bottom: 14px; }
.ranking-filters > * { min-width: 0; margin: 0; }
.ranking-list { min-height: 70px; border: 1px solid var(--brand-border); background: white; border-radius: 12px; }
.ranking-row { display: grid; grid-template-columns: 1fr 1fr 2fr 1.3fr auto; align-items: center; gap: 10px; padding: 15px 18px; background: transparent; font-size: 13px; overflow-wrap: anywhere; }
.ranking-row + .ranking-row { border-top: 1px solid var(--brand-border); }
.ranking-person, .ranking-history, .ranking-balance, .ranking-duration { display: flex; flex-direction: column; align-items: flex-start; gap: 5px; min-width: 0; }
.ranking-person, .ranking-history, .ranking-balance { color: #504c45; }
.ranking-person strong, .ranking-duration strong { font-size: 15px; }

.ranking-actions { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 10px; }
.ranking-actions :deep(.el-button) { margin: 0; min-height: 32px; }
.ranking-pagination { justify-content: flex-end; margin-top: 16px; flex-wrap: wrap; gap: 6px 0; }
.ranking-detail { display: grid; gap: 14px; min-height: 65px; }
.el-tag.followup { --el-tag-bg-color:#fff0de; --el-tag-border-color:#efc394; --el-tag-text-color:#9b500b; }
@container packages (max-width: 850px) {
  .ranking-row { grid-template-columns: minmax(0, 1fr) auto; padding: 14px; }
  .ranking-person { flex-direction: row; flex-wrap: wrap; align-items: center; }
  .ranking-duration { align-items: flex-end; }
  .ranking-history, .ranking-balance { grid-column: 1 / -1; flex-direction: row; flex-wrap: wrap; gap: 6px 12px; }
  .ranking-actions { grid-column: 1 / -1; }
  .ranking-actions :deep(.el-button) { min-height: 38px; }
  .tier-counts { grid-template-columns: repeat(2,minmax(0,1fr)); gap: 8px; }
  .ranking-filters { grid-template-columns: repeat(2,minmax(0,1fr)); gap: 8px; }
  .ranking-filters > .el-input { grid-column: 1 / -1; }
  .ranking-filters > .tier-select { display: none; }
  .ranking-filters { grid-template-columns: minmax(0, 1fr) auto auto; }
  .ranking-filters > .el-button { padding-inline: 9px; min-height: 36px; }
  .ranking-filters :deep(.el-select__wrapper) { padding-inline: 8px; }
}
@container packages (max-width: 450px) {
  .tier-count { padding: 10px; font-size: 13px; flex-wrap: wrap; }
  .tier-count strong { font-size: 15px; }
  .ranking-pagination { justify-content: center; }
}
</style>
