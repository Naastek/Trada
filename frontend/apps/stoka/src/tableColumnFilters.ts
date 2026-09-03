export type NumberFilterOp = 'eq' | 'gte' | 'lte' | 'between' | 'empty'

export type NumberColumnFilter = {
  op: NumberFilterOp
  value?: string
  min?: string
  max?: string
}

export type DateColumnFilter = {
  empty?: boolean
  from?: string
  to?: string
}

export type TableSortDirection = 'asc' | 'desc'

export type TableSortState<Field extends string> = {
  field: Field
  direction: TableSortDirection
}

function isBlank(value: string | number | null | undefined) {
  return value === null || value === undefined || value === ''
}

function finiteNumber(value: string | number | null | undefined) {
  if (isBlank(value)) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function dateKey(value: string | null | undefined) {
  if (!value) return ''
  return String(value).slice(0, 10)
}

export function isNumberFilterActive(filter: NumberColumnFilter | null | undefined): filter is NumberColumnFilter {
  if (!filter) return false
  if (filter.op === 'empty') return true
  if (filter.op === 'between') return !isBlank(filter.min) || !isBlank(filter.max)
  return !isBlank(filter.value)
}

export function isDateFilterActive(filter: DateColumnFilter | null | undefined): filter is DateColumnFilter {
  if (!filter) return false
  return Boolean(filter.empty || filter.from || filter.to)
}

export function matchNumberFilter(
  raw: string | number | null | undefined,
  filter: NumberColumnFilter | null | undefined,
) {
  if (!isNumberFilterActive(filter)) return true
  if (filter.op === 'empty') return isBlank(raw)
  const amount = finiteNumber(raw)
  if (amount === null) return false
  switch (filter.op) {
    case 'eq':
      return amount === finiteNumber(filter.value)
    case 'gte': {
      const floor = finiteNumber(filter.value)
      return floor === null ? true : amount >= floor
    }
    case 'lte': {
      const ceiling = finiteNumber(filter.value)
      return ceiling === null ? true : amount <= ceiling
    }
    case 'between': {
      const min = finiteNumber(filter.min)
      const max = finiteNumber(filter.max)
      if (min !== null && amount < min) return false
      if (max !== null && amount > max) return false
      return true
    }
    default: {
      const exhaustive: never = filter.op
      return exhaustive
    }
  }
}

export function matchDateFilter(
  raw: string | null | undefined,
  filter: DateColumnFilter | null | undefined,
) {
  if (!isDateFilterActive(filter)) return true
  const value = dateKey(raw)
  if (filter.empty) return !value
  if (!value) return false
  if (filter.from && value < filter.from) return false
  if (filter.to && value > filter.to) return false
  return true
}

export function matchSelectedIds(id: string, selectedIds: readonly string[] | undefined) {
  return !selectedIds?.length || selectedIds.includes(id)
}

export function matchTextQuery(query: string, fields: Array<string | number | null | undefined>) {
  const normalized = query.trim().toLocaleLowerCase('zh-Hans-CN')
  if (!normalized) return true
  return fields.some((field) => String(field ?? '').toLocaleLowerCase('zh-Hans-CN').includes(normalized))
}

export function serializeNumberFilter(filter: NumberColumnFilter | null | undefined) {
  if (!isNumberFilterActive(filter)) return null
  if (filter.op === 'empty') return 'empty'
  if (filter.op === 'between') return `between:${filter.min ?? ''}:${filter.max ?? ''}`
  return `${filter.op}:${filter.value ?? ''}`
}

export function parseNumberFilter(raw: string | null | undefined): NumberColumnFilter | null {
  if (!raw) return null
  if (raw === 'empty') return { op: 'empty' }
  const [op, ...rest] = raw.split(':')
  if (op === 'between') {
    const [min = '', max = ''] = rest
    const filter = { op: 'between' as const, min, max }
    return isNumberFilterActive(filter) ? filter : null
  }
  if (op === 'eq' || op === 'gte' || op === 'lte') {
    const filter: NumberColumnFilter = { op, value: rest.join(':') }
    return isNumberFilterActive(filter) ? filter : null
  }
  return null
}

export function serializeDateFilter(filter: DateColumnFilter | null | undefined) {
  if (!isDateFilterActive(filter)) return null
  if (filter.empty) return 'empty'
  return `${filter.from ?? ''}:${filter.to ?? ''}`
}

export function parseDateFilter(raw: string | null | undefined): DateColumnFilter | null {
  if (!raw) return null
  if (raw === 'empty') return { empty: true }
  const separator = raw.indexOf(':')
  if (separator < 0) return null
  const from = raw.slice(0, separator)
  const to = raw.slice(separator + 1)
  const filter: DateColumnFilter = {
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  }
  return isDateFilterActive(filter) ? filter : null
}

export function serializeIdList(ids: readonly string[] | undefined) {
  return ids?.length ? ids.join(',') : null
}

export function parseIdList(raw: string | null | undefined) {
  if (!raw?.trim()) return []
  return raw.split(',').map((value) => value.trim()).filter(Boolean)
}

export function serializeSortStack<Field extends string>(
  sort: ReadonlyArray<TableSortState<Field>>,
  defaultSort: ReadonlyArray<TableSortState<Field>>,
) {
  if (sameSortStack(sort, defaultSort)) return null
  if (sort.length === 0) return ''
  return sort.map((item) => `${item.field}.${item.direction}`).join(',')
}

export function parseSortStack<Field extends string>(
  raw: string | null | undefined,
  allowed: readonly Field[],
  fallback: ReadonlyArray<TableSortState<Field>>,
): Array<TableSortState<Field>> {
  if (raw === null || raw === undefined) return [...fallback]
  if (raw === '') return []
  const allowedFields = new Set<string>(allowed)
  const parsed = raw.split(',').flatMap((token) => {
    const [field, direction] = token.split('.')
    if (!field || !allowedFields.has(field)) return []
    if (direction !== 'asc' && direction !== 'desc') return []
    return [{ field: field as Field, direction: direction as TableSortDirection }]
  })
  return parsed.length ? parsed : [...fallback]
}

function sameSortStack<Field extends string>(
  left: ReadonlyArray<TableSortState<Field>>,
  right: ReadonlyArray<TableSortState<Field>>,
) {
  return left.length === right.length && left.every((item, index) => (
    item.field === right[index]?.field && item.direction === right[index]?.direction
  ))
}
