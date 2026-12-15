import {
  useCallback,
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
import { ArrowDown, ArrowUp, ChevronRight, GripVertical, Pin, X } from 'lucide-react'
import { Checkbox, type CheckedState } from '../checkbox'
import { ContextMenu } from '../contextMenu'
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
  AUTO_FIT_DOUBLE_CLICK_MAX_WIDTH,
  MAX_RESIZABLE_COLUMN_WIDTH,
  MIN_RESIZABLE_COLUMN_WIDTH,
  buildGroupedEntries,
  clampColumnWidth,
  computeAutoFitColumnWidth,
  computeHeaderMinColumnWidth,
  defaultTableColumnWidth,
  groupedColumns,
  orderedVisibleColumns,
  type DataTableBulkSelection,
  type DataTableColumn,
  type DataTableFrozenLayout,
  type DataTableHorizontalWindow,
  type DataTableRowClickMeta,
  type DataTableRowContextMenuConfig,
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
import {
  extractColumnRawValue,
  isColumnDraggable,
  isColumnSortable,
  processTableRows,
  tableViewConfigToColumnSettings,
  type DataTableViewMode,
  type DataTableViewProcessingMode,
  type TableViewConfig,
  type TableViewDefinition,
  type TableViewPersistenceAdapter,
  type TableViewPresetInput,
  type TableViewProtection,
} from './tableViewModel'
import { useTableViewController } from './TableViewProvider'
import { TableHeaderQuickMenu, TableViewControls } from './TableViewControls'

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

const ROW_CONTEXT_MENU_INTERACTIVE_SELECTOR = [
  'a',
  'input',
  'select',
  'textarea',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="link"]',
  '[data-row-context-menu-ignore]',
].join(',')

function isTargetMatchingSelector(
  target: EventTarget | null,
  rowElement: HTMLTableRowElement,
  selector: string,
): boolean {
  if (!(target instanceof Element)) return false
  const interactiveElement = target.closest(selector)
  return Boolean(interactiveElement && interactiveElement !== rowElement && rowElement.contains(interactiveElement))
}

function isInteractiveRowClickTarget(target: EventTarget | null, rowElement: HTMLTableRowElement): boolean {
  return isTargetMatchingSelector(target, rowElement, ROW_CLICK_INTERACTIVE_SELECTOR)
}

function isInteractiveRowContextMenuTarget(target: EventTarget | null, rowElement: HTMLTableRowElement): boolean {
  return isTargetMatchingSelector(target, rowElement, ROW_CONTEXT_MENU_INTERACTIVE_SELECTOR)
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
  rowContextMenu?: DataTableRowContextMenuConfig<Row>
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
  /** Semantic stable table identifier for personal view persistence (e.g. `pacta.contracts_orders`). */
  tableId?: string
  /** Scheme 03 view engine mode: 'off' (default, zero change for legacy callers), 'full' (Tier 1 main ledgers), 'compact' (Tier 2 sub-tables). */
  viewMode?: DataTableViewMode
  /** Optional preset views when viewMode is 'full' or 'compact'. */
  presetViews?: readonly TableViewPresetInput[]
  /** Optional persistence adapter override (defaults to TableViewProvider context or built-in localStorage fallback). */
  viewAdapter?: TableViewPersistenceAdapter | null
  /** Special scene protection switches (e.g. `{ inlineEditing: true }` locks column order, visibility, grouping and view switching). */
  viewProtection?: TableViewProtection
  /** Client-side (default) vs manual/server-side row processing when viewMode is enabled. */
  viewProcessingMode?: DataTableViewProcessingMode
  /** Notifies caller whenever the active view or working view configuration changes. */
  onViewStateChange?: (config: TableViewConfig, activeView: TableViewDefinition) => void
  /** Enable header drag-and-drop column reordering (defaults to true when viewMode !== 'off'). */
  enableHeaderDrag?: boolean
  /** Enable Bitable-style header quick menu `▾` (defaults to true when viewMode !== 'off'). */
  enableHeaderMenu?: boolean
  /** Show vertical column dividers for multi-column cross-tab / pivot matrices (defaults to false for ordinary ledgers). */
  columnDividers?: boolean
  /** Show subtle header interaction hint in full-mode ribbon (defaults to true). */
  showViewHint?: boolean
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
  columnDividers = false,
  sort,
  onSort,
  controlsPosition = 'top',
  controlSummary,
  bulkSelection,
  rowClassName,
  getRowProps,
  onRowClick,
  onRowContextMenu,
  rowContextMenu,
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
  tableId,
  viewMode = 'off',
  presetViews,
  viewAdapter,
  viewProtection,
  viewProcessingMode = 'client',
  onViewStateChange,
  enableHeaderDrag,
  enableHeaderMenu,
  showViewHint = true,
}: DataTableProps<Row>) {
  const internalViewportRef = useRef<HTMLDivElement | null>(null)
  const internalTableRef = useRef<HTMLTableElement | null>(null)
  const resizingRef = useRef(false)
  const [viewportState, setViewportState] = useState({ scrollLeft: 0, scrollTop: 0, width: 0 })
  const [resizedColumnWidths, setResizedColumnWidths] = useState<Record<string, number>>({})
  const [draggingHeaderKey, setDraggingHeaderKey] = useState<string | null>(null)
  const [dropHeaderKey, setDropHeaderKey] = useState<string | null>(null)
  const canResize = Boolean(resizable || onColumnResize)
  const contextMenuId = useId()
  const contextMenuAnchorRef = useRef<HTMLElement | null>(null)
  const [builtInContextMenu, setBuiltInContextMenu] = useState<{
    row: Row
    rowKey: string | number
    point: { x: number; y: number }
    initialFocus: boolean
  } | null>(null)

  const closeBuiltInContextMenu = useCallback((restoreFocus = true) => {
    if (!restoreFocus) contextMenuAnchorRef.current = null
    setBuiltInContextMenu(null)
  }, [])

  const openBuiltInContextMenu = useCallback(
    (row: Row, resolvedKey: string | number, meta: DataTableRowClickMeta) => {
      if (!rowContextMenu) return
      const items = rowContextMenu.items(row)
      if (!items.length) return
      const rect = meta.rowElement.getBoundingClientRect()
      const pointerX =
        meta.trigger === 'pointer' && typeof meta.clientX === 'number' && meta.clientX > 0
          ? meta.clientX
          : rect.left + rect.width / 2
      const pointerY =
        meta.trigger === 'pointer' && typeof meta.clientY === 'number' && meta.clientY > 0
          ? meta.clientY
          : rect.bottom
      contextMenuAnchorRef.current = meta.rowElement
      setBuiltInContextMenu({
        row,
        rowKey: resolvedKey,
        point: { x: pointerX, y: pointerY },
        initialFocus: meta.trigger === 'keyboard',
      })
    },
    [rowContextMenu],
  )

  const viewEnabled = viewMode === 'full' || viewMode === 'compact'
  const headerDragEnabled = enableHeaderDrag ?? viewEnabled
  const headerMenuEnabled = enableHeaderMenu ?? viewEnabled

  const viewController = useTableViewController({
    enabled: viewEnabled,
    tableId,
    columns,
    presetViews,
    adapter: viewAdapter,
    protection: viewProtection,
    onViewStateChange,
  })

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

  const effectiveSortValue = sort !== undefined ? sort : (viewEnabled ? viewController.working.sorts : null)
  const effectiveOnSort = onSort ?? (viewEnabled && !viewController.protection.lockSorting ? viewController.toggleSort : undefined)
  const activeSorts = sortStackFromValue(effectiveSortValue)

  const effectiveSettings = useMemo<TableColumnSettingsState | undefined>(() => {
    const viewSettings = viewEnabled ? tableViewConfigToColumnSettings(viewController.working) : undefined
    if (!viewSettings && !columnSettings && !pinnedColumnsProp) return undefined

    const baseOrder = columnSettings?.order ?? viewSettings?.order
    const mergedColumns: Record<string, { visible?: boolean; pinned?: boolean; pixelWidth?: number } | undefined> = {
      ...(viewSettings?.columns ?? {}),
      ...(columnSettings?.columns ?? {}),
    }

    if (pinnedColumnsProp) {
      for (const column of columns) {
        if (pinnedColumnsProp.includes(column.key)) {
          mergedColumns[column.key] = { ...mergedColumns[column.key], pinned: true }
        } else if (columnSettings?.columns?.[column.key]?.pinned === undefined && !viewSettings?.columns?.[column.key]?.pinned) {
          mergedColumns[column.key] = { ...mergedColumns[column.key], pinned: false }
        }
      }
    }
    return { order: baseOrder, columns: mergedColumns }
  }, [viewEnabled, viewController.working, columnSettings, columns, pinnedColumnsProp])

  const visibleColumns = useMemo(() => orderedVisibleColumns(columns, effectiveSettings), [columns, effectiveSettings])

  const getColumnHeaderOptions = useCallback((column: DataTableColumn<Row>) => {
    const resolvedSortField = column.sortField ?? (viewEnabled && isColumnSortable(column) ? column.key : undefined)
    const hasActiveSort = Boolean(resolvedSortField && activeSorts.some((item) => item.field === resolvedSortField))
    const isPinned = Boolean(!column.pinnedEnd && (effectiveSettings?.columns?.[column.key]?.pinned ?? column.pinned))
    return {
      showQuickMenu: Boolean(viewEnabled && headerMenuEnabled && !column.pinnedEnd),
      sortable: Boolean(resolvedSortField),
      hasActiveSort,
      isPinned,
      resizable: Boolean(canResize && !column.pinnedEnd && column.resizable !== false),
    }
  }, [viewEnabled, headerMenuEnabled, activeSorts, effectiveSettings, canResize])

  const autoFitWidths = useMemo(() => {
    const widths: Record<string, number> = {}
    for (const column of visibleColumns) {
      widths[column.key] = computeAutoFitColumnWidth(column, rows, getColumnHeaderOptions(column))
    }
    return widths
  }, [visibleColumns, rows, getColumnHeaderOptions])

  const columnWidth = (column: DataTableColumn<Row>) => clampColumnWidth(
    resizedColumnWidths[column.key]
      ?? effectiveSettings?.columns?.[column.key]?.pixelWidth
      ?? autoFitWidths[column.key]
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
  }, [requestedPinnedColumns, viewportState.width, pinnedEndWidth, resizedColumnWidths, effectiveSettings])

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
  }, [pinnedColumns, resizedColumnWidths, effectiveSettings])

  const lastFrozenSnapshotRef = useRef<string>('')
  useEffect(() => {
    if (!onFrozenLayoutChange) return
    const snapshot = JSON.stringify([frozenLayout.width, frozenLayout.lastKey, frozenLayout.offsets])
    if (snapshot === lastFrozenSnapshotRef.current) return
    lastFrozenSnapshotRef.current = snapshot
    onFrozenLayoutChange(frozenLayout)
  }, [frozenLayout, onFrozenLayoutChange])

  const useStickyFirstColumn = Boolean(stickyFirstColumn && !viewEnabled && visibleColumns.length > 1 && pinnedColumns.length === 0 && !horizontalWindow)
  const regularColumns = visibleColumns.filter((column) => !column.pinnedEnd)
  const pinnedKeySet = new Set(pinnedColumns.map((column) => column.key))
  const pinnedWidth = frozenLayout.width

  const naturalLeftByKey = new Map<string, number>()
  let runningNaturalLeft = 0
  for (const column of regularColumns) {
    naturalLeftByKey.set(column.key, runningNaturalLeft)
    runningNaturalLeft += columnWidth(column)
  }

  let activeFrozenEdgeKey: string | null = frozenLayout.lastKey
  if (viewportState.scrollLeft > 0) {
    activeFrozenEdgeKey = null
    for (const column of pinnedColumns) {
      const naturalLeft = naturalLeftByKey.get(column.key) ?? 0
      const pinnedOffset = frozenLayout.offsets[column.key] ?? 0
      if (naturalLeft - pinnedOffset <= viewportState.scrollLeft) {
        activeFrozenEdgeKey = column.key
      }
    }
  }

  const horizontalConfig = horizontalWindow === true ? {} : horizontalWindow || undefined
  const horizontalOverscan = horizontalConfig?.overscanPx ?? 280

  const orderedForIndex = [...regularColumns, ...pinnedEndColumns]
  const visibleColumnIndex = new Map(orderedForIndex.map((column, index) => [column.key, index]))

  const windowedRegularEntries: Array<DataTableColumn<Row> | { type: 'spacer'; key: string; pixelWidth: number }> = []
  if (horizontalConfig && viewportState.width > 0) {
    const minimum = Math.max(0, viewportState.scrollLeft - horizontalOverscan)
    const maximum = viewportState.scrollLeft + viewportState.width + horizontalOverscan
    let pendingSpacerWidth = 0
    let spacerIndex = 0
    const flushSpacer = () => {
      if (pendingSpacerWidth <= 0) return
      windowedRegularEntries.push({
        type: 'spacer',
        key: `horizontal-window-spacer-${spacerIndex}`,
        pixelWidth: pendingSpacerWidth,
      })
      spacerIndex += 1
      pendingSpacerWidth = 0
    }
    for (const column of regularColumns) {
      const width = columnWidth(column)
      const left = naturalLeftByKey.get(column.key) ?? 0
      const right = left + width
      const inWindow = right >= minimum && left <= maximum
      if (pinnedKeySet.has(column.key) || inWindow) {
        flushSpacer()
        windowedRegularEntries.push(column)
      } else {
        pendingSpacerWidth += width
      }
    }
    flushSpacer()
  } else {
    windowedRegularEntries.push(...regularColumns)
  }

  const renderedColumns: Array<RenderedDataTableColumn<Row>> = [
    ...windowedRegularEntries,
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
      isLastPinned: activeFrozenEdgeKey === entry.key,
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
    || Boolean(effectiveSettings?.columns && Object.values(effectiveSettings.columns).some((pref) => pref?.pixelWidth !== undefined))
    || visibleColumns.some((column) => column.pixelWidth !== undefined)
  const fixedGeometry = Boolean(hasCustomWidths || pinnedColumns.length > 0 || horizontalConfig || canResize)
  const tablePixelWidth = visibleColumns.reduce((sum, column) => sum + columnWidth(column), 0)

  const hasControlBar = Boolean(controlSummary || bulkSelection)
  const hasFooter = visibleColumns.some((column) => column.footer !== undefined)
  const hasColumnGroups = visibleColumns.some((column) => Boolean(column.groupTitle))
  const columnGroups = groupedColumns(renderedColumns)

  const processedViewRows = useMemo(() => {
    if (!viewEnabled || viewProcessingMode !== 'client') return null
    return processTableRows(rows, columns, viewController.working)
  }, [viewEnabled, viewProcessingMode, rows, columns, viewController.working])

  const effectiveRows = processedViewRows ? processedViewRows.rows : rows

  const activeGroupColumn = useMemo(() => {
    if (!viewEnabled || rowGroupPath || !viewController.working.groupBy) return null
    return columns.find((col) => col.key === viewController.working.groupBy) ?? null
  }, [viewEnabled, rowGroupPath, viewController.working.groupBy, columns])

  const autoGroupKeys = useMemo(() => {
    if (!activeGroupColumn || !processedViewRows?.grouped) return []
    return [...processedViewRows.groupCounts.keys()].map((val) => `${activeGroupColumn.key}\u001f${val}`)
  }, [activeGroupColumn, processedViewRows])

  const effectiveRowGroupPath = useMemo(() => {
    if (rowGroupPath) return rowGroupPath
    if (!activeGroupColumn || !processedViewRows?.grouped) return undefined
    const groupCol = activeGroupColumn
    const groupCounts = processedViewRows.groupCounts
    const groupRowsMap = processedViewRows.groupRowsMap
    return (row: Row): readonly DataTableRowGroupSegment[] => {
      const raw = extractColumnRawValue(row, groupCol)
      const groupVal = raw === null || raw === undefined || String(raw).trim() === '' ? '未分类' : String(raw)
      const count = groupCounts.get(groupVal) ?? 0
      const groupRows = groupRowsMap.get(groupVal) ?? []
      return [{
        key: `${groupCol.key}\u001f${groupVal}`,
        label: `${groupCol.title}：${groupVal}`,
        summary: groupCol.groupSummary ? groupCol.groupSummary(groupRows, groupVal) : `${count} 条`,
      }]
    }
  }, [rowGroupPath, activeGroupColumn, processedViewRows])

  const effectiveCollapsedGroupKeys = collapsedGroupKeys ?? (activeGroupColumn ? viewController.collapsedGroupKeys : undefined)
  const effectiveOnToggleGroup = onToggleGroup ?? (activeGroupColumn ? viewController.toggleGroupCollapse : undefined)

  const collapsedKeys = useMemo(() => new Set(effectiveCollapsedGroupKeys ?? []), [effectiveCollapsedGroupKeys])
  const bodyEntries = useMemo(() => buildGroupedEntries(effectiveRows, effectiveRowGroupPath, collapsedKeys), [effectiveRows, effectiveRowGroupPath, collapsedKeys])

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
    if (viewEnabled) viewController.setColumnWidth(column.key, nextWidth)
    onColumnResize?.(column.key, nextWidth)
  }

  const autoFitColumnOnDoubleClick = (column: DataTableColumn<Row>, sourceIndex: number) => {
    const options = getColumnHeaderOptions(column)
    const headerMin = computeHeaderMinColumnWidth(column, options)
    let fitWidth = computeAutoFitColumnWidth(column, effectiveRows, {
      ...options,
      maxContentWidth: AUTO_FIT_DOUBLE_CLICK_MAX_WIDTH,
      preserveSemanticMin: false,
    })

    const tableElement = internalTableRef.current
    if (tableElement) {
      const colSelector = `[aria-colindex="${sourceIndex + 1}"]`
      const cells = tableElement.querySelectorAll<HTMLElement>(`tbody ${colSelector}:not(.trada-table-empty-state__cell)`)
      let domOverflowWidth = 0
      cells.forEach((cell) => {
        if (cell.scrollWidth > cell.clientWidth) {
          domOverflowWidth = Math.max(domOverflowWidth, cell.scrollWidth + 4)
        }
        const truncated = cell.querySelector<HTMLElement>('.trada-truncated-cell')
        if (truncated && truncated.scrollWidth > truncated.clientWidth) {
          domOverflowWidth = Math.max(domOverflowWidth, truncated.scrollWidth + 24)
        }
      })
      const headerCell = tableElement.querySelector<HTMLElement>(`thead ${colSelector}`)
      if (headerCell) {
        const labelEl = headerCell.querySelector<HTMLElement>('.trada-data-table__header-label')
        if (labelEl && labelEl.scrollWidth > labelEl.clientWidth) {
          const toolsEl = headerCell.querySelector<HTMLElement>('.trada-data-table__header-tools')
          const toolsWidth = toolsEl ? toolsEl.getBoundingClientRect().width + 4 : 0
          domOverflowWidth = Math.max(domOverflowWidth, labelEl.scrollWidth + toolsWidth + 28)
        }
      }
      if (domOverflowWidth > 0) {
        fitWidth = Math.max(fitWidth, Math.min(AUTO_FIT_DOUBLE_CLICK_MAX_WIDTH, domOverflowWidth))
      }
    }

    applyResize(column, Math.max(headerMin, fitWidth))
  }

  const startColumnResize = (event: ReactPointerEvent<HTMLButtonElement>, column: DataTableColumn<Row>, startWidth: number) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    resizingRef.current = true
    const pointerStart = event.clientX
    const handle = event.currentTarget
    handle.setPointerCapture?.(event.pointerId)
    const onPointerMove = (moveEvent: PointerEvent) => applyResize(column, startWidth + moveEvent.clientX - pointerStart)
    const onPointerEnd = () => {
      resizingRef.current = false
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

  const visibleOrderKeys = useMemo(() => visibleColumns.map((col) => col.key), [visibleColumns])

  return (
    <div
      className={[
        'trada-table-shell',
        viewEnabled ? 'trada-table-shell--engine' : undefined,
        viewMode === 'compact' ? 'trada-table-shell--compact' : undefined,
        className,
      ].filter(Boolean).join(' ')}
      data-table-view-mode={viewEnabled ? viewMode : undefined}
    >
      {viewEnabled ? (
        <TableViewControls
          columns={columns}
          controller={viewController}
          enableHeaderDrag={headerDragEnabled}
          enableHeaderMenu={headerMenuEnabled}
          groupKeys={autoGroupKeys}
          mode={viewMode}
          rows={rows}
          showHint={showViewHint}
          visibleColumns={visibleColumns}
        />
      ) : null}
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
            columnDividers ? 'trada-data-table--column-dividers' : undefined,
            fixedGeometry ? 'trada-data-table--fixed-geometry' : undefined,
            useStickyFirstColumn ? 'trada-data-table--sticky-first-col' : undefined,
            tableClassName,
          ].filter(Boolean).join(' ')}
          data-column-dividers={columnDividers ? 'true' : undefined}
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
                const resolvedSortField = column.sortField ?? (viewEnabled && isColumnSortable(column) ? column.key : undefined)
                const activeSortIndex = resolvedSortField
                  ? activeSorts.findIndex((item) => item.field === resolvedSortField)
                  : -1
                const activeSort = activeSortIndex >= 0 ? activeSorts[activeSortIndex] : undefined
                const isPinnedStart = entry.pinnedOffset !== undefined
                const isPinnedEnd = Boolean(column.pinnedEnd)
                const alignRight = column.align === 'right' || Boolean(column.numeric)
                const extraThProps = column.headerCellProps
                const canDragColumn = Boolean(
                  viewEnabled
                  && headerDragEnabled
                  && !viewController.protection.lockColumnOrder
                  && isColumnDraggable(column),
                )
                const showQuickMenu = Boolean(viewEnabled && headerMenuEnabled && !isPinnedEnd)

                return (
                  <th
                    {...extraThProps}
                    aria-colindex={entry.sourceIndex + 1}
                    aria-sort={
                      extraThProps?.['aria-sort']
                      ?? (resolvedSortField
                        ? (activeSort ? (activeSort.direction === 'asc' ? 'ascending' : 'descending') : 'none')
                        : undefined)
                    }
                    className={[
                      isPinnedStart ? 'trada-data-table__cell--frozen' : undefined,
                      entry.isLastPinned ? 'trada-data-table__cell--frozen-edge' : undefined,
                      isPinnedEnd ? 'trada-data-table__cell--frozen-end' : undefined,
                      canResize && !isPinnedEnd ? 'trada-data-table__column--resizable' : undefined,
                      canDragColumn ? 'trada-data-table__th--draggable' : undefined,
                      draggingHeaderKey === column.key ? 'trada-data-table__th--dragging' : undefined,
                      dropHeaderKey === column.key ? 'trada-data-table__th--drop-target' : undefined,
                      alignRight ? 'trada-data-table__cell--numeric' : undefined,
                      extraThProps?.className,
                    ].filter(Boolean).join(' ') || undefined}
                    data-align={alignRight ? 'right' : undefined}
                    data-col-key={column.key}
                    data-frozen={isPinnedStart ? 'true' : undefined}
                    data-frozen-edge={entry.isLastPinned ? 'true' : undefined}
                    data-frozen-end={isPinnedEnd ? 'true' : undefined}
                    draggable={canDragColumn || undefined}
                    key={column.key}
                    scope="col"
                    style={{
                      ...(isPinnedStart ? ({ '--trada-frozen-offset': `${entry.pinnedOffset}px` } as CSSProperties) : {}),
                      ...(extraThProps?.style ?? {}),
                    }}
                    onDragEnd={() => {
                      if (!canDragColumn) return
                      setDraggingHeaderKey(null)
                      setDropHeaderKey(null)
                    }}
                    onDragLeave={() => {
                      if (dropHeaderKey === column.key) setDropHeaderKey(null)
                    }}
                    onDragOver={(event) => {
                      if (!canDragColumn || !draggingHeaderKey || draggingHeaderKey === column.key) return
                      event.preventDefault()
                      if (dropHeaderKey !== column.key) setDropHeaderKey(column.key)
                    }}
                    onDragStart={(event: DragEvent<HTMLTableCellElement>) => {
                      if (!canDragColumn || resizingRef.current) {
                        event.preventDefault()
                        return
                      }
                      setDraggingHeaderKey(column.key)
                      event.dataTransfer.effectAllowed = 'move'
                      event.dataTransfer.setData('text/plain', column.key)
                    }}
                    onDrop={(event) => {
                      if (!canDragColumn) return
                      event.preventDefault()
                      const fromKey = draggingHeaderKey ?? event.dataTransfer.getData('text/plain')
                      if (fromKey && fromKey !== column.key) {
                        viewController.reorderColumn(fromKey, column.key)
                      }
                      setDraggingHeaderKey(null)
                      setDropHeaderKey(null)
                    }}
                  >
                    <div className={['trada-data-table__header-inner', alignRight ? 'trada-data-table__header-inner--right' : undefined].filter(Boolean).join(' ')}>
                      <span className="trada-data-table__header-main">
                        {viewEnabled && isPinnedStart ? (
                          <span aria-hidden="true" className="trada-data-table__pin-mark" title="已冻结">
                            <Pin size={11} strokeWidth={2.2} />
                          </span>
                        ) : null}
                        {resolvedSortField && effectiveOnSort ? (
                          <button
                            aria-label={activeSort ? `${column.title}，当前${activeSort.direction === 'asc' ? '升序' : '降序'}` : `${column.title}，点击排序`}
                            className={[
                              'trada-data-table__sort-button',
                              activeSort ? 'trada-data-table__sort-button--active' : undefined,
                            ].filter(Boolean).join(' ')}
                            type="button"
                            onClick={() => effectiveOnSort(resolvedSortField)}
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
                      </span>
                      {column.filterControl || column.headerMenu || showQuickMenu ? (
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
                          {showQuickMenu ? (
                            <TableHeaderQuickMenu
                              column={column}
                              columnIndex={entry.sourceIndex}
                              controller={viewController}
                              visibleCount={visibleColumns.length}
                              visibleOrderKeys={visibleOrderKeys}
                            />
                          ) : null}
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
                        onDoubleClick={(event) => {
                          event.preventDefault()
                          event.stopPropagation()
                          autoFitColumnOnDoubleClick(column, entry.sourceIndex)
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
            ) : effectiveRows.length === 0 ? (
              hideEmptyState ? null : (
                <TableEmptyState
                  action={
                    viewEnabled && viewProcessingMode === 'client' && rows.length > 0
                      ? (
                        <Button variant="secondary" onClick={viewController.clearAllConditions}>
                          清空条件
                        </Button>
                      )
                      : emptyAction
                  }
                  colSpan={renderedColumns.length}
                  message={
                    viewEnabled && viewProcessingMode === 'client' && rows.length > 0
                      ? '当前搜索或筛选条件下无匹配记录'
                      : emptyMessage
                  }
                  title={
                    viewEnabled && viewProcessingMode === 'client' && rows.length > 0
                      ? '无匹配记录'
                      : emptyTitle
                  }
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
                        {effectiveOnToggleGroup ? (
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
                          {effectiveOnToggleGroup ? (
                            <button
                              aria-expanded={!entry.collapsed}
                              aria-label={entry.group.ariaLabel ?? `${entry.collapsed ? '展开' : '折叠'} ${String(entry.group.label)}`}
                              className="trada-data-table__group-toggle"
                              type="button"
                              onClick={() => effectiveOnToggleGroup(entry.group.key)}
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
                  const hasBuiltInContextMenu = Boolean(rowContextMenu && !onRowContextMenu)
                  const isBuiltInMenuOpen = hasBuiltInContextMenu && builtInContextMenu?.rowKey === resolvedKey
                  const interactiveRow = Boolean(onRowClick || onRowContextMenu || rowContextMenu)
                  const popupState = interactiveRow
                    ? rowPopupState?.(row) ?? (hasBuiltInContextMenu
                        ? {
                            hasPopup: 'menu' as const,
                            expanded: isBuiltInMenuOpen,
                            controls: isBuiltInMenuOpen ? contextMenuId : undefined,
                          }
                        : undefined)
                    : undefined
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
                      data-menu-open={extraRowProps?.['data-menu-open'] ?? (isBuiltInMenuOpen ? true : undefined)}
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
                        if (event.defaultPrevented) return
                        if (isInteractiveRowContextMenuTarget(event.target, event.currentTarget)) return
                        const meta: DataTableRowClickMeta = {
                          event,
                          rowElement: event.currentTarget,
                          trigger: 'pointer',
                          clientX: event.clientX,
                          clientY: event.clientY,
                        }
                        if (onRowContextMenu) {
                          event.preventDefault()
                          onRowContextMenu(row, meta)
                        } else if (rowContextMenu) {
                          event.preventDefault()
                          openBuiltInContextMenu(row, resolvedKey, meta)
                        }
                      }}
                      onKeyDown={(event) => {
                        extraRowProps?.onKeyDown?.(event)
                        if (event.defaultPrevented || !interactiveRow || event.target !== event.currentTarget) return
                        if ((onRowContextMenu || rowContextMenu) && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
                          event.preventDefault()
                          const meta: DataTableRowClickMeta = { event, rowElement: event.currentTarget, trigger: 'keyboard' }
                          if (onRowContextMenu) onRowContextMenu(row, meta)
                          else openBuiltInContextMenu(row, resolvedKey, meta)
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
      {rowContextMenu && !onRowContextMenu ? (
        <ContextMenu
          anchorPoint={builtInContextMenu?.point ?? { x: 0, y: 0 }}
          ariaLabel={builtInContextMenu ? rowContextMenu.ariaLabel?.(builtInContextMenu.row) : undefined}
          exclusiveGroup={rowContextMenu.exclusiveGroup ?? 'trada-data-table-row-menu'}
          id={contextMenuId}
          initialFocus={Boolean(builtInContextMenu?.initialFocus)}
          items={builtInContextMenu ? rowContextMenu.items(builtInContextMenu.row) : []}
          label={builtInContextMenu ? (rowContextMenu.label?.(builtInContextMenu.row) ?? '行操作') : '行操作'}
          onClose={closeBuiltInContextMenu}
          open={Boolean(builtInContextMenu)}
          returnFocusRef={contextMenuAnchorRef}
          subtitle={builtInContextMenu ? rowContextMenu.subtitle?.(builtInContextMenu.row) : undefined}
          title={builtInContextMenu ? rowContextMenu.title?.(builtInContextMenu.row) : undefined}
          width={rowContextMenu.width}
        />
      ) : null}
    </div>
  )
}

export interface MatrixTableProps {
  ariaLabel?: string
  children: ReactNode
  /** Show vertical column dividers across thead/tbody/tfoot (defaults to true for 2D matrices). */
  columnDividers?: boolean
  tableClassName?: string
  wrapClassName?: string
}

/** Shared cross-tab / matrix table shell built on the same ScrollArea + table-viewport + trada-data-table foundation. */
export function MatrixTable({
  ariaLabel,
  children,
  columnDividers = true,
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
        className={[
          'trada-data-table',
          'trada-matrix-table',
          columnDividers ? 'trada-data-table--column-dividers' : undefined,
          'trada-table-own-sticky-header',
          tableClassName,
        ].filter(Boolean).join(' ')}
        data-column-dividers={columnDividers ? 'true' : 'false'}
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
