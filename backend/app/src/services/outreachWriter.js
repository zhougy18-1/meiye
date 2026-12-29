export const MODEL = 'qwen3.7-flash';
export const SLOT = '{{SERVICE}}';
export const fallback = {
  natural: '上次做的{{SERVICE}}，感觉还舒服吗？最近想再安排的话，我帮你看看时间。',
  brief: '想再做上次的{{SERVICE}}的话，工作日还是周末更方便？',
};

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

// The only outbound payload is built from these two fixed prompts.
// Never spread request objects, member records, account data or error responses.
export function createWriter(env = process.env, transport = globalThis.fetch) {
  const space = env.M77_AI_WORKSPACE;
  if (env.M77_AI_ENABLED !== 'true' || !env.M77_AI_KEY || !/^llm-[a-z0-9-]{1,60}$/.test(space || '')) return null;
  const endpoint = `https://${space}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions`;
  return async tone => {
    const fail = (errorCode, state = 'UNKNOWN') => ({ errorCode, state });
    if (!Object.hasOwn(tasks, tone)) return fail('INVALID_TONE','FAILED');
    try {
      const response = await transport(endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { Authorization: `Bearer ${env.M77_AI_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: MODEL, enable_thinking: false, max_tokens: 256,
          response_format: { type: 'json_object' },
          messages: [{ role: 'system', content: system }, { role: 'user', content: tasks[tone] }] })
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
        ? { inputTokens: input, outputTokens: output, costMicros: Math.ceil((input+4*output)/5) } : {};
      let parsed;
      try { parsed = JSON.parse(choice?.message?.content); } catch { /* discard malformed result */ }
      if (!validateBody(parsed)) return { ...usage, ...fail('INVALID_BODY','FAILED') };
      return { ...usage, state: 'SUCCEEDED', template: parsed.body };
    } catch {
      return fail('NETWORK');
    }
  };
}
