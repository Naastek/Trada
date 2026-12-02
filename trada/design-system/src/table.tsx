import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, ListFilter, X } from 'lucide-react'
import { Checkbox } from './checkbox'
import { ChoiceSelectMenu, type ChoiceSelectOption } from './choiceSelect'
import { TextAction } from './controls'
import { isComposingEvent } from './ime'
import { FloatingPopover } from './floating'
import { DateInput, NumericControl } from './form'
import { SearchField } from './searchField'
import { EmptyState } from './states'

export interface TableActiveFilter {
  key: string
  label: string
  value?: string
  onRemove: () => void
}

export interface TableBatchSelection {
  count: number
  totalCount?: number
  summary?: ReactNode
  onSelectAll?: () => void
  selectAllLabel?: string
  onClear: () => void
  clearLabel?: string
  actions?: ReactNode
}

export interface TableToolbarProps {
  label?: string
  children: ReactNode
  summary?: ReactNode
  actions?: ReactNode
  onReset?: () => void
  activeFilters?: readonly TableActiveFilter[]
  batchSelection?: TableBatchSelection | null
  className?: string
}

/** Controlled filtering pattern: query, URL, row scope and reset semantics belong to the App. */
export function TableToolbar({
  label = '筛选记录',
  children,
  summary,
  actions,
  onReset,
  activeFilters,
  batchSelection,
  className,
}: TableToolbarProps) {
  const filters = activeFilters ?? []
  const batchActive = Boolean(batchSelection && batchSelection.count > 0)
  const [overflowOpen, setOverflowOpen] = useState(false)
  const [visibleFilterCount, setVisibleFilterCount] = useState(filters.length)
  const filterRailRef = useRef<HTMLDivElement | null>(null)
  const overflowTriggerRef = useRef<HTMLButtonElement | null>(null)
  const chipButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const pendingFocusKeyRef = useRef<string | 'overflow' | null>(null)
  const overflowPopoverId = useId()

  useEffect(() => {
    setVisibleFilterCount(filters.length)
  }, [filters.length])

  useEffect(() => {
    if (batchActive) setOverflowOpen(false)
  }, [batchActive])

  const recomputeVisibleFilters = useCallback(() => {
    const rail = filterRailRef.current
    if (!rail || filters.length === 0) {
      setVisibleFilterCount(filters.length)
      return
    }
    const availableWidth = rail.clientWidth
    if (availableWidth <= 0) {
      setVisibleFilterCount(filters.length)
      return
    }
    const chipNodes = Array.from(rail.querySelectorAll<HTMLElement>('[data-toolbar-filter-measure]'))
    if (chipNodes.length === 0) {
      setVisibleFilterCount(filters.length)
      return
    }
    const gap = 6
    const overflowBadgeWidth = 44
    let used = 0
    let fitAll = true
    for (let index = 0; index < chipNodes.length; index++) {
      const width = chipNodes[index].offsetWidth
      const next = used + (index > 0 ? gap : 0) + width
      if (next > availableWidth) {
        fitAll = false
        break
      }
      used = next
    }
    if (fitAll) {
      setVisibleFilterCount(filters.length)
      return
    }
    let count = 0
    used = 0
    const budget = Math.max(0, availableWidth - overflowBadgeWidth - gap)
    for (let index = 0; index < chipNodes.length; index++) {
      const width = chipNodes[index].offsetWidth
      const next = used + (index > 0 ? gap : 0) + width
      if (next > budget) break
      used = next
      count++
    }
    setVisibleFilterCount(count)
  }, [filters.length])

  useLayoutEffect(() => {
    recomputeVisibleFilters()
  }, [recomputeVisibleFilters, filters])

  useEffect(() => {
    const rail = filterRailRef.current
    if (!rail || filters.length === 0 || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => recomputeVisibleFilters())
    observer.observe(rail)
    return () => observer.disconnect()
  }, [filters.length, recomputeVisibleFilters])

  useEffect(() => {
    const target = pendingFocusKeyRef.current
    if (!target) return
    pendingFocusKeyRef.current = null
    if (target === 'overflow') {
      overflowTriggerRef.current?.focus({ preventScroll: true })
      return
    }
    chipButtonRefs.current.get(target)?.focus({ preventScroll: true })
  }, [filters])

  const clampedVisibleCount = Math.min(visibleFilterCount, filters.length)
  const visibleFilters = filters.slice(0, clampedVisibleCount)
  const hiddenFilters = filters.slice(clampedVisibleCount)

  useEffect(() => {
    if (hiddenFilters.length === 0) setOverflowOpen(false)
  }, [hiddenFilters.length])

  const handleRemoveFilter = (index: number, item: TableActiveFilter) => {
    const nextVisible = visibleFilters[index + 1] ?? visibleFilters[index - 1]
    if (nextVisible) pendingFocusKeyRef.current = nextVisible.key
    else if (hiddenFilters.length > 0) pendingFocusKeyRef.current = 'overflow'
    item.onRemove()
  }

  if (batchActive && batchSelection) {
    const defaultSelectAllLabel = batchSelection.totalCount !== undefined
      ? `全选全部 ${batchSelection.totalCount} 项`
      : '全选当前结果'
    return (
      <div
        aria-label={`${label}，批量操作`}
        className={['trada-table-toolbar', 'trada-table-toolbar--batch', className].filter(Boolean).join(' ')}
        role="region"
        onKeyDown={(event) => {
          if (isComposingEvent(event)) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            batchSelection.onClear()
          }
        }}
      >
        <div className="trada-table-toolbar__controls trada-table-toolbar__batch-summary">
          <span aria-atomic="true" aria-live="polite" className="trada-table-toolbar__batch-count">
            {batchSelection.summary ?? `已选 ${batchSelection.count} 项`}
          </span>
          {batchSelection.onSelectAll ? (
            <TextAction onClick={batchSelection.onSelectAll}>
              {batchSelection.selectAllLabel ?? defaultSelectAllLabel}
            </TextAction>
          ) : null}
        </div>
        <div className="trada-table-toolbar__result trada-table-toolbar__batch-actions">
          {batchSelection.actions}
          <TextAction onClick={batchSelection.onClear}>
            {batchSelection.clearLabel ?? '取消选择'}
          </TextAction>
        </div>
      </div>
    )
  }

  return (
    <div aria-label={label} className={['trada-table-toolbar', className].filter(Boolean).join(' ')} role="group">
      <div className="trada-table-toolbar__controls">
        {children}
        {filters.length > 0 ? (
          <div className="trada-table-toolbar__filters" ref={filterRailRef}>
            <div aria-hidden="true" className="trada-table-toolbar__filters-measure">
              {filters.map((item) => (
                <span className="trada-table-filter-chip" data-toolbar-filter-measure={item.key} key={item.key}>
                  <span className="trada-table-filter-chip__text">
                    {item.value ? `${item.label}: ${item.value}` : item.label}
                  </span>
                  <span className="trada-table-filter-chip__remove-spacer" />
                </span>
              ))}
            </div>
            {visibleFilters.map((item, index) => {
              const displayText = item.value ? `${item.label}: ${item.value}` : item.label
              return (
                <span className="trada-table-filter-chip" key={item.key}>
                  <span className="trada-table-filter-chip__text" title={displayText}>{displayText}</span>
                  <button
                    aria-label={`移除${item.label}筛选`}
                    className="trada-table-filter-chip__remove"
                    ref={(node) => {
                      if (node) chipButtonRefs.current.set(item.key, node)
                      else chipButtonRefs.current.delete(item.key)
                    }}
                    type="button"
                    onClick={() => handleRemoveFilter(index, item)}
                  >
                    <X aria-hidden="true" size={12} strokeWidth={2.2} />
                  </button>
                </span>
              )
            })}
            {hiddenFilters.length > 0 ? (
              <>
                <button
                  aria-controls={overflowOpen ? overflowPopoverId : undefined}
                  aria-expanded={overflowOpen}
                  aria-haspopup="dialog"
                  aria-label={`查看其余 ${hiddenFilters.length} 项已选筛选`}
                  className="trada-table-toolbar__overflow-trigger"
                  ref={overflowTriggerRef}
                  type="button"
                  onClick={() => setOverflowOpen((current) => !current)}
                >
                  +{hiddenFilters.length}
                </button>
                <FloatingPopover
                  anchorRef={overflowTriggerRef}
                  className="trada-table-toolbar__overflow-popover"
                  exclusiveGroup="trada-table-toolbar-overflow"
                  id={overflowPopoverId}
                  label="更多已选筛选"
                  mobileSheet
                  open={overflowOpen}
                  placement="bottom-start"
                  role="dialog"
                  width="auto"
                  onClose={() => setOverflowOpen(false)}
                >
                  <div className="trada-table-toolbar__overflow-list">
                    {hiddenFilters.map((item) => {
                      const displayText = item.value ? `${item.label}: ${item.value}` : item.label
                      return (
                        <div className="trada-table-toolbar__overflow-item" key={item.key}>
                          <span className="trada-table-toolbar__overflow-text">{displayText}</span>
                          <button
                            aria-label={`移除${item.label}筛选`}
                            className="trada-table-filter-chip__remove"
                            type="button"
                            onClick={item.onRemove}
                          >
                            <X aria-hidden="true" size={12} strokeWidth={2.2} />
                          </button>
                        </div>
                      )
                    })}
                    {onReset ? (
                      <div className="trada-table-filter-actions">
                        <TextAction
                          onClick={() => {
                            setOverflowOpen(false)
                            onReset()
                          }}
                        >
                          清除全部筛选
                        </TextAction>
                      </div>
                    ) : null}
                  </div>
                </FloatingPopover>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="trada-table-toolbar__result">
        <span aria-atomic="true" aria-live="polite">{summary}</span>
        {onReset ? <TextAction onClick={onReset}>清除筛选</TextAction> : null}
        {actions}
      </div>
    </div>
  )
}

export type TableSortDirection = 'asc' | 'desc' | 'none'

export function nextTableSortDirection(current: TableSortDirection): TableSortDirection {
  if (current === 'none') return 'asc'
  if (current === 'asc') return 'desc'
  return 'none'
}

export function tableAriaSort(direction: TableSortDirection): 'ascending' | 'descending' | 'none' {
  if (direction === 'asc') return 'ascending'
  if (direction === 'desc') return 'descending'
  return 'none'
}

export interface TableSortHeaderProps {
  label: string
  direction: TableSortDirection
  onSort: (nextDirection: TableSortDirection) => void
  align?: 'left' | 'right'
  activeFilter?: boolean
  filter?: ReactNode | ((controls: { close: () => void }) => ReactNode)
  filterAriaLabel?: string
  className?: string
  ariaLabel?: string
}

/** Tri-state column header sort button (asc -> desc -> none) with optional column funnel. */
export function TableSortHeader({
  label,
  direction,
  onSort,
  align = 'left',
  activeFilter = false,
  filter,
  filterAriaLabel,
  className,
  ariaLabel,
}: TableSortHeaderProps) {
  const nextDirection = nextTableSortDirection(direction)
  const resolvedAriaLabel = ariaLabel ?? (
    direction === 'asc'
      ? `${label}，当前升序，点击切换为降序`
      : direction === 'desc'
        ? `${label}，当前降序，点击取消排序`
        : `${label}，点击升序排列`
  )
  const SortIcon = direction === 'asc' ? ArrowUp : direction === 'desc' ? ArrowDown : ArrowUpDown

  return (
    <div
      className={[
        'trada-table-filter-header',
        'trada-table-sort-header',
        align === 'right' ? 'trada-table-sort-header--align-right' : undefined,
        className,
      ].filter(Boolean).join(' ')}
      data-sort={direction}
    >
      <button
        aria-label={resolvedAriaLabel}
        className={[
          'trada-table-sort-header__button',
          direction !== 'none' ? 'trada-table-sort-header__button--active' : undefined,
        ].filter(Boolean).join(' ')}
        data-sort-direction={direction}
        type="button"
        onClick={() => onSort(nextDirection)}
      >
        <span className="trada-table-sort-header__label">{label}</span>
        <SortIcon
          aria-hidden="true"
          className="trada-table-sort-header__icon"
          size={13}
          strokeWidth={2.2}
        />
      </button>
      {filter ? (
        <TableColumnFilter active={activeFilter} ariaLabel={filterAriaLabel} label={label}>
          {filter}
        </TableColumnFilter>
      ) : null}
    </div>
  )
}

export interface TableColumnFilterProps {
  label: string
  active?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children: ReactNode | ((controls: { close: () => void }) => ReactNode)
  className?: string
  popoverClassName?: string
  buttonRef?: Ref<HTMLButtonElement>
  ariaLabel?: string
  title?: string
  /** Optional custom icon inside the trigger button (defaults to ListFilter). */
  icon?: ReactNode
  /** Present as a bottom sheet on narrow mobile screens (<= 767px). Defaults to true. */
  mobileSheet?: boolean
}

/** Shared column-header funnel trigger + viewport-bounded auto-sizing filter popover. */
export function TableColumnFilter({
  label,
  active = false,
  open: controlledOpen,
  onOpenChange,
  children,
  className,
  popoverClassName,
  buttonRef,
  ariaLabel,
  title,
  icon,
  mobileSheet = true,
}: TableColumnFilterProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const isControlled = controlledOpen !== undefined
  const open = isControlled ? controlledOpen : uncontrolledOpen
  const setOpen = (next: boolean) => {
    if (!isControlled) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }
  const anchorRef = useRef<HTMLButtonElement | null>(null)
  const popoverId = useId()
  const resolvedAriaLabel = ariaLabel ?? (active ? `${label}筛选，已筛选` : `${label}筛选`)
  const resolvedTitle = title ?? (active ? `${label}已筛选` : `${label}筛选`)

  const assignButtonRef = (node: HTMLButtonElement | null) => {
    anchorRef.current = node
    if (typeof buttonRef === 'function') buttonRef(node)
    else if (buttonRef && 'current' in buttonRef) buttonRef.current = node
  }

  return (
    <>
      <button
        aria-controls={open ? popoverId : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={resolvedAriaLabel}
        className={[
          'trada-column-filter__trigger',
          active ? 'trada-column-filter__trigger--active' : undefined,
          open ? 'trada-column-filter__trigger--open' : undefined,
          className,
        ].filter(Boolean).join(' ')}
        ref={assignButtonRef}
        title={resolvedTitle}
        type="button"
        onClick={(event) => {
          event.stopPropagation()
          setOpen(!open)
        }}
      >
        {icon ?? <ListFilter aria-hidden="true" size={14} strokeWidth={2.2} />}
      </button>
      <FloatingPopover
        anchorRef={anchorRef}
        className={[
          'trada-column-filter-popover',
          active ? 'trada-column-filter-popover--active' : undefined,
          popoverClassName,
        ].filter(Boolean).join(' ')}
        exclusiveGroup="trada-table-column-filter"
        id={popoverId}
        label={`${label}筛选选单`}
        mobileSheet={mobileSheet}
        open={open}
        placement="bottom-start"
        role="dialog"
        width="auto"
        onChangeCapture={(event) => {
          if (event.target instanceof HTMLSelectElement) setOpen(false)
        }}
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest('[data-table-filter-option]')) {
            setOpen(false)
          }
        }}
        onClose={() => setOpen(false)}
      >
        {typeof children === 'function' ? children({ close: () => setOpen(false) }) : children}
      </FloatingPopover>
    </>
  )
}

export interface TableFilterHeaderProps {
  label: string
  active?: boolean
  filter?: ReactNode | ((controls: { close: () => void }) => ReactNode)
  children?: ReactNode
  className?: string
  filterAriaLabel?: string
}

/** Table header inner layout pairing a column label (or sort button) with a column funnel trigger. */
export function TableFilterHeader({
  label,
  active = false,
  filter,
  children,
  className,
  filterAriaLabel,
}: TableFilterHeaderProps) {
  return (
    <div className={['trada-table-filter-header', className].filter(Boolean).join(' ')}>
      <span className="trada-table-filter-header__label">{children ?? label}</span>
      {filter ? (
        <TableColumnFilter active={active} ariaLabel={filterAriaLabel} label={label}>
          {filter}
        </TableColumnFilter>
      ) : null}
    </div>
  )
}

export type TableFilterOptionsProps = {
  label: string
  options: ChoiceSelectOption[]
  allLabel?: string
  showEmptyOption?: boolean
  sortOptions?: boolean
  onRequestClose?: () => void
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

/** Enum single/multi-select filter body designed for TableColumnFilter popovers. */
export function TableFilterOptions({
  label,
  value,
  onChange,
  options,
  allLabel = '全部',
  showEmptyOption = true,
  allowMultiSelect = false,
  sortOptions = true,
  onRequestClose,
}: TableFilterOptionsProps) {
  const selectedValues = Array.isArray(value) ? [...value] : value ? [value] : []
  return (
    <ChoiceSelectMenu
      allLabel={allLabel}
      allowMultiSelect={allowMultiSelect}
      defaultMultiSelect={allowMultiSelect && selectedValues.length > 1}
      label={label}
      options={options}
      selectedValues={selectedValues}
      showEmptyOption={showEmptyOption}
      sortOptions={sortOptions}
      onRequestClose={onRequestClose}
      onSelectedValuesChange={(values) => {
        if (allowMultiSelect) (onChange as (next: string[]) => void)(values)
        else (onChange as (next: string) => void)(values[0] ?? '')
      }}
    />
  )
}

export interface TableDateRangeFilterValue {
  empty?: boolean
  from?: string
  to?: string
}

export interface TableFilterDateRangeProps {
  value: TableDateRangeFilterValue | null
  onChange: (value: TableDateRangeFilterValue | null) => void
  allowEmpty?: boolean
  fromLabel?: string
  toLabel?: string
  error?: string
  onClear?: () => void
}

/** Date-range filter body for TableColumnFilter popovers. */
export function TableFilterDateRange({
  value,
  onChange,
  allowEmpty = false,
  fromLabel = '开始日期',
  toLabel = '结束日期',
  error,
  onClear,
}: TableFilterDateRangeProps) {
  const filter = value ?? {}
  const empty = Boolean(allowEmpty && filter.empty)
  const hasValue = Boolean(empty || filter.from || filter.to)

  return (
    <div className="trada-table-filter-date-range">
      {allowEmpty ? (
        <Checkbox
          ariaLabel="筛选空值"
          checked={empty}
          size="compact"
          onCheckedChange={(checked) => onChange(checked ? { empty: true } : { from: '', to: '' })}
        >
          为空
        </Checkbox>
      ) : null}
      {empty ? null : (
        <>
          <label className="trada-table-filter-date-range__field">
            <span>{fromLabel}</span>
            <DateInput
              ariaLabel={fromLabel}
              value={filter.from ?? ''}
              onChange={(from) => onChange({ ...(allowEmpty ? { empty: false } : {}), from, to: filter.to ?? '' })}
            />
          </label>
          <label className="trada-table-filter-date-range__field">
            <span>{toLabel}</span>
            <DateInput
              ariaLabel={toLabel}
              value={filter.to ?? ''}
              onChange={(to) => onChange({ ...(allowEmpty ? { empty: false } : {}), from: filter.from ?? '', to })}
            />
          </label>
        </>
      )}
      {error ? <p className="trada-table-filter-error" role="alert">{error}</p> : null}
      {hasValue && onClear ? (
        <div className="trada-table-filter-actions">
          <TextAction onClick={onClear}>清除此列筛选</TextAction>
        </div>
      ) : null}
    </div>
  )
}

export interface TableNumberRangeFilterValue {
  empty?: boolean
  min?: string
  max?: string
}

export interface TableFilterNumberProps {
  value: TableNumberRangeFilterValue | null
  onChange: (value: TableNumberRangeFilterValue | null) => void
  allowEmpty?: boolean
  minLabel?: string
  maxLabel?: string
  minPlaceholder?: string
  maxPlaceholder?: string
  integer?: boolean
  allowNegative?: boolean
  unit?: ReactNode
  error?: string
  onClear?: () => void
}

/** Numeric min/max range filter body for TableColumnFilter popovers. */
export function TableFilterNumber({
  value,
  onChange,
  allowEmpty = false,
  minLabel = '最小值',
  maxLabel = '最大值',
  minPlaceholder = '不限',
  maxPlaceholder = '不限',
  integer = false,
  allowNegative = true,
  unit,
  error,
  onClear,
}: TableFilterNumberProps) {
  const filter = value ?? {}
  const empty = Boolean(allowEmpty && filter.empty)
  const hasValue = Boolean(empty || (filter.min ?? '') !== '' || (filter.max ?? '') !== '')

  return (
    <div className="trada-table-filter-number">
      {allowEmpty ? (
        <Checkbox
          ariaLabel="筛选空值"
          checked={empty}
          size="compact"
          onCheckedChange={(checked) => onChange(checked ? { empty: true } : { min: '', max: '' })}
        >
          为空
        </Checkbox>
      ) : null}
      {empty ? null : (
        <>
          <label className="trada-table-filter-number__field">
            <span>{minLabel}</span>
            <NumericControl
              allowNegative={allowNegative}
              ariaLabel={minLabel}
              integer={integer}
              placeholder={minPlaceholder}
              suffix={unit}
              value={filter.min ?? ''}
              onChange={(min) => onChange({ ...(allowEmpty ? { empty: false } : {}), min, max: filter.max ?? '' })}
            />
          </label>
          <label className="trada-table-filter-number__field">
            <span>{maxLabel}</span>
            <NumericControl
              allowNegative={allowNegative}
              ariaLabel={maxLabel}
              integer={integer}
              placeholder={maxPlaceholder}
              suffix={unit}
              value={filter.max ?? ''}
              onChange={(max) => onChange({ ...(allowEmpty ? { empty: false } : {}), min: filter.min ?? '', max })}
            />
          </label>
        </>
      )}
      {error ? <p className="trada-table-filter-error" role="alert">{error}</p> : null}
      {hasValue && onClear ? (
        <div className="trada-table-filter-actions">
          <TextAction onClick={onClear}>清除此列筛选</TextAction>
        </div>
      ) : null}
    </div>
  )
}

export interface TableFilterTextProps {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  ariaLabel?: string
}

/** Compact keyword filter body for TableColumnFilter popovers. */
export function TableFilterText({
  label,
  value,
  onChange,
  placeholder,
  ariaLabel,
}: TableFilterTextProps) {
  return (
    <div className="trada-table-filter-text">
      <SearchField
        ariaLabel={ariaLabel ?? label}
        clearable
        placeholder={placeholder ?? `筛选${label}`}
        size="compact"
        value={value}
        onValueChange={onChange}
      />
    </div>
  )
}

export interface TruncatedCellProps {
  children: ReactNode
  text?: string
  align?: 'left' | 'right'
  className?: string
}

/** Single-line ellipsis cell that lazily reveals a tooltip popover only when text truly overflows. */
export function TruncatedCell({
  children,
  text,
  align = 'left',
  className,
}: TruncatedCellProps) {
  const cellRef = useRef<HTMLSpanElement | null>(null)
  const [open, setOpen] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const tooltipId = useId()

  const measureOverflow = useCallback(() => {
    const node = cellRef.current
    if (!node) return false
    const isOverflowing = node.scrollWidth > node.clientWidth + 1
    setOverflowing(isOverflowing)
    return isOverflowing
  }, [])

  const handleEnterOrFocus = () => {
    if (measureOverflow()) setOpen(true)
    else setOpen(false)
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLSpanElement>) => {
    if (isComposingEvent(event)) return
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      setOpen(false)
    }
  }

  const handleClick = () => {
    if (measureOverflow()) setOpen((current) => !current)
    else setOpen(false)
  }

  return (
    <>
      <span
        aria-describedby={open ? tooltipId : undefined}
        className={[
          'trada-truncated-cell',
          align === 'right' ? 'trada-truncated-cell--align-right' : undefined,
          className,
        ].filter(Boolean).join(' ')}
        data-truncated={overflowing ? 'true' : undefined}
        ref={cellRef}
        tabIndex={0}
        onBlur={() => setOpen(false)}
        onClick={handleClick}
        onFocus={handleEnterOrFocus}
        onKeyDown={handleKeyDown}
        onMouseEnter={handleEnterOrFocus}
        onMouseLeave={() => setOpen(false)}
      >
        {children}
      </span>
      <FloatingPopover
        anchorRef={cellRef}
        className="trada-truncated-cell__popover"
        id={tooltipId}
        label="完整内容"
        open={open}
        placement="top-start"
        role="tooltip"
        width="auto"
        onClose={() => setOpen(false)}
      >
        <span className="trada-truncated-cell__content">{text ?? children}</span>
      </FloatingPopover>
    </>
  )
}

export type GridKeyAction =
  | { type: 'move'; rowDelta: number; colDelta: number }
  | { type: 'tab'; colDelta: 1 | -1 }
  | { type: 'enter'; rowDelta: 1 | -1 }
  | { type: 'start-edit'; mode: 'caret' | 'replace'; initialText?: string }
  | { type: 'cancel-edit' }
  | { type: 'fill-down' }
  | { type: 'none' }

export interface GridKeyContext {
  key: string
  keyCode?: number
  isComposing?: boolean
  shiftKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  editing: boolean
}

/** Pure keyboard navigation & editing protocol for dense spreadsheet/matrix grids. */
export function resolveGridKeyAction({
  key,
  keyCode,
  isComposing = false,
  shiftKey = false,
  ctrlKey = false,
  metaKey = false,
  altKey = false,
  editing,
}: GridKeyContext): GridKeyAction {
  if (isComposingEvent({ key, keyCode, isComposing })) {
    return { type: 'none' }
  }
  if (editing) {
    if (key === 'Escape') return { type: 'cancel-edit' }
    if (key === 'Tab') return { type: 'tab', colDelta: shiftKey ? -1 : 1 }
    if (key === 'Enter') return { type: 'enter', rowDelta: shiftKey ? -1 : 1 }
    return { type: 'none' }
  }

  if ((ctrlKey || metaKey) && !altKey && key.toLowerCase() === 'd') {
    return { type: 'fill-down' }
  }

  if (!ctrlKey && !metaKey && !altKey) {
    if (key === 'ArrowUp') return { type: 'move', rowDelta: -1, colDelta: 0 }
    if (key === 'ArrowDown') return { type: 'move', rowDelta: 1, colDelta: 0 }
    if (key === 'ArrowLeft') return { type: 'move', rowDelta: 0, colDelta: -1 }
    if (key === 'ArrowRight') return { type: 'move', rowDelta: 0, colDelta: 1 }
    if (key === 'Tab') return { type: 'tab', colDelta: shiftKey ? -1 : 1 }
    if (key === 'F2') return { type: 'start-edit', mode: 'caret' }
    if (key === 'Enter') {
      return shiftKey ? { type: 'enter', rowDelta: -1 } : { type: 'start-edit', mode: 'caret' }
    }
    if (key.length === 1) {
      return { type: 'start-edit', mode: 'replace', initialText: key }
    }
  }

  return { type: 'none' }
}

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
  | 'amount'
  | 'actions'
  | 'wide-actions'
  | 'content'
  | 'wide-content'

/** Readable minimum column widths (in rem) aligned with data-table.css column tokens. */
export const DATA_TABLE_COLUMN_WIDTHS_REM: Record<DataTableColumnWidth, number> = {
  identity: 10.5,
  status: 6.5,
  'compact-control': 4.5,
  date: 9.5,
  quantity: 7.5,
  amount: 8.5,
  actions: 10,
  'wide-actions': 14,
  content: 9,
  'wide-content': 14,
}

export interface DataTableColumnSpec {
  key: string
  width: DataTableColumnWidth
  /** Optional readable minimum width override for this column (px number or CSS length). */
  minWidth?: number | string
}

/** Sum each column's readable width so narrow screens scroll horizontally instead of crushing columns. */
export function computeDataTableMinWidth(columns: readonly DataTableColumnSpec[]): string {
  if (columns.length === 0) return '100%'
  let remTotal = 0
  let pxTotal = 0
  const customParts: string[] = []
  for (const column of columns) {
    if (typeof column.minWidth === 'number' && Number.isFinite(column.minWidth) && column.minWidth > 0) {
      pxTotal += column.minWidth
    } else if (typeof column.minWidth === 'string' && column.minWidth.trim()) {
      const trimmed = column.minWidth.trim()
      const remMatch = trimmed.match(/^(\d+(?:\.\d+)?)rem$/)
      const pxMatch = trimmed.match(/^(\d+(?:\.\d+)?)px$/)
      if (remMatch) remTotal += Number(remMatch[1])
      else if (pxMatch) pxTotal += Number(pxMatch[1])
      else customParts.push(trimmed)
    } else {
      remTotal += DATA_TABLE_COLUMN_WIDTHS_REM[column.width]
    }
  }
  const parts: string[] = []
  if (remTotal > 0) parts.push(`${Number(remTotal.toFixed(3))}rem`)
  if (pxTotal > 0) parts.push(`${Math.round(pxTotal)}px`)
  parts.push(...customParts)
  if (parts.length === 0) return '100%'
  return parts.length === 1 ? parts[0] : `calc(${parts.join(' + ')})`
}

export interface DataTableColumnGroupProps {
  columns: readonly DataTableColumnSpec[]
  /** Pin the first column during horizontal scroll on narrow screens and containers. */
  stickyFirstColumn?: boolean
  /** Override the computed readable minimum width on the parent table. */
  minWidth?: number | string
}

export function DataTableColumnGroup({
  columns,
  stickyFirstColumn = false,
  minWidth,
}: DataTableColumnGroupProps) {
  const colgroupRef = useRef<HTMLTableColElement | null>(null)
  const resolvedMinWidth = minWidth !== undefined
    ? (typeof minWidth === 'number' ? `${minWidth}px` : minWidth)
    : computeDataTableMinWidth(columns)

  useLayoutEffect(() => {
    const table = colgroupRef.current?.parentElement
    if (!table || table.tagName !== 'TABLE') return
    table.style.setProperty('--trada-data-table-auto-min-width', resolvedMinWidth)
    if (stickyFirstColumn) {
      table.dataset.stickyFirstCol = 'true'
    } else {
      delete table.dataset.stickyFirstCol
    }
    return () => {
      table.style.removeProperty('--trada-data-table-auto-min-width')
      if (stickyFirstColumn) delete table.dataset.stickyFirstCol
    }
  }, [resolvedMinWidth, stickyFirstColumn])

  return (
    <colgroup ref={colgroupRef}>
      {columns.map((column) => (
        <col
          key={column.key}
          className={`trada-data-table__column trada-data-table__column--${column.width}`}
          style={column.minWidth !== undefined
            ? { width: typeof column.minWidth === 'number' ? `${column.minWidth}px` : column.minWidth }
            : undefined}
        />
      ))}
    </colgroup>
  )
}

export {
  DataTable,
  MatrixTable,
  TableControlSummary,
  type DataTableProps,
  type MatrixTableProps,
  type TableControlSummaryProps,
} from './table/DataTable'
export {
  TableColumnSettings,
  type TableColumnSettingsColumn,
  type TableColumnSettingsProps,
} from './table/TableColumnSettings'
export {
  MAX_RESIZABLE_COLUMN_WIDTH,
  MIN_RESIZABLE_COLUMN_WIDTH,
  SEMANTIC_COLUMN_WIDTHS_PX,
  clampColumnWidth,
  computeAutoFitColumnWidth,
  computeHeaderMinColumnWidth,
  defaultTableColumnWidth,
  estimateTextWidthPx,
  type DataTableBulkAction,
  type DataTableBulkSelection,
  type DataTableColumn,
  type DataTableFrozenLayout,
  type DataTableHorizontalWindow,
  type DataTableRowClickMeta,
  type DataTableRowContextMenuConfig,
  type DataTableRowContextMenuItem,
  type DataTableRowGroupSegment,
  type DataTableRowPopupState,
  type DataTableRowProps,
  type DataTableVirtualRows,
  type TableColumnPreference,
  type TableColumnSettingsState,
  type TableFilterChip,
  type TableSortChip,
  type TableSortOrder,
  type TableSortStack,
  type TableSortState,
} from './table/tableModel'
export {
  TABLE_VIEW_FILTER_OPERATOR_LABELS,
  TABLE_VIEW_SCHEMA_VERSION,
  buildPresetViews,
  cloneTableViewConfig,
  countActiveTableFilters,
  createDefaultTableViewConfig,
  createLocalStorageTableViewAdapter,
  isTableViewConfigEqual,
  processTableRows,
  reconcileTableViewConfig,
  reconcileTableViewSnapshot,
  resolveTableViewProtection,
  tableViewConfigToColumnSettings,
  type DataTableViewMode,
  type DataTableViewProcessingMode,
  type LocalStorageTableViewAdapterOptions,
  type ProcessedTableRows,
  type ResolvedTableViewProtection,
  type TableViewConfig,
  type TableViewDefinition,
  type TableViewFilterCondition,
  type TableViewFilterOperator,
  type TableViewPersistenceAdapter,
  type TableViewPresetInput,
  type TableViewProtection,
  type TableViewSnapshot,
  type TableViewSyncState,
} from './table/tableViewModel'
export {
  TableViewProvider,
  useTableViewAdapter,
  useTableViewController,
  type TableViewController,
  type TableViewProviderProps,
  type UseTableViewControllerOptions,
} from './table/TableViewProvider'
export {
  TableHeaderQuickMenu,
  TableViewBar,
  TableViewControls,
  type TableHeaderQuickMenuProps,
  type TableViewBarProps,
  type TableViewControlsProps,
} from './table/TableViewControls'
