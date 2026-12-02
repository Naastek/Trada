import type { HTMLAttributes, KeyboardEvent, MouseEvent, ReactNode, TdHTMLAttributes, ThHTMLAttributes } from 'react'
import type { DataTableColumnWidth } from '../table'

export type TableSortOrder = 'asc' | 'desc'

export interface TableSortState {
  field: string
  direction: TableSortOrder
}

export type TableSortStack = TableSortState[]

export interface DataTableColumn<Row = Record<string, unknown>> {
  key: string
  title: string
  /** Semantic width token aligned with DATA_TABLE_COLUMN_WIDTHS_REM. Defaults to 'content'. */
  width?: DataTableColumnWidth
  /** Explicit pixel width override. */
  pixelWidth?: number
  /** Minimum width override (px or CSS length) for fluid columns. */
  minWidth?: number | string
  /** Alignment for header and data cells. */
  align?: 'left' | 'right'
  /** Numeric formatting (tabular-nums + right alignment). */
  numeric?: boolean
  /** Pin this column to the leading edge during horizontal scroll. */
  pinned?: boolean
  /** Pin this column to the trailing edge (e.g. row actions). */
  pinnedEnd?: boolean
  /** Required columns stay visible when controlled columnSettings are supplied. */
  required?: boolean
  /** Optional header group title spanning adjacent columns. */
  groupTitle?: string
  /** Custom header label content (defaults to title). */
  titleContent?: ReactNode
  /** Custom header menu rendered beside title/filter (e.g. freeze/pin actions). */
  headerMenu?: ReactNode
  /** Cell renderer for each data row. */
  render: (row: Row, rowIndex: number) => ReactNode
  /** Optional th props for this column's header cell. */
  headerCellProps?: ThHTMLAttributes<HTMLTableCellElement>
  /** Optional td props for each data cell in this column. */
  getCellProps?: (row: Row, rowIndex: number) => (TdHTMLAttributes<HTMLTableCellElement> & Record<`data-${string}`, string | boolean | undefined>) | undefined
  /** Sort field identifier; enables header sort button when provided. */
  sortField?: string
  /** Column funnel popover content. */
  filterControl?: ReactNode | ((controls: { close: () => void }) => ReactNode)
  /** Highlights column funnel trigger when filter is active. */
  filterActive?: boolean
  /** Custom aria-label for column funnel button. */
  filterAriaLabel?: string
  /** Optional custom icon for column funnel button. */
  filterIcon?: ReactNode
  /** Optional tooltip title for column funnel button. */
  filterTitle?: string
  /** Footer summary cell content. */
  footer?: ReactNode
  /** Allow cell content overflow (e.g. inline editor overlay). */
  allowOverflow?: boolean
  /** Render cell as `<th scope="row">` instead of `<td>`. */
  isRowHeader?: boolean
  /** Disable resize handle on this specific column (e.g. action column). */
  resizable?: boolean
  /** Raw value extractor for view-engine search, filter, sort and group. Defaults to `row[column.key]`. */
  getValue?: (row: Row) => unknown
  /** Filter value kind for multi-condition filtering. Inferred when omitted. */
  filterType?: 'text' | 'enum' | 'number' | 'date'
  /** Explicit enum filter options (when omitted on enum columns, distinct values are derived from rows). */
  filterOptions?: readonly { value: string; label: string }[]
  /** Include this column in global table search (defaults to true for data columns). */
  searchable?: boolean
  /** Allow multi-condition filtering on this column (defaults to true for data columns). */
  filterable?: boolean
  /** Allow view-engine sorting on this column (defaults to true for non-action columns). */
  sortable?: boolean
  /** Allow view-engine row grouping on this column (defaults to true for non-action columns). */
  groupable?: boolean
  /** Custom summary renderer on collapsible group header rows when grouped by this column. */
  groupSummary?: (groupRows: readonly Row[], groupValue: string) => ReactNode
  /** Allow hiding this column in field settings (defaults to `!required`). */
  hideable?: boolean
  /** Allow freezing this column (defaults to `!pinnedEnd`). */
  freezable?: boolean
  /** Allow dragging this column header to reorder (defaults to `!pinnedEnd`). */
  draggable?: boolean
}

export interface TableColumnPreference {
  visible?: boolean
  pixelWidth?: number
  pinned?: boolean
}

export interface TableColumnSettingsState {
  order?: readonly string[]
  columns?: Readonly<Record<string, TableColumnPreference | undefined>>
}

export interface DataTableRowGroupSegment {
  /** Stable full path key, e.g. `warehouse\u001fseries\u001fsku`. */
  key: string
  label: ReactNode
  summary?: ReactNode
  ariaLabel?: string
}

export type DataTableVirtualRows = boolean | {
  rowHeight?: number
  overscan?: number
  height?: number
}

export type DataTableHorizontalWindow = boolean | {
  overscanPx?: number
}

export interface DataTableRowClickMeta {
  event: MouseEvent<HTMLTableRowElement> | KeyboardEvent<HTMLTableRowElement>
  rowElement: HTMLTableRowElement
  trigger: 'keyboard' | 'pointer'
  clientX?: number
  clientY?: number
}

export interface DataTableRowPopupState {
  hasPopup?: boolean | 'menu' | 'listbox' | 'tree' | 'grid' | 'dialog'
  expanded?: boolean
  controls?: string
}

export interface DataTableRowContextMenuItem {
  key: string
  label: ReactNode
  icon?: ReactNode
  variant?: 'secondary' | 'danger'
  disabled?: boolean
  onSelect: () => void
}

export interface DataTableRowContextMenuConfig<Row = Record<string, unknown>> {
  /** Optional header title rendered at the top of the menu. */
  title?: (row: Row) => ReactNode
  /** Optional header subtitle rendered under the title. */
  subtitle?: (row: Row) => ReactNode
  /** Accessible menu label (defaults to `'行操作'`). */
  label?: (row: Row) => string
  /** Menu items for the right-clicked or keyboard-invoked row. Empty array suppresses opening. */
  items: (row: Row) => readonly DataTableRowContextMenuItem[]
  /** Popover width in pixels (defaults to 236). */
  width?: number
  /** Exclusive group name for FloatingPopover (defaults to `'trada-data-table-row-menu'`). */
  exclusiveGroup?: string
}

export interface DataTableBulkAction {
  key: string
  label: string
  icon?: ReactNode
  variant?: 'default' | 'danger'
  disabled?: boolean
  onClick: () => void
}

export interface DataTableBulkSelection {
  selectAllLabel: string
  selectedCount: number
  totalCount: number
  allSelected: boolean
  disabled?: boolean
  summaryLabel?: string
  onToggleAll: () => void
  actions: readonly DataTableBulkAction[]
}

export interface TableSortChip {
  key: string
  label: string
  direction: TableSortOrder
  onClear?: () => void
}

export interface TableFilterChip {
  key: string
  label: string
  onClear: () => void
}

export interface DataTableFrozenLayout {
  offsets: Readonly<Record<string, number>>
  width: number
  lastKey: string | null
}

export type DataTableRowProps = HTMLAttributes<HTMLTableRowElement> & Record<`data-${string}`, string | boolean | undefined>

export type RenderedDataTableColumn<Row> =
  | {
    type: 'column'
    column: DataTableColumn<Row>
    sourceIndex: number
    pixelWidth: number
    pinnedOffset?: number
    isLastPinned?: boolean
  }
  | { type: 'spacer'; key: string; pixelWidth: number }

export type RenderedDataTableBodyEntry<Row> =
  | { type: 'group'; group: DataTableRowGroupSegment; depth: number; collapsed: boolean }
  | { type: 'row'; row: Row; sourceIndex: number }

export const SEMANTIC_COLUMN_WIDTHS_PX: Record<DataTableColumnWidth, number> = {
  identity: 168,
  status: 104,
  'compact-control': 72,
  date: 152,
  quantity: 120,
  amount: 136,
  actions: 160,
  'wide-actions': 224,
  content: 144,
  'wide-content': 224,
}

export const MIN_RESIZABLE_COLUMN_WIDTH = 72
export const MAX_RESIZABLE_COLUMN_WIDTH = 1200

export function clampColumnWidth(value: number): number {
  return Math.min(MAX_RESIZABLE_COLUMN_WIDTH, Math.max(MIN_RESIZABLE_COLUMN_WIDTH, Math.round(value)))
}

export function defaultTableColumnWidth(column: Pick<DataTableColumn<unknown>, 'width' | 'pixelWidth' | 'minWidth'>): number {
  if (typeof column.pixelWidth === 'number' && Number.isFinite(column.pixelWidth)) {
    return clampColumnWidth(column.pixelWidth)
  }
  if (typeof column.minWidth === 'number' && Number.isFinite(column.minWidth)) {
    return clampColumnWidth(column.minWidth)
  }
  return clampColumnWidth(SEMANTIC_COLUMN_WIDTHS_PX[column.width ?? 'content'])
}

export function orderedVisibleColumns<Row>(
  columns: readonly DataTableColumn<Row>[],
  settings?: TableColumnSettingsState,
): DataTableColumn<Row>[] {
  const preferences = settings?.columns ?? {}
  const orderIndex = new Map((settings?.order ?? []).map((key, index) => [key, index]))
  const visible = columns
    .filter((column) => column.required || preferences[column.key]?.visible !== false)
    .map((column, sourceIndex) => ({ column, sourceIndex }))
    .sort((left, right) => {
      const leftOrder = orderIndex.get(left.column.key) ?? Number.MAX_SAFE_INTEGER
      const rightOrder = orderIndex.get(right.column.key) ?? Number.MAX_SAFE_INTEGER
      return leftOrder !== rightOrder ? leftOrder - rightOrder : left.sourceIndex - right.sourceIndex
    })

  const pinnedStart = visible.filter(({ column }) => !column.pinnedEnd && (preferences[column.key]?.pinned ?? column.pinned))
  const middle = visible.filter(({ column }) => !column.pinnedEnd && !(preferences[column.key]?.pinned ?? column.pinned))
  const pinnedEnd = visible.filter(({ column }) => Boolean(column.pinnedEnd))

  return [...pinnedStart, ...middle, ...pinnedEnd].map(({ column }) => column)
}

export function buildGroupedEntries<Row>(
  rows: readonly Row[],
  rowGroupPath: ((row: Row) => readonly DataTableRowGroupSegment[]) | undefined,
  collapsedGroupKeys: ReadonlySet<string>,
): RenderedDataTableBodyEntry<Row>[] {
  if (!rowGroupPath) return rows.map((row, sourceIndex) => ({ type: 'row', row, sourceIndex }))

  const entries: RenderedDataTableBodyEntry<Row>[] = []
  let previousPath: readonly DataTableRowGroupSegment[] = []
  for (let sourceIndex = 0; sourceIndex < rows.length; sourceIndex += 1) {
    const row = rows[sourceIndex]
    const path = rowGroupPath(row)
    let firstDifferentIndex = path.findIndex((segment, index) => previousPath[index]?.key !== segment.key)
    if (firstDifferentIndex < 0) firstDifferentIndex = previousPath.length === path.length ? path.length : previousPath.length

    let hiddenByCollapsedAncestor = false
    for (let index = 0; index < path.length; index += 1) {
      const segment = path[index]
      const collapsed = collapsedGroupKeys.has(segment.key)
      if (index >= firstDifferentIndex && !hiddenByCollapsedAncestor) {
        entries.push({ type: 'group', group: segment, depth: index, collapsed })
      }
      hiddenByCollapsedAncestor ||= collapsed
    }
    if (!hiddenByCollapsedAncestor) entries.push({ type: 'row', row, sourceIndex })
    previousPath = path
  }
  return entries
}

export function groupedColumns<Row>(columns: readonly RenderedDataTableColumn<Row>[]): Array<{ title: string; count: number }> {
  const groups: Array<{ title: string; count: number }> = []
  for (const entry of columns) {
    const title = entry.type === 'column' ? entry.column.groupTitle ?? '' : ''
    const previous = groups.at(-1)
    if (previous && previous.title === title) previous.count += 1
    else groups.push({ title, count: 1 })
  }
  return groups
}
