import type { DataTableColumn, TableColumnSettingsState, TableSortOrder, TableSortStack } from './tableModel'

export const TABLE_VIEW_SCHEMA_VERSION = 1

export type DataTableViewMode = 'off' | 'full' | 'compact'

export type DataTableViewProcessingMode = 'client' | 'manual'

export type TableViewFilterOperator =
  | 'contains'
  | 'notContains'
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'isEmpty'
  | 'isNotEmpty'

export interface TableViewFilterCondition {
  id: string
  field: string
  op: TableViewFilterOperator
  value: string
}

export interface TableViewConfig {
  search: string
  filters: TableViewFilterCondition[]
  groupBy: string | null
  sorts: TableSortStack
  frozenCols: string[]
  hiddenCols: string[]
  colOrder: string[]
  columnWidths?: Record<string, number>
}

export interface TableViewDefinition {
  id: string
  name: string
  isPreset?: boolean
  config: TableViewConfig
}

export interface TableViewSnapshot {
  schemaVersion: number
  tableId: string
  activeViewId: string
  views: TableViewDefinition[]
  revision?: number
  updatedAt?: string
}

export type TableViewSyncState =
  | 'idle'
  | 'loading'
  | 'synced'
  | 'saving'
  | 'local-only'
  | 'readonly'
  | 'error'

export interface TableViewPersistenceAdapter {
  /** Synchronous local cache read for zero-flicker first paint. */
  readLocal?: (tableId: string) => TableViewSnapshot | null
  /** Synchronous local cache write. */
  writeLocal?: (tableId: string, snapshot: TableViewSnapshot) => void
  /** Async remote/account load (e.g. PassAuth preference API). */
  load: (tableId: string) => Promise<TableViewSnapshot | null>
  /** Async remote/account save. May return updated snapshot with server revision. */
  save: (tableId: string, snapshot: TableViewSnapshot) => Promise<TableViewSnapshot | void>
  /** Read-only guard (e.g. impersonation/preview): allow local session exploration without persisting. */
  readOnly?: boolean
  /** Optional display label for current user shown in sync indicator. */
  userLabel?: string
}

export interface TableViewProtection {
  /** Inline editing active: locks column order, visibility, grouping and view switching to preserve input focus. */
  inlineEditing?: boolean
  /** Lock column drag-and-drop & manual reorder. */
  lockColumnOrder?: boolean
  /** Lock column show/hide. */
  lockColumnVisibility?: boolean
  /** Lock row grouping. */
  lockGrouping?: boolean
  /** Lock column freezing. */
  lockFreeze?: boolean
  /** Lock sorting. */
  lockSorting?: boolean
  /** Lock view switching / saving. */
  lockViews?: boolean
  /** Block persistent writes while allowing in-memory exploration. */
  readOnlyPersistence?: boolean
}

export interface ResolvedTableViewProtection {
  inlineEditing: boolean
  lockColumnOrder: boolean
  lockColumnVisibility: boolean
  lockGrouping: boolean
  lockFreeze: boolean
  lockSorting: boolean
  lockViews: boolean
  readOnlyPersistence: boolean
}

export interface TableViewPresetInput {
  id: string
  name: string
  config?: Partial<TableViewConfig>
}

export interface ProcessedTableRows<Row> {
  rows: Row[]
  total: number
  sourceTotal: number
  grouped: boolean
  groupCounts: ReadonlyMap<string, number>
  groupRowsMap: ReadonlyMap<string, Row[]>
}

const NON_DATA_WIDTHS = new Set(['actions', 'wide-actions', 'compact-control'])

export const TABLE_VIEW_FILTER_OPERATOR_LABELS: Record<TableViewFilterOperator, string> = {
  contains: '包含',
  notContains: '不包含',
  eq: '等于',
  neq: '不等于',
  gt: '大于',
  gte: '大于等于',
  lt: '小于',
  lte: '小于等于',
  isEmpty: '为空',
  isNotEmpty: '不为空',
}

export function resolveTableViewProtection(
  protection?: TableViewProtection,
  adapterReadOnly?: boolean,
): ResolvedTableViewProtection {
  const inlineEditing = Boolean(protection?.inlineEditing)
  return {
    inlineEditing,
    lockColumnOrder: protection?.lockColumnOrder ?? inlineEditing,
    lockColumnVisibility: protection?.lockColumnVisibility ?? inlineEditing,
    lockGrouping: protection?.lockGrouping ?? inlineEditing,
    lockFreeze: protection?.lockFreeze ?? false,
    lockSorting: protection?.lockSorting ?? false,
    lockViews: protection?.lockViews ?? inlineEditing,
    readOnlyPersistence: Boolean(protection?.readOnlyPersistence || adapterReadOnly),
  }
}

export function isActionLikeColumn<Row>(column: DataTableColumn<Row>): boolean {
  return Boolean(column.pinnedEnd || (column.width && NON_DATA_WIDTHS.has(column.width)))
}

export function inferColumnFilterType<Row>(column: DataTableColumn<Row>): 'text' | 'enum' | 'number' | 'date' {
  if (column.filterType) return column.filterType
  if (column.filterOptions && column.filterOptions.length > 0) return 'enum'
  if (column.numeric || column.width === 'quantity' || column.width === 'amount') return 'number'
  if (column.width === 'date') return 'date'
  if (column.width === 'status') return 'enum'
  return 'text'
}

export function operatorsForFilterType(filterType: 'text' | 'enum' | 'number' | 'date'): TableViewFilterOperator[] {
  if (filterType === 'number') return ['gt', 'gte', 'lt', 'lte', 'eq', 'neq', 'isEmpty', 'isNotEmpty']
  if (filterType === 'enum') return ['eq', 'neq', 'isEmpty', 'isNotEmpty']
  if (filterType === 'date') return ['eq', 'gte', 'lte', 'neq', 'isEmpty', 'isNotEmpty']
  return ['contains', 'notContains', 'eq', 'neq', 'isEmpty', 'isNotEmpty']
}

export function extractColumnRawValue<Row>(row: Row, column: DataTableColumn<Row>): unknown {
  if (column.getValue) return column.getValue(row)
  if (row && typeof row === 'object') {
    return (row as Record<string, unknown>)[column.key]
  }
  return undefined
}

export function isColumnSearchable<Row>(column: DataTableColumn<Row>): boolean {
  return column.searchable ?? !isActionLikeColumn(column)
}

export function isColumnFilterable<Row>(column: DataTableColumn<Row>): boolean {
  return column.filterable ?? !isActionLikeColumn(column)
}

export function isColumnSortable<Row>(column: DataTableColumn<Row>): boolean {
  return column.sortable ?? !isActionLikeColumn(column)
}

export function isColumnGroupable<Row>(column: DataTableColumn<Row>): boolean {
  return column.groupable ?? !isActionLikeColumn(column)
}

export function isColumnHideable<Row>(column: DataTableColumn<Row>): boolean {
  if (column.required) return false
  return column.hideable ?? true
}

export function isColumnFreezable<Row>(column: DataTableColumn<Row>): boolean {
  if (column.pinnedEnd) return false
  return column.freezable ?? true
}

export function isColumnDraggable<Row>(column: DataTableColumn<Row>): boolean {
  if (column.pinnedEnd) return false
  return column.draggable ?? true
}

export function createDefaultTableViewConfig<Row>(columns: readonly DataTableColumn<Row>[]): TableViewConfig {
  return {
    search: '',
    filters: [],
    groupBy: null,
    sorts: [],
    frozenCols: columns.filter((col) => Boolean(col.pinned) && !col.pinnedEnd).map((col) => col.key),
    hiddenCols: [],
    colOrder: columns.map((col) => col.key),
    columnWidths: {},
  }
}

export function cloneTableViewConfig(config: TableViewConfig): TableViewConfig {
  return {
    search: config.search,
    filters: config.filters.map((item) => ({ ...item })),
    groupBy: config.groupBy,
    sorts: config.sorts.map((item) => ({ ...item })),
    frozenCols: [...config.frozenCols],
    hiddenCols: [...config.hiddenCols],
    colOrder: [...config.colOrder],
    columnWidths: config.columnWidths ? { ...config.columnWidths } : {},
  }
}

export function reconcileTableViewConfig<Row>(
  columns: readonly DataTableColumn<Row>[],
  input?: Partial<TableViewConfig> | null,
): TableViewConfig {
  const defaults = createDefaultTableViewConfig(columns)
  if (!input) return defaults

  const columnMap = new Map(columns.map((col) => [col.key, col]))
  const knownKeys = new Set(columns.map((col) => col.key))

  const seenOrder = new Set<string>()
  const colOrder: string[] = []
  for (const key of input.colOrder ?? []) {
    if (knownKeys.has(key) && !seenOrder.has(key)) {
      seenOrder.add(key)
      colOrder.push(key)
    }
  }
  for (const col of columns) {
    if (!seenOrder.has(col.key)) {
      seenOrder.add(col.key)
      colOrder.push(col.key)
    }
  }

  const hiddenSet = new Set<string>()
  for (const key of input.hiddenCols ?? []) {
    const col = columnMap.get(key)
    if (col && isColumnHideable(col)) hiddenSet.add(key)
  }

  const frozenSet = new Set<string>()
  const frozenCols: string[] = []
  for (const key of input.frozenCols ?? []) {
    const col = columnMap.get(key)
    if (col && isColumnFreezable(col) && !hiddenSet.has(key) && !frozenSet.has(key)) {
      frozenSet.add(key)
      frozenCols.push(key)
    }
  }

  const sorts: TableSortStack = []
  const seenSortFields = new Set<string>()
  for (const entry of input.sorts ?? []) {
    if (!entry || !knownKeys.has(entry.field) || seenSortFields.has(entry.field)) continue
    if (entry.direction !== 'asc' && entry.direction !== 'desc') continue
    seenSortFields.add(entry.field)
    sorts.push({ field: entry.field, direction: entry.direction })
  }

  const filters: TableViewFilterCondition[] = []
  for (let index = 0; index < (input.filters ?? []).length; index += 1) {
    const item = input.filters?.[index]
    if (!item || !knownKeys.has(item.field)) continue
    const op = item.op in TABLE_VIEW_FILTER_OPERATOR_LABELS ? item.op : 'contains'
    filters.push({
      id: item.id || `flt-${index}-${item.field}`,
      field: item.field,
      op,
      value: typeof item.value === 'string' ? item.value : String(item.value ?? ''),
    })
  }

  const groupByCol = input.groupBy ? columnMap.get(input.groupBy) : undefined
  const groupBy = groupByCol && isColumnGroupable(groupByCol) ? groupByCol.key : null

  const columnWidths: Record<string, number> = {}
  if (input.columnWidths) {
    for (const [key, width] of Object.entries(input.columnWidths)) {
      if (knownKeys.has(key) && typeof width === 'number' && Number.isFinite(width) && width > 0) {
        columnWidths[key] = Math.round(width)
      }
    }
  }

  return {
    search: typeof input.search === 'string' ? input.search : '',
    filters,
    groupBy,
    sorts,
    frozenCols,
    hiddenCols: [...hiddenSet],
    colOrder,
    columnWidths,
  }
}

export function buildPresetViews<Row>(
  columns: readonly DataTableColumn<Row>[],
  presetViews?: readonly TableViewPresetInput[],
): TableViewDefinition[] {
  if (!presetViews || presetViews.length === 0) {
    return [
      {
        id: 'default',
        name: '全部记录',
        isPreset: true,
        config: createDefaultTableViewConfig(columns),
      },
    ]
  }
  return presetViews.map((preset) => ({
    id: preset.id,
    name: preset.name,
    isPreset: true,
    config: reconcileTableViewConfig(columns, preset.config),
  }))
}

export function reconcileTableViewSnapshot<Row>(
  tableId: string,
  columns: readonly DataTableColumn<Row>[],
  presetViews: readonly TableViewDefinition[],
  saved?: TableViewSnapshot | null,
): TableViewSnapshot {
  if (!saved || !Array.isArray(saved.views) || saved.views.length === 0) {
    return {
      schemaVersion: TABLE_VIEW_SCHEMA_VERSION,
      tableId,
      activeViewId: presetViews[0]?.id ?? 'default',
      views: presetViews.map((view) => ({ ...view, config: cloneTableViewConfig(view.config) })),
    }
  }

  const presetMap = new Map(presetViews.map((view) => [view.id, view]))
  const reconciledViews: TableViewDefinition[] = []
  const seenIds = new Set<string>()

  for (const view of saved.views) {
    if (!view || typeof view.id !== 'string' || !view.id.trim() || seenIds.has(view.id)) continue
    seenIds.add(view.id)
    const preset = presetMap.get(view.id)
    reconciledViews.push({
      id: view.id,
      name: typeof view.name === 'string' && view.name.trim() ? view.name.trim() : (preset?.name ?? '未命名视图'),
      isPreset: Boolean(preset || view.isPreset),
      config: reconcileTableViewConfig(columns, view.config),
    })
  }

  // Ensure any newly introduced preset view is available
  for (const preset of presetViews) {
    if (!seenIds.has(preset.id)) {
      seenIds.add(preset.id)
      reconciledViews.unshift({
        ...preset,
        config: cloneTableViewConfig(preset.config),
      })
    }
  }

  if (reconciledViews.length === 0) {
    reconciledViews.push(...presetViews.map((view) => ({ ...view, config: cloneTableViewConfig(view.config) })))
  }

  const activeViewId = reconciledViews.some((v) => v.id === saved.activeViewId)
    ? saved.activeViewId
    : reconciledViews[0].id

  return {
    schemaVersion: TABLE_VIEW_SCHEMA_VERSION,
    tableId,
    activeViewId,
    views: reconciledViews,
    revision: saved.revision,
    updatedAt: saved.updatedAt,
  }
}

export function isTableViewConfigEqual(left: TableViewConfig, right: TableViewConfig): boolean {
  if (left.search !== right.search) return false
  if (left.groupBy !== right.groupBy) return false
  if (left.sorts.length !== right.sorts.length) return false
  for (let i = 0; i < left.sorts.length; i += 1) {
    if (left.sorts[i].field !== right.sorts[i].field || left.sorts[i].direction !== right.sorts[i].direction) {
      return false
    }
  }
  if (left.filters.length !== right.filters.length) return false
  for (let i = 0; i < left.filters.length; i += 1) {
    const lf = left.filters[i]
    const rf = right.filters[i]
    if (lf.field !== rf.field || lf.op !== rf.op || lf.value !== rf.value) return false
  }
  if (left.frozenCols.length !== right.frozenCols.length) return false
  for (let i = 0; i < left.frozenCols.length; i += 1) {
    if (left.frozenCols[i] !== right.frozenCols[i]) return false
  }
  if (left.hiddenCols.length !== right.hiddenCols.length) return false
  for (let i = 0; i < left.hiddenCols.length; i += 1) {
    if (left.hiddenCols[i] !== right.hiddenCols[i]) return false
  }
  if (left.colOrder.length !== right.colOrder.length) return false
  for (let i = 0; i < left.colOrder.length; i += 1) {
    if (left.colOrder[i] !== right.colOrder[i]) return false
  }
  const lw = left.columnWidths ?? {}
  const rw = right.columnWidths ?? {}
  const lKeys = Object.keys(lw)
  const rKeys = Object.keys(rw)
  if (lKeys.length !== rKeys.length) return false
  for (const key of lKeys) {
    if (lw[key] !== rw[key]) return false
  }
  return true
}

export function countActiveTableFilters(filters: readonly TableViewFilterCondition[]): number {
  return filters.filter((item) => {
    if (!item.field) return false
    if (item.op === 'isEmpty' || item.op === 'isNotEmpty') return true
    return item.value.trim() !== ''
  }).length
}

export function tableViewConfigToColumnSettings(config: TableViewConfig): TableColumnSettingsState {
  const hiddenSet = new Set(config.hiddenCols)
  const frozenSet = new Set(config.frozenCols)
  const columns: Record<string, { visible?: boolean; pinned?: boolean; pixelWidth?: number }> = {}

  for (const key of config.colOrder) {
    columns[key] = {
      visible: !hiddenSet.has(key),
      pinned: frozenSet.has(key),
      ...(config.columnWidths?.[key] !== undefined ? { pixelWidth: config.columnWidths[key] } : {}),
    }
  }

  return {
    order: config.colOrder,
    columns,
  }
}

export function reorderColumnKey(order: readonly string[], fromKey: string, toKey: string): string[] {
  if (!fromKey || !toKey || fromKey === toKey) return [...order]
  const next = [...order]
  const fromIndex = next.indexOf(fromKey)
  const toIndex = next.indexOf(toKey)
  if (fromIndex < 0 || toIndex < 0) return next
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return next
}

export function stepColumnKey(order: readonly string[], key: string, delta: -1 | 1): string[] {
  const next = [...order]
  const index = next.indexOf(key)
  const target = index + delta
  if (index < 0 || target < 0 || target >= next.length) return next
  const [moved] = next.splice(index, 1)
  next.splice(target, 0, moved)
  return next
}

export function toggleSortInStack(sorts: TableSortStack, field: string): TableSortStack {
  const next = sorts.map((item) => ({ ...item }))
  const index = next.findIndex((item) => item.field === field)
  if (index < 0) {
    next.push({ field, direction: 'asc' })
  } else if (next[index].direction === 'asc') {
    next[index].direction = 'desc'
  } else {
    next.splice(index, 1)
  }
  return next
}

export function setPrimarySortInStack(sorts: TableSortStack, field: string, direction: TableSortOrder): TableSortStack {
  return [{ field, direction }, ...sorts.filter((item) => item.field !== field)]
}

const SHANGHAI_YMD_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function extractDateFilterKey(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null
  if (raw instanceof Date) {
    return Number.isFinite(raw.getTime()) ? SHANGHAI_YMD_FORMATTER.format(raw) : null
  }
  const text = String(raw).trim()
  if (!text) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  const parsed = Date.parse(text)
  if (Number.isFinite(parsed)) {
    return SHANGHAI_YMD_FORMATTER.format(new Date(parsed))
  }
  const ymdPrefix = text.match(/^(\d{4}-\d{2}-\d{2})/)
  return ymdPrefix ? ymdPrefix[1] : null
}

function matchesCondition<Row>(
  row: Row,
  condition: TableViewFilterCondition,
  column: DataTableColumn<Row>,
): boolean {
  const raw = extractColumnRawValue(row, column)
  const isEmpty = raw === null || raw === undefined || String(raw).trim() === ''
  if (condition.op === 'isEmpty') return isEmpty
  if (condition.op === 'isNotEmpty') return !isEmpty

  const targetStr = condition.value.trim()
  if (targetStr === '') return true

  const filterType = inferColumnFilterType(column)
  if (filterType === 'number') {
    const num = typeof raw === 'number' ? raw : Number(raw)
    const target = Number(targetStr)
    if (!Number.isFinite(target)) return true
    if (!Number.isFinite(num)) return false
    if (condition.op === 'gt') return num > target
    if (condition.op === 'gte') return num >= target
    if (condition.op === 'lt') return num < target
    if (condition.op === 'lte') return num <= target
    if (condition.op === 'eq') return num === target
    if (condition.op === 'neq') return num !== target
  }

  if (filterType === 'date') {
    const dateKey = extractDateFilterKey(raw)
    const targetKey = extractDateFilterKey(targetStr) ?? targetStr
    if (!dateKey) return condition.op === 'neq'
    if (condition.op === 'eq') return dateKey === targetKey
    if (condition.op === 'neq') return dateKey !== targetKey
    if (condition.op === 'gt') return dateKey > targetKey
    if (condition.op === 'gte') return dateKey >= targetKey
    if (condition.op === 'lt') return dateKey < targetKey
    if (condition.op === 'lte') return dateKey <= targetKey
  }

  const rawStr = String(raw ?? '').toLowerCase()
  const needle = targetStr.toLowerCase()
  if (condition.op === 'contains') return rawStr.includes(needle)
  if (condition.op === 'notContains') return !rawStr.includes(needle)
  if (condition.op === 'eq') return rawStr === needle
  if (condition.op === 'neq') return rawStr !== needle
  if (condition.op === 'gt') return rawStr > needle
  if (condition.op === 'gte') return rawStr >= needle
  if (condition.op === 'lt') return rawStr < needle
  if (condition.op === 'lte') return rawStr <= needle
  return true
}

function compareValues(left: unknown, right: unknown): number {
  const leftEmpty = left === null || left === undefined || left === ''
  const rightEmpty = right === null || right === undefined || right === ''
  if (leftEmpty && rightEmpty) return 0
  if (leftEmpty) return 1
  if (rightEmpty) return -1

  if (typeof left === 'number' && typeof right === 'number') {
    return left - right
  }
  const leftNum = Number(left)
  const rightNum = Number(right)
  if (
    typeof left !== 'boolean'
    && typeof right !== 'boolean'
    && Number.isFinite(leftNum)
    && Number.isFinite(rightNum)
    && String(left).trim() !== ''
    && String(right).trim() !== ''
  ) {
    return leftNum - rightNum
  }
  return String(left).localeCompare(String(right), 'zh-CN', { numeric: true })
}

export function processTableRows<Row>(
  rows: readonly Row[],
  columns: readonly DataTableColumn<Row>[],
  config: TableViewConfig,
): ProcessedTableRows<Row> {
  const columnMap = new Map(columns.map((col) => [col.key, col]))
  const searchableColumns = columns.filter(isColumnSearchable)
  let result = [...rows]

  // 1. Global search
  const query = config.search.trim().toLowerCase()
  if (query) {
    result = result.filter((row) =>
      searchableColumns.some((col) => {
        const val = extractColumnRawValue(row, col)
        return val !== null && val !== undefined && String(val).toLowerCase().includes(query)
      }),
    )
  }

  // 2. Multi-condition filters
  for (const condition of config.filters) {
    const col = columnMap.get(condition.field)
    if (!col) continue
    result = result.filter((row) => matchesCondition(row, condition, col))
  }

  // 3. Multi-column sort
  if (config.sorts.length > 0) {
    result.sort((a, b) => {
      for (const sort of config.sorts) {
        const col = columnMap.get(sort.field)
        if (!col) continue
        if (col.sortCompare) {
          const customCmp = col.sortCompare(a, b, sort.direction)
          if (customCmp !== 0) return customCmp
          continue
        }
        const cmp = compareValues(extractColumnRawValue(a, col), extractColumnRawValue(b, col))
        if (cmp !== 0) return sort.direction === 'asc' ? cmp : -cmp
      }
      return 0
    })
  }

  // 4. Grouping: keep rows contiguous per group so DataTable's rowGroupPath renders cleanly
  const groupCol = config.groupBy ? columnMap.get(config.groupBy) : undefined
  if (groupCol) {
    const groupRowsMap = new Map<string, Row[]>()
    for (const row of result) {
      const raw = extractColumnRawValue(row, groupCol)
      const groupVal = raw === null || raw === undefined || String(raw).trim() === '' ? '未分类' : String(raw)
      const list = groupRowsMap.get(groupVal)
      if (list) list.push(row)
      else groupRowsMap.set(groupVal, [row])
    }
    const groupedRows: Row[] = []
    const groupCounts = new Map<string, number>()
    for (const [groupVal, groupRows] of groupRowsMap.entries()) {
      groupCounts.set(groupVal, groupRows.length)
      groupedRows.push(...groupRows)
    }
    return {
      rows: groupedRows,
      total: groupedRows.length,
      sourceTotal: rows.length,
      grouped: true,
      groupCounts,
      groupRowsMap,
    }
  }

  return {
    rows: result,
    total: result.length,
    sourceTotal: rows.length,
    grouped: false,
    groupCounts: new Map(),
    groupRowsMap: new Map(),
  }
}

export interface LocalStorageTableViewAdapterOptions {
  namespace?: string
  userId?: string
  readOnly?: boolean
  userLabel?: string
}

/** Built-in localStorage fallback adapter when no cloud persistence provider is mounted. */
export function createLocalStorageTableViewAdapter(
  options: LocalStorageTableViewAdapterOptions = {},
): TableViewPersistenceAdapter {
  const namespace = options.namespace ?? 'trada:table-views:v1'
  const userId = options.userId ?? 'local'
  const keyFor = (tableId: string) => `${namespace}:${userId}:${tableId}`

  const readLocal = (tableId: string): TableViewSnapshot | null => {
    if (typeof window === 'undefined' || !window.localStorage) return null
    try {
      const raw = window.localStorage.getItem(keyFor(tableId))
      if (!raw) return null
      const parsed = JSON.parse(raw) as TableViewSnapshot
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.views)) return null
      return parsed
    } catch {
      return null
    }
  }

  const writeLocal = (tableId: string, snapshot: TableViewSnapshot): void => {
    if (options.readOnly) return
    if (typeof window === 'undefined' || !window.localStorage) return
    try {
      window.localStorage.setItem(keyFor(tableId), JSON.stringify(snapshot))
    } catch {
      // Ignore storage quota or private-mode failures cleanly.
    }
  }

  return {
    readLocal,
    writeLocal,
    readOnly: options.readOnly,
    userLabel: options.userLabel,
    async load(tableId) {
      return readLocal(tableId)
    },
    async save(tableId, snapshot) {
      writeLocal(tableId, snapshot)
      return snapshot
    },
  }
}
