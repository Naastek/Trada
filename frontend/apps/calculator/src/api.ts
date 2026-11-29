import { createBrowserTransport, isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import {
  refreshPassAuthSession as sharedRefreshPassAuthSession,
  revokePassAuthSession as sharedRevokePassAuthSession,
} from '../../../integrations/passAuthSession'
import {
  clearCalculatorSessionCache,
  readCachedCalculatorBootstrapEntry,
  writeCachedCalculatorBootstrap,
} from './sessionDataCache'
import { readShellSessionSnapshot } from './shellSessionSnapshot'

export type Unit = 'kg' | 'ton' | 'piece' | 'carton'
export type CostMethod = 'per_unit' | 'fixed' | 'per_vehicle'
export type AdditionalCost = { id: string; type: string; name: string; method: CostMethod; amount: string; vehicleLoad?: string; vehicleLoadUnit?: 'kg' | 'ton' }
export type CalculationInput = { currency: 'CNY' | 'USD' | 'EUR' | 'HKD'; unit: Unit; quantity: string; purchasePrice: string; purchaseTerms: { prepaymentDays: number; annualRate: string }; salePrice: string; saleTerms: { days: number; annualRate: string }; costs: AdditionalCost[] }
export type CalculationResult = { purchaseAmount: string; revenueAmount: string; purchasePrepaymentFinancingCost: string; saleFinancingCost: string; financingCostAmount?: string; additionalCostAmount: string; totalCostAmount: string; profitPerUnit: string; contractProfit: string; marginRate: string; costBreakdown: Array<{ id: string; name: string; amount: string; perUnit: string }> }
export type SavedCalculation = { id: string; name: string; input: CalculationInput; result: CalculationResult; createdAt: string; updatedAt: string; version: number }
export type Actor = { authUserId: string; username: string; displayName: string; isPlatformAdmin: boolean }

export class ApiError extends Error { constructor(message: string, readonly status: number) { super(message) } }
export const CALCULATOR_SESSION_EXPIRED_EVENT = 'calculator:session-expired'
const root = TRADA_API_BASE_PATHS.calculator.replace(/\/$/, '')
function notifySessionExpired() {
  window.dispatchEvent(new Event(CALCULATOR_SESSION_EXPIRED_EVENT))
}
const transport = createBrowserTransport({
  apiBasePath: root,
  pathMode: 'relative',
  jsonContentType: 'always',
  ignoreErrorBodyOn5xx: true,
  defaultErrorMessage: '',
  onSessionExpired: notifySessionExpired,
  onErrorResponse: ({ response, message }) => new ApiError(message, response.status),
})
function request<T>(path: string, init: RequestInit = {}) {
  return transport.requestJson<T>(path, init)
}
async function fetchBootstrapWithEtag(): Promise<{ actor: Actor; calculations: SavedCalculation[] }> {
  if (isReadOnlyPreviewActive()) {
    return request<{ actor: Actor; calculations: SavedCalculation[] }>('/bootstrap')
  }
  const activeAuthUserId = readShellSessionSnapshot()?.authUserId
  const cached = readCachedCalculatorBootstrapEntry(activeAuthUserId)
  const response = await fetch(`${root}/bootstrap`, {
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(cached?.etag ? { 'If-None-Match': cached.etag } : {}),
    },
  })
  if (response.status === 304 && cached) {
    writeCachedCalculatorBootstrap(cached.payload, cached.etag)
    return cached.payload as { actor: Actor; calculations: SavedCalculation[] }
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      clearCalculatorSessionCache()
      if (response.status === 401) notifySessionExpired()
    }
    const body = response.status < 500
      ? ((await response.json().catch(() => null)) as { message?: string } | null)
      : null
    throw new ApiError(body?.message ?? '', response.status)
  }
  const payload = (await response.json()) as { actor: Actor; calculations: SavedCalculation[] }
  writeCachedCalculatorBootstrap(payload, response.headers?.get('ETag') ?? null)
  return payload
}

export const calculatorApi = {
  bootstrap: () => fetchBootstrapWithEtag(),
  calculate: (input: CalculationInput) => request<{ result: CalculationResult }>('/calculate', { method: 'POST', body: JSON.stringify(input) }),
  create: (name: string, input: CalculationInput) => request<{ calculation: SavedCalculation }>('/calculations', { method: 'POST', body: JSON.stringify({ name, input }) }),
  update: (id: string, version: number, name: string, input: CalculationInput) => request<{ calculation: SavedCalculation }>(`/calculations/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ version, name, input }) }),
  remove: (id: string) => request<void>(`/calculations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  refreshPassAuthSession: (signal: AbortSignal) => sharedRefreshPassAuthSession({
    signal,
    onExpired: notifySessionExpired,
    throwOnError: true,
    errorMessage: '会话检查失败，请重试。',
    createError: (message, status) => new ApiError(message, status),
  }),
  logout: () => sharedRevokePassAuthSession({
    fallbackMessage: '退出失败，请重试。',
    createError: (message, status) => new ApiError(message, status),
  }),
}
