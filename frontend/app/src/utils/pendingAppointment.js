import { ElMessageBox } from 'element-plus';

const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;

// Store only a hash and key, not a customer name or phone number.
export async function pendingAppointment(slot, data) {
  const encoded = new TextEncoder().encode(JSON.stringify(canonical(data)));
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoded)), byte => byte.toString(16).padStart(2, '0')).join('');
  let pending;
  try { pending = JSON.parse(sessionStorage.getItem(slot) || 'null'); } catch { pending = null; }
  if (pending && pending.hash !== hash) {
    await ElMessageBox.confirm('上次预约提交结果尚未确认。请先查看预约记录，确认没有重复后，再创建这条不同的预约。', '请先核对预约', { confirmButtonText: '已核对，继续创建', cancelButtonText: '返回核对', type: 'warning' });
    pending = null;
  }
  if (!pending) pending = { key: crypto.randomUUID(), hash };
  sessionStorage.setItem(slot, JSON.stringify(pending));
  return { ...data, requestKey: pending.key };
}
export function clearPendingAppointment(slot) { sessionStorage.removeItem(slot); }
