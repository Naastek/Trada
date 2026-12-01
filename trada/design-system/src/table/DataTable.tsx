import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type HTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
  type ThHTMLAttributes,
} from 'react'
import { ArrowDown, ArrowUp, ChevronRight, GripVertical, X } from 'lucide-react'
import { Checkbox, type CheckedState } from '../checkbox'
import { Button } from '../controls'
import { ScrollArea } from '../scrollArea'
import { LoadingState } from '../states'
import {
  DataTableColumnGroup,
  TableColumnFilter,
  TableEmptyState,
  type DataTableColumnSpec,
} from '../table'
import {
  MAX_RESIZABLE_COLUMN_WIDTH,
  MIN_RESIZABLE_COLUMN_WIDTH,
  buildGroupedEntries,
  clampColumnWidth,
  defaultTableColumnWidth,
  groupedColumns,
  orderedVisibleColumns,
  type DataTableBulkSelection,
  type DataTableColumn,
  type DataTableFrozenLayout,
  type DataTableHorizontalWindow,
  type DataTableRowClickMeta,
  type DataTableRowGroupSegment,
  type DataTableRowPopupState,
  type DataTableRowProps,
  type DataTableVirtualRows,
  type RenderedDataTableColumn,
  type TableColumnSettingsState,
  type TableFilterChip,
  type TableSortChip,
  type TableSortStack,
  type TableSortState,
} from './tableModel'

const ROW_CLICK_INTERACTIVE_SELECTOR = [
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

function isInteractiveRowClickTarget(target: EventTarget | null, rowElement: HTMLTableRowElement): boolean {
  if (!(target instanceof Element)) return false
  const interactiveElement = target.closest(ROW_CLICK_INTERACTIVE_SELECTOR)
  return Boolean(interactiveElement && interactiveElement !== rowElement && rowElement.contains(interactiveElement))
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) return
  if (typeof ref === 'function') ref(value)
  else if ('current' in ref) (ref as { current: T | null }).current = value
}

function sortStackFromValue(sort?: TableSortState | TableSortStack | null): TableSortStack {
  if (!sort) return []
  return Array.isArray(sort) ? sort : [sort]
}

function resolveDefaultRowKey<Row>(row: Row, index: number): string {
  if (row && typeof row === 'object') {
    const record = row as Record<string, unknown>
    if (record.id !== undefined && record.id !== null && String(record.id) !== '') return String(record.id)
    if (record.key !== undefined && record.key !== null && String(record.key) !== '') return String(record.key)
  }
  return String(index)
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
  preview.className = 'trada-table-sort-chip-drag-preview'

  const priorityNode = document.createElement('span')
  priorityNode.className = 'trada-table-sort-chip-drag-preview__priority'
  priorityNode.textContent = String(priority)

  const labelNode = document.createElement('span')
  labelNode.className = 'trada-table-sort-chip-drag-preview__label'
  labelNode.textContent = label

  const directionNode = document.createElement('span')
  directionNode.className = 'trada-table-sort-chip-drag-preview__direction'
  directionNode.textContent = directionLabel

  preview.append(priorityNode, labelNode, directionNode)
  document.body.append(preview)

  const rect = event.currentTarget.getBoundingClientRect()
  event.dataTransfer.setDragImage(preview, Math.min(92, Math.max(24, rect.width / 2)), Math.max(12, rect.height / 2))
  window.setTimeout(() => preview.remove(), 0)
}

export interface DataTableProps<Row = Record<string, unknown>> {
  columns: readonly DataTableColumn<Row>[]
  rows: readonly Row[]
  /** Stable row key extractor; defaults to `row.id ?? row.key ?? index`. */
  rowKey?: (row: Row, index: number) => string | number
  /** Empty state title when rows is empty. */
  emptyTitle?: ReactNode
  /** Empty state message when rows is empty. */
  emptyMessage?: ReactNode
  /** Optional action rendered inside empty state. */
  emptyAction?: ReactNode
  /** Suppress empty state row (e.g. while inline creating a new record). */
  hideEmptyState?: boolean
  /** Render loading state inside tbody. */
  loading?: boolean
  loadingMessage?: ReactNode
  /** Compact density (default true). */
  compact?: boolean
  /** Single sort or multi-column sort stack. */
  sort?: TableSortState | TableSortStack | null
  onSort?: (field: string) => void
  /** Control bar placement when controlSummary or bulkSelection is supplied. */
  controlsPosition?: 'top' | 'bottom'
  controlSummary?: ReactNode
  bulkSelection?: DataTableBulkSelection
  /** Per-row className. */
  rowClassName?: (row: Row, index: number) => string | undefined
  /** Extra props on `<tr>`. */
  getRowProps?: (row: Row, index: number) => DataTableRowProps | undefined
  onRowClick?: (row: Row, meta: DataTableRowClickMeta) => void
  onRowContextMenu?: (row: Row, meta: DataTableRowClickMeta) => void
  rowPopupState?: (row: Row) => DataTableRowPopupState | undefined
  /** Controlled column visibility, order, width and pinning. */
  columnSettings?: TableColumnSettingsState
  /** Enable interactive column resizing (pointer drag + keyboard). */
  resizable?: boolean
  onColumnResize?: (columnKey: string, pixelWidth: number) => void
  /** Explicit pinned column keys (in addition to column.pinned / columnSettings). */
  pinnedColumns?: readonly string[]
  /** Notifies caller of effective frozen column offsets & total frozen width. */
  onFrozenLayoutChange?: (layout: DataTableFrozenLayout) => void
  /** Grouping path per row (supports multi-level collapsible or static groups). */
  rowGroupPath?: (row: Row) => readonly DataTableRowGroupSegment[]
  collapsedGroupKeys?: ReadonlySet<string> | readonly string[]
  onToggleGroup?: (groupKey: string) => void
  /** Opt-in vertical virtualization for large datasets. */
  virtualRows?: DataTableVirtualRows
  /** Opt-in horizontal column windowing for very wide period tables. */
  horizontalWindow?: DataTableHorizontalWindow
  /** Pin the first column during horizontal scroll when no explicit pinned columns are active. Defaults to true. */
  stickyFirstColumn?: boolean
  /** Extra rows rendered before data rows inside tbody (e.g. inline new-row editor or detached draft banner). */
  beforeRows?: ReactNode
  /** Extra rows rendered after data rows inside tbody. */
  afterRows?: ReactNode
  ariaLabel?: string
  className?: string
  tableClassName?: string
  viewportClassName?: string
  viewportProps?: HTMLAttributes<HTMLDivElement>
  tableStyle?: CSSProperties
  tableRef?: Ref<HTMLTableElement>
  viewportRef?: Ref<HTMLDivElement>
  onTableKeyDown?: (event: ReactKeyboardEvent<HTMLTableElement>) => void
}

function DataTableBulkSelectionBar({ bulkSelection }: { bulkSelection: DataTableBulkSelection }) {
  const summaryLabel = bulkSelection.summaryLabel ?? `已选择 ${bulkSelection.selectedCount} / ${bulkSelection.totalCount} 条`
  const checked: CheckedState = bulkSelection.allSelected
    ? true
    : bulkSelection.selectedCount > 0
      ? 'mixed'
      : false

  return (
    <div className="trada-data-table__bulk-control">
      <div
        className="trada-data-table__bulk-select"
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
        <span>{summaryLabel}</span>
      </div>
      {bulkSelection.actions.length > 0 ? (
        <div className="trada-data-table__bulk-actions">
          {bulkSelection.actions.map((action) => (
            <Button
              disabled={action.disabled}
              icon={action.icon}
              key={action.key}
              variant={action.variant === 'danger' ? 'danger' : 'secondary'}
              onClick={action.onClick}
            >
              {action.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * Site-wide unique DataTable primitive.
 * Unifies ordinary ledgers, Stoka analytics/grouped/virtual tables, and Folio resizable/frozen/inline-editable tables.
 */
export function DataTable<Row = Record<string, unknown>>({
  columns,
  rows,
  rowKey,
  emptyTitle = '暂无数据',
  emptyMessage,
  emptyAction,
  hideEmptyState = false,
  loading = false,
  loadingMessage = '正在加载…',
  compact = true,
  sort,
  onSort,
  controlsPosition = 'top',
  controlSummary,
  bulkSelection,
  rowClassName,
  getRowProps,
  onRowClick,
  onRowContextMenu,
  rowPopupState,
  columnSettings,
  resizable = false,
  onColumnResize,
  pinnedColumns: pinnedColumnsProp,
  onFrozenLayoutChange,
  rowGroupPath,
  collapsedGroupKeys,
  onToggleGroup,
  virtualRows,
  horizontalWindow,
  stickyFirstColumn = true,
  beforeRows,
  afterRows,
  ariaLabel,
  className,
  tableClassName,
  viewportClassName,
  viewportProps,
  tableStyle,
  tableRef: externalTableRef,
  viewportRef: externalViewportRef,
  onTableKeyDown,
}: DataTableProps<Row>) {
  const internalViewportRef = useRef<HTMLDivElement | null>(null)
  const internalTableRef = useRef<HTMLTableElement | null>(null)
  const [viewportState, setViewportState] = useState({ scrollLeft: 0, scrollTop: 0, width: 0 })
  const [resizedColumnWidths, setResizedColumnWidths] = useState<Record<string, number>>({})
  const canResize = Boolean(resizable || onColumnResize)

  useEffect(() => {
    const element = internalViewportRef.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const syncWidth = () => {
      setViewportState((current) => (current.width === element.clientWidth ? current : { ...current, width: element.clientWidth }))
    }
    syncWidth()
    const observer = new ResizeObserver(syncWidth)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const activeSorts = sortStackFromValue(sort)
  const effectiveSettings = useMemo<TableColumnSettingsState | undefined>(() => {
    if (!columnSettings && !pinnedColumnsProp) return undefined
    if (!pinnedColumnsProp) return columnSettings
    const mergedColumns = { ...(columnSettings?.columns ?? {}) }
    for (const column of columns) {
      if (pinnedColumnsProp.includes(column.key)) {
        mergedColumns[column.key] = { ...mergedColumns[column.key], pinned: true }
      } else if (columnSettings?.columns?.[column.key]?.pinned === undefined) {
        mergedColumns[column.key] = { ...mergedColumns[column.key], pinned: false }
      }
    }
    return { order: columnSettings?.order, columns: mergedColumns }
  }, [columnSettings, columns, pinnedColumnsProp])

  const visibleColumns = useMemo(() => orderedVisibleColumns(columns, effectiveSettings), [columns, effectiveSettings])

  const columnWidth = (column: DataTableColumn<Row>) => clampColumnWidth(
    resizedColumnWidths[column.key]
      ?? columnSettings?.columns?.[column.key]?.pixelWidth
      ?? defaultTableColumnWidth(column as DataTableColumn<unknown>),
  )

  const requestedPinnedColumns = visibleColumns.filter(
    (column) => !column.pinnedEnd && (effectiveSettings?.columns?.[column.key]?.pinned ?? column.pinned),
  )
  const pinnedEndColumns = visibleColumns.filter((column) => Boolean(column.pinnedEnd))
  const pinnedEndWidth = pinnedEndColumns.reduce((sum, column) => sum + columnWidth(column), 0)

  const pinnedColumns = useMemo(() => {
    if (requestedPinnedColumns.length === 0) return []
    if (viewportState.width <= 0) return requestedPinnedColumns
    const available = viewportState.width - pinnedEndWidth - 96
    const fitting: DataTableColumn<Row>[] = []
    let width = 0
    for (const column of requestedPinnedColumns) {
      const w = columnWidth(column)
      if (width + w > available) break
      fitting.push(column)
      width += w
    }
    return fitting
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedPinnedColumns, viewportState.width, pinnedEndWidth, resizedColumnWidths, columnSettings])

  const frozenLayout = useMemo<DataTableFrozenLayout>(() => {
    const offsets: Record<string, number> = {}
    let width = 0
    let lastKey: string | null = null
    for (const column of pinnedColumns) {
      offsets[column.key] = width
      width += columnWidth(column)
      lastKey = column.key
    }
    return { offsets, width, lastKey }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinnedColumns, resizedColumnWidths, columnSettings])

  const lastFrozenSnapshotRef = useRef<string>('')
  useEffect(() => {
    if (!onFrozenLayoutChange) return
    const snapshot = JSON.stringify([frozenLayout.width, frozenLayout.lastKey, frozenLayout.offsets])
    if (snapshot === lastFrozenSnapshotRef.current) return
    lastFrozenSnapshotRef.current = snapshot
    onFrozenLayoutChange(frozenLayout)
  }, [frozenLayout, onFrozenLayoutChange])

  const useStickyFirstColumn = Boolean(stickyFirstColumn && visibleColumns.length > 1 && pinnedColumns.length === 0 && !horizontalWindow)
  const scrollableColumns = visibleColumns.filter((column) => !pinnedColumns.includes(column) && !column.pinnedEnd)
  const pinnedWidth = frozenLayout.width

  const horizontalConfig = horizontalWindow === true ? {} : horizontalWindow || undefined
  const horizontalOverscan = horizontalConfig?.overscanPx ?? 280
  const scrollableViewportWidth = Math.max(0, viewportState.width - pinnedWidth - pinnedEndWidth)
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

  const beforeWindowWidth = scrollableColumns.slice(0, windowStartIndex).reduce((sum, column) => sum + columnWidth(column), 0)
  const windowColumns = scrollableColumns.slice(windowStartIndex, windowEndIndex)
  const afterWindowWidth = scrollableColumns.slice(windowEndIndex).reduce((sum, column) => sum + columnWidth(column), 0)

  const orderedForIndex = [...pinnedColumns, ...scrollableColumns, ...pinnedEndColumns]
  const visibleColumnIndex = new Map(orderedForIndex.map((column, index) => [column.key, index]))

  const renderedColumns: Array<RenderedDataTableColumn<Row>> = [
    ...pinnedColumns,
    ...(beforeWindowWidth > 0 ? [{ type: 'spacer' as const, key: 'before-horizontal-window', pixelWidth: beforeWindowWidth }] : []),
    ...windowColumns,
    ...(afterWindowWidth > 0 ? [{ type: 'spacer' as const, key: 'after-horizontal-window', pixelWidth: afterWindowWidth }] : []),
    ...pinnedEndColumns,
  ].map((entry) => {
    if ('type' in entry) return entry
    const pinnedOffset = frozenLayout.offsets[entry.key]
    return {
      type: 'column' as const,
      column: entry,
      sourceIndex: visibleColumnIndex.get(entry.key) ?? 0,
      pixelWidth: columnWidth(entry),
      pinnedOffset,
      isLastPinned: frozenLayout.lastKey === entry.key,
    }
  })

  const columnSpecs: DataTableColumnSpec[] = renderedColumns
    .filter((entry): entry is Extract<RenderedDataTableColumn<Row>, { type: 'column' }> => entry.type === 'column')
    .map(({ column }) => ({
      key: column.key,
      width: column.width ?? 'content',
      minWidth: column.minWidth ?? column.pixelWidth,
    }))

  const hasCustomWidths = Object.keys(resizedColumnWidths).length > 0
    || Boolean(columnSettings?.columns && Object.values(columnSettings.columns).some((pref) => pref?.pixelWidth !== undefined))
    || visibleColumns.some((column) => column.pixelWidth !== undefined)
  const fixedGeometry = Boolean(hasCustomWidths || pinnedColumns.length > 0 || horizontalConfig || canResize)
  const tablePixelWidth = visibleColumns.reduce((sum, column) => sum + columnWidth(column), 0)

  const hasControlBar = Boolean(controlSummary || bulkSelection)
  const hasFooter = visibleColumns.some((column) => column.footer !== undefined)
  const hasColumnGroups = visibleColumns.some((column) => Boolean(column.groupTitle))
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

  const syncViewport = (element: HTMLDivElement) => {
    setViewportState((current) => {
      const next = { scrollLeft: element.scrollLeft, scrollTop: element.scrollTop, width: element.clientWidth }
      return current.scrollLeft === next.scrollLeft && current.scrollTop === next.scrollTop && current.width === next.width
        ? current
        : next
    })
  }

  const applyResize = (column: DataTableColumn<Row>, width: number) => {
    const nextWidth = clampColumnWidth(width)
    setResizedColumnWidths((current) => ({ ...current, [column.key]: nextWidth }))
    onColumnResize?.(column.key, nextWidth)
  }

  const startColumnResize = (event: ReactPointerEvent<HTMLButtonElement>, column: DataTableColumn<Row>, startWidth: number) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const pointerStart = event.clientX
    const handle = event.currentTarget
    handle.setPointerCapture?.(event.pointerId)
    const onPointerMove = (moveEvent: PointerEvent) => applyResize(column, startWidth + moveEvent.clientX - pointerStart)
    const onPointerEnd = () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerEnd)
      window.removeEventListener('pointercancel', onPointerEnd)
    }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerEnd)
    window.addEventListener('pointercancel', onPointerEnd)
  }

  const controlBar = hasControlBar ? (
    <div className="trada-data-table__control-bar">
      {controlSummary ? <div className="trada-data-table__control-summary">{controlSummary}</div> : null}
      {bulkSelection ? <DataTableBulkSelectionBar bulkSelection={bulkSelection} /> : null}
    </div>
  ) : null

  const mergedViewportStyle: CSSProperties = {
    '--trada-table-viewport-width': viewportState.width > 0 ? `${viewportState.width}px` : undefined,
    '--trada-table-virtual-height': virtualConfig ? `${virtualHeight}px` : undefined,
    '--trada-table-virtual-row-height': virtualConfig ? `${virtualRowHeight}px` : undefined,
    '--trada-frozen-width': `${pinnedWidth}px`,
    ...(pinnedWidth > 0 ? { scrollPaddingInlineStart: pinnedWidth } : {}),
    ...(pinnedEndWidth > 0 ? { scrollPaddingInlineEnd: pinnedEndWidth } : {}),
    ...(viewportProps?.style ?? {}),
  } as CSSProperties

  return (
    <div className={['trada-table-shell', className].filter(Boolean).join(' ')}>
      {controlsPosition === 'top' ? controlBar : null}
      <ScrollArea
        className="trada-table-scroll-area"
        ref={(element) => {
          internalViewportRef.current = element
          assignRef(externalViewportRef, element)
          if (element) syncViewport(element)
        }}
        viewportClassName={[
          'table-viewport',
          virtualConfig ? 'trada-table-viewport--virtual' : undefined,
          viewportClassName,
        ].filter(Boolean).join(' ')}
        viewportProps={{
          ...viewportProps,
          style: mergedViewportStyle,
          onScroll: (event) => {
            syncViewport(event.currentTarget)
            viewportProps?.onScroll?.(event)
          },
        }}
      >
        <table
          aria-colcount={visibleColumns.length}
          aria-label={ariaLabel}
          aria-rowcount={bodyEntries.length + 1}
          className={[
            'trada-data-table',
            compact ? 'trada-data-table--compact' : undefined,
            fixedGeometry ? 'trada-data-table--fixed-geometry' : undefined,
            useStickyFirstColumn ? 'trada-data-table--sticky-first-col' : undefined,
            tableClassName,
          ].filter(Boolean).join(' ')}
          data-sticky-first-col={useStickyFirstColumn ? 'true' : undefined}
          ref={(element) => {
            internalTableRef.current = element
            assignRef(externalTableRef, element)
          }}
          style={{
            ...(fixedGeometry ? { width: `${tablePixelWidth}px`, minWidth: `max(100%, ${tablePixelWidth}px)`, tableLayout: 'fixed' } : {}),
            ...(tableStyle ?? {}),
          }}
          onKeyDown={onTableKeyDown}
        >
          {fixedGeometry ? (
            <colgroup>
              {renderedColumns.map((entry) => entry.type === 'spacer' ? (
                <col aria-hidden="true" className="trada-data-table__spacer" key={entry.key} style={{ width: entry.pixelWidth }} />
              ) : (
                <col
                  className={`trada-data-table__column trada-data-table__column--${entry.column.width ?? 'content'}`}
                  key={entry.column.key}
                  style={{ width: entry.pixelWidth }}
                />
              ))}
            </colgroup>
          ) : (
            <DataTableColumnGroup columns={columnSpecs} stickyFirstColumn={useStickyFirstColumn} />
          )}

          <thead>
            {hasColumnGroups ? (
              <tr className="trada-data-table__column-groups">
                {columnGroups.map((group, index) => (
                  <th colSpan={group.count} key={`${group.title}-${index}`} scope="colgroup">
                    {group.title}
                  </th>
                ))}
              </tr>
            ) : null}
            <tr>
              {renderedColumns.map((entry) => {
                if (entry.type === 'spacer') {
                  return <th aria-hidden="true" className="trada-data-table__spacer" key={entry.key} />
                }
                const { column } = entry
                const activeSortIndex = column.sortField
                  ? activeSorts.findIndex((item) => item.field === column.sortField)
                  : -1
                const activeSort = activeSortIndex >= 0 ? activeSorts[activeSortIndex] : undefined
                const isPinnedStart = entry.pinnedOffset !== undefined
                const isPinnedEnd = Boolean(column.pinnedEnd)
                const alignRight = column.align === 'right' || Boolean(column.numeric)
                const extraThProps = column.headerCellProps

                return (
                  <th
                    {...extraThProps}
                    aria-colindex={entry.sourceIndex + 1}
                    aria-sort={
                      extraThProps?.['aria-sort']
                      ?? (column.sortField
                        ? (activeSort ? (activeSort.direction === 'asc' ? 'ascending' : 'descending') : 'none')
                        : undefined)
                    }
                    className={[
                      isPinnedStart ? 'trada-data-table__cell--frozen' : undefined,
                      entry.isLastPinned ? 'trada-data-table__cell--frozen-edge' : undefined,
                      isPinnedEnd ? 'trada-data-table__cell--frozen-end' : undefined,
                      canResize && !isPinnedEnd ? 'trada-data-table__column--resizable' : undefined,
                      alignRight ? 'trada-data-table__cell--numeric' : undefined,
                      extraThProps?.className,
                    ].filter(Boolean).join(' ') || undefined}
                    data-align={alignRight ? 'right' : undefined}
                    data-frozen={isPinnedStart ? 'true' : undefined}
                    data-frozen-edge={entry.isLastPinned ? 'true' : undefined}
                    data-frozen-end={isPinnedEnd ? 'true' : undefined}
                    key={column.key}
                    scope="col"
                    style={{
                      ...(isPinnedStart ? ({ '--trada-frozen-offset': `${entry.pinnedOffset}px` } as CSSProperties) : {}),
                      ...(extraThProps?.style ?? {}),
                    }}
                  >
                    <div className={['trada-data-table__header-inner', alignRight ? 'trada-data-table__header-inner--right' : undefined].filter(Boolean).join(' ')}>
                      {column.sortField && onSort ? (
                        <button
                          aria-label={activeSort ? `${column.title}，当前${activeSort.direction === 'asc' ? '升序' : '降序'}` : `${column.title}，点击排序`}
                          className={[
                            'trada-data-table__sort-button',
                            activeSort ? 'trada-data-table__sort-button--active' : undefined,
                          ].filter(Boolean).join(' ')}
                          type="button"
                          onClick={() => onSort(column.sortField as string)}
                        >
                          <span className="trada-data-table__header-label">{column.titleContent ?? column.title}</span>
                          {activeSort ? (
                            <span className="trada-data-table__sort-indicator">
                              {activeSorts.length > 1 ? (
                                <span className="trada-data-table__sort-priority">{activeSortIndex + 1}</span>
                              ) : null}
                              {activeSort.direction === 'asc'
                                ? <ArrowUp aria-hidden="true" size={13} strokeWidth={2.2} />
                                : <ArrowDown aria-hidden="true" size={13} strokeWidth={2.2} />}
                            </span>
                          ) : null}
                        </button>
                      ) : (
                        <span className="trada-data-table__header-label">{column.titleContent ?? column.title}</span>
                      )}
                      {column.filterControl || column.headerMenu ? (
                        <span className="trada-data-table__header-tools">
                          {column.filterControl ? (
                            <TableColumnFilter
                              active={column.filterActive}
                              ariaLabel={column.filterAriaLabel}
                              icon={column.filterIcon}
                              label={column.title}
                              title={column.filterTitle}
                            >
                              {column.filterControl}
                            </TableColumnFilter>
                          ) : null}
                          {column.headerMenu}
                        </span>
                      ) : null}
                    </div>
                    {canResize && !isPinnedEnd && column.resizable !== false ? (
                      <button
                        aria-label={`调整${column.title}列宽`}
                        aria-orientation="vertical"
                        aria-valuemax={MAX_RESIZABLE_COLUMN_WIDTH}
                        aria-valuemin={MIN_RESIZABLE_COLUMN_WIDTH}
                        aria-valuenow={entry.pixelWidth}
                        className="trada-data-table__resize-handle"
                        role="separator"
                        type="button"
                        onKeyDown={(event) => {
                          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                            event.preventDefault()
                            applyResize(column, entry.pixelWidth + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 24 : 12))
                          } else if (event.key === 'Home') {
                            event.preventDefault()
                            applyResize(column, MIN_RESIZABLE_COLUMN_WIDTH)
                          } else if (event.key === 'End') {
                            event.preventDefault()
                            applyResize(column, MAX_RESIZABLE_COLUMN_WIDTH)
                          }
                        }}
                        onPointerDown={(event) => startColumnResize(event, column, entry.pixelWidth)}
                      />
                    ) : null}
                  </th>
                )
              })}
            </tr>
          </thead>

          <tbody>
            {beforeRows}
            {loading ? (
              <tr className="trada-table-empty-state">
                <td className="trada-table-empty-state__cell" colSpan={renderedColumns.length}>
                  <LoadingState message={loadingMessage} />
                </td>
              </tr>
            ) : rows.length === 0 ? (
              hideEmptyState ? null : (
                <TableEmptyState
                  action={emptyAction}
                  colSpan={renderedColumns.length}
                  message={emptyMessage}
                  title={emptyTitle}
                />
              )
            ) : (
              <>
                {virtualStart > 0 ? (
                  <tr aria-hidden="true" className="trada-data-table__virtual-spacer">
                    <td colSpan={renderedColumns.length} style={{ height: virtualStart * virtualRowHeight }} />
                  </tr>
                ) : null}
                {renderedBodyEntries.map((entry) => {
                  if (entry.type === 'group') {
                    const groupContent = (
                      <>
                        {onToggleGroup ? (
                          <ChevronRight
                            aria-hidden="true"
                            className={['trada-data-table__group-icon', entry.collapsed ? undefined : 'trada-data-table__group-icon--expanded'].filter(Boolean).join(' ')}
                            size={14}
                          />
                        ) : null}
                        <span className="trada-data-table__group-label">{entry.group.label}</span>
                        {entry.group.summary ? <span className="trada-data-table__group-summary">{entry.group.summary}</span> : null}
                      </>
                    )
                    return (
                      <tr className="trada-data-table__group-row" key={`group-${entry.group.key}`}>
                        <th
                          colSpan={renderedColumns.length}
                          scope="rowgroup"
                          style={{ '--trada-table-group-depth': entry.depth } as CSSProperties}
                        >
                          {onToggleGroup ? (
                            <button
                              aria-expanded={!entry.collapsed}
                              aria-label={entry.group.ariaLabel ?? `${entry.collapsed ? '展开' : '折叠'} ${String(entry.group.label)}`}
                              className="trada-data-table__group-toggle"
                              type="button"
                              onClick={() => onToggleGroup(entry.group.key)}
                            >
                              {groupContent}
                            </button>
                          ) : (
                            <span className="trada-data-table__group-toggle trada-data-table__group-toggle--static">
                              {groupContent}
                            </span>
                          )}
                        </th>
                      </tr>
                    )
                  }

                  const { row, sourceIndex } = entry
                  const resolvedKey = rowKey ? rowKey(row, sourceIndex) : resolveDefaultRowKey(row, sourceIndex)
                  const extraRowProps = getRowProps?.(row, sourceIndex)
                  const interactiveRow = Boolean(onRowClick || onRowContextMenu)
                  const popupState = interactiveRow ? rowPopupState?.(row) : undefined
                  const combinedRowClass = [
                    rowClassName?.(row, sourceIndex),
                    interactiveRow ? 'trada-data-table__row--clickable' : undefined,
                    extraRowProps?.className,
                  ].filter(Boolean).join(' ') || undefined

                  return (
                    <tr
                      {...extraRowProps}
                      aria-controls={extraRowProps?.['aria-controls'] ?? popupState?.controls}
                      aria-expanded={extraRowProps?.['aria-expanded'] ?? popupState?.expanded}
                      aria-haspopup={extraRowProps?.['aria-haspopup'] ?? popupState?.hasPopup}
                      className={combinedRowClass}
                      key={resolvedKey}
                      tabIndex={extraRowProps?.tabIndex ?? (interactiveRow ? 0 : undefined)}
                      onClick={(event) => {
                        extraRowProps?.onClick?.(event)
                        if (event.defaultPrevented || !onRowClick) return
                        if (isInteractiveRowClickTarget(event.target, event.currentTarget)) return
                        onRowClick(row, {
                          event,
                          rowElement: event.currentTarget,
                          trigger: 'pointer',
                          clientX: event.clientX,
                          clientY: event.clientY,
                        })
                      }}
                      onContextMenu={(event) => {
                        extraRowProps?.onContextMenu?.(event)
                        if (event.defaultPrevented || !onRowContextMenu) return
                        if (isInteractiveRowClickTarget(event.target, event.currentTarget)) return
                        event.preventDefault()
                        onRowContextMenu(row, {
                          event,
                          rowElement: event.currentTarget,
                          trigger: 'pointer',
                          clientX: event.clientX,
                          clientY: event.clientY,
                        })
                      }}
                      onKeyDown={(event) => {
                        extraRowProps?.onKeyDown?.(event)
                        if (event.defaultPrevented || !interactiveRow || event.target !== event.currentTarget) return
                        if (onRowContextMenu && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
                          event.preventDefault()
                          onRowContextMenu(row, { event, rowElement: event.currentTarget, trigger: 'keyboard' })
                          return
                        }
                        if (onRowClick && (event.key === 'Enter' || event.key === ' ')) {
                          event.preventDefault()
                          onRowClick(row, { event, rowElement: event.currentTarget, trigger: 'keyboard' })
                        }
                      }}
                    >
                      {renderedColumns.map((columnEntry) => {
                        if (columnEntry.type === 'spacer') {
                          return <td aria-hidden="true" className="trada-data-table__spacer" key={columnEntry.key} />
                        }
                        const { column } = columnEntry
                        const isPinnedStart = columnEntry.pinnedOffset !== undefined
                        const isPinnedEnd = Boolean(column.pinnedEnd)
                        const alignRight = column.align === 'right' || Boolean(column.numeric)
                        const extraCellProps = column.getCellProps?.(row, sourceIndex)
                        const cellClass = [
                          isPinnedStart ? 'trada-data-table__cell--frozen' : undefined,
                          columnEntry.isLastPinned ? 'trada-data-table__cell--frozen-edge' : undefined,
                          isPinnedEnd ? 'trada-data-table__cell--frozen-end' : undefined,
                          alignRight ? 'trada-data-table__cell--numeric' : undefined,
                          column.allowOverflow ? 'trada-data-table__cell--overflow-visible' : undefined,
                          extraCellProps?.className,
                        ].filter(Boolean).join(' ') || undefined

                        const cellStyle: CSSProperties | undefined = isPinnedStart || extraCellProps?.style
                          ? {
                              ...(isPinnedStart ? ({ '--trada-frozen-offset': `${columnEntry.pinnedOffset}px` } as CSSProperties) : {}),
                              ...(extraCellProps?.style ?? {}),
                            }
                          : undefined

                        if (column.isRowHeader) {
                          return (
                            <th
                              {...(extraCellProps as ThHTMLAttributes<HTMLTableCellElement> | undefined)}
                              aria-colindex={columnEntry.sourceIndex + 1}
                              className={cellClass}
                              data-align={alignRight ? 'right' : undefined}
                              data-frozen={isPinnedStart ? 'true' : undefined}
                              data-frozen-edge={columnEntry.isLastPinned ? 'true' : undefined}
                              data-frozen-end={isPinnedEnd ? 'true' : undefined}
                              key={column.key}
                              scope="row"
                              style={cellStyle}
                            >
                              {column.render(row, sourceIndex)}
                            </th>
                          )
                        }

                        return (
                          <td
                            {...extraCellProps}
                            aria-colindex={columnEntry.sourceIndex + 1}
                            className={cellClass}
                            data-align={alignRight ? 'right' : undefined}
                            data-frozen={isPinnedStart ? 'true' : undefined}
                            data-frozen-edge={columnEntry.isLastPinned ? 'true' : undefined}
                            data-frozen-end={isPinnedEnd ? 'true' : undefined}
                            key={column.key}
                            style={cellStyle}
                          >
                            {column.render(row, sourceIndex)}
                          </td>
                        )
                      })}
                    </tr>
                  )
                })}
                {virtualConfig && virtualEnd < bodyEntries.length ? (
                  <tr aria-hidden="true" className="trada-data-table__virtual-spacer">
                    <td colSpan={renderedColumns.length} style={{ height: (bodyEntries.length - virtualEnd) * virtualRowHeight }} />
                  </tr>
                ) : null}
              </>
            )}
            {afterRows}
          </tbody>

          {hasFooter ? (
            <tfoot>
              <tr aria-label="筛选结果合计" className="trada-data-table__summary-row">
                {renderedColumns.map((entry) => entry.type === 'spacer' ? (
                  <td aria-hidden="true" className="trada-data-table__spacer" key={entry.key} />
                ) : (
                  <td
                    className={[
                      entry.pinnedOffset !== undefined ? 'trada-data-table__cell--frozen' : undefined,
                      entry.isLastPinned ? 'trada-data-table__cell--frozen-edge' : undefined,
                      entry.column.pinnedEnd ? 'trada-data-table__cell--frozen-end' : undefined,
                      entry.column.align === 'right' || entry.column.numeric ? 'trada-data-table__cell--numeric' : undefined,
                    ].filter(Boolean).join(' ') || undefined}
                    data-align={entry.column.align === 'right' || entry.column.numeric ? 'right' : undefined}
                    data-frozen={entry.pinnedOffset !== undefined ? 'true' : undefined}
                    data-frozen-edge={entry.isLastPinned ? 'true' : undefined}
                    data-frozen-end={entry.column.pinnedEnd ? 'true' : undefined}
                    key={entry.column.key}
                    style={entry.pinnedOffset !== undefined ? ({ '--trada-frozen-offset': `${entry.pinnedOffset}px` } as CSSProperties) : undefined}
                  >
                    {entry.column.footer ?? '—'}
                  </td>
                ))}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </ScrollArea>
      {controlsPosition === 'bottom' ? controlBar : null}
    </div>
  )
}

export interface MatrixTableProps {
  ariaLabel?: string
  children: ReactNode
  tableClassName?: string
  wrapClassName?: string
}

/** Shared cross-tab / matrix table shell built on the same ScrollArea + table-viewport + trada-data-table foundation. */
export function MatrixTable({
  ariaLabel,
  children,
  tableClassName,
  wrapClassName,
}: MatrixTableProps) {
  return (
    <ScrollArea
      className="trada-table-scroll-area"
      viewportClassName={['table-viewport', wrapClassName].filter(Boolean).join(' ')}
    >
      <table
        aria-label={ariaLabel}
        className={['trada-data-table', 'trada-matrix-table', 'trada-table-own-sticky-header', tableClassName].filter(Boolean).join(' ')}
      >
        {children}
      </table>
    </ScrollArea>
  )
}

export interface TableControlSummaryProps {
  sortLabel: string
  sortChips?: readonly TableSortChip[]
  onSortReorder?: (fromIndex: number, toIndex: number) => void
  filters: readonly TableFilterChip[]
  className?: string
}

/** Shared active sort-priority (draggable) and filter chip summary strip for analytical tables. */
export function TableControlSummary({
  sortLabel,
  sortChips,
  onSortReorder,
  filters,
  className,
}: TableControlSummaryProps) {
  const draggedSortIndexRef = useRef<number | null>(null)
  const suppressSortClickRef = useRef(false)
  const [draggingSortIndex, setDraggingSortIndex] = useState<number | null>(null)
  const [sortDropTargetIndex, setSortDropTargetIndex] = useState<number | null>(null)
  const canDragSorts = Boolean(onSortReorder && sortChips && sortChips.length > 1)
  const summaryId = useId()

  const clearSortDragState = () => {
    draggedSortIndexRef.current = null
    suppressSortClickRef.current = false
    setDraggingSortIndex(null)
    setSortDropTargetIndex(null)
  }

  return (
    <div className={['trada-table-control-summary', className].filter(Boolean).join(' ')} id={summaryId}>
      <span className="trada-table-control-summary__label">排序：</span>
      {sortChips && sortChips.length > 0 ? (
        sortChips.map((sortChip, index) => {
          const directionLabel = sortChip.direction === 'asc' ? '升序' : '降序'
          return (
            <button
              aria-label={`排序优先级 ${index + 1} ${sortChip.label} ${directionLabel}${canDragSorts ? '，拖动调整顺序' : ''}`}
              className={[
                'trada-table-state-chip',
                'trada-table-state-chip--sort',
                canDragSorts ? 'trada-table-state-chip--draggable' : undefined,
                draggingSortIndex === index ? 'trada-table-state-chip--dragging' : undefined,
                sortDropTargetIndex === index ? 'trada-table-state-chip--drop-target' : undefined,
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
              onDragEnd={clearSortDragState}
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
              onDrop={(event) => {
                if (!canDragSorts) return
                event.preventDefault()
                const fromIndex = draggedSortIndexRef.current
                clearSortDragState()
                if (fromIndex === null || fromIndex === index) return
                onSortReorder?.(fromIndex, index)
              }}
            >
              {canDragSorts ? <GripVertical aria-hidden="true" size={13} strokeWidth={2} /> : null}
              <span className="trada-table-state-chip__priority">{index + 1}</span>
              <span>{sortChip.label}</span>
              <span className="trada-table-state-chip__direction">{directionLabel}</span>
              {sortChip.onClear ? <X aria-hidden="true" size={12} strokeWidth={2.2} /> : null}
            </button>
          )
        })
      ) : (
        <span className="trada-table-state-chip">{sortLabel}</span>
      )}
      <span className="trada-table-control-summary__label">筛选：</span>
      {filters.length > 0 ? (
        filters.map((filter) => (
          <button
            className="trada-table-state-chip trada-table-state-chip--filter"
            key={filter.key}
            title={`移除${filter.label}`}
            type="button"
            onClick={filter.onClear}
          >
            <span>{filter.label}</span>
            <X aria-hidden="true" size={12} strokeWidth={2.2} />
          </button>
        ))
      ) : (
        <span className="trada-table-state-chip trada-table-state-chip--empty">无</span>
      )}
    </div>
  )
}
