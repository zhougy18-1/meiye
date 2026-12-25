// Purchased service identity and availability belong to the holding, not its editable template.
export const holdingServiceId = holding => holding.serviceIdSnapshot || holding.plan?.serviceId;
export function withHoldingSnapshot(holding) {
  if (!holding) return holding;
  return { ...holding, plan: holding.plan ? { ...holding.plan,
    active: holding.planActiveSnapshot ?? holding.plan.active,
    serviceId: holdingServiceId(holding),
    service: { ...holding.plan.service, id: holdingServiceId(holding), name: holding.serviceNameSnapshot || holding.plan.service?.name },
  } : holding.plan };
}
