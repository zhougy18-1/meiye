<template>
  <el-card class="inactivity-ranking" shadow="never">
    <template #header>
      <div class="ranking-heading"><strong>久未到店排行</strong><el-button :loading="loading" @click="load">刷新排行</el-button></div>
    </template>
    <OutreachQueue ref="outreachQueue" @tiers="tiers = $event" @open="outreachRow = $event" />
    <p class="ranking-hint">纳入所有未注销会员。有无余次均展示；按最近有效消费或扣次计算，从未消费/扣次按建档日期计算。</p>
    <div class="tier-counts" aria-label="各档会员人数">
      <button v-for="item in inactivityTiers" :key="item.value" :class="['tier-count', item.value, { selected: filters.tier === item.value }]" @click="selectTier(item.value)">
        <span>{{ item.label }} · {{ item.days }}</span><strong>{{ result.counts[item.value] || 0 }} 人</strong>
      </button>
    </div>
    <el-tag v-if="result.counts.unknown" type="info">日期未记录 {{ result.counts.unknown }} 人</el-tag>
    <el-form class="ranking-filters" @submit.prevent="search">
      <el-input v-model="filters.search" clearable placeholder="搜索会员姓名或手机号" aria-label="搜索排行会员" @clear="search" />
      <el-select v-model="filters.balance" aria-label="按剩余次数筛选" @change="search">
        <el-option label="全部会员" value="all" /><el-option label="有余次" value="with" /><el-option label="无余次" value="without" />
      </el-select>
      <el-select v-model="filters.tier" aria-label="按未到店天数筛选" @change="search">
        <el-option label="全部分档" value="all" /><el-option v-for="item in inactivityTiers" :key="item.value" :label="`${item.label}（${item.days}）`" :value="item.value" />
      </el-select>
      <el-button native-type="submit" type="primary">查询</el-button>
    </el-form>
    <el-alert v-if="error" :title="error" type="warning" :closable="false" />
    <div class="ranking-list" v-loading="loading">
      <el-empty v-if="!loading && !result.items.length && !error" description="暂无符合条件的会员" :image-size="60" />
      <article v-for="row in result.items" :key="row.memberId" :class="['ranking-row', tierFor(row)?.value]">
        <div class="ranking-person"><strong>{{ row.name }}</strong><span class="ranking-muted">{{ row.phoneLast4 ? `尾号 ${row.phoneLast4}` : '未填写电话' }}</span><el-tag :type="row.hasRemaining ? 'success' : 'info'" size="small">{{ row.hasRemaining ? '有余次' : '无余次' }}</el-tag></div>
        <div class="ranking-duration"><strong>{{ row.daysAbsent == null ? '日期未记录' : `${row.daysAbsent}天没来` }}</strong><el-tag v-if="tierFor(row)" :type="tierFor(row).type" :class="tierFor(row).value" size="small">{{ tierFor(row).label }}</el-tag></div>
        <div class="ranking-history">
          <span v-if="row.neverVisited">从未消费/扣次 · 按建档日期计算：{{ date(row.referenceAt) }}</span>
          <template v-else><span>上次到店：{{ date(row.lastVisitAt) }}</span><span>项目：{{ row.lastServiceName || '未记录' }} · 美容师：{{ row.lastStaffName || '未记录' }}</span></template>
        </div>
        <div class="ranking-balance"><span>有效剩余 {{ row.remainingUses }} 次 / {{ row.cardCount }} 张卡</span><el-tag v-if="row.pausedCardCount" type="warning" size="small">暂停 {{ row.pausedUses }} 次 / {{ row.pausedCardCount }} 张卡</el-tag></div>
        <div class="ranking-actions">
          <el-button link type="primary" @click="openDetail(row)">查看详情</el-button>
          <el-button size="small" :type="tiers.includes(row.tier) ? 'primary' : 'default'" round @click="outreachRow = row">
            {{ tiers.includes(row.tier) ? 'AI 回访' : '联系偏好' }}
          </el-button>
        </div>
      </article>
    </div>
    <el-pagination v-if="result.total" class="ranking-pagination" layout="prev, pager, next, total" :pager-count="5" :page-size="filters.pageSize" :total="result.total" :current-page="filters.page" @current-change="changePage" />
    <OutreachDrawer v-if="outreachRow" :key="outreachRow.memberId" :row="outreachRow" @close="closeOutreach" />
    <el-dialog v-model="detailVisible" title="会员到店详情" width="min(460px, 95vw)" @closed="detail=null">
      <div v-loading="detailLoading" class="ranking-detail">
        <template v-if="detail"><strong>{{ detail.name || detailRow?.name }}</strong><span>联系电话：{{ detail.phone || '未填写' }}</span><span>有效剩余 {{ detail.remainingUses ?? detailRow?.remainingUses }} 次 / {{ detail.cardCount ?? detailRow?.cardCount }} 张卡</span><span v-if="detailRow?.pausedCardCount">暂停卡单列：{{ detailRow.pausedUses }} 次 / {{ detailRow.pausedCardCount }} 张</span></template>
        <el-alert v-if="detailError" :title="detailError" type="warning" :closable="false" />
      </div>
      <template #footer><el-button @click="detailVisible=false">关闭</el-button></template>
    </el-dialog>
  </el-card>
</template>
<script setup>
import OutreachQueue from './OutreachQueue.vue';
import OutreachDrawer from './OutreachDrawer.vue';
import { onMounted, reactive, ref } from 'vue';
import { getInactivityRanking, getInactivityDetail } from '@/api/package.js';
import { inactivityTiers, inactivityTier } from '@/utils/packageUpgrade.js';
const tiers = ref([]);
const outreachRow = ref(null), outreachQueue = ref(null);
function closeOutreach() {
  outreachRow.value=null;
  outreachQueue.value?.refresh();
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
  try { const response = await getInactivityRanking({ ...filters, search: filters.search.trim() }); if (current === generation) Object.assign(result, response); }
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
.ranking-heading,.ranking-person,.ranking-duration,.ranking-balance{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.ranking-heading{justify-content:space-between}.ranking-hint,.ranking-muted{color:#6b7472;font-size:13px;line-height:1.6}.ranking-hint{margin:0 0 14px}.tier-counts{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:16px}.tier-count{display:grid;text-align:left;gap:8px;border:1px solid transparent;padding:12px;border-radius:8px;cursor:pointer;font:inherit}.tier-count span{font-size:12px}.tier-count strong{font-size:20px}.normal{background:#e7f4eb;color:#27653d}.attention{background:#fff8d5;color:#786000}.followup{background:#fff0de;color:#9b500b}.risk{background:#fce8e8;color:#9c3030}.tier-count.selected{outline:2px solid currentColor;outline-offset:1px}.ranking-filters{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px}.ranking-filters>.el-input{flex:1 1 200px;min-width:0}.ranking-filters>.el-select{width:180px}.ranking-list{min-height:70px}.ranking-row{display:grid;grid-template-columns:minmax(120px,1fr) auto;gap:9px 18px;border-left:4px solid currentColor;border-bottom:1px solid #e7ece9;padding:14px;background:transparent}.ranking-person,.ranking-history,.ranking-balance{color:#33443b}.ranking-person strong{font-size:16px}.ranking-history{display:grid;gap:5px;font-size:13px}.ranking-balance{font-size:13px}.ranking-duration{justify-content:flex-end}.ranking-actions{display:flex;align-items:center;justify-self:end;grid-column:2;flex-wrap:wrap}.ranking-pagination{justify-content:flex-end;margin-top:16px;max-width:100%;overflow-x:auto}.ranking-detail{display:grid;gap:14px;min-height:65px}.el-tag.followup{--el-tag-bg-color:#fff0de;--el-tag-border-color:#efc394;--el-tag-text-color:#9b500b}
@media(max-width:767px){.tier-counts{grid-template-columns:repeat(2,minmax(0,1fr))}.ranking-filters>.el-input{flex-basis:100%}.ranking-filters>.el-select{width:calc(50% - 5px)}.ranking-row{grid-template-columns:minmax(0,1fr);padding:12px}.ranking-duration{justify-content:flex-start}.ranking-actions{grid-column:1}.ranking-pagination{justify-content:flex-start}.ranking-heading{gap:10px}}
</style>
