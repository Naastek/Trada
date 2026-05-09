import { useEffect, useMemo, useState } from 'react'
import { Download, Edit3, Save, Trash2, Upload } from 'lucide-react'
import { ActualPickupRow, AppData } from '../../types'
import { deleteJson, downloadXlsx, patchJson, postJson, requestJson } from '../../api/client'
import { activeWarehouses, customerName, customerProducts, n, productName, todayLocalDate, ton, warehouseName } from '../../utils/format'
import { Page, Panel, Modal, DataTable, Field, SelectField, Message, SegmentedControl } from '../../components/Primitives'
import { Badge } from '../../components/Badge'

type OrderForm = {
  warehouseId: string
  productId: string
  outboundDate: string
  qtyTon: string
  remark: string
}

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
  onRecalculate,
}: {
  data: AppData
  reload: () => Promise<void>
  onRecalculate: () => Promise<void>
}) {
  const customerOptions = data.customers
  const warehouseOptions = useMemo(() => activeWarehouses(data), [data])
  const [customerId, setCustomerId] = useState(customerOptions[0]?.id ?? '')
  const productOptions = useMemo(() => customerProducts(data, customerId), [data, customerId])
  const [form, setForm] = useState<OrderForm>({
    warehouseId: warehouseOptions[0]?.id ?? '',
    productId: productOptions[0]?.id ?? '',
    outboundDate: todayLocalDate(),
    qtyTon: '',
    remark: '',
  })
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [showImportModal, setShowImportModal] = useState(false)
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importPreview, setImportPreview] = useState<PickupImportPreview | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  const [editingOrder, setEditingOrder] = useState<{ id: string; customerId: string; form: OrderForm } | null>(null)
  const rows = useMemo(
    () => data.actualPickups
      .filter((row) => row.customerId === customerId)
      .sort((left, right) => `${right.outboundDate}${right.createdAt}`.localeCompare(`${left.outboundDate}${left.createdAt}`)),
    [customerId, data.actualPickups],
  )
  const canSubmit = canSubmitForm(customerId, form)
  const canSaveEdit = editingOrder ? canSubmitForm(editingOrder.customerId, editingOrder.form) : false

  useEffect(() => {
    if (!customerId && customerOptions[0]) {
      setCustomerId(customerOptions[0].id)
    }
  }, [customerOptions, customerId])

  useEffect(() => {
    if (form.productId && !productOptions.some((row) => row.id === form.productId)) {
      setForm((prev) => ({ ...prev, productId: productOptions[0]?.id ?? '' }))
    }
    if (form.warehouseId && !warehouseOptions.some((row) => row.id === form.warehouseId)) {
      setForm((prev) => ({ ...prev, warehouseId: warehouseOptions[0]?.id ?? '' }))
    }
  }, [form.productId, form.warehouseId, productOptions, warehouseOptions])

  function payload(value: OrderForm, selectedCustomerId = customerId) {
    return { customerId: selectedCustomerId, ...value }
  }

  function canSubmitForm(selectedCustomerId: string, value: OrderForm) {
    return Boolean(selectedCustomerId && value.warehouseId && value.productId && value.outboundDate && n(value.qtyTon) > 0)
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    setBusy(true)
    try {
      await postJson('/api/customer-orders', payload(form))
      await onRecalculate()
      await reload()
      setForm((prev) => ({ ...prev, qtyTon: '', remark: '' }))
      setMessage('客户订单已保存')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  async function saveEdit(event: React.FormEvent) {
    event.preventDefault()
    if (!editingOrder) return
    setMessage('')
    setBusy(true)
    try {
      await patchJson(`/api/customer-orders/${editingOrder.id}`, payload(editingOrder.form, editingOrder.customerId))
      await onRecalculate()
      await reload()
      setEditingOrder(null)
      setMessage('客户订单已更新')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '更新失败')
    } finally {
      setBusy(false)
    }
  }

  async function deleteOrder(id: string) {
    if (!window.confirm('确认删除这条客户订单？')) return
    setMessage('')
    setBusy(true)
    try {
      await deleteJson(`/api/customer-orders/${id}`)
      await onRecalculate()
      await reload()
      setMessage('客户订单已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    } finally {
      setBusy(false)
    }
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
      await onRecalculate()
      await reload()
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
              <div className="form-summary inventory-import-summary">
                <span>总行数：<strong>{importPreview.summary.totalRows}</strong></span>
                <span>导入：<strong>{importPreview.summary.importRows}</strong></span>
                <span>覆盖：<strong>{importPreview.summary.overwriteRows}</strong></span>
                <span>跳过：<strong>{importPreview.summary.skippedRows}</strong></span>
                <span>错误：<strong>{importPreview.summary.errorRows}</strong></span>
              </div>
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
        <Modal title="编辑客户订单" open={Boolean(editingOrder)} onClose={() => setEditingOrder(null)}>
          {editingOrder ? (
            <form className="form-grid" onSubmit={(event) => void saveEdit(event)}>
              <SelectField
                label="港口大仓"
                required
                value={editingOrder.form.warehouseId}
                onChange={(warehouseId) => setEditingOrder((prev) => prev ? { ...prev, form: { ...prev.form, warehouseId } } : prev)}
                options={warehouseOptions.map((row) => ({ value: row.id, label: row.warehouse_name }))}
              />
              <SelectField
                label="SKU"
                required
                value={editingOrder.form.productId}
                onChange={(productId) => setEditingOrder((prev) => prev ? { ...prev, form: { ...prev.form, productId } } : prev)}
                options={customerProducts(data, editingOrder.customerId).map((row) => ({ value: row.id, label: `${row.product_name} / ${row.specification}` }))}
              />
              <Field
                label="出货日期"
                required
                type="date"
                value={editingOrder.form.outboundDate}
                onChange={(outboundDate) => setEditingOrder((prev) => prev ? { ...prev, form: { ...prev.form, outboundDate } } : prev)}
              />
              <Field
                label="订单吨数"
                required
                type="number"
                value={editingOrder.form.qtyTon}
                onChange={(qtyTon) => setEditingOrder((prev) => prev ? { ...prev, form: { ...prev.form, qtyTon } } : prev)}
              />
              <Field
                label="备注"
                value={editingOrder.form.remark}
                onChange={(remark) => setEditingOrder((prev) => prev ? { ...prev, form: { ...prev.form, remark } } : prev)}
              />
              <div className="form-actions">
                <button className="primary-button" type="submit" disabled={!canSaveEdit || busy}><Save size={15} />保存修改</button>
                <button className="secondary-button" type="button" onClick={() => setEditingOrder(null)}>取消</button>
              </div>
            </form>
          ) : null}
        </Modal>
        <Panel title="操作客户" hint="客户订单按当前客户录入，适合不同专人分工处理">
          <div className="customer-switch-row">
            <SegmentedControl
              label="客户"
              value={customerId}
              options={customerOptions.map((row) => ({ value: row.id, label: row.customer_name }))}
              onChange={(nextCustomerId) => {
                setCustomerId(nextCustomerId)
                setForm((prev) => ({ ...prev, productId: customerProducts(data, nextCustomerId)[0]?.id ?? '' }))
              }}
            />
          </div>
        </Panel>
        <Panel title="客户订单录入" hint="出货日期指客户预计提货/出库日期；订单只参与预测，不直接扣减实际库存">
          <form className="form-grid" onSubmit={(event) => void submit(event)}>
            <SelectField
              label="港口大仓"
              required
              value={form.warehouseId}
              onChange={(warehouseId) => setForm({ ...form, warehouseId })}
              options={warehouseOptions.map((row) => ({ value: row.id, label: row.warehouse_name }))}
            />
            <SelectField
              label="SKU"
              required
              value={form.productId}
              onChange={(productId) => setForm({ ...form, productId })}
              options={productOptions.map((row) => ({ value: row.id, label: `${row.product_name} / ${row.specification}` }))}
            />
            <Field label="出货日期" required type="date" value={form.outboundDate} onChange={(outboundDate) => setForm({ ...form, outboundDate })} />
            <Field label="订单吨数" required type="number" value={form.qtyTon} onChange={(qtyTon) => setForm({ ...form, qtyTon })} />
            <Field label="备注" value={form.remark} onChange={(remark) => setForm({ ...form, remark })} />
            <div className="form-summary">
              预测大仓：<strong>{warehouseName(data, form.warehouseId)}</strong>
            </div>
            <div className="form-actions">
              <button className="primary-button" type="submit" disabled={!canSubmit || busy}><Save size={15} />{busy ? '保存中' : '保存客户订单'}</button>
              <button className="secondary-button" type="button" onClick={() => void downloadTemplate()}><Download size={15} />下载订单模板</button>
              <button className="secondary-button" type="button" onClick={() => {
                setImportFile(null)
                setImportPreview(null)
                setShowImportModal(true)
              }}><Upload size={15} />上传订单数据</button>
            </div>
          </form>
        </Panel>
        <Panel title="客户订单记录" hint="订单用于预测库存波动；实际库存仍以当前库存模块同步的数据为准">
          <DataTable
            rows={rows as unknown as Record<string, unknown>[]}
            rowClassName={(row) => row.isExpired ? 'data-row--muted' : undefined}
            columns={[
              { key: 'date', title: '出货日期', render: (row) => String(row.outboundDate).slice(0, 10) },
              { key: 'customer', title: '客户', render: (row) => customerName(data, String(row.customerId)) },
              { key: 'warehouse', title: '港口大仓', render: (row) => warehouseName(data, String(row.warehouseId)) },
              { key: 'product', title: 'SKU', render: (row) => productName(data, String(row.productId)) },
              { key: 'qty', title: '订单吨数', render: (row) => ton(row.qtyTon) },
              { key: 'boxes', title: '箱数', render: (row) => Number(row.boxQty ?? 0).toLocaleString('zh-CN') },
              {
                key: 'status',
                title: '状态',
                render: (row) => <Badge value={orderStatus(row as unknown as ActualPickupRow)} />,
              },
              {
                key: 'actions',
                title: '操作',
                render: (row) => {
                  const order = row as unknown as ActualPickupRow
                  return (
                    <div className="row-actions">
                      <button className="icon-button" type="button" title="编辑订单" onClick={() => startEdit(order)}>
                        <Edit3 size={14} />
                      </button>
                      <button className="icon-button" type="button" title="删除订单" disabled={busy} onClick={() => void deleteOrder(order.id)}>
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
