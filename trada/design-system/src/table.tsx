import { useId, useRef, useState, type ReactNode, type Ref } from 'react'
import { ListFilter } from 'lucide-react'
import { Checkbox } from './checkbox'
import { ChoiceSelectMenu, type ChoiceSelectOption } from './choiceSelect'
import { FloatingPopover } from './floating'
import { DateInput } from './form'
import { SearchField } from './searchField'
import { EmptyState } from './states'
import { TextAction } from './controls'

/** Controlled filtering pattern: query, URL, row scope and reset semantics belong to the App. */
export function TableToolbar({ label = '筛选记录', children, summary, actions, onReset, className }: {
  label?: string
  children: ReactNode
  summary?: ReactNode
  actions?: ReactNode
  onReset?: () => void
  className?: string
}) {
  return <div aria-label={label} className={['trada-table-toolbar', className].filter(Boolean).join(' ')} role="group">
    <div className="trada-table-toolbar__controls">{children}</div>
    <div className="trada-table-toolbar__result"><span aria-live="polite" aria-atomic="true">{summary}</span>{onReset ? <TextAction onClick={onReset}>清除筛选</TextAction> : null}{actions}</div>
  </div>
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
        <ListFilter aria-hidden="true" size={14} strokeWidth={2.2} />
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
