const allowedRoles = new Set(['ADMIN', 'MANAGER', 'STYLIST', 'CASHIER']);

export function isShopRole(role) {
  return allowedRoles.has(role);
}

// The manager can perform daily reception and ordinary checkout. Later milestones
// will extend this list for reviewed service changes and member-card workflows.
export function managerMayAccess(method, url) {
  const path = url.split('?')[0].replace(/\/+$/, '') || '/';
  if (method === 'GET' && ['/api/ai/pending','/api/ai/workbench'].includes(path)) return true;
  if (method === 'GET' || method === 'PATCH') {
    if (/^\/api\/ai\/outreach\/[a-zA-Z0-9_-]+$/.test(path)) return true;
  }
  if (method === 'POST' && (path === '/api/ai/copy' || /^\/api\/ai\/copy\/[a-zA-Z0-9_-]+\/(?:check|event)$/.test(path))) return true;
  if (method === 'GET') {
    return [
      /^\/api\/appointments(?:\/count\/today|\/capacity)?$/,
      /^\/api\/members(?:\/[^/]+(?:\/pending)?)?$/,
      /^\/api\/services$/,
      /^\/api\/staff$/,
      /^\/api\/card-types$/,
      /^\/api\/transactions(?:\/today)?$/,
      /^\/api\/reports(?:\/.*)?$/,
      /^\/api\/sms-notifications(?:\/.*)?$/,
      /^\/api\/salaries\/(?:config|monthly)$/,
      /^\/api\/packages\/(?:services|plans|holdings|service-records|summary)$/,
      /^\/api\/packages\/inactivity(?:\/[^/]+)?$/,
    ].some(pattern => pattern.test(path));
  }
  if (method === 'POST') {
    return path === '/api/appointments' || path === '/api/members' || path === '/api/transactions' || /^\/api\/packages\/holdings\/[^/]+\/redeem$/.test(path);
  }
  if (method === 'DELETE') return /^\/api\/appointments\/[^/]+$/.test(path);
  if (method === 'PATCH') {
    return /^\/api\/appointments\/[^/]+\/(?:status|schedule|services)$/.test(path) || path === '/api/users/password';
  }
  return false;
}

export function maskPhone(phone) {
  if (typeof phone !== 'string') return phone;
  if (/^\d{3}\*+\d{4}$/.test(phone)) return phone;
  if (!/^1\d{10}$/.test(phone)) return '****';
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
}

const phoneKeys = new Set(['phone', 'customerPhone', 'memberPhone', 'phoneNumber', 'mobile']);

export function memberSearchWhere(search, role, options = {}) {
  // 已注销/已匿名化会员保留财务与审计链，但不应再出现在日常会员列表或总数中。
  // 老板可显式请求 includeDeleted 以执行恢复/审计核对，默认仍只返回 ACTIVE。
  const includeDeleted = options.includeDeleted === true && role === 'ADMIN';
  const status = includeDeleted ? undefined : 'ACTIVE';
  const filters = search ? { OR: [
    { name: { contains: search } },
    ...(role === 'ADMIN' ? [{ phone: { contains: search } }] : []),
  ] } : {};
  return status ? { AND: [{ status }, filters] } : filters;
}

export function transactionSearchWhere(search, role) {
  if (!search?.trim()) return null;
  const term = search.trim();
  return { OR: [
    { member: { name: { contains: term } } },
    { customerName: { contains: term } },
    ...(role === 'ADMIN' ? [{ member: { phone: { contains: term } } }] : []),
  ] };
}

export function maskPhoneFields(value) {
  if (Array.isArray(value)) return value.map(maskPhoneFields);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    phoneKeys.has(key) ? maskPhone(item) : maskPhoneFields(item),
  ]));
}

export async function enforceShopAccess(request, reply, authenticate) {
  const path = request.url.split('?')[0];
  if (!path.startsWith('/api/') || path === '/api/health'
    || path.startsWith('/api/auth/') || path.startsWith('/api/public/')) return;
  if (path === '/api/configs' && request.method === 'GET') return;
  const authenticated = await authenticate(request, reply);
  if (authenticated !== true) return;
  if (request.user.role === 'MANAGER' && !managerMayAccess(request.method, request.url)) {
    return reply.code(403).send({ message: '权限不足，禁止访问此资源。' });
  }
  const cleanPath = path.replace(/\/+$/, '');
  if (request.user.role === 'STYLIST') {
    const allowed = (request.method === 'GET' && ['/api/appointments', '/api/packages/service-records', '/api/staff/me'].includes(cleanPath))
      || (request.method === 'PATCH' && cleanPath === '/api/users/password');
    if (!allowed) return reply.code(403).send({ message: '权限不足，禁止访问此资源。' });
  }
  if (request.user.role === 'CASHIER') {
    const read = request.method === 'GET' && [ '/api/members', '/api/services', '/api/staff', '/api/card-types', '/api/transactions/today', '/api/packages/services', '/api/packages/plans', '/api/packages/holdings' ].includes(cleanPath);
    const write = (request.method === 'POST' && (cleanPath === '/api/transactions' || /^\/api\/packages\/holdings\/[^/]+\/redeem$/.test(cleanPath)))
      || (request.method === 'PATCH' && cleanPath === '/api/users/password');
    if (!read && !write) return reply.code(403).send({ message: '权限不足，禁止访问此资源。' });
  }
}

export function maskManagerPayload(role, payload, url = '', method = '') {
  // Full phone is deliberately released only after an authorized detail request.
  const path = url.split('?')[0].replace(/\/+$/, '');
  if (role === 'MANAGER' && method === 'GET' && /^\/api\/packages\/inactivity\/[a-zA-Z0-9_-]+$/.test(path)) return payload;
  if (!['MANAGER', 'CASHIER', 'STYLIST'].includes(role) || typeof payload !== 'string') return payload;
  if (!payload.startsWith('{') && !payload.startsWith('[')) return payload;
  try { return JSON.stringify(maskPhoneFields(JSON.parse(payload))); }
  catch { return payload; }
}
