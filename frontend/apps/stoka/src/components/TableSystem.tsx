/* eslint-disable react-refresh/only-export-components */
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { ChevronRight, GripVertical, ListFilter, X } from 'lucide-react'
import { ChoiceSelectControl, ChoiceSelectMenu, type ChoiceSelectOption } from '@trada/ui/choiceSelect'
import { DateInput } from '@trada/ui/form'
import { FloatingPopover } from '@trada/ui/floating'
import { DataTableColumnGroup, TableEmptyState, type DataTableColumnSpec, type DataTableColumnWidth } from '@trada/ui/table'
import {
  type DateColumnFilter,
  type NumberColumnFilter,
  type NumberFilterOp,
} from '../tableColumnFilters'
import { FormulaValue } from './FormulaValue'
import { Button, Checkbox, type CheckedState } from './Primitives'
import './tableEnhancements.css'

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

function sortStackFromTableSort(sort?: TableSortState | TableSortStack): TableSortStack {
  if (!sort) return []
  return Array.isArray(sort) ? sort : [sort]
}

function appendSortChipDragPreview(
  event: DragEvent<HTMLButtonElement>,
  priority: number,
  label: string,
  directionLabel: string,
) {
  if (!event.dataTransfer || typeof event.dataTransfer.setDragImage !== 'function') return
  if (typeof document === 'undefined') return

  const preview = document.createElement('div')
  preview.className = 'table-sort-chip-drag-preview'

  const priorityNode = document.createElement('span')
  priorityNode.className = 'table-sort-chip-drag-preview__priority'
  priorityNode.textContent = String(priority)

  const labelNode = document.createElement('span')
  labelNode.className = 'table-sort-chip-drag-preview__label'
  labelNode.textContent = label

  const directionNode = document.createElement('span')
  directionNode.className = 'table-sort-chip-drag-preview__direction'
  directionNode.textContent = directionLabel

  preview.append(priorityNode, labelNode, directionNode)
  document.body.append(preview)

  const rect = event.currentTarget.getBoundingClientRect()
  event.dataTransfer.setDragImage(preview, Math.min(92, Math.max(24, rect.width / 2)), Math.max(12, rect.height / 2))
  window.setTimeout(() => preview.remove(), 0)
}

export const tableSystemClassNames = {
  shell: 'table-shell',
  controlBar: 'table-control-bar',
  controlSummary: 'table-control-summary',
  wrap: 'table-wrap',
  table: 'data-table',
  compactTable: 'data-table--compact',
  bulkControl: 'table-bulk-control',
  bulkSelect: 'table-bulk-select',
  bulkActions: 'table-bulk-actions',
  headerControl: 'table-header-control',
  sortableHeaderButton: 'table-header-title table-header-title--button',
  filterButton: 'table-filter-button',
  filterButtonActive: 'table-filter-button--active',
  filterLayer: 'table-filter-layer',
  filterOption: 'table-filter-option',
  rowClickable: 'data-table-row--clickable',
  rowSelected: 'data-table-row--selected',
} as const

const explainableColumnTitlePattern = /日期|时间|吨|数量|箱|率|比例|天|周期|库存|缺口|需求|计划|覆盖|预警|大小|更新|创建|到仓|入仓|期末|期初/
const rowClickInteractiveSelector = [
  'a',
  'button',
  'input',
  'select',
  'textarea',
  'label',
  'summary',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="combobox"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="switch"]',
  '[tabindex]:not([tabindex="-1"])',
  '[data-row-click-ignore]',
].join(',')

function isPrimitiveCellContent(content: ReactNode): content is string | number {
  return typeof content === 'string' || typeof content === 'number'
}

function isInteractiveRowClickTarget(target: EventTarget | null, rowElement: HTMLTableRowElement) {
  if (!(target instanceof Element)) return false
  const interactiveElement = target.closest(rowClickInteractiveSelector)
  return Boolean(interactiveElement && interactiveElement !== rowElement && rowElement.contains(interactiveElement))
}

function shouldExplainTableCell(title: string, content: string | number) {
  const text = String(content).trim()
  if (!text || text === '-') return false
  return explainableColumnTitlePattern.test(title) && /\d/.test(text)
}

function formulaForTableCell(title: string, content: string | number) {
  const text = String(content)
  if (/\d{4}[-/年]\d{1,2}[-/月]\d{1,2}|^\d{2}\/\d{2}/.test(text) || /日期|时间|更新|创建|周期|到仓|入仓/.test(title)) {
    return `${title} = 当前记录日期字段；派生日期由服务端按业务日历和节点耗时计算后返回。`
  }
  return `${title} = 当前记录数值字段；如为汇总值，则为当前筛选范围内相关记录求和。`
}

function renderTableCellContent<Row extends Record<string, unknown>>(column: DataTableColumn<Row>, row: Row) {
  const content = column.render(row)
  if (!isPrimitiveCellContent(content) || !shouldExplainTableCell(column.title, content)) return content
  return (
    <FormulaValue label={column.title} formula={formulaForTableCell(column.title, content)}>
      {content}
    </FormulaValue>
  )
}

const semanticColumnWidths: Record<DataTableColumnWidth, number> = {
  identity: 152,
  status: 88,
  'compact-control': 72,
  date: 152,
  quantity: 120,
  actions: 160,
  'wide-actions': 224,
  content: 128,
  'wide-content': 224,
}

const minResizableColumnWidth = 72
const maxResizableColumnWidth = 1200

type RenderedColumn<Row extends Record<string, unknown>> =
  | { type: 'column'; column: DataTableColumn<Row>; sourceIndex: number; pixelWidth: number; pinnedOffset?: number }
  | { type: 'spacer'; key: string; pixelWidth: number }

type RenderedBodyEntry<Row extends Record<string, unknown>> =
  | { type: 'group'; group: DataTableRowGroupSegment; depth: number; collapsed: boolean }
  | { type: 'row'; row: Row; sourceIndex: number }

function clampColumnWidth(value: number) {
  return Math.min(maxResizableColumnWidth, Math.max(minResizableColumnWidth, Math.round(value)))
}

export function defaultTableColumnWidth(column: Pick<DataTableColumn, 'width' | 'pixelWidth'>) {
  return clampColumnWidth(column.pixelWidth ?? semanticColumnWidths[column.width])
}

function orderedVisibleColumns<Row extends Record<string, unknown>>(
  columns: readonly DataTableColumn<Row>[],
  settings?: TableColumnSettingsState,
) {
  const preferences = settings?.columns ?? {}
  const orderIndex = new Map((settings?.order ?? []).map((key, index) => [key, index]))
  const visible = columns
    .filter((column) => column.required || preferences[column.key]?.visible !== false)
    .map((column, sourceIndex) => ({ column, sourceIndex }))
    .sort((left, right) => (orderIndex.get(left.column.key) ?? Number.MAX_SAFE_INTEGER) - (orderIndex.get(right.column.key) ?? Number.MAX_SAFE_INTEGER))

  // A fixed column needs to precede the scrollable set for native-table sticky
  // positioning. Keep its configured relative order while putting it at the left edge.
  return [
    ...visible.filter(({ column }) => preferences[column.key]?.pinned ?? column.pinned),
    ...visible.filter(({ column }) => !(preferences[column.key]?.pinned ?? column.pinned)),
  ].map(({ column }) => column)
}

function buildGroupedEntries<Row extends Record<string, unknown>>(
  rows: readonly Row[],
  rowGroupPath: DataTableProps<Row>['rowGroupPath'],
  collapsedGroupKeys: ReadonlySet<string>,
): RenderedBodyEntry<Row>[] {
  if (!rowGroupPath) return rows.map((row, sourceIndex) => ({ type: 'row', row, sourceIndex }))

  const entries: RenderedBodyEntry<Row>[] = []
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

function groupedColumns<Row extends Record<string, unknown>>(columns: readonly RenderedColumn<Row>[]) {
  const groups: Array<{ title: string; count: number }> = []
  for (const entry of columns) {
    const title = entry.type === 'column' ? entry.column.groupTitle ?? '' : ''
    const previous = groups.at(-1)
    if (previous && previous.title === title) previous.count += 1
    else groups.push({ title, count: 1 })
  }
  return groups
}

export function DataTable({
  columns,
  rows,
  empty = '暂无数据',
  compact = true,
  controlMode,
  sort,
  onSort,
  controlSummary,
  controlsPosition = 'top',
  bulkSelection,
  rowClassName,
  onRowClick,
  onRowContextMenu,
  rowPopupState,
  columnSettings,
  onColumnResize,
  rowGroupPath,
  collapsedGroupKeys,
  onToggleGroup,
  virtualRows,
  horizontalWindow,
  ariaLabel,
}: DataTableProps) {
  const tableId = useId()
  const shellRef = useRef<HTMLDivElement | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const filterAnchorRef = useRef<HTMLButtonElement | null>(null)
  const filterButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const [openFilterKey, setOpenFilterKey] = useState<string | null>(null)
  const [filterPopoverWidth, setFilterPopoverWidth] = useState(168)
  const [viewportState, setViewportState] = useState({ scrollLeft: 0, scrollTop: 0, width: 0 })
  useEffect(() => {
    const element = viewportRef.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      setViewportState((current) => current.width === element.clientWidth ? current : { ...current, width: element.clientWidth })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const [resizedColumnWidths, setResizedColumnWidths] = useState<Record<string, number>>({})
  const activeSorts = sortStackFromTableSort(sort)
  const missingColumnGeometry = columns.filter((column) => !column.width)
  if (missingColumnGeometry.length > 0) {
    throw new Error(`DataTable requires an explicit semantic width for every column: ${missingColumnGeometry.map((column) => column.key).join(', ')}`)
  }
  const visibleColumns = useMemo(() => orderedVisibleColumns(columns, columnSettings), [columns, columnSettings])
  const columnWidth = (column: DataTableColumn<Record<string, unknown>>) => clampColumnWidth(
    (columnSettings ? columnSettings.columns?.[column.key]?.pixelWidth : resizedColumnWidths[column.key])
      ?? defaultTableColumnWidth(column),
  )
  const requestedPinnedColumns = visibleColumns.filter((column) => columnSettings?.columns?.[column.key]?.pinned ?? column.pinned)
  // Preserve the saved preference while leaving at least one readable column
  // of scrollable space on narrow screens or after widening fixed columns.
  const requestedPinnedWidth = requestedPinnedColumns.reduce((total, column) => total + columnWidth(column), 0)
  const pinnedColumns = viewportState.width > 0 && requestedPinnedWidth > viewportState.width - 120 ? [] : requestedPinnedColumns
  const scrollableColumns = visibleColumns.filter((column) => !pinnedColumns.includes(column))
  const pinnedWidth = pinnedColumns.reduce((total, column) => total + columnWidth(column), 0)
  const horizontalConfig = horizontalWindow === true ? {} : horizontalWindow || undefined
  const horizontalOverscan = horizontalConfig?.overscanPx ?? 280
  const scrollableViewportWidth = Math.max(0, viewportState.width - pinnedWidth)
  // The pinned strip cancels its own horizontal movement; the remaining
  // viewport starts at scrollLeft in the scrollable columns' coordinates.
  const scrollableScrollLeft = viewportState.scrollLeft
  let windowStartIndex = 0
  let windowEndIndex = scrollableColumns.length
  if (horizontalConfig && viewportState.width > 0) {
    let runningWidth = 0
    const minimum = Math.max(0, scrollableScrollLeft - horizontalOverscan)
    while (windowStartIndex < scrollableColumns.length && runningWidth + columnWidth(scrollableColumns[windowStartIndex]) < minimum) {
      runningWidth += columnWidth(scrollableColumns[windowStartIndex])
      windowStartIndex += 1
    }
    windowEndIndex = windowStartIndex
    const maximum = scrollableScrollLeft + scrollableViewportWidth + horizontalOverscan
    while (windowEndIndex < scrollableColumns.length && runningWidth < maximum) {
      runningWidth += columnWidth(scrollableColumns[windowEndIndex])
      windowEndIndex += 1
    }
  }
  const beforeWindowWidth = scrollableColumns.slice(0, windowStartIndex).reduce((total, column) => total + columnWidth(column), 0)
  const windowColumns = scrollableColumns.slice(windowStartIndex, windowEndIndex)
  const afterWindowWidth = scrollableColumns.slice(windowEndIndex).reduce((total, column) => total + columnWidth(column), 0)
  const visibleColumnIndex = new Map([...pinnedColumns, ...scrollableColumns].map((column, index) => [column.key, index]))
  const renderedColumns = [
    ...pinnedColumns,
    ...(beforeWindowWidth > 0 ? [{ type: 'spacer' as const, key: 'before-horizontal-window', pixelWidth: beforeWindowWidth }] : []),
    ...windowColumns,
    ...(afterWindowWidth > 0 ? [{ type: 'spacer' as const, key: 'after-horizontal-window', pixelWidth: afterWindowWidth }] : []),
  ].map((entry) => {
    if ('type' in entry) return entry
    const pinnedOffset = pinnedColumns.indexOf(entry) >= 0
      ? pinnedColumns.slice(0, pinnedColumns.indexOf(entry)).reduce((total, column) => total + columnWidth(column), 0)
      : undefined
    return { type: 'column' as const, column: entry, sourceIndex: visibleColumnIndex.get(entry.key) ?? 0, pixelWidth: columnWidth(entry), pinnedOffset }
  }) as Array<RenderedColumn<Record<string, unknown>>>
  const columnGeometry: DataTableColumnSpec[] = renderedColumns
    .filter((entry): entry is Extract<RenderedColumn<Record<string, unknown>>, { type: 'column' }> => entry.type === 'column')
    .map(({ column }) => ({ key: column.key, width: column.width }))
  const usesCustomColumnGeometry = renderedColumns.some((entry) => entry.type === 'spacer' || entry.pixelWidth !== semanticColumnWidths[entry.type === 'column' ? entry.column.width : 'content'])
    || renderedColumns.some((entry) => entry.type === 'column' && entry.pinnedOffset !== undefined)
  const fixedGeometry = usesCustomColumnGeometry || Boolean(horizontalConfig || onColumnResize)
  const tablePixelWidth = visibleColumns.reduce((total, column) => total + columnWidth(column), 0)
  const tableControlsEnabled = controlMode ?? visibleColumns.some((column) => column.sortField || column.filterControl)
  const openFilterColumn = openFilterKey ? visibleColumns.find((column) => column.key === openFilterKey && column.filterControl) : undefined
  const hasControlBar = Boolean(controlSummary || bulkSelection)
  const hasFooter = visibleColumns.some((column) => column.footer !== undefined)
  const hasGroups = visibleColumns.some((column) => column.groupTitle)
  const columnGroups = groupedColumns(renderedColumns)
  const collapsedKeys = useMemo(() => new Set(collapsedGroupKeys ?? []), [collapsedGroupKeys])
  const bodyEntries = useMemo(() => buildGroupedEntries(rows, rowGroupPath, collapsedKeys), [rows, rowGroupPath, collapsedKeys])
  const virtualConfig = virtualRows === true ? {} : virtualRows || undefined
  const virtualRowHeight = virtualConfig?.rowHeight ?? 40
  const virtualOverscan = virtualConfig?.overscan ?? 8
  const virtualHeight = virtualConfig?.height ?? 560
  const virtualStart = virtualConfig ? Math.max(0, Math.floor(viewportState.scrollTop / virtualRowHeight) - virtualOverscan) : 0
  const virtualEnd = virtualConfig
    ? Math.min(bodyEntries.length, Math.ceil((viewportState.scrollTop + virtualHeight) / virtualRowHeight) + virtualOverscan)
    : bodyEntries.length
  const renderedBodyEntries = bodyEntries.slice(virtualStart, virtualEnd)
  const controlBar = hasControlBar ? (
    <div className="table-control-bar">
      {controlSummary ? <div className="table-control-copy">{controlSummary}</div> : null}
      {bulkSelection ? <TableBulkSelectionControl bulkSelection={bulkSelection} /> : null}
    </div>
  ) : null

  const toggleFilter = (filterKey: string, anchor: HTMLButtonElement) => {
    if (openFilterKey === filterKey) {
      setOpenFilterKey(null)
      return
    }
    filterAnchorRef.current = anchor
    setFilterPopoverWidth(Math.max(168, Math.ceil(anchor.getBoundingClientRect().width)))
    setOpenFilterKey(filterKey)
  }

  const closeFilterAfterSelection = (target: EventTarget | null) => {
    if (target instanceof HTMLSelectElement) {
      setOpenFilterKey(null)
    }
  }
  const closeFilterAfterOptionClick = (target: EventTarget | null) => {
    if (!(target instanceof Element)) return
    if (target.closest('[data-table-filter-option]')) {
      setOpenFilterKey(null)
    }
  }

  const syncViewport = (element: HTMLDivElement) => {
    setViewportState((current) => {
      const next = { scrollLeft: element.scrollLeft, scrollTop: element.scrollTop, width: element.clientWidth }
      return current.scrollLeft === next.scrollLeft && current.scrollTop === next.scrollTop && current.width === next.width ? current : next
    })
  }

  const resizeColumn = (column: DataTableColumn, width: number) => {
    const nextWidth = clampColumnWidth(width)
    setResizedColumnWidths((current) => ({ ...current, [column.key]: nextWidth }))
    onColumnResize?.(column.key, nextWidth)
  }

  const startColumnResize = (event: React.PointerEvent<HTMLButtonElement>, column: DataTableColumn, startWidth: number) => {
    event.preventDefault()
    event.stopPropagation()
    const pointerStart = event.clientX
    const handle = event.currentTarget
    handle.setPointerCapture?.(event.pointerId)
    const onPointerMove = (moveEvent: PointerEvent) => resizeColumn(column, startWidth + moveEvent.clientX - pointerStart)
    const onPointerEnd = () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerEnd)
      window.removeEventListener('pointercancel', onPointerEnd)
    }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerEnd)
    window.addEventListener('pointercancel', onPointerEnd)
  }

  const pinnedStyle = (entry: Extract<RenderedColumn<Record<string, unknown>>, { type: 'column' }>) => entry.pinnedOffset === undefined
    ? undefined
    : ({ '--table-pinned-offset': `${entry.pinnedOffset}px` } as CSSProperties)

  const renderResizeHandle = (column: DataTableColumn<Record<string, unknown>>, pixelWidth: number) => onColumnResize ? (
    <button
      aria-label={`调整${column.title}列宽`}
      aria-orientation="vertical"
      aria-valuemax={maxResizableColumnWidth}
      aria-valuemin={minResizableColumnWidth}
      aria-valuenow={pixelWidth}
      className="data-table-column-resize-handle"
      role="separator"
      type="button"
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          resizeColumn(column, pixelWidth + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 24 : 8))
        }
        if (event.key === 'Home') {
          event.preventDefault()
          resizeColumn(column, minResizableColumnWidth)
        }
        if (event.key === 'End') {
          event.preventDefault()
          resizeColumn(column, maxResizableColumnWidth)
        }
      }}
      onPointerDown={(event) => startColumnResize(event, column, pixelWidth)}
    />
  ) : null

  return (
    <div className="table-shell" ref={shellRef}>
      {controlsPosition === 'top' ? controlBar : null}
      <div
        className={['table-wrap', 'table-viewport', virtualConfig ? 'table-wrap--virtual' : undefined].filter(Boolean).join(' ')}
        style={{
          '--table-viewport-width': viewportState.width > 0 ? `${viewportState.width}px` : undefined,
          '--table-virtual-height': virtualConfig ? `${virtualHeight}px` : undefined,
          '--table-virtual-row-height': virtualConfig ? `${virtualRowHeight}px` : undefined,
        } as CSSProperties}
        onScroll={(event) => syncViewport(event.currentTarget)}
        ref={(element) => {
          viewportRef.current = element
          if (element) syncViewport(element)
        }}
      >
        <table
          aria-colcount={visibleColumns.length}
          aria-rowcount={bodyEntries.length + 1}
          aria-label={ariaLabel}
          className={[
            'data-table',
            compact ? 'data-table--compact' : undefined,
            'data-table--semantic',
            fixedGeometry ? 'data-table--fixed-geometry' : undefined,
          ].filter(Boolean).join(' ')}
          style={fixedGeometry ? { width: tablePixelWidth, minWidth: tablePixelWidth, tableLayout: 'fixed' } : undefined}
        >
          {fixedGeometry ? (
            <colgroup>
              {renderedColumns.map((entry) => entry.type === 'spacer' ? (
                <col aria-hidden="true" className="data-table-horizontal-spacer" key={entry.key} style={{ width: entry.pixelWidth }} />
              ) : (
                <col className={`trada-data-table__column trada-data-table__column--${entry.column.width}`} key={entry.column.key} style={{ width: entry.pixelWidth }} />
              ))}
            </colgroup>
          ) : <DataTableColumnGroup columns={columnGeometry} />}
          <thead>
            {hasGroups ? <tr className="data-table-column-groups">
              {columnGroups.map((group, index) => <th key={index} scope="colgroup" colSpan={group.count}>{group.title}</th>)}
            </tr> : null}
            <tr>
              {renderedColumns.map((entry) => {
                if (entry.type === 'spacer') return <th aria-hidden="true" className="data-table-horizontal-spacer" key={entry.key} />
                const { column } = entry
                const activeSortIndex = column.sortField
                  ? activeSorts.findIndex((item) => item.field === column.sortField)
                  : -1
                const activeSort = activeSortIndex >= 0 ? activeSorts[activeSortIndex] : undefined
                const filterMenuId = `${tableId}-${column.key}-filter-menu`
                const isFilterOpen = openFilterKey === column.key
                const filterButtonLabel = column.filterActive ? `${column.title}筛选，已筛选` : `${column.title}筛选`
                const headerClassName = tableControlsEnabled || onColumnResize
                  ? [
                    'table-control-head',
                    isFilterOpen ? 'table-control-head--filter-open' : undefined,
                  ].filter(Boolean).join(' ')
                  : undefined
                const filterButtonClassName = [
                  'table-filter-button',
                  column.filterActive ? 'table-filter-button--active' : undefined,
                  isFilterOpen ? 'table-filter-button--open' : undefined,
                ].filter(Boolean).join(' ')
                return (
                  <th
                    aria-colindex={entry.sourceIndex + 1}
                    className={[headerClassName, onColumnResize ? 'data-table-column--resizable' : undefined, entry.pinnedOffset !== undefined ? 'data-table-column--pinned' : undefined].filter(Boolean).join(' ')}
                    key={column.key}
                    scope="col"
                    style={pinnedStyle(entry)}
                  >
                    {tableControlsEnabled ? (
                      <div className="table-header-control">
                        <div className={`table-header-title-row${onColumnResize ? ' table-header-title-row--resizable' : ''}`}>
                          {column.sortField ? (
                            <button
                              aria-label={activeSort ? `${column.title}${activeSort.direction === 'asc' ? '↑' : '↓'}` : undefined}
                              className="table-header-title table-header-title--button"
                              type="button"
                              onClick={() => {
                                setOpenFilterKey(null)
                                onSort?.(column.sortField as string)
                              }}
                            >
                              <span>{column.titleContent ?? column.title}</span>
                              {activeSort ? (
                                <span className="sort-indicator">
                                  <span className="sort-priority">{activeSortIndex + 1}</span>
                                  <span aria-hidden="true">{activeSort.direction === 'asc' ? '↑' : '↓'}</span>
                                </span>
                              ) : null}
                            </button>
                          ) : (
                            <span className="table-header-title">{column.titleContent ?? column.title}</span>
                          )}
                          {column.filterControl ? (
                            <button
                              aria-controls={filterMenuId}
                              aria-expanded={isFilterOpen}
                              aria-label={filterButtonLabel}
                              className={filterButtonClassName}
                              ref={(node) => {
                                filterButtonRefs.current[column.key] = node
                              }}
                              title={column.filterActive ? `${column.title}已筛选` : `${column.title}筛选`}
                              type="button"
                              onClick={(event) => toggleFilter(column.key, event.currentTarget)}
                            >
                              <ListFilter size={14} strokeWidth={2.2} />
                            </button>
                          ) : (
                            <span className="table-filter-placeholder" aria-hidden="true" />
                          )}
                        </div>
                      </div>
                    ) : <span className="table-header-title">{column.titleContent ?? column.title}</span>}
                    {renderResizeHandle(column, entry.pixelWidth)}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <TableEmptyState colSpan={renderedColumns.length} title={empty} />
            ) : (
              <>
                {virtualStart > 0 ? <tr aria-hidden="true" className="data-table-virtual-spacer"><td colSpan={renderedColumns.length} style={{ height: virtualStart * virtualRowHeight }} /></tr> : null}
                {renderedBodyEntries.map((entry) => {
                  if (entry.type === 'group') {
                    const groupContent = (
                      <>
                        <ChevronRight aria-hidden="true" className={entry.collapsed ? undefined : 'data-table-group-toggle__icon--expanded'} size={15} />
                        <span>{entry.group.label}</span>
                        {entry.group.summary ? <span className="data-table-group-summary">{entry.group.summary}</span> : null}
                      </>
                    )
                    return (
                      <tr className="data-table-group-row" key={`group-${entry.group.key}`}>
                        <th colSpan={renderedColumns.length} scope="rowgroup" style={{ '--table-group-depth': entry.depth } as CSSProperties}>
                          {onToggleGroup ? <button aria-expanded={!entry.collapsed} aria-label={entry.group.ariaLabel ?? `${entry.collapsed ? '展开' : '折叠'} ${String(entry.group.label)}`} className="data-table-group-toggle" type="button" onClick={() => onToggleGroup(entry.group.key)}>{groupContent}</button> : <span className="data-table-group-toggle data-table-group-toggle--static">{groupContent}</span>}
                        </th>
                      </tr>
                    )
                  }
                  const { row, sourceIndex } = entry
                const className = [rowClassName?.(row), onRowClick || onRowContextMenu ? 'data-table-row--clickable' : undefined]
                  .filter(Boolean)
                  .join(' ') || undefined
                const popupState = onRowClick || onRowContextMenu ? rowPopupState?.(row) : undefined
                return (
                  <tr
                    key={String(row.id || row.key || sourceIndex)}
                    aria-controls={popupState?.controls}
                    aria-expanded={popupState?.expanded}
                    aria-haspopup={popupState?.hasPopup}
                    className={className}
                    tabIndex={onRowClick || onRowContextMenu ? 0 : undefined}
                    onContextMenu={onRowContextMenu ? (event) => {
                      if (isInteractiveRowClickTarget(event.target, event.currentTarget)) return
                      event.preventDefault()
                      onRowContextMenu(row, { event, rowElement: event.currentTarget, trigger: 'pointer', clientX: event.clientX, clientY: event.clientY })
                    } : undefined}
                    onClick={onRowClick
                      ? (event) => {
                        if (isInteractiveRowClickTarget(event.target, event.currentTarget)) return
                        onRowClick(row, {
                          event,
                          rowElement: event.currentTarget,
                          trigger: 'pointer',
                          clientX: event.clientX,
                          clientY: event.clientY,
                        })
                      }
                      : undefined}
                    onKeyDown={onRowClick || onRowContextMenu
                      ? (event) => {
                        if (event.target !== event.currentTarget) return
                        if (onRowContextMenu && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
                          event.preventDefault()
                          onRowContextMenu(row, { event, rowElement: event.currentTarget, trigger: 'keyboard' })
                          return
                        }
                        if (onRowClick && (event.key === 'Enter' || event.key === ' ')) {
                          event.preventDefault()
                          onRowClick(row, { event, rowElement: event.currentTarget, trigger: 'keyboard' })
                        }
                      }
                      : undefined}
                  >
                    {renderedColumns.map((columnEntry) => columnEntry.type === 'spacer' ? (
                      <td aria-hidden="true" className="data-table-horizontal-spacer" key={columnEntry.key} />
                    ) : (
                      <td
                        aria-colindex={columnEntry.sourceIndex + 1}
                        className={columnEntry.pinnedOffset !== undefined ? 'data-table-column--pinned' : undefined}
                        key={columnEntry.column.key}
                        style={pinnedStyle(columnEntry)}
                      >{renderTableCellContent(columnEntry.column, row)}</td>
                    ))}
                  </tr>
                )
                })}
                {virtualConfig && virtualEnd < bodyEntries.length ? <tr aria-hidden="true" className="data-table-virtual-spacer"><td colSpan={renderedColumns.length} style={{ height: (bodyEntries.length - virtualEnd) * virtualRowHeight }} /></tr> : null}
              </>
            )}
          </tbody>
          {hasFooter ? (
            <tfoot>
              <tr aria-label="筛选结果合计" className="data-table-summary-row">
                {renderedColumns.map((entry) => entry.type === 'spacer' ? <td aria-hidden="true" className="data-table-horizontal-spacer" key={entry.key} /> : (
                  <td className={entry.pinnedOffset !== undefined ? 'data-table-column--pinned' : undefined} key={entry.column.key} style={pinnedStyle(entry)}>{entry.column.footer ?? '—'}</td>
                ))}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
      {controlsPosition === 'bottom' ? controlBar : null}
      <FloatingPopover
          anchorRef={filterAnchorRef}
          className={[
            'table-header-filter',
            'table-filter-layer',
            openFilterColumn?.filterActive ? 'table-header-filter--active' : undefined,
          ].filter(Boolean).join(' ')}
          id={`${tableId}-${openFilterColumn?.key ?? 'filter'}-filter-menu`}
          label={`${openFilterColumn?.title ?? '表格'}筛选选单`}
          open={Boolean(openFilterColumn)}
          placement="bottom-start"
          role="dialog"
          width={filterPopoverWidth}
          onChangeCapture={(event) => closeFilterAfterSelection(event.target)}
          onClick={(event) => closeFilterAfterOptionClick(event.target)}
          onClose={() => setOpenFilterKey(null)}
        >
          {openFilterColumn?.filterControl}
        </FloatingPopover>
    </div>
  )
}

type TableFilterSelectProps = {
  label: string
  options: ChoiceSelectOption[]
  allLabel?: string
} & (
  | {
    value: string
    onChange: (value: string) => void
    allowMultiSelect?: false
  }
  | {
    value: readonly string[]
    onChange: (value: string[]) => void
    allowMultiSelect: true
  }
)

export function TableFilterSelect({
  label,
  value,
  onChange,
  options,
  allLabel = '全部',
  allowMultiSelect = false,
}: TableFilterSelectProps) {
  const selectedValues = Array.isArray(value) ? [...value] : value ? [value] : []
  return (
    <ChoiceSelectMenu
      label={label}
      selectedValues={selectedValues}
      onSelectedValuesChange={(values) => {
        if (allowMultiSelect) (onChange as (next: string[]) => void)(values)
        else (onChange as (next: string) => void)(values[0] ?? '')
      }}
      options={options}
      allLabel={allLabel}
      allowMultiSelect={allowMultiSelect}
    />
  )
}

const numberFilterOpOptions: Array<{ value: NumberFilterOp; label: string }> = [
  { value: 'gte', label: '大于等于' },
  { value: 'lte', label: '小于等于' },
  { value: 'eq', label: '等于' },
  { value: 'between', label: '介于' },
  { value: 'empty', label: '为空' },
]

export function TableFilterNumber({
  value,
  onChange,
}: {
  value: NumberColumnFilter | null
  onChange: (value: NumberColumnFilter | null) => void
}) {
  const filter = value ?? { op: 'gte' as const, value: '' }

  return (
    <div className="table-filter-stack">
      <ChoiceSelectControl
        label="比较方式"
        ariaLabel="数字筛选比较方式"
        selectedValues={[filter.op]}
        onSelectedValuesChange={(values) => {
          const op = (values[0] as NumberFilterOp | undefined) ?? 'gte'
          if (op === 'empty') {
            onChange({ op })
            return
          }
          if (op === 'between') {
            onChange({ op, min: filter.min ?? filter.value ?? '', max: filter.max ?? '' })
            return
          }
          onChange({ op, value: filter.value ?? filter.min ?? '' })
        }}
        options={numberFilterOpOptions}
        allLabel="大于等于"
        sortOptions={false}
      />
      {filter.op === 'empty' ? null : filter.op === 'between' ? (
        <div className="table-filter-number-values">
          <input
            aria-label="筛选最小值"
            inputMode="decimal"
            placeholder="最小值"
            type="number"
            value={filter.min ?? ''}
            onChange={(event) => onChange({ op: 'between', min: event.target.value, max: filter.max ?? '' })}
          />
          <input
            aria-label="筛选最大值"
            inputMode="decimal"
            placeholder="最大值"
            type="number"
            value={filter.max ?? ''}
            onChange={(event) => onChange({ op: 'between', min: filter.min ?? '', max: event.target.value })}
          />
        </div>
      ) : (
        <input
          aria-label="筛选数值"
          inputMode="decimal"
          placeholder="数值"
          type="number"
          value={filter.value ?? ''}
          onChange={(event) => onChange({ op: filter.op, value: event.target.value })}
        />
      )}
    </div>
  )
}

export function TableFilterDateRange({
  value,
  onChange,
}: {
  value: DateColumnFilter | null
  onChange: (value: DateColumnFilter | null) => void
}) {
  const filter = value ?? {}
  const empty = Boolean(filter.empty)

  return (
    <div className="table-filter-date-range">
      <Checkbox
        ariaLabel="筛选空值"
        checked={empty}
        size="compact"
        onCheckedChange={(checked) => onChange(checked ? { empty: true } : { from: '', to: '' })}
      >
        为空
      </Checkbox>
      {empty ? null : (
        <>
          <DateInput ariaLabel="筛选开始日期" value={filter.from ?? ''} onChange={(from) => onChange({ empty: false, from, to: filter.to ?? '' })} />
          <DateInput ariaLabel="筛选结束日期" value={filter.to ?? ''} onChange={(to) => onChange({ empty: false, from: filter.from ?? '', to })} />
        </>
      )}
    </div>
  )
}

export type TableFilterChip = {
  key: string
  label: string
  onClear: () => void
}

export function TableControlSummary({
  sortLabel,
  sortChips,
  onSortReorder,
  filters,
}: {
  sortLabel: string
  sortChips?: TableSortChip[]
  onSortReorder?: (fromIndex: number, toIndex: number) => void
  filters: TableFilterChip[]
}) {
  const draggedSortIndexRef = useRef<number | null>(null)
  const suppressSortClickRef = useRef(false)
  const [draggingSortIndex, setDraggingSortIndex] = useState<number | null>(null)
  const [sortDropTargetIndex, setSortDropTargetIndex] = useState<number | null>(null)
  const canDragSorts = Boolean(onSortReorder && sortChips && sortChips.length > 1)

  const clearSortDragState = () => {
    draggedSortIndexRef.current = null
    suppressSortClickRef.current = false
    setDraggingSortIndex(null)
    setSortDropTargetIndex(null)
  }

  return (
    <div className="table-control-summary">
      <span className="table-state-label">排序：</span>
      {sortChips && sortChips.length > 0 ? (
        sortChips.map((sortChip, index) => {
          const directionLabel = sortChip.direction === 'asc' ? '升序' : '降序'
          return (
            <button
              aria-label={`排序优先级 ${index + 1} ${sortChip.label} ${directionLabel}，拖动调整顺序`}
              className={[
                'table-state-chip',
                'table-state-chip--sort',
                'table-sort-chip',
                canDragSorts ? 'table-sort-chip--draggable' : undefined,
                draggingSortIndex === index ? 'table-sort-chip--dragging' : undefined,
                sortDropTargetIndex === index ? 'table-sort-chip--drop-target' : undefined,
              ].filter(Boolean).join(' ')}
              draggable={canDragSorts}
              key={sortChip.key}
              title={canDragSorts ? '拖动调整排序优先级' : undefined}
              type="button"
              onClick={(event) => {
                if (suppressSortClickRef.current) {
                  suppressSortClickRef.current = false
                  event.preventDefault()
                  return
                }
                sortChip.onClear?.()
              }}
              onDragStart={(event) => {
                if (!canDragSorts) return
                draggedSortIndexRef.current = index
                suppressSortClickRef.current = true
                setDraggingSortIndex(index)
                if (event.dataTransfer) {
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', sortChip.key)
                }
                appendSortChipDragPreview(event, index + 1, sortChip.label, directionLabel)
              }}
              onDragEnter={() => {
                if (!canDragSorts) return
                if (draggedSortIndexRef.current === null || draggedSortIndexRef.current === index) return
                setSortDropTargetIndex(index)
              }}
              onDragOver={(event) => {
                if (!canDragSorts) return
                event.preventDefault()
                if (draggedSortIndexRef.current === null || draggedSortIndexRef.current === index) return
                setSortDropTargetIndex(index)
              }}
              onDrop={(event) => {
                if (!canDragSorts) return
                event.preventDefault()
                const fromIndex = draggedSortIndexRef.current
                clearSortDragState()
                if (fromIndex === null || fromIndex === index) return
                onSortReorder?.(fromIndex, index)
              }}
              onDragEnd={clearSortDragState}
            >
              {canDragSorts ? <GripVertical className="table-sort-chip__grip" size={14} strokeWidth={2} aria-hidden="true" /> : null}
              <span className="table-sort-chip__priority">{index + 1}</span>
              <span className="table-sort-chip__label">{sortChip.label}</span>
              <span className="table-sort-chip__direction">{directionLabel}</span>
              {sortChip.onClear ? <X className="table-sort-chip__remove" size={13} strokeWidth={2.4} aria-hidden="true" /> : null}
            </button>
          )
        })
      ) : (
        <span className="table-state-chip table-state-chip--sort">{sortLabel}</span>
      )}
      <span className="table-state-label">筛选：</span>
      {filters.length > 0 ? (
        filters.map((filter) => (
          <button className="table-state-chip table-state-chip--filter" key={filter.key} type="button" onClick={filter.onClear} title={`移除${filter.label}`}>
            {filter.label}
            <span aria-hidden="true">×</span>
          </button>
        ))
      ) : (
        <span className="table-state-chip table-state-chip--empty">无</span>
      )}
    </div>
  )
}

function TableBulkSelectionControl({
  bulkSelection,
}: {
  bulkSelection: DataTableBulkSelection
}) {
  const summaryLabel = bulkSelection.summaryLabel ?? `已选择 ${bulkSelection.selectedCount} / ${bulkSelection.totalCount} 条`
  const checked: CheckedState = bulkSelection.allSelected
    ? true
    : bulkSelection.selectedCount > 0
      ? 'mixed'
      : false

  return (
    <div className="table-bulk-control">
      <div
        className="table-bulk-select"
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest('button')) return
          bulkSelection.onToggleAll()
        }}
      >
        <Checkbox
          ariaLabel={bulkSelection.selectAllLabel}
          checked={checked}
          disabled={bulkSelection.disabled}
          onCheckedChange={bulkSelection.onToggleAll}
        />
        {summaryLabel}
      </div>
      {bulkSelection.actions.length > 0 ? (
        <div className="table-bulk-actions">
          {bulkSelection.actions.map((action) => (
            <Button
              variant={action.variant === 'danger' ? 'danger' : 'secondary'}
              disabled={action.disabled}
              key={action.key}
              onClick={action.onClick}
            >
              {action.icon}
              {action.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export function MatrixTable({
  ariaLabel,
  children,
  tableClassName,
  wrapClassName,
}: MatrixTableProps) {
  return (
    <div className={`${wrapClassName} table-viewport`}>
      <table aria-label={ariaLabel} className={`${tableClassName} trada-table-own-sticky-header`}>
        {children}
      </table>
    </div>
  )
}

export { TableColumnSettings } from './TableColumnSettings'
export type { TableColumnSettingsColumn, TableColumnSettingsProps } from './TableColumnSettings'

export const TableSystem = {
  DataTable,
  FilterSelect: TableFilterSelect,
  FilterNumber: TableFilterNumber,
  FilterDateRange: TableFilterDateRange,
  ControlSummary: TableControlSummary,
  MatrixTable,
  classNames: tableSystemClassNames,
} as const
