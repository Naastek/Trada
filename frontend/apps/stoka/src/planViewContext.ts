export const PERSONAL_PLAN_RESET_EVENT = 'stoka:personal-plan-reset'

// Tab-local calculation context. No preferences, source data, or auth tokens are persisted.
let viewToken: string | null = null
export function getPlanViewToken() { return viewToken }
export function setPlanViewToken(value: string | null) { viewToken = value }

export function planViewHeaders(url: string, method = 'GET'): Record<string, string> {
  if (!viewToken) return {}
  const path = url.split('?')[0]
  const readPaths = new Set([
    '/api/plan-amplifications', '/api/customer-plans', '/api/inventories',
    '/api/inspection/full-matrix', '/api/inspection/full-matrix-detail', '/api/inspection/sku-trend',
    '/api/coverage/overview', '/api/coverage/period-detail', '/api/coverage/drill', '/api/shortage-worklist',
    '/api/inspection/dynamic-inventory', '/api/inspection/supply-demand-table/detail', '/api/warehouse-inventory/overview',
  ])
  const read = method.toUpperCase() === 'GET' && (readPaths.has(path) || /^\/api\/warehouses\/[^/]+\/inventory-history$/.test(path))
    || method.toUpperCase() === 'POST' && ['/api/inspection/supply-demand-table/query', '/api/inspection/supply-demand-table/export'].includes(path)
  return read ? { 'X-Stoka-Plan-View': viewToken } : {}
}

export function resetInvalidPlanView(message: string) {
  if (!viewToken) return
  viewToken = null
  window.dispatchEvent(new CustomEvent(PERSONAL_PLAN_RESET_EVENT, { detail: { message } }))
}
