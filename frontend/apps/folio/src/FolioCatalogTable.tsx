import { ScrollArea } from '@trada/ui/scrollArea'
import { useMemo, type KeyboardEvent, type ReactNode } from 'react'
import {
  columnFilteringFeature, createFilteredRowModel, createSortedRowModel, rowSortingFeature, tableFeatures, useTable,
} from '@tanstack/react-table'
import { Eye, Pencil } from 'lucide-react'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { IconButton, TextAction } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { TableActions } from '@trada/ui/layout'
import { DataTableColumnGroup, TableEmptyState, TableToolbar } from '@trada/ui/table'
import type { Catalog, FolioRecord } from './api'
import {
  FOLIO_STATUS_FILTER_OPTIONS,
  compareLocaleStrings,
  folioTableColumns,
  locationStatusLabel,
  matchesSearchQuery,
  matchesStatusScope,
  parseStatusScope,
  sortIndicator,
  type FolioSort,
  type FolioStatusScope,
} from './folioTable'

const SKU_HEADERS: Record<string, string> = {
  code: '编号',
  product: '所属产品',
  name: '规格名称',
  net: '每包装净含量',
  pack: '包装单位',
  weight: '每包装净重',
  status: '资料状态',
  sync: '同步状态',
}

export function FolioTruncatedText({ value }: { value: string }) {
  return <span className="folio-truncate" title={value}>{value}</span>
}

type LocationRowEditor = {
  record: FolioRecord | null
  renderCell: (key: string) => ReactNode
  actions: ReactNode
}

export type FolioCatalogTableProps = {
  catalog: Catalog
  canEdit?: boolean
  previewEditEntry?: boolean
  previewEntryTitle?: string
  query: string
  onQueryChange: (value: string) => void
  statusScope: FolioStatusScope
  onStatusScopeChange: (scope: FolioStatusScope) => void
  onResetFilters: () => void
  sort: FolioSort | null
  onSort: (field: string) => void
  rows: FolioRecord[]
  emptyKind: 'none' | 'filtered' | null
  disabled: boolean
  onOpen: (record: FolioRecord) => void
  toolbarActions?: ReactNode
  locationEditor?: LocationRowEditor
  onEditCell?: (record: FolioRecord, field: string) => void
  renderCell: (record: FolioRecord, columnKey: string) => ReactNode
}

const locationFeatures = tableFeatures({
  columnFilteringFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
})

export function FolioLocationTable({ rows, sortValue, ...props }: Omit<FolioCatalogTableProps, 'emptyKind'> & {
  sortValue: (record: FolioRecord, field: string) => unknown
}) {
  const { catalog, query, sort, statusScope } = props
  const columns = useMemo(() => folioTableColumns(catalog)
    .filter(column => column.key !== 'actions')
    .map(({ key }) => ({
      id: key,
      accessorFn: (record: FolioRecord) => String(sortValue(record, key) ?? ''),
    })), [catalog, sortValue])
  const state = useMemo(() => ({
    columnFilters: [
      ...(query.trim() ? [{ id: catalog.nameField, value: query }] : []),
      ...(statusScope !== 'all' ? [{ id: '资料状态', value: statusScope }] : []),
    ],
    sorting: sort ? [{ id: sort.field, desc: sort.direction === 'desc' }] : [],
  }), [catalog.nameField, query, sort, statusScope])
  const table = useTable({
    features: locationFeatures, columns, data: rows, state,
    getRowId: record => record.id,
    defaultColumn: {
      sortFn: (left, right, field) => compareLocaleStrings(left.getValue(field), right.getValue(field)),
      filterFn: (row, field, value) => field === '资料状态'
        ? matchesStatusScope(row.original.fields, value, row.original.availability)
        : matchesSearchQuery(value, row.original.code, row.getValue(field), row.original.fields['简称']),
    },
  })
  const visible = table.getRowModel().rows.map(row => row.original)
  const edited = props.locationEditor?.record
  if (edited && !visible.some(row => row.id === edited.id)) visible.unshift(edited)
  return <FolioCatalogTable {...props} rows={visible} emptyKind={!rows.length ? 'none' : !visible.length ? 'filtered' : null} />
}

export function FolioCatalogTable({
  catalog,
  canEdit = true,
  previewEditEntry = false,
  previewEntryTitle,
  query,
  onQueryChange,
  statusScope,
  onStatusScopeChange,
  onResetFilters,
  sort,
  onSort,
  rows,
  emptyKind,
  disabled,
  onOpen,
  toolbarActions,
  locationEditor,
  onEditCell,
  renderCell,
}: FolioCatalogTableProps) {
  const columns = folioTableColumns(catalog)
  const dataColumns = columns.filter((column) => column.key !== 'actions')
  function headerLabel(key: string) {
    if (catalog.key === 'locations' && key === catalog.nameField) return '地点名称'
    if (catalog.key === 'locations' && key === 'sync') return '保存与同步'
    if (catalog.key === 'skus') return SKU_HEADERS[key] ?? key
    if (key === 'weight') return '每包装净重'
    if (key === 'code') return '编号'
    if (key === 'sync') return '同步状态'
    if (key === '往来角色') return '标签'
    return key
  }
  function activateRow(event: KeyboardEvent<HTMLTableRowElement>, record: FolioRecord) {
    if (disabled || event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
    event.preventDefault()
    onOpen(record)
  }

  function renderEditingRow(key: string) {
    return <tr key={key} className="folio-row-edit" aria-label="地点行编辑">
      {dataColumns.map(column => <td key={column.key}>{locationEditor?.renderCell(column.key)}</td>)}
      <td className="folio-row-edit__actions">{locationEditor?.actions}</td>
    </tr>
  }

  return (
    <>
      <TableToolbar actions={toolbarActions} label={`筛选${catalog.label}`} summary={`当前 ${rows.length} 条`} onReset={query || statusScope !== 'all' ? onResetFilters : undefined}>
        <ChoiceSelectControl
          label="资料状态"
          ariaLabel="筛选资料状态"
          allLabel="全部状态"
          sortOptions={false}
          selectedValues={statusScope === 'all' ? [] : [statusScope]}
          options={FOLIO_STATUS_FILTER_OPTIONS.map(option => ({
            value: option.value,
            label: catalog.key === 'locations' ? locationStatusLabel(option.label) ?? option.label : option.label,
          }))}
          onSelectedValuesChange={(values) => onStatusScopeChange(parseStatusScope(values))}
        />
        <SearchField clearable ariaLabel={`搜索${catalog.label}`} placeholder={catalog.key === 'locations' ? '搜索地点名称、集团或编号' : '搜索名称、简称或编号'} size="compact" value={query} onValueChange={onQueryChange} />
      </TableToolbar>
      <ScrollArea className="trada-table-scroll-area" viewportClassName={`table-viewport folio-table-wrap${locationEditor ? " folio-table-wrap--editing" : ""}`} >
        <table className={`folio-table${catalog.key === "locations" ? " folio-table--locations" : ""}`}>
          <DataTableColumnGroup columns={columns} />
          <thead>
            <tr>
              {dataColumns.map((column) => (
                <th key={column.key} aria-sort={sort?.field === column.key ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}>
                  <button className="folio-sort" type="button" onClick={() => onSort(column.key)}>
                    {headerLabel(column.key)}{sort?.field === column.key ? sortIndicator(sort.direction) : ''}
                  </button>
                </th>
              ))}
              <th aria-label="操作" />
            </tr>
          </thead>
          <tbody>
            {locationEditor && !locationEditor.record ? renderEditingRow("new-location") : null}
            {emptyKind && !locationEditor ? (
              <TableEmptyState
                colSpan={columns.length}
                title={emptyKind === 'none' ? '暂无资料。' : '没有匹配的资料。'}
                message={emptyKind === 'filtered' ? '请调整搜索或筛选后重试。' : `还没有${catalog.label}。`}
              />
            ) : rows.map((record) => locationEditor?.record?.id === record.id ? renderEditingRow(record.id) : (
              <tr className="folio-table__row" key={record.id} tabIndex={disabled ? -1 : 0} aria-disabled={disabled || undefined} onClick={() => { if (!disabled) onOpen(record) }} onKeyDown={(event) => activateRow(event, record)}>
                {dataColumns.map((column) => (
                  <td key={column.key}>{onEditCell && catalog.fields.some(field => field.name === column.key && !field.derived)
                    && !record.readonlyFields?.includes(column.key)
                    ? <button className="folio-cell-action" type="button" disabled={disabled || Boolean(locationEditor)}
                        aria-label={`编辑${headerLabel(column.key)} · ${record.code ?? String(record.fields[catalog.nameField])}`}
                        onClick={event => { event.stopPropagation(); onEditCell(record, column.key) }}>{renderCell(record, column.key)}</button>
                    : renderCell(record, column.key)}</td>
                ))}
                <td>
                  <TableActions>
                    {canEdit ? <TextAction disabled={disabled || Boolean(locationEditor)} onClick={(event) => { event.stopPropagation(); if (onEditCell) onEditCell(record, catalog.nameField); else onOpen(record) }} icon={<Pencil size={14} />}>编辑</TextAction> : !previewEditEntry ? <IconButton label="查看资料" disabled={disabled} onClick={(event) => { event.stopPropagation(); onOpen(record) }} icon={<Eye size={14} />} /> : null}
                    {onEditCell ? <IconButton label="查看资料" disabled={disabled || Boolean(locationEditor)} onClick={event => { event.stopPropagation(); onOpen(record) }} icon={<Eye size={14} />} /> : null}
                    {previewEditEntry ? <TextAction disabled title={previewEntryTitle} onClick={(event) => event.stopPropagation()} icon={<Pencil size={14} />}>编辑</TextAction> : null}
                  </TableActions>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollArea>
    </>
  )
}
