import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Check, Edit3, History, Minus, Save, X } from 'lucide-react'
import { ActualPickupRow, AppData, Product, User } from '../../types'
import { patchJson, requestJson } from '../../api/client'
import { activeWarehouses, customerProducts, displayDate, kg, n, productName, productPackageUnit, ton, warehouseName } from '../../utils/format'
import {
  Button,
  Checkbox,
  CheckboxField,
  ChoiceSelectControl,
  DataTable,
  DateInput,
  Field,
  FormActions,
  FormGrid,
  FormSummary,
  IconButton,
  Message,
  Modal,
  PageActions,
  Panel,
  RowActions,
  SearchField,
  TableControlSummary,
  TableFilterDateRange,
  TableFilterNumber,
  TableFilterSelect,
  type DataTableColumn,
  type TableFilterChip,
} from '../../components/Primitives'
import { Badge } from '../../components/Badge'
import { PermissionGate } from '@trada/ui/states'
import { OperationHistoryDialog, type OperationHistoryTarget } from '../../components/OperationHistoryDialog'
import { hasStokaPermission } from '../../navigation'
import { parseNumeric12Scale3Text, parseOptionalPositiveInt32Text } from '../../businessInputValidation'
import { pruneSelection, toggleAllSelection, toggleSelection } from '../../demandBulkSelection'
import { bulkOrderProductOptions, ORDER_TABLE_PANEL_ID, planRowsForCustomerScope, prioritizeCustomerRows } from '../../demandOrderWorkspace'
import {
  defaultOrderTableSorts,
  emptyOrderTableFilters,
  filterAndSortOrderRows,
  isOrderTableFilterActive,
  numericOrderTotals,
  orderCoverageSummary,
  orderRowCoverage,
  orderRowStatus,
  orderTableStateUpdates,
  readOrderTableState,
  replaceOrderTableSearchParams,
  type OrderTableFilters,
  type OrderTableRow,
  type OrderTableSort,
  type OrderTableSortField,
} from '../../orderTableControls'
import { isDateFilterActive, isNumberFilterActive } from '../../tableColumnFilters'
import { createTableSortChips, moveTableSort, nextTableSort, removeTableSort, sameTableSortStack, tableSortLabelFromColumns } from '../../tableControls'

type OrderEditForm = {
  warehouseId: string
  productId: string
  outboundDate: string
  qtyTon: string
  boxQty: string
  remark: string
}

type EditableOrder = {
  id: string
  customerId: string
  form: OrderEditForm
}

type BulkOrderEditForm = {
  warehouseId: string
  productId: string
  outboundDate: string
  qtyTon: string
  boxQty: string
  updateRemark: boolean
  remark: string
}

function productOptionLabel(product: Product) {
  return `${product.product_name} / ${product.specification} / ${Number(product.box_weight_kg) > 0 ? `${kg(product.box_weight_kg)}kg/${productPackageUnit(product)}` : '重量换算待配置'}`
}

function orderStatusLabel(row: ActualPickupRow) {
  switch (orderRowStatus(row)) {
    case 'posted': return '有效'
    case 'cancelled': return '已取消'
    case 'expired': return '已过期'
    default: return row.status
  }
}

function orderCoverageLabel(row: ActualPickupRow) {
  switch (orderRowCoverage(row)) {
    case 'risk': return '覆盖风险'
    case 'covered': return '覆盖正常'
    case 'unknown': return '覆盖待确认'
    default: return '无需覆盖'
  }
}

function orderStatusLabelFromValue(status: string) {
  return ({ posted: '有效', cancelled: '已取消', expired: '已过期' } as Record<string, string>)[status] ?? status
}

function orderCoverageLabelFromValue(coverage: string) {
  return ({ risk: '覆盖风险', covered: '覆盖正常', unknown: '覆盖待确认', not_applicable: '无需覆盖' } as Record<string, string>)[coverage] ?? coverage
}

function numericFooterLabel(total: number, missingCount: number, format: (value: number) => string) {
  if (!missingCount) return format(total)
  return total ? `已知 ${format(total)}；待确认 ${missingCount} 条` : `待确认 ${missingCount} 条`
}

function isMissingNumericValue(value: unknown) {
  return value === null || value === undefined || value === '' || !Number.isFinite(Number(value))
}

function coverageFooterLabel(summary: ReturnType<typeof orderCoverageSummary>) {
  const knownRisk = summary.riskGroupCount ? `已知风险组 ${summary.riskGroupCount} 个 / 缺 ${ton(summary.shortageQtyTon)}` : ''
  if (summary.unknownOrderCount) return knownRisk ? `待确认 ${summary.unknownOrderCount} 条；${knownRisk}` : `待确认 ${summary.unknownOrderCount} 条`
  return knownRisk || '无风险组'
}

function OrderCoverageChip({ row }: { row: OrderTableRow }) {
  if (orderRowCoverage(row) === 'not_applicable') return <span className="order-coverage-chip order-coverage-chip--na"><Minus size={13} aria-hidden="true" />无需覆盖</span>
  if (orderRowCoverage(row) === 'unknown') return <span className="order-coverage-chip order-coverage-chip--na" title="当前订单尚无可用覆盖计算结果，不能按覆盖正常处理。"><AlertTriangle size={13} aria-hidden="true" />覆盖待确认</span>
  if (orderRowCoverage(row) === 'risk') {
    return (
      <span className="order-coverage-chip order-coverage-chip--low" title="同客户、港口大仓、SKU、出货日期的合计缺口；不是本订单单独缺口。请确认调货或补充到货安排。">
        <AlertTriangle size={13} aria-hidden="true" />
        同组缺 {Number(row.coverageShortageQtyTon ?? 0).toLocaleString('zh-CN')} 吨
      </span>
    )
  }
  return <span className="order-coverage-chip order-coverage-chip--ok"><Check size={13} aria-hidden="true" />覆盖正常</span>
}

export function OrderEntrySection({
  data,
  reload,
  user,
  customerId,
  canEdit = true,
}: {
  data: AppData
  reload: () => Promise<void>
  user?: User
  customerId: string
  canEdit?: boolean
}) {
  const warehouseOptions = useMemo(() => activeWarehouses(data), [data])
  const initialTableState = useMemo(() => readOrderTableState(), [])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [editingOrder, setEditingOrder] = useState<EditableOrder | null>(null)
  const [filters, setFilters] = useState<OrderTableFilters>(initialTableState.filters)
  const [sort, setSort] = useState<OrderTableSort[]>(initialTableState.sort)
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([])
  const [orderBatchMode, setOrderBatchMode] = useState(false)
  const [bulkEditingOrders, setBulkEditingOrders] = useState(false)
  const [bulkOrderEditForm, setBulkOrderEditForm] = useState<BulkOrderEditForm>({
    warehouseId: '', productId: '', outboundDate: '', qtyTon: '', boxQty: '', updateRemark: false, remark: '',
  })
  const [historyTarget, setHistoryTarget] = useState<OperationHistoryTarget | null>(null)
  const canReadOperationHistory = user
    ? hasStokaPermission(user, 'system.operation_logs.read', ['admin', 'planner'])
    : false
  const rows = useMemo(
    () => prioritizeCustomerRows(planRowsForCustomerScope(data.actualPickups, customerId).slice()
      .sort((left, right) => `${right.outboundDate}${right.createdAt}`.localeCompare(`${left.outboundDate}${left.createdAt}`)), user),
    [customerId, data.actualPickups, user],
  )
  const customerById = useMemo(() => new Map(data.customers.map((customer) => [customer.id, customer.customer_name])), [data.customers])
  const warehouseById = useMemo(() => new Map(data.warehouses.map((warehouse) => [warehouse.id, warehouse.warehouse_name])), [data.warehouses])
  const productById = useMemo(() => new Map(data.products.map((product) => [product.id, product.product_name])), [data.products])
  const orderRows = useMemo<OrderTableRow[]>(() => rows.map((row) => ({
    ...row,
    customerName: customerById.get(row.customerId) ?? row.customerId,
    warehouseName: warehouseById.get(row.warehouseId) ?? row.warehouseId,
    productName: productById.get(row.productId) ?? row.productId,
    statusLabel: orderStatusLabel(row),
    coverageLabel: orderCoverageLabel(row),
  })), [customerById, productById, rows, warehouseById])
  const tableRows = useMemo(
    () => filterAndSortOrderRows(orderRows, { filters, sort }),
    [filters, orderRows, sort],
  )
  const visibleOrderIds = useMemo(() => tableRows.map((row) => row.id), [tableRows])
  const visibleOrderIdSet = useMemo(() => new Set(visibleOrderIds), [visibleOrderIds])
  const selectedOrderIdSet = useMemo(() => new Set(selectedOrderIds), [selectedOrderIds])
  const selectedVisibleOrderIds = useMemo(() => selectedOrderIds.filter((id) => visibleOrderIdSet.has(id)), [selectedOrderIds, visibleOrderIdSet])
  const selectedOrders = useMemo(() => {
    const orderById = new Map(orderRows.map((order) => [order.id, order]))
    return selectedVisibleOrderIds.flatMap((id) => {
      const order = orderById.get(id)
      return order ? [order] : []
    })
  }, [orderRows, selectedVisibleOrderIds])
  const bulkProducts = useMemo(
    () => bulkOrderProductOptions(data, selectedOrders),
    [data, selectedOrders],
  )
  const allVisibleSelected = visibleOrderIds.length > 0 && selectedVisibleOrderIds.length === visibleOrderIds.length
  const visibleOrderTotals = useMemo(() => numericOrderTotals(tableRows), [tableRows])
  const visibleCoverage = useMemo(() => orderCoverageSummary(tableRows), [tableRows])
  const canSaveEdit = editingOrder ? canSubmitForm(editingOrder.customerId, editingOrder.form) : false
  const customerFilterOptions = useMemo(() => {
    const ids = new Set(rows.map((row) => row.customerId))
    return data.customers.filter((customer) => ids.has(customer.id)).map((customer) => ({ value: customer.id, label: customer.customer_name }))
  }, [data.customers, rows])
  const warehouseFilterOptions = useMemo(() => {
    const ids = new Set(rows.map((row) => row.warehouseId))
    return data.warehouses.filter((warehouse) => ids.has(warehouse.id)).map((warehouse) => ({ value: warehouse.id, label: warehouse.warehouse_name }))
  }, [data.warehouses, rows])
  const productFilterOptions = useMemo(() => {
    const ids = new Set(rows.map((row) => row.productId))
    return data.products.filter((product) => ids.has(product.id)).map((product) => ({ value: product.id, label: product.product_name }))
  }, [data.products, rows])
  const activeFilters = [
    filters.query.trim()
      ? { key: 'query', label: `搜索：${filters.query.trim()}`, onClear: () => updateOrderFilters((current) => ({ ...current, query: '' })) }
      : null,
    ...filters.warehouseIds.map((warehouseId) => ({
      key: `warehouse:${warehouseId}`,
      label: `仓库：${warehouseById.get(warehouseId) ?? warehouseId}`,
      onClear: () => updateOrderFilters((current) => ({ ...current, warehouseIds: current.warehouseIds.filter((id) => id !== warehouseId) })),
    })),
    ...filters.customerIds.map((customerId) => ({
      key: `customer:${customerId}`,
      label: `客户：${customerById.get(customerId) ?? customerId}`,
      onClear: () => updateOrderFilters((current) => ({ ...current, customerIds: current.customerIds.filter((id) => id !== customerId) })),
    })),
    ...filters.productIds.map((productId) => ({
      key: `product:${productId}`,
      label: `SKU：${productById.get(productId) ?? productId}`,
      onClear: () => updateOrderFilters((current) => ({ ...current, productIds: current.productIds.filter((id) => id !== productId) })),
    })),
    ...filters.statuses.map((status) => ({
      key: `status:${status}`,
      label: `订单状态：${orderStatusLabelFromValue(status)}`,
      onClear: () => updateOrderFilters((current) => ({ ...current, statuses: current.statuses.filter((value) => value !== status) })),
    })),
    ...filters.coverage.map((coverage) => ({
      key: `coverage:${coverage}`,
      label: `订单覆盖：${orderCoverageLabelFromValue(coverage)}`,
      onClear: () => updateOrderFilters((current) => ({ ...current, coverage: current.coverage.filter((value) => value !== coverage) })),
    })),
    isDateFilterActive(filters.outboundDate)
      ? { key: 'outboundDate', label: '出货日期已筛选', onClear: () => updateOrderFilters((current) => ({ ...current, outboundDate: null })) }
      : null,
    isNumberFilterActive(filters.qtyTon)
      ? { key: 'qtyTon', label: '订单吨数已筛选', onClear: () => updateOrderFilters((current) => ({ ...current, qtyTon: null })) }
      : null,
    isNumberFilterActive(filters.boxQty)
      ? { key: 'boxQty', label: '整包装数已筛选', onClear: () => updateOrderFilters((current) => ({ ...current, boxQty: null })) }
      : null,
  ].filter((filter): filter is TableFilterChip => Boolean(filter))
  const hasTableControls = isOrderTableFilterActive(filters) || !sameTableSortStack(sort, defaultOrderTableSorts)
  useEffect(() => {
    setEditingOrder(null)
    setSelectedOrderIds([])
    setOrderBatchMode(false)
    setBulkEditingOrders(false)
  }, [customerId])

  useEffect(() => {
    setSelectedOrderIds((current) => {
      const next = pruneSelection(current, visibleOrderIds)
      return next.length === current.length ? current : next
    })
  }, [visibleOrderIds])

  useEffect(() => {
    const customerIds = filters.customerIds.filter((id) => customerFilterOptions.some((option) => option.value === id))
    const warehouseIds = filters.warehouseIds.filter((id) => warehouseFilterOptions.some((option) => option.value === id))
    const productIds = filters.productIds.filter((id) => productFilterOptions.some((option) => option.value === id))
    if (customerIds.length === filters.customerIds.length && warehouseIds.length === filters.warehouseIds.length && productIds.length === filters.productIds.length) return
    setFilters((current) => ({ ...current, customerIds, warehouseIds, productIds }))
  }, [filters.customerIds, filters.productIds, filters.warehouseIds, customerFilterOptions, productFilterOptions, warehouseFilterOptions])

  useEffect(() => {
    replaceOrderTableSearchParams(orderTableStateUpdates(filters, sort))
  }, [filters, sort])

  useEffect(() => {
    const restoreTableState = () => {
      if (editingOrder) return
      const restored = readOrderTableState()
      setFilters(restored.filters)
      setSort(restored.sort)
    }
    window.addEventListener('popstate', restoreTableState)
    return () => window.removeEventListener('popstate', restoreTableState)
  }, [editingOrder])

  useEffect(() => {
    if (!bulkEditingOrders || selectedVisibleOrderIds.length > 0) return
    setBulkEditingOrders(false)
    setMessage('所选订单已在同步后消失，未应用批量修改')
  }, [bulkEditingOrders, selectedVisibleOrderIds])

  function updateOrderFilters(next: OrderTableFilters | ((current: OrderTableFilters) => OrderTableFilters)) {
    if (editingOrder) {
      setMessage('请先保存或取消当前订单编辑，再调整筛选条件')
      return
    }
    setFilters(next)
  }

  function updateOrderSort(next: OrderTableSort[] | ((current: OrderTableSort[]) => OrderTableSort[])) {
    if (editingOrder) {
      setMessage('请先保存或取消当前订单编辑，再调整排序')
      return
    }
    setSort(next)
  }

  function payload(value: OrderEditForm, selectedCustomerId = customerId) {
    const { boxQty, ...rest } = value
    const parsedQty = parseNumeric12Scale3Text(value.qtyTon, '订单吨数', false)
    if (!parsedQty.ok) throw new Error(parsedQty.message)
    const parsedBoxes = parseOptionalPositiveInt32Text(boxQty, '订单箱数')
    if (!parsedBoxes.ok) throw new Error(parsedBoxes.message)
    return {
      customerId: selectedCustomerId,
      ...rest,
      qtyTon: parsedQty.value,
      ...(parsedBoxes.value === null ? {} : { boxQty: parsedBoxes.value }),
    }
  }

  function canSubmitForm(selectedCustomerId: string, value: OrderEditForm) {
    return Boolean(selectedCustomerId && value.warehouseId && value.productId && value.outboundDate && n(value.qtyTon) > 0)
  }

  async function saveEdit() {
    if (!editingOrder) return
    setMessage('')
    setBusy(true)
    try {
      await patchJson(`/api/customer-orders/${editingOrder.id}`, payload(editingOrder.form, editingOrder.customerId))
      await reload()
      setEditingOrder(null)
      setMessage('客户订单已更新')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  function updateEditForm(patch: Partial<OrderEditForm>) {
    setEditingOrder((prev) => prev ? { ...prev, form: { ...prev.form, ...patch } } : prev)
  }

  function startBulkEditOrders() {
    if (!selectedVisibleOrderIds.length) return
    setBulkOrderEditForm({ warehouseId: '', productId: '', outboundDate: '', qtyTon: '', boxQty: '', updateRemark: false, remark: '' })
    setBulkEditingOrders(true)
  }

  async function saveBulkOrderEdit(event: React.FormEvent) {
    event.preventDefault()
    if (!selectedVisibleOrderIds.length) return
    const patch: Record<string, string | number | null> = {}
    if (bulkOrderEditForm.warehouseId) patch.warehouseId = bulkOrderEditForm.warehouseId
    if (bulkOrderEditForm.productId) patch.productId = bulkOrderEditForm.productId
    if (bulkOrderEditForm.outboundDate) patch.outboundDate = bulkOrderEditForm.outboundDate
    if (bulkOrderEditForm.qtyTon) {
      const parsedQty = parseNumeric12Scale3Text(bulkOrderEditForm.qtyTon, '订单吨数', false)
      if (!parsedQty.ok) {
        setMessage(parsedQty.message)
        return
      }
      patch.qtyTon = parsedQty.value
    }
    if (bulkOrderEditForm.boxQty) {
      const parsedBoxes = parseOptionalPositiveInt32Text(bulkOrderEditForm.boxQty, '订单箱数')
      if (!parsedBoxes.ok || parsedBoxes.value === null) {
        setMessage(parsedBoxes.ok ? '订单箱数必须为正整数' : parsedBoxes.message)
        return
      }
      patch.boxQty = parsedBoxes.value
    }
    if (bulkOrderEditForm.updateRemark) patch.remark = bulkOrderEditForm.remark
    if (!Object.keys(patch).length) {
      setMessage('请至少选择一项需要修改的订单字段')
      return
    }
    setMessage('')
    setBusy(true)
    try {
      await requestJson('/api/customer-orders/bulk-update', {
        method: 'POST',
        body: JSON.stringify({ ids: selectedVisibleOrderIds, patch }),
      })
      await reload()
      setSelectedOrderIds([])
      setBulkEditingOrders(false)
      setMessage(`已修改 ${selectedVisibleOrderIds.length} 条客户订单`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '批量修改失败')
    } finally {
      setBusy(false)
    }
  }

  function toggleOrderSelection(id: string) {
    setSelectedOrderIds((current) => toggleSelection(current, id))
  }

  function toggleAllOrders() {
    setSelectedOrderIds((current) => toggleAllSelection(current, visibleOrderIds))
  }

  function startEdit(row: ActualPickupRow) {
    setEditingOrder({
      id: row.id,
      customerId: row.customerId,
      form: {
        warehouseId: row.warehouseId,
        productId: row.productId,
        outboundDate: row.outboundDate,
        qtyTon: String(row.qtyTon ?? ''),
        boxQty: String(row.boxQty ?? ''),
        remark: row.remark ?? '',
      },
    })
  }

  function isEditing(row: OrderTableRow) {
    if (!editingOrder) return false
    return editingOrder.id === row.id
  }

  function editableDate(row: OrderTableRow) {
    if (!isEditing(row) || !editingOrder) return displayDate(row.outboundDate)
    return (
      <DateInput
        className="table-input"
        ariaLabel="编辑出货日期"
        value={editingOrder.form.outboundDate}
        onChange={(outboundDate) => updateEditForm({ outboundDate })}
      />
    )
  }

  function editableWarehouse(row: OrderTableRow) {
    if (!isEditing(row) || !editingOrder) return warehouseName(data, row.warehouseId)
    return (
      <ChoiceSelectControl
        label="港口大仓"
        ariaLabel="编辑港口大仓"
        selectedValues={editingOrder.form.warehouseId ? [editingOrder.form.warehouseId] : []}
        onSelectedValuesChange={(values) => updateEditForm({ warehouseId: values[0] ?? '' })}
        options={warehouseOptions.map((warehouse) => ({ value: warehouse.id, label: warehouse.warehouse_name }))}
        allLabel="请选择"
        triggerClassName="choice-select-trigger table-input table-input--wide"
      />
    )
  }

  function editableProduct(row: OrderTableRow) {
    if (!isEditing(row) || !editingOrder) return productName(data, row.productId)
    return (
      <ChoiceSelectControl
        label="SKU"
        ariaLabel="编辑 SKU"
        selectedValues={editingOrder.form.productId ? [editingOrder.form.productId] : []}
        onSelectedValuesChange={(values) => updateEditForm({ productId: values[0] ?? '' })}
        options={customerProducts(data, editingOrder.customerId).map((product) => ({ value: product.id, label: productOptionLabel(product) }))}
        allLabel="请选择"
        triggerClassName="choice-select-trigger table-input table-input--wide"
      />
    )
  }

  function editableQty(row: OrderTableRow) {
    if (!isEditing(row) || !editingOrder) return isMissingNumericValue(row.qtyTon) ? '待确认' : ton(row.qtyTon)
    return (
      <input
        className="table-input table-input--number"
        aria-label="编辑订单吨数"
        type="number"
        min="0.001"
        max="999999999.999"
        step="0.001"
        value={editingOrder.form.qtyTon}
        onChange={(event) => updateEditForm({ qtyTon: event.target.value, boxQty: '' })}
      />
    )
  }

  function editableBoxQty(row: OrderTableRow) {
    if (!isEditing(row) || !editingOrder) return isMissingNumericValue(row.boxQty) ? '待确认' : Number(row.boxQty).toLocaleString('zh-CN')
    return (
      <input
        className="table-input table-input--number"
        aria-label="编辑订单整包装数"
        type="number"
        min="1"
        max="2147483647"
        step="1"
        value={editingOrder.form.boxQty}
        onChange={(event) => updateEditForm({ boxQty: event.target.value })}
      />
    )
  }

  function editableRemark(row: OrderTableRow) {
    if (!isEditing(row) || !editingOrder) return row.remark || '-'
    return (
      <input
        className="table-input table-input--wide"
        aria-label="编辑备注"
        value={editingOrder.form.remark}
        onChange={(event) => updateEditForm({ remark: event.target.value })}
      />
    )
  }

  const orderTableColumns: Array<DataTableColumn<Record<string, unknown>>> = [
    ...(canEdit && orderBatchMode ? [{
      key: 'select',
      title: '选择',
      width: 'compact-control' as const,
      footer: '合计',
      render: (row: Record<string, unknown>) => {
        const order = row as unknown as OrderTableRow
        return (
          <Checkbox
            ariaLabel={`选择订单 ${order.id}`}
            checked={selectedOrderIdSet.has(order.id)}
            disabled={Boolean(editingOrder)}
            onCheckedChange={() => toggleOrderSelection(order.id)}
          />
        )
      },
    }] : []),
    {
      key: 'date', title: '出货日期', width: 'date', sortField: 'date',
      filterActive: isDateFilterActive(filters.outboundDate),
      filterControl: <TableFilterDateRange value={filters.outboundDate} onChange={(outboundDate) => updateOrderFilters((current) => ({ ...current, outboundDate }))} />,
      footer: canEdit && orderBatchMode ? '—' : '合计',
      render: (row) => editableDate(row as unknown as OrderTableRow),
    },
    {
      key: 'customer', title: '客户', width: 'identity', sortField: 'customer',
      filterActive: filters.customerIds.length > 0,
      filterControl: <TableFilterSelect label="筛选客户" value={filters.customerIds} onChange={(customerIds) => updateOrderFilters((current) => ({ ...current, customerIds }))} options={customerFilterOptions} allLabel="当前客户范围" allowMultiSelect />,
      footer: '—',
      render: (row) => (row as unknown as OrderTableRow).customerName,
    },
    {
      key: 'warehouse', title: '港口大仓', width: 'identity', sortField: 'warehouse',
      filterActive: filters.warehouseIds.length > 0,
      filterControl: <TableFilterSelect label="筛选港口大仓" value={filters.warehouseIds} onChange={(warehouseIds) => updateOrderFilters((current) => ({ ...current, warehouseIds }))} options={warehouseFilterOptions} allLabel="全部港口大仓" allowMultiSelect />,
      footer: '—',
      render: (row) => editableWarehouse(row as unknown as OrderTableRow),
    },
    {
      key: 'product', title: 'SKU', width: 'identity', sortField: 'product',
      filterActive: filters.productIds.length > 0,
      filterControl: <TableFilterSelect label="筛选 SKU" value={filters.productIds} onChange={(productIds) => updateOrderFilters((current) => ({ ...current, productIds }))} options={productFilterOptions} allLabel="全部 SKU" allowMultiSelect />,
      footer: '—',
      render: (row) => editableProduct(row as unknown as OrderTableRow),
    },
    {
      key: 'qty', title: '订单吨数', width: 'quantity', sortField: 'qty',
      filterActive: isNumberFilterActive(filters.qtyTon),
      filterControl: <TableFilterNumber value={filters.qtyTon} onChange={(qtyTon) => updateOrderFilters((current) => ({ ...current, qtyTon }))} />,
      footer: numericFooterLabel(visibleOrderTotals.qtyTon, visibleOrderTotals.qtyMissingCount, ton),
      render: (row) => editableQty(row as unknown as OrderTableRow),
    },
    {
      key: 'boxes', title: '整包装数', width: 'quantity', sortField: 'boxes',
      filterActive: isNumberFilterActive(filters.boxQty),
      filterControl: <TableFilterNumber value={filters.boxQty} onChange={(boxQty) => updateOrderFilters((current) => ({ ...current, boxQty }))} />,
      footer: numericFooterLabel(visibleOrderTotals.boxQty, visibleOrderTotals.boxMissingCount, (value) => value.toLocaleString('zh-CN')),
      render: (row) => editableBoxQty(row as unknown as OrderTableRow),
    },
    { key: 'remark', title: '备注', width: 'wide-content', footer: '—', render: (row) => editableRemark(row as unknown as OrderTableRow) },
    {
      key: 'status', title: '订单状态', width: 'wide-content', sortField: 'status',
      filterActive: filters.statuses.length > 0,
      filterControl: <TableFilterSelect label="筛选订单状态" value={filters.statuses} onChange={(statuses) => updateOrderFilters((current) => ({ ...current, statuses }))} options={[{ value: 'posted', label: '有效' }, { value: 'cancelled', label: '已取消' }, { value: 'expired', label: '已过期' }]} allLabel="全部状态" allowMultiSelect />,
      footer: '—',
      render: (row) => <Badge value={orderStatusLabel(row as unknown as ActualPickupRow)} />,
    },
    {
      key: 'coverage', title: '订单覆盖', width: 'wide-content', sortField: 'coverage',
      filterActive: filters.coverage.length > 0,
      filterControl: <TableFilterSelect label="筛选订单覆盖" value={filters.coverage} onChange={(coverage) => updateOrderFilters((current) => ({ ...current, coverage }))} options={[{ value: 'risk', label: '覆盖风险' }, { value: 'covered', label: '覆盖正常' }, { value: 'unknown', label: '覆盖待确认' }, { value: 'not_applicable', label: '无需覆盖' }]} allLabel="全部覆盖状态" allowMultiSelect />,
      footer: coverageFooterLabel(visibleCoverage),
      render: (row) => <OrderCoverageChip row={row as unknown as OrderTableRow} />,
    },
    {
      key: 'actions', title: '操作', width: 'compact-control' as const, footer: '—',
      render: (row: Record<string, unknown>) => {
        const order = row as unknown as OrderTableRow
        if (canEdit && isEditing(order)) {
          return (
            <RowActions>
              <IconButton disabled={!canSaveEdit || busy} icon={<Save size={14} />} label="保存订单" onClick={() => void saveEdit()} />
              <IconButton icon={<X size={14} />} label="取消编辑" onClick={() => setEditingOrder(null)} />
            </RowActions>
          )
        }
        return (
          <RowActions>
            <PermissionGate allowed={canReadOperationHistory}>
              <IconButton icon={<History size={14} />} label="查看订单历史" onClick={() => setHistoryTarget({ objectType: 'customer_order', objectId: order.id, title: '客户订单操作历史' })} />
            </PermissionGate>
            {canEdit ? <IconButton icon={<Edit3 size={14} />} label="编辑订单" onClick={() => startEdit(order)} /> : null}
          </RowActions>
        )
      },
    },
  ]

  return (
    <>
      <Message value={message} />
        <Modal title="修改所选订单" open={bulkEditingOrders} onClose={() => {
          if (!busy) setBulkEditingOrders(false)
        }}>
          <FormGrid onSubmit={(event) => void saveBulkOrderEdit(event)}>
            <FormSummary>共同修改当前表中已选择的 {selectedVisibleOrderIds.length} 条订单；留空字段不会修改。</FormSummary>
            <div className="field choice-select-field field--wide">
              <span>港口大仓</span>
              <ChoiceSelectControl
                label="港口大仓"
                ariaLabel="批量修改港口大仓"
                selectedValues={bulkOrderEditForm.warehouseId ? [bulkOrderEditForm.warehouseId] : []}
                onSelectedValuesChange={(values) => setBulkOrderEditForm((current) => ({ ...current, warehouseId: values[0] ?? '' }))}
                options={warehouseOptions.map((warehouse) => ({ value: warehouse.id, label: warehouse.warehouse_name }))}
                allLabel="不修改"
              />
            </div>
            <div className="field choice-select-field field--wide">
              <span>SKU</span>
              <ChoiceSelectControl
                label="SKU"
                ariaLabel="批量修改 SKU"
                selectedValues={bulkOrderEditForm.productId ? [bulkOrderEditForm.productId] : []}
                onSelectedValuesChange={(values) => setBulkOrderEditForm((current) => ({ ...current, productId: values[0] ?? '' }))}
                options={bulkProducts.products.map((product) => ({ value: product.id, label: productOptionLabel(product) }))}
                allLabel={bulkProducts.products.length ? '不修改' : '无共同 SKU'}
                disabled={!bulkProducts.products.length}
              />
              {!bulkProducts.products.length ? <small className="field-hint">所选客户没有共同可用 SKU，不能批量修改 SKU。</small> : null}
            </div>
            <Field label="出货日期" type="date" value={bulkOrderEditForm.outboundDate} onChange={(outboundDate) => setBulkOrderEditForm((current) => ({ ...current, outboundDate }))} />
            <label className="field"><span>订单吨数</span><input aria-label="批量修改订单吨数" type="number" min="0.001" max="999999999.999" step="0.001" value={bulkOrderEditForm.qtyTon} onChange={(event) => setBulkOrderEditForm((current) => ({ ...current, qtyTon: event.target.value }))} /></label>
            <label className="field"><span>订单整包装数</span><input aria-label="批量修改订单整包装数" type="number" min="1" max="2147483647" step="1" value={bulkOrderEditForm.boxQty} onChange={(event) => setBulkOrderEditForm((current) => ({ ...current, boxQty: event.target.value }))} /></label>
            <CheckboxField label="修改备注" checked={bulkOrderEditForm.updateRemark} onCheckedChange={(updateRemark) => setBulkOrderEditForm((current) => ({ ...current, updateRemark: Boolean(updateRemark) }))} />
            <Field disabled={!bulkOrderEditForm.updateRemark} label="备注" value={bulkOrderEditForm.remark} onChange={(remark) => setBulkOrderEditForm((current) => ({ ...current, remark }))} />
            <FormActions><Button disabled={busy} type="submit" variant="primary">修改所选订单</Button><Button disabled={busy} onClick={() => setBulkEditingOrders(false)}>取消</Button></FormActions>
          </FormGrid>
        </Modal>
        {historyTarget ? <OperationHistoryDialog target={historyTarget} onClose={() => setHistoryTarget(null)} /> : null}
        <div id={ORDER_TABLE_PANEL_ID}>
          <Panel
            title="客户订单记录"
            titleHint="订单用于预测库存，不扣减实际库存。同日同仓订单分别保留，新增和删除请在飞书完成后同步。"
            actions={(
              <PageActions>
                <SearchField
                  ariaLabel="搜索客户订单"
                  placeholder="搜索客户 / 仓库 / SKU / 备注"
                  size="compact"
                  value={filters.query}
                  disabled={Boolean(editingOrder)}
                  onValueChange={(query) => updateOrderFilters((current) => ({ ...current, query }))}
                />
                <Button
                  disabled={!hasTableControls || Boolean(editingOrder)}
                  onClick={() => {
                    updateOrderFilters(emptyOrderTableFilters)
                    updateOrderSort(defaultOrderTableSorts)
                  }}
                >
                  清除筛选和排序
                </Button>
              </PageActions>
            )}
          >
          {canEdit ? (
            <div className="plan-table-mode__actions">
              <Button
                disabled={Boolean(editingOrder) || bulkEditingOrders}
                onClick={() => {
                  setOrderBatchMode((current) => !current)
                  if (orderBatchMode) setSelectedOrderIds([])
                }}
              >
                {orderBatchMode ? '退出批量操作' : '批量操作'}
              </Button>
            </div>
          ) : null}
          <DataTable
            ariaLabel="客户订单记录表"
            rows={tableRows as unknown as Record<string, unknown>[]}
            controlMode
            controlsPosition="bottom"
            bulkSelection={canEdit && orderBatchMode ? {
              selectAllLabel: '选择全部订单',
              selectedCount: selectedVisibleOrderIds.length,
              totalCount: visibleOrderIds.length,
              allSelected: allVisibleSelected,
              disabled: !visibleOrderIds.length || Boolean(editingOrder) || bulkEditingOrders,
              onToggleAll: toggleAllOrders,
              actions: [{
                key: 'edit-orders',
                label: '修改所选订单',
                icon: <Edit3 size={15} />,
                disabled: !selectedVisibleOrderIds.length || busy || Boolean(editingOrder),
                onClick: startBulkEditOrders,
              }],
            } : undefined}
            rowClassName={(row) => {
              const order = row as unknown as OrderTableRow
              if (isEditing(order)) return 'data-row--editing'
              if (orderRowCoverage(order) === 'risk') return 'table-row--danger'
              return order.isExpired ? 'data-row--muted' : undefined
            }}
            sort={sort}
            onSort={(field) => updateOrderSort((current) => nextTableSort(current, field as OrderTableSortField))}
            controlSummary={(
              <TableControlSummary
                sortLabel={sort.length ? tableSortLabelFromColumns(sort, orderTableColumns) : '默认客户优先、出货日期倒序'}
                sortChips={createTableSortChips(sort, orderTableColumns, (field) => updateOrderSort((current) => removeTableSort(current, field)))}
                onSortReorder={(fromIndex, toIndex) => updateOrderSort((current) => moveTableSort(current, fromIndex, toIndex))}
                filters={activeFilters}
              />
            )}
            columns={orderTableColumns}
          />
          </Panel>
        </div>
    </>
  )
}
