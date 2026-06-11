import { useEffect, useMemo, useState } from 'react'
import { Download, Edit3, Plus, Save, Trash2, Upload, X } from 'lucide-react'
import { ActualPickupRow, AppData, User } from '../../types'
import { deleteJson, downloadXlsx, patchJson, postJson, requestJson } from '../../api/client'
import { activeWarehouses, customerProducts, displayDate, n, productName, ton, warehouseName } from '../../utils/format'
import { DateInput, Page, Panel, Modal, DataTable, Message, CustomerContextBar } from '../../components/Primitives'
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

type PickupImportPreview = {
  summary: PickupImportSummary
  errors: Array<{ rowNumber: number; message: string }>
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
    user?.defaultManagedCustomerIds?.find((customerId) => customerOptions.some((row) => row.id === customerId)) ||
    (user?.defaultCustomerId && customerOptions.some((row) => row.id === user.defaultCustomerId)
      ? user.defaultCustomerId
      : '')
  ) || (customerOptions[0]?.id ?? '')
  const warehouseOptions = useMemo(() => activeWarehouses(data), [data])
  const [customerId, setCustomerId] = useState(preferredCustomerId)
  const selectedCustomer = customerOptions.find((row) => row.id === customerId)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [showImportModal, setShowImportModal] = useState(false)
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importPreview, setImportPreview] = useState<PickupImportPreview | null>(null)
  const [importBusy, setImportBusy] = useState(false)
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

  function importFormData() {
    const body = new FormData()
    if (importFile) body.append('file', importFile)
    return body
  }

  function importEndpoint(path: string) {
    return `${path}?customerId=${encodeURIComponent(customerId)}`
  }

  async function previewImport(event: React.FormEvent) {
    event.preventDefault()
    if (!importFile) return
    setMessage('')
    setImportBusy(true)
    setImportPreview(null)
    try {
      setImportPreview(await requestJson<PickupImportPreview>(importEndpoint('/api/customer-orders/import/preview'), {
        method: 'POST',
        body: importFormData(),
      }))
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '客户订单数据预检失败')
    } finally {
      setImportBusy(false)
    }
  }

  async function confirmImport() {
    if (!importFile || !importPreview || importPreview.summary.errorRows > 0) return
    if (!window.confirm(`确认覆盖同步 ${importPreview.summary.importRows} 条客户订单记录？`)) return
    setMessage('')
    setImportBusy(true)
    try {
      const result = await requestJson<{ summary: PickupImportSummary }>(importEndpoint('/api/customer-orders/import/confirm'), {
        method: 'POST',
        body: importFormData(),
      })
      await reload()
      setSelectedOrderIds([])
      setShowImportModal(false)
      setImportFile(null)
      setImportPreview(null)
      setMessage(`客户订单数据已同步：导入 ${result.summary.importRows} 条，覆盖 ${result.summary.overwriteRows} 条`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '客户订单数据同步失败')
    } finally {
      setImportBusy(false)
    }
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
      <select
        className="table-input table-input--wide"
        aria-label="编辑港口大仓"
        value={editingOrder.form.warehouseId}
        onChange={(event) => updateEditForm({ warehouseId: event.target.value })}
      >
        <option value="">请选择</option>
        {warehouseOptions.map((warehouse) => (
          <option key={warehouse.id} value={warehouse.id}>{warehouse.warehouse_name}</option>
        ))}
      </select>
    )
  }

  function editableProduct(row: OrderTableRow) {
    if (!isEditing(row) || !editingOrder) return productName(data, row.productId)
    return (
      <select
        className="table-input table-input--wide"
        aria-label="编辑 SKU"
        value={editingOrder.form.productId}
        onChange={(event) => updateEditForm({ productId: event.target.value })}
      >
        <option value="">请选择</option>
        {customerProducts(data, editingOrder.customerId).map((product) => (
          <option key={product.id} value={product.id}>{product.product_name} / {product.specification}</option>
        ))}
      </select>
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
      title="客户订单"
    >
      <div className="stack">
        <Message value={message} />
        <Modal title="上传客户订单数据" open={showImportModal} onClose={() => setShowImportModal(false)}>
          <form className="form-grid" onSubmit={(event) => void previewImport(event)}>
            <label className="field">
              <span>已填写订单数据文件</span>
              <input
                type="file"
                accept=".xlsx"
                onChange={(event) => {
                  setImportFile(event.target.files?.[0] ?? null)
                  setImportPreview(null)
                }}
              />
            </label>
            <div className="form-summary">{importFile ? importFile.name : '请选择按客户订单模板填写后的 XLSX 文件'}</div>
            {importPreview ? (
              <>
                <div className="form-summary inventory-import-summary">
                  <span>有效填写行：<strong>{importPreview.summary.totalRows}</strong></span>
                  <span>同步订单：<strong>{importPreview.summary.importRows}</strong></span>
                  <span>覆盖：<strong>{importPreview.summary.overwriteRows}</strong></span>
                  <span>忽略预留行：<strong>{importPreview.summary.skippedRows}</strong></span>
                  <span>错误：<strong>{importPreview.summary.errorRows}</strong></span>
                </div>
                <div className="form-summary">
                  <span>没有到货日期和订单数量的模板预留行会被忽略，不参与同步和计算。</span>
                  {importPreview.summary.importRows < importPreview.summary.totalRows ? (
                    <span>同一客户、仓库、SKU 和出库日期的多行会合并为一条订单。</span>
                  ) : null}
                </div>
              </>
            ) : null}
            {importPreview?.errors.length ? (
              <div className="form-summary inventory-import-errors">
                {importPreview.errors.slice(0, 5).map((error) => (
                  <span key={`${error.rowNumber}-${error.message}`}>第 {error.rowNumber} 行：{error.message}</span>
                ))}
              </div>
            ) : null}
            <div className="form-actions">
              <button className="secondary-button" type="submit" disabled={!importFile || importBusy}>预检订单数据</button>
              <button
                className="primary-button"
                type="button"
                disabled={!importPreview || importPreview.summary.errorRows > 0 || importPreview.summary.importRows === 0 || importBusy}
                onClick={() => void confirmImport()}
              >
                确认同步
              </button>
              <button className="secondary-button" type="button" onClick={() => setShowImportModal(false)}>取消</button>
            </div>
          </form>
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
              <button className="primary-button" type="button" disabled={Boolean(editingOrder)} onClick={startCreate}><Plus size={15} />新增订单</button>
              <button className="secondary-button" type="button" onClick={() => void downloadTemplate()}><Download size={15} />下载订单模板</button>
              <button className="secondary-button" type="button" onClick={() => {
                setImportFile(null)
                setImportPreview(null)
                setShowImportModal(true)
              }}><Upload size={15} />上传订单数据</button>
            </>
          )}
        >
          <div className="toolbar table-toolbar toolbar--between">
            <label className="bulk-select">
              <input
                className="row-checkbox"
                type="checkbox"
                aria-label="选择全部订单"
                checked={allVisibleSelected}
                disabled={!visibleOrderIds.length || Boolean(editingOrder)}
                onChange={toggleAllOrders}
              />
              已选择 {selectedVisibleOrderIds.length} / {visibleOrderIds.length} 条
            </label>
            <div className="bulk-actions">
              <button
                className="secondary-button"
                type="button"
                disabled={!selectedVisibleOrderIds.length || busy || Boolean(editingOrder)}
                onClick={() => void bulkDeleteOrders()}
              >
                <Trash2 size={15} />删除所选订单
              </button>
            </div>
          </div>
          <DataTable
            rows={tableRows as unknown as Record<string, unknown>[]}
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
                    <span className="badge badge--risk" title="近两周订单覆盖不足，确认调货或补充到仓船期">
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
                      <div className="row-actions">
                        <button className="icon-button icon-button--light" type="button" title="保存订单" aria-label="保存订单" disabled={!canSaveEdit || busy} onClick={() => void saveEdit()}>
                          <Save size={14} />
                        </button>
                        <button className="icon-button icon-button--light" type="button" title="取消编辑" aria-label="取消编辑" onClick={() => setEditingOrder(null)}>
                          <X size={14} />
                        </button>
                      </div>
                    )
                  }
                  return (
                    <div className="row-actions">
                      <button className="icon-button icon-button--light" type="button" title="编辑订单" aria-label="编辑订单" onClick={() => startEdit(order)}>
                        <Edit3 size={14} />
                      </button>
                      <button className="icon-button icon-button--light" type="button" title="删除订单" aria-label="删除订单" disabled={busy} onClick={() => void deleteOrder(order.id)}>
                        <Trash2 size={14} />
                      </button>
                    </div>
                  )
                },
              },
            ]}
          />
        </Panel>
      </div>
    </Page>
  )
}
