<template>
  <div class="appointment-page">
    <header class="calendar-heading">
      <div><h2>预约日历</h2><p>按美容师查看当天安排</p></div>
      <el-button v-if="canEdit" type="primary" @click="openCreate()">新增预约</el-button>
    </header>
    <nav ref="weekStripRef" class="week-strip" aria-label="选择预约日期">
      <button class="week-nav" aria-label="上一周" @click="moveWeek(-7)">‹</button>
      <button v-for="day in weekDays" :key="day.key" :class="['day-button', { selected: day.key === selectedDate, today: day.key === today }]" @click="selectDate(day.key)">
        <span>{{ day.weekday }}</span><strong>{{ day.day }}</strong><small>{{ day.key === today ? '今天' : day.month }}</small>
      </button>
      <button class="week-nav" aria-label="下一周" @click="moveWeek(7)">›</button>
      <button class="today-button" @click="selectDate(today)">今天</button>
    </nav>
    <section class="status-strip" aria-label="预约状态筛选">
      <div class="status-options">
        <button :class="{ active: !statusFilter }" @click="statusFilter = ''">全部 <strong>{{ appointments.length }}</strong></button>
        <button v-for="item in statusOptions" :key="item.code" :class="{ active: statusFilter === item.code }" @click="statusFilter = statusFilter === item.code ? '' : item.code">
          <i :class="`dot ${item.color}`"></i>{{ item.label }} <strong>{{ statusCounts[item.code] || 0 }}</strong>
        </button>
      </div>
      <span class="status-scroll-hint" aria-hidden="true">左右滑动 ›</span>
    </section>
    <div v-if="loading" class="loading-note">正在加载预约…</div>
    <button v-if="canEdit" class="floating-add" aria-label="新增预约" @click="openCreate()">＋</button>
    <div class="calendar-scroll" role="region" aria-label="美容师预约时间表" tabindex="0">
      <div class="calendar-grid" :style="{ '--columns': columns.length }">
        <div class="time-heading">时间</div>
        <div v-for="column in columns" :key="column.id" class="staff-heading">
          <strong>{{ column.name }}</strong><span>{{ column.position || '待分配' }} · {{ column.shift || '班次未设置' }}</span>
        </div>
        <div class="time-axis">
          <div v-for="hour in hours" :key="hour" class="hour-label">{{ String(hour).padStart(2, '0') }}:00</div>
        </div>
        <div v-for="column in columns" :key="`body-${column.id}`" class="staff-column">
          <div v-for="hour in hours" :key="hour" class="hour-line"></div>
          <button v-for="item in itemsFor(column.id)" :key="item.id" :class="['booking-card', statusClass(item.status)]" :style="cardStyle(item)" @click="selected = item">
            <strong>{{ item.customerName }} <small>{{ maskedPhone(item.customerPhone) }}</small></strong>
            <span>{{ showTime(item.appointmentTime) }}–{{ item.endTime ? showTime(item.endTime) : '结束时间未标注' }} · {{ item.services.map(service => service.name).join('、') }}</span><em v-if="item.packageHoldingId">套餐卡</em>
          </button>
        </div>
      </div>
    </div>
    <p class="calendar-hint">左右滑动查看其他美容师。历史预约未记录结束时间，按一小时兼容显示。</p>
    <AppointmentForm v-if="canEdit" ref="formComponent" @success="load" />
    <AppointmentRescheduleForm v-if="canEdit" ref="rescheduleForm" @success="onRescheduled" />
    <AppointmentAppendServicesForm v-if="canEdit" ref="appendForm" @success="onServicesAppended" />
    <el-dialog v-model="detailVisible" title="预约详情" width="min(520px, 95vw)">
      <template v-if="selected">
        <div class="details"><strong>{{ selected.customerName }}</strong><span>{{ selected.customerPhone || '未填写电话' }}</span>
          <span>{{ selectedDate }} {{ showTime(selected.appointmentTime) }}–{{ selected.endTime ? showTime(selected.endTime) : '结束时间未标注' }}</span>
          <span>{{ selected.services.map(service => service.name).join('、') }}</span>
          <span>美容师：{{ selected.staff?.name || '未指定' }}</span><span>状态：{{ labelFor(selected.status) }}</span>
          <span>新老客：{{ CUSTOMER_TYPE_LABELS[selected.customerType] || UNLABELLED_TEXT }}</span>
          <span>来源：{{ SOURCE_CHANNEL_LABELS[selected.sourceChannel] || UNLABELLED_TEXT }}</span>
          <span>床位：{{ selected.bedId || UNLABELLED_TEXT }}</span>
          <el-tag v-if="selected.packageHoldingId">套餐卡</el-tag><span v-if="selected.notes">备注：{{ selected.notes }}</span>
        </div>
        <section v-if="settlementReady(selected)" class="appointment-settlement" aria-label="预约项目结算状态">
          <h3>项目结算</h3>
          <div v-for="service in selected.services" :key="service.id" class="settlement-service">
            <span>{{ service.name }}</span>
            <el-tag :type="selected.settlement.settledServiceIds.includes(service.id) ? 'success' : 'warning'" size="small">{{ selected.settlement.packageServiceIds.includes(service.id) ? '套餐已扣次' : selected.settlement.settledServiceIds.includes(service.id) ? '已结算' : '待结算' }}</el-tag>
          </div>
        </section>
        <template v-if="canEdit && selected.status === 'COMPLETED'">
          <p v-if="!settlementReady(selected)" class="settlement-error" role="alert">结算状态尚未加载，请刷新后重试，避免重复收款或漏收。</p>
          <p v-if="settlementError" class="settlement-error" role="alert">{{ settlementError }}</p>
          <el-form v-if="settlementReady(selected) && selected.memberId && pendingServiceIds(selected).length" label-position="top" class="appointment-package-form">
            <el-form-item label="对待结算项目使用套餐">
              <el-select v-model="chosenHolding" placeholder="选择本次使用的套餐" style="width:100%" :loading="loadingHoldings" :disabled="redeeming || loadingHoldings" clearable aria-label="对待结算项目使用套餐">
                <el-option v-for="holding in matchingHoldings" :key="holding.id" :value="holding.id" :label="`${holding.planName} · ${holding.serviceNameSnapshot || holding.plan?.service?.name || '对应项目'}（剩余 ${holding.remainingUses} 次）`" />
              </el-select>
            </el-form-item>
            <small>每次只扣所选套餐对应的一个项目，其余项目继续等待收银或扣次。</small>
          </el-form>
        </template>
        <div v-if="canEdit" class="detail-actions">
          <el-button v-if="canAppend(selected)" @click="openAppend">追加项目</el-button>
          <el-button v-if="canReschedule(selected)" @click="openReschedule">调整预约</el-button>
          <el-button v-if="nextState(selected.status)" type="primary" @click="advance">{{ nextState(selected.status).label }}</el-button>
          <el-button v-if="canExpire(selected.status)" @click="expire">标记失效</el-button>
          <el-button v-if="selected.status === 'EXPIRED'" type="danger" :loading="deleting" @click="removeExpired">删除预约</el-button>
          <el-button v-if="selected.status === 'COMPLETED' && chosenHolding && settlementReady(selected)" type="success" :loading="redeeming" :disabled="loadingHoldings" @click="redeemAppointment">套餐扣次</el-button>
          <el-button v-if="selected.status === 'COMPLETED' && !selected.transactionId && settlementReady(selected) && pendingServiceIds(selected).length" type="success" :disabled="redeeming" @click="goToCheckout(selected)">去开单（剩余{{ pendingServiceIds(selected).length }}项）</el-button>
        </div>
      </template>
    </el-dialog>
  </div>
</template>
<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { useUserStore } from '@/stores/user';
import { useTransactionStore } from '@/stores/transaction';
import { getAppointments, updateAppointmentStatus, deleteExpiredAppointment } from '@/api/appointment.js';
import { getStaffList } from '@/api/staff.js';
import { getPackageHoldings, redeemPackage } from '@/api/package.js';
import request from '@/api/index.js';
import AppointmentForm from '@/components/AppointmentForm.vue';
import AppointmentRescheduleForm from '@/components/AppointmentRescheduleForm.vue';
import AppointmentAppendServicesForm from '@/components/AppointmentAppendServicesForm.vue';
import { CUSTOMER_TYPE_LABELS, SOURCE_CHANNEL_LABELS, UNLABELLED_TEXT } from '@/constants/p0Gap.js';
const store = useUserStore(), router = useRouter(), transactions = useTransactionStore();
const canEdit = computed(() => ['ADMIN', 'MANAGER'].includes(store.userRole));
const rescheduleForm = ref(null), appendForm = ref(null);
const formComponent = ref(null), weekStripRef = ref(null), loading = ref(false), redeeming = ref(false);
const deleting = ref(false);
const selected = ref(null), appointments = ref([]), people = ref([]), statusFilter = ref('');
const detailHoldings = ref([]), chosenHolding = ref(null), loadingHoldings = ref(false), settlementError = ref('');
const settlementReady = item => !!item?.settlement && ['settledServiceIds', 'pendingServiceIds', 'packageServiceIds'].every(key => Array.isArray(item.settlement[key]));
const pendingServiceIds = item => settlementReady(item) ? item.settlement.pendingServiceIds : [];
const matchingHoldings = computed(() => detailHoldings.value.filter(item => item.status === 'ACTIVE' && item.remainingUses > 0 && item.planActiveSnapshot !== false && (!item.expiresAt || new Date(item.expiresAt) > new Date()) && pendingServiceIds(selected.value).includes(item.serviceIdSnapshot || item.plan?.service?.id || item.plan?.serviceId)));
let holdingsGeneration = 0;
watch(selected, async item => {
  const generation = ++holdingsGeneration;
  chosenHolding.value = null; detailHoldings.value = []; settlementError.value = ''; loadingHoldings.value = false;
  if (canEdit.value && item?.status === 'COMPLETED' && item.memberId && settlementReady(item) && pendingServiceIds(item).length) {
    loadingHoldings.value = true;
    try {
      const holdings = await getPackageHoldings({ memberId: item.memberId });
      if (generation === holdingsGeneration) {
        detailHoldings.value = holdings;
        if (matchingHoldings.value.some(holding => holding.id === item.packageHoldingId)) chosenHolding.value = item.packageHoldingId;
      }
    } catch { if (generation === holdingsGeneration) settlementError.value = '套餐列表加载失败，请关闭详情后重试；暂勿重复扣次。'; }
    finally { if (generation === holdingsGeneration) loadingHoldings.value = false; }
  }
});
const detailVisible = computed({ get: () => !!selected.value, set: value => { if (!value) selected.value = null; } });
const shopDateParts = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
const part = name => shopDateParts.find(item => item.type === name).value;
const today = `${part('year')}-${part('month')}-${part('day')}`, selectedDate = ref(today);
const addDays = (key, n) => { const d = new Date(`${key}T12:00:00Z`); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); };
const stripWidth = ref(0);
const visibleDayCount = computed(() => Math.max(7, Math.min(14, Math.floor(Math.max(stripWidth.value - 86, 0) / 72) || 7)));
const weekDays = computed(() => { const day = new Date(`${selectedDate.value}T12:00:00Z`).getUTCDay(); const monday = addDays(selectedDate.value, -(day || 7) + 1); return Array.from({length:visibleDayCount.value}, (_, i) => { const key = addDays(monday,i), date = new Date(`${key}T12:00:00Z`); return { key, weekday: ['日','一','二','三','四','五','六'][date.getUTCDay()], day: date.getUTCDate(), month: `${date.getUTCMonth()+1}月` }; }); });
// Keep the usual compact day, expanding upward when a changed booking starts
// before 08:00 so an accepted time never disappears above the calendar.
const hours = computed(() => {
  const start = Math.min(8, ...appointments.value.map(item => Math.floor(timeParts(item.appointmentTime) / 60)));
  return Array.from({length:24-start}, (_, i) => i+start);
});
const statusOptions = [{code:'PENDING',label:'待确认',color:'amber'},{code:'CONFIRMED',label:'生效中',color:'blue'},{code:'ARRIVED',label:'已到店',color:'cyan'},{code:'IN_SERVICE',label:'服务中',color:'purple'},{code:'COMPLETED',label:'已完成',color:'green'},{code:'BILLED',label:'已开单',color:'gray'},{code:'EXPIRED',label:'已失效',color:'red'}];
const normalized = status => ['CANCELLED','NO_SHOW'].includes(status) ? 'EXPIRED' : status;
const statusCounts = computed(() => appointments.value.reduce((acc,item) => { const key=normalized(item.status); acc[key]=(acc[key]||0)+1; return acc; }, {}));
const columns = computed(() => {
  const visible = [...people.value];
  for (const item of appointments.value) {
    if (item.staff && !visible.some(person => person.id === item.staff.id)) visible.push({ ...item.staff, position: '历史员工' });
  }
  return canEdit.value ? [...visible, { id:'unassigned', name:'未指定美容师' }] : visible;
});
const itemsFor = id => appointments.value.filter(item => (item.assignedStaffId || 'unassigned') === id && (!statusFilter.value || normalized(item.status) === statusFilter.value));
const labelFor = status => statusOptions.find(item => item.code === normalized(status))?.label || status;
const statusClass = status => statusOptions.find(item => item.code === normalized(status))?.color || 'gray';
const timeParts = value => { const parts = new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',hour12:false,timeZone:'Asia/Shanghai'}).formatToParts(new Date(value)); return Number(parts.find(x=>x.type==='hour').value)*60+Number(parts.find(x=>x.type==='minute').value); };
const showTime = value => new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false,timeZone:'Asia/Shanghai'}).format(new Date(value));
const maskedPhone = value => value ? (value.length > 4 ? `•••• ${value.slice(-4)}` : value) : '未填写电话';
const cardStyle = item => { const start=timeParts(item.appointmentTime), end=item.endTime ? timeParts(item.endTime) : start+60; return { '--card-start-minutes': Math.max(0,start-hours.value[0]*60), '--card-duration-minutes': Math.max(42,end-start) }; };
async function load() { loading.value=true; try { appointments.value=await getAppointments({startDate:selectedDate.value,endDate:selectedDate.value}); } finally { loading.value=false; } }
async function loadStaff() { if (canEdit.value) people.value=(await getStaffList({status:'ACTIVE'})).filter(p=>p.canPerformService); else { const me=await request({url:'/staff/me'}); people.value=me?[me]:[]; } }
function selectDate(key) { selectedDate.value=key; load(); }
function moveWeek(n) { selectDate(addDays(selectedDate.value,n)); }
function openCreate() { formComponent.value?.open(new Date(`${selectedDate.value}T12:00:00`)); }
const canReschedule = item => ['PENDING','CONFIRMED','ARRIVED'].includes(item.status) && !item.transactionId;
const canAppend = item => ['PENDING','CONFIRMED','ARRIVED','IN_SERVICE'].includes(item.status) && !item.transactionId;
function openReschedule() { const item = selected.value; selected.value = null; rescheduleForm.value?.open(item); }
function openAppend() { const item = selected.value; selected.value = null; appendForm.value?.open(item); }
async function onRescheduled(item) { selectedDate.value = new Date(new Date(item.appointmentTime).getTime() + 8 * 3600000).toISOString().slice(0,10); await load(); }
async function onServicesAppended(item) { await load(); selected.value = appointments.value.find(row => row.id === item.id) || null; }
const flows = {PENDING:{code:'CONFIRMED',label:'确认预约'},CONFIRMED:{code:'ARRIVED',label:'标记已到店'},ARRIVED:{code:'IN_SERVICE',label:'开始服务'},IN_SERVICE:{code:'COMPLETED',label:'完成服务'}};
const nextState = status => flows[status];
const canExpire = status => ['PENDING','CONFIRMED','ARRIVED'].includes(status);
async function setStatus(status) { await updateAppointmentStatus(selected.value.id,status); selected.value=null; await load(); }
async function advance() { await setStatus(nextState(selected.value.status).code); }
async function expire() { await ElMessageBox.confirm('确定将这条预约标记为失效？','确认操作'); await setStatus('EXPIRED'); }
async function removeExpired() {
  const item = selected.value;
  if (deleting.value || item?.status !== 'EXPIRED') return;
  try { await ElMessageBox.confirm(`删除“${item.customerName}”的已失效预约？删除后不再显示，历史审计保留；有关联结算记录的预约不能删除。`, '确认删除预约', { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消' }); }
  catch { return; }
  deleting.value = true;
  try { await deleteExpiredAppointment(item.id); selected.value = null; ElMessage.success('已失效预约已删除'); await load(); }
  finally { deleting.value = false; }
}
async function redeemAppointment() {
  const item=selected.value;
  if (redeeming.value || loadingHoldings.value || !settlementReady(item)) return;
  if (!item.assignedStaffId) return ElMessage.warning('该预约未指定美容师，不能直接扣次');
  const holding=matchingHoldings.value.find(row => row.id === chosenHolding.value);
  if (!holding) return ElMessage.warning('请选择适用于待结算项目的有效套餐');
  try { await ElMessageBox.confirm(`确认使用「${holding.planName}」扣除 1 次？其余项目仍需结算。`,'套餐扣次'); }
  catch { return; }
  const storageKey=`m77-appointment-redeem-${item.id}-${holding.id}`;
  const key=sessionStorage.getItem(storageKey)||crypto.randomUUID(); sessionStorage.setItem(storageKey,key);
  redeeming.value=true; settlementError.value='';
  try { await redeemPackage(holding.id,{requestKey:key,staffId:item.assignedStaffId,appointmentId:item.id}); sessionStorage.removeItem(storageKey); ElMessage.success('扣次成功'); await load(); selected.value=appointments.value.find(row=>row.id===item.id)||null; }
  catch(error) { settlementError.value=error.response?.data?.message || '扣次失败，请核对后重试；本次请求编号已保留。'; }
  finally { redeeming.value=false; }
}
function goToCheckout(item) { if (!settlementReady(item) || !pendingServiceIds(item).length) return; transactions.setAppointmentToCheckout({appointmentId:item.id,memberId:item.member?.id,customerName:item.customerName,customerPhone:item.customerPhone,serviceIds:[...pendingServiceIds(item)],assignedStaffId:item.assignedStaffId}); selected.value=null; router.push('/transactions'); }
onMounted(async()=>{ await Promise.all([loadStaff(),load()]); const updateWidth = () => { stripWidth.value = weekStripRef.value?.clientWidth || 0; }; updateWidth(); const observer = new ResizeObserver(updateWidth); if (weekStripRef.value) observer.observe(weekStripRef.value); });
</script>
<style scoped>
.appointment-page{display:grid;gap:12px;padding-bottom:70px}.calendar-heading{display:flex;justify-content:space-between;align-items:center;gap:16px}.calendar-heading h2{margin:0;font-size:23px}.calendar-heading p,.calendar-hint{margin:5px 0 0;color:#737b7e;font-size:13px}.week-strip{display:flex;gap:6px;align-items:center;overflow-x:auto;padding:5px 0}.week-strip button,.status-strip button{font:inherit;border:0;cursor:pointer;background:#fff;color:#394648}.day-button{min-width:62px;padding:7px;border-radius:9px;display:grid;gap:2px;justify-items:center}.day-button span,.day-button small{font-size:12px}.day-button strong{font-size:18px}.day-button.selected{background:#254b4d;color:#fff}.day-button.today:not(.selected){box-shadow:inset 0 0 0 1px #c6a878}.week-nav,.today-button{padding:8px;white-space:nowrap}.week-nav{font-size:24px!important}.status-strip{display:flex;align-items:center;min-width:0;position:relative}.status-options{display:flex;gap:6px;align-items:center;overflow-x:auto;min-width:0;padding:5px 0;scrollbar-width:thin;-webkit-overflow-scrolling:touch}.status-strip button{padding:8px 10px;border-radius:20px;white-space:nowrap;font-size:13px;flex:none}.status-strip button.active{background:#e1efeb;color:#174d49}.status-strip strong{margin-left:3px}.status-scroll-hint{display:none}.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px}.calendar-scroll{overflow:auto;max-height:calc(100vh - 255px);border:1px solid #dce4e1;border-radius:10px;background:white}.calendar-grid{--hour-height:58px;display:grid;grid-template-columns:64px repeat(var(--columns),minmax(155px,1fr));min-width:max-content}.time-heading,.staff-heading{position:sticky;top:0;z-index:4;background:#f3f7f5;border-bottom:1px solid #dce4e1;padding:7px 10px}.time-heading{left:0;z-index:6}.staff-heading{display:grid;gap:2px;border-left:1px solid #dce4e1}.staff-heading span{font-size:12px;color:#6a7974}.time-axis{position:sticky;left:0;z-index:3;background:#fff}.hour-label{height:var(--hour-height);box-sizing:border-box;border-bottom:1px solid #edf1ef;padding:3px;color:#728079;font-size:11px}.staff-column{position:relative;border-left:1px solid #e4ebe8}.hour-line{height:var(--hour-height);box-sizing:border-box;border-bottom:1px solid #edf1ef}.booking-card{position:absolute;top:calc(var(--card-start-minutes) * var(--hour-height) / 60);height:calc(var(--card-duration-minutes) * var(--hour-height) / 60 - 3px);min-height:42px;left:4px;right:4px;text-align:left;border:0;border-left:3px solid currentColor;border-radius:6px;padding:3px 6px;display:flex;flex-direction:column;gap:0;overflow:hidden;cursor:pointer;font-size:10px;line-height:1.15}.booking-card strong{font-size:12px}.booking-card span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.booking-card em{font-style:normal;font-size:9px}.amber{background:#fff1d3;color:#8a5a0c}.blue{background:#e1edfd;color:#315f9b}.cyan{background:#def3f0;color:#25746d}.purple{background:#eee6fb;color:#70519a}.green{background:#e4f3e7;color:#3d7750}.gray{background:#e9eeec;color:#5b6864}.red{background:#fbe8e5;color:#a44e43}.details{display:grid;gap:10px}.details strong{font-size:20px}.detail-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:20px}.detail-actions :deep(.el-button+.el-button){margin-left:0}.floating-add{display:none}.loading-note{color:#697b74}.calendar-hint{margin-top:0}@media(max-width:767px){.calendar-heading>button{display:none}.calendar-grid{--hour-height:160px;grid-template-columns:48px repeat(var(--columns),155px)}.time-heading{padding:8px 4px}.hour-label{font-size:11px}.day-button{min-width:43px}.week-strip{gap:1px}.today-button{font-size:12px!important}.status-strip{padding-right:0}.status-options{padding-right:34px}.status-scroll-hint{display:block;position:absolute;right:0;top:50%;transform:translateY(-50%);padding:7px 0 7px 12px;background:linear-gradient(90deg,transparent,#f7faf8 25%);color:#667773;font-size:11px;white-space:nowrap;pointer-events:none}.floating-add{display:block;position:sticky;z-index:10;justify-self:end;right:16px;bottom:12px;margin:-58px 16px 8px 0;width:56px;height:56px;border-radius:50%;border:0;background:#254b4d;color:white;font-size:32px;box-shadow:0 4px 14px #183b3b55}.calendar-scroll{max-height:66vh}}
.booking-card strong{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.booking-card strong small{font-size:10px;font-weight:500;opacity:.85}.booking-card span{line-height:1.2}
@media(max-width:767px){.floating-add{position:static;justify-self:end;margin:-2px 16px 8px 0}}
.appointment-settlement{margin-top:18px;padding:13px;background:#f4f8f6;border-radius:9px}.appointment-settlement h3{margin:0 0 10px;font-size:14px}.settlement-service{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin:8px 0;line-height:1.5}.settlement-service>span{overflow-wrap:anywhere;min-width:0}.settlement-service .el-tag{flex:none}.appointment-package-form{margin-top:16px}.appointment-package-form small{display:block;color:#65716d;line-height:1.6}.settlement-error{color:#b42318;font-size:13px;line-height:1.6;margin-top:14px}
@media(max-width:767px){.detail-actions :deep(.el-button),.appointment-package-form :deep(.el-select__wrapper){min-height:44px}.settlement-service{gap:8px}}
</style>
