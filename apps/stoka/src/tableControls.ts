export type TableSortDirection = 'asc' | 'desc'

export type TableSortState<Field extends string> = {
  field: Field
  direction: TableSortDirection
}

export function nextTableSort<Field extends string>(
  current: TableSortState<Field>,
  field: Field,
  defaultDirection: TableSortDirection = 'asc',
): TableSortState<Field> {
  if (current.field !== field) {
    return { field, direction: defaultDirection }
  }
  return { field, direction: current.direction === 'asc' ? 'desc' : 'asc' }
}
