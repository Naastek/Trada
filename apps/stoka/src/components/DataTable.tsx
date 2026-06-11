import { useId, useState } from 'react'
import { ListFilter } from 'lucide-react'

export function DataTable({
  columns,
  rows,
  empty = '暂无数据',
  compact = true,
  controlMode,
  sort,
  onSort,
  controlSummary,
  rowClassName,
  onRowClick,
  ariaLabel,
}: {
  columns: Array<{
    key: string
    title: string
    render: (row: Record<string, unknown>) => React.ReactNode
    sortField?: string
    filterControl?: React.ReactNode
    filterActive?: boolean
  }>
  rows: Record<string, unknown>[]
  empty?: string
  compact?: boolean
  controlMode?: boolean
  sort?: { field: string; direction: 'asc' | 'desc' }
  onSort?: (field: string) => void
  controlSummary?: React.ReactNode
  rowClassName?: (row: Record<string, unknown>) => string | undefined
  onRowClick?: (row: Record<string, unknown>) => void
  ariaLabel?: string
}) {
  const tableId = useId()
  const [openFilterKey, setOpenFilterKey] = useState<string | null>(null)
  const tableControlsEnabled = controlMode ?? columns.some((column) => column.sortField || column.filterControl)

  return (
    <div className="table-shell">
      {tableControlsEnabled && controlSummary ? (
        <div className="table-control-bar">
          <div className="table-control-copy">
            {controlSummary}
          </div>
        </div>
      ) : null}
      <div className="table-wrap">
        <table aria-label={ariaLabel} className={compact ? 'data-table data-table--compact' : 'data-table'}>
          <thead>
            <tr>
              {columns.map((column) => {
                const filterMenuId = `${tableId}-${column.key}-filter-menu`
                const isFilterOpen = openFilterKey === column.key
                const filterButtonClassName = [
                  'table-filter-button',
                  column.filterActive ? 'table-filter-button--active' : undefined,
                  isFilterOpen ? 'table-filter-button--open' : undefined,
                ].filter(Boolean).join(' ')

                return (
                  <th key={column.key} className={tableControlsEnabled ? 'table-control-head' : undefined}>
                    {tableControlsEnabled ? (
                      <div className="table-header-control">
                        <div className="table-header-title-row">
                          {column.sortField ? (
                            <button className="table-header-title table-header-title--button" type="button" onClick={() => onSort?.(column.sortField as string)}>
                              <span>{column.title}</span>
                              {sort?.field === column.sortField ? <span className="sort-indicator">{sort.direction === 'asc' ? '↑' : '↓'}</span> : null}
                            </button>
                          ) : (
                            <span className="table-header-title">{column.title}</span>
                          )}
                          {column.filterControl ? (
                            <button
                              aria-controls={filterMenuId}
                              aria-expanded={isFilterOpen}
                              aria-label={`${column.title}筛选`}
                              className={filterButtonClassName}
                              type="button"
                              onClick={() => setOpenFilterKey((current) => (current === column.key ? null : column.key))}
                            >
                              <ListFilter size={14} strokeWidth={2.2} />
                            </button>
                          ) : (
                            <span className="table-filter-placeholder" aria-hidden="true" />
                          )}
                        </div>
                        {column.filterControl && isFilterOpen ? (
                          <div
                            aria-label={`${column.title}筛选选单`}
                            className={column.filterActive ? 'table-header-filter table-header-filter--active' : 'table-header-filter'}
                            id={filterMenuId}
                            role="group"
                          >
                            {column.filterControl}
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      column.title
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="empty-cell">{empty}</td>
              </tr>
            ) : (
              rows.map((row, index) => {
                const className = [rowClassName?.(row), onRowClick ? 'data-table-row--clickable' : undefined]
                  .filter(Boolean)
                  .join(' ') || undefined
                return (
                  <tr
                    key={String(row.id || row.key || index)}
                    className={className}
                    tabIndex={onRowClick ? 0 : undefined}
                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                    onKeyDown={onRowClick
                      ? (event) => {
                        if (event.target !== event.currentTarget) return
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          onRowClick(row)
                        }
                      }
                      : undefined}
                  >
                    {columns.map((column) => (
                      <td key={column.key}>{column.render(row)}</td>
                    ))}
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export function TableFilterSelect({
  label,
  value,
  onChange,
  options,
  allLabel = '全部',
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: Array<{ value: string; label: string }>
  allLabel?: string
}) {
  return (
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{allLabel}</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </select>
  )
}

export type TableFilterChip = {
  key: string
  label: string
  onClear: () => void
}

export function TableControlSummary({
  sortLabel,
  filters,
}: {
  sortLabel: string
  filters: TableFilterChip[]
}) {
  return (
    <div className="table-control-summary">
      <span className="table-state-chip table-state-chip--sort">排序：{sortLabel}</span>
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
