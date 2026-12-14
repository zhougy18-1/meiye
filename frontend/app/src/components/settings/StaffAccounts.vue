<template>
  <div>
    <el-button type="primary" @click="dialog = true">创建员工账号</el-button>
    <el-button @click="openPhone({ id: userStore.userInfo.id, username: '老板', phone: '' })">设置老板手机号</el-button>
    <el-table :data="accounts" v-loading="loading">
      <el-table-column prop="staff.name" label="姓名" />
      <el-table-column prop="username" label="账号" />
      <el-table-column prop="role" label="角色" />
      <el-table-column prop="phone" label="手机号" min-width="130" />
      <el-table-column prop="staff.position" label="岗位" />
      <el-table-column prop="staff.shift" label="班次" />
      <el-table-column label="状态"><template #default="{row}">{{ row.active ? '启用' : '停用' }}</template></el-table-column>
      <el-table-column label="操作" width="210"><template #default="{row}"><el-button link @click="toggle(row)">{{ row.active ? '停用' : '启用' }}</el-button><el-button link @click="openReset(row)">重置密码</el-button><el-button link @click="openPhone(row)">手机号</el-button></template></el-table-column>
    </el-table>
    <el-dialog v-model="dialog" title="创建员工账号" width="min(480px, 95vw)">
      <el-form label-position="top">
        <el-form-item label="员工"><el-select v-model="form.staffId" placeholder="选择在职员工"><el-option v-for="p in staff" :key="p.id" :value="p.id" :label="p.name" /></el-select></el-form-item>
        <el-form-item label="账号"><el-input v-model="form.username" /></el-form-item>
        <el-form-item label="密码"><el-input v-model="form.password" type="password" show-password placeholder="至少 10 位" /></el-form-item>
        <el-form-item label="角色"><el-select v-model="form.role"><el-option label="店长" value="MANAGER" /><el-option label="美容师" value="STYLIST" /><el-option label="收银员" value="CASHIER" /></el-select></el-form-item>
      </el-form>
      <template #footer><el-button @click="dialog=false">取消</el-button><el-button type="primary" :loading="saving" @click="save">创建</el-button></template>
    </el-dialog>
    <el-dialog v-model="resetDialog" title="重置员工密码" width="min(480px, 95vw)">
      <el-form label-position="top"><el-form-item label="老板密码"><el-input v-model="resetForm.ownerPassword" type="password" show-password /></el-form-item><el-form-item label="员工新密码"><el-input v-model="resetForm.newPassword" type="password" show-password /></el-form-item></el-form>
      <template #footer><el-button @click="resetDialog=false">取消</el-button><el-button type="primary" @click="resetPassword">重置</el-button></template>
    </el-dialog>
    <el-dialog v-model="phoneDialog" title="绑定手机号" width="min(480px, 95vw)">
      <el-form label-position="top"><el-form-item label="手机号"><el-input v-model="phoneForm.phone" placeholder="11 位手机号；留空可解绑" /></el-form-item><el-form-item label="老板密码"><el-input v-model="phoneForm.ownerPassword" type="password" show-password /></el-form-item></el-form>
      <template #footer><el-button @click="phoneDialog=false">取消</el-button><el-button type="primary" @click="savePhone">保存</el-button></template>
    </el-dialog>
  </div>
</template>
<script setup>
import { onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import request from '@/api/index.js';
import { getStaffList } from '@/api/staff.js';
import { useUserStore } from '@/stores/user';
const userStore = useUserStore();
const accounts = ref([]), staff = ref([]), loading = ref(false), saving = ref(false), dialog = ref(false);
const form = reactive({ staffId: '', username: '', password: '', role: 'STYLIST' });
const resetDialog = ref(false), resetId = ref('');
const resetForm = reactive({ ownerPassword: '', newPassword: '' });
const phoneDialog = ref(false), phoneForm = reactive({ userId: '', phone: '', ownerPassword: '' });
function openPhone(row) { Object.assign(phoneForm, { userId: row.id, phone: row.phone || '', ownerPassword: '' }); phoneDialog.value = true; }
async function savePhone() {
  if (!phoneForm.ownerPassword || (phoneForm.phone && !/^1[3-9]\d{9}$/.test(phoneForm.phone))) return ElMessage.warning('请填写有效手机号和老板密码');
  await request({ url: '/users/phone-binding', method: 'patch', data: { userId: phoneForm.userId, phone: phoneForm.phone || null, ownerPassword: phoneForm.ownerPassword } });
  phoneForm.ownerPassword = ''; phoneDialog.value = false;
  if (phoneForm.userId === userStore.userInfo.id) { ElMessage.success('已更新，请重新登录'); userStore.clearTokensAndRedirect(); return; }
  await load(); ElMessage.success('手机号已更新');
}
function openReset(row) { resetId.value = row.id; resetForm.ownerPassword = ''; resetForm.newPassword = ''; resetDialog.value = true; }
async function resetPassword() {
  if (!resetForm.ownerPassword || resetForm.newPassword.length < 10) return ElMessage.warning('请输入老板密码及至少 10 位的新密码');
  await request({ url: `/users/staff-accounts/${resetId.value}/password`, method: 'patch', data: { ...resetForm } });
  resetForm.ownerPassword = ''; resetForm.newPassword = ''; resetDialog.value = false; ElMessage.success('密码已重置');
}
async function load() { loading.value = true; try { [accounts.value, staff.value] = await Promise.all([request({ url: '/users/staff-accounts' }), getStaffList({ status: 'ACTIVE' })]); } finally { loading.value = false; } }
async function save() {
  if (!form.staffId || form.username.trim().length < 3 || form.password.length < 10) return ElMessage.warning('请填写员工、账号和至少 10 位密码');
  saving.value = true;
  try { await request({ url: '/users/staff-accounts', method: 'post', data: { ...form, username: form.username.trim() } }); form.password = ''; dialog.value = false; await load(); ElMessage.success('账号已创建'); }
  finally { saving.value = false; }
}
async function toggle(row) { await request({ url: `/users/staff-accounts/${row.id}`, method: 'patch', data: { active: !row.active } }); await load(); }
onMounted(load);
</script>
