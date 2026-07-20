/**
 * Visual and geometry-only primitives for ordinary operational tables.
 *
 * This deliberately does not own rows, data fetching, sorting, permissions, or
 * business renderers. Apps keep those responsibilities and only declare the
 * stable meaning of each column so shared CSS can reserve predictable space.
 */
export type DataTableColumnWidth =
  | 'identity'
  | 'status'
  | 'compact-control'
  | 'date'
  | 'quantity'
  | 'actions'
  | 'wide-actions'
  | 'content'
  | 'wide-content'

export interface DataTableColumnSpec {
  key: string
  width: DataTableColumnWidth
}

export interface DataTableColumnGroupProps {
  columns: readonly DataTableColumnSpec[]
}

export function DataTableColumnGroup({ columns }: DataTableColumnGroupProps) {
  return (
    <colgroup>
      {columns.map((column) => (
        <col
          key={column.key}
          className={`trada-data-table__column trada-data-table__column--${column.width}`}
        />
      ))}
    </colgroup>
  )
}
