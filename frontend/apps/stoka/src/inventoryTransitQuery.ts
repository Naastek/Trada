import { replaceSearchParams, type SearchParamUpdates } from '@trada/shared/navigationState'
import {
  defaultInventorySorts,
  emptyInventoryFilters,
  inventorySortFields,
  type InventoryTableFilters,
  type InventoryTableSort,
} from './inventoryTable'
import {
  parseDateFilter,
  parseIdList,
  parseNumberFilter,
  parseSortStack,
  serializeDateFilter,
  serializeIdList,
  serializeNumberFilter,
  serializeSortStack,
} from './tableColumnFilters'
import {
  defaultTransitSorts,
  emptyTransitFilters,
  transitSortFields,
  type TransitTableFilters,
  type TransitTableSort,
} from './transitTable'

const inventoryQueryKeys = [
  'invQ',
  'invWh',
  'invPr',
  'invSt',
  'invOnHand',
  'invAlloc',
  'invAvail',
  'invBal',
  'invUpd',
  'invSort',
] as const

const transitQueryKeys = [
  'trQ',
  'trPr',
  'trWh',
  'trWeek',
  'trAvail',
  'trQty',
  'trSnap',
  'trSort',
] as const

function searchParams(search?: string) {
  return new URLSearchParams(search ?? (typeof window === 'undefined' ? '' : window.location.search))
}

export function readInventoryTableState(search?: string): {
  filters: InventoryTableFilters
  sort: InventoryTableSort[]
} {
  const params = searchParams(search)
  return {
    filters: {
      query: params.get('invQ') ?? '',
      warehouseIds: parseIdList(params.get('invWh')),
      productIds: parseIdList(params.get('invPr')),
      statuses: parseIdList(params.get('invSt')),
      onHand: parseNumberFilter(params.get('invOnHand')),
      allocated: parseNumberFilter(params.get('invAlloc')),
      available: parseNumberFilter(params.get('invAvail')),
      balanceDate: parseDateFilter(params.get('invBal')),
      updated: parseDateFilter(params.get('invUpd')),
    },
    sort: parseSortStack(params.get('invSort'), inventorySortFields, defaultInventorySorts),
  }
}

export function inventoryTableStateUpdates(
  filters: InventoryTableFilters,
  sort: readonly InventoryTableSort[],
): SearchParamUpdates {
  return {
    invQ: filters.query.trim() || null,
    invWh: serializeIdList(filters.warehouseIds),
    invPr: serializeIdList(filters.productIds),
    invSt: serializeIdList(filters.statuses),
    invOnHand: serializeNumberFilter(filters.onHand),
    invAlloc: serializeNumberFilter(filters.allocated),
    invAvail: serializeNumberFilter(filters.available),
    invBal: serializeDateFilter(filters.balanceDate),
    invUpd: serializeDateFilter(filters.updated),
    invSort: serializeSortStack(sort, defaultInventorySorts),
  }
}

export function readTransitTableState(search?: string): {
  filters: TransitTableFilters
  sort: TransitTableSort[]
} {
  const params = searchParams(search)
  return {
    filters: {
      query: params.get('trQ') ?? '',
      productIds: parseIdList(params.get('trPr')),
      warehouseIds: parseIdList(params.get('trWh')),
      weekKeys: parseIdList(params.get('trWeek')),
      availableDate: parseDateFilter(params.get('trAvail')),
      quantity: parseNumberFilter(params.get('trQty')),
      snapshotDate: parseDateFilter(params.get('trSnap')),
    },
    sort: parseSortStack(params.get('trSort'), transitSortFields, defaultTransitSorts),
  }
}

export function transitTableStateUpdates(
  filters: TransitTableFilters,
  sort: readonly TransitTableSort[],
): SearchParamUpdates {
  return {
    trQ: filters.query.trim() || null,
    trPr: serializeIdList(filters.productIds),
    trWh: serializeIdList(filters.warehouseIds),
    trWeek: serializeIdList(filters.weekKeys),
    trAvail: serializeDateFilter(filters.availableDate),
    trQty: serializeNumberFilter(filters.quantity),
    trSnap: serializeDateFilter(filters.snapshotDate),
    trSort: serializeSortStack(sort, defaultTransitSorts),
  }
}

export function replaceInventoryTransitSearchParams(
  updates: SearchParamUpdates,
) {
  replaceSearchParams(updates)
}

export function clearInventoryTableQuery() {
  return Object.fromEntries(inventoryQueryKeys.map((key) => [key, null])) as SearchParamUpdates
}

export function clearTransitTableQuery() {
  return Object.fromEntries(transitQueryKeys.map((key) => [key, null])) as SearchParamUpdates
}

export function resetInventoryTableState() {
  return {
    filters: emptyInventoryFilters,
    sort: defaultInventorySorts,
  }
}

export function resetTransitTableState() {
  return {
    filters: emptyTransitFilters,
    sort: defaultTransitSorts,
  }
}
