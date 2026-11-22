import { ScrollArea } from '@trada/ui/scrollArea'
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import {
  columnFilteringFeature, createFilteredRowModel, createSortedRowModel, rowSortingFeature, tableFeatures, useTable,
} from '@tanstack/react-table'
import { Ellipsis, Eye, Pencil, Pin } from 'lucide-react'
import { Button as MenuButton, Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { IconButton, TextAction } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { TableActions } from '@trada/ui/layout'
import { DataTableColumnGroup, TableEmptyState, TableToolbar } from '@trada/ui/table'
import type { Catalog, FolioRecord } from './api'
import {
  FOLIO_STATUS_FILTER_OPTIONS,
  catalogColumnField,
  compareLocaleStrings,
  folioRecordStatus,
  folioTableColumns,
  matchesSearchQuery,
  matchesStatusScope,
  parseStatusScope,
  sortIndicator,
  usesDerivedNetWeight,
  type FolioSort,
  type FolioStatusScope,
} from './folioTable'

const CATALOG_DIMENSIONS: Record<string, string[]> = {
  groups: ['往来角色'],
  entities: ['主体用途', '往来角色', '所属集团'],
  products: ['品牌', '包装单位', '计量单位'],
  locations: ['所属集团', '所在地区'],
}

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

type CatalogRowEditor = {
  record: FolioRecord | null
  renderCell: (key: string) => ReactNode
  actions: ReactNode
}

export type FolioCatalogTableProps = {
  catalog: Catalog
  previewEditEntry?: boolean
  previewEntryTitle?: string
  query: string
  onQueryChange: (value: string) => void
  statusScope: FolioStatusScope
  onStatusScopeChange: (scope: FolioStatusScope) => void
  onResetFilters: () => void
  sort: FolioSort | null
  onSort: (field: string) => void
  filterSource?: FolioRecord[]
  linkedLabel?: (kind: string, id: string) => string
  scoped?: boolean
  rows: FolioRecord[]
  emptyKind: 'none' | 'filtered' | null
  disabled: boolean
  onOpen: (record: FolioRecord) => void
  toolbarActions?: ReactNode
  rowEditor?: CatalogRowEditor
  frozenColumns?: readonly string[]
  onToggleFrozen?: (key: string) => void
  onEditCell?: (record: FolioRecord, field?: string) => void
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
  return <FolioCatalogTable {...props} rows={visible} filterSource={props.filterSource ?? rows} emptyKind={!rows.length ? 'none' : !visible.length ? 'filtered' : null} />
}

export function FolioCatalogTable({
  catalog,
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
  filterSource = rows,
  linkedLabel,
  scoped = false,
  emptyKind,
  disabled,
  onOpen,
  toolbarActions,
  rowEditor,
  onEditCell,
  frozenColumns: frozen,
  onToggleFrozen,
  renderCell,
}: FolioCatalogTableProps) {
  const columns = useMemo(() => folioTableColumns(catalog), [catalog])
  const tableRef = useRef<HTMLTableElement>(null)
  const [sticky, setSticky] = useState<{ offsets: Record<string, number>; width: number }>({ offsets: {}, width: 0 })

  useLayoutEffect(() => {
    const header = tableRef.current?.tHead?.rows[0]
    const viewport = tableRef.current?.closest('.folio-table-wrap')
    const actions = header?.cells[columns.length - 1]
    if (!header || !viewport || !actions) return
    const measure = () => {
      const offsets: Record<string, number> = {}
      let width = 0
      // Keep a strip of the scrollable columns visible even with multiple frozen columns.
      const available = viewport.clientWidth - actions.getBoundingClientRect().width - 48
      columns.forEach(({ key }, index) => {
        if (!frozen?.includes(key)) return
        const cellWidth = header.cells[index].getBoundingClientRect().width
        if (width + cellWidth > available) return
        offsets[key] = width
        width += cellWidth
      })
      setSticky(current => current.width === width && Object.keys(current.offsets).length === Object.keys(offsets).length
        && Object.entries(offsets).every(([key, offset]) => current.offsets[key] === offset) ? current : { offsets, width })
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    Array.from(header.cells).forEach(cell => observer.observe(cell))
    return () => observer.disconnect()
  }, [columns, frozen])

  function frozenCell(key: string) {
    const offset = sticky.offsets[key]
    return offset === undefined ? {} : { className: 'folio-frozen-cell', style: { insetInlineStart: offset } }
  }

  const [filters, setFilters] = useState<Record<string, string[]>>({})
  const [groupBy, setGroupBy] = useState('')
  const edited = rowEditor?.record
  const dimensions = (CATALOG_DIMENSIONS[catalog.key] ?? []).flatMap(name =>
    catalog.fields.filter(field => field.name === name))
  function valuesFor(record: FolioRecord, name: string) {
    if (name === '资料状态') return [folioRecordStatus(record)]
    const value = record.fields[name]
    const values = (Array.isArray(value) ? value : [value]).filter(
      (entry): entry is string => typeof entry === 'string' && Boolean(entry.trim()))
    return values.length ? [...new Set(values)].sort() : ['']
  }
  function valueLabel(name: string, value: string) {
    if (!value) return '未填写'
    const target = dimensions.find(field => field.name === name)?.target
    return target ? linkedLabel?.(target, value) ?? '关联资料已失效' : value
  }
  const filterFields = dimensions.filter(field => catalog.key !== 'locations' || field.name !== '所属集团')
  const activeFilters = filterFields.filter(field => filters[field.name]?.length)
  const visibleRows = rows.filter(record => activeFilters.every(field =>
    valuesFor(record, field.name).some(value => filters[field.name].includes(value))))
  const detachedEditor = edited && !visibleRows.some(row => row.id === edited.id)
  const groups = new Map<string, { label: string; records: FolioRecord[] }>()
  if (groupBy) {
    for (const record of visibleRows) {
      const values = valuesFor(record, groupBy)
      const key = JSON.stringify(values)
      const group = groups.get(key) ?? {
        label: values.map(value => valueLabel(groupBy, value)).sort(compareLocaleStrings).join('、'),
        records: [],
      }
      group.records.push(record)
      groups.set(key, group)
    }
  }
  const visibleEmptyKind = emptyKind ?? (visibleRows.length ? null : 'filtered')
  const dataColumns = columns.filter((column) => column.key !== 'actions')
  function headerLabel(key: string) {
    if (catalog.key === 'locations' && key === catalog.nameField) return '地点名称'
    if (catalog.key === 'locations' && key === 'sync') return '保存与同步'
    if (catalog.key === 'skus') return SKU_HEADERS[key] ?? key
    if (key === '计量单位' && catalog.nameField === '产品全名') return '净含量单位'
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

  function editableField(record: FolioRecord, key: string) {
    const field = catalogColumnField(catalog, key)
    if (!field || field.derived || record.readonlyFields?.includes(field.name)) return
    if ((field.name === '每包装净重' || field.name === '净重单位') && usesDerivedNetWeight(catalog, record.fields['计量单位'])) return
    return field
  }

  function renderEditingRow(key: string) {
    return <tr key={key} className="folio-row-edit" aria-label={`${catalog.label}行编辑`}>
      {dataColumns.map(column => <td key={column.key} {...frozenCell(column.key)}>
        {edited && editableField(edited, column.key) ? <div className="folio-cell-size-reference" aria-hidden="true">{renderCell(edited, column.key)}</div> : null}
        {rowEditor?.renderCell(column.key)}
      </td>)}
      <td className="folio-actions-cell">{rowEditor?.actions}</td>
    </tr>
  }

  function renderRecord(record: FolioRecord) {
    if (edited?.id === record.id) return renderEditingRow(record.id)
    const fields = onEditCell ? dataColumns.flatMap(column => editableField(record, column.key) ?? []) : []
    const nameField = fields.find(field => field.name === catalog.nameField)
    const editField = nameField ?? fields[0]
    return <tr className="folio-table__row" key={record.id} tabIndex={disabled ? -1 : 0} aria-disabled={disabled || undefined} onClick={() => { if (!disabled) onOpen(record) }} onKeyDown={(event) => activateRow(event, record)}>
      {dataColumns.map(column => {
        const field = onEditCell && editableField(record, column.key)
        return <td key={column.key} {...frozenCell(column.key)}>{onEditCell && field
          ? <button className="folio-cell-action" type="button" disabled={disabled || Boolean(rowEditor)}
              aria-label={`编辑${headerLabel(column.key)} · ${record.code ?? String(record.fields[catalog.nameField])}`}
              onClick={event => { event.stopPropagation(); onEditCell(record, field.name) }}>{renderCell(record, column.key)}</button>
          : renderCell(record, column.key)}</td>
      })}
      <td className="folio-actions-cell">
        <TableActions>
          {onEditCell && editField ? <TextAction disabled={disabled || Boolean(rowEditor)} onClick={(event) => { event.stopPropagation(); onEditCell(record) }} icon={<Pencil size={14} />}>编辑</TextAction> : null}
          {!previewEditEntry ? <IconButton label="查看资料" disabled={disabled || Boolean(rowEditor)} onClick={(event) => { event.stopPropagation(); onOpen(record) }} icon={<Eye size={14} />} /> : null}
          {previewEditEntry ? <TextAction disabled title={previewEntryTitle} onClick={(event) => event.stopPropagation()} icon={<Pencil size={14} />}>编辑</TextAction> : null}
        </TableActions>
      </td>
    </tr>
  }

  return (
    <>
      <TableToolbar actions={toolbarActions} label={`筛选${catalog.label}`} summary={`当前 ${visibleRows.length} 条`}
        onReset={query || statusScope !== 'active' || scoped || activeFilters.length ? () => {
          setFilters({})
          onResetFilters()
        } : undefined}>
        <ChoiceSelectControl
          label="资料状态"
          ariaLabel="筛选资料状态"
          allLabel="全部状态"
          sortOptions={false}
          selectedValues={statusScope === 'all' ? [] : [statusScope]}
          options={[...FOLIO_STATUS_FILTER_OPTIONS]}
          onSelectedValuesChange={(values) => onStatusScopeChange(parseStatusScope(values))}
        />
        {filterFields.map(field => {
          const selectedValues = filters[field.name] ?? []
          const values = new Set([
            ...selectedValues, ...(field.options ?? []),
            ...filterSource.flatMap(record => valuesFor(record, field.name)),
          ])
          const options = [...values].map(value => ({
            value: `value:${value}`, label: valueLabel(field.name, value),
          }))
          return <ChoiceSelectControl key={field.name}
            label={headerLabel(field.name)} ariaLabel={`筛选${headerLabel(field.name)}`}
            allLabel={`全部${headerLabel(field.name)}`} allowMultiSelect
            selectedValues={selectedValues.map(value => `value:${value}`)} options={options}
            onSelectedValuesChange={values => setFilters(current => ({
              ...current, [field.name]: values.map(value => value.slice(6)),
            }))} />
        })}
        {catalog.key in CATALOG_DIMENSIONS ? <ChoiceSelectControl
          label="分组" ariaLabel="分组" allLabel="不分组" sortOptions={false}
          selectedValues={groupBy ? [groupBy] : []}
          options={[...dimensions.map(field => field.name), '资料状态'].map(value => ({
            value, label: `按${headerLabel(value)}分组`,
          }))}
          onSelectedValuesChange={values => setGroupBy(values[0] ?? '')}
        /> : null}
        <SearchField clearable ariaLabel={`搜索${catalog.label}`} placeholder={catalog.key === 'locations' ? '搜索地点名称、集团或编号' : '搜索名称、简称或编号'} size="compact" value={query} onValueChange={onQueryChange} />
      </TableToolbar>
      <ScrollArea className="trada-table-scroll-area" viewportClassName="table-viewport folio-table-wrap" viewportProps={{ style: { '--folio-frozen-width': `${sticky.width}px` } as CSSProperties }}>
        <table className="folio-table" ref={tableRef}>
          <DataTableColumnGroup columns={columns} />
          <thead>
            <tr>
              {dataColumns.map((column) => (
                <th key={column.key} {...frozenCell(column.key)} aria-sort={sort?.field === column.key ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}>
                  <div className="folio-column-heading">
                    <button className="folio-sort" type="button" onClick={() => onSort(column.key)}>
                      {headerLabel(column.key)}{sort?.field === column.key ? sortIndicator(sort.direction) : ''}
                    </button>
                    <MenuTrigger>
                      <MenuButton className="folio-column-menu-trigger" aria-label={`${headerLabel(column.key)}列操作`}>
                        {frozen?.includes(column.key) ? <Pin size={13} /> : <Ellipsis size={14} />}
                      </MenuButton>
                      <Popover className="folio-table-popover" placement="bottom end">
                        <Menu aria-label={`${headerLabel(column.key)}列操作`} onAction={() => onToggleFrozen?.(column.key)}>
                          <MenuItem id="freeze">{frozen?.includes(column.key) ? '解除冻结' : '冻结此列'}</MenuItem>
                        </Menu>
                        {frozen?.includes(column.key) && sticky.offsets[column.key] === undefined
                          ? <small>当前宽度不足，扩大窗口后恢复冻结</small> : null}
                      </Popover>
                    </MenuTrigger>
                  </div>
                </th>
              ))}
              <th className="folio-actions-cell" aria-label="操作" />
            </tr>
          </thead>
          <tbody>
            {[
              ...(rowEditor && !edited ? [renderEditingRow('new-record')] : []),
              ...(detachedEditor ? [
                <tr key="detached-editor" className="folio-draft-notice">
                  <td colSpan={columns.length}><span className="folio-group-heading" role="status">当前筛选外的草稿已置顶保留</span></td>
                </tr>,
                renderEditingRow(edited.id),
              ] : []),
              ...(groupBy ? [...groups].sort(([, left], [, right]) => compareLocaleStrings(left.label, right.label))
                .flatMap(([key, group]) => [
                  <tr key={`group:${key}`} className="folio-table__group">
                    <th colSpan={columns.length}><span className="folio-group-heading" title={group.label}>{group.label} · {group.records.length} 条</span></th>
                  </tr>,
                  ...group.records.map(renderRecord),
                ]) : visibleRows.map(renderRecord)),
            ]}
            {visibleEmptyKind && !rowEditor ? (
              <TableEmptyState
                colSpan={columns.length}
                title={visibleEmptyKind === 'none' && !activeFilters.length && !scoped ? '暂无资料。' : '没有匹配的资料。'}
                message={visibleEmptyKind === 'filtered' || activeFilters.length || scoped ? '请调整搜索或筛选后重试。' : `还没有${catalog.label}。`}
              />
            ) : null}
          </tbody>
        </table>
      </ScrollArea>
    </>
  )
}
