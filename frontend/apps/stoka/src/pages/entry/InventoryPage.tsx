import { lazy, Suspense, useMemo, useState } from 'react'
import { Download } from 'lucide-react'
import { EmptyState, LoadingState } from '@trada/ui/states'
import type { AppData, InventoryRow } from '../../types'
import { Button, DataTable, Page, PageActions, Panel, SearchField, TableFilterSelect, type DataTableColumn } from '../../components/Primitives'
import { displayDate, n, ton } from '../../utils/format'
import { TransitSchedulePanel } from './TransitSchedulePanel'

const DynamicInventoryPanel = lazy(() => import('../inventory/DynamicInventoryPanel').then((module) => ({ default: module.DynamicInventoryPanel })))

type InventoryDisplayRow = Pick<InventoryRow, 'id' | 'warehouse_name' | 'product_name' | 'on_hand_qty_ton' | 'available_qty_ton' | 'allocated_qty_ton' | 'frozen_qty_ton' | 'balance_date' | 'update_time'>

function csvCell(value: string) {
  return `"${value.replaceAll('"', '""')}"`
}

function downloadInventory(rows: InventoryDisplayRow[]) {
  const headings = ['仓库', 'SKU', '库存（吨）', '可用（吨）', '已分配（吨）', '冻结（吨）', '库存日期', '更新时间']
  const body = rows.map((row) => [row.warehouse_name, row.product_name, ton(row.on_hand_qty_ton), ton(row.available_qty_ton), ton(row.allocated_qty_ton), ton(row.frozen_qty_ton), displayDate(row.balance_date), row.update_time]
    .map(csvCell).join(',')).join('\n')
  const blob = new Blob([`\ufeff${headings.map(csvCell).join(',')}\n${body}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'stoka-feishu-inventory.csv'
  link.click()
  URL.revokeObjectURL(url)
}

export function InventoryPage({
  data,
  canReadInventory = true,
  canReadTransit = true,
  canReadDynamicInventory = false,
}: {
  data: AppData
  reload: () => Promise<void>
  canEdit?: boolean
  canReadInventory?: boolean
  canReadTransit?: boolean
  canUploadInventoryTransit?: boolean
  canReadDynamicInventory?: boolean
  planModel?: unknown
}) {
  const [query, setQuery] = useState('')
  const [warehouseIds, setWarehouseIds] = useState<string[]>([])
  const [productIds, setProductIds] = useState<string[]>([])
  const [showDynamic, setShowDynamic] = useState(false)
  const inventoryRows = useMemo(() => data.inventories.filter((row) => row.status !== 'inactive'), [data.inventories])
  const warehouseOptions = useMemo(() => [...new Map(inventoryRows.map((row) => [row.warehouse_id, row.warehouse_name])).entries()].map(([value, label]) => ({ value, label })), [inventoryRows])
  const productOptions = useMemo(() => [...new Map(inventoryRows.map((row) => [row.product_id, row.product_name])).entries()].map(([value, label]) => ({ value, label })), [inventoryRows])
  const visibleInventoryRows = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase('zh-CN')
    return inventoryRows.filter((row) => (!warehouseIds.length || warehouseIds.includes(row.warehouse_id))
      && (!productIds.length || productIds.includes(row.product_id))
      && (!keyword || [row.warehouse_name, row.product_name, row.balance_date].join(' ').toLocaleLowerCase('zh-CN').includes(keyword)))
  }, [inventoryRows, productIds, query, warehouseIds])
  const knownInventory = visibleInventoryRows.reduce((sum, row) => sum + n(row.on_hand_qty_ton), 0)
  const knownAvailable = visibleInventoryRows.reduce((sum, row) => sum + n(row.available_qty_ton), 0)
  const columns: Array<DataTableColumn<Record<string, unknown>>> = [
    { key: 'warehouse', title: '仓库', width: 'identity', filterActive: warehouseIds.length > 0, filterControl: <TableFilterSelect label="筛选仓库" value={warehouseIds} onChange={setWarehouseIds} options={warehouseOptions} allLabel="全部仓库" allowMultiSelect />, render: (raw) => String(raw.warehouse_name) },
    { key: 'product', title: 'SKU', width: 'identity', filterActive: productIds.length > 0, filterControl: <TableFilterSelect label="筛选 SKU" value={productIds} onChange={setProductIds} options={productOptions} allLabel="全部 SKU" allowMultiSelect />, render: (raw) => String(raw.product_name) },
    { key: 'onHand', title: '库存（吨）', width: 'quantity', footer: ton(knownInventory), render: (raw) => ton(raw.on_hand_qty_ton) },
    { key: 'available', title: '可用（吨）', width: 'quantity', footer: ton(knownAvailable), render: (raw) => ton(raw.available_qty_ton) },
    { key: 'allocated', title: '已分配（吨）', width: 'quantity', render: (raw) => ton(raw.allocated_qty_ton) },
    { key: 'frozen', title: '冻结（吨）', width: 'quantity', render: (raw) => ton(raw.frozen_qty_ton) },
    { key: 'balanceDate', title: '库存有效日期', width: 'date', render: (raw) => displayDate(raw.balance_date) },
    { key: 'updated', title: '更新时间', width: 'content', render: (raw) => String(raw.update_time) },
  ]

  return (
    <Page title="库存与在途">
      {canReadInventory ? <Panel title="当前库存" actions={<PageActions><SearchField ariaLabel="搜索库存" placeholder="搜索仓库 / SKU" size="compact" value={query} onValueChange={setQuery} /><Button icon={<Download size={15} />} disabled={!visibleInventoryRows.length} onClick={() => downloadInventory(visibleInventoryRows)}>导出 CSV</Button>{canReadDynamicInventory ? <Button onClick={() => setShowDynamic((current) => !current)}>{showDynamic ? '收起库存动态' : '查看库存动态'}</Button> : null}</PageActions>}>
        <DataTable ariaLabel="库存表" rows={visibleInventoryRows as unknown as Record<string, unknown>[]} columns={columns} empty="当前筛选下没有飞书库存。" />
      </Panel> : null}
      {canReadDynamicInventory && showDynamic ? <Suspense fallback={<LoadingState message="正在加载库存动态…" />}><DynamicInventoryPanel data={data} /></Suspense> : null}
      {canReadTransit ? <TransitSchedulePanel data={data} canRead /> : null}
      {!canReadInventory && !canReadTransit ? <EmptyState title="暂无库存与在途查看权限" /> : null}
    </Page>
  )
}
