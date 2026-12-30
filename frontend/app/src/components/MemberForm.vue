<template>
  <el-dialog 
    v-model="isDialogVisible" 
    :title="isEditMode ? '编辑会员' : '新增会员'" 
    width="min(560px, 95vw)"
    class="member-form-dialog"
    top="5vh"
    :close-on-click-modal="!isSubmitLoading"
    :close-on-press-escape="!isSubmitLoading"
    :show-close="!isSubmitLoading"
    @closed="onDialogClosed"
  >
    <el-form ref="formRef" :model="formData" :rules="formRules" label-width="80px" :disabled="isSubmitLoading">
      <el-form-item label="姓名" prop="name">
        <el-input v-model="formData.name" placeholder="请输入会员姓名" />
      </el-form-item>
      <el-form-item label="手机号" prop="phone">
        <el-input v-model="formData.phone" placeholder="请输入手机号" />
      </el-form-item>

      <section v-if="!isEditMode" class="enrollment-section" aria-label="会员卡等级选择">
        <template v-if="userStore.userRole === 'ADMIN'">
          <div class="enrollment-choice">
            <strong>会员卡类型 / 等级</strong>
            <el-radio-group v-model="issueCard" aria-label="建档方式" @change="resetPayment">
              <el-radio-button :value="false">仅建档</el-radio-button>
              <el-radio-button :value="true">建档并办卡</el-radio-button>
            </el-radio-group>
          </div>
          <p v-if="!issueCard" class="enrollment-hint">仅建档不收款。办卡时可选择在售卡等级。</p>
          <template v-else>
            <el-form-item label="卡等级" prop="cardTypeId">
              <el-select v-model="formData.cardTypeId" placeholder="请选择会员卡类型" :loading="cardOptionsLoading"
                :disabled="cardOptionsLoading || !!cardOptionsError || !cardTypes.length" aria-label="会员卡等级">
                <el-option v-for="type in cardTypes" :key="type.id" :value="type.id" :label="`${type.name} · ${formatCurrency(type.initialPrice)}`" />
              </el-select>
            </el-form-item>
            <div v-if="cardOptionsError" class="enrollment-error" role="alert">
              {{ cardOptionsError }} <el-button link type="primary" @click="loadCardOptions">重新加载</el-button>
            </div>
            <p v-else-if="!cardOptionsLoading && !cardTypes.length" class="enrollment-hint">暂无在售等级。请在「系统设置 → 会员卡类型」配置，或切换到仅建档。</p>
            <template v-if="selectedCardType">
              <dl class="enrollment-summary">
                <div><dt>办卡实收（元）</dt><dd>{{ formatCurrency(selectedCardType.initialPrice) }}</dd></div>
                <div><dt>初始余额（元）</dt><dd>{{ formatCurrency(selectedCardType.initialPrice) }}</dd></div>
                <div><dt>消费折扣</dt><dd>{{ discountLabel(selectedCardType.discountRate) }}</dd></div>
              </dl>
              <el-form-item label="支付方式" prop="paymentMethod">
                <el-select v-model="formData.paymentMethod" placeholder="选择实际收款方式" style="width:100%">
                  <el-option v-for="option in ISSUE_CARD_PAYMENT_OPTIONS" :key="option.value" :label="option.label" :value="option.value" />
                </el-select>
              </el-form-item>
              <div v-if="staffError" class="enrollment-hint" role="alert">
                员工加载失败，可不指定归属。<el-button link type="primary" @click="loadStaff">重试</el-button>
              </div>
              <el-form-item v-else label="归属员工" prop="staffId">
                <el-select v-model="formData.staffId" :loading="staffLoading" placeholder="可不指定业绩归属" clearable style="width:100%">
                  <el-option v-for="staff in enrollmentStaff" :key="staff.id" :label="`${staff.name} (${staff.position})`" :value="staff.id" />
                </el-select>
              </el-form-item>
              <el-form-item prop="paymentConfirmed" label-width="0">
                <el-checkbox v-model="formData.paymentConfirmed">已核对实收 {{ formatCurrency(selectedCardType.initialPrice) }}，确认同时办卡</el-checkbox>
              </el-form-item>
            </template>
          </template>
        </template>
        <p v-else class="enrollment-hint">当前账号可建会员档案，办卡请由老板操作。</p>
      </section>

      <el-form-item label="性别" prop="gender">
         <el-radio-group v-model="formData.gender">
          <el-radio value="MALE">男</el-radio>
          <el-radio value="FEMALE">女</el-radio>
          <el-radio value="UNKNOWN">未知</el-radio>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="生日" prop="birthday">
        <el-date-picker v-model="formData.birthday" type="date" value-format="YYYY-MM-DD" placeholder="选择生日" style="width: 100%;"/>
      </el-form-item>

      <el-form-item label="消费短信">
        <div class="sms-consent-row">
          <el-switch v-model="formData.smsNotificationEnabled" />
          <span>已获顾客同意，结算后发送消费金额和账户余额</span>
        </div>
      </el-form-item>
      
      <el-form-item v-if="isEditMode" label="账户状态" prop="status">
        <el-select 
          v-model="formData.status" 
          placeholder="请选择状态" 
          style="width: 100%;"
          :disabled="formData.status === 'DELETED'"
        >
          <!-- 核心修改：更新下拉框选项文本 -->
          <el-option label="正常" value="ACTIVE" />
          <el-option label="冻结" value="INACTIVE" />
        </el-select>
      </el-form-item>

      <el-form-item label="备注" prop="notes">
        <el-input v-model="formData.notes" type="textarea" placeholder="请输入备注" />
      </el-form-item>
    </el-form>
    <el-alert v-if="submitError" class="member-submit-error" :title="submitError" type="error" :closable="false" show-icon />

    <template #footer>
      <div class="dialog-footer">
        <!-- 左侧危险操作区域 -->
        <div>
          <!-- 常规注销按钮 -->
          <el-popconfirm
            v-if="isEditMode && formData.status !== 'DELETED'"
            title="确定要注销该账户吗？"
            confirm-button-text="确认注销"
            @confirm="handleDelete"
          >
            <template #reference>
              <!-- 核心修改：更新按钮文本 -->
              <el-button type="danger" link :loading="isDeleteLoading">注销账户</el-button>
            </template>
          </el-popconfirm>

          <el-popconfirm v-if="isEditMode && formData.status === 'DELETED' && userStore.userRole === 'ADMIN'" title="恢复后仍需重新核实回访授权。已清除的资料不会恢复，确定吗？" confirm-button-text="确认恢复" @confirm="handleRestore">
            <template #reference><el-button type="success" link :loading="isDeleteLoading">恢复会员</el-button></template>
          </el-popconfirm>
          <!-- 仅老板可清除已注销会员的主档资料，历史业务记录保留 -->
          <el-popconfirm
            v-if="isEditMode && formData.status === 'DELETED' && userStore.userRole === 'ADMIN'"
            width="300"
            title="将清除会员主档个人信息和回访凭证编号，无法撤销。历史收银、预约、审计中可能仍有姓名或电话。拒收和频控保留匹配摘要。确定清除吗？"
            confirm-button-text="确认清除"
            @confirm="handlePurge"
          >
            <template #reference>
              <!-- 核心修改：更新按钮文本 -->
              <el-button type="danger" :loading="isDeleteLoading">清除主档资料</el-button>
            </template>
          </el-popconfirm>
        </div>

        <!-- 右侧常规操作区域 -->
        <div>
          <el-button @click="isDialogVisible = false" :disabled="isSubmitLoading">取消</el-button>
          <el-button type="primary" @click="handleSubmit" :loading="isSubmitLoading" :disabled="formData.status === 'DELETED'">
            {{ isEditMode ? '保存' : issueCard ? '确认建档并办卡' : '仅建档' }}
          </el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref, reactive, computed, watch } from 'vue';
import { addMember, updateMember, deleteMember, purgeMember, restoreMember } from '@/api/member.js';
import { useUserStore } from '@/stores/user.js';
import { ElMessage, ElMessageBox } from 'element-plus';
import { getCardTypeList } from '@/api/cardType.js';
import { getStaffList } from '@/api/staff.js';
import { ISSUE_CARD_PAYMENT_OPTIONS } from '@/constants/payment.js';
import { formatCurrency, toDecimal } from '@/utils/currency.js';

const userStore = useUserStore();
const isDialogVisible = ref(false);
const isSubmitLoading = ref(false);
const isDeleteLoading = ref(false);
const formRef = ref(null);
const cardTypes = ref([]), enrollmentStaff = ref([]), cardOptionsLoading = ref(false), cardOptionsError = ref(''), submitError = ref('');
const issueCard = ref(false);
const staffLoading = ref(false), staffError = ref(false);
let dialogVersion = 0;
const pendingSlot = 'm77-pending-member-enrollment';

const getInitialFormData = () => ({
  id: null, name: '', phone: '', gender: 'UNKNOWN',
  birthday: null, status: 'ACTIVE', notes: '', smsNotificationEnabled: false,
  cardTypeId: '', paymentMethod: '', staffId: null, paymentConfirmed: false,
});

const formData = reactive(getInitialFormData());
const isEditMode = computed(() => !!formData.id);
const selectedCardType = computed(() => cardTypes.value.find(type => type.id === formData.cardTypeId));
watch(() => [formData.cardTypeId, formData.paymentMethod], () => { formData.paymentConfirmed = false; });
const discountLabel = rate => `${toDecimal(rate).times(10).toString()}折`;
function resetPayment() {
  dialogVersion++;
  Object.assign(formData, { cardTypeId: '', paymentMethod: '', staffId: null, paymentConfirmed: false });
  submitError.value = '';
  cardTypes.value = [];
  enrollmentStaff.value = [];
  if (issueCard.value && userStore.userRole === 'ADMIN') {
    loadCardOptions();
    loadStaff();
  }
}
async function loadCardOptions() {
  const version = dialogVersion;
  cardOptionsLoading.value = true;
  cardOptionsError.value = '';
  try {
    const types = await getCardTypeList({ status: 'AVAILABLE' });
    if (version === dialogVersion) cardTypes.value = types.filter(type => type.status === 'AVAILABLE');
  } catch {
    if (version === dialogVersion) cardOptionsError.value = '卡等级加载失败，请重试或切换到仅建档。';
  } finally {
    if (version === dialogVersion) cardOptionsLoading.value = false;
  }
}
async function loadStaff() {
  const version = dialogVersion;
  staffLoading.value = true;
  staffError.value = false;
  try {
    const staff = await getStaffList({ status: 'ACTIVE' });
    if (version === dialogVersion) enrollmentStaff.value = staff.filter(item => item.status === 'ACTIVE' && item.countsCommission);
  } catch {
    if (version === dialogVersion) staffError.value = true;
  } finally {
    if (version === dialogVersion) staffLoading.value = false;
  }
}

const formRules = {
  name: [{ required: true, message: '请输入姓名', trigger: 'blur' }],
  phone: [
    { required: true, message: '请输入手机号', trigger: 'blur' },
    { 
      validator: (rule, value, callback) => {
        if (!value) {
          callback(new Error('请输入手机号'));
        } else if (value === '00000000000') {
          // 允许占位符手机号
          callback();
        } else if (!/^1[3-9]\d{9}$/.test(value)) {
          callback(new Error('手机号格式不正确'));
        } else {
          callback();
        }
      }, 
      trigger: 'blur' 
    }
  ],
  cardTypeId: [{ required: true, message: '请选择会员卡类型', trigger: 'change' }],
  paymentMethod: [{ validator: (_, value, callback) => callback(selectedCardType.value && !value ? new Error('请选择实际收款方式') : undefined), trigger: 'change' }],
  paymentConfirmed: [{ validator: (_, value, callback) => callback(selectedCardType.value && !value ? new Error('请先核对实收金额并勾选确认') : undefined), trigger: 'change' }],
};
const emit = defineEmits(['success']);

const open = (memberData = null) => {
  submitError.value = '';
  if (memberData) {
    Object.assign(formData, getInitialFormData(), {
      id: memberData.id,
      name: memberData.name,
      phone: memberData.phone,
      gender: memberData.gender || 'UNKNOWN',
      birthday: memberData.birthday,
      status: memberData.status || 'ACTIVE',
      notes: memberData.notes || '',
      smsNotificationEnabled: Boolean(memberData.smsNotificationEnabled),
    });
    // 后端返回 ISO UTC 串（生日存为 UTC 零点），截前 10 位还原纯日期；
    // 否则不动生日直接保存时，整串会被后端 schema 的 format: 'date' 拒掉
    formData.birthday = memberData.birthday ? memberData.birthday.slice(0, 10) : null;
  } else {
    Object.assign(formData, getInitialFormData());
  }
  isDialogVisible.value = true;
  issueCard.value = false;
  resetPayment();
};

const onDialogClosed = () => {
  dialogVersion++;
  issueCard.value = false;
  Object.assign(formData, getInitialFormData());
  if (formRef.value) formRef.value.clearValidate();
};

// Persist only a payload digest and a request key. Retrying the same request
// after a network failure reuses the key without storing customer information.
async function enrollmentPayload(payload) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payload)));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  let pending;
  try { pending = JSON.parse(sessionStorage.getItem(pendingSlot) || 'null'); } catch { pending = null; }
  if (pending && pending.hash !== hash) {
    await ElMessageBox.confirm('上次办卡结果尚未确认。请先核对会员及收款记录，确认没有重复，再提交不同资料。', '请先核对办卡结果', { confirmButtonText: '已核对，继续', cancelButtonText: '返回核对', type: 'warning' });
    pending = null;
  }
  if (!pending) pending = { key: crypto.randomUUID(), hash };
  sessionStorage.setItem(pendingSlot, JSON.stringify(pending));
  return { ...payload, requestKey: pending.key };
}

const handleSubmit = async () => {
  if (formData.status === 'DELETED' || isSubmitLoading.value) return;
  isSubmitLoading.value = true;
  submitError.value = '';
  try {
    if (!await formRef.value.validate().catch(() => false)) return;
    const payload = {
      name: formData.name,
      phone: formData.phone,
      gender: formData.gender,
      birthday: formData.birthday,
      notes: formData.notes || null,
      smsNotificationEnabled: formData.smsNotificationEnabled,
      ...(isEditMode.value ? { status: formData.status } : {}),
    };
    if (!isEditMode.value && issueCard.value) {
      if (userStore.userRole !== 'ADMIN' || !selectedCardType.value || cardOptionsError.value || !formData.paymentConfirmed || !formData.paymentMethod) throw new Error('请重新加载并选择会员卡等级');
      Object.assign(payload, { cardTypeId: formData.cardTypeId, quotedPrice: toDecimal(selectedCardType.value.initialPrice).toFixed(2), paymentMethod: formData.paymentMethod, staffId: formData.staffId || null });
    } else if (!isEditMode.value && sessionStorage.getItem(pendingSlot)) {
      await ElMessageBox.confirm('上次办卡结果尚未确认。请先核对会员及收款记录，确认后再仅建档，避免重复建立会员。', '请先核对办卡结果', { confirmButtonText: '已核对，继续仅建档', cancelButtonText: '返回核对', type: 'warning' });
      sessionStorage.removeItem(pendingSlot);
    }
    const apiCall = isEditMode.value
      ? updateMember(formData.id, payload)
      : addMember(issueCard.value ? await enrollmentPayload(payload) : payload);
    await apiCall;
    if (!isEditMode.value && formData.cardTypeId) sessionStorage.removeItem(pendingSlot);
    ElMessage.success(formData.cardTypeId && !isEditMode.value ? '会员建档及办卡成功' : `${isEditMode.value ? '更新' : '新增'}会员成功`);
    isDialogVisible.value = false;
    emit('success');
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
    submitError.value = error.response?.data?.message || error.message || '提交失败，请核对后重试；办卡重试会复用原请求编号。';
  } finally {
    isSubmitLoading.value = false;
  }
};

// 处理逻辑删除（注销账户）
const handleDelete = async () => {
  if (!isEditMode.value) return;
  isDeleteLoading.value = true;
  try {
    await deleteMember(formData.id);
    // 核心修改：更新成功提示
    ElMessage.success('账户注销成功');
    isDialogVisible.value = false;
    emit('success');
  } finally {
    isDeleteLoading.value = false;
  }
};

// 主档清除，保留业务历史
const handlePurge = async () => {
  if (!isEditMode.value) return;
  isDeleteLoading.value = true;
  try {
    await purgeMember(formData.id);
    ElMessage.warning('主档个人资料已清除，历史业务和拒收匹配记录仍保留。');
    isDialogVisible.value = false;
    emit('success');
  } finally {
    isDeleteLoading.value = false;
  }
};

const handleRestore = async () => {
  if (!isEditMode.value) return;
  isDeleteLoading.value = true;
  try { await restoreMember(formData.id); ElMessage.success('会员已恢复'); isDialogVisible.value = false; emit('success'); }
  finally { isDeleteLoading.value = false; }
};

defineExpose({ open });
</script>

<style scoped>
.dialog-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.sms-consent-row { display: flex; align-items: center; gap: 10px; color: #606266; line-height: 1.5; }
.enrollment-section { margin: 4px 0 18px; padding: 16px 12px 0; border: 1px solid var(--brand-border); border-radius: 12px; background: var(--brand-canvas); }
.enrollment-choice { display: flex; gap: 10px; justify-content: space-between; align-items: center; flex-wrap: wrap; margin-bottom: 14px; color: var(--brand-ink); }
.enrollment-section :deep(.el-form-item__label) { width: 72px !important; }
.enrollment-section :deep(.el-radio-group) { flex-wrap: nowrap; }
.enrollment-section :deep(.el-radio-button__inner) { padding: 10px 14px; }
.dialog-footer > div:empty { display: none; }
.dialog-footer > div:last-child { margin-left: auto; }
.dialog-footer { flex-wrap: wrap; gap: 10px; }
.enrollment-hint { margin: 0 0 14px; color: #606266; font-size: 12px; line-height: 1.6; }
.enrollment-summary { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; padding: 12px; margin: 0 0 16px; background: white; border-radius: 8px; }
.enrollment-summary dt { color: #606266; font-size: 12px; }
.enrollment-summary dd { margin: 6px 0 0; font-weight: 600; overflow-wrap: anywhere; }
.enrollment-error { color: #b42318; font-size: 13px; margin-bottom: 14px; }
.enrollment-section :deep(.el-checkbox) { height: auto; min-height: 44px; white-space: normal; }
.enrollment-section :deep(.el-checkbox__label) { white-space: normal; line-height: 1.6; }
.member-submit-error { margin-bottom: 16px; }
.member-form-dialog .dialog-footer { gap: 12px; flex-wrap: wrap; }
@media (max-width: 767px) {
  .enrollment-section { padding: 12px 10px 0; }

  :deep(.el-form-item__label) { width: 68px !important; }
  .enrollment-section :deep(.el-form-item .el-form-item__label) { width: 68px !important; }
  .enrollment-section :deep(.el-select__wrapper) { padding-inline: 8px; }
  .enrollment-choice :deep(.el-radio-group) { width: 100%; }
  .enrollment-choice :deep(.el-radio-button) { flex: 1; }
  .enrollment-choice :deep(.el-radio-button__inner) { width: 100%; padding: 13px 4px; }
  .enrollment-summary { grid-template-columns: 1fr; }
  .enrollment-summary > div { display: flex; justify-content: space-between; gap: 8px; }
  .enrollment-summary dd { margin: 0; }
  .enrollment-section :deep(.el-select__wrapper), .dialog-footer :deep(.el-button) { min-height: 44px; }
  .sms-consent-row { align-items: flex-start; }
  .dialog-footer :deep(.el-button) { padding-inline: 10px; }
  .dialog-footer :deep(.el-button + .el-button) { margin-left: 6px; }
  :deep(.el-radio) { margin-right: 12px; }
  :deep(.el-radio:last-child) { margin-right: 0; }
}

@media (max-width: 360px) {
  .enrollment-section :deep(.el-form-item) { display: block; }
  .enrollment-section :deep(.el-form-item .el-form-item__label) { width: auto !important; height: 24px; line-height: 20px; }
  .enrollment-section :deep(.el-form-item__content) { margin-left: 0 !important; }
  .enrollment-section :deep(.el-form-item__error) { font-size: 11px; }
  .enrollment-summary { padding: 8px; }
}

</style>
<style>
@media (max-width: 767px) {
  .member-form-dialog .el-dialog__body { padding: 4px 0 !important; }
}
</style>
