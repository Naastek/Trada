import { useEffect, useMemo, useState } from 'react'
import { Download, Edit3, Plus, Save, Trash2, Upload, X } from 'lucide-react'
import { ActualPickupRow, AppData, User } from '../../types'
import { deleteJson, downloadXlsx, patchJson, postJson, requestJson } from '../../api/client'
import { activeWarehouses, customerProducts, displayDate, n, productName, ton, warehouseName } from '../../utils/format'
import {
  Button,
  ChoiceSelectControl,
  CustomerContextBar,
  DataTable,
  DateInput,
  IconButton,
  ImportForm,
  Message,
  Modal,
  Page,
  Panel,
  RowActions,
  Stack,
  useXlsxImport,
} from '../../components/Primitives'
import { Badge } from '../../components/Badge'
import { useConfirmDialog } from '../../hooks/useConfirmDialog'

type OrderEditForm = {
  warehouseId: string
  productId: string
  outboundDate: string
  qtyTon: string
  remark: string
}

type EditableOrder = {
  id: string | null
  customerId: string
  form: OrderEditForm
}

type OrderTableRow = ActualPickupRow & {
  isNew?: boolean
}

const newOrderRowId = '__new-customer-order__'

type PickupImportSummary = {
  totalRows: number
  importRows: number
  overwriteRows: number
  skippedRows: number
  errorRows: number
}

function orderStatus(row: ActualPickupRow) {
  if (row.isExpired) return '已过期'
  if (row.status === 'posted') return '有效'
  if (row.status === 'cancelled') return '已取消'
  return row.status
}

export function OutboundRegistrationPage({
  data,
  reload,
  user,
}: {
  data: AppData
  reload: () => Promise<void>
  user?: User
}) {
  const customerOptions = data.customers
  const preferredCustomerId = (
    (user?.defaultCustomerId && customerOptions.some((row) => row.id === user.defaultCustomerId)
      ? user.defaultCustomerId
      : '') ||
    user?.defaultManagedCustomerIds?.find((customerId) => customerOptions.some((row) => row.id === customerId))
  ) || (customerOptions[0]?.id ?? '')
  const warehouseOptions = useMemo(() => activeWarehouses(data), [data])
  const [customerId, setCustomerId] = useState(preferredCustomerId)
  const selectedCustomer = customerOptions.find((row) => row.id === customerId)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [showImportModal, setShowImportModal] = useState(false)
  const importFlow = useXlsxImport<PickupImportSummary>({
    previewEndpoint: () => importEndpoint('/api/customer-orders/import/preview'),
    confirmEndpoint: () => importEndpoint('/api/customer-orders/import/confirm'),
    previewErrorFallback: '客户订单数据预检失败',
    confirmErrorFallback: '客户订单数据同步失败',
    onMessage: setMessage,
  })
  const [editingOrder, setEditingOrder] = useState<EditableOrder | null>(null)
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([])
  const { confirm, confirmDialog } = useConfirmDialog()
  const rows = useMemo(
    () => data.actualPickups
      .filter((row) => row.customerId === customerId)
      .sort((left, right) => `${right.outboundDate}${right.createdAt}`.localeCompare(`${left.outboundDate}${left.createdAt}`)),
    [customerId, data.actualPickups],
  )
  const visibleOrderIds = useMemo(() => rows.map((row) => row.id), [rows])
  const visibleOrderIdSet = useMemo(() => new Set(visibleOrderIds), [visibleOrderIds])
  const selectedOrderIdSet = useMemo(() => new Set(selectedOrderIds), [selectedOrderIds])
  const selectedVisibleOrderIds = selectedOrderIds.filter((id) => visibleOrderIdSet.has(id))
  const allVisibleSelected = visibleOrderIds.length > 0 && selectedVisibleOrderIds.length === visibleOrderIds.length
  const tableRows = useMemo<OrderTableRow[]>(() => {
    if (editingOrder?.id !== null) return rows
    return [
      {
        id: newOrderRowId,
        customerId: editingOrder.customerId,
        warehouseId: editingOrder.form.warehouseId,
        productId: editingOrder.form.productId,
        outboundDate: editingOrder.form.outboundDate,
        qtyTon: editingOrder.form.qtyTon,
        boxQty: 0,
        status: 'draft',
        isExpired: false,
        source: 'manual',
        createdBy: null,
        createdAt: '',
        cancelledBy: null,
        cancelledAt: null,
        remark: editingOrder.form.remark,
        isNew: true,
      },
      ...rows,
    ]
  }, [editingOrder, rows])
  const canSaveEdit = editingOrder ? canSubmitForm(editingOrder.customerId, editingOrder.form) : false

  useEffect(() => {
    if (!customerId && preferredCustomerId) {
      setCustomerId(preferredCustomerId)
      return
    }
    if (customerId && !customerOptions.some((row) => row.id === customerId)) {
      setCustomerId(preferredCustomerId)
    }
  }, [customerOptions, customerId, preferredCustomerId])

  useEffect(() => {
    setSelectedOrderIds((current) => {
      const next = current.filter((id) => visibleOrderIdSet.has(id))
      return next.length === current.length ? current : next
    })
  }, [visibleOrderIdSet])

  function payload(value: OrderEditForm, selectedCustomerId = customerId) {
    return { customerId: selectedCustomerId, ...value }
  }

  function canSubmitForm(selectedCustomerId: string, value: OrderEditForm) {
    return Boolean(selectedCustomerId && value.warehouseId && value.productId && value.outboundDate && n(value.qtyTon) > 0)
  }

  async function saveEdit() {
    if (!editingOrder) return
    setMessage('')
    setBusy(true)
    try {
      if (editingOrder.id === null) {
        await postJson('/api/customer-orders', payload(editingOrder.form, editingOrder.customerId))
      } else {
        await patchJson(`/api/customer-orders/${editingOrder.id}`, payload(editingOrder.form, editingOrder.customerId))
      }
      await reload()
      setEditingOrder(null)
      if (editingOrder.id === null) setSelectedOrderIds([])
      setMessage(editingOrder.id === null ? '客户订单已新增' : '客户订单已更新')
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

  function toggleOrderSelection(id: string) {
    setSelectedOrderIds((current) => (
      current.includes(id)
        ? current.filter((selectedId) => selectedId !== id)
        : [...current, id]
    ))
  }

  function toggleAllOrders() {
    setSelectedOrderIds((current) => (
      allVisibleSelected
        ? current.filter((id) => !visibleOrderIdSet.has(id))
        : Array.from(new Set([...current, ...visibleOrderIds]))
    ))
  }

  function importEndpoint(path: string) {
    return `${path}?customerId=${encodeURIComponent(customerId)}`
  }

  async function confirmImport() {
    if (!importFlow.preview || importFlow.preview.summary.errorRows > 0) return
    if (!window.confirm(`确认覆盖同步 ${importFlow.preview.summary.importRows} 条客户订单记录？`)) return
    const result = await importFlow.runConfirm<{ summary: PickupImportSummary }>()
    if (!result) return
    await reload()
    setSelectedOrderIds([])
    setShowImportModal(false)
    importFlow.reset()
    setMessage(`客户订单数据已同步：导入 ${result.summary.importRows} 条，覆盖 ${result.summary.overwriteRows} 条`)
  }

  async function downloadTemplate() {
    setMessage('')
    try {
      await downloadXlsx(importEndpoint('/api/customer-orders/template'), `stoka-customer-order-template-${customerId}.xlsx`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '下载订单模板失败')
    }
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
        remark: row.remark ?? '',
      },
    })
  }

  function startCreate() {
    const products = customerProducts(data, customerId)
    setSelectedOrderIds([])
    setEditingOrder({
      id: null,
      customerId,
      form: {
        warehouseId: warehouseOptions[0]?.id ?? '',
        productId: products[0]?.id ?? '',
        outboundDate: '',
        qtyTon: '',
        remark: '',
      },
    })
  }

  function isEditing(row: OrderTableRow) {
    if (!editingOrder) return false
    return row.isNew ? editingOrder.id === null : editingOrder.id === row.id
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
        options={customerProducts(data, editingOrder.customerId).map((product) => ({ value: product.id, label: `${product.product_name} / ${product.specification}` }))}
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
        value={editingOrder.form.qtyTon}
        onChange={(event) => updateEditForm({ qtyTon: event.target.value })}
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
    <Page
      eyebrow="CUSTOMER ORDERS"
      title="订单录入"
      description="录入客户订单，用于近两周订单覆盖判断和客户计划的时间接管。"
    >
      <Stack>
        <Message value={message} />
        <Modal title="上传客户订单数据" open={showImportModal} onClose={() => setShowImportModal(false)}>
          <ImportForm
            busy={importFlow.busy}
            confirmDisabled={!importFlow.preview || importFlow.preview.summary.errorRows > 0 || importFlow.preview.summary.importRows === 0}
            errors={importFlow.preview?.errors}
            file={importFlow.file}
            fileLabel="已填写订单数据文件"
            filePlaceholder="请选择按客户订单模板填写后的 XLSX 文件"
            previewLabel="预检订单数据"
            summary={importFlow.preview ? [
              { label: '有效填写行', value: importFlow.preview.summary.totalRows },
              { label: '同步订单', value: importFlow.preview.summary.importRows },
              { label: '覆盖', value: importFlow.preview.summary.overwriteRows },
              { label: '忽略预留行', value: importFlow.preview.summary.skippedRows },
              { label: '错误', value: importFlow.preview.summary.errorRows },
            ] : null}
            notes={importFlow.preview ? (
              <>
                <span>没有到货日期和订单数量的模板预留行会被忽略，不参与同步和计算。</span>
                {importFlow.preview.summary.importRows < importFlow.preview.summary.totalRows ? (
                  <span>同一客户、仓库、SKU 和出库日期的多行会合并为一条订单。</span>
                ) : null}
              </>
            ) : null}
            onCancel={() => setShowImportModal(false)}
            onConfirm={() => void confirmImport()}
            onFileSelect={importFlow.selectFile}
            onPreview={(event) => void importFlow.runPreview(event)}
          />
        </Modal>
        {confirmDialog}
        <CustomerContextBar
          currentCustomerName={selectedCustomer?.customer_name ?? ''}
          value={customerId}
          options={customerOptions.map((row) => ({ value: row.id, label: row.customer_name }))}
          facts={[{ label: '订单记录', value: `${rows.length} 条` }]}
          onChange={(nextCustomerId) => {
            setCustomerId(nextCustomerId)
            setEditingOrder(null)
            setSelectedOrderIds([])
          }}
        />
        <Panel
          title="客户订单记录"
          hint="订单用于预测库存波动；实际库存仍以当前库存模块同步的数据为准"
          actions={(
            <>
              <Button disabled={Boolean(editingOrder)} icon={<Plus size={15} />} variant="primary" onClick={startCreate}>新增订单</Button>
              <Button icon={<Download size={15} />} onClick={() => void downloadTemplate()}>下载订单模板</Button>
              <Button
                icon={<Upload size={15} />}
                onClick={() => {
                  importFlow.reset()
                  setShowImportModal(true)
                }}
              >
                上传订单数据
              </Button>
            </>
          )}
        >
          <DataTable
            rows={tableRows as unknown as Record<string, unknown>[]}
            bulkSelection={{
              selectAllLabel: '选择全部订单',
              selectedCount: selectedVisibleOrderIds.length,
              totalCount: visibleOrderIds.length,
              allSelected: allVisibleSelected,
              disabled: !visibleOrderIds.length || Boolean(editingOrder),
              onToggleAll: toggleAllOrders,
              actions: [{
                key: 'delete-orders',
                label: '删除所选订单',
                icon: <Trash2 size={15} />,
                variant: 'danger',
                disabled: !selectedVisibleOrderIds.length || busy || Boolean(editingOrder),
                onClick: () => void bulkDeleteOrders(),
              }],
            }}
            rowClassName={(row) => {
              const order = row as unknown as OrderTableRow
              if (isEditing(order)) return 'data-row--editing'
              return order.isExpired ? 'data-row--muted' : undefined
            }}
            columns={[
              {
                key: 'select',
                title: '选择',
                render: (row) => {
                  const order = row as unknown as OrderTableRow
                  if (order.isNew) return '-'
                  return (
                    <input
                      className="row-checkbox"
                      type="checkbox"
                      aria-label={`选择订单 ${order.id}`}
                      checked={selectedOrderIdSet.has(order.id)}
                      disabled={Boolean(editingOrder)}
                      onChange={() => toggleOrderSelection(order.id)}
                    />
                  )
                },
              },
              { key: 'date', title: '出货日期', render: (row) => editableDate(row as unknown as OrderTableRow) },
              { key: 'warehouse', title: '港口大仓', render: (row) => editableWarehouse(row as unknown as OrderTableRow) },
              { key: 'product', title: 'SKU', render: (row) => editableProduct(row as unknown as OrderTableRow) },
              { key: 'qty', title: '订单吨数', render: (row) => editableQty(row as unknown as OrderTableRow) },
              { key: 'boxes', title: '箱数', render: (row) => (row.isNew ? '-' : Number(row.boxQty ?? 0).toLocaleString('zh-CN')) },
              { key: 'remark', title: '备注', render: (row) => editableRemark(row as unknown as OrderTableRow) },
              {
                key: 'status',
                title: '状态',
                render: (row) => <Badge value={row.isNew ? '新增' : orderStatus(row as unknown as ActualPickupRow)} />,
              },
              {
                key: 'coverage',
                title: '订单覆盖',
                render: (row) => {
                  const order = row as unknown as OrderTableRow
                  if (order.isNew || order.isExpired || order.status !== 'posted') return '-'
                  if (!order.hasCoverageRisk) return <Badge value="覆盖正常" />
                  return (
                    <span className="badge badge--risk" title="近两周订单覆盖不足，确认调货或补充船期安排">
                      缺 {Number(order.coverageShortageQtyTon ?? 0).toLocaleString('zh-CN')} 吨
                    </span>
                  )
                },
              },
              {
                key: 'actions',
                title: '操作',
                render: (row) => {
                  const order = row as unknown as OrderTableRow
                  if (isEditing(order)) {
                    return (
                      <RowActions>
                        <IconButton disabled={!canSaveEdit || busy} icon={<Save size={14} />} label="保存订单" onClick={() => void saveEdit()} />
                        <IconButton icon={<X size={14} />} label="取消编辑" onClick={() => setEditingOrder(null)} />
                      </RowActions>
                    )
                  }
                  return (
                    <RowActions>
                      <IconButton icon={<Edit3 size={14} />} label="编辑订单" onClick={() => startEdit(order)} />
                      <IconButton disabled={busy} icon={<Trash2 size={14} />} label="删除订单" onClick={() => void deleteOrder(order.id)} />
                    </RowActions>
                  )
                },
              },
            ]}
          />
        </Panel>
      </Stack>
    </Page>
  )
}
