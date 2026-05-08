import { useEffect, useMemo, useState } from 'react'
import { Download, Save, Search, Upload } from 'lucide-react'
import { AppData } from '../../types'
import { downloadXlsx, postJson, requestJson } from '../../api/client'
import { activeWarehouses, customerName, customerProducts, n, productName, todayLocalDate, ton, warehouseName } from '../../utils/format'
import { Page, Panel, Modal, DataTable, Field, SelectField, Message, SegmentedControl } from '../../components/Primitives'
import { Badge } from '../../components/Badge'

type Feasibility = {
  canSave: boolean
  warehouseId: string
  requestedQtyTon: string
  availableQtyTon: string
  shortageQtyTon: string
  currentStockQtyTon: string
  inboundBeforeOutboundQtyTon: string
  alreadyPostedPickupQtyTon: string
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
  const [form, setForm] = useState({
    warehouseId: warehouseOptions[0]?.id ?? '',
    productId: productOptions[0]?.id ?? '',
    outboundDate: todayLocalDate(),
    qtyTon: '',
    remark: '',
  })
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [feasibility, setFeasibility] = useState<Feasibility | null>(null)
  const [showImportModal, setShowImportModal] = useState(false)
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importPreview, setImportPreview] = useState<PickupImportPreview | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  const rows = useMemo(
    () => data.actualPickups
      .filter((row) => row.customerId === customerId)
      .sort((left, right) => `${right.outboundDate}${right.createdAt}`.localeCompare(`${left.outboundDate}${left.createdAt}`)),
    [customerId, data.actualPickups],
  )
  const canSubmit = Boolean(customerId && form.warehouseId && form.productId && form.outboundDate && n(form.qtyTon) > 0)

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
    setFeasibility(null)
  }, [form.productId, form.warehouseId, productOptions, warehouseOptions])

  function payload() {
    return { customerId, ...form }
  }

  async function checkFeasibility() {
    setMessage('')
    const result = await requestJson<Feasibility>('/api/actual-pickups/feasibility', {
      method: 'POST',
      body: JSON.stringify(payload()),
    })
    setFeasibility(result)
    setMessage(result.canSave ? '库存满足实际提货' : '库存不足，请先手动调拨或修改大仓库存')
    return result
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    setBusy(true)
    try {
      await postJson('/api/actual-pickups', payload())
      await onRecalculate()
      await reload()
      setForm((prev) => ({ ...prev, qtyTon: '', remark: '' }))
      setFeasibility(null)
      setMessage('实际提货已保存')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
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
      setImportPreview(await requestJson<PickupImportPreview>(importEndpoint('/api/actual-pickups/import/preview'), {
        method: 'POST',
        body: importFormData(),
      }))
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '实际提货数据预检失败')
    } finally {
      setImportBusy(false)
    }
  }

  async function confirmImport() {
    if (!importFile || !importPreview || importPreview.summary.errorRows > 0) return
    if (!window.confirm(`确认覆盖同步 ${importPreview.summary.importRows} 条实际提货记录？`)) return
    setMessage('')
    setImportBusy(true)
    try {
      const result = await requestJson<{ summary: PickupImportSummary }>(importEndpoint('/api/actual-pickups/import/confirm'), {
        method: 'POST',
        body: importFormData(),
      })
      await onRecalculate()
      await reload()
      setShowImportModal(false)
      setImportFile(null)
      setImportPreview(null)
      setMessage(`实际提货数据已同步：导入 ${result.summary.importRows} 条，覆盖 ${result.summary.overwriteRows} 条`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '实际提货数据同步失败')
    } finally {
      setImportBusy(false)
    }
  }

  async function downloadTemplate() {
    setMessage('')
    try {
      await downloadXlsx(importEndpoint('/api/actual-pickups/template'), `stoka-actual-pickup-template-${customerId}.xlsx`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '下载提货模板失败')
    }
  }

  return (
    <Page
      eyebrow="ACTUAL PICKUP"
      title="实际提货"
    >
      <div className="stack">
        <Message value={message} />
        <Modal title="上传实际提货数据" open={showImportModal} onClose={() => setShowImportModal(false)}>
          <form className="form-grid" onSubmit={(event) => void previewImport(event)}>
            <label className="field">
              <span>已填写提货数据文件</span>
              <input
                type="file"
                accept=".xlsx"
                onChange={(event) => {
                  setImportFile(event.target.files?.[0] ?? null)
                  setImportPreview(null)
                }}
              />
            </label>
            <div className="form-summary">{importFile ? importFile.name : '请选择按实际提货模板填写后的 XLSX 文件'}</div>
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
              <button className="secondary-button" type="submit" disabled={!importFile || importBusy}>预检提货数据</button>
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
        <Panel title="操作客户" hint="实际提货按当前客户录入，适合不同专人分工处理">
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
        <Panel title="实际提货录入" hint="发货日期指我方港口大仓出库日期；实际提货直接记录到客户、SKU 和港口大仓">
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
            <Field label="发货日期" required type="date" value={form.outboundDate} onChange={(outboundDate) => setForm({ ...form, outboundDate })} />
            <Field label="提货吨数" required type="number" value={form.qtyTon} onChange={(qtyTon) => setForm({ ...form, qtyTon })} />
            <Field label="备注" value={form.remark} onChange={(remark) => setForm({ ...form, remark })} />
            <div className="form-summary">
              选择大仓：<strong>{warehouseName(data, form.warehouseId)}</strong>
              {feasibility ? (
                <span>
                  可用 {ton(feasibility.availableQtyTon)} 吨，缺口 {ton(feasibility.shortageQtyTon)} 吨
                </span>
              ) : null}
            </div>
            {feasibility ? (
              <div className="form-summary">
                当前库存 {ton(feasibility.currentStockQtyTon)} 吨 / 已入仓船期 {ton(feasibility.inboundBeforeOutboundQtyTon)} 吨 / 已保存提货 {ton(feasibility.alreadyPostedPickupQtyTon)} 吨
              </div>
            ) : null}
            <div className="form-actions">
              <button className="secondary-button" type="button" disabled={!canSubmit} onClick={() => void checkFeasibility()}><Search size={15} />校验库存</button>
              <button className="primary-button" type="submit" disabled={!canSubmit || busy}><Save size={15} />{busy ? '保存中' : '保存实际提货'}</button>
              <button className="secondary-button" type="button" onClick={() => void downloadTemplate()}><Download size={15} />下载提货模板</button>
              <button className="secondary-button" type="button" onClick={() => {
                setImportFile(null)
                setImportPreview(null)
                setShowImportModal(true)
              }}><Upload size={15} />上传提货数据</button>
            </div>
          </form>
        </Panel>
        <Panel title="实际提货记录" hint="记录只用于计算，不自动扣减库存；库存调整由人工库存修改完成">
          <DataTable
            rows={rows as unknown as Record<string, unknown>[]}
            columns={[
              { key: 'date', title: '发货日期', render: (row) => String(row.outboundDate).slice(0, 10) },
              { key: 'customer', title: '客户', render: (row) => customerName(data, String(row.customerId)) },
              { key: 'warehouse', title: '港口大仓', render: (row) => warehouseName(data, String(row.warehouseId)) },
              { key: 'product', title: 'SKU', render: (row) => productName(data, String(row.productId)) },
              { key: 'qty', title: '吨数', render: (row) => ton(row.qtyTon) },
              { key: 'boxes', title: '箱数', render: (row) => Number(row.boxQty ?? 0).toLocaleString('zh-CN') },
              { key: 'status', title: '状态', render: (row) => <Badge value={String(row.status)} /> },
            ]}
          />
        </Panel>
      </div>
    </Page>
  )
}
