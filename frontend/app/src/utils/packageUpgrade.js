export function validatePackagePlan(form) {
  if (!form.name?.trim() || form.name.trim().length > 100 || !form.serviceId) return '请填写套餐名称（最多100字）并选择护理项目';
  if (!Number.isInteger(form.totalUses) || form.totalUses < 1 || form.totalUses > 1000) return '可用次数必须为1～1000的整数';
  if (!/^(0|[1-9][0-9]{0,7})(\.[0-9]{1,2})?$/.test(String(form.price)) || Number(form.price) <= 0) return '售价必须大于0，最多保留两位小数';
  return '';
}

export function validRedeemQuantity(quantity, remaining) {
  return Number.isInteger(quantity) && quantity >= 1 && (remaining === undefined || quantity <= remaining);
}

export const inactivityTiers = [
  { value: 'normal', label: '正常', days: '0～7天', type: 'success' },
  { value: 'attention', label: '留意', days: '8～30天', type: 'warning' },
  { value: 'followup', label: '重点跟进', days: '31～60天', type: 'warning' },
  { value: 'risk', label: '流失风险', days: '61天及以上', type: 'danger' },
];
export function inactivityTier(days) {
  if (days == null) return null;
  return inactivityTiers[days <= 7 ? 0 : days <= 30 ? 1 : days <= 60 ? 2 : 3];
}

export function definitiveRedeemRejection(error) {
  return [400, 404, 422].includes(error?.response?.status) || error?.response?.data?.code === 'REDEEM_REJECTED';
}
