import { describe, expect, it } from 'vitest'
import { inventoryTableStateUpdates, readInventoryTableState, readTransitTableState, transitTableStateUpdates } from './inventoryTransitQuery'
import { defaultInventorySorts, emptyInventoryFilters } from './inventoryTable'
import { defaultTransitSorts, emptyTransitFilters } from './transitTable'

describe('inventoryTransitQuery', () => {
  it('round-trips inventory filters and sorts through search params', () => {
    const filters = {
      ...emptyInventoryFilters,
      query: '土维',
      warehouseIds: ['WH-1', 'WH-2'],
      productIds: ['SKU-001'],
      statuses: ['normal'],
      onHand: { op: 'gte' as const, value: '10' },
      balanceDate: { from: '2026-09-01', to: '2026-09-30' },
    }
    const sort = [{ field: 'onHand' as const, direction: 'desc' as const }]
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(inventoryTableStateUpdates(filters, sort))) {
      if (value != null) params.set(key, value)
    }

    expect(readInventoryTableState(`?${params.toString()}`)).toEqual({ filters, sort })
  })

  it('ignores and clears retired inventory quantity filters from copied URLs', () => {
    expect(readInventoryTableState('?invAlloc=gte:10&invAvail=lte:20')).toEqual({
      filters: emptyInventoryFilters,
      sort: defaultInventorySorts,
    })
    expect(inventoryTableStateUpdates(emptyInventoryFilters, defaultInventorySorts)).toMatchObject({ invAlloc: null, invAvail: null })
  })

  it('omits default inventory sort and restores it when the param is absent', () => {
    expect(inventoryTableStateUpdates(emptyInventoryFilters, defaultInventorySorts).invSort).toBeNull()
    expect(readInventoryTableState('').sort).toEqual(defaultInventorySorts)
  })

  it('round-trips transit filters and sorts through search params', () => {
    const filters = {
      ...emptyTransitFilters,
      query: '上海',
      productIds: ['SKU-001'],
      warehouseIds: ['WH-001'],
      weekKeys: ['2026-W36'],
      quantity: { op: 'between' as const, min: '1', max: '80' },
      availableDate: { from: '2026-09-06' },
    }
    const sort = [{ field: 'quantity' as const, direction: 'asc' as const }]
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(transitTableStateUpdates(filters, sort))) {
      if (value != null) params.set(key, value)
    }

    expect(readTransitTableState(`?${params.toString()}`)).toEqual({ filters, sort })
  })

  it('omits default transit sort and restores it when the param is absent', () => {
    expect(transitTableStateUpdates(emptyTransitFilters, defaultTransitSorts).trSort).toBeNull()
    expect(readTransitTableState('').sort).toEqual(defaultTransitSorts)
  })
})
