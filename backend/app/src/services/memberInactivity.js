// Read-only ranking. Calendar-day differences use the store's UTC+8 date.
const DAY = 86400000;
const dayNumber = value => Math.floor((new Date(value).getTime() + 8 * 3600000) / DAY);
export const inactivityTier = days => days == null ? 'unknown' : days <= 7 ? 'normal' : days <= 30 ? 'attention' : days <= 60 ? 'followup' : 'risk';

export function rankMemberInactivity(members, { now = new Date(), search = '', balance = 'all', tier = 'all', page = 1, pageSize = 25 } = {}) {
  const needle = search.trim().toLocaleLowerCase();
  const rows = members.filter(member => member.status !== 'DELETED').map(member => {
    let remainingUses = 0, cardCount = 0, pausedUses = 0, pausedCardCount = 0;
    let visit = null;
    const takeVisit = (date, serviceName, staffName) => {
      if (date && new Date(date) <= now && (!visit || new Date(date) > new Date(visit.at))) visit = { at: date, serviceName, staffName };
    };
    for (const holding of member.packageHoldings || []) {
      const unexpired = !holding.expiresAt || new Date(holding.expiresAt) > now;
      if (unexpired && holding.remainingUses > 0) {
        if (holding.status === 'ACTIVE') { remainingUses += holding.remainingUses; cardCount++; }
        if (holding.status === 'PAUSED') { pausedUses += holding.remainingUses; pausedCardCount++; }
      }
      for (const usage of holding.usages || []) if (!usage.reversedAt) {
        takeVisit(usage.usedAt, holding.serviceNameSnapshot || holding.plan?.service?.name || holding.planName, usage.staffName);
      }
    }
    for (const tx of member.transactions || []) {
      if (['NORMAL', 'PENDING'].includes(tx.transactionType)) {
        takeVisit(tx.transactionTime, tx.items?.map(item => item.service?.name).filter(Boolean).join('、') || '未记录', tx.staff?.name);
      }
    }
    const referenceAt = visit?.at || member.registrationDate || null;
    const daysAbsent = referenceAt ? Math.max(0, dayNumber(now) - dayNumber(referenceAt)) : null;
    return { memberId: member.id, name: member.name, status: member.status, phoneLast4: member.phone?.slice(-4) || '',
      remainingUses, cardCount, pausedUses, pausedCardCount, hasRemaining: remainingUses > 0,
      lastVisitAt: visit?.at || null, referenceAt, neverVisited: !visit, daysAbsent, tier: inactivityTier(daysAbsent),
      lastServiceName: visit?.serviceName || null, lastStaffName: visit?.staffName || null,
      // Private search field is removed before serializing any list result.
      searchPhone: member.phone || '' };
  }).filter(row => (!needle || row.name.toLocaleLowerCase().includes(needle) || row.searchPhone.includes(needle))
    && (balance === 'all' || (balance === 'with' ? row.hasRemaining : !row.hasRemaining)));
  const counts = { normal: 0, attention: 0, followup: 0, risk: 0, unknown: 0 };
  for (const row of rows) counts[row.tier]++;
  const filtered = rows.filter(row => tier === 'all' || row.tier === tier)
    .sort((a, b) => (b.daysAbsent ?? -1) - (a.daysAbsent ?? -1) || String(a.referenceAt || '').localeCompare(String(b.referenceAt || '')) || a.memberId.localeCompare(b.memberId));
  const items = filtered.slice((page - 1) * pageSize, page * pageSize).map(({ searchPhone: _searchPhone, ...row }) => row);
  return { items, total: filtered.length, counts, page, pageSize };
}

export async function queryMemberInactivity(db, options = {}) {
  const now = options.now || new Date();
  const members = await db.member.findMany({ where: { status: { not: 'DELETED' } }, select: {
    id: true, name: true, status: true, phone: true, registrationDate: true,
    transactions: { where: { transactionType: { in: ['NORMAL', 'PENDING'] }, transactionTime: { lte: now } }, orderBy: [{ transactionTime: 'desc' }, { id: 'asc' }], take: 1,
      select: { transactionTime: true, transactionType: true, staff: { select: { name: true } }, items: { select: { service: { select: { name: true } } } } } },
    packageHoldings: { select: { remainingUses: true, status: true, expiresAt: true, planName: true, serviceNameSnapshot: true,
      plan: { select: { service: { select: { name: true } } } },
      usages: { where: { reversedAt: null, usedAt: { lte: now } }, orderBy: [{ usedAt: 'desc' }, { id: 'asc' }], take: 1, select: { usedAt: true, staffName: true, reversedAt: true } } } },
  } });
  return rankMemberInactivity(members, { ...options, now });
}
