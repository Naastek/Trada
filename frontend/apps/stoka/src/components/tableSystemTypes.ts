import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import type { DataTableColumnWidth } from '@trada/ui/table'

export type TableSortDirection = 'asc' | 'desc'

export type TableSortState = {
  field: string
  direction: TableSortDirection
}

export type TableSortStack = TableSortState[]

export type DataTableColumn<Row extends Record<string, unknown> = Record<string, unknown>> = {
  key: string
  title: string
  /**
   * Geometry only. Pages explicitly opt in for operational lists so a
   * stable column meaning reserves space without moving local sorting,
   * filtering, status or renderer behavior into the shared UI package.
   */
  width: DataTableColumnWidth
  /** An explicit, user-controlled width in pixels. The semantic width remains the stable default. */
  pixelWidth?: number
  /** Keeps this column at the left edge of a horizontally scrollable table. */
  pinned?: boolean
  /** Required identity columns stay visible when a page supplies controlled column settings. */
  required?: boolean
  groupTitle?: string
  titleContent?: ReactNode
  render: (row: Row) => ReactNode
  sortField?: string
  filterControl?: ReactNode
  filterActive?: boolean
  footer?: ReactNode
}

export type TableColumnPreference = {
  visible?: boolean
  pixelWidth?: number
  pinned?: boolean
}

/**
 * Page-owned visual preferences. They intentionally contain no business data
 * and can safely be stored per user/view by the caller.
 */
export type TableColumnSettingsState = {
  order?: readonly string[]
  columns?: Readonly<Record<string, TableColumnPreference | undefined>>
}

export type DataTableRowGroupSegment = {
  /** A stable full path, for example `warehouse\u001fseries\u001fsku`. */
  key: string
  label: ReactNode
  summary?: ReactNode
  ariaLabel?: string
}

export type DataTableVirtualRows = boolean | {
  /** Fixed estimate for body and group rows. The caller can opt in per view. */
  rowHeight?: number
  overscan?: number
  height?: number
}

export type DataTableHorizontalWindow = boolean | {
  overscanPx?: number
}

export type DataTableRowClickMeta = {
  event: MouseEvent<HTMLTableRowElement> | KeyboardEvent<HTMLTableRowElement>
  rowElement: HTMLTableRowElement
  trigger: 'keyboard' | 'pointer'
  clientX?: number
  clientY?: number
}

export type DataTableRowPopupState = {
  hasPopup?: boolean | 'menu' | 'listbox' | 'tree' | 'grid' | 'dialog'
  expanded?: boolean
  controls?: string
}

export type DataTableProps<Row extends Record<string, unknown> = Record<string, unknown>> = {
  columns: Array<DataTableColumn<Row>>
  rows: Row[]
  empty?: string
  compact?: boolean
  controlMode?: boolean
  sort?: TableSortState | TableSortStack
  onSort?: (field: string) => void
  controlsPosition?: 'top' | 'bottom'
  controlSummary?: ReactNode
  bulkSelection?: DataTableBulkSelection
  rowClassName?: (row: Row) => string | undefined
  onRowClick?: (row: Row, meta?: DataTableRowClickMeta) => void
  onRowContextMenu?: (row: Row, meta?: DataTableRowClickMeta) => void
  rowPopupState?: (row: Row) => DataTableRowPopupState | undefined
  /** Controlled visual state for visible order, widths and fixed columns. */
  columnSettings?: TableColumnSettingsState
  onColumnResize?: (columnKey: string, pixelWidth: number) => void
  /** Grouping is display-only: filtering, sorting and summaries remain page-owned. */
  rowGroupPath?: (row: Row) => readonly DataTableRowGroupSegment[]
  collapsedGroupKeys?: ReadonlySet<string> | readonly string[]
  onToggleGroup?: (groupKey: string) => void
  /** Opt-in vertical windowing for long, scrollable result tables. */
  virtualRows?: DataTableVirtualRows
  /** Opt-in horizontal windowing for very wide period tables. Pinned columns remain rendered. */
  horizontalWindow?: DataTableHorizontalWindow
  /** Pin the first column during horizontal scroll when no explicit pinned columns are active. Defaults to true. */
  stickyFirstColumn?: boolean
  ariaLabel?: string
}

export type DataTableBulkAction = {
  key: string
  label: string
  icon?: ReactNode
  variant?: 'default' | 'danger'
  disabled?: boolean
  onClick: () => void
}

export type DataTableBulkSelection = {
  selectAllLabel: string
  selectedCount: number
  totalCount: number
  allSelected: boolean
  disabled?: boolean
  summaryLabel?: string
  onToggleAll: () => void
  actions: DataTableBulkAction[]
}

export type MatrixTableProps = {
  ariaLabel?: string
  children: ReactNode
  tableClassName: string
  wrapClassName: string
}

export type TableSortChip = {
  key: string
  label: string
  direction: TableSortDirection
  onClear?: () => void
}

export type RenderedColumn<Row extends Record<string, unknown>> =
  | { type: 'column'; column: DataTableColumn<Row>; sourceIndex: number; pixelWidth: number; pinnedOffset?: number }
  | { type: 'spacer'; key: string; pixelWidth: number }

export type RenderedBodyEntry<Row extends Record<string, unknown>> =
  | { type: 'group'; group: DataTableRowGroupSegment; depth: number; collapsed: boolean }
  | { type: 'row'; row: Row; sourceIndex: number }
