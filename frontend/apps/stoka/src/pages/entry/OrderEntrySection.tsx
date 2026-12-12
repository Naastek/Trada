import { useMemo, useState } from 'react'
import {
  columnFilteringFeature, createFilteredRowModel, createSortedRowModel, filterFn_includesString,
  rowSortingFeature, tableFeatures, useTable, type ColumnDef,
} from '@tanstack/react-table'
import { Download } from 'lucide-react'
import type { AppData, User } from '../../types'
import { Button, DataTable, PageActions, Panel, SearchField, TableFilterSelect, type DataTableColumn } from '../../components/Primitives'
import { ORDER_TABLE_PANEL_ID, planRowsForCustomerScope } from '../../demandOrderWorkspace'
import { displayDate, kg, productName, productPackageUnit, ton, tonWithUnit, warehouseName } from '../../utils/format'

type OrderRow = {
  id: string
  customer: string
  warehouse: string
  product: string
  specification: string
  packageQuantity: string
  date: string
  quantity: string
  productId: string
}

const orderFeatures = tableFeatures({
  columnFilteringFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
})

const orderModelColumns: ColumnDef<typeof orderFeatures, OrderRow>[] = [
  { accessorKey: 'date', sortFn: (left, right) => left.original.date.localeCompare(right.original.date) },
  { accessorKey: 'productId', filterFn: (row, _field, ids: string[]) => ids.includes(row.original.productId) },
  {
    id: 'search',
    accessorFn: row => [row.customer, row.warehouse, row.product, row.date].join(' '),
    filterFn: filterFn_includesString,
  },
]

function csvCell(value: string) {
  const safeValue = /^[\s]*[=+@-]|^[\t\r\n]/.test(value) ? `'${value}` : value
  return `"${safeValue.replaceAll('"', '""')}"`
}

function downloadOrders(rows: OrderRow[]) {
  const headings = ['客户', '港口大仓', 'SKU', '规格', '规格数量', '到货日期', '订单量（吨）']
  const body = rows.map((row) => [row.customer, row.warehouse, row.product, row.specification, row.packageQuantity, row.date, row.quantity]
    .map(csvCell).join(',')).join('\n')
  const blob = new Blob([`\ufeff${headings.map(csvCell).join(',')}\n${body}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'stoka-customer-orders.csv'
  link.click()
  URL.revokeObjectURL(url)
}

export function OrderEntrySection({ data, customerId }: {
  data: AppData
  reload: () => Promise<void>
  user?: User
  customerId: string
  canEdit?: boolean
}) {
  const [query, setQuery] = useState('')
  const [productIds, setProductIds] = useState<string[]>([])
  const rows = useMemo(() => planRowsForCustomerScope(data.actualPickups, customerId).filter((order) => order.status === 'posted').map((order) => {
    const product = data.products.find((row) => row.id === order.productId)
    const weightKg = Number(product?.box_weight_kg)
    const hasWeight = Number.isFinite(weightKg) && weightKg > 0
    const packageUnit = productPackageUnit(product)
    const quantityTon = Number(order.qtyTon)
    const packageQuantity = quantityTon * 1000 / weightKg
    const hasQuantity = order.qtyTon != null && String(order.qtyTon).trim() !== ''
      && Number.isFinite(quantityTon) && quantityTon >= 0 && Number.isFinite(packageQuantity)
    return {
      id: order.id,
      customer: order.folioSnapshot ? order.folioSnapshot.customerName ?? '当时名称未记录' : data.customers.find((row) => row.id === order.customerId)?.customer_name ?? '客户待确认',
      warehouse: order.folioSnapshot ? order.folioSnapshot.warehouseName ?? '当时名称未记录' : warehouseName(data, order.warehouseId),
      product: order.folioSnapshot ? order.folioSnapshot.productName ?? '当时名称未记录' : productName(data, order.productId),
      productId: order.productId,
      specification: !product ? '待确认' : hasWeight ? `${kg(weightKg)} kg/${packageUnit}` : product.specification?.trim() || '待配置',
      packageQuantity: !product ? '待确认' : !hasWeight ? '待配置' : hasQuantity
        ? `${packageQuantity.toLocaleString('zh-CN', { maximumFractionDigits: 6 })} ${packageUnit}` : '待确认',
      date: order.arrivalDate ? displayDate(order.arrivalDate) : '待填写',
      quantity: ton(order.qtyTon),
    }
  }), [customerId, data])
  const productOptions = useMemo(() => {
    // In the newest-first list, the first occurrence sets the option's position
    // and the last supplies its snapshot label. Rank only the distinct SKUs.
    const comparePosition = (left: number, right: number) =>
      rows[right].date.localeCompare(rows[left].date) || left - right
    const positions = new Map<string, { first: number; last: number }>()
    rows.forEach((row, index) => {
      const position = positions.get(row.productId)
      if (!position) positions.set(row.productId, { first: index, last: index })
      else if (comparePosition(index, position.first) < 0) position.first = index
      else if (comparePosition(index, position.last) > 0) position.last = index
    })
    return [...positions.values()]
      .sort((left, right) => comparePosition(left.first, right.first))
      .map(({ last }) => ({ value: rows[last].productId, label: rows[last].product }))
  }, [rows])
  const columnFilters = useMemo(() => [
    ...(query.trim() ? [{ id: 'search', value: query.trim() }] : []),
    ...(productIds.length ? [{ id: 'productId', value: productIds }] : []),
  ], [productIds, query])
  const table = useTable({
    features: orderFeatures, columns: orderModelColumns, data: rows, getRowId: row => row.id,
    initialState: { sorting: [{ id: 'date', desc: true }] },
    state: { columnFilters },
  })
  const visibleRows = table.getRowModel().rows.map(row => row.original)
  const columns: Array<DataTableColumn<Record<string, unknown>>> = [
    { key: 'date', title: '到货日期', width: 'date', render: (row) => String(row.date) },
    { key: 'customer', title: '客户', width: 'identity', render: (row) => String(row.customer) },
    { key: 'warehouse', title: '港口大仓', width: 'identity', render: (row) => String(row.warehouse) },
    { key: 'product', title: 'SKU', width: 'identity', filterActive: productIds.length > 0, filterControl: <TableFilterSelect label="筛选 SKU" value={productIds} onChange={setProductIds} options={productOptions} allLabel="全部 SKU" allowMultiSelect />, render: (row) => String(row.product) },
    { key: 'specification', title: '规格', width: 'quantity', render: (row) => String(row.specification) },
    { key: 'packageQuantity', title: '规格数量', width: 'quantity', render: (row) => String(row.packageQuantity) },
    { key: 'quantity', title: '订单量（吨）', width: 'quantity', render: (row) => String(row.quantity) },
  ]
  const totalQuantityTon = useMemo(
    () => visibleRows.reduce((sum, row) => sum + (Number.isFinite(Number(row.quantity)) ? Number(row.quantity) : 0), 0),
    [visibleRows],
  )
  return (
    <div id={ORDER_TABLE_PANEL_ID}>
      <Panel title="客户订单记录" actions={<PageActions><span className="muted" role="status">{visibleRows.length ? `共 ${visibleRows.length} 笔，合计 ${tonWithUnit(totalQuantityTon)}` : '共 0 笔'}</span><SearchField ariaLabel="搜索客户订单" clearable placeholder="搜索客户 / SKU / 港口大仓" size="compact" value={query} onValueChange={setQuery} /><Button icon={<Download size={15} />} disabled={!visibleRows.length} onClick={() => downloadOrders(visibleRows)}>导出 CSV</Button></PageActions>}>
        <DataTable tableId="stoka.demands.orders" viewMode="full" resizable ariaLabel="客户订单记录表" rows={visibleRows} columns={columns} emptyTitle="当前筛选下没有客户订单。" />
      </Panel>
    </div>
  )
}
