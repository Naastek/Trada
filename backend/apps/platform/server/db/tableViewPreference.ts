import type { DatabaseSync } from 'node:sqlite'

export const TABLE_VIEW_SCHEMA_VERSION = 1

export const TABLE_VIEW_LIMITS = {
  maxTableIdLength: 128,
  maxTablesPerAccount: 200,
  maxViewsPerTable: 30,
  maxStateBytes: 64 * 1024,
  maxViewIdLength: 64,
  maxViewNameLength: 60,
  maxSearchLength: 200,
  maxFiltersPerView: 30,
  maxFilterIdLength: 64,
  maxFilterValueLength: 200,
  maxFilterArrayItems: 50,
  maxSortsPerView: 10,
  maxGroupByPerView: 5,
  maxColumnsPerView: 120,
  maxColumnKeyLength: 128,
  maxPinnedColumns: 20,
  minPixelWidth: 24,
  maxPixelWidth: 2400,
} as const

export const TABLE_VIEW_SORT_DIRECTIONS = ['asc', 'desc'] as const
export type TableViewSortDirection = typeof TABLE_VIEW_SORT_DIRECTIONS[number]

export const TABLE_VIEW_FILTER_OPERATORS = [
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
] as const
export type TableViewFilterOperator = typeof TABLE_VIEW_FILTER_OPERATORS[number]

export const TABLE_VIEW_FILTER_CONJUNCTIONS = ['and', 'or'] as const
export type TableViewFilterConjunction = typeof TABLE_VIEW_FILTER_CONJUNCTIONS[number]

export const TABLE_VIEW_DENSITIES = ['compact', 'comfortable'] as const
export type TableViewDensity = typeof TABLE_VIEW_DENSITIES[number]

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

export interface TableViewPreferenceSummary {
  tableId: string
  schemaVersion: number
  revision: number
  viewCount: number
  updatedAt: string
}

export type SetTableViewPreferenceResult =
  | { ok: true; snapshot: TableViewPreferenceSnapshot }
  | { ok: false; reason: 'conflict' | 'table_limit_exceeded' | 'account_unavailable' }

export type DeleteTableViewPreferenceResult =
  | { ok: true; snapshot: TableViewPreferenceSnapshot }
  | { ok: false; reason: 'conflict' | 'account_unavailable' }

export type TableViewValidationResult =
  | { ok: true; schemaVersion: number; state: TableViewTableState; stateJson: string }
  | { ok: false; code: 'TABLE_VIEW_INVALID_PAYLOAD' | 'TABLE_VIEW_PAYLOAD_TOO_LARGE'; message: string }

const TABLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const COLUMN_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const VIEW_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const FILTER_OPERATOR_SET = new Set<string>(TABLE_VIEW_FILTER_OPERATORS)
const SORT_DIRECTION_SET = new Set<string>(TABLE_VIEW_SORT_DIRECTIONS)
const FILTER_CONJUNCTION_SET = new Set<string>(TABLE_VIEW_FILTER_CONJUNCTIONS)
const DENSITY_SET = new Set<string>(TABLE_VIEW_DENSITIES)

const ALLOWED_STATE_KEYS = new Set(['schemaVersion', 'activeViewId', 'views', 'workingConfig'])
const ALLOWED_VIEW_KEYS = new Set(['id', 'name', 'config', 'isDefault', 'createdAt', 'updatedAt'])
const ALLOWED_CONFIG_KEYS = new Set([
  'search',
  'filters',
  'filterConjunction',
  'sorts',
  'groupBy',
  'frozenColumns',
  'frozenCount',
  'columnConfig',
  'density',
])
const ALLOWED_FILTER_KEYS = new Set(['id', 'field', 'operator', 'value'])
const ALLOWED_SORT_KEYS = new Set(['field', 'direction'])
const ALLOWED_COLUMN_CONFIG_KEYS = new Set(['order', 'hidden', 'pinned', 'widths', 'columns'])
const ALLOWED_COLUMN_PREF_KEYS = new Set(['visible', 'pixelWidth', 'pinned'])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasOnlyAllowedKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key) || !allowed.has(key)) return false
  }
  return true
}

function isSafeString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength
}

function isColumnKey(value: unknown): value is string {
  return typeof value === 'string' && value.length <= TABLE_VIEW_LIMITS.maxColumnKeyLength && COLUMN_KEY_PATTERN.test(value)
}

function isFilterPrimitive(value: unknown): value is TableViewFilterPrimitive {
  if (value === null || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'string') return value.length <= TABLE_VIEW_LIMITS.maxFilterValueLength
  return false
}

function isValidColumnConfig(value: unknown): value is TableViewColumnConfig {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, ALLOWED_COLUMN_CONFIG_KEYS)) return false

  if (value.order !== undefined) {
    if (!Array.isArray(value.order) || value.order.length > TABLE_VIEW_LIMITS.maxColumnsPerView) return false
    const seen = new Set<string>()
    for (const key of value.order) {
      if (!isColumnKey(key) || seen.has(key)) return false
      seen.add(key)
    }
  }

  if (value.hidden !== undefined) {
    if (!Array.isArray(value.hidden) || value.hidden.length > TABLE_VIEW_LIMITS.maxColumnsPerView) return false
    const seen = new Set<string>()
    for (const key of value.hidden) {
      if (!isColumnKey(key) || seen.has(key)) return false
      seen.add(key)
    }
  }

  if (value.pinned !== undefined) {
    if (!Array.isArray(value.pinned) || value.pinned.length > TABLE_VIEW_LIMITS.maxPinnedColumns) return false
    const seen = new Set<string>()
    for (const key of value.pinned) {
      if (!isColumnKey(key) || seen.has(key)) return false
      seen.add(key)
    }
  }

  if (value.widths !== undefined) {
    if (!isPlainRecord(value.widths)) return false
    const entries = Object.entries(value.widths)
    if (entries.length > TABLE_VIEW_LIMITS.maxColumnsPerView) return false
    for (const [key, width] of entries) {
      if (FORBIDDEN_OBJECT_KEYS.has(key) || !isColumnKey(key)) return false
      if (typeof width !== 'number' || !Number.isFinite(width) || width < TABLE_VIEW_LIMITS.minPixelWidth || width > TABLE_VIEW_LIMITS.maxPixelWidth) {
        return false
      }
    }
  }

  if (value.columns !== undefined) {
    if (!isPlainRecord(value.columns)) return false
    const entries = Object.entries(value.columns)
    if (entries.length > TABLE_VIEW_LIMITS.maxColumnsPerView) return false
    for (const [key, pref] of entries) {
      if (FORBIDDEN_OBJECT_KEYS.has(key) || !isColumnKey(key)) return false
      if (!isPlainRecord(pref) || !hasOnlyAllowedKeys(pref, ALLOWED_COLUMN_PREF_KEYS)) return false
      if (pref.visible !== undefined && typeof pref.visible !== 'boolean') return false
      if (pref.pinned !== undefined && typeof pref.pinned !== 'boolean') return false
      if (
        pref.pixelWidth !== undefined &&
        (typeof pref.pixelWidth !== 'number' ||
          !Number.isFinite(pref.pixelWidth) ||
          pref.pixelWidth < TABLE_VIEW_LIMITS.minPixelWidth ||
          pref.pixelWidth > TABLE_VIEW_LIMITS.maxPixelWidth)
      ) {
        return false
      }
    }
  }

  return true
}

function isValidTableViewConfig(value: unknown): value is TableViewConfig {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, ALLOWED_CONFIG_KEYS)) return false

  if (value.search !== undefined && !isSafeString(value.search, TABLE_VIEW_LIMITS.maxSearchLength)) {
    return false
  }

  if (value.filterConjunction !== undefined && (typeof value.filterConjunction !== 'string' || !FILTER_CONJUNCTION_SET.has(value.filterConjunction))) {
    return false
  }

  if (value.density !== undefined && (typeof value.density !== 'string' || !DENSITY_SET.has(value.density))) {
    return false
  }

  if (value.filters !== undefined) {
    if (!Array.isArray(value.filters) || value.filters.length > TABLE_VIEW_LIMITS.maxFiltersPerView) return false
    for (const rule of value.filters) {
      if (!isPlainRecord(rule) || !hasOnlyAllowedKeys(rule, ALLOWED_FILTER_KEYS)) return false
      if (rule.id !== undefined && (typeof rule.id !== 'string' || rule.id.length === 0 || rule.id.length > TABLE_VIEW_LIMITS.maxFilterIdLength)) {
        return false
      }
      if (!isColumnKey(rule.field)) return false
      if (typeof rule.operator !== 'string' || !FILTER_OPERATOR_SET.has(rule.operator)) return false
      if (rule.value !== undefined) {
        if (Array.isArray(rule.value)) {
          if (rule.value.length > TABLE_VIEW_LIMITS.maxFilterArrayItems) return false
          for (const item of rule.value) {
            if (!isFilterPrimitive(item)) return false
          }
        } else if (!isFilterPrimitive(rule.value)) {
          return false
        }
      }
    }
  }

  if (value.sorts !== undefined) {
    if (!Array.isArray(value.sorts) || value.sorts.length > TABLE_VIEW_LIMITS.maxSortsPerView) return false
    const seenFields = new Set<string>()
    for (const sort of value.sorts) {
      if (!isPlainRecord(sort) || !hasOnlyAllowedKeys(sort, ALLOWED_SORT_KEYS)) return false
      if (!isColumnKey(sort.field) || seenFields.has(sort.field)) return false
      seenFields.add(sort.field)
      if (typeof sort.direction !== 'string' || !SORT_DIRECTION_SET.has(sort.direction)) return false
    }
  }

  if (value.groupBy !== undefined) {
    if (!Array.isArray(value.groupBy) || value.groupBy.length > TABLE_VIEW_LIMITS.maxGroupByPerView) return false
    const seen = new Set<string>()
    for (const field of value.groupBy) {
      if (!isColumnKey(field) || seen.has(field)) return false
      seen.add(field)
    }
  }

  if (value.frozenColumns !== undefined) {
    if (!Array.isArray(value.frozenColumns) || value.frozenColumns.length > TABLE_VIEW_LIMITS.maxPinnedColumns) return false
    const seen = new Set<string>()
    for (const field of value.frozenColumns) {
      if (!isColumnKey(field) || seen.has(field)) return false
      seen.add(field)
    }
  }

  if (value.frozenCount !== undefined) {
    if (
      typeof value.frozenCount !== 'number' ||
      !Number.isSafeInteger(value.frozenCount) ||
      value.frozenCount < 0 ||
      value.frozenCount > TABLE_VIEW_LIMITS.maxPinnedColumns
    ) {
      return false
    }
  }

  if (value.columnConfig !== undefined && !isValidColumnConfig(value.columnConfig)) {
    return false
  }

  return true
}

function isValidSavedTableView(value: unknown): value is SavedTableView {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, ALLOWED_VIEW_KEYS)) return false
  if (typeof value.id !== 'string' || value.id.length > TABLE_VIEW_LIMITS.maxViewIdLength || !VIEW_ID_PATTERN.test(value.id)) {
    return false
  }
  if (typeof value.name !== 'string') return false
  const trimmedName = value.name.trim()
  if (trimmedName.length === 0 || trimmedName.length > TABLE_VIEW_LIMITS.maxViewNameLength) return false
  if (!isValidTableViewConfig(value.config)) return false
  if (value.isDefault !== undefined && typeof value.isDefault !== 'boolean') return false
  if (value.createdAt !== undefined && !isSafeString(value.createdAt, 64)) return false
  if (value.updatedAt !== undefined && !isSafeString(value.updatedAt, 64)) return false
  return true
}

export function isValidTableId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= TABLE_VIEW_LIMITS.maxTableIdLength && TABLE_ID_PATTERN.test(value)
}

export function createEmptyTableViewState(schemaVersion = TABLE_VIEW_SCHEMA_VERSION): TableViewTableState {
  return {
    schemaVersion,
    activeViewId: null,
    views: [],
  }
}

export function createDefaultTableViewSnapshot(tableId: string): TableViewPreferenceSnapshot {
  return {
    tableId,
    schemaVersion: TABLE_VIEW_SCHEMA_VERSION,
    state: createEmptyTableViewState(TABLE_VIEW_SCHEMA_VERSION),
    revision: 0,
    updatedAt: null,
  }
}

export function validateTableViewState(value: unknown): value is TableViewTableState {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, ALLOWED_STATE_KEYS)) return false
  if (value.schemaVersion !== TABLE_VIEW_SCHEMA_VERSION) return false
  if (value.activeViewId !== null && (typeof value.activeViewId !== 'string' || !VIEW_ID_PATTERN.test(value.activeViewId))) {
    return false
  }
  if (!Array.isArray(value.views) || value.views.length > TABLE_VIEW_LIMITS.maxViewsPerTable) return false

  const seenIds = new Set<string>()
  for (const view of value.views) {
    if (!isValidSavedTableView(view) || seenIds.has(view.id)) return false
    seenIds.add(view.id)
  }
  if (value.activeViewId !== null && !seenIds.has(value.activeViewId)) {
    return false
  }
  if (value.workingConfig !== undefined && !isValidTableViewConfig(value.workingConfig)) {
    return false
  }
  return true
}

export function validateTableViewPayload(payload: unknown): TableViewValidationResult {
  if (!isPlainRecord(payload)) {
    return { ok: false, code: 'TABLE_VIEW_INVALID_PAYLOAD', message: '表格视图配置格式无效' }
  }
  const keys = Object.keys(payload)
  if (keys.some((key) => FORBIDDEN_OBJECT_KEYS.has(key) || (key !== 'schemaVersion' && key !== 'state'))) {
    return { ok: false, code: 'TABLE_VIEW_INVALID_PAYLOAD', message: '表格视图配置包含不支持的字段' }
  }
  if (payload.schemaVersion !== TABLE_VIEW_SCHEMA_VERSION) {
    return { ok: false, code: 'TABLE_VIEW_INVALID_PAYLOAD', message: '不支持的表格视图版本' }
  }
  if (!validateTableViewState(payload.state)) {
    return { ok: false, code: 'TABLE_VIEW_INVALID_PAYLOAD', message: '表格视图配置内容无效或超出限制' }
  }

  const stateJson = JSON.stringify(payload.state)
  if (Buffer.byteLength(stateJson, 'utf8') > TABLE_VIEW_LIMITS.maxStateBytes) {
    return {
      ok: false,
      code: 'TABLE_VIEW_PAYLOAD_TOO_LARGE',
      message: `单表视图配置体积超过上限（最大 ${Math.floor(TABLE_VIEW_LIMITS.maxStateBytes / 1024)}KB）`,
    }
  }

  return {
    ok: true,
    schemaVersion: payload.schemaVersion,
    state: payload.state,
    stateJson,
  }
}

interface TableViewRow {
  table_id: string
  schema_version: number
  state_json: string
  revision: number
  updated_at: string
}

function parseStoredState(tableId: string, row: TableViewRow): TableViewPreferenceSnapshot {
  let parsed: unknown
  try {
    parsed = JSON.parse(row.state_json)
  } catch {
    return createDefaultTableViewSnapshot(tableId)
  }
  if (!validateTableViewState(parsed) || !Number.isSafeInteger(row.revision) || row.revision < 0) {
    return createDefaultTableViewSnapshot(tableId)
  }
  return {
    tableId: row.table_id,
    schemaVersion: row.schema_version,
    state: parsed,
    revision: row.revision,
    updatedAt: row.updated_at,
  }
}

const EMPTY_TABLE_VIEW_STATE_JSON = JSON.stringify(createEmptyTableViewState(TABLE_VIEW_SCHEMA_VERSION))

function isEmptyTableViewState(state: TableViewTableState): boolean {
  return state.activeViewId === null && state.views.length === 0 && state.workingConfig === undefined
}

export function createTableViewPreferenceStore(db: DatabaseSync) {
  function isActiveAccount(accountId: string): boolean {
    const row = db.prepare("select 1 from shared_accounts where id = ? and status = 'active'").get(accountId)
    return Boolean(row)
  }

  return {
    listTableViewPreferences(accountId: string): TableViewPreferenceSummary[] {
      const rows = db.prepare(`
        select table_id, schema_version, state_json, revision, updated_at
        from user_table_views
        where account_id = ?
        order by updated_at desc, table_id asc
      `).all(accountId) as unknown as TableViewRow[]

      const items: TableViewPreferenceSummary[] = []
      for (const row of rows) {
        const snapshot = parseStoredState(row.table_id, row)
        if (isEmptyTableViewState(snapshot.state)) continue
        items.push({
          tableId: row.table_id,
          schemaVersion: row.schema_version,
          revision: row.revision,
          viewCount: snapshot.state.views.length,
          updatedAt: row.updated_at,
        })
      }
      return items
    },

    getTableViewPreference(accountId: string, tableId: string): TableViewPreferenceSnapshot {
      const row = db.prepare(`
        select table_id, schema_version, state_json, revision, updated_at
        from user_table_views
        where account_id = ? and table_id = ?
      `).get(accountId, tableId) as TableViewRow | undefined

      if (!row) {
        return createDefaultTableViewSnapshot(tableId)
      }
      return parseStoredState(tableId, row)
    },

    setTableViewPreference(
      accountId: string,
      tableId: string,
      schemaVersion: number,
      stateJson: string,
      expectedRevision: number,
    ): SetTableViewPreferenceResult {
      const now = new Date().toISOString()
      db.exec('begin immediate')
      try {
        if (!isActiveAccount(accountId)) {
          db.exec('rollback')
          return { ok: false, reason: 'account_unavailable' }
        }

        const existing = db.prepare(`
          select revision from user_table_views
          where account_id = ? and table_id = ?
        `).get(accountId, tableId) as { revision: number } | undefined

        if (!existing) {
          if (expectedRevision !== 0) {
            db.exec('rollback')
            return { ok: false, reason: 'conflict' }
          }
          const countRow = db
            .prepare('select count(*) as total from user_table_views where account_id = ? and state_json <> ?')
            .get(accountId, EMPTY_TABLE_VIEW_STATE_JSON) as { total: number }
          if (countRow.total >= TABLE_VIEW_LIMITS.maxTablesPerAccount) {
            db.exec('rollback')
            return { ok: false, reason: 'table_limit_exceeded' }
          }

          const inserted = db.prepare(`
            insert into user_table_views (
              account_id, table_id, schema_version, state_json, revision, created_at, updated_at
            ) values (?, ?, ?, ?, 1, ?, ?)
            returning table_id, schema_version, state_json, revision, updated_at
          `).get(accountId, tableId, schemaVersion, stateJson, now, now) as TableViewRow | undefined

          db.exec('commit')
          if (!inserted) return { ok: false, reason: 'conflict' }
          return { ok: true, snapshot: parseStoredState(tableId, inserted) }
        }

        if (existing.revision !== expectedRevision || existing.revision >= Number.MAX_SAFE_INTEGER) {
          db.exec('rollback')
          return { ok: false, reason: 'conflict' }
        }

        const updated = db.prepare(`
          update user_table_views
          set schema_version = ?, state_json = ?, revision = revision + 1, updated_at = ?
          where account_id = ? and table_id = ? and revision = ? and revision < ?
          returning table_id, schema_version, state_json, revision, updated_at
        `).get(schemaVersion, stateJson, now, accountId, tableId, expectedRevision, Number.MAX_SAFE_INTEGER) as TableViewRow | undefined

        db.exec('commit')
        if (!updated) return { ok: false, reason: 'conflict' }
        return { ok: true, snapshot: parseStoredState(tableId, updated) }
      } catch (error) {
        try {
          db.exec('rollback')
        } catch {
          // ignore rollback error
        }
        throw error
      }
    },

    deleteTableViewPreference(
      accountId: string,
      tableId: string,
      expectedRevision: number,
    ): DeleteTableViewPreferenceResult {
      const now = new Date().toISOString()
      db.exec('begin immediate')
      try {
        if (!isActiveAccount(accountId)) {
          db.exec('rollback')
          return { ok: false, reason: 'account_unavailable' }
        }

        const existing = db.prepare(`
          select revision from user_table_views
          where account_id = ? and table_id = ?
        `).get(accountId, tableId) as { revision: number } | undefined

        if (!existing) {
          if (expectedRevision !== 0) {
            db.exec('rollback')
            return { ok: false, reason: 'conflict' }
          }
          db.exec('commit')
          return { ok: true, snapshot: createDefaultTableViewSnapshot(tableId) }
        }

        if (existing.revision !== expectedRevision || existing.revision >= Number.MAX_SAFE_INTEGER) {
          db.exec('rollback')
          return { ok: false, reason: 'conflict' }
        }

        // Preserve the row as a tombstone and advance revision monotonically so
        // delete-then-recreate can never reuse an older revision number.
        const reset = db.prepare(`
          update user_table_views
          set schema_version = ?, state_json = ?, revision = revision + 1, updated_at = ?
          where account_id = ? and table_id = ? and revision = ? and revision < ?
          returning table_id, schema_version, state_json, revision, updated_at
        `).get(
          TABLE_VIEW_SCHEMA_VERSION,
          EMPTY_TABLE_VIEW_STATE_JSON,
          now,
          accountId,
          tableId,
          expectedRevision,
          Number.MAX_SAFE_INTEGER,
        ) as TableViewRow | undefined

        db.exec('commit')
        if (!reset) return { ok: false, reason: 'conflict' }
        return { ok: true, snapshot: parseStoredState(tableId, reset) }
      } catch (error) {
        try {
          db.exec('rollback')
        } catch {
          // ignore rollback error
        }
        throw error
      }
    },
  }
}
