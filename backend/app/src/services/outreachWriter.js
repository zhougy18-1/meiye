export const MODEL = 'qwen3.7-flash';
export const SLOT = '{{SERVICE}}';
export const fallback = {
  natural: '上次做的{{SERVICE}}，感觉还舒服吗？最近想再安排的话，我帮你看看时间。',
  brief: '想再做上次的{{SERVICE}}的话，工作日还是周末更方便？',
};

// For profiles without a verified visit, only assemble reviewed phrases. Never render provider prose.
const openings=['想跟你打个招呼。','很高兴和你联系。','向你问声好。'];
const questions=['想了解门店时间或位置吗？','需要我发一份门店营业时间给你吗？','有什么想了解的，随时给我留言就好。'];
const firstSystem='为门店微信首次关怀选择一句问候和一句询问。没有到店依据，不提经历和项目。仅输出 JSON，字段 opening 和 question 均为从 0 开始的整数下标。问候：'+JSON.stringify(openings)+'。询问：'+JSON.stringify(questions);
const firstTasks={natural:'选择自然、轻松的组合。',brief:'选择简短的组合。'};
export const firstFallback={natural:openings[0]+questions[2],brief:openings[1]+questions[0]};
export const safeFirstBody=body=>openings.some(a=>questions.some(b=>a+b===body));
function firstBody(value) {
  if (!value || Object.keys(value).length!==2) return null;
  const {opening,question}=value;
  if (![opening,question].every(Number.isInteger) || !openings[opening] || !questions[question]) return null;
  return openings[opening]+questions[question];
}

const system = [
  '你为生活美容门店写一条自然、克制的微信回访正文，20到55个汉字，最多两句，一个问题。',
  '原样使用一次 {{SERVICE}} 代表完整项目名，如“上次做的{{SERVICE}}”。不自己填写名称，不重复“护理”。',
  '不能写称呼、联系方式、日期、次数、余额、名额、承诺、医疗建议、活动、诊断或皮肤状况。',
  '仅返回 JSON，唯一字段为 body。'
].join('');
const tasks = {
  natural: '温和询问上次的服务体验，表示可以帮忙查时间。',
  brief: '简短询问再安排上次项目时工作日还是周末方便。'
};

export function validateBody(value) {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 1 || typeof value.body !== 'string') return false;
  const body = value.body;
  const rest = body.replace(SLOT, '');
  return body.split(SLOT).length === 2 && rest.length >= 18 && rest.length <= 53 &&
    /^[\p{Script=Han} ，。！？、～]+$/u.test(rest) &&
    (rest.match(/？/g) || []).length <= 1 &&
    !/疗|医|痘|敏感|效果|诊|药|皮肤|皱纹|修复|肤质|美白|补水|清洁|保湿|焕肤|去角质|祛|按摩|面部|眼部|肩颈|小气泡|脱毛|水光|美甲|美睫|推荐|新项目|体验价|折|优惠|活动|赠|仅剩|免费|余额|剩余|办卡|次数|次卡|名额|保证|见效|已经|预留|亲爱|宝子|电话|加我|预约成功|元|充值|\{\{SERVICE\}\}护理/u.test(body);
}

// Prices in tenths of a yuan per million tokens, short context, cache miss.
// The only outbound text is built from the fixed prompts above.
export const catalog = [
  { provider:'bailian', model:MODEL, input:2, output:8 },
  { provider:'bailian', model:'qwen3.8-flash', input:8, output:27 },
  { provider:'deepseek', model:'deepseek-flash', input:20, output:80 },
  { provider:'deepseek', model:'deepseek-v4-pro', input:90, output:270 },
];
export const priceFor = (provider,model) => catalog.find(m=>m.provider===provider && m.model===model);
const estimate = (rate,input,output) => Math.ceil((input*rate.input+output*rate.output)/10);
export const reservation = rate => Math.max(1000,estimate(rate,2048,256));

export function endpoints(provider, space) {
  if (provider==='deepseek' && space==='') return {
    list:'https://api.deepseek.com/models', chat:'https://api.deepseek.com/chat/completions'
  };
  if (provider!=='bailian' || typeof space!=='string' || !/^llm-[a-z0-9-]{1,59}$/.test(space)) return null;
  const host='https://'+space+'.cn-beijing.maas.aliyuncs.com';
  return {list:host+'/api/v1/models?page_no=1&page_size=20', chat:host+'/compatible-mode/v1/chat/completions'};
}

export async function testConnection({provider,workspace,model,key},transport) {
  try {
    const response=await transport(endpoints(provider,workspace).list+(provider==='bailian'?'&model='+encodeURIComponent(model):''),{
      method:'GET', redirect:'error',signal:AbortSignal.timeout(8000),headers:{Authorization:'Bearer '+key}
    });
    if (!response.ok) return {ok:false,reason:[401,403].includes(response.status)?'AUTH':'NETWORK'};
    const body=await response.json();
    const models=provider==='deepseek' ? body.data : body.success && body.output?.models;
    const field=provider==='deepseek'?'id':'model';
    if (Array.isArray(models) && models.every(v=>typeof v?.[field]==='string'))
      return {ok:true,listed:models.some(v=>v[field]===model)};
  } catch { /* Never propagate provider text or headers. */ }
  return {ok:false,reason:'NETWORK'};
}

export function createWriter({provider,workspace,model,key}, transport) {
  const rate=priceFor(provider,model);
  const endpoint=endpoints(provider,workspace)?.chat;
  if (!rate || !endpoint || !key || !transport) return null;
  return async (tone,scene) => {
    const firstCare=scene==='FIRST_CARE';
    const fail = (errorCode, state = 'UNKNOWN') => ({ errorCode, state });
    if (!Object.hasOwn(tasks, tone)) return fail('INVALID_TONE','FAILED');
    try {
      const response = await transport(endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { Authorization: 'Bearer '+key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, max_tokens: 256,
          ...(provider==='bailian'?{enable_thinking:false}:{thinking:{type:'disabled'}}),
          response_format: { type: 'json_object' },
          messages: [{ role: 'system', content: firstCare ? firstSystem : system }, { role: 'user', content: (firstCare ? firstTasks : tasks)[tone] }] })
      });
      if (response.status === 403) return fail('REVIEW','FAILED');
      if ([401,429].includes(response.status)) return { ...fail('UNAVAILABLE','FAILED'), costMicros: 0 };
      if (response.status >= 500) return fail('PROVIDER');
      if (!response.ok) return fail('REVIEW','FAILED');
      const result = await response.json();
      const choice = result.choices?.[0];
      if (result.error || choice?.finish_reason === 'content_filter')
        return fail('REVIEW','FAILED');
      const { prompt_tokens: input, completion_tokens: output } = result.usage || {};
      const usage = [input,output].every(v => Number.isSafeInteger(v) && v >= 0 && v <= 1000000)
        ? { inputTokens: input, outputTokens: output, costMicros: estimate(rate,input,output) } : {};
      let parsed;
      try { parsed = JSON.parse(choice?.message?.content); } catch { /* discard malformed result */ }
      const template=firstCare ? firstBody(parsed) : validateBody(parsed) && parsed.body;
      if (!template) return { ...usage, ...fail('INVALID_BODY','FAILED') };
      return { ...usage, state: 'SUCCEEDED', template };
    } catch {
      return fail('NETWORK');
    }
  };
}
