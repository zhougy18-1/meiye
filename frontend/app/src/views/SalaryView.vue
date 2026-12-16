<template>
  <div class="salary-page">
    <div class="page-head"><div><h2>美容师工资</h2><p>按月查看充值提成与套餐扣次提成明细</p></div><el-date-picker v-model="month" type="month" value-format="YYYY-MM" @change="load" /></div>
    <el-alert title="工资 = 底薪 + 当月充值提成 + 套餐扣次提成；套餐扣次不折算充值金额。" type="info" :closable="false" />
    <el-table v-loading="loading" :data="rows" stripe>
      <el-table-column prop="staffName" label="美容师" min-width="110" />
      <el-table-column prop="position" label="岗位" min-width="90" />
      <el-table-column prop="rechargeTotal" label="当月充值" />
      <el-table-column label="档位/比例"><template #default="{row}">{{ row.tier?.name || '未配置' }} {{ row.tier ? `${(Number(row.tier.commissionRate) * 100).toFixed(1)}%` : '' }}</template></el-table-column>
      <el-table-column prop="tier.baseSalary" label="底薪" />
      <el-table-column prop="rechargeCommission" label="充值提成" />
      <el-table-column prop="packageCommission" label="扣次提成" />
      <el-table-column label="全勤"><template #default="{row}"><el-switch v-if="isAdmin" v-model="row.fullAttendance" @change="toggleAttendance(row)" /><span v-else>{{ row.fullAttendance ? '是' : '否' }}</span></template></el-table-column>
      <el-table-column prop="fullAttendanceBonus" label="全勤奖" />
      <el-table-column prop="totalSalary" label="应发工资" />
      <el-table-column label="扣次明细" min-width="180"><template #default="{row}"><span v-if="!row.packageDetails.length">—</span><span v-for="item in row.packageDetails" :key="item.serviceId" class="detail">{{ item.serviceName }} ×{{ item.count }} ¥{{ item.amount }}</span></template></el-table-column>
    </el-table>
    <el-card v-if="isAdmin" class="config-card">
      <template #header>老板可调整工资规则</template>
      <div class="bonus-row"><span>全勤奖金额（元）</span><el-input-number v-model="fullAttendanceBonus" :min="0" :precision="2" /></div>
      <div class="tier-grid">
        <div v-for="tier in tiers" :key="tier.id" class="tier-card">
          <div class="tier-title">工资档位 {{ tier.sortOrder }}</div>
          <label class="field-label">充值档位</label>
          <el-input v-model="tier.name" class="tier-control" aria-label="充值档位" />
          <div class="tier-fields">
            <div class="tier-field">
              <label class="field-label">基本薪资（元）</label>
              <el-input-number v-model="tier.baseSalary" class="tier-control" :min="0" :precision="2" controls-position="right" />
            </div>
            <div class="tier-field">
              <label class="field-label">提成比例（%）</label>
              <el-input-number :model-value="Number(tier.commissionRate || 0) * 100" class="tier-control" :min="0" :max="100" :step="1" :precision="0" controls-position="right" aria-label="提成比例（百分比）" @update:model-value="value => setCommissionRate(tier, value)" />
            </div>
          </div>
        </div>
      </div>
      <el-table :data="commissions" size="small"><el-table-column prop="service.name" label="项目" /><el-table-column label="每次扣次提成（元）"><template #default="{row}"><el-input-number v-model="row.commissionAmount" :min="0" :precision="2" /></template></el-table-column></el-table>
      <el-button type="primary" @click="saveConfig">保存规则</el-button>
    </el-card>
  </div>
</template>
<script setup>
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { getMonthlySalary, getSalaryConfig, updateSalaryConfig, updateSalaryAttendance } from '@/api/salary';
import { useUserStore } from '@/stores/user';
const user = useUserStore(); const isAdmin = computed(() => user.userRole === 'ADMIN');
const now = new Date(); const month = ref(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`); const rows = ref([]); const tiers = ref([]); const commissions = ref([]); const fullAttendanceBonus = ref(0); const loading = ref(false);
async function load() { loading.value = true; try { const [salary, config] = await Promise.all([getMonthlySalary(month.value), getSalaryConfig()]); rows.value = salary.data || []; tiers.value = config.tiers || []; commissions.value = config.commissions || []; fullAttendanceBonus.value = Number(config.fullAttendanceBonus || 0); } finally { loading.value = false; } }
async function toggleAttendance(row) { await updateSalaryAttendance(row.staffId, { month: month.value, fullAttendance: row.fullAttendance }); ElMessage.success(`${row.staffName} ${row.fullAttendance ? '已标记全勤' : '已取消全勤'}`); await load(); }
function setCommissionRate(tier, value) { tier.commissionRate = Number(value || 0) / 100; }
async function saveConfig() { await updateSalaryConfig({ tiers: tiers.value, commissions: commissions.value, fullAttendanceBonus: fullAttendanceBonus.value }); ElMessage.success('工资规则已保存'); await load(); }
onMounted(load);
</script>
<style scoped>
.salary-page{display:grid;gap:14px}.page-head{display:flex;justify-content:space-between;align-items:center}.page-head h2{margin:0}.page-head p{margin:4px 0;color:#718079}.detail{display:block}.config-card{display:grid;gap:16px}.bonus-row{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.tier-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}.tier-card{min-width:0;padding:16px;border:1px solid var(--el-border-color-light);border-radius:10px;background:var(--el-fill-color-lighter);display:grid;gap:8px}.tier-title{font-weight:600;color:var(--el-text-color-primary);margin-bottom:2px}.field-label{display:block;font-size:13px;line-height:20px;color:var(--el-text-color-regular)}.tier-control{width:100%}.tier-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.tier-field{min-width:0;display:grid;gap:4px}@media(max-width:1100px){.tier-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:700px){.page-head{display:grid;gap:10px}.tier-grid{grid-template-columns:1fr}.tier-fields{grid-template-columns:1fr}.bonus-row{display:grid;justify-content:stretch}.bonus-row .el-input-number{width:100%}}
</style>
