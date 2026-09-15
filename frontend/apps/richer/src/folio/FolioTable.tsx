import type { KeyboardEvent, ReactNode } from 'react'
import { ScrollArea } from '@trada/ui/scrollArea'
import { DataTableColumnGroup, TableEmptyState, type DataTableColumnSpec } from '@trada/ui/table'
import { sortIndicator } from './folioTableControls'
import type { FolioSortState } from './types'

export type FolioTableColumn<Field extends string = string> = {
  key: string
  title: string
  width: DataTableColumnSpec['width']
  sortField?: Field
  render: () => ReactNode
  header?: ReactNode
}

export function FolioTable<Field extends string>({
  label,
  columns,
  columnSpecs,
  rows,
  sort,
  emptyTitle,
  emptyMessage,
  onSort,
  onRowClick,
  rowLabel,
}: {
  label: string
  columns: Array<FolioTableColumn<Field>>
  columnSpecs: readonly DataTableColumnSpec[]
  rows: Array<{ id: string; cells: ReactNode[] }>
  sort: FolioSortState<Field> | null
  emptyTitle: string
  emptyMessage: string
  onSort?: (field: Field) => void
  onRowClick?: (id: string) => void
  rowLabel: (id: string) => string
}) {
  const activateRow = (id: string) => {
    if (!onRowClick) return
    onRowClick(id)
  }

  const onRowKeyDown = (event: KeyboardEvent<HTMLTableRowElement>, id: string) => {
    if (!onRowClick) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      activateRow(id)
    }
  }

  return (
    <ScrollArea className="folio-table-scroll" viewportClassName="table-viewport">
      <table className="trada-data-table folio-table" aria-label={label}>
        <DataTableColumnGroup columns={columnSpecs} />
        <thead>
          <tr>
            {columns.map((column) => {
              const active = sort?.field === column.sortField
              const sortable = Boolean(column.sortField && onSort)
              return (
                <th key={column.key} scope="col">
                  {sortable ? (
                    <button
                      className="folio-table__sort"
                      type="button"
                      onClick={() => onSort?.(column.sortField!)}
                    >
                      {column.title}
                      {active ? sortIndicator(sort!.direction) : ''}
                    </button>
                  ) : (
                    column.header ?? column.title
                  )}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <TableEmptyState colSpan={columns.length} message={emptyMessage} title={emptyTitle} />
          ) : rows.map((row) => (
            <tr
              key={row.id}
              className={onRowClick ? 'folio-table__row--interactive' : undefined}
              tabIndex={onRowClick ? 0 : undefined}
              onClick={onRowClick ? () => activateRow(row.id) : undefined}
              onKeyDown={onRowClick ? (event) => onRowKeyDown(event, row.id) : undefined}
              aria-label={rowLabel(row.id)}
            >
              {row.cells.map((cell, index) => (
                <td key={`${row.id}-${columns[index]?.key ?? index}`}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollArea>
  )
}
