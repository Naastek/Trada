import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Check, Edit3, History, Minus, Save, Trash2, X } from 'lucide-react'
import { ActualPickupRow, AppData, Product, User } from '../../types'
import { deleteJson, patchJson, requestJson } from '../../api/client'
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
  Panel,
  RowActions,
} from '../../components/Primitives'
import { Badge } from '../../components/Badge'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { PermissionGate } from '@trada/ui/states'
import { OperationHistoryDialog, type OperationHistoryTarget } from '../../components/OperationHistoryDialog'
import { hasStokaPermission } from '../../navigation'
import { parseNumeric12Scale3Text, parseOptionalPositiveInt32Text } from '../../businessInputValidation'
import { pruneSelection, toggleAllSelection, toggleSelection } from '../../demandBulkSelection'
import { bulkOrderProductOptions, isOrderCoverageRisk, ORDER_TABLE_PANEL_ID, planRowsForCustomerScope } from '../../demandOrderWorkspace'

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

type OrderTableRow = ActualPickupRow

function productOptionLabel(product: Product) {
  return `${product.product_name} / ${product.specification} / ${Number(product.box_weight_kg) > 0 ? `${kg(product.box_weight_kg)}kg/${productPackageUnit(product)}` : '重量换算待配置'}`
}

function orderStatus(row: ActualPickupRow) {
  if (row.isExpired) return '已过期'
  if (row.status === 'posted') return '有效'
  if (row.status === 'cancelled') return '已取消'
  return row.status
}

function OrderCoverageChip({ row }: { row: OrderTableRow }) {
  if (row.isExpired || row.status !== 'posted') return <span className="order-coverage-chip order-coverage-chip--na"><Minus size={13} aria-hidden="true" />无需覆盖</span>
  if (row.hasCoverageRisk) {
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
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [editingOrder, setEditingOrder] = useState<EditableOrder | null>(null)
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([])
  const [bulkEditingOrders, setBulkEditingOrders] = useState(false)
  const [bulkOrderEditForm, setBulkOrderEditForm] = useState<BulkOrderEditForm>({
    warehouseId: '', productId: '', outboundDate: '', qtyTon: '', boxQty: '', updateRemark: false, remark: '',
  })
  const [historyTarget, setHistoryTarget] = useState<OperationHistoryTarget | null>(null)
  const { confirm, confirmDialog } = useConfirmDialog()
  const canReadOperationHistory = user
    ? hasStokaPermission(user, 'system.operation_logs.read', ['admin', 'planner'])
    : false
  const rows = useMemo(
    () => planRowsForCustomerScope(data.actualPickups, customerId)
      .sort((left, right) => `${right.outboundDate}${right.createdAt}`.localeCompare(`${left.outboundDate}${left.createdAt}`)),
    [customerId, data.actualPickups],
  )
  const visibleOrderIds = useMemo(() => rows.map((row) => row.id), [rows])
  const visibleOrderIdSet = useMemo(() => new Set(visibleOrderIds), [visibleOrderIds])
  const selectedOrderIdSet = useMemo(() => new Set(selectedOrderIds), [selectedOrderIds])
  const selectedVisibleOrderIds = useMemo(() => selectedOrderIds.filter((id) => visibleOrderIdSet.has(id)), [selectedOrderIds, visibleOrderIdSet])
  const selectedOrders = useMemo(() => {
    const orderById = new Map(rows.map((order) => [order.id, order]))
    return selectedVisibleOrderIds.flatMap((id) => {
      const order = orderById.get(id)
      return order ? [order] : []
    })
  }, [rows, selectedVisibleOrderIds])
  const bulkProducts = useMemo(
    () => bulkOrderProductOptions(data, selectedOrders),
    [data, selectedOrders],
  )
  const allVisibleSelected = visibleOrderIds.length > 0 && selectedVisibleOrderIds.length === visibleOrderIds.length
  const tableRows = rows
  const canSaveEdit = editingOrder ? canSubmitForm(editingOrder.customerId, editingOrder.form) : false
  useEffect(() => {
    setEditingOrder(null)
    setSelectedOrderIds([])
    setBulkEditingOrders(false)
  }, [customerId])

  useEffect(() => {
    setSelectedOrderIds((current) => {
      const next = pruneSelection(current, visibleOrderIds)
      return next.length === current.length ? current : next
    })
  }, [visibleOrderIds])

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

  async function deleteOrder(id: string) {
    const confirmed = await confirm({
      title: '确认删除订单',
      message: '确认删除这条客户订单？',
      confirmLabel: '删除订单',
    })
    if (!confirmed) return
    setMessage('')
    setBusy(true)
    try {
      await deleteJson(`/api/customer-orders/${id}`)
      await reload()
      setSelectedOrderIds((current) => current.filter((selectedId) => selectedId !== id))
      setMessage('客户订单已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    } finally {
      setBusy(false)
    }
  }

  async function bulkDeleteOrders() {
    if (!selectedVisibleOrderIds.length) return
    const confirmed = await confirm({
      title: '确认批量删除',
      message: `确认删除 ${selectedVisibleOrderIds.length} 条客户订单？`,
      impact: ['删除后这些订单将不再参与库存预测。'],
      confirmLabel: '删除所选订单',
    })
    if (!confirmed) return
    setMessage('')
    setBusy(true)
    try {
      const result = await requestJson<{ deletedCount: number }>('/api/customer-orders/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ ids: selectedVisibleOrderIds }),
      })
      await reload()
      setSelectedOrderIds([])
      setMessage(`已删除 ${result.deletedCount} 条客户订单`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '批量删除失败')
    } finally {
      setBusy(false)
    }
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
    if (!isEditing(row) || !editingOrder) return ton(row.qtyTon)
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
    if (!isEditing(row) || !editingOrder) return Number(row.boxQty ?? 0).toLocaleString('zh-CN')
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
        {confirmDialog}
        <div id={ORDER_TABLE_PANEL_ID}>
          <Panel
            title="客户订单记录"
            hint="订单用于预测库存波动；实际库存仍以库存录入模块同步的数据为准。不同飞书记录 ID 分别保留，同一天同一仓库可以有多笔订单。新订单请在飞书维护后同步。"
          >
          <DataTable
            rows={tableRows as unknown as Record<string, unknown>[]}
            bulkSelection={canEdit ? {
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
              }, {
                key: 'delete-orders',
                label: '删除所选订单',
                icon: <Trash2 size={15} />,
                variant: 'danger',
                disabled: !selectedVisibleOrderIds.length || busy || Boolean(editingOrder),
                onClick: () => void bulkDeleteOrders(),
              }],
            } : undefined}
            rowClassName={(row) => {
              const order = row as unknown as OrderTableRow
              if (isEditing(order)) return 'data-row--editing'
              if (isOrderCoverageRisk(order)) return 'table-row--danger'
              return order.isExpired ? 'data-row--muted' : undefined
            }}
            columns={[
              ...(canEdit ? [{
                key: 'select',
                title: '选择',
                width: 'compact-control' as const,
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
              { key: 'date', title: '出货日期', width: 'date', render: (row) => editableDate(row as unknown as OrderTableRow) },
              { key: 'customer', title: '客户', width: 'identity', render: (row) => data.customers.find((customer) => customer.id === String(row.customerId))?.customer_name ?? String(row.customerId) },
              { key: 'warehouse', title: '港口大仓', width: 'identity', render: (row) => editableWarehouse(row as unknown as OrderTableRow) },
              { key: 'product', title: 'SKU', width: 'identity', render: (row) => editableProduct(row as unknown as OrderTableRow) },
              { key: 'qty', title: '订单吨数', width: 'quantity', render: (row) => editableQty(row as unknown as OrderTableRow) },
              { key: 'boxes', title: '整包装数', width: 'quantity', render: (row) => editableBoxQty(row as unknown as OrderTableRow) },
              { key: 'remark', title: '备注', width: 'wide-content', render: (row) => editableRemark(row as unknown as OrderTableRow) },
              {
                key: 'status',
                title: '状态',
                width: 'status',
                render: (row) => <Badge value={orderStatus(row as unknown as ActualPickupRow)} />,
              },
              {
                key: 'coverage',
                title: '订单覆盖',
                width: 'status',
                render: (row) => <OrderCoverageChip row={row as unknown as OrderTableRow} />,
              },
              {
                key: 'actions',
                title: '操作',
                width: 'wide-actions' as const,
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
                        <IconButton
                          icon={<History size={14} />}
                          label="查看订单历史"
                          onClick={() => setHistoryTarget({
                            objectType: 'customer_order',
                            objectId: order.id,
                            title: '客户订单操作历史',
                          })}
                        />
                      </PermissionGate>
                      {canEdit ? <IconButton icon={<Edit3 size={14} />} label="编辑订单" onClick={() => startEdit(order)} /> : null}
                      {canEdit ? <IconButton disabled={busy} icon={<Trash2 size={14} />} label="删除订单" onClick={() => void deleteOrder(order.id)} /> : null}
                    </RowActions>
                  )
                },
              },
            ]}
          />
          </Panel>
        </div>
    </>
  )
}
