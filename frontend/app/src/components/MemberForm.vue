<template>
  <el-dialog 
    v-model="isDialogVisible" 
    :title="isEditMode ? '编辑会员' : '新增会员'" 
    width="500px" 
    @closed="onDialogClosed"
  >
    <el-form ref="formRef" :model="formData" :rules="formRules" label-width="80px">
      <el-form-item label="姓名" prop="name">
        <el-input v-model="formData.name" placeholder="请输入会员姓名" />
      </el-form-item>
      <el-form-item label="手机号" prop="phone">
        <el-input v-model="formData.phone" placeholder="请输入手机号" />
      </el-form-item>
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

          <el-popconfirm v-if="isEditMode && formData.status === 'DELETED' && userStore.userRole === 'ADMIN'" title="恢复后会员可重新使用；已清除的个人信息不会恢复，确定吗？" confirm-button-text="确认恢复" @confirm="handleRestore">
            <template #reference><el-button type="success" link :loading="isDeleteLoading">恢复会员</el-button></template>
          </el-popconfirm>
          <!-- 仅当会员已注销且当前用户是ADMIN时，才显示“彻底删除”按钮 -->
          <el-popconfirm
            v-if="isEditMode && formData.status === 'DELETED' && userStore.userRole === 'ADMIN'"
            title="警告：此操作将永久删除该会员的所有数据且不可恢复！确定吗？"
            confirm-button-text="我确定，彻底删除"
            @confirm="handlePurge"
          >
            <template #reference>
              <!-- 核心修改：更新按钮文本 -->
              <el-button type="danger" :loading="isDeleteLoading">彻底删除</el-button>
            </template>
          </el-popconfirm>
        </div>

        <!-- 右侧常规操作区域 -->
        <div>
          <el-button @click="isDialogVisible = false">取消</el-button>
          <el-button type="primary" @click="handleSubmit" :loading="isSubmitLoading" :disabled="formData.status === 'DELETED'">确定</el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref, reactive, computed } from 'vue';
import { addMember, updateMember, deleteMember, purgeMember, restoreMember } from '@/api/member.js';
import { useUserStore } from '@/stores/user.js';
import { ElMessage } from 'element-plus';

const userStore = useUserStore();
const isDialogVisible = ref(false);
const isSubmitLoading = ref(false);
const isDeleteLoading = ref(false);
const formRef = ref(null);

const getInitialFormData = () => ({
  id: null, name: '', phone: '', gender: 'UNKNOWN',
  birthday: null, status: 'ACTIVE', notes: '', smsNotificationEnabled: false
});

const formData = reactive(getInitialFormData());
const isEditMode = computed(() => !!formData.id);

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
  ]
};
const emit = defineEmits(['success']);

const open = (memberData = null) => {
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
};

const onDialogClosed = () => {
  Object.assign(formData, getInitialFormData());
  if (formRef.value) formRef.value.clearValidate();
};

const handleSubmit = async () => {
  if (formData.status === 'DELETED') return;
  await formRef.value.validate(async (valid) => {
    if (!valid) return;
    isSubmitLoading.value = true;
    try {
      const payload = {
        name: formData.name,
        phone: formData.phone,
        gender: formData.gender,
        birthday: formData.birthday,
        notes: formData.notes || null,
        smsNotificationEnabled: formData.smsNotificationEnabled,
        ...(isEditMode.value ? { status: formData.status } : {}),
      };
      const apiCall = isEditMode.value 
        ? updateMember(formData.id, payload)
        : addMember(payload);
      await apiCall;
      ElMessage.success(`${isEditMode.value ? '更新' : '新增'}会员成功`);
      isDialogVisible.value = false;
      emit('success');
    } finally {
      isSubmitLoading.value = false;
    }
  });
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

// 处理物理删除（彻底删除）
const handlePurge = async () => {
  if (!isEditMode.value) return;
  isDeleteLoading.value = true;
  try {
    await purgeMember(formData.id);
    // 核心修改：更新成功提示
    ElMessage.warning('会员数据已彻底删除');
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

:global(.el-dialog) {
  @media (max-width: 767px) {
    width: 90% !important;
  }
}
</style>
