<template>
  <div class="page-content">
    <h2>我的服务记录</h2>
    <el-date-picker v-model="date" type="date" value-format="YYYY-MM-DD" placeholder="选择日期" clearable @change="load" />
    <el-table class="records-table" :data="records" v-loading="loading">
      <el-table-column label="时间" min-width="160"><template #default="{row}">{{ new Date(row.usedAt).toLocaleString('zh-CN') }}</template></el-table-column>
      <el-table-column label="客户" min-width="100"><template #default="{row}">{{ row.holding.member?.name }}</template></el-table-column>
      <el-table-column label="项目" min-width="120"><template #default="{row}">{{ row.holding.serviceNameSnapshot || row.holding.plan?.service?.name || row.holding.planName }}</template></el-table-column>
      <el-table-column label="本次扣次"><template #default="{row}">{{ row.quantity ?? 1 }} 次</template></el-table-column>
      <el-table-column prop="remainingAfter" label="剩余次数" />
      <el-table-column label="状态"><template #default="{row}">{{ row.reversedAt ? '已撤销' : '有效' }}</template></el-table-column>
    </el-table>
    <div class="record-list" v-loading="loading">
      <el-empty v-if="!records.length" description="暂无服务记录" />
      <article v-for="row in records" :key="row.id">
        <strong>{{ row.holding.member?.name }}</strong> · {{ row.reversedAt ? '已撤销' : '有效' }}
        <div>{{ row.holding.serviceNameSnapshot || row.holding.plan?.service?.name || row.holding.planName }}</div>
        <div>{{ new Date(row.usedAt).toLocaleString('zh-CN') }} · 本次扣 {{ row.quantity ?? 1 }} 次 · 剩余 {{ row.remainingAfter ?? '—' }} 次</div>
      </article>
    </div>
  </div>
</template>
<script setup>
import { onMounted, ref } from 'vue';
import { getServiceRecords } from '@/api/package.js';
const date = ref(''), records = ref([]), loading = ref(false);
async function load() { loading.value = true; try { records.value = await getServiceRecords(date.value ? { date: date.value } : {}); } finally { loading.value = false; } }
onMounted(load);
</script>
<style scoped>
.record-list { display: none; }
.record-list article { display: grid; gap: 8px; padding: 14px 0; border-bottom: 1px solid #e4e7ed; }
@media (max-width: 767px) { .records-table { display: none; } .record-list { display: block; } }
</style>
