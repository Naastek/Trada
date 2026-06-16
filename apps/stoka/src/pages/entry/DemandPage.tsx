import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Download, Edit3, Plus, Save, Settings, Trash2, Upload, X } from 'lucide-react'
import { AppData, CustomerPlanRow, CustomerPlanSaveResponse, CustomerPlanSplitTemplateRow, ForecastWarning, Product, User } from '../../types'
import { deleteJson, downloadXlsx, patchJson, postJson, putJson } from '../../api/client'
import {
  activeCustomers,
  activeWarehouses,
  box,
  customerProducts,
  displayDate,
  displayDateRange,
  n,
  numberInputText,
  optionLabel,
  parameterInputText,
  planLifecycleOptions,
  productName,
  todayLocalDate,
  ton,
  warehouseName,
} from '../../utils/format'
import {
  Button,
  Chip,
  ChipList,
  ChoiceSelectControl,
  CustomerContextBar,
  DataTable,
  DateInput,
  Field,
  FormActions,
  FormGrid,
  FormSummary,
  IconButton,
  ImportForm,
  Message,
  Modal,
  Page,
  Panel,
  RowActions,
  SelectField,
  Stack,
  TextAction,
  useXlsxImport,
} from '../../components/Primitives'
import { useConfirmDialog } from '../../hooks/useConfirmDialog'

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

type EditablePlan = {
  id: string
  customerId: string
  form: PlanForm
  splits: SplitForm[]
}

type TemplateImportSummary = {
  totalRows: number
  templateRows: number
  templateCount: number
  overwriteTemplates: number
  errorRows: number
}

function monthEnd(date: string) {
  const value = new Date(`${date.slice(0, 7)}-01T00:00:00.000Z`)
  value.setUTCMonth(value.getUTCMonth() + 1)
  value.setUTCDate(0)
  return value.toISOString().slice(0, 10)
}

function currentMonthPlanPeriod() {
  const currentDate = todayLocalDate()
  return {
    planStartDate: `${currentDate.slice(0, 7)}-01`,
    planEndDate: monthEnd(currentDate),
  }
}

function boxesForQty(qtyTon: string, conversionRate: number) {
  const boxes = n(qtyTon) * conversionRate
  return Number.isFinite(boxes) ? boxes : 0
}

function qtyTextForBoxes(boxes: number, conversionRate: number) {
  return boxes > 0 && conversionRate > 0 ? numberInputText((boxes / conversionRate).toFixed(3)) : ''
}

function productLabel(product: { product_name: string; product_code?: string; specification?: string }) {
  return `${product.product_name}${product.product_code ? ` / ${product.product_code}` : ''}${product.specification ? ` / ${product.specification}` : ''}`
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

function buildTemplateSplit(
  template: CustomerPlanSplitTemplateRow | undefined,
  warehouseOptions: Array<{ id: string }>,
  totalQtyTon: string,
  conversionRate: number,
) {
  if (!template || conversionRate <= 0 || n(totalQtyTon) <= 0) return null
  const totalBoxes = boxesForQty(totalQtyTon, conversionRate)
  const wholeBoxes = Math.max(1, Math.round(totalBoxes))
  const adjustedTotalQtyTon = qtyTextForBoxes(wholeBoxes, conversionRate)
  const distributed = distributeBoxes(
    wholeBoxes,
    template.lines.map((line) => ({ warehouseId: line.warehouseId, ratioPct: n(line.splitRatioPct) })),
  )
  const qtyByWarehouse = new Map(distributed.map((line) => [line.warehouseId, qtyTextForBoxes(line.boxes, conversionRate)]))
  return {
    adjustedTotalQtyTon,
    splits: warehouseOptions.map((warehouse) => ({ warehouseId: warehouse.id, splitQtyTon: qtyByWarehouse.get(warehouse.id) ?? '' })),
    totalBoxes,
    wholeBoxes,
  }
}

export function DemandPage({ data, reload, user }: { data: AppData; reload: () => Promise<void>; user?: User }) {
  const customerOptions = useMemo(() => activeCustomers(data), [data])
  const warehouseOptions = useMemo(() => activeWarehouses(data), [data])
  const preferredCustomerId = (
    (user?.defaultCustomerId && customerOptions.some((row) => row.id === user.defaultCustomerId)
      ? user.defaultCustomerId
      : '') ||
    user?.defaultManagedCustomerIds?.find((customerId) => customerOptions.some((row) => row.id === customerId))
  ) || (customerOptions[0]?.id ?? '')
  const [customerId, setCustomerId] = useState(preferredCustomerId)
  const productOptions = useMemo(() => customerProducts(data, customerId), [data, customerId])
  const [form, setForm] = useState<PlanForm>(() => ({
    productId: productOptions[0]?.id ?? '',
    ...currentMonthPlanPeriod(),
    totalQtyTon: '',
    planningBufferPct: parameterInputText(data, 'planning_buffer_pct', 120),
  }))
  const [splits, setSplits] = useState<SplitForm[]>([])
  const [templateId, setTemplateId] = useState('')
  const [message, setMessage] = useState('')
  const [showTemplateManager, setShowTemplateManager] = useState(false)
  const [editingPlan, setEditingPlan] = useState<EditablePlan | null>(null)
  const [busy, setBusy] = useState(false)
  const [showExpiredPlans, setShowExpiredPlans] = useState(false)
  const [forecastWarnings, setForecastWarnings] = useState<ForecastWarning[]>([])
  const { confirm, confirmDialog } = useConfirmDialog()
  const templateFlow = useXlsxImport<TemplateImportSummary>({
    previewEndpoint: () => splitTemplateEndpoint('/api/customer-plan-split-templates/import/preview'),
    confirmEndpoint: () => splitTemplateEndpoint('/api/customer-plan-split-templates/import/confirm'),
    previewErrorFallback: '模板预检失败',
    confirmErrorFallback: '模板同步失败',
    onMessage: setMessage,
  })

  function splitTemplateEndpoint(path: string) {
    return `${path}?customerId=${encodeURIComponent(customerId)}`
  }
  const product = data.products.find((row) => row.id === form.productId)
  const selectedCustomer = customerOptions.find((row) => row.id === customerId)
  const acceptedCoverageProducts = useMemo(() => {
    if (!product) return []
    const selectedBinding = data.bindings.find((binding) => binding.customer_id === customerId && binding.product_id === product.id)
    if (!selectedBinding) return []
    const productIds = [product.id, ...(selectedBinding.substitute_product_ids ?? [])]
    const seen = new Set<string>()
    return productIds
      .map((productId) => data.products.find((row) => row.id === productId && row.status === 'active'))
      .filter((row): row is Product => Boolean(row))
      .filter((row) => row.product_family === product.product_family)
      .filter((row) => {
        if (seen.has(row.id)) return false
        seen.add(row.id)
        return true
      })
  }, [data.bindings, data.products, customerId, product])
  const substituteHelper = useMemo(() => {
    if (!product) return '选择客户和主要产品后，系统会显示该客户指定的同系列备选产品。'
    if (acceptedCoverageProducts.length <= 1) return '当前客户未为此主要产品指定备选产品，计算只使用主要产品库存。'
    return `当前客户供应优先级：主要产品 ${product.product_name}，备选产品 ${acceptedCoverageProducts.slice(1).map((row) => row.product_name).join('、')}。计算会先使用主要产品库存，不足时按该顺序使用备选产品库存。`
  }, [acceptedCoverageProducts, product])
  const conversionRate = n(product?.box_conversion_rate)
  const totalBoxes = boxesForQty(form.totalQtyTon, conversionRate)
  const splitTotalQty = splits.reduce((sum, split) => sum + n(split.splitQtyTon), 0)
  const splitTotalBoxes = splits.reduce((sum, split) => sum + Math.round(boxesForQty(split.splitQtyTon, conversionRate)), 0)
  const templateOptions = useMemo(
    () => data.planSplitTemplates.filter((row) => row.customerId === customerId && row.status === 'active'),
    [data.planSplitTemplates, customerId],
  )
  const customerPlanRows = useMemo(
    () => data.customerPlans.filter((row) => row.customerId === customerId),
    [customerId, data.customerPlans],
  )
  const expiredPlanCount = useMemo(
    () => customerPlanRows.filter((row) => row.lifecycleStatus === 'expired').length,
    [customerPlanRows],
  )
  const rows = useMemo(
    () => customerPlanRows
      .filter((row) => showExpiredPlans || row.lifecycleStatus !== 'expired')
      .sort((left, right) => `${right.planStartDate}${right.createdAt}`.localeCompare(`${left.planStartDate}${left.createdAt}`)),
    [customerPlanRows, showExpiredPlans],
  )
  const totalBufferExtra = rows.reduce((sum, row) => sum + n(row.totalBufferExtraQtyTon), 0)
  const canSaveEditingPlan = editingPlan ? Boolean(
    editingPlan.customerId &&
    editingPlan.form.productId &&
    editingPlan.form.planStartDate &&
    editingPlan.form.planEndDate &&
    n(editingPlan.form.totalQtyTon) > 0 &&
    n(editingPlan.form.planningBufferPct) >= 0 &&
    editingPlan.splits.some((split) => split.warehouseId && n(split.splitQtyTon) > 0),
  ) : false

  useEffect(() => {
    if (!customerId && preferredCustomerId) {
      setCustomerId(preferredCustomerId)
      return
    }
    if (customerId && !customerOptions.some((row) => row.id === customerId)) {
      setCustomerId(preferredCustomerId)
    }
  }, [customerId, customerOptions, preferredCustomerId])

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

  function applyTemplateSplit(nextTemplateId: string, shouldAdjustTotalQtyTon: boolean) {
    const result = buildTemplateSplit(
      templateOptions.find((row) => row.id === nextTemplateId),
      warehouseOptions,
      form.totalQtyTon,
      conversionRate,
    )
    if (!result) return
    if (
      shouldAdjustTotalQtyTon &&
      Math.abs(result.totalBoxes - result.wholeBoxes) > 1e-6 &&
      result.adjustedTotalQtyTon !== form.totalQtyTon
    ) {
      setForm((prev) => ({ ...prev, totalQtyTon: result.adjustedTotalQtyTon }))
    }
    setSplits(result.splits)
    setMessage('')
  }

  useEffect(() => {
    const result = buildTemplateSplit(
      templateOptions.find((row) => row.id === templateId),
      warehouseOptions,
      form.totalQtyTon,
      conversionRate,
    )
    if (!result) return
    setSplits(result.splits)
    setMessage('')
  }, [conversionRate, form.totalQtyTon, templateId, templateOptions, warehouseOptions])

  function selectTemplate(nextTemplateId: string) {
    setTemplateId(nextTemplateId)
    if (!nextTemplateId) return
    if (!product || conversionRate <= 0 || n(form.totalQtyTon) <= 0) {
      setMessage('请先选择 SKU 并填写计划总量')
      return
    }
    applyTemplateSplit(nextTemplateId, true)
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    try {
      const result = await postJson<CustomerPlanSaveResponse>('/api/customer-plans', {
        customerId,
        ...form,
        splits: splits.filter((split) => split.warehouseId && split.splitQtyTon !== ''),
      })
      setForecastWarnings(result.forecastWarnings ?? [])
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
    const confirmed = await confirm({
      title: '确认删除客户计划',
      message: `确认删除 ${productName(data, row.productId)} ${displayDateRange(row.planStartDate, row.planEndDate)} 的客户计划？`,
      impact: ['删除后该计划不再参与库存需求和缺口计算。'],
      confirmLabel: '删除计划',
    })
    if (!confirmed) return
    try {
      await deleteJson(`/api/customer-plans/${row.id}`)
      await reload()
      setMessage('客户计划已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
  }

  function startEditPlan(row: CustomerPlanRow) {
    const splitQtyByWarehouse = new Map(row.splits.map((split) => [split.warehouseId, split.splitQtyTon]))
    setEditingPlan({
      id: row.id,
      customerId: row.customerId,
      form: {
        productId: row.productId,
        planStartDate: row.planStartDate,
        planEndDate: row.planEndDate,
        totalQtyTon: String(row.totalQtyTon ?? ''),
        planningBufferPct: String(row.planningBufferPct ?? ''),
      },
      splits: warehouseOptions.map((warehouse) => ({
        warehouseId: warehouse.id,
        splitQtyTon: splitQtyByWarehouse.get(warehouse.id) ?? '',
      })),
    })
    setMessage('')
  }

  function updateEditingPlanForm(patch: Partial<PlanForm>) {
    setEditingPlan((prev) => prev ? { ...prev, form: { ...prev.form, ...patch } } : prev)
  }

  function updateEditingPlanSplit(warehouseId: string, splitQtyTon: string) {
    setEditingPlan((prev) => prev
      ? {
          ...prev,
          splits: prev.splits.map((split) => split.warehouseId === warehouseId ? { ...split, splitQtyTon } : split),
        }
      : prev)
  }

  function isEditingPlan(row: CustomerPlanRow) {
    return editingPlan?.id === row.id
  }

  async function saveEditingPlan() {
    if (!editingPlan) return
    setMessage('')
    setBusy(true)
    try {
      const result = await patchJson<CustomerPlanSaveResponse>(`/api/customer-plans/${editingPlan.id}`, {
        customerId: editingPlan.customerId,
        ...editingPlan.form,
        splits: editingPlan.splits.filter((split) => split.warehouseId && split.splitQtyTon !== ''),
      })
      setForecastWarnings(result.forecastWarnings ?? [])
      await reload()
      setEditingPlan(null)
      setMessage('客户计划已更新')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  function lifecycleCell(row: CustomerPlanRow) {
    if (!row.lifecycleStatus) return '-'
    return (
      <span className={`badge badge--plan-${row.lifecycleStatus}`}>
        {optionLabel(planLifecycleOptions, row.lifecycleStatus)}
      </span>
    )
  }

  function takeoverCell(row: CustomerPlanRow) {
    return (
      <div className="plan-takeover-cell">
        <span>{row.orderHorizon ? `接管至 ${displayDate(row.orderHorizon)}` : '未接管'}</span>
        <small>
          已转订单 {ton(row.orderedQtyTon ?? 0)} 吨
          {row.orderFillRatePct == null ? '' : ` · 叫货率 ${row.orderFillRatePct}%`}
        </small>
      </div>
    )
  }

  function editablePeriod(row: CustomerPlanRow) {
    if (!isEditingPlan(row) || !editingPlan) {
      return displayDateRange(row.planStartDate, row.planEndDate)
    }
    return (
      <ChipList>
        <DateInput
          className="table-input"
          ariaLabel="编辑计划开始"
          value={editingPlan.form.planStartDate}
          onChange={(planStartDate) => updateEditingPlanForm({ planStartDate })}
        />
        <DateInput
          className="table-input"
          ariaLabel="编辑计划结束"
          value={editingPlan.form.planEndDate}
          onChange={(planEndDate) => updateEditingPlanForm({ planEndDate })}
        />
      </ChipList>
    )
  }

  function editableProduct(row: CustomerPlanRow) {
    if (!isEditingPlan(row) || !editingPlan) return productName(data, row.productId)
    return (
      <ChoiceSelectControl
        label="需求首选 SKU"
        ariaLabel="编辑需求首选 SKU"
        selectedValues={editingPlan.form.productId ? [editingPlan.form.productId] : []}
        onSelectedValuesChange={(values) => updateEditingPlanForm({ productId: values[0] ?? '' })}
        options={customerProducts(data, editingPlan.customerId).map((productRow) => ({ value: productRow.id, label: productLabel(productRow) }))}
        allLabel="请选择"
        triggerClassName="choice-select-trigger table-input table-input--wide"
      />
    )
  }

  function editableTotalQty(row: CustomerPlanRow) {
    if (!isEditingPlan(row) || !editingPlan) return ton(row.totalQtyTon)
    return (
      <input
        className="table-input table-input--number"
        aria-label="编辑计划总量吨"
        type="number"
        value={editingPlan.form.totalQtyTon}
        onChange={(event) => updateEditingPlanForm({ totalQtyTon: event.target.value })}
      />
    )
  }

  function editableBuffer(row: CustomerPlanRow) {
    if (!isEditingPlan(row) || !editingPlan) {
      return `${ton(row.totalBufferedQtyTon)} 吨 (+${ton(row.totalBufferExtraQtyTon)})`
    }
    return (
      <input
        className="table-input table-input--number"
        aria-label="编辑计划放大比例"
        type="number"
        value={editingPlan.form.planningBufferPct}
        onChange={(event) => updateEditingPlanForm({ planningBufferPct: event.target.value })}
      />
    )
  }

  function editableSplits(row: CustomerPlanRow) {
    if (!isEditingPlan(row) || !editingPlan) {
      return (
        <ChipList>
          {row.splits.map((split) => (
            <Chip key={split.id}>
              {warehouseName(data, split.warehouseId)} +{ton(split.bufferExtraQtyTon)}
            </Chip>
          ))}
        </ChipList>
      )
    }
    return (
      <ChipList>
        {editingPlan.splits.map((split) => {
          const label = warehouseName(data, split.warehouseId)
          return (
            <Chip as="label" key={split.warehouseId}>
              <span>{label}</span>
              <input
                className="table-input table-input--number"
                aria-label={`编辑${label}拆分吨数`}
                type="number"
                value={split.splitQtyTon}
                onChange={(event) => updateEditingPlanSplit(split.warehouseId, event.target.value)}
              />
            </Chip>
          )
        })}
      </ChipList>
    )
  }

  async function deleteTemplate(row: CustomerPlanSplitTemplateRow) {
    setMessage('')
    const confirmed = await confirm({
      title: '确认删除分摊模板',
      message: `确认删除分摊模板 ${row.templateName}？`,
      impact: ['删除后新增计划不能再选择这个分摊模板。'],
      confirmLabel: '删除模板',
    })
    if (!confirmed) return
    try {
      await deleteJson(`/api/customer-plan-split-templates/${row.id}`)
      if (templateId === row.id) setTemplateId('')
      await reload()
      setMessage('分摊模板已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除分摊模板失败')
    }
  }

  async function confirmTemplateImport() {
    if (!templateFlow.preview || templateFlow.preview.summary.errorRows > 0) return
    if (!window.confirm(`确认同步 ${templateFlow.preview.summary.templateCount} 个分摊模板？`)) return
    const result = await templateFlow.runConfirm<{ summary: TemplateImportSummary }>()
    if (!result) return
    await reload()
    templateFlow.reset()
    setMessage(`分摊模板已同步：模板 ${result.summary.templateCount} 个，覆盖 ${result.summary.overwriteTemplates} 个`)
  }

  async function downloadTemplate() {
    setMessage('')
    try {
      await downloadXlsx(splitTemplateEndpoint('/api/customer-plan-split-templates/template'), `stoka-customer-plan-split-template-${customerId}.xlsx`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '下载分摊模板失败')
    }
  }

  async function saveDefaultCustomer() {
    if (!customerId) return
    setMessage('')
    try {
      await putJson('/api/user-preferences/default-customer', { customerId })
      setMessage('默认客户已更新')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '默认客户保存失败')
    }
  }

  return (
    <Page
      eyebrow="PLAN ENTRY"
      title="计划录入"
      description="录入客户计划并直接拆到港口大仓，保存时同步提示远期库存预警。"
    >
      <Stack>
        <Message value={message} />
        <Modal title="分摊模板管理" open={showTemplateManager} onClose={() => setShowTemplateManager(false)}>
          <Stack compact>
            <DataTable
              rows={templateOptions as unknown as Record<string, unknown>[]}
              empty="当前客户暂无分摊模板"
              columns={[
                { key: 'name', title: '模板名称', render: (row) => String(row.templateName ?? '') },
                { key: 'lines', title: '大仓比例', render: (row) => (
                  <ChipList>
                    {(row as unknown as CustomerPlanSplitTemplateRow).lines.map((line) => (
                      <Chip key={line.id}>
                        {warehouseName(data, line.warehouseId)} {Number(line.splitRatioPct).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}%
                      </Chip>
                    ))}
                  </ChipList>
                ) },
                { key: 'action', title: '操作', render: (row) => (
                  <TextAction danger icon={<Trash2 size={13} />} onClick={() => void deleteTemplate(row as unknown as CustomerPlanSplitTemplateRow)}>
                    删除
                  </TextAction>
                ) },
              ]}
            />
            <ImportForm
              busy={templateFlow.busy}
              confirmDisabled={!templateFlow.preview || templateFlow.preview.summary.errorRows > 0 || templateFlow.preview.summary.templateCount === 0}
              errors={templateFlow.preview?.errors}
              file={templateFlow.file}
              fileLabel="分摊模板文件"
              filePlaceholder="请选择按当前客户分摊模板填写后的 XLSX 文件"
              previewIcon={<Upload size={15} />}
              previewLabel="预检上传"
              summary={templateFlow.preview ? [
                { label: '总行数', value: templateFlow.preview.summary.totalRows },
                { label: '有效行', value: templateFlow.preview.summary.templateRows },
                { label: '模板', value: templateFlow.preview.summary.templateCount },
                { label: '覆盖', value: templateFlow.preview.summary.overwriteTemplates },
                { label: '错误', value: templateFlow.preview.summary.errorRows },
              ] : null}
              utilityActions={(
                <Button icon={<Download size={15} />} onClick={() => void downloadTemplate()}>下载模板</Button>
              )}
              cancelLabel="关闭"
              onCancel={() => setShowTemplateManager(false)}
              onConfirm={() => void confirmTemplateImport()}
              onFileSelect={templateFlow.selectFile}
              onPreview={(event) => void templateFlow.runPreview(event)}
            />
          </Stack>
        </Modal>
        {confirmDialog}
        <CustomerContextBar
          currentCustomerName={selectedCustomer?.customer_name ?? ''}
          value={customerId}
          options={customerOptions.map((row) => ({ value: row.id, label: row.customer_name }))}
          facts={[{ label: '分摊模板', value: `${templateOptions.length} 个` }]}
          onChange={(nextCustomerId) => {
            setCustomerId(nextCustomerId)
            setEditingPlan(null)
            setForm((prev) => ({ ...prev, productId: customerProducts(data, nextCustomerId)[0]?.id ?? '' }))
          }}
          actions={(
            <Button disabled={!customerId} icon={<Save size={15} />} onClick={() => void saveDefaultCustomer()}>
              设为默认客户
            </Button>
          )}
        />
        <div className="plan-entry-layout">
          <div className="plan-entry-form-pane">
            <Panel title="新增计划" hint="每次录入一个客户的一个 SKU；选择分摊模板后会按整箱折算箱数，吨数跟随箱数调整">
              <FormGrid onSubmit={(event) => void submit(event)}>
                <SelectField
                  label="需求首选 SKU"
                  required
                  value={form.productId}
                  onChange={(productId) => setForm({ ...form, productId })}
                  options={productOptions.map((row) => ({ value: row.id, label: productLabel(row) }))}
                  fieldClassName="field--wide"
                />
                <FormSummary>{substituteHelper}</FormSummary>
                <Field label="计划开始" required type="date" value={form.planStartDate} onChange={(planStartDate) => setForm({ ...form, planStartDate })} />
                <Field label="计划结束" required type="date" value={form.planEndDate} onChange={(planEndDate) => setForm({ ...form, planEndDate })} />
                <Field
                  label="计划总量吨"
                  required
                  type="number"
                  value={form.totalQtyTon}
                  onBlur={() => applyTemplateSplit(templateId, true)}
                  onChange={(totalQtyTon) => setForm({ ...form, totalQtyTon })}
                />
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
                <FormActions inline>
                  <Button
                    icon={<Settings size={15} />}
                    onClick={() => {
                      templateFlow.reset()
                      setShowTemplateManager(true)
                    }}
                  >
                    管理分摊模板
                  </Button>
                </FormActions>
                <FormSummary>
                  总箱数：<strong>{Number.isFinite(totalBoxes) ? totalBoxes.toLocaleString('zh-CN', { maximumFractionDigits: 3 }) : '-'}</strong>
                  <span>已拆分 {ton(splitTotalQty)} 吨 / {splitTotalBoxes.toLocaleString('zh-CN')} 箱</span>
                </FormSummary>
                <FormActions>
                  <Button icon={<Plus size={15} />} type="submit" variant="primary">保存客户计划</Button>
                </FormActions>
              </FormGrid>
            </Panel>
          </div>
          <div className="plan-entry-side-pane">
            <Panel title="大仓拆分" hint="客户计划直接拆到港口大仓；保存后会显示每个大仓放大量和总放大量">
              <DataTable
                rows={splits as unknown as Record<string, unknown>[]}
                columns={[
                  { key: 'warehouse', title: '港口大仓', render: (row) => warehouseName(data, String(row.warehouseId)) },
                  { key: 'qty', title: '拆分吨数', render: (row) => (
                    <input
                      className="table-input table-input--number"
                      aria-label={`${warehouseName(data, String(row.warehouseId))}拆分吨数`}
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
            <Panel title="远期库存预警" hint="保存计划后若触发远期缺口，直接在页面内给出处理建议">
              {forecastWarnings.length > 0 ? (
                <Stack compact>
                  <div className="inline-banner inline-banner--warning">
                    <span className="inline-banner__icon" aria-hidden="true"><AlertTriangle size={17} /></span>
                    <div className="inline-banner__copy">
                      <strong>保存后发现 {forecastWarnings.length} 条远期缺口，请按建议补齐生产或船期安排。</strong>
                      <p>预警不会阻塞继续录入，可处理后清除提示。</p>
                    </div>
                    <div className="inline-banner__actions">
                      <Button icon={<X size={14} />} onClick={() => setForecastWarnings([])}>清除预警</Button>
                    </div>
                  </div>
                  <DataTable
                    rows={forecastWarnings as unknown as Record<string, unknown>[]}
                    empty="暂无预警"
                    columns={[
                      { key: 'date', title: '缺口日期', render: (row) => String(row.shortageDate ?? '-') },
                      { key: 'warehouse', title: '仓库', render: (row) => String(row.warehouseName ?? row.warehouseId ?? '-') },
                      { key: 'product', title: '产品', render: (row) => String(row.productName ?? row.productId ?? '-') },
                      { key: 'qty', title: '缺口吨数', render: (row) => ton(row.shortageQtyTon) },
                      { key: 'action', title: '生产/船期安排建议', render: (row) => String(row.suggestedAction ?? '-') },
                    ]}
                  />
                </Stack>
              ) : (
                <p className="empty-inline">保存客户计划后，若远期库存有缺口，会在这里显示缺口日期、仓库与建议动作。</p>
              )}
            </Panel>
          </div>
        </div>
        <Panel title="已保存计划" hint={`总放大量 ${ton(totalBufferExtra)} 吨`}>
          <label className="plan-expired-toggle">
            <input
              type="checkbox"
              checked={showExpiredPlans}
              onChange={(event) => setShowExpiredPlans(event.target.checked)}
            />
            显示已过期计划{expiredPlanCount > 0 ? `（${expiredPlanCount} 条）` : ''}
          </label>
          <DataTable
            rows={rows as unknown as Record<string, unknown>[]}
            rowClassName={(row) => {
              const plan = row as unknown as CustomerPlanRow
              if (isEditingPlan(plan)) return 'data-row--editing'
              return plan.lifecycleStatus === 'expired' ? 'data-row--muted' : undefined
            }}
            columns={[
              { key: 'period', title: '周期', render: (row) => editablePeriod(row as unknown as CustomerPlanRow) },
              { key: 'product', title: '需求首选 SKU', render: (row) => editableProduct(row as unknown as CustomerPlanRow) },
              { key: 'qty', title: '计划吨数', render: (row) => editableTotalQty(row as unknown as CustomerPlanRow) },
              { key: 'boxes', title: '箱数', render: (row) => Number(row.totalBoxQty ?? 0).toLocaleString('zh-CN') },
              { key: 'buffer', title: '放大比例/放大后', render: (row) => editableBuffer(row as unknown as CustomerPlanRow) },
              { key: 'split', title: '大仓明细', render: (row) => editableSplits(row as unknown as CustomerPlanRow) },
              { key: 'lifecycle', title: '状态', render: (row) => lifecycleCell(row as unknown as CustomerPlanRow) },
              { key: 'takeover', title: '订单接管', render: (row) => takeoverCell(row as unknown as CustomerPlanRow) },
              { key: 'action', title: '操作', render: (row) => {
                const plan = row as unknown as CustomerPlanRow
                if (isEditingPlan(plan)) {
                  return (
                    <RowActions>
                      <IconButton disabled={!canSaveEditingPlan || busy} icon={<Save size={14} />} label="保存计划" onClick={() => void saveEditingPlan()} />
                      <IconButton icon={<X size={14} />} label="取消编辑" onClick={() => setEditingPlan(null)} />
                    </RowActions>
                  )
                }
                return (
                  <RowActions>
                    <IconButton disabled={Boolean(editingPlan) || busy} icon={<Edit3 size={14} />} label="编辑计划" onClick={() => startEditPlan(plan)} />
                    <IconButton disabled={busy} icon={<Trash2 size={14} />} label="删除计划" onClick={() => void deletePlan(plan)} />
                  </RowActions>
                )
              } },
            ]}
          />
        </Panel>
      </Stack>
    </Page>
  )
}
