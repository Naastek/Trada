import type { ReactNode } from 'react'
import { EmptyState } from './states'

/**
 * Business-agnostic visual and geometry primitives for operational tables.
 *
 * This deliberately does not own rows, data fetching, sorting, permissions, or
 * business renderers. Apps keep those responsibilities while this module owns
 * the shared empty-body treatment and stable column geometry.
 */
export interface TableEmptyStateProps {
  colSpan: number
  title?: ReactNode
  message?: ReactNode
  action?: ReactNode
}

/** Render inside tbody when headers remain useful but the current dataset is empty. */
export function TableEmptyState({
  colSpan,
  title,
  message,
  action,
}: TableEmptyStateProps) {
  return (
    <tr className="trada-table-empty-state">
      <td className="trada-table-empty-state__cell" colSpan={colSpan}>
        <EmptyState
          action={action}
          className="trada-table-empty-state__content"
          message={message}
          title={title}
        />
      </td>
    </tr>
  )
}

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
