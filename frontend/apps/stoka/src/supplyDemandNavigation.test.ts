import { afterEach, describe, expect, it } from 'vitest'
import { readSupplyDemandNavigationContext, writeSupplyDemandNavigationContext } from './supplyDemandNavigation'

describe('supply-demand drilldown navigation', () => {
  afterEach(() => window.history.replaceState(null, '', '/'))
  it.each(['overview', 'matrix', 'shortage_processing', 'supply_demand_table'] as const)('restores a %s workbench source after timeline refresh and preserves unrelated location state', (subview) => {
    window.history.replaceState(null, '', `/trada/stoka/?view=sku_trend&subview=${subview}&filter=all#keep`)
    writeSupplyDemandNavigationContext({ warehouseId: 'WH-A', productId: 'SKU-A', from: '2026-09-07', to: '2026-10-06' })
    expect(readSupplyDemandNavigationContext()).toEqual({ warehouseId: 'WH-A', productId: 'SKU-A', from: '2026-09-07', to: '2026-10-06' })
    expect(window.location.hash).toBe('#keep')
    expect(new URLSearchParams(window.location.search).get('filter')).toBe('all')
  })
  it('does not leak a previous drilldown into another view or accept invalid dates/unknown keys', () => {
    window.history.replaceState(null, '', '/trada/stoka/?view=inventory&subview=supply_demand_table')
    writeSupplyDemandNavigationContext({ productId: 'SKU-A' })
    expect(readSupplyDemandNavigationContext()).toEqual({})
    window.history.replaceState(null, '', `/trada/stoka/?view=sku_trend&subview=supply_demand_table&sdtContext=${encodeURIComponent(JSON.stringify({ productId: 'SKU-A', from: '2026-02-30', to: 'garbage', secret: 'never' }))}`)
    expect(readSupplyDemandNavigationContext()).toEqual({ productId: 'SKU-A' })
  })
})
