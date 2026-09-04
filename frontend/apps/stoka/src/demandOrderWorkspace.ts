import type { AppData, User } from './types'
import { hasStokaPermission } from './navigation'
import { n } from './utils/format'

export const CUSTOMER_OPERATION_ROLES = ['admin', 'planner', 'sales_assistant', 'key_account'] as const

export const PLAN_TABLE_PANEL_ID = 'customer-plan-table-panel'
export const ORDER_TABLE_PANEL_ID = 'customer-order-table-panel'

export function preferredCustomerId(
  customers: Array<{ id: string }>,
  user?: User,
) {
  return (
    (user?.defaultCustomerId && customers.some((row) => row.id === user.defaultCustomerId)
      ? user.defaultCustomerId
      : '')
    || user?.defaultManagedCustomerIds?.find((customerId) => customers.some((row) => row.id === customerId))
    || (customers[0]?.id ?? '')
  )
}

export function resolveWorkspaceCustomerId(
  customers: Array<{ id: string }>,
  user: User | undefined,
  urlCustomerId: string | null,
) {
  if (urlCustomerId && customers.some((row) => row.id === urlCustomerId)) return urlCustomerId
  return preferredCustomerId(customers, user)
}

export function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00.000Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

export function startOfIsoWeek(date: string) {
  const value = new Date(`${date}T00:00:00.000Z`)
  const day = value.getUTCDay() || 7
  value.setUTCDate(value.getUTCDate() - day + 1)
  return value.toISOString().slice(0, 10)
}

export function isOrderCoverageRisk(row: {
  isExpired?: boolean
  status?: string
  hasCoverageRisk?: boolean
}) {
  return !row.isExpired && row.status === 'posted' && Boolean(row.hasCoverageRisk)
}

export function buildDemandOrderSummary(data: AppData, customerId: string, today: string) {
  const planRows = data.customerPlans.filter((row) => row.customerId === customerId)
  const currentPlanRows = planRows.filter((row) => row.lifecycleStatus !== 'expired')
  const totalBufferExtraQtyTon = currentPlanRows.reduce((sum, row) => sum + n(row.totalBufferExtraQtyTon), 0)
  const orderRows = data.actualPickups.filter((row) => row.customerId === customerId)
  const currentWeekStart = startOfIsoWeek(today)
  const currentWeekEnd = addDays(currentWeekStart, 6)
  const activeOrders = orderRows.filter((row) => !row.isExpired && row.status === 'posted')
  const riskRows = activeOrders.filter(isOrderCoverageRisk)
  // listActualPickups joins a customer/warehouse/SKU/date alert total onto
  // each distinct order. Sum that group fact once, but keep every order/count.
  const shortageByGroup = new Map<string, number>()
  for (const row of riskRows) {
    const key = JSON.stringify([row.customerId, row.warehouseId, row.productId, row.outboundDate])
    shortageByGroup.set(key, n(row.coverageShortageQtyTon ?? 0))
  }
  const weekRows = activeOrders.filter((row) => row.outboundDate >= currentWeekStart && row.outboundDate <= currentWeekEnd)

  return {
    currentPlanCount: currentPlanRows.length,
    currentWeekEnd,
    currentWeekStart,
    orderCount: orderRows.length,
    orderQtyTon: orderRows.reduce((sum, row) => sum + n(row.qtyTon), 0),
    riskCount: riskRows.length,
    riskShortageQtyTon: [...shortageByGroup.values()].reduce((sum, quantity) => sum + quantity, 0),
    templateCount: data.planSplitTemplates.filter((row) => row.customerId === customerId && row.status === 'active').length,
    totalBufferExtraQtyTon,
    weekCount: weekRows.length,
    weekQtyTon: weekRows.reduce((sum, row) => sum + n(row.qtyTon), 0),
  }
}

export function scrollToSection(id: string) {
  const panel = document.getElementById(id)
  if (!panel) return
  if (typeof panel.scrollIntoView === 'function') {
    panel.scrollIntoView({ block: 'start' })
    return
  }
  const top = Math.max(0, panel.getBoundingClientRect().top + window.scrollY - 16)
  document.documentElement.scrollTop = top
  document.body.scrollTop = top
}

export function demandOrderWorkspaceGrants(user: User | undefined, fallback: {
  canReadPlans?: boolean
  canEditPlans?: boolean
  canReadOrders?: boolean
  canEditOrders?: boolean
} = {}) {
  if (!user) {
    return {
      canReadPlans: fallback.canReadPlans ?? true,
      canEditPlans: fallback.canEditPlans ?? true,
      canReadOrders: fallback.canReadOrders ?? true,
      canEditOrders: fallback.canEditOrders ?? true,
    }
  }
  const roles = [...CUSTOMER_OPERATION_ROLES]
  return {
    canReadPlans: hasStokaPermission(user, 'entry.demands.read', roles),
    canEditPlans: fallback.canEditPlans ?? hasStokaPermission(user, 'entry.demands.write', roles),
    canReadOrders: hasStokaPermission(user, 'entry.outbound_registration.read', roles),
    canEditOrders: fallback.canEditOrders ?? hasStokaPermission(user, 'entry.outbound_registration.write', roles),
  }
}
