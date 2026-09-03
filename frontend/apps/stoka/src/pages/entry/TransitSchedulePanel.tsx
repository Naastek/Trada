import { useEffect, useMemo, useState } from 'react'
import type { AppData, ShipmentRow } from '../../types'
import { requestJson } from '../../api/client'
import { Button, DataTable, FormSummary, PageActions, Panel, SearchField, SelectField, type DataTableColumn } from '../../components/Primitives'
import { displayDate, n, ton } from '../../utils/format'

type ShipmentSnapshot = {
  id: string
  snapshot_date: string
  schedule_year: number
  template_name: string
  is_current: boolean
  line_count: number
  total_quantity_ton: string | number
}

function weekLabel(row: Pick<ShipmentRow, 'schedule_year' | 'schedule_week'>) {
  return `${row.schedule_year} 年第 ${row.schedule_week} 周`
}

export function TransitSchedulePanel({ data, canRead }: { data: AppData; canRead: boolean }) {
  const [snapshots, setSnapshots] = useState<ShipmentSnapshot[]>([])
  const [snapshotError, setSnapshotError] = useState('')
  const [search, setSearch] = useState('')
  const [productId, setProductId] = useState('')
  const [warehouseId, setWarehouseId] = useState('')
  const productOptions = useMemo(() => data.products.filter((product) => product.status === 'active').map((product) => ({ value: product.id, label: product.product_name })), [data.products])
  const warehouseOptions = useMemo(() => data.warehouses.filter((warehouse) => warehouse.status === 'active').map((warehouse) => ({ value: warehouse.id, label: warehouse.warehouse_name })), [data.warehouses])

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

  const rows = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('zh-Hans-CN')
    return [...data.shipments]
      .filter((row) => !productId || row.product_id === productId)
      .filter((row) => !warehouseId || row.target_warehouse_id === warehouseId)
      .filter((row) => !query || [row.product_name, row.warehouse_name, weekLabel(row), row.snapshot_date].some((value) => value.toLocaleLowerCase('zh-Hans-CN').includes(query)))
      .sort((left, right) => left.available_date.localeCompare(right.available_date) || left.product_name.localeCompare(right.product_name, 'zh-Hans-CN'))
  }, [data.shipments, productId, search, warehouseId])
  const totalQuantity = useMemo(() => rows.reduce((sum, row) => sum + n(row.quantity_ton), 0), [rows])
  const columns: DataTableColumn[] = [
    { key: 'product', title: '产品', width: 'identity', render: (row) => String(row.product_name) },
    { key: 'warehouse', title: '到港仓库', width: 'identity', render: (row) => String(row.warehouse_name) },
    { key: 'week', title: '到港周', width: 'content', render: (row) => weekLabel(row as unknown as ShipmentRow) },
    { key: 'available', title: '周日可入仓发货', width: 'content', render: (row) => displayDate(row.available_date) },
    { key: 'quantity', title: '到港量（吨）', width: 'quantity', render: (row) => ton(row.quantity_ton) },
    { key: 'snapshot', title: '快照日期', width: 'content', render: (row) => displayDate(row.snapshot_date) },
  ]

  if (!canRead) return null
  return (
    <Panel title="周度到港" hint="每周二更新。Sheet 名是产品，B 列为到港仓库，C 列同步库存；D 列起第 2 行为 ISO 周度到港量，周日可入仓发货。" actions={<PageActions>
      <SearchField ariaLabel="搜索产品、仓库、周数或快照日期" placeholder="搜索产品 / 仓库 / 周数" size="compact" value={search} onValueChange={setSearch} />
      <SelectField ariaLabel="产品筛选" label="产品筛选" value={productId} onChange={setProductId} options={productOptions} emptyLabel="全部产品" />
      <SelectField ariaLabel="仓库筛选" label="仓库筛选" value={warehouseId} onChange={setWarehouseId} options={warehouseOptions} emptyLabel="全部仓库" />
      <Button onClick={() => { setSearch(''); setProductId(''); setWarehouseId('') }}>清除筛选</Button>
    </PageActions>}>
      <DataTable columns={columns} empty="暂无周度到港数据。上传最新 Excel 后，这里会按到港周显示可发货量。" rows={rows as unknown as Record<string, unknown>[]} />
      <FormSummary tone="stats">当前显示 {rows.length} 条到港记录，合计 <strong>{ton(totalQuantity)} 吨</strong>；周日可入仓发货。{snapshots[0] ? ` 最近快照：${displayDate(snapshots[0].snapshot_date)}，${snapshots[0].line_count} 条，${ton(snapshots[0].total_quantity_ton)} 吨。` : null}</FormSummary>
      {snapshotError ? <FormSummary>{snapshotError}</FormSummary> : null}
    </Panel>
  )
}
