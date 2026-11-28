/* eslint-disable react-refresh/only-export-components */
import { ChoiceSelectControl, type ChoiceSelectOption } from '@trada/ui/choiceSelect'
import {
  DataTable,
  MatrixTable,
  TableColumnSettings,
  TableControlSummary,
  TableFilterDateRange as SharedTableFilterDateRange,
  TableFilterOptions,
  clampColumnWidth,
  defaultTableColumnWidth,
  type DataTableBulkAction,
  type DataTableBulkSelection,
  type DataTableColumn,
  type DataTableFrozenLayout,
  type DataTableHorizontalWindow,
  type DataTableProps,
  type DataTableRowClickMeta,
  type DataTableRowGroupSegment,
  type DataTableRowPopupState,
  type DataTableRowProps,
  type DataTableVirtualRows,
  type MatrixTableProps,
  type TableColumnPreference,
  type TableColumnSettingsColumn,
  type TableColumnSettingsProps,
  type TableColumnSettingsState,
  type TableControlSummaryProps,
  type TableFilterChip,
  type TableSortChip,
  type TableSortOrder,
  type TableSortStack,
  type TableSortState,
} from '@trada/ui/table'
import type {
  DateColumnFilter,
  NumberColumnFilter,
  NumberFilterOp,
} from '../tableColumnFilters'

export type TableSortDirection = TableSortOrder

export {
  DataTable,
  MatrixTable,
  TableColumnSettings,
  TableControlSummary,
  clampColumnWidth,
  defaultTableColumnWidth,
}

export type {
  DataTableBulkAction,
  DataTableBulkSelection,
  DataTableColumn,
  DataTableFrozenLayout,
  DataTableHorizontalWindow,
  DataTableProps,
  DataTableRowClickMeta,
  DataTableRowGroupSegment,
  DataTableRowPopupState,
  DataTableRowProps,
  DataTableVirtualRows,
  MatrixTableProps,
  TableColumnPreference,
  TableColumnSettingsColumn,
  TableColumnSettingsProps,
  TableColumnSettingsState,
  TableControlSummaryProps,
  TableFilterChip,
  TableSortChip,
  TableSortOrder,
  TableSortStack,
  TableSortState,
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

export function TableFilterSelect(props: TableFilterSelectProps) {
  return <TableFilterOptions {...props} />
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
  return (
    <SharedTableFilterDateRange
      allowEmpty
      fromLabel="筛选开始日期"
      toLabel="筛选结束日期"
      value={value}
      onChange={onChange}
    />
  )
}

export const TableSystem = {
  DataTable,
  MatrixTable,
  TableColumnSettings,
  TableControlSummary,
  TableFilterSelect,
  TableFilterNumber,
  TableFilterDateRange,
} as const
