import type { HTMLAttributes, KeyboardEvent, MouseEvent, ReactNode, TdHTMLAttributes, ThHTMLAttributes } from 'react'
import type { ContextMenuItem } from '../contextMenu'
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
  /** Optional custom comparator used by view-engine sorting for this column. */
  sortCompare?: (left: Row, right: Row, direction: TableSortOrder) => number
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

export type DataTableRowContextMenuItem = ContextMenuItem

export interface DataTableRowContextMenuConfig<Row = Record<string, unknown>> {
  /** Optional header title rendered at the top of the menu. */
  title?: (row: Row) => ReactNode
  /** Optional header subtitle rendered under the title. */
  subtitle?: (row: Row) => ReactNode
  /** Accessible menu `aria-label` (takes precedence over `label`; defaults to `'行操作'`). */
  ariaLabel?: (row: Row) => string
  /** Accessible menu label (defaults to `'行操作'`). */
  label?: (row: Row) => string
  /** Menu items for the right-clicked or keyboard-invoked row. Empty array suppresses opening. */
  items: (row: Row) => readonly DataTableRowContextMenuItem[]
  /** Popover width in pixels (defaults to 212). */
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
export const AUTO_FIT_SAMPLE_ROW_LIMIT = 50
export const AUTO_FIT_MAX_COLUMN_WIDTH = 320
export const AUTO_FIT_DOUBLE_CLICK_MAX_WIDTH = 640

const AUTO_FIT_MAX_BY_SEMANTIC_WIDTH: Partial<Record<DataTableColumnWidth, number>> = {
  'compact-control': 120,
  status: 160,
  date: 200,
  quantity: 220,
  amount: 220,
  identity: 280,
  'wide-content': 420,
}

const CJK_OR_FULLWIDTH_RE = /[\u2e80-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/
const NARROW_ASCII_RE = /[ijlIt1.,:;'"`|!()[\]{}/\\\- ]/
const WIDE_ASCII_RE = /[MW@%&QGOD]/

/** Estimate rendered text width in pixels deterministically across browser and headless test environments. */
export function estimateTextWidthPx(text: string, fontSize = 13, bold = false): number {
  if (!text) return 0
  let units = 0
  for (const ch of text) {
    if (CJK_OR_FULLWIDTH_RE.test(ch)) {
      units += bold ? 1.08 : 1.05
    } else if (NARROW_ASCII_RE.test(ch)) {
      units += bold ? 0.42 : 0.38
    } else if (WIDE_ASCII_RE.test(ch)) {
      units += bold ? 0.86 : 0.8
    } else {
      units += bold ? 0.65 : 0.62
    }
  }
  return Math.ceil(units * fontSize)
}

export interface HeaderMinWidthOptions {
  showQuickMenu?: boolean
  hasActiveSort?: boolean
  sortable?: boolean
  isPinned?: boolean
  resizable?: boolean
}

/** Compute the minimum pixel width needed so a column header label and its action buttons do not truncate. */
export function computeHeaderMinColumnWidth<Row>(
  column: Pick<DataTableColumn<Row>, 'title' | 'width' | 'filterControl' | 'headerMenu'>,
  options: HeaderMinWidthOptions = {},
): number {
  const titleWidth = estimateTextWidthPx(column.title, 12, true)
  const toolCount = Number(Boolean(column.filterControl))
    + Number(Boolean(column.headerMenu))
    + Number(Boolean(options.showQuickMenu))
  const toolsWidth = toolCount > 0 ? 4 + toolCount * 24 + Math.max(0, toolCount - 1) * 2 : 0
  const sortWidth = options.hasActiveSort ? 20 : (options.sortable ? 4 : 0)
  const pinWidth = options.isPinned ? 15 : 0
  const cellPadding = 24
  const resizeBuffer = options.resizable ? 4 : 0
  if (column.width === 'compact-control' && !column.title && toolCount === 0) {
    return MIN_RESIZABLE_COLUMN_WIDTH
  }
  return clampColumnWidth(titleWidth + toolsWidth + sortWidth + pinWidth + cellPadding + resizeBuffer)
}

function extractAutoFitCellText<Row>(column: DataTableColumn<Row>, row: Row): string {
  const raw = column.getValue
    ? column.getValue(row)
    : (row && typeof row === 'object' ? (row as Record<string, unknown>)[column.key] : undefined)
  if (raw === null || raw === undefined) return ''
  if (typeof raw === 'string') return raw
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw)
  return ''
}

export interface AutoFitColumnWidthOptions extends HeaderMinWidthOptions {
  /** Maximum pixel width allowed for content-driven expansion. Defaults to semantic cap. */
  maxContentWidth?: number
  /** Whether to treat semantic width as a lower bound (true for initial render, false for double-click fit). */
  preserveSemanticMin?: boolean
}

/** Compute an adaptive column width covering header text/buttons and sampled cell contents within a sane cap. */
export function computeAutoFitColumnWidth<Row>(
  column: DataTableColumn<Row>,
  rows: readonly Row[],
  options: AutoFitColumnWidthOptions = {},
): number {
  if (typeof column.pixelWidth === 'number' && Number.isFinite(column.pixelWidth)) {
    return clampColumnWidth(column.pixelWidth)
  }

  const preserveSemanticMin = options.preserveSemanticMin ?? true
  const baseWidth = preserveSemanticMin
    ? defaultTableColumnWidth(column as DataTableColumn<unknown>)
    : (typeof column.minWidth === 'number' && Number.isFinite(column.minWidth)
        ? clampColumnWidth(column.minWidth)
        : MIN_RESIZABLE_COLUMN_WIDTH)

  const headerMinWidth = computeHeaderMinColumnWidth(column, options)

  const skipContentSampling = Boolean(
    column.pinnedEnd
    || column.width === 'compact-control'
    || column.width === 'actions'
    || column.width === 'wide-actions',
  )
  if (skipContentSampling || rows.length === 0) {
    return clampColumnWidth(Math.max(baseWidth, headerMinWidth))
  }

  const contentCap = options.maxContentWidth
    ?? AUTO_FIT_MAX_BY_SEMANTIC_WIDTH[column.width ?? 'content']
    ?? AUTO_FIT_MAX_COLUMN_WIDTH
  const sampleCount = Math.min(rows.length, AUTO_FIT_SAMPLE_ROW_LIMIT)
  let maxContentWidth = 0
  for (let i = 0; i < sampleCount; i += 1) {
    const text = extractAutoFitCellText(column, rows[i])
    if (!text) continue
    // Split multi-line text and measure the longest line, capping string length for speed
    const lines = text.length > 240 ? [text.slice(0, 240)] : text.split(/\r?\n/)
    for (const line of lines) {
      const lineWidth = estimateTextWidthPx(line.trim(), 13, false) + 24
      if (lineWidth > maxContentWidth) {
        maxContentWidth = lineWidth
        if (maxContentWidth >= contentCap) break
      }
    }
    if (maxContentWidth >= contentCap) break
  }

  const cappedContentWidth = Math.min(contentCap, maxContentWidth)
  return clampColumnWidth(Math.max(baseWidth, headerMinWidth, cappedContentWidth))
}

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

  const regular = visible.filter(({ column }) => !column.pinnedEnd)
  const pinnedEnd = visible.filter(({ column }) => Boolean(column.pinnedEnd))

  return [...regular, ...pinnedEnd].map(({ column }) => column)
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
