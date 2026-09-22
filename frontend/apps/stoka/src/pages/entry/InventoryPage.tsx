import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { ChartNoAxesCombined, Download, Warehouse } from 'lucide-react'
import { EmptyState, LoadingState } from '@trada/ui/states'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import { replaceSearchParams } from '@trada/shared/navigationState'
import type { AppData, InventoryRow } from '../../types'
import { Button, DataTable, Page, PageActions, Panel, SearchField, TableFilterSelect, type DataTableColumn } from '../../components/Primitives'
import { displayDate, n, ton } from '../../utils/format'
import { TransitSchedulePanel } from './TransitSchedulePanel'
import { DEFAULT_PLAN_MODEL, type PlanModel } from '../../planModel'

const DynamicInventoryPanel = lazy(() => import('../inventory/DynamicInventoryPanel').then((module) => ({ default: module.DynamicInventoryPanel })))

type InventoryDisplayRow = Pick<InventoryRow, 'id' | 'warehouse_name' | 'product_name' | 'on_hand_qty_ton' | 'balance_date' | 'update_time' | 'folio_snapshot'>

function frozenWarehouse(row: Pick<InventoryRow, 'warehouse_name' | 'folio_snapshot'>) { return row.folio_snapshot ? row.folio_snapshot.warehouseName ?? '当时名称未记录' : row.warehouse_name }
function frozenProduct(row: Pick<InventoryRow, 'product_name' | 'folio_snapshot'>) { return row.folio_snapshot ? row.folio_snapshot.productName ?? '当时名称未记录' : row.product_name }

function csvCell(value: string) {
  return `"${value.replaceAll('"', '""')}"`
}

function downloadInventory(rows: InventoryDisplayRow[]) {
  const headings = ['仓库', 'SKU', '库存（吨）', '库存有效日期', '更新时间']
  const body = rows.map((row) => [frozenWarehouse(row), frozenProduct(row), ton(row.on_hand_qty_ton), displayDate(row.balance_date), row.update_time]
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
  canEditTransit = false,
  canReadInventory = true,
  canReadTransit = true,
  canReadDynamicInventory = false,
  planModel = DEFAULT_PLAN_MODEL,
}: {
  data: AppData
  reload: () => Promise<void>
  canEdit?: boolean
  canEditTransit?: boolean
  canReadInventory?: boolean
  canReadTransit?: boolean
  canUploadInventoryTransit?: boolean
  canReadDynamicInventory?: boolean
  planModel?: PlanModel
}) {
  const [query, setQuery] = useState('')
  const [warehouseIds, setWarehouseIds] = useState<string[]>([])
  const [productIds, setProductIds] = useState<string[]>([])
  const [requestedView, setRequestedView] = useState(() => new URLSearchParams(window.location.search).get('invView') ?? 'snapshot')
  const canForecast = canReadInventory && canReadDynamicInventory
  const tabs = [
    ...(canReadInventory || canReadTransit ? [{ value: 'snapshot', label: '库存与船期', icon: <Warehouse size={16} /> }] : []),
    ...(canForecast ? [{ value: 'dynamic', label: '库存预测', icon: <ChartNoAxesCombined size={16} /> }] : []),
  ]
  const activeView = tabs.some((tab) => tab.value === requestedView) ? requestedView : tabs[0]?.value
  useEffect(() => {
    const read = () => setRequestedView(new URLSearchParams(window.location.search).get('invView') ?? 'snapshot')
    window.addEventListener('popstate', read)
    return () => window.removeEventListener('popstate', read)
  }, [])
  useEffect(() => {
    replaceSearchParams({ invView: activeView ?? null })
    if (activeView && requestedView !== activeView) setRequestedView(activeView)
  }, [activeView, requestedView])
  const inventoryRows = useMemo(() => data.inventories.filter((row) => row.status !== 'inactive'), [data.inventories])
  const warehouseOptions = useMemo(() => [...new Map(inventoryRows.map((row) => [row.warehouse_id, frozenWarehouse(row)])).entries()].map(([value, label]) => ({ value, label })), [inventoryRows])
  const productOptions = useMemo(() => [...new Map(inventoryRows.map((row) => [row.product_id, frozenProduct(row)])).entries()].map(([value, label]) => ({ value, label })), [inventoryRows])
  const visibleInventoryRows = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase('zh-CN')
    return inventoryRows.filter((row) => (!warehouseIds.length || warehouseIds.includes(row.warehouse_id))
      && (!productIds.length || productIds.includes(row.product_id))
      && (!keyword || [frozenWarehouse(row), frozenProduct(row), row.balance_date].join(' ').toLocaleLowerCase('zh-CN').includes(keyword)))
  }, [inventoryRows, productIds, query, warehouseIds])
  const knownInventory = visibleInventoryRows.reduce((sum, row) => sum + n(row.on_hand_qty_ton), 0)
  const columns: Array<DataTableColumn<Record<string, unknown>>> = [
    { key: 'warehouse', title: '仓库', width: 'identity', filterActive: warehouseIds.length > 0, filterControl: <TableFilterSelect label="筛选仓库" value={warehouseIds} onChange={setWarehouseIds} options={warehouseOptions} allLabel="全部仓库" allowMultiSelect />, render: (raw) => frozenWarehouse(raw as InventoryRow) },
    { key: 'product', title: 'SKU', width: 'identity', filterActive: productIds.length > 0, filterControl: <TableFilterSelect label="筛选 SKU" value={productIds} onChange={setProductIds} options={productOptions} allLabel="全部 SKU" allowMultiSelect />, render: (raw) => frozenProduct(raw as InventoryRow) },
    { key: 'onHand', title: '库存（吨）', width: 'quantity', footer: ton(knownInventory), render: (raw) => ton(raw.on_hand_qty_ton) },
    { key: 'balanceDate', title: '库存有效日期', width: 'date', render: (raw) => displayDate(raw.balance_date) },
    { key: 'updated', title: '更新时间', width: 'content', render: (raw) => String(raw.update_time) },
  ]

  if (!activeView) return <Page title="库存与在途"><EmptyState title="暂无库存与在途查看权限" /></Page>

  return (
    <WorkspaceTabsPage title="库存与在途" label="库存视图" options={tabs} value={activeView} onChange={setRequestedView}>
      {activeView === 'dynamic' ? <Suspense fallback={<LoadingState message="正在加载库存预测…" />}><DynamicInventoryPanel data={data} planModel={planModel} /></Suspense> : <>
      {canReadInventory ? <Panel title="当前库存" actions={<PageActions><SearchField ariaLabel="搜索库存" placeholder="搜索仓库 / SKU" size="compact" value={query} onValueChange={setQuery} /><Button icon={<Download size={15} />} disabled={!visibleInventoryRows.length} onClick={() => downloadInventory(visibleInventoryRows)}>导出 CSV</Button></PageActions>}>
        <DataTable ariaLabel="库存表" rows={visibleInventoryRows as unknown as Record<string, unknown>[]} columns={columns} empty="当前筛选下没有飞书库存。" />
      </Panel> : null}
      {canReadTransit ? <TransitSchedulePanel data={data} canRead canEdit={canEditTransit} /> : null}
      </>}
    </WorkspaceTabsPage>
  )
}
