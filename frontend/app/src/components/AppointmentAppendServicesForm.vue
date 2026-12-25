<template>
  <el-dialog v-model="visible" title="追加项目" width="min(560px, 95vw)" :close-on-click-modal="!saving" :close-on-press-escape="!saving" :show-close="!saving" @closed="reset">
    <section class="append-summary" aria-label="原预约信息">
      <strong>{{ appointment?.customerName }}</strong>
      <span>美容师：{{ appointment?.staff?.name || '未指定美容师' }}</span>
      <span>原预约项目：{{ appointment?.services?.map(service => service.name).join('、') }}</span>
      <small>在原预约继续服务，原有项目、开始时间与美容师保持不变。</small>
    </section>
    <el-alert v-if="errorMessage" ref="errorRef" class="append-error" :title="errorMessage" type="error" :closable="false" show-icon tabindex="-1" />
    <el-form ref="formRef" :model="form" :rules="rules" label-position="top" :disabled="saving" class="append-form" @submit.prevent="submit">
      <el-form-item label="追加项目" prop="serviceIds">
        <el-select v-model="form.serviceIds" multiple filterable placeholder="选择本次新增加的项目" :loading="loadingServices" :disabled="loadingServices || loadFailed" style="width:100%" aria-label="追加项目">
          <el-option v-for="service in availableServices" :key="service.id" :label="service.name" :value="service.id" />
        </el-select>
        <small class="append-hint">原预约已有项目不会重复追加，也不会删除。</small>
      </el-form-item>
      <div v-if="loadFailed" class="append-load-error" role="alert">
        项目列表加载失败，请重试。
        <el-button link type="primary" @click="loadServices">重新加载项目</el-button>
      </div>
      <p v-else-if="!loadingServices && !availableServices.length" class="append-hint">暂无可追加的在售项目。</p>
      <el-form-item label="预计增加时长（分钟）" prop="additionalMinutes">
        <el-input-number v-model="form.additionalMinutes" :min="1" :max="1440" :precision="0" controls-position="right" placeholder="填写实际预计增加分钟数" style="width:100%" aria-label="预计增加时长（分钟）" />
      </el-form-item>
      <dl class="append-duration" aria-live="polite">
        <div><dt>原结束时间</dt><dd>{{ originalEnd ? showDateTime(originalEnd) : '—' }}</dd></div>
        <div><dt>追加后结束</dt><dd>{{ proposedEnd ? showDateTime(proposedEnd) : '请填写增加时长' }}</dd></div>
        <div><dt>预计总时长</dt><dd>{{ proposedEnd ? `${totalMinutes} 分钟` : '—' }}</dd></div>
      </dl>
      <p v-if="appointment && !appointment.endTime" class="append-hint">历史预约未记录结束时间，按原有一小时兼容计算；本次保存会补齐结束时间。</p>
      <p class="append-hint">保存时会重新检查美容师时段。项目追加不会立即扣费或扣次，服务完成后按全部项目逐项结算。</p>
    </el-form>
    <template #footer>
      <div class="append-footer">
        <el-button :disabled="saving" @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="loadingServices || loadFailed || !availableServices.length" @click="submit">保存追加</el-button>
      </div>
    </template>
  </el-dialog>
</template>
<script setup>
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { getServiceList } from '@/api/service.js';
import { appendAppointmentServices } from '@/api/appointment.js';

const visible = ref(false), saving = ref(false), loadingServices = ref(false), loadFailed = ref(false);
const appointment = ref(null), services = ref([]), formRef = ref(null), errorRef = ref(null), errorMessage = ref('');
const form = reactive({ serviceIds: [], additionalMinutes: null });
watch(() => [form.serviceIds, form.additionalMinutes], () => { errorMessage.value = ''; }, { deep: true });
const emit = defineEmits(['success']);
let loadGeneration = 0;
const availableServices = computed(() => services.value.filter(service => service.status === 'AVAILABLE' && !appointment.value?.services.some(existing => existing.id === service.id)));
const originalEnd = computed(() => appointment.value ? new Date(appointment.value.endTime || new Date(new Date(appointment.value.appointmentTime).getTime() + 3600000)) : null);
const validMinutes = computed(() => Number.isInteger(form.additionalMinutes) && form.additionalMinutes > 0 && form.additionalMinutes <= 1440);
const proposedEnd = computed(() => originalEnd.value && validMinutes.value ? new Date(originalEnd.value.getTime() + form.additionalMinutes * 60000) : null);
const totalMinutes = computed(() => proposedEnd.value ? Math.round((proposedEnd.value.getTime() - new Date(appointment.value.appointmentTime).getTime()) / 60000) : null);
const showDateTime = value => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(value);
const shopDay = value => new Date(new Date(value).getTime() + 8 * 3600000).toISOString().slice(0, 10);
const rules = {
  serviceIds: [{ type: 'array', required: true, min: 1, message: '请选择至少一个新项目', trigger: 'change' }],
  additionalMinutes: [{ validator: (_, value, callback) => callback(Number.isInteger(value) && value >= 1 && value <= 1440 ? undefined : new Error('请填写1至1440之间的整数分钟数')), trigger: 'change' }],
};
async function loadServices() {
  const generation = ++loadGeneration;
  loadingServices.value = true; loadFailed.value = false;
  try {
    const result = await getServiceList({ status: 'AVAILABLE' });
    if (generation === loadGeneration) services.value = result;
  } catch { if (generation === loadGeneration) loadFailed.value = true; }
  finally { if (generation === loadGeneration) loadingServices.value = false; }
}
function open(item) {
  appointment.value = item;
  Object.assign(form, { serviceIds: [], additionalMinutes: null });
  errorMessage.value = ''; services.value = []; visible.value = true; loadServices();
}
async function showError(message) {
  errorMessage.value = message; await nextTick(); errorRef.value?.$el?.focus({ preventScroll: true });
}
async function submit() {
  if (saving.value || loadingServices.value || loadFailed.value) return;
  if (!await formRef.value.validate().catch(() => false)) return;
  if (shopDay(proposedEnd.value) !== shopDay(appointment.value.appointmentTime)) {
    await showError('追加后的结束时间须在原预约当天，请核对增加时长'); return;
  }
  saving.value = true; errorMessage.value = '';
  try {
    const original = appointment.value;
    const updated = await appendAppointmentServices(original.id, {
      serviceIds: [...form.serviceIds], additionalMinutes: form.additionalMinutes,
      expectedAppointment: { appointmentTime: original.appointmentTime, endTime: original.endTime || null, assignedStaffId: original.assignedStaffId || null, status: original.status, serviceIds: original.services.map(service => service.id) },
    });
    ElMessage.success('项目已追加，预约结束时间已更新'); visible.value = false; emit('success', updated);
  } catch (error) { await showError(error.response?.data?.message || '保存失败，请稍后重试；当前填写内容已保留'); }
  finally { saving.value = false; }
}
function reset() {
  if (visible.value) return;
  loadGeneration++; loadingServices.value = false; appointment.value = null; formRef.value?.clearValidate(); errorMessage.value = '';
}
defineExpose({ open });
</script>
<style scoped>
.append-summary{display:grid;gap:7px;background:#f3f7f5;border-radius:10px;padding:14px;margin-bottom:18px;line-height:1.5;overflow-wrap:anywhere}
.append-summary strong{font-size:17px}.append-summary small,.append-hint{font-size:12px;color:#65716d;line-height:1.65}.append-hint{display:block;margin:8px 0 12px}.append-error{margin-bottom:16px}.append-load-error{color:#b42318;margin-bottom:14px;line-height:1.6}
.append-duration{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;background:#f7faf8;border:1px solid #e1e9e5;border-radius:9px;margin:12px 0;padding:13px}
.append-duration dt{font-size:12px;color:#65716d}.append-duration dd{margin:7px 0 0;font-weight:600;line-height:1.5;overflow-wrap:anywhere}.append-footer{display:flex;justify-content:flex-end;gap:10px}.append-footer .el-button+.el-button{margin:0}
@media(max-width:767px){.append-form :deep(.el-input__wrapper),.append-form :deep(.el-select__wrapper){min-height:44px}.append-duration{grid-template-columns:1fr}.append-duration>div{display:flex;justify-content:space-between;gap:12px}.append-duration dd{margin:0}.append-footer .el-button{min-height:44px}.append-load-error .el-button{min-height:44px}}
</style>
