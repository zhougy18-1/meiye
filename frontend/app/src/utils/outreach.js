export function composeMessage(template, selected, options, brand) {
  if (template.split('{{SERVICE}}').length !== 2) return '';
  const address = options.address?.trim();
  const sender = options.sender?.trim();
  const greeting = `${address || ''}你好，我是${brand}${sender ? '的' + sender : ''}。`;
  const detail = options.days && options.daysAbsent ? `离上次见面有 ${options.daysAbsent} 天了。` : '';
  const staff = options.staff && selected?.staff ? `上次为你服务的是${selected.staff}。` : '';
  const body = template.replace('{{SERVICE}}', selected?.name || '护理');
  const reminder = options.uses && selected?.hasUses ? '这个项目的次卡还有可用次数。' : '';
  return greeting + detail + staff + body + reminder + '\n直接回复这条微信就能联系我。不想再收提醒，跟我说一声就好。';
}

export function messageIssue(text) {
  if (!text.trim() || text.length > 220 || /[{}<>]|https?:|1\d{10}/i.test(text)) return '请检查文案长度、占位符或联系方式';
  if (!text.includes('回复') || !text.includes('不想再收提醒')) return '请保留联系方式和拒收说明';
  if (/治疗|诊断|根治|医美|见效|疗效|永久|保证|仅剩|限时|优惠|赠送|已预留|[0-9一二三四五六七八九十]+\s*(次|元|折)/.test(text))
    return '请去掉医疗、效果承诺、促销或具体权益数字';
  return '';
}
