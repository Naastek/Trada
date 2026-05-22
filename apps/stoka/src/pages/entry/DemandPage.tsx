import { useEffect, useMemo, useState } from 'react'
import { Download, Plus, Settings, Trash2, Upload } from 'lucide-react'
import { AppData, CustomerPlanRow, CustomerPlanSplitTemplateRow } from '../../types'
import { deleteJson, downloadXlsx, postJson, requestJson } from '../../api/client'
import {
  activeCustomers,
  activeWarehouses,
  box,
  customerName,
  customerProducts,
  dateOnly,
  n,
  numberInputText,
  parameterInputText,
  productName,
  todayLocalDate,
  ton,
  warehouseName,
} from '../../utils/format'
import { Page, Panel, Modal, DataTable, Field, SelectField, Message, SegmentedControl } from '../../components/Primitives'

type PlanForm = {
  productId: string
  planStartDate: string
  planEndDate: string
  totalQtyTon: string
  planningBufferPct: string
}

type SplitForm = {
  warehouseId: string
  splitQtyTon: string
}

type TemplateImportSummary = {
  totalRows: number
  templateRows: number
  templateCount: number
  overwriteTemplates: number
  errorRows: number
}

type TemplateImportPreview = {
  summary: TemplateImportSummary
  errors: Array<{ rowNumber: number; message: string }>
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00.000Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

function boxesForQty(qtyTon: string, conversionRate: number) {
  const boxes = n(qtyTon) * conversionRate
  return Number.isFinite(boxes) ? boxes : 0
}

function qtyTextForBoxes(boxes: number, conversionRate: number) {
  return boxes > 0 && conversionRate > 0 ? numberInputText((boxes / conversionRate).toFixed(3)) : ''
}

function distributeBoxes(totalBoxes: number, ratios: Array<{ warehouseId: string; ratioPct: number }>) {
  const floors = ratios.map((line) => {
    const raw = (totalBoxes * line.ratioPct) / 100
    return { ...line, boxes: Math.floor(raw), fraction: raw - Math.floor(raw) }
  })
  let remaining = totalBoxes - floors.reduce((sum, line) => sum + line.boxes, 0)
  for (const line of [...floors].sort((left, right) => right.fraction - left.fraction)) {
    if (remaining <= 0) break
    line.boxes += 1
    remaining -= 1
  }
  return floors
}

export function DemandPage({ data, reload }: { data: AppData; reload: () => Promise<void> }) {
  const customerOptions = useMemo(() => activeCustomers(data), [data])
  const warehouseOptions = useMemo(() => activeWarehouses(data), [data])
  const [customerId, setCustomerId] = useState(customerOptions[0]?.id ?? '')
  const productOptions = useMemo(() => customerProducts(data, customerId), [data, customerId])
  const [form, setForm] = useState<PlanForm>({
    productId: productOptions[0]?.id ?? '',
    planStartDate: todayLocalDate(),
    planEndDate: addDays(todayLocalDate(), 89),
    totalQtyTon: '',
    planningBufferPct: parameterInputText(data, 'planning_buffer_pct', 120),
  })
  const [splits, setSplits] = useState<SplitForm[]>([])
  const [templateId, setTemplateId] = useState('')
  const [message, setMessage] = useState('')
  const [showTemplateManager, setShowTemplateManager] = useState(false)
  const [templateFile, setTemplateFile] = useState<File | null>(null)
  const [templatePreview, setTemplatePreview] = useState<TemplateImportPreview | null>(null)
  const [templateBusy, setTemplateBusy] = useState(false)
  const product = data.products.find((row) => row.id === form.productId)
  const conversionRate = n(product?.box_conversion_rate)
  const totalBoxes = boxesForQty(form.totalQtyTon, conversionRate)
  const splitTotalQty = splits.reduce((sum, split) => sum + n(split.splitQtyTon), 0)
  const splitTotalBoxes = splits.reduce((sum, split) => sum + Math.round(boxesForQty(split.splitQtyTon, conversionRate)), 0)
  const templateOptions = useMemo(
    () => data.planSplitTemplates.filter((row) => row.customerId === customerId && row.status === 'active'),
    [data.planSplitTemplates, customerId],
  )
  const rows = useMemo(
    () => data.customerPlans
      .filter((row) => row.customerId === customerId)
      .sort((left, right) => `${right.planStartDate}${right.createdAt}`.localeCompare(`${left.planStartDate}${left.createdAt}`)),
    [customerId, data.customerPlans],
  )
  const totalBufferExtra = rows.reduce((sum, row) => sum + n(row.totalBufferExtraQtyTon), 0)

  useEffect(() => {
    if (!customerId && customerOptions[0]) {
      setCustomerId(customerOptions[0].id)
    }
  }, [customerId, customerOptions])

  useEffect(() => {
    if (form.productId && !productOptions.some((row) => row.id === form.productId)) {
      setForm((prev) => ({ ...prev, productId: productOptions[0]?.id ?? '' }))
    }
    setTemplateId('')
  }, [form.productId, productOptions])

  useEffect(() => {
    setSplits((prev) => {
      const existing = new Map(prev.map((row) => [row.warehouseId, row.splitQtyTon]))
      return warehouseOptions.map((warehouse) => ({ warehouseId: warehouse.id, splitQtyTon: existing.get(warehouse.id) ?? '' }))
    })
  }, [warehouseOptions])

  useEffect(() => {
    if (!templateId || !product || conversionRate <= 0 || n(form.totalQtyTon) <= 0) return
    const template = templateOptions.find((row) => row.id === templateId)
    if (!template) return
    const wholeBoxes = Math.max(1, Math.round(totalBoxes))
    const adjustedTotalQtyTon = qtyTextForBoxes(wholeBoxes, conversionRate)
    const distributed = distributeBoxes(
      wholeBoxes,
      template.lines.map((line) => ({ warehouseId: line.warehouseId, ratioPct: n(line.splitRatioPct) })),
    )
    const qtyByWarehouse = new Map(distributed.map((line) => [line.warehouseId, qtyTextForBoxes(line.boxes, conversionRate)]))
    if (Math.abs(totalBoxes - wholeBoxes) > 1e-6 && adjustedTotalQtyTon !== form.totalQtyTon) {
      setForm((prev) => ({ ...prev, totalQtyTon: adjustedTotalQtyTon }))
    }
    setSplits(warehouseOptions.map((warehouse) => ({ warehouseId: warehouse.id, splitQtyTon: qtyByWarehouse.get(warehouse.id) ?? '' })))
    setMessage('')
  }, [conversionRate, form.totalQtyTon, product, templateId, templateOptions, totalBoxes, warehouseOptions])

  function selectTemplate(nextTemplateId: string) {
    setTemplateId(nextTemplateId)
    if (!nextTemplateId) return
    if (!product || conversionRate <= 0 || n(form.totalQtyTon) <= 0) {
      setMessage('请先选择 SKU 并填写计划总量')
      return
    }
    setMessage('')
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    try {
      await postJson('/api/customer-plans', {
        customerId,
        ...form,
        splits: splits.filter((split) => split.warehouseId && split.splitQtyTon !== ''),
      })
      await reload()
      setForm((prev) => ({ ...prev, totalQtyTon: '' }))
      setSplits((prev) => prev.map((split) => ({ ...split, splitQtyTon: '' })))
      setMessage('客户计划已保存')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function deletePlan(row: CustomerPlanRow) {
    setMessage('')
    if (!window.confirm(`确认删除 ${productName(data, row.productId)} ${row.planStartDate} 至 ${row.planEndDate} 的客户计划？`)) return
    try {
      await deleteJson(`/api/customer-plans/${row.id}`)
      await reload()
      setMessage('客户计划已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
  }

  async function deleteTemplate(row: CustomerPlanSplitTemplateRow) {
    setMessage('')
    if (!window.confirm(`确认删除分摊模板 ${row.templateName}？`)) return
    try {
      await deleteJson(`/api/customer-plan-split-templates/${row.id}`)
      if (templateId === row.id) setTemplateId('')
      await reload()
      setMessage('分摊模板已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除分摊模板失败')
    }
  }

  function templateFormData() {
    const body = new FormData()
    if (templateFile) body.append('file', templateFile)
    return body
  }

  function splitTemplateEndpoint(path: string) {
    return `${path}?customerId=${encodeURIComponent(customerId)}`
  }

  async function previewTemplateImport(event: React.FormEvent) {
    event.preventDefault()
    if (!templateFile) return
    setMessage('')
    setTemplateBusy(true)
    setTemplatePreview(null)
    try {
      setTemplatePreview(await requestJson<TemplateImportPreview>(splitTemplateEndpoint('/api/customer-plan-split-templates/import/preview'), {
        method: 'POST',
        body: templateFormData(),
      }))
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '模板预检失败')
    } finally {
      setTemplateBusy(false)
    }
  }

  async function confirmTemplateImport() {
    if (!templateFile || !templatePreview || templatePreview.summary.errorRows > 0) return
    if (!window.confirm(`确认同步 ${templatePreview.summary.templateCount} 个分摊模板？`)) return
    setMessage('')
    setTemplateBusy(true)
    try {
      const result = await requestJson<{ summary: TemplateImportSummary }>(splitTemplateEndpoint('/api/customer-plan-split-templates/import/confirm'), {
        method: 'POST',
        body: templateFormData(),
      })
      await reload()
      setTemplateFile(null)
      setTemplatePreview(null)
      setMessage(`分摊模板已同步：模板 ${result.summary.templateCount} 个，覆盖 ${result.summary.overwriteTemplates} 个`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '模板同步失败')
    } finally {
      setTemplateBusy(false)
    }
  }

  async function downloadTemplate() {
    setMessage('')
    try {
      await downloadXlsx(splitTemplateEndpoint('/api/customer-plan-split-templates/template'), `stoka-customer-plan-split-template-${customerId}.xlsx`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '下载分摊模板失败')
    }
  }

  return (
    <Page
      eyebrow="CUSTOMER PLAN"
      title="客户计划"
    >
      <div className="stack">
        <Message value={message} />
        <Modal title="分摊模板管理" open={showTemplateManager} onClose={() => setShowTemplateManager(false)}>
          <div className="stack stack--compact">
            <DataTable
              rows={templateOptions as unknown as Record<string, unknown>[]}
              empty="当前客户暂无分摊模板"
              columns={[
                { key: 'name', title: '模板名称', render: (row) => String(row.templateName ?? '') },
                { key: 'lines', title: '大仓比例', render: (row) => (
                  <div className="split-detail-list">
                    {(row as unknown as CustomerPlanSplitTemplateRow).lines.map((line) => (
                      <span className="split-detail-chip" key={line.id}>
                        {warehouseName(data, line.warehouseId)} {Number(line.splitRatioPct).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}%
                      </span>
                    ))}
                  </div>
                ) },
                { key: 'action', title: '操作', render: (row) => (
                  <button className="text-action text-action--danger" type="button" onClick={() => void deleteTemplate(row as unknown as CustomerPlanSplitTemplateRow)}>
                    <Trash2 size={13} />删除
                  </button>
                ) },
              ]}
            />
            <form className="form-grid" onSubmit={(event) => void previewTemplateImport(event)}>
              <label className="field">
                <span>分摊模板文件</span>
                <input
                  type="file"
                  accept=".xlsx"
                  onChange={(event) => {
                    setTemplateFile(event.target.files?.[0] ?? null)
                    setTemplatePreview(null)
                  }}
                />
              </label>
              <div className="form-actions form-actions--inline">
                <button className="secondary-button" type="button" onClick={() => void downloadTemplate()}><Download size={15} />下载模板</button>
                <button className="secondary-button" type="submit" disabled={!templateFile || templateBusy}><Upload size={15} />预检上传</button>
              </div>
              <div className="form-summary">{templateFile ? templateFile.name : '请选择按当前客户分摊模板填写后的 XLSX 文件'}</div>
              {templatePreview ? (
                <div className="form-summary inventory-import-summary">
                  <span>总行数：<strong>{templatePreview.summary.totalRows}</strong></span>
                  <span>有效行：<strong>{templatePreview.summary.templateRows}</strong></span>
                  <span>模板：<strong>{templatePreview.summary.templateCount}</strong></span>
                  <span>覆盖：<strong>{templatePreview.summary.overwriteTemplates}</strong></span>
                  <span>错误：<strong>{templatePreview.summary.errorRows}</strong></span>
                </div>
              ) : null}
              {templatePreview?.errors.length ? (
                <div className="form-summary inventory-import-errors">
                  {templatePreview.errors.slice(0, 5).map((error) => (
                    <span key={`${error.rowNumber}-${error.message}`}>第 {error.rowNumber} 行：{error.message}</span>
                  ))}
                </div>
              ) : null}
              <div className="form-actions">
                <button
                  className="primary-button"
                  type="button"
                  disabled={!templatePreview || templatePreview.summary.errorRows > 0 || templatePreview.summary.templateCount === 0 || templateBusy}
                  onClick={() => void confirmTemplateImport()}
                >
                  确认同步
                </button>
                <button className="secondary-button" type="button" onClick={() => setShowTemplateManager(false)}>关闭</button>
              </div>
            </form>
          </div>
        </Modal>
        <Panel title="操作客户" hint="后续计划录入和列表筛选都围绕当前客户">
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
            <div className="form-summary">当前模板：<strong>{templateOptions.length}</strong> 个</div>
          </div>
        </Panel>
        <Panel title="计划录入" hint="每次录入一个客户的一个 SKU；选择分摊模板后会按整箱折算箱数，吨数跟随箱数调整">
          <form className="form-grid" onSubmit={(event) => void submit(event)}>
            <SelectField
              label="SKU"
              required
              value={form.productId}
              onChange={(productId) => setForm({ ...form, productId })}
              options={productOptions.map((row) => ({ value: row.id, label: `${row.product_name} / ${row.specification}` }))}
            />
            <Field label="计划开始" required type="date" value={form.planStartDate} onChange={(planStartDate) => setForm({ ...form, planStartDate })} />
            <Field label="计划结束" required type="date" value={form.planEndDate} onChange={(planEndDate) => setForm({ ...form, planEndDate })} />
            <Field label="计划总量吨" required type="number" value={form.totalQtyTon} onChange={(totalQtyTon) => setForm({ ...form, totalQtyTon })} />
            <Field label="计划放大比例 %" required type="number" value={form.planningBufferPct} onChange={(planningBufferPct) => setForm({ ...form, planningBufferPct })} />
            <SelectField
              label="分摊模板"
              value={templateId}
              onChange={selectTemplate}
              options={templateOptions.map((row) => ({
                value: row.id,
                label: row.templateName,
              }))}
            />
            <div className="form-actions form-actions--inline">
              <button className="secondary-button" type="button" onClick={() => {
                setTemplateFile(null)
                setTemplatePreview(null)
                setShowTemplateManager(true)
              }}><Settings size={15} />管理分摊模板</button>
            </div>
            <div className="form-summary">
              总箱数：<strong>{Number.isFinite(totalBoxes) ? totalBoxes.toLocaleString('zh-CN', { maximumFractionDigits: 3 }) : '-'}</strong>
              <span>已拆分 {ton(splitTotalQty)} 吨 / {splitTotalBoxes.toLocaleString('zh-CN')} 箱</span>
            </div>
            <div className="form-actions">
              <button className="primary-button" type="submit"><Plus size={15} />保存客户计划</button>
            </div>
          </form>
        </Panel>
        <Panel title="大仓拆分" hint="客户计划直接拆到港口大仓；保存后会显示每个大仓放大量和总放大量">
          <DataTable
            rows={splits as unknown as Record<string, unknown>[]}
            columns={[
              { key: 'warehouse', title: '港口大仓', render: (row) => warehouseName(data, String(row.warehouseId)) },
              { key: 'qty', title: '拆分吨数', render: (row) => (
                <input
                  className="field-input"
                  type="number"
                  value={String(row.splitQtyTon ?? '')}
                  onChange={(event) => {
                    const warehouseId = String(row.warehouseId)
                    setSplits((prev) => prev.map((split) => split.warehouseId === warehouseId ? { ...split, splitQtyTon: event.target.value } : split))
                  }}
                />
              ) },
              { key: 'box', title: '箱数', render: (row) => box(row.splitQtyTon, product) },
            ]}
          />
        </Panel>
        <Panel title="已保存计划" hint={`总放大量 ${ton(totalBufferExtra)} 吨`}>
          <DataTable
            rows={rows as unknown as Record<string, unknown>[]}
            columns={[
              { key: 'period', title: '周期', render: (row) => `${dateOnly(String(row.planStartDate))} 至 ${dateOnly(String(row.planEndDate))}` },
              { key: 'customer', title: '客户', render: (row) => customerName(data, String(row.customerId)) },
              { key: 'product', title: 'SKU', render: (row) => productName(data, String(row.productId)) },
              { key: 'qty', title: '计划吨数', render: (row) => ton(row.totalQtyTon) },
              { key: 'boxes', title: '箱数', render: (row) => Number(row.totalBoxQty ?? 0).toLocaleString('zh-CN') },
              { key: 'buffer', title: '放大后', render: (row) => `${ton(row.totalBufferedQtyTon)} 吨 (+${ton(row.totalBufferExtraQtyTon)})` },
              { key: 'split', title: '大仓明细', render: (row) => (
                <div className="split-detail-list">
                  {(row as unknown as CustomerPlanRow).splits.map((split) => (
                    <span className="split-detail-chip" key={split.id}>
                      {warehouseName(data, split.warehouseId)} +{ton(split.bufferExtraQtyTon)}
                    </span>
                  ))}
                </div>
              ) },
              { key: 'action', title: '操作', render: (row) => (
                <button className="text-action text-action--danger" type="button" onClick={() => void deletePlan(row as unknown as CustomerPlanRow)}>
                  <Trash2 size={13} />删除
                </button>
              ) },
            ]}
          />
        </Panel>
      </div>
    </Page>
  )
}
