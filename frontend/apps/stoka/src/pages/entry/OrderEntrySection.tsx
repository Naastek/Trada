import { useMemo, useState } from 'react'
import { Download } from 'lucide-react'
import type { AppData, User } from '../../types'
import { Button, DataTable, PageActions, Panel, SearchField, TableFilterSelect, type DataTableColumn } from '../../components/Primitives'
import { ORDER_TABLE_PANEL_ID, planRowsForCustomerScope } from '../../demandOrderWorkspace'
import { displayDate, kg, productName, productPackageUnit, ton, warehouseName } from '../../utils/format'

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
  link.download = 'stoka-feishu-orders.csv'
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
  }).sort((left, right) => right.date.localeCompare(left.date)), [customerId, data])
  const productOptions = useMemo(() => [...new Map(rows.map((row) => [row.productId, row.product])).entries()].map(([value, label]) => ({ value, label })), [rows])
  const visibleRows = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase('zh-CN')
    return rows.filter((row) => (!productIds.length || productIds.includes(row.productId))
      && (!keyword || [row.customer, row.warehouse, row.product, row.date].join(' ').toLocaleLowerCase('zh-CN').includes(keyword)))
  }, [productIds, query, rows])
  const columns: Array<DataTableColumn<Record<string, unknown>>> = [
    { key: 'date', title: '到货日期', width: 'date', render: (row) => String(row.date) },
    { key: 'customer', title: '客户', width: 'identity', render: (row) => String(row.customer) },
    { key: 'warehouse', title: '港口大仓', width: 'identity', render: (row) => String(row.warehouse) },
    { key: 'product', title: 'SKU', width: 'identity', filterActive: productIds.length > 0, filterControl: <TableFilterSelect label="筛选 SKU" value={productIds} onChange={setProductIds} options={productOptions} allLabel="全部 SKU" allowMultiSelect />, render: (row) => String(row.product) },
    { key: 'specification', title: '规格', width: 'quantity', render: (row) => String(row.specification) },
    { key: 'packageQuantity', title: '规格数量', width: 'quantity', render: (row) => String(row.packageQuantity) },
    { key: 'quantity', title: '订单量（吨）', width: 'quantity', render: (row) => String(row.quantity) },
  ]
  return (
    <div id={ORDER_TABLE_PANEL_ID}>
      <Panel title="客户订单记录" actions={<PageActions><SearchField ariaLabel="搜索客户订单" placeholder="搜索客户 / SKU / 港口大仓" size="compact" value={query} onValueChange={setQuery} /><Button icon={<Download size={15} />} disabled={!visibleRows.length} onClick={() => downloadOrders(visibleRows)}>导出 CSV</Button></PageActions>}>
        <DataTable ariaLabel="客户订单记录表" rows={visibleRows as unknown as Record<string, unknown>[]} columns={columns} empty="当前筛选下没有飞书订单。" />
      </Panel>
    </div>
  )
}
