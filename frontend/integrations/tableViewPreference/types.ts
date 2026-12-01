export const TABLE_VIEW_SCHEMA_VERSION = 1

export type TableViewSortDirection = 'asc' | 'desc'

export type TableViewFilterOperator =
  | 'eq'
  | 'neq'
  | 'contains'
  | 'not_contains'
  | 'in'
  | 'not_in'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  | 'empty'
  | 'not_empty'

export type TableViewFilterConjunction = 'and' | 'or'
export type TableViewDensity = 'compact' | 'comfortable'
export type TableViewFilterPrimitive = string | number | boolean | null

export interface TableViewSortRule {
  field: string
  direction: TableViewSortDirection
}

export interface TableViewFilterRule {
  id?: string
  field: string
  operator: TableViewFilterOperator
  value?: TableViewFilterPrimitive | TableViewFilterPrimitive[]
}

export interface TableViewColumnPreference {
  visible?: boolean
  pixelWidth?: number
  pinned?: boolean
}

export interface TableViewColumnConfig {
  order?: string[]
  hidden?: string[]
  pinned?: string[]
  widths?: Record<string, number>
  columns?: Record<string, TableViewColumnPreference>
}

export interface TableViewConfig {
  search?: string
  filters?: TableViewFilterRule[]
  filterConjunction?: TableViewFilterConjunction
  sorts?: TableViewSortRule[]
  groupBy?: string[]
  frozenColumns?: string[]
  frozenCount?: number
  columnConfig?: TableViewColumnConfig
  density?: TableViewDensity
}

export interface SavedTableView {
  id: string
  name: string
  config: TableViewConfig
  isDefault?: boolean
  createdAt?: string
  updatedAt?: string
}

export interface TableViewTableState {
  schemaVersion: number
  activeViewId: string | null
  views: SavedTableView[]
  workingConfig?: TableViewConfig
}

export interface TableViewPreferenceSnapshot {
  tableId: string
  schemaVersion: number
  state: TableViewTableState
  revision: number
  updatedAt: string | null
}

/**
 * Snapshot exposed to UI tables (e.g. upgraded `@trada/ui` `<DataTable>`).
 */
export interface TableViewPersistenceSnapshot {
  tableId: string
  state: TableViewTableState
  revision: number | null
  ready: boolean
  saving: boolean
  syncing: boolean
  readOnly: boolean
  readOnlyReason?: string
  previewMode: boolean
  uncertain: boolean
  revisionKnown: boolean
  conflictRecovered: boolean
  error: string | null
  silentError?: boolean
  revoked: boolean
  notifyRevocation: boolean
  localOnlyRevocation: boolean
}

/**
 * Framework-agnostic persistence adapter interface for `<DataTable>` and custom tables.
 */
export interface TableViewPersistenceAdapter {
  readonly tableId: string
  getSnapshot: () => TableViewPersistenceSnapshot
  subscribe: (listener: () => void) => () => void
  saveState: (nextState: TableViewTableState) => void
  resetState: () => void
  refresh: () => Promise<void>
  retry: () => void
}

const TABLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const FILTER_OPERATORS = new Set<string>([
  'eq',
  'neq',
  'contains',
  'not_contains',
  'in',
  'not_in',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'empty',
  'not_empty',
])

export function isValidTableId(value: unknown): value is string {
  return typeof value === 'string' && TABLE_ID_PATTERN.test(value)
}

export function createEmptyTableViewState(schemaVersion = TABLE_VIEW_SCHEMA_VERSION): TableViewTableState {
  return {
    schemaVersion,
    activeViewId: null,
    views: [],
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeColumnConfig(
  raw: unknown,
  allowedKeys: ReadonlySet<string> | null,
): TableViewColumnConfig | undefined {
  if (!isPlainRecord(raw)) return undefined
  const keepKey = (key: string) => !allowedKeys || allowedKeys.has(key)
  const next: TableViewColumnConfig = {}

  if (Array.isArray(raw.order)) {
    const order: string[] = []
    const seen = new Set<string>()
    for (const item of raw.order) {
      if (typeof item === 'string' && keepKey(item) && !seen.has(item)) {
        seen.add(item)
        order.push(item)
      }
    }
    if (order.length > 0) next.order = order
  }

  if (Array.isArray(raw.hidden)) {
    const hidden: string[] = []
    const seen = new Set<string>()
    for (const item of raw.hidden) {
      if (typeof item === 'string' && keepKey(item) && !seen.has(item)) {
        seen.add(item)
        hidden.push(item)
      }
    }
    if (hidden.length > 0) next.hidden = hidden
  }

  if (Array.isArray(raw.pinned)) {
    const pinned: string[] = []
    const seen = new Set<string>()
    for (const item of raw.pinned) {
      if (typeof item === 'string' && keepKey(item) && !seen.has(item)) {
        seen.add(item)
        pinned.push(item)
      }
    }
    if (pinned.length > 0) next.pinned = pinned
  }

  if (isPlainRecord(raw.widths)) {
    const widths: Record<string, number> = {}
    for (const [key, width] of Object.entries(raw.widths)) {
      if (keepKey(key) && typeof width === 'number' && Number.isFinite(width) && width >= 24 && width <= 2400) {
        widths[key] = width
      }
    }
    if (Object.keys(widths).length > 0) next.widths = widths
  }

  if (isPlainRecord(raw.columns)) {
    const columns: Record<string, TableViewColumnPreference> = {}
    for (const [key, pref] of Object.entries(raw.columns)) {
      if (!keepKey(key) || !isPlainRecord(pref)) continue
      const cleanPref: TableViewColumnPreference = {}
      if (typeof pref.visible === 'boolean') cleanPref.visible = pref.visible
      if (typeof pref.pinned === 'boolean') cleanPref.pinned = pref.pinned
      if (typeof pref.pixelWidth === 'number' && Number.isFinite(pref.pixelWidth) && pref.pixelWidth >= 24 && pref.pixelWidth <= 2400) {
        cleanPref.pixelWidth = pref.pixelWidth
      }
      if (Object.keys(cleanPref).length > 0) columns[key] = cleanPref
    }
    if (Object.keys(columns).length > 0) next.columns = columns
  }

  return Object.keys(next).length > 0 ? next : undefined
}

function sanitizeConfig(
  raw: unknown,
  allowedKeys: ReadonlySet<string> | null,
): TableViewConfig {
  if (!isPlainRecord(raw)) return {}
  const keepKey = (key: string) => !allowedKeys || allowedKeys.has(key)
  const next: TableViewConfig = {}

  if (typeof raw.search === 'string') next.search = raw.search
  if (raw.filterConjunction === 'and' || raw.filterConjunction === 'or') {
    next.filterConjunction = raw.filterConjunction
  }
  if (raw.density === 'compact' || raw.density === 'comfortable') {
    next.density = raw.density
  }

  if (Array.isArray(raw.filters)) {
    const filters: TableViewFilterRule[] = []
    for (const item of raw.filters) {
      if (!isPlainRecord(item)) continue
      if (typeof item.field !== 'string' || !keepKey(item.field)) continue
      if (typeof item.operator !== 'string' || !FILTER_OPERATORS.has(item.operator)) continue
      const rule: TableViewFilterRule = {
        ...(typeof item.id === 'string' && item.id.length > 0 ? { id: item.id } : {}),
        field: item.field,
        operator: item.operator as TableViewFilterOperator,
      }
      if (item.value !== undefined) {
        rule.value = item.value as TableViewFilterRule['value']
      }
      filters.push(rule)
    }
    if (filters.length > 0) next.filters = filters
  }

  if (Array.isArray(raw.sorts)) {
    const sorts: TableViewSortRule[] = []
    const seen = new Set<string>()
    for (const item of raw.sorts) {
      if (!isPlainRecord(item)) continue
      if (typeof item.field !== 'string' || !keepKey(item.field) || seen.has(item.field)) continue
      if (item.direction !== 'asc' && item.direction !== 'desc') continue
      seen.add(item.field)
      sorts.push({ field: item.field, direction: item.direction })
    }
    if (sorts.length > 0) next.sorts = sorts
  }

  if (Array.isArray(raw.groupBy)) {
    const groupBy: string[] = []
    const seen = new Set<string>()
    for (const field of raw.groupBy) {
      if (typeof field === 'string' && keepKey(field) && !seen.has(field)) {
        seen.add(field)
        groupBy.push(field)
      }
    }
    if (groupBy.length > 0) next.groupBy = groupBy
  }

  if (Array.isArray(raw.frozenColumns)) {
    const frozenColumns: string[] = []
    const seen = new Set<string>()
    for (const field of raw.frozenColumns) {
      if (typeof field === 'string' && keepKey(field) && !seen.has(field)) {
        seen.add(field)
        frozenColumns.push(field)
      }
    }
    if (frozenColumns.length > 0) next.frozenColumns = frozenColumns
  }

  if (typeof raw.frozenCount === 'number' && Number.isSafeInteger(raw.frozenCount) && raw.frozenCount >= 0) {
    next.frozenCount = raw.frozenCount
  }

  const columnConfig = sanitizeColumnConfig(raw.columnConfig, allowedKeys)
  if (columnConfig) next.columnConfig = columnConfig

  return next
}

/**
 * Normalizes a persisted or untrusted table view state and strips columns that
 * no longer exist or are no longer permitted for the current user.
 */
export function normalizeTableViewState(
  raw: unknown,
  options?: { validColumnKeys?: readonly string[] },
): TableViewTableState {
  if (!isPlainRecord(raw)) return createEmptyTableViewState()
  const allowedKeys = options?.validColumnKeys ? new Set(options.validColumnKeys) : null
  const views: SavedTableView[] = []
  const seenViewIds = new Set<string>()

  if (Array.isArray(raw.views)) {
    for (const item of raw.views) {
      if (!isPlainRecord(item)) continue
      if (typeof item.id !== 'string' || item.id.trim().length === 0 || seenViewIds.has(item.id)) continue
      if (typeof item.name !== 'string' || item.name.trim().length === 0) continue
      seenViewIds.add(item.id)
      views.push({
        id: item.id,
        name: item.name.trim(),
        config: sanitizeConfig(item.config, allowedKeys),
        ...(typeof item.isDefault === 'boolean' ? { isDefault: item.isDefault } : {}),
        ...(typeof item.createdAt === 'string' ? { createdAt: item.createdAt } : {}),
        ...(typeof item.updatedAt === 'string' ? { updatedAt: item.updatedAt } : {}),
      })
    }
  }

  const activeViewId =
    typeof raw.activeViewId === 'string' && seenViewIds.has(raw.activeViewId) ? raw.activeViewId : null
  const workingConfig = raw.workingConfig !== undefined ? sanitizeConfig(raw.workingConfig, allowedKeys) : undefined

  return {
    schemaVersion: TABLE_VIEW_SCHEMA_VERSION,
    activeViewId,
    views,
    ...(workingConfig !== undefined ? { workingConfig } : {}),
  }
}

export function isValidTableViewStateShape(raw: unknown): raw is TableViewTableState {
  if (!isPlainRecord(raw)) return false
  if (raw.schemaVersion !== TABLE_VIEW_SCHEMA_VERSION) return false
  if (raw.activeViewId !== null && typeof raw.activeViewId !== 'string') return false
  if (!Array.isArray(raw.views)) return false
  const seen = new Set<string>()
  for (const item of raw.views) {
    if (!isPlainRecord(item)) return false
    if (typeof item.id !== 'string' || item.id.length === 0 || seen.has(item.id)) return false
    if (typeof item.name !== 'string' || item.name.trim().length === 0) return false
    if (!isPlainRecord(item.config)) return false
    seen.add(item.id)
  }
  if (raw.activeViewId !== null && !seen.has(raw.activeViewId)) return false
  if (raw.workingConfig !== undefined && !isPlainRecord(raw.workingConfig)) return false
  return true
}
