// A selected package is only an intention. Count coverage only from committed,
// unreversed service usages and the existing linked checkout's item ledger.
export async function getAppointmentSettlements(db, appointments) {
  const result = new Map();
  if (!appointments.length) return result;
  const ids = appointments.map(item => item.id);
  const transactionIds = appointments.map(item => item.transactionId).filter(Boolean);
  const [usages, transactions] = await Promise.all([
    db.packageUsage.findMany({
      where: { appointmentId: { in: ids }, reversedAt: null },
      select: { appointmentId: true, holding: { select: { memberId: true, serviceIdSnapshot: true, plan: { select: { serviceId: true } } } } },
    }),
    transactionIds.length ? db.transaction.findMany({
      where: { id: { in: transactionIds }, transactionType: 'NORMAL', isPending: false },
      select: { id: true, memberId: true, items: { select: { serviceId: true, quantity: true } } },
    }) : [],
  ]);
  const byAppointment = new Map(), byTransaction = new Map(transactions.map(item => [item.id, item]));
  for (const usage of usages) {
    if (!byAppointment.has(usage.appointmentId)) byAppointment.set(usage.appointmentId, []);
    byAppointment.get(usage.appointmentId).push(usage);
  }
  for (const appointment of appointments) {
    const serviceIds = [...new Set(appointment.services.map(service => service.id))];
    const allowed = new Set(serviceIds);
    const packageIds = new Set((byAppointment.get(appointment.id) || [])
      .filter(usage => usage.holding.memberId === appointment.memberId)
      .map(usage => (usage.holding.serviceIdSnapshot || usage.holding.plan.serviceId)).filter(id => allowed.has(id)));
    const checkout = byTransaction.get(appointment.transactionId);
    const cashIds = checkout && (checkout.memberId || null) === (appointment.memberId || null)
      ? checkout.items.filter(item => item.quantity > 0 && allowed.has(item.serviceId)).map(item => item.serviceId) : [];
    const covered = new Set([...packageIds, ...cashIds]);
    result.set(appointment.id, {
      settledServiceIds: serviceIds.filter(id => covered.has(id)),
      pendingServiceIds: serviceIds.filter(id => !covered.has(id)),
      packageServiceIds: serviceIds.filter(id => packageIds.has(id)),
    });
  }
  return result;
}

export async function getAppointmentSettlement(db, appointment) {
  return (await getAppointmentSettlements(db, [appointment])).get(appointment.id);
}
