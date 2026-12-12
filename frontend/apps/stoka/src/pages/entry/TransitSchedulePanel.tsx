import { ShipmentDelayControl } from './ShipmentDelayControl'
import { useEffect, useMemo, useState } from 'react'
import type { AppData, ShipmentRow } from '../../types'
import { requestJson } from '../../api/client'
import {
  Button,
  ChoiceSelectControl,
  DataTable,
  FormSummary,
  PageActions,
  Panel,
  SearchField,
  TableControlSummary,
  TableFilterDateRange,
  TableFilterNumber,
  TableFilterSelect,
  type DataTableColumn,
  type TableFilterChip,
} from '../../components/Primitives'
import { displayDate, displayDateRange, n, ton, tonWithUnit } from '../../utils/format'
import {
  defaultTransitSorts,
  emptyTransitFilters,
  filterAndSortTransitRows,
  isTransitFilterActive,
  transitWeekKey,
  transitWeekLabel,
  type TransitSortField,
  type TransitTableSort,
} from '../../transitTable'
import {
  readTransitTableState,
  replaceInventoryTransitSearchParams,
  transitTableStateUpdates,
} from '../../inventoryTransitQuery'
import { createTableSortChips, moveTableSort, nextTableSort, removeTableSort, sameTableSortStack, tableSortLabelFromColumns } from '../../tableControls'
import { isDateFilterActive, isNumberFilterActive } from '../../tableColumnFilters'

type ShipmentSnapshot = {
  id: string
  snapshot_date: string
  snapshot_date_start?: string | null
  snapshot_date_end?: string | null
  source_count?: number
  schedule_year: number
  template_name: string
  is_current: boolean
  line_count: number
  total_quantity_ton: string | number
}

export function TransitSchedulePanel({ data, canRead, canEdit = false }: { data: AppData; canRead: boolean; canEdit?: boolean }) {
  const initialState = useMemo(() => readTransitTableState(), [])
  const [snapshots, setSnapshots] = useState<ShipmentSnapshot[]>([])
  const [snapshotError, setSnapshotError] = useState('')
  const [filters, setFilters] = useState(initialState.filters)
  const [sort, setSort] = useState<TransitTableSort[]>(initialState.sort)
  const productOptions = useMemo(() => {
    const byId = new Map(data.products.map((product) => [product.id, product.product_name]))
    const ids = [...new Set(data.shipments.map((row) => row.product_id))]
    return ids.map((id) => ({ value: id, label: byId.get(id) ?? id }))
  }, [data.products, data.shipments])
  const warehouseOptions = useMemo(() => {
    const byId = new Map(data.warehouses.map((warehouse) => [warehouse.id, warehouse.warehouse_name]))
    const ids = [...new Set(data.shipments.map((row) => row.target_warehouse_id))]
    return ids.map((id) => ({ value: id, label: byId.get(id) ?? id }))
  }, [data.shipments, data.warehouses])
  const weekOptions = useMemo(() => {
    const unique = new Map<string, string>()
    for (const row of data.shipments) {
      unique.set(transitWeekKey(row), transitWeekLabel(row))
    }
    return [...unique.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([value, label]) => ({ value, label }))
  }, [data.shipments])

  useEffect(() => {
    if (!canRead) return
    let active = true
    setSnapshotError('')
    requestJson<{ rows?: ShipmentSnapshot[] }>('/api/shipments/snapshots')
      .then((response) => { if (active) setSnapshots(Array.isArray(response.rows) ? response.rows : []) })
      .catch(() => {
        if (!active) return
        setSnapshots([])
        setSnapshotError('最近快照摘要暂不可用；周度到港记录仍可查看。')
      })
    return () => { active = false }
  }, [canRead, data.shipments])

  useEffect(() => {
    replaceInventoryTransitSearchParams(transitTableStateUpdates(filters, sort))
  }, [filters, sort])

  const rows = useMemo(
    () => filterAndSortTransitRows(data.shipments, { filters, sort }),
    [data.shipments, filters, sort],
  )
  const totalQuantity = useMemo(() => rows.reduce((sum, row) => sum + n(row.quantity_ton), 0), [rows])
  const currentSnapshot = snapshots.find((snapshot) => snapshot.is_current)
  const snapshotDateLabel = currentSnapshot
    ? currentSnapshot.snapshot_date_start && currentSnapshot.snapshot_date_end && currentSnapshot.snapshot_date_start === currentSnapshot.snapshot_date_end
      ? displayDate(currentSnapshot.snapshot_date_start)
      : displayDateRange(currentSnapshot.snapshot_date_start ?? currentSnapshot.snapshot_date, currentSnapshot.snapshot_date_end ?? currentSnapshot.snapshot_date)
    : null
  const dash = '—'
  const columns: Array<DataTableColumn<Record<string, unknown>>> = [
    {
      key: 'product',
      title: '产品',
      width: 'identity',
      sortField: 'product',
      filterActive: filters.productIds.length > 0,
      filterControl: (
        <TableFilterSelect
          label="筛选产品"
          value={filters.productIds}
          onChange={(productIds) => setFilters((current) => ({ ...current, productIds }))}
          options={productOptions}
          allLabel="全部产品"
          allowMultiSelect
        />
      ),
      footer: '合计',
      render: (row) => String(row.product_name),
    },
    {
      key: 'warehouse',
      title: '到港仓库',
      width: 'identity',
      sortField: 'warehouse',
      filterActive: filters.warehouseIds.length > 0,
      filterControl: (
        <TableFilterSelect
          label="筛选仓库"
          value={filters.warehouseIds}
          onChange={(warehouseIds) => setFilters((current) => ({ ...current, warehouseIds }))}
          options={warehouseOptions}
          allLabel="全部仓库"
          allowMultiSelect
        />
      ),
      footer: dash,
      render: (row) => String(row.warehouse_name),
    },
    {
      key: 'week',
      title: '到港周',
      width: 'content',
      sortField: 'week',
      filterActive: filters.weekKeys.length > 0,
      filterControl: (
        <TableFilterSelect
          label="筛选到港周"
          value={filters.weekKeys}
          onChange={(weekKeys) => setFilters((current) => ({ ...current, weekKeys }))}
          options={weekOptions}
          allLabel="全部周"
          allowMultiSelect
        />
      ),
      footer: dash,
      render: (row) => transitWeekLabel(row as unknown as ShipmentRow),
    },
    {
      key: 'available',
      title: '可入仓日期',
      width: 'content',
      sortField: 'available',
      filterActive: isDateFilterActive(filters.availableDate),
      filterControl: (
        <TableFilterDateRange
          value={filters.availableDate}
          onChange={(availableDate) => setFilters((current) => ({ ...current, availableDate }))}
        />
      ),
      footer: dash,
      render: (row) => displayDate(row.available_date),
    },
    {
      key: 'quantity',
      title: '到港量（吨）',
      width: 'quantity',
      sortField: 'quantity',
      filterActive: isNumberFilterActive(filters.quantity),
      filterControl: (
        <TableFilterNumber
          value={filters.quantity}
          onChange={(quantity) => setFilters((current) => ({ ...current, quantity }))}
        />
      ),
      footer: ton(totalQuantity),
      render: (row) => ton(row.quantity_ton),
    },
    {
      key: 'delay',
      title: '延迟天数',
      width: 'content',
      footer: dash,
      render: (raw) => {
        const row = raw as unknown as ShipmentRow
        return <ShipmentDelayControl key={`${row.id}:${row.delay_days ?? 0}`} row={row} canEdit={canEdit} />
      },
    },
    {
      key: 'snapshot',
      title: '快照日期',
      width: 'content',
      sortField: 'snapshot',
      filterActive: isDateFilterActive(filters.snapshotDate),
      filterControl: (
        <TableFilterDateRange
          value={filters.snapshotDate}
          onChange={(snapshotDate) => setFilters((current) => ({ ...current, snapshotDate }))}
        />
      ),
      footer: dash,
      render: (row) => displayDate(row.snapshot_date),
    },
  ]
  const activeFilters: TableFilterChip[] = [
    ...filters.productIds.map((productId) => ({
      key: `product:${productId}`,
      label: `产品：${productOptions.find((option) => option.value === productId)?.label ?? productId}`,
      onClear: () => setFilters((current) => ({ ...current, productIds: current.productIds.filter((id) => id !== productId) })),
    })),
    ...filters.warehouseIds.map((warehouseId) => ({
      key: `warehouse:${warehouseId}`,
      label: `仓库：${warehouseOptions.find((option) => option.value === warehouseId)?.label ?? warehouseId}`,
      onClear: () => setFilters((current) => ({ ...current, warehouseIds: current.warehouseIds.filter((id) => id !== warehouseId) })),
    })),
    ...filters.weekKeys.map((weekKey) => ({
      key: `week:${weekKey}`,
      label: `到港周：${weekOptions.find((option) => option.value === weekKey)?.label ?? weekKey}`,
      onClear: () => setFilters((current) => ({ ...current, weekKeys: current.weekKeys.filter((id) => id !== weekKey) })),
    })),
    filters.query.trim()
      ? { key: 'query', label: `搜索：${filters.query.trim()}`, onClear: () => setFilters((current) => ({ ...current, query: '' })) }
      : null,
    isNumberFilterActive(filters.quantity)
      ? { key: 'quantity', label: '到港量已筛选', onClear: () => setFilters((current) => ({ ...current, quantity: null })) }
      : null,
    isDateFilterActive(filters.availableDate)
      ? { key: 'available', label: '可入仓日期已筛选', onClear: () => setFilters((current) => ({ ...current, availableDate: null })) }
      : null,
    isDateFilterActive(filters.snapshotDate)
      ? { key: 'snapshot', label: '快照日期已筛选', onClear: () => setFilters((current) => ({ ...current, snapshotDate: null })) }
      : null,
  ].filter((filter): filter is TableFilterChip => Boolean(filter))
  const hasControls = isTransitFilterActive(filters) || !sameTableSortStack(sort, defaultTransitSorts)

  if (!canRead) return null
  return (
    <Panel
      title="周度到港"
      titleHint="默认于到港周周日可入仓发货，保存延迟后按调整日期计算。"
      actions={(
        <PageActions>
          <SearchField ariaLabel="搜索产品、仓库、周数或快照日期" placeholder="搜索产品 / 仓库 / 周数" size="compact" value={filters.query} onValueChange={(query) => setFilters((current) => ({ ...current, query }))} />
          <ChoiceSelectControl
            label="产品"
            ariaLabel="产品筛选"
            selectedValues={filters.productIds}
            onSelectedValuesChange={(productIds) => setFilters((current) => ({ ...current, productIds }))}
            options={productOptions}
            allLabel="全部产品"
            allowMultiSelect
          />
          <ChoiceSelectControl
            label="仓库"
            ariaLabel="仓库筛选"
            selectedValues={filters.warehouseIds}
            onSelectedValuesChange={(warehouseIds) => setFilters((current) => ({ ...current, warehouseIds }))}
            options={warehouseOptions}
            allLabel="全部仓库"
            allowMultiSelect
          />
          <Button
            disabled={!hasControls}
            onClick={() => {
              setFilters(emptyTransitFilters)
              setSort(defaultTransitSorts)
            }}
          >
            清除筛选
          </Button>
        </PageActions>
      )}
    >
      <DataTable
        tableId="stoka.shipments.transit_schedule"
        viewMode="full"
        resizable
        ariaLabel="周度到港表"
        columns={columns}
        emptyTitle="暂无周度到港数据。在上方库存与船期矩阵保存船期后，这里会按到港周显示可发货量与延迟调整。"
        rows={rows as unknown as Record<string, unknown>[]}
        sort={sort}
        onSort={(field) => setSort((current) => nextTableSort(current, field as TransitSortField))}
        controlSummary={(
          <TableControlSummary
            sortLabel={tableSortLabelFromColumns(sort, columns)}
            sortChips={createTableSortChips(sort, columns, (field) => setSort((current) => removeTableSort(current, field)))}
            onSortReorder={(fromIndex, toIndex) => setSort((current) => moveTableSort(current, fromIndex, toIndex))}
            filters={activeFilters}
          />
        )}
      />
      <FormSummary tone="stats">
        当前筛选 {rows.length} 条到港记录。{currentSnapshot ? `当前快照：${snapshotDateLabel}，${currentSnapshot.line_count} 条，${tonWithUnit(currentSnapshot.total_quantity_ton)}。` : null}
      </FormSummary>
      {snapshotError ? <FormSummary>{snapshotError}</FormSummary> : null}
    </Panel>
  )
}
