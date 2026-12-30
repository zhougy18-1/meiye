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

// Keep all factual content and opt-out text intact. The browser never posts the draft.
export function editedMessageIssue(text, original, sensitive) {
  if (text===original) return messageIssue(text);
  const normalize=value=>value.replace(/[\n ，。！？～]/gu,'');
  const variants=[original,original.replace('你好，','您好，'),original.replace('你好，','你好呀，')];
  if (sensitive || !variants.some(value=>normalize(value)===normalize(text)))
    return '请保留原文事实，只可调整问候语、标点和换行。需要修改项目请恢复自动文案。';
  return messageIssue(text);
}

export function messageIssue(text) {
  if (!text.trim() || text.length > 220 || /[{}<>]|https?:|1\d{10}/i.test(text)) return '请检查文案长度、占位符或联系方式';
  if (!text.includes('回复') || !text.includes('不想再收提醒')) return '请保留联系方式和拒收说明';
  if (/私密|乳房|生殖|阴道|妇科|腋下|胸部|臀部|痘肌|粉刺|痤疮|皮炎|过敏|病症|病史|医疗|问题肌|敏感肌|祛痘|产后|治疗|诊断|根治|医美|见效|疗效|永久|保证|仅剩|限时|优惠|赠送|已预留|[0-9一二三四五六七八九十]+\s*(次|元|折)/.test(text))
    return '请去掉敏感项目、医疗、效果承诺、促销或具体权益数字';
  return '';
}

// Start the native request in the tap handler. The deferred Blob is never
// resolved with the text if the shop rejects the copy or the drawer is gone.
export async function verifiedClipboard(text, verify, clipboard, Item) {
  // Some embedded browsers throw even when the capability is inspected.
  let canWriteItem=false;
  try {
    clipboard ??= globalThis.navigator?.clipboard;
    Item ??= globalThis.ClipboardItem;
    canWriteItem=Item && typeof clipboard?.write==='function';
  } catch { clipboard=null; }
  if (canWriteItem) {
    const check=Promise.resolve().then(verify);
    const blob=check.then(()=>new Blob([text],{type:'text/plain'}));
    blob.catch(()=>{}); // A browser may reject permission without consuming the item.
    let writing;
    try {
      writing=Promise.resolve(clipboard.write([new Item({'text/plain':blob})])).then(()=>true,()=>false);
    } catch { writing=false; }
    await check;
    return writing;
  }
  await verify();
  try {
    if (typeof clipboard?.writeText!=='function') return false;
    await clipboard.writeText(text);
    return true;
  } catch { return false; }
}

export function composeFirstCare(template,brand) {
  if (!template || /[{}]|护理|上次|项目|余次|来过|到店|美容师|次卡/.test(template)) return '';
  return '你好，这里是'+brand+'。'+template+'\n直接回复这条微信就能联系我。不想再收提醒，跟我说一声就好。';
}

export function outreachAction(row,admin) {
  if (!row) return 'AI 回访';
  if (row.state==='PENDING') return '核实发送结果';
  if (row.state==='ACTION') return admin ? (row.needsLimited ? '核实单独同意' : '核实授权') : '交老板核实';
  if (row.state!=='READY') return '查看原因';
  if (row.needsChoice) return '核对项目';
  return row.scene==='FIRST_CARE' ? '生成关怀文案' : '生成回访文案';
}

export function outreachSelection(row) {
  return {...row,autoGenerate:row.state==='READY' && !row.needsChoice};
}

export function workbenchRows(items,tab,search) {
  const order=['READY','ACTION','PENDING','BLOCKED'];
  const term=search.trim().toLowerCase();
  return items.filter(row=>(tab==='ALL' || row.state===tab) &&
    (!term || row.name.toLowerCase().includes(term) || row.phoneLast4?.includes(term)))
    .sort((a,b)=>order.indexOf(a.state)-order.indexOf(b.state) || (b.daysAbsent ?? -1)-(a.daysAbsent ?? -1));
}
