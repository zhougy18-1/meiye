<template>
  <el-dialog v-model="visible" title="调整预约" width="min(540px, 95vw)" :close-on-click-modal="!saving" :close-on-press-escape="!saving" :show-close="!saving" @closed="reset">
    <div class="reschedule-summary">
      <strong>{{ appointment?.customerName }}</strong>
      <span>{{ appointment?.services?.map(service => service.name).join('、') }}</span>
      <small>调整日期、时间或美容师，客户与项目保持原预约内容。</small>
    </div>
    <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" show-icon class="reschedule-error" />
    <el-form ref="formRef" :model="form" :rules="rules" label-position="top" :disabled="saving" class="reschedule-form" @submit.prevent="submit">
      <el-form-item label="预约日期" prop="date">
        <el-input v-model="form.date" type="date" aria-label="预约日期" />
      </el-form-item>
      <div class="time-fields">
        <el-form-item label="开始时间" prop="start">
          <el-input v-model="form.start" type="time" step="60" aria-label="开始时间" />
        </el-form-item>
        <el-form-item label="结束时间" prop="end">
          <el-input v-model="form.end" type="time" step="60" aria-label="结束时间" />
        </el-form-item>
      </div>
      <el-form-item label="美容师" prop="staffId">
        <el-select v-model="form.staffId" placeholder="选择美容师" style="width:100%" :loading="loadingStaff">
          <el-option v-for="staff in staffOptions" :key="staff.id" :label="`${staff.name} · ${staff.position || '美容师'}`" :value="staff.id" />
          <el-option label="未指定美容师" value="unassigned" />
        </el-select>
      </el-form-item>
      <p class="schedule-note">保存时会再次检查美容师和原床位是否冲突。未指定美容师的预约显示在日历最后一列。</p>
    </el-form>
    <template #footer>
      <div class="reschedule-footer">
        <el-button :disabled="saving" @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="loadingStaff || !!staffLoadError" @click="submit">保存调整</el-button>
      </div>
    </template>
  </el-dialog>
</template>
<script setup>
import { reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { getStaffList } from '@/api/staff.js';
import { updateAppointmentSchedule } from '@/api/appointment.js';

const visible = ref(false), saving = ref(false), loadingStaff = ref(false), staffLoadError = ref(false);
const appointment = ref(null), staffOptions = ref([]), formRef = ref(null), errorMessage = ref('');
const form = reactive({ date: '', start: '', end: '', staffId: 'unassigned' });
const rules = Object.fromEntries(['date', 'start', 'end', 'staffId'].map(key => [key, [{ required: true, message: '请选择完整的预约日期、起止时间和美容师安排', trigger: 'change' }]]));
const emit = defineEmits(['success']);
const localParts = value => {
  const local = new Date(new Date(value).getTime() + 8 * 3600000).toISOString();
  return { date: local.slice(0, 10), time: local.slice(11, 16) };
};
async function open(item) {
  appointment.value = item;
  const start = localParts(item.appointmentTime);
  const end = localParts(item.endTime || new Date(new Date(item.appointmentTime).getTime() + 3600000));
  Object.assign(form, { date: start.date, start: start.time, end: end.time, staffId: item.assignedStaffId || 'unassigned' });
  errorMessage.value = ''; staffLoadError.value = false; visible.value = true; loadingStaff.value = true;
  try { staffOptions.value = (await getStaffList({ status: 'ACTIVE' })).filter(staff => staff.canPerformService); }
  catch { staffLoadError.value = true; errorMessage.value = '美容师列表加载失败，请关闭后重试'; }
  finally { loadingStaff.value = false; }
}
async function submit() {
  if (saving.value || loadingStaff.value || staffLoadError.value) return;
  if (!await formRef.value.validate().catch(() => false)) return;
  const start = new Date(`${form.date}T${form.start}:00+08:00`), end = new Date(`${form.date}T${form.end}:00+08:00`);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) {
    errorMessage.value = '结束时间必须晚于开始时间'; return;
  }
  saving.value = true; errorMessage.value = '';
  try {
    const original = appointment.value;
    const updated = await updateAppointmentSchedule(original.id, {
      appointmentTime: start.toISOString(), endTime: end.toISOString(), assignedStaffId: form.staffId === 'unassigned' ? null : form.staffId,
      expectedSchedule: { appointmentTime: original.appointmentTime, endTime: original.endTime || null, assignedStaffId: original.assignedStaffId || null, status: original.status },
    });
    ElMessage.success('预约已调整'); visible.value = false; emit('success', updated);
  } catch (error) { errorMessage.value = error.response?.data?.message || '保存失败，请稍后重试；当前填写内容已保留'; }
  finally { saving.value = false; }
}
function reset() { if (visible.value) return; formRef.value?.clearValidate(); appointment.value = null; errorMessage.value = ''; }
defineExpose({ open });
</script>
<style scoped>
.reschedule-summary{display:grid;gap:6px;padding:12px 14px;background:#f3f7f5;border-radius:10px;margin-bottom:16px;overflow-wrap:anywhere}
.reschedule-summary strong{font-size:17px}.reschedule-summary small,.schedule-note{color:#65716d;line-height:1.6}
.time-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.reschedule-error{margin-bottom:16px}
.reschedule-form :deep(.el-form-item__label){font-weight:500}.reschedule-footer{display:flex;gap:10px;justify-content:flex-end}
@media(max-width:767px){.reschedule-form :deep(.el-input__wrapper),.reschedule-form :deep(.el-select__wrapper){min-height:44px}.reschedule-footer .el-button{min-height:44px;margin:0}.time-fields{gap:8px}}
</style>
