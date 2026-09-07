import { replaceSearchParams } from '@trada/shared/navigationState'

export type SupplyDemandNavigationContext = { customerId?: string | null; warehouseId?: string | null; productId?: string | null; periodKey?: string; from?: string; to?: string; rowKey?: string }

export function readSupplyDemandNavigationContext(): SupplyDemandNavigationContext {
  try {
    const params = new URLSearchParams(window.location.search)
    const view = params.get('view')
    const subview = params.get('subview')
    const isWorkbenchSubview = ['overview', 'matrix', 'shortage_processing', 'supply_demand_table'].includes(subview ?? '')
    const isSupplyDemandDrilldown = subview === 'supply_demand_table'
      || (view === 'full_matrix' && subview === 'shortage_processing')
      || (view === 'sku_trend' && isWorkbenchSubview)
    if (!isSupplyDemandDrilldown || !['sku_trend', 'shortage_worklist', 'full_matrix'].includes(view ?? '')) return {}
    const raw = params.get('sdtContext')
    if (!raw || raw.length > 2000) return {}
    const value = JSON.parse(raw) as Record<string, unknown>
    if (!value || Array.isArray(value) || typeof value !== 'object') return {}
    const result: SupplyDemandNavigationContext = {}
    for (const key of ['customerId', 'warehouseId', 'productId', 'periodKey', 'rowKey'] as const) {
      if (typeof value[key] === 'string' && value[key].length > 0 && value[key].length <= 300) result[key] = value[key]
    }
    for (const key of ['from', 'to'] as const) {
      const date = value[key]
      if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date) result[key] = date
    }
    if (result.from && result.to && result.from > result.to) { delete result.from; delete result.to }
    return result
  } catch { return {} }
}

export function writeSupplyDemandNavigationContext(context: SupplyDemandNavigationContext) {
  replaceSearchParams({ sdtContext: JSON.stringify(context) })
}
