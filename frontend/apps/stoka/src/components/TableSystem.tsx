/* eslint-disable react-refresh/only-export-components */
import { useCallback, useEffect, useId, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { GripVertical, ListFilter, X } from 'lucide-react'
import { ChoiceSelectControl, ChoiceSelectMenu, type ChoiceSelectOption } from '@trada/ui/choiceSelect'
import { DateInput } from '@trada/ui/form'
import { DataTableColumnGroup, TableEmptyState, type DataTableColumnSpec, type DataTableColumnWidth } from '@trada/ui/table'
import {
  type DateColumnFilter,
  type NumberColumnFilter,
  type NumberFilterOp,
} from '../tableColumnFilters'
import { FormulaValue } from './FormulaValue'
import { Button, Checkbox, type CheckedState } from './Primitives'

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
  titleContent?: ReactNode
  render: (row: Row) => ReactNode
  sortField?: string
  filterControl?: ReactNode
  filterActive?: boolean
  footer?: ReactNode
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
  controlSummary?: ReactNode
  bulkSelection?: DataTableBulkSelection
  rowClassName?: (row: Row) => string | undefined
  onRowClick?: (row: Row, meta?: DataTableRowClickMeta) => void
  rowPopupState?: (row: Row) => DataTableRowPopupState | undefined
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

type FilterLayerPosition = {
  top: number
  left: number
  minWidth: number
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

function filterLayerPositionFromRect(rect: DOMRect): FilterLayerPosition {
  const minWidth = Math.max(168, Math.ceil(rect.width))
  const viewportWidth = typeof window === 'undefined' ? minWidth + 16 : window.innerWidth
  const left = Math.max(8, Math.min(Math.round(rect.left), viewportWidth - minWidth - 8))
  return {
    top: Math.round(rect.bottom + 6),
    left,
    minWidth,
  }
}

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

export function DataTable({
  columns,
  rows,
  empty = '暂无数据',
  compact = true,
  controlMode,
  sort,
  onSort,
  controlSummary,
  bulkSelection,
  rowClassName,
  onRowClick,
  rowPopupState,
  ariaLabel,
}: DataTableProps) {
  const tableId = useId()
  const shellRef = useRef<HTMLDivElement | null>(null)
  const filterLayerRef = useRef<HTMLDivElement | null>(null)
  const filterButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const [openFilterKey, setOpenFilterKey] = useState<string | null>(null)
  const [filterLayerPosition, setFilterLayerPosition] = useState<FilterLayerPosition | null>(null)
  const activeSorts = sortStackFromTableSort(sort)
  const missingColumnGeometry = columns.filter((column) => !column.width)
  if (missingColumnGeometry.length > 0) {
    throw new Error(`DataTable requires an explicit semantic width for every column: ${missingColumnGeometry.map((column) => column.key).join(', ')}`)
  }
  const columnGeometry: DataTableColumnSpec[] = columns.map((column) => ({
    key: column.key,
    width: column.width,
  }))
  const tableControlsEnabled = controlMode ?? columns.some((column) => column.sortField || column.filterControl)
  const openFilterColumn = openFilterKey ? columns.find((column) => column.key === openFilterKey && column.filterControl) : undefined
  const hasControlBar = Boolean(controlSummary || bulkSelection)
  const hasFooter = columns.some((column) => column.footer !== undefined)

  const updateFilterLayerPosition = useCallback((filterKey: string) => {
    const button = filterButtonRefs.current[filterKey]
    if (!button) return
    setFilterLayerPosition(filterLayerPositionFromRect(button.getBoundingClientRect()))
  }, [])

  const toggleFilter = (filterKey: string, anchor: HTMLButtonElement) => {
    if (openFilterKey === filterKey) {
      setOpenFilterKey(null)
      setFilterLayerPosition(null)
      return
    }
    setFilterLayerPosition(filterLayerPositionFromRect(anchor.getBoundingClientRect()))
    setOpenFilterKey(filterKey)
  }

  useEffect(() => {
    if (!openFilterKey) return undefined
    const handlePointerDown = (event: PointerEvent) => {
      if (shellRef.current?.contains(event.target as Node)) return
      if (filterLayerRef.current?.contains(event.target as Node)) return
      if (event.target instanceof Element && event.target.closest('.date-input-popover, .choice-select-popover')) return
      setOpenFilterKey(null)
      setFilterLayerPosition(null)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [openFilterKey])

  useEffect(() => {
    if (!openFilterKey) return undefined
    updateFilterLayerPosition(openFilterKey)
    const handleViewportChange = () => updateFilterLayerPosition(openFilterKey)
    window.addEventListener('resize', handleViewportChange)
    window.addEventListener('scroll', handleViewportChange, true)
    return () => {
      window.removeEventListener('resize', handleViewportChange)
      window.removeEventListener('scroll', handleViewportChange, true)
    }
  }, [openFilterKey, updateFilterLayerPosition])

  const closeFilterAfterSelection = (target: EventTarget | null) => {
    if (target instanceof HTMLSelectElement) {
      setOpenFilterKey(null)
      setFilterLayerPosition(null)
    }
  }
  const closeFilterAfterOptionClick = (target: EventTarget | null) => {
    if (!(target instanceof Element)) return
    if (target.closest('[data-table-filter-option]')) {
      setOpenFilterKey(null)
      setFilterLayerPosition(null)
    }
  }

  return (
    <div className="table-shell" ref={shellRef}>
      {hasControlBar ? (
        <div className="table-control-bar">
          {controlSummary ? (
            <div className="table-control-copy">
              {controlSummary}
            </div>
          ) : null}
          {bulkSelection ? <TableBulkSelectionControl bulkSelection={bulkSelection} /> : null}
        </div>
      ) : null}
      <div className="table-wrap table-viewport">
        <table
          aria-label={ariaLabel}
          className={[
            'data-table',
            compact ? 'data-table--compact' : undefined,
            'data-table--semantic',
          ].filter(Boolean).join(' ')}
        >
          <DataTableColumnGroup columns={columnGeometry} />
          <thead>
            <tr>
              {columns.map((column) => {
                const activeSortIndex = column.sortField
                  ? activeSorts.findIndex((item) => item.field === column.sortField)
                  : -1
                const activeSort = activeSortIndex >= 0 ? activeSorts[activeSortIndex] : undefined
                const filterMenuId = `${tableId}-${column.key}-filter-menu`
                const isFilterOpen = openFilterKey === column.key
                const filterButtonLabel = column.filterActive ? `${column.title}筛选，已筛选` : `${column.title}筛选`
                const headerClassName = tableControlsEnabled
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
                  <th key={column.key} className={headerClassName}>
                    {tableControlsEnabled ? (
                      <div className="table-header-control">
                        <div className="table-header-title-row">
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
                    ) : (
                      column.titleContent ?? column.title
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <TableEmptyState colSpan={columns.length} title={empty} />
            ) : (
              rows.map((row, index) => {
                const className = [rowClassName?.(row), onRowClick ? 'data-table-row--clickable' : undefined]
                  .filter(Boolean)
                  .join(' ') || undefined
                const popupState = onRowClick ? rowPopupState?.(row) : undefined
                return (
                  <tr
                    key={String(row.id || row.key || index)}
                    aria-controls={popupState?.controls}
                    aria-expanded={popupState?.expanded}
                    aria-haspopup={popupState?.hasPopup}
                    className={className}
                    tabIndex={onRowClick ? 0 : undefined}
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
                    onKeyDown={onRowClick
                      ? (event) => {
                        if (event.target !== event.currentTarget) return
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          onRowClick(row, { event, rowElement: event.currentTarget, trigger: 'keyboard' })
                        }
                      }
                      : undefined}
                  >
                    {columns.map((column) => (
                      <td key={column.key}>{renderTableCellContent(column, row)}</td>
                    ))}
                  </tr>
                )
              })
            )}
          </tbody>
          {hasFooter ? (
            <tfoot>
              <tr aria-label="筛选结果合计" className="data-table-summary-row">
                {columns.map((column) => (
                  <td key={column.key}>{column.footer ?? '—'}</td>
                ))}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
      {openFilterColumn && filterLayerPosition
        ? createPortal(
          <div
            aria-label={`${openFilterColumn.title}筛选选单`}
            className={[
              'table-header-filter',
              'table-header-filter--popover',
              'table-filter-layer',
              openFilterColumn.filterActive ? 'table-header-filter--active' : undefined,
            ].filter(Boolean).join(' ')}
            id={`${tableId}-${openFilterColumn.key}-filter-menu`}
            ref={filterLayerRef}
            role="group"
            style={{
              left: filterLayerPosition.left,
              minWidth: filterLayerPosition.minWidth,
              top: filterLayerPosition.top,
            }}
            onClick={(event) => closeFilterAfterOptionClick(event.target)}
            onChangeCapture={(event) => closeFilterAfterSelection(event.target)}
          >
            {openFilterColumn.filterControl}
          </div>,
          document.body,
        )
        : null}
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

export const TableSystem = {
  DataTable,
  FilterSelect: TableFilterSelect,
  FilterNumber: TableFilterNumber,
  FilterDateRange: TableFilterDateRange,
  ControlSummary: TableControlSummary,
  MatrixTable,
  classNames: tableSystemClassNames,
} as const
