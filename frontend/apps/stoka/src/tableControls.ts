export type TableSortDirection = 'asc' | 'desc'

export type TableSortState<Field extends string> = {
  field: Field
  direction: TableSortDirection
}

export type TableSortStack<Field extends string> = Array<TableSortState<Field>>

export type TableSortColumn = {
  key: string
  title: string
  sortField?: string
}

export type TableSortChipState<Field extends string> = {
  key: Field
  label: string
  direction: TableSortDirection
  onClear?: () => void
}

export function sortStackFromState<Field extends string>(
  sort: TableSortState<Field> | TableSortStack<Field>,
): TableSortStack<Field> {
  return Array.isArray(sort) ? sort : [sort]
}

export function sameTableSortStack<Field extends string>(
  left: TableSortState<Field> | TableSortStack<Field>,
  right: TableSortState<Field> | TableSortStack<Field>,
): boolean {
  const leftStack = sortStackFromState(left)
  const rightStack = sortStackFromState(right)
  return leftStack.length === rightStack.length &&
    leftStack.every((sort, index) => sort.field === rightStack[index]?.field && sort.direction === rightStack[index]?.direction)
}

export function nextTableSort<Field extends string>(
  current: TableSortState<Field>,
  field: Field,
  defaultDirection?: TableSortDirection,
): TableSortState<Field>
export function nextTableSort<Field extends string>(
  current: TableSortStack<Field>,
  field: Field,
  defaultDirection?: TableSortDirection,
): TableSortStack<Field>
export function nextTableSort<Field extends string>(
  current: TableSortState<Field> | TableSortStack<Field>,
  field: Field,
  defaultDirection: TableSortDirection = 'asc',
): TableSortState<Field> | TableSortStack<Field> {
  if (Array.isArray(current)) {
    const existingIndex = current.findIndex((sort) => sort.field === field)
    if (existingIndex === -1) {
      return [...current, { field, direction: defaultDirection }]
    }

    return current.map((sort, index) => (
      index === existingIndex
        ? { ...sort, direction: sort.direction === 'asc' ? 'desc' : 'asc' }
        : sort
    ))
  }

  if (current.field !== field) {
    return { field, direction: defaultDirection }
  }
  return { field, direction: current.direction === 'asc' ? 'desc' : 'asc' }
}

export function moveTableSort<Field extends string>(
  current: TableSortStack<Field>,
  fromIndex: number,
  toIndex: number,
): TableSortStack<Field> {
  if (fromIndex === toIndex) return current
  if (fromIndex < 0 || fromIndex >= current.length) return current
  if (toIndex < 0 || toIndex >= current.length) return current

  const next = [...current]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return next
}

export function removeTableSort<Field extends string>(
  current: TableSortStack<Field>,
  field: Field,
): TableSortStack<Field> {
  return current.filter((sort) => sort.field !== field)
}

function sortLabelMapFromColumns(columns: ReadonlyArray<TableSortColumn>): Map<string, string> {
  const labels = new Map<string, string>()

  for (const column of columns) {
    if (!column.sortField) continue
    if (labels.has(column.sortField)) {
      throw new Error(`每个可排序列必须使用独立 sortField: ${column.sortField}`)
    }
    labels.set(column.sortField, column.title)
  }

  return labels
}

function labelForSortField(labels: Map<string, string>, field: string): string {
  const label = labels.get(field)
  if (!label) {
    throw new Error(`排序字段没有对应的表格列: ${field}`)
  }
  return label
}

export function tableSortLabelFromColumns<Field extends string>(
  sort: TableSortState<Field> | TableSortStack<Field>,
  columns: ReadonlyArray<TableSortColumn>,
): string {
  const sortStack = sortStackFromState(sort)
  if (sortStack.length === 0) return '无'

  const labels = sortLabelMapFromColumns(columns)
  return sortStack
    .map((sortItem) => `${labelForSortField(labels, sortItem.field)}${sortItem.direction === 'asc' ? '升序' : '降序'}`)
    .join(' > ')
}

export function createTableSortChips<Field extends string>(
  sort: TableSortState<Field> | TableSortStack<Field>,
  columns: ReadonlyArray<TableSortColumn>,
  onClear: (field: Field) => void,
): Array<TableSortChipState<Field>> {
  const labels = sortLabelMapFromColumns(columns)

  return sortStackFromState(sort).map((sortItem) => ({
    key: sortItem.field,
    label: labelForSortField(labels, sortItem.field),
    direction: sortItem.direction,
    onClear: () => onClear(sortItem.field),
  }))
}
