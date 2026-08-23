import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'

export type Unit = 'kg' | 'ton' | 'piece' | 'carton'
export type CostMethod = 'per_unit' | 'fixed' | 'per_vehicle'
export type AdditionalCost = { id: string; type: string; name: string; method: CostMethod; amount: string; vehicleLoad?: string; vehicleLoadUnit?: 'kg' | 'ton' }
export type CalculationInput = { currency: 'CNY' | 'USD' | 'EUR' | 'HKD'; unit: Unit; quantity: string; purchasePrice: string; purchaseTerms: { prepaymentDays: number; annualRate: string }; salePrice: string; saleTerms: { days: number; annualRate: string }; costs: AdditionalCost[] }
export type CalculationResult = { purchaseAmount: string; revenueAmount: string; purchasePrepaymentFinancingCost: string; saleFinancingCost: string; additionalCostAmount: string; totalCostAmount: string; profitPerUnit: string; contractProfit: string; marginRate: string; costBreakdown: Array<{ id: string; name: string; amount: string; perUnit: string }> }
export type SavedCalculation = { id: string; name: string; input: CalculationInput; result: CalculationResult; createdAt: string; updatedAt: string }
export type Actor = { authUserId: string; username: string; displayName: string; isPlatformAdmin: boolean }

export class ApiError extends Error { constructor(message: string, readonly status: number) { super(message) } }
export const CALCULATOR_SESSION_EXPIRED_EVENT = 'calculator:session-expired'
const root = TRADA_API_BASE_PATHS.calculator.replace(/\/$/, '')
function notifySessionExpired() {
  window.dispatchEvent(new Event(CALCULATOR_SESSION_EXPIRED_EVENT))
}
async function request<T>(path: string, init: RequestInit = {}) {
  const response = await fetch(`${root}${path}`, { ...init, credentials: 'include', headers: { 'content-type': 'application/json', ...init.headers } })
  if (!response.ok) { if (response.status === 401) notifySessionExpired(); const body = await response.json().catch(() => null) as { message?: string } | null; throw new ApiError(body?.message || `请求失败（${response.status}）`, response.status) }
  return response.status === 204 ? undefined as T : response.json() as Promise<T>
}
export const calculatorApi = {
  bootstrap: () => request<{ actor: Actor; calculations: SavedCalculation[] }>('/bootstrap'),
  calculate: (input: CalculationInput) => request<{ result: CalculationResult }>('/calculate', { method: 'POST', body: JSON.stringify(input) }),
  create: (name: string, input: CalculationInput) => request<{ calculation: SavedCalculation }>('/calculations', { method: 'POST', body: JSON.stringify({ name, input }) }),
  update: (id: string, name: string, input: CalculationInput) => request<{ calculation: SavedCalculation }>(`/calculations/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ name, input }) }),
  remove: (id: string) => request<void>(`/calculations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  async refreshPassAuthSession(signal: AbortSignal) {
    const response = await fetch(`${TRADA_API_BASE_PATHS.passauth}/auth/me`, { credentials: 'include', headers: { accept: 'application/json' }, signal })
    if (response.status === 401) { notifySessionExpired(); return }
    if (!response.ok) throw new ApiError(`PassAuth 会话刷新失败（${response.status}）`, response.status)
    const body = await response.json() as { account?: unknown }
    if (!body.account) notifySessionExpired()
  },
  async logout() {
    const response = await fetch(`${TRADA_API_BASE_PATHS.passauth}/auth/logout`, { method: 'POST', credentials: 'include' })
    if (!response.ok) { const body = await response.json().catch(() => null) as { message?: string } | null; throw new ApiError(body?.message || 'PassAuth 退出失败', response.status) }
  },
}
