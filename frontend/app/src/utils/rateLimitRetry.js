export function retryAfterMs(headers, now = Date.now()) {
  const raw = headers?.get?.('retry-after') ?? headers?.['retry-after'] ?? headers?.['Retry-After'];
  const seconds = String(raw ?? '').trim();
  if (/^\d+(?:\.\d+)?$/.test(seconds) && Number.isFinite(Number(seconds))) {
    return Math.max(1000, Math.ceil(Number(seconds) * 1000));
  }
  const date = Date.parse(seconds);
  return Number.isFinite(date) ? Math.max(1000, date - now) : 2000;
}

function cancelled() {
  const error = new Error('Request cancelled during rate-limit backoff');
  error.code = 'ERR_CANCELED';
  return error;
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(cancelled());
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(cancelled());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// One automatic retry for ordinary reads only. Writes retain their request key
// and are returned to the operator, never silently replayed by this policy.
export function createRateLimitPolicy({ notify, now = Date.now, pause = wait } = {}) {
  let blockedUntil = 0;
  let notifyAfter = 0;
  return {
    async handle(error, retry) {
      const config = error.config;
      const delay = retryAfterMs(error.response?.headers, now());
      blockedUntil = Math.max(blockedUntil, now() + delay);
      const auth = /\/(?:api\/)?auth\//.test(String(config?.url || ''));
      const canRetry = config && !auth && ['get', 'head'].includes(String(config.method || 'get').toLowerCase())
        && (config._rateLimitRetries || 0) < 1 && delay <= 60000;
      if (!auth && now() >= notifyAfter) {
        const seconds = Math.ceil((blockedUntil - now()) / 1000);
        notify?.(`请求较多，请等待约 ${seconds} 秒。${canRetry ? '系统将稍后重试读取。' : '本次操作未自动重试，请稍后手动重试。'}`);
        notifyAfter = blockedUntil + 1000;
      }
      if (!canRetry) throw error;
      const deadline = now() + 60000;
      while (blockedUntil > now()) {
        if (config.signal?.aborted) throw cancelled();
        const remaining = blockedUntil - now();
        if (blockedUntil > deadline) throw error;
        await pause(remaining, config.signal);
      }
      if (config.signal?.aborted) throw cancelled();
      return retry({ ...config, _rateLimitRetries: (config._rateLimitRetries || 0) + 1 });
    },
  };
}
