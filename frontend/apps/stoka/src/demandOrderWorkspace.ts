import type { ActualPickupRow, AppData, User } from './types'
import { hasStokaPermission } from './navigation'
import { n } from './utils/format'
import { ALL_CUSTOMERS_VALUE, DEFAULT_CUSTOMERS_VALUE } from './demandOrderQuery'

export function orderedWorkspaceCustomers<T extends { id: string }>(customers: T[], user?: Pick<User, 'defaultCustomerIds' | 'defaultCustomerId' | 'responsibleCustomerIds'>) {
  const priority = [...new Set([
    ...(user?.defaultCustomerIds ?? (user?.defaultCustomerId ? [user.defaultCustomerId] : [])),
    ...(user?.responsibleCustomerIds ?? []),
  ])]
  const rank = new Map(priority.map((id, index) => [id, index]))
  return [...customers].sort((a, b) => (rank.get(a.id) ?? priority.length) - (rank.get(b.id) ?? priority.length))
}

export function availableDefaultCustomerIds(customers: Array<{ id: string }>, user?: Pick<User, 'defaultCustomerIds'>) {
  return (user?.defaultCustomerIds ?? []).filter((id) => customers.some((customer) => customer.id === id))
}

export function prioritizeCustomerRows<T extends { customerId: string }>(rows: T[], user?: Pick<User, 'defaultCustomerIds' | 'responsibleCustomerIds'>): T[] {
  const priority = [...new Set([...(user?.defaultCustomerIds ?? []), ...(user?.responsibleCustomerIds ?? [])])]
  const rank = new Map(priority.map((id, index) => [id, index]))
  return [...rows].sort((a, b) => (rank.get(a.customerId) ?? priority.length) - (rank.get(b.customerId) ?? priority.length))
}

/** Filter only already authorized records; the saved selection never grants access. */
export function dataForDefaultCustomers(data: AppData, customerIds: string[]): AppData {
  const selected = new Set(customerIds)
  return {
    ...data,
    customerPlans: data.customerPlans.filter((row) => selected.has(row.customerId)),
    actualPickups: data.actualPickups.filter((row) => selected.has(row.customerId)),
  }
}

export const CUSTOMER_OPERATION_ROLES = ['admin', 'planner', 'sales_assistant', 'key_account'] as const

export const PLAN_TABLE_PANEL_ID = 'customer-plan-table-panel'
export const ORDER_TABLE_PANEL_ID = 'customer-order-table-panel'

export function preferredCustomerId(
  customers: Array<{ id: string }>,
  user?: User,
) {
  if (user?.defaultAllCustomers) return ALL_CUSTOMERS_VALUE
  const defaultIds = availableDefaultCustomerIds(customers, user)
  if (defaultIds.length > 1) return DEFAULT_CUSTOMERS_VALUE
  if (defaultIds.length === 1) return defaultIds[0]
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
  if (urlCustomerId === ALL_CUSTOMERS_VALUE) return ALL_CUSTOMERS_VALUE
  if (urlCustomerId === DEFAULT_CUSTOMERS_VALUE && availableDefaultCustomerIds(customers, user).length > 1) return DEFAULT_CUSTOMERS_VALUE
  if (urlCustomerId && customers.some((row) => row.id === urlCustomerId)) return urlCustomerId
  return preferredCustomerId(customers, user)
}

export function preferredSingleCustomerId(
  customers: Array<{ id: string }>,
  user?: User,
) {
  const defaultIds = availableDefaultCustomerIds(customers, user)
  if (defaultIds.length > 0) return defaultIds[0]
  return (
    (user?.defaultCustomerId && customers.some((row) => row.id === user.defaultCustomerId)
      ? user.defaultCustomerId
      : '')
    || user?.defaultManagedCustomerIds?.find((customerId) => customers.some((row) => row.id === customerId))
    || (customers[0]?.id ?? '')
  )
}

export function resolveSingleCustomerId(
  customers: Array<{ id: string }>,
  user: User | undefined,
  urlCustomerId: string | null,
) {
  if (urlCustomerId && customers.some((row) => row.id === urlCustomerId)) return urlCustomerId
  return preferredSingleCustomerId(customers, user)
}

export function isAllCustomersScope(customerId: string) {
  return customerId === ALL_CUSTOMERS_VALUE
}

export function planRowsForCustomerScope<T extends { customerId: string }>(rows: T[], customerId: string) {
  return isAllCustomersScope(customerId) ? rows : rows.filter((row) => row.customerId === customerId)
}

/**
 * A full calendar month is operationally a monthly plan, rather than two dates
 * users need to scan. Keep non-month ranges exact and include a year outside
 * the current planning year so historical records remain unambiguous.
 */
export function formatPlanPeriod(planStartDate: string, planEndDate: string, currentYear = new Date().getFullYear()) {
  const start = new Date(`${planStartDate}T00:00:00.000Z`)
  const end = new Date(`${planEndDate}T00:00:00.000Z`)
  if (
    Number.isNaN(start.getTime())
    || Number.isNaN(end.getTime())
    || start.getUTCDate() !== 1
    || start.getUTCFullYear() !== end.getUTCFullYear()
    || start.getUTCMonth() !== end.getUTCMonth()
  ) {
    return `${planStartDate.replaceAll('-', '/')} 至 ${planEndDate.replaceAll('-', '/')}`
  }
  const monthEnd = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0))
  if (end.getTime() !== monthEnd.getTime()) {
    return `${planStartDate.replaceAll('-', '/')} 至 ${planEndDate.replaceAll('-', '/')}`
  }
  const month = start.getUTCMonth() + 1
  return start.getUTCFullYear() === currentYear ? `${month}月份` : `${start.getUTCFullYear()}年${month}月份`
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
  const planRows = planRowsForCustomerScope(data.customerPlans, customerId)
  const currentPlanRows = planRows.filter((row) => row.lifecycleStatus !== 'expired')
  const orderRows = planRowsForCustomerScope(data.actualPickups, customerId)
  const currentWeekStart = startOfIsoWeek(today)
  const currentWeekEnd = addDays(currentWeekStart, 6)
  const activeOrders = orderRows.filter((row) => !row.isExpired && row.status === 'posted' && row.arrivalDate !== null && row.arrivalDate >= today)
  const riskWindowEnd = addDays(today, 13)
  const nearTermOrders = activeOrders.filter((row) => row.arrivalDate !== null && row.arrivalDate <= riskWindowEnd)
  const hasKnownCoverage = (row: ActualPickupRow) => row.coverageKnown === true && row.coverageShortageQtyTon !== null
    && row.coverageShortageQtyTon !== undefined
    && row.coverageShortageQtyTon.trim() !== ''
    && Number.isFinite(Number(row.coverageShortageQtyTon))
    && Number(row.coverageShortageQtyTon) >= 0
  const coverageUnknownCount = nearTermOrders.filter((row) => !hasKnownCoverage(row)).length
  const riskRows = nearTermOrders.filter((row) => isOrderCoverageRisk(row) && hasKnownCoverage(row))
  // listActualPickups joins a customer/warehouse/SKU/date alert total onto
  // each distinct order. Sum that group fact once, but keep every order/count.
  const shortageByGroup = new Map<string, number>()
  for (const row of riskRows) {
    const key = JSON.stringify([row.customerId, row.warehouseId, row.productId, row.arrivalDate])
    shortageByGroup.set(key, n(row.coverageShortageQtyTon ?? 0))
  }
  const weekRows = activeOrders.filter((row) => row.arrivalDate !== null && row.arrivalDate >= currentWeekStart && row.arrivalDate !== null && row.arrivalDate <= currentWeekEnd)

  return {
    currentPlanCount: currentPlanRows.length,
    currentWeekEnd,
    currentWeekStart,
    orderCount: orderRows.length,
    orderQtyTon: orderRows.reduce((sum, row) => sum + n(row.qtyTon), 0),
    upcomingOrderCount: activeOrders.length,
    upcomingOrderQtyTon: activeOrders.reduce((sum, row) => sum + n(row.qtyTon), 0),
    coverageUnknownCount,
    nearTermOrderCount: nearTermOrders.length,
    riskCount: riskRows.length,
    riskShortageQtyTon: [...shortageByGroup.values()].reduce((sum, quantity) => sum + quantity, 0),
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
