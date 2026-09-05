import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, Download, Edit3, History, Plus, Save, Settings, Trash2, Upload, X, ZoomIn } from 'lucide-react'
import { AppData, CustomerPlanBulkSaveResponse, CustomerPlanRow, CustomerPlanSaveResponse, CustomerPlanSplitTemplateRow, ForecastWarning, Product, User } from '../../types'
import { deleteJson, downloadXlsx, patchJson, postJson, requestJson } from '../../api/client'
import {
  activeWarehouses,
  customerProducts,
  displayDate,
  n,
  optionLabel,
  planLifecycleOptions,
  productName,
  productPackageUnit,
  todayLocalDate,
  ton,
  warehouseName,
} from '../../utils/format'
import {
  Button,
  Checkbox,
  Chip,
  ChipList,
  ChoiceSelectControl,
  CollapsiblePanel,
  DataTable,
  type DataTableRowClickMeta,
  Field,
  FormActions,
  FormGrid,
  FormSummary,
  ImportForm,
  Message,
  Modal,
  Panel,
  SelectField,
  Stack,
  TextAction,
  useXlsxImport,
} from '../../components/Primitives'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { PermissionGate } from '@trada/ui/states'
import { FloatingPopover } from '@trada/ui/floating'
import { replaceSearchParams } from '@trada/shared/navigationState'
import { OperationHistoryDialog, type OperationHistoryTarget } from '../../components/OperationHistoryDialog'
import { hasStokaPermission } from '../../navigation'
import { PLAN_TABLE_PANEL_ID } from '../../demandOrderWorkspace'
import { formatPlanPeriod, isAllCustomersScope, planRowsForCustomerScope, prioritizeCustomerRows } from '../../demandOrderWorkspace'
import {
  parseNumeric12Scale3Text,
  parsePositiveInt32Text,
} from '../../businessInputValidation'
import {
  allocateRoundedQuantitiesForBoxes,
  distributeBoxesByRatio,
  nearestBoxQtyForTon,
  resolveUniqueBoxQtyFromTon,
} from '../../productQuantity'
import { pruneSelection, toggleAllSelection, toggleSelection } from '../../demandBulkSelection'

type PlanForm = {
  productId: string
  planStartDate: string
  planEndDate: string
  totalQtyTon: string
  totalBoxQty: string
}

type SplitForm = {
  warehouseId: string
  splitQtyTon: string
  splitBoxQty: string
}

type EditablePlan = {
  id: string
  customerId: string
  form: PlanForm
  splits: SplitForm[]
}

type BulkPlanEditForm = {
  planStartDate: string
  planEndDate: string
}

type TemplateImportSummary = {
  totalRows: number
  templateRows: number
  templateCount: number
  overwriteTemplates: number
  errorRows: number
}

type SavedPlanFilters = {
  productId: string
  month: string
  warehouseId: string
}

type SavedPlanWarehouseRow = Record<string, unknown> & {
  id: string
  planId: string
  plan: CustomerPlanRow
  split: CustomerPlanRow['splits'][number] | null
  isPlanFirstRow: boolean
}

type PlanActionMenuState = {
  plan: CustomerPlanRow
  top?: number
  left?: number
  trigger?: HTMLElement
  keyboardTriggered?: boolean
}

const savedPlanFilterKeys = {
  productId: 'planProductId',
  month: 'planMonth',
  warehouseId: 'planWarehouseId',
} as const

function readSavedPlanFilters(): SavedPlanFilters {
  const params = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search)
  return {
    productId: params.get(savedPlanFilterKeys.productId) ?? '',
    month: params.get(savedPlanFilterKeys.month) ?? '',
    warehouseId: params.get(savedPlanFilterKeys.warehouseId) ?? '',
  }
}

function savedPlanFilterUpdates(filters: SavedPlanFilters) {
  return {
    [savedPlanFilterKeys.productId]: filters.productId || null,
    [savedPlanFilterKeys.month]: filters.month || null,
    [savedPlanFilterKeys.warehouseId]: filters.warehouseId || null,
  }
}

function flatPlanWarehouseRows(planRows: CustomerPlanRow[]): SavedPlanWarehouseRow[] {
  return planRows.flatMap((plan) => {
    const splits = plan.splits.length ? plan.splits : [null]
    return splits.map((split, index) => ({
      id: `${plan.id}:${split?.id ?? 'unassigned'}`,
      planId: plan.id,
      plan,
      split,
      isPlanFirstRow: index === 0,
    }))
  })
}

const invalidSplitTemplateRatioMessage = '分摊模板比例合计必须等于 100%，请重新导入模板'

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

function productLabel(product: Pick<Product, 'product_name' | 'product_code' | 'specification' | 'box_weight_kg' | 'package_unit'>) {
  const packageUnit = productPackageUnit(product)
  return `${product.product_name}${product.product_code ? ` / ${product.product_code}` : ''}${product.specification ? ` / ${product.specification}` : ''} / ${n(product.box_weight_kg) > 0 ? `${n(product.box_weight_kg)}kg/${packageUnit}` : '重量换算待配置'}`
}

function buildTemplateSplit(
  template: CustomerPlanSplitTemplateRow | undefined,
  warehouseOptions: Array<{ id: string }>,
  totalQtyTon: string,
  totalBoxQty: string,
  boxWeightKg: string,
) {
  if (!template) return null
  const explicitBoxes = totalBoxQty ? parsePositiveInt32Text(totalBoxQty, '计划总箱数') : null
  const wholeBoxes = explicitBoxes?.ok ? explicitBoxes.value : nearestBoxQtyForTon(totalQtyTon, boxWeightKg)
  if (!wholeBoxes) return null
  const adjustedTotalQtyTon = allocateRoundedQuantitiesForBoxes([wholeBoxes], boxWeightKg)[0]
  let distributed: ReturnType<typeof distributeBoxesByRatio>
  try {
    distributed = distributeBoxesByRatio(
      wholeBoxes,
      template.lines.map((line) => ({ key: line.warehouseId, ratioPct: line.splitRatioPct })),
    )
  } catch (error) {
    if (error instanceof Error && error.message === '分摊模板比例合计必须等于 100%') {
      return { error: invalidSplitTemplateRatioMessage }
    }
    throw error
  }
  const positiveLines = distributed.filter((line) => line.boxes > 0)
  const allocatedQuantities = allocateRoundedQuantitiesForBoxes(positiveLines.map((line) => line.boxes), boxWeightKg)
  const splitByWarehouse = new Map(positiveLines.map((line, index) => [line.key, {
    splitQtyTon: allocatedQuantities[index],
    splitBoxQty: String(line.boxes),
  }]))
  return {
    adjustedTotalQtyTon,
    splits: warehouseOptions.map((warehouse) => ({
      warehouseId: warehouse.id,
      splitQtyTon: splitByWarehouse.get(warehouse.id)?.splitQtyTon ?? '',
      splitBoxQty: splitByWarehouse.get(warehouse.id)?.splitBoxQty ?? '',
    })),
    wholeBoxes,
  }
}

function boxCountForQuantity(qtyTon: string, explicitBoxQty: string, boxWeightKg: string, label: string): {
  qtyTon: string
  boxQty: number
} {
  const parsedQty = parseNumeric12Scale3Text(qtyTon, label, false)
  if (!parsedQty.ok) throw new Error(parsedQty.message)
  if (explicitBoxQty) {
    const parsedBoxes = parsePositiveInt32Text(explicitBoxQty, `${label}箱数`)
    if (!parsedBoxes.ok) throw new Error(parsedBoxes.message)
    return { qtyTon: parsedQty.value, boxQty: parsedBoxes.value }
  }
  const resolved = resolveUniqueBoxQtyFromTon(parsedQty.value, boxWeightKg)
  if (!resolved.ok) {
    if (resolved.reason === 'ambiguous') throw new Error(`${label}对应多个可能箱数，请明确填写箱数`)
    if (resolved.reason === 'overflow') throw new Error(`${label}箱数不能超过 2147483647`)
    throw new Error(`${label}必须符合整箱，不能出现小数箱`)
  }
  return { qtyTon: parsedQty.value, boxQty: resolved.boxQty }
}

function preparePlanQuantities(form: PlanForm, splits: SplitForm[], boxWeightKg: string) {
  const total = boxCountForQuantity(form.totalQtyTon, form.totalBoxQty, boxWeightKg, '计划总量')
  const activeSplits = splits.filter((split) => split.warehouseId && (split.splitQtyTon || split.splitBoxQty))
  if (activeSplits.length === 0) throw new Error('请至少填写一个大仓拆分')
  const resolvedSplits = activeSplits.map((split) => ({
    split,
    ...boxCountForQuantity(split.splitQtyTon, split.splitBoxQty, boxWeightKg, '大仓拆分量'),
  }))
  if (resolvedSplits.reduce((sum, split) => sum + split.boxQty, 0) !== total.boxQty) {
    throw new Error('计划总箱数必须等于大仓拆分箱数合计')
  }
  const allocated = allocateRoundedQuantitiesForBoxes(resolvedSplits.map((split) => split.boxQty), boxWeightKg)
  resolvedSplits.forEach((split, index) => {
    if (split.qtyTon !== allocated[index]) throw new Error('大仓拆分量与箱数分配结果不一致')
  })
  const roundedTotal = allocateRoundedQuantitiesForBoxes([total.boxQty], boxWeightKg)[0]
  if (total.qtyTon !== roundedTotal) throw new Error('计划总量与总箱数不一致')
  return {
    totalQtyTon: total.qtyTon,
    totalBoxQty: total.boxQty,
    splits: resolvedSplits.map((resolved, index) => ({
      warehouseId: resolved.split.warehouseId,
      splitQtyTon: allocated[index],
      splitBoxQty: resolved.boxQty,
    })),
  }
}

export function PlanEntrySection({
  data,
  reload,
  user,
  customerId,
  canEdit = true,
  onHeaderActions,
  onOpenPlanAmplification,
}: {
  data: AppData
  reload: () => Promise<void>
  user?: User
  customerId: string
  canEdit?: boolean
  onHeaderActions?: (actions: ReactNode) => void
  onOpenPlanAmplification?: (target: { planId?: string; customerId?: string }) => void
}) {
  const isAllCustomers = isAllCustomersScope(customerId)
  const warehouseOptions = useMemo(() => activeWarehouses(data), [data])
  const productOptions = useMemo(() => customerProducts(data, customerId), [data, customerId])
  const [form, setForm] = useState<PlanForm>(() => ({
    productId: productOptions[0]?.id ?? '',
    ...currentMonthPlanPeriod(),
    totalQtyTon: '',
    totalBoxQty: '',
  }))
  const [splits, setSplits] = useState<SplitForm[]>([])
  const [templateId, setTemplateId] = useState('')
  const [message, setMessage] = useState('')
  const [showPlanModal, setShowPlanModal] = useState(false)
  const [showTemplateManager, setShowTemplateManager] = useState(false)
  const [editingPlan, setEditingPlan] = useState<EditablePlan | null>(null)
  const [historyTarget, setHistoryTarget] = useState<OperationHistoryTarget | null>(null)
  const [busy, setBusy] = useState(false)
  const [forecastWarnings, setForecastWarnings] = useState<ForecastWarning[]>([])
  const [selectedCurrentPlanIds, setSelectedCurrentPlanIds] = useState<string[]>([])
  const [selectedExpiredPlanIds, setSelectedExpiredPlanIds] = useState<string[]>([])
  const [planBatchMode, setPlanBatchMode] = useState<Record<'current' | 'expired', boolean>>({ current: false, expired: false })
  const [bulkPlanTarget, setBulkPlanTarget] = useState<'current' | 'expired' | null>(null)
  const [bulkPlanEditIds, setBulkPlanEditIds] = useState<string[]>([])
  const [bulkPlanEditForm, setBulkPlanEditForm] = useState<BulkPlanEditForm>({ planStartDate: '', planEndDate: '' })
  const [savedPlanFilters, setSavedPlanFilters] = useState<SavedPlanFilters>(readSavedPlanFilters)
  const [planActionMenu, setPlanActionMenu] = useState<PlanActionMenuState | null>(null)
  const planActionMenuRef = useRef<HTMLDivElement | null>(null)
  const planActionMenuId = useId()
  const { confirm, confirmDialog } = useConfirmDialog()
  const canReadOperationHistory = user
    ? hasStokaPermission(user, 'system.operation_logs.read', ['admin', 'planner'])
    : false
  const canOpenPlanActionMenu = Boolean(onOpenPlanAmplification || canEdit || canReadOperationHistory)
  const templateFlow = useXlsxImport<TemplateImportSummary>({
    previewEndpoint: () => splitTemplateEndpoint('/api/customer-plan-split-templates/import/preview'),
    confirmEndpoint: () => splitTemplateEndpoint('/api/customer-plan-split-templates/import/confirm'),
    previewErrorFallback: '模板预检失败',
    confirmErrorFallback: '模板同步失败',
    onMessage: setMessage,
    bindingKey: customerId,
  })

  function splitTemplateEndpoint(path: string) {
    return `${path}?customerId=${encodeURIComponent(customerId)}`
  }
  const product = data.products.find((row) => row.id === form.productId)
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
  const boxWeightKg = String(product?.box_weight_kg ?? '')
  const resolvedTotalBoxes = form.totalBoxQty
    ? parsePositiveInt32Text(form.totalBoxQty, '计划总箱数')
    : resolveUniqueBoxQtyFromTon(form.totalQtyTon, boxWeightKg)
  const totalBoxes = resolvedTotalBoxes.ok
    ? ('value' in resolvedTotalBoxes ? resolvedTotalBoxes.value : resolvedTotalBoxes.boxQty)
    : 0
  const splitTotalQty = splits.reduce((sum, split) => sum + n(split.splitQtyTon), 0)
  const splitTotalBoxes = splits.reduce((sum, split) => {
    const parsed = parsePositiveInt32Text(split.splitBoxQty, '拆分箱数')
    return sum + (parsed.ok ? parsed.value : 0)
  }, 0)
  const templateOptions = useMemo(
    () => data.planSplitTemplates.filter((row) => row.customerId === customerId && row.status === 'active'),
    [data.planSplitTemplates, customerId],
  )
  const customerPlanRows = useMemo(
    () => planRowsForCustomerScope(data.customerPlans, customerId),
    [customerId, data.customerPlans],
  )
  const currentPlanRows = useMemo(
    () => prioritizeCustomerRows(customerPlanRows
      .filter((row) => row.lifecycleStatus !== 'expired')
      .sort((left, right) => `${right.planStartDate}${right.createdAt}`.localeCompare(`${left.planStartDate}${left.createdAt}`)), user),
    [customerPlanRows, user],
  )
  const expiredPlanRows = useMemo(
    () => prioritizeCustomerRows(customerPlanRows
      .filter((row) => row.lifecycleStatus === 'expired')
      .sort((left, right) => `${right.planStartDate}${right.createdAt}`.localeCompare(`${left.planStartDate}${left.createdAt}`)), user),
    [customerPlanRows, user],
  )
  const savedPlanProductOptions = useMemo(() => {
    const productIds = new Set(customerPlanRows.map((row) => row.productId))
    return data.products
      .filter((row) => productIds.has(row.id))
      .map((row) => ({ value: row.id, label: `${row.product_name}${row.specification ? ` ${row.specification}` : ''}` }))
  }, [customerPlanRows, data.products])
  const savedPlanMonthOptions = useMemo(() => {
    const months = [...new Set(customerPlanRows.map((row) => row.planStartDate.slice(0, 7)))].sort().reverse()
    return months.map((month) => ({
      value: month,
      label: formatPlanPeriod(`${month}-01`, monthEnd(`${month}-01`)),
    }))
  }, [customerPlanRows])
  const savedPlanWarehouseOptions = useMemo(() => {
    const warehouseIds = new Set(customerPlanRows.flatMap((row) => row.splits.map((split) => split.warehouseId)))
    return data.warehouses
      .filter((row) => warehouseIds.has(row.id))
      .map((row) => ({ value: row.id, label: row.warehouse_name }))
  }, [customerPlanRows, data.warehouses])
  const currentPlanIds = useMemo(() => currentPlanRows.map((row) => row.id), [currentPlanRows])
  const expiredPlanIds = useMemo(() => expiredPlanRows.map((row) => row.id), [expiredPlanRows])
  const currentPlanIdSet = useMemo(() => new Set(currentPlanIds), [currentPlanIds])
  const expiredPlanIdSet = useMemo(() => new Set(expiredPlanIds), [expiredPlanIds])
  const selectedCurrentVisiblePlanIds = useMemo(() => selectedCurrentPlanIds.filter((id) => currentPlanIdSet.has(id)), [currentPlanIdSet, selectedCurrentPlanIds])
  const selectedExpiredVisiblePlanIds = useMemo(() => selectedExpiredPlanIds.filter((id) => expiredPlanIdSet.has(id)), [expiredPlanIdSet, selectedExpiredPlanIds])
  const canSaveEditingPlan = editingPlan ? Boolean(
    editingPlan.customerId &&
    editingPlan.form.productId &&
    editingPlan.form.planStartDate &&
    editingPlan.form.planEndDate &&
    n(editingPlan.form.totalQtyTon) > 0 &&
    editingPlan.splits.some((split) => split.warehouseId && n(split.splitQtyTon) > 0),
  ) : false

  useEffect(() => {
    setEditingPlan(null)
    setShowPlanModal(false)
    setSelectedCurrentPlanIds([])
    setSelectedExpiredPlanIds([])
    setPlanBatchMode({ current: false, expired: false })
    setBulkPlanEditIds([])
    setPlanActionMenu(null)
  }, [customerId])

  useEffect(() => {
    if (form.productId && !productOptions.some((row) => row.id === form.productId)) {
      setForm((prev) => ({ ...prev, productId: productOptions[0]?.id ?? '' }))
    }
    setTemplateId('')
  }, [form.productId, productOptions])

  useEffect(() => {
    setSplits((prev) => {
      const existing = new Map(prev.map((row) => [row.warehouseId, row]))
      return warehouseOptions.map((warehouse) => ({
        warehouseId: warehouse.id,
        splitQtyTon: existing.get(warehouse.id)?.splitQtyTon ?? '',
        splitBoxQty: existing.get(warehouse.id)?.splitBoxQty ?? '',
      }))
    })
  }, [warehouseOptions])

  useEffect(() => {
    setSelectedCurrentPlanIds((current) => pruneSelection(current, currentPlanIds))
  }, [currentPlanIds])

  useEffect(() => {
    setSelectedExpiredPlanIds((current) => pruneSelection(current, expiredPlanIds))
  }, [expiredPlanIds])

  useEffect(() => {
    if (canEdit) return
    setBulkPlanTarget(null)
    setBulkPlanEditIds([])
    setPlanBatchMode({ current: false, expired: false })
    setSelectedCurrentPlanIds([])
    setSelectedExpiredPlanIds([])
    setEditingPlan(null)
    setShowPlanModal(false)
    setShowTemplateManager(false)
    setPlanActionMenu(null)
  }, [canEdit])

  useEffect(() => {
    const validFilters = {
      productId: savedPlanProductOptions.some((option) => option.value === savedPlanFilters.productId) ? savedPlanFilters.productId : '',
      month: savedPlanMonthOptions.some((option) => option.value === savedPlanFilters.month) ? savedPlanFilters.month : '',
      warehouseId: savedPlanWarehouseOptions.some((option) => option.value === savedPlanFilters.warehouseId) ? savedPlanFilters.warehouseId : '',
    }
    if (Object.keys(validFilters).some((key) => validFilters[key as keyof SavedPlanFilters] !== savedPlanFilters[key as keyof SavedPlanFilters])) {
      setSavedPlanFilters(validFilters)
    }
    replaceSearchParams(savedPlanFilterUpdates(validFilters))
  }, [savedPlanFilters, savedPlanProductOptions, savedPlanMonthOptions, savedPlanWarehouseOptions])

  useEffect(() => {
    const restoreFilters = () => setSavedPlanFilters(readSavedPlanFilters())
    window.addEventListener('popstate', restoreFilters)
    return () => window.removeEventListener('popstate', restoreFilters)
  }, [])

  const closePlanActionMenu = useCallback((restoreFocus = true) => {
    if (restoreFocus) planActionMenu?.trigger?.focus({ preventScroll: true })
    setPlanActionMenu(null)
  }, [planActionMenu])

  useEffect(() => {
    if (!bulkPlanTarget) return
    const selectedIds = bulkPlanTarget === 'current' ? selectedCurrentVisiblePlanIds : selectedExpiredVisiblePlanIds
    if (selectedIds.length > 0) return
    setBulkPlanTarget(null)
    setMessage('所选计划已在同步后消失，未应用批量修改')
  }, [bulkPlanTarget, selectedCurrentVisiblePlanIds, selectedExpiredVisiblePlanIds])

  function applyTemplateSplit(nextTemplateId: string, shouldAdjustTotalQtyTon: boolean) {
    const result = buildTemplateSplit(
      templateOptions.find((row) => row.id === nextTemplateId),
      warehouseOptions,
      form.totalQtyTon,
      form.totalBoxQty,
      boxWeightKg,
    )
    if (!result) return
    if ('error' in result) {
      setMessage(result.error ?? invalidSplitTemplateRatioMessage)
      return
    }
    setForm((prev) => ({
      ...prev,
      totalQtyTon: shouldAdjustTotalQtyTon ? result.adjustedTotalQtyTon : prev.totalQtyTon,
      totalBoxQty: String(result.wholeBoxes),
    }))
    setSplits(result.splits)
    setMessage('')
  }

  useEffect(() => {
    const result = buildTemplateSplit(
      templateOptions.find((row) => row.id === templateId),
      warehouseOptions,
      form.totalQtyTon,
      form.totalBoxQty,
      boxWeightKg,
    )
    if (!result) return
    if ('error' in result) {
      setMessage(result.error ?? invalidSplitTemplateRatioMessage)
      return
    }
    setSplits(result.splits)
    setMessage('')
  }, [boxWeightKg, form.totalBoxQty, form.totalQtyTon, templateId, templateOptions, warehouseOptions])

  function selectTemplate(nextTemplateId: string) {
    setTemplateId(nextTemplateId)
    if (!nextTemplateId) return
    if (!product || n(boxWeightKg) <= 0 || n(form.totalQtyTon) <= 0) {
      setMessage('请先选择 SKU 并填写计划总量')
      return
    }
    applyTemplateSplit(nextTemplateId, true)
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    try {
      const quantities = preparePlanQuantities(form, splits, boxWeightKg)
      const result = await postJson<CustomerPlanSaveResponse>('/api/customer-plans', {
        customerId,
        ...form,
        ...quantities,
      })
      setForecastWarnings(result.forecastWarnings ?? [])
      await reload()
      setForm((prev) => ({ ...prev, totalQtyTon: '', totalBoxQty: '' }))
      setSplits((prev) => prev.map((split) => ({ ...split, splitQtyTon: '', splitBoxQty: '' })))
      setShowPlanModal(false)
      setMessage('客户计划已保存')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  function selectedPlanIdsFor(target: 'current' | 'expired') {
    return target === 'current' ? selectedCurrentVisiblePlanIds : selectedExpiredVisiblePlanIds
  }

  function setSelectedPlanIds(target: 'current' | 'expired', update: (current: string[]) => string[]) {
    if (target === 'current') setSelectedCurrentPlanIds(update)
    else setSelectedExpiredPlanIds(update)
  }

  async function saveBulkPlanEdit(event: React.FormEvent) {
    event.preventDefault()
    if (!canEdit || !bulkPlanTarget) return
    const ids = bulkPlanEditIds
    const patch: Record<string, string> = {}
    if (bulkPlanEditForm.planStartDate) patch.planStartDate = bulkPlanEditForm.planStartDate
    if (bulkPlanEditForm.planEndDate) patch.planEndDate = bulkPlanEditForm.planEndDate
    if (!Object.keys(patch).length) {
      setMessage('请至少填写一项需要修改的计划字段')
      return
    }
    setMessage('')
    setBusy(true)
    try {
      const result = await requestJson<CustomerPlanBulkSaveResponse>('/api/customer-plans/bulk-update', {
        method: 'POST',
        body: JSON.stringify({ ids, patch }),
      })
      setForecastWarnings(result.forecastWarnings ?? [])
      await reload()
      setSelectedPlanIds(bulkPlanTarget, () => [])
      setBulkPlanEditIds([])
      setBulkPlanTarget(null)
      setMessage(`已修改 ${ids.length} 条客户计划`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '批量修改失败')
    } finally {
      setBusy(false)
    }
  }

  function startEditPlan(row: CustomerPlanRow) {
    const splitByWarehouse = new Map(row.splits.map((split) => [split.warehouseId, split]))
    setEditingPlan({
      id: row.id,
      customerId: row.customerId,
      form: {
        productId: row.productId,
        planStartDate: row.planStartDate,
        planEndDate: row.planEndDate,
        totalQtyTon: String(row.totalQtyTon ?? ''),
        totalBoxQty: String(row.totalBoxQty ?? ''),
      },
      splits: warehouseOptions.map((warehouse) => ({
        warehouseId: warehouse.id,
        splitQtyTon: splitByWarehouse.get(warehouse.id)?.splitQtyTon ?? '',
        splitBoxQty: String(splitByWarehouse.get(warehouse.id)?.splitBoxQty ?? ''),
      })),
    })
    setMessage('')
  }

  function updateEditingPlanForm(patch: Partial<PlanForm>) {
    setEditingPlan((prev) => prev ? { ...prev, form: { ...prev.form, ...patch } } : prev)
  }

  function updateEditingPlanSplit(warehouseId: string, patch: Partial<SplitForm>) {
    setEditingPlan((prev) => prev
      ? {
          ...prev,
          splits: prev.splits.map((split) => split.warehouseId === warehouseId ? { ...split, ...patch } : split),
        }
      : prev)
  }

  async function saveEditingPlan() {
    if (!editingPlan) return
    setMessage('')
    const editingProduct = data.products.find((row) => row.id === editingPlan.form.productId)
    const editingBoxWeightKg = String(editingProduct?.box_weight_kg ?? '')
    setBusy(true)
    try {
      const quantities = preparePlanQuantities(editingPlan.form, editingPlan.splits, editingBoxWeightKg)
      const result = await patchJson<CustomerPlanSaveResponse>(`/api/customer-plans/${editingPlan.id}`, {
        customerId: editingPlan.customerId,
        ...editingPlan.form,
        ...quantities,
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

  function openPlanActionMenu(plan: CustomerPlanRow, position?: { clientX?: number; clientY?: number; rowElement?: HTMLTableRowElement; trigger?: 'keyboard' | 'pointer' }) {
    const anchor = position?.rowElement?.getBoundingClientRect()
    const left = position?.clientX ?? anchor?.left ?? 12
    const top = position?.clientY ?? anchor?.bottom ?? 12
    setPlanActionMenu({ plan, left, top, trigger: position?.rowElement, keyboardTriggered: position?.trigger === 'keyboard' })
  }

  function planMetrics(split: CustomerPlanRow['splits'][number] | null, plan: CustomerPlanRow) {
    const persistedPct = Number(plan.amplificationPct ?? 100)
    const amplificationPct = Number.isFinite(persistedPct) && persistedPct >= 100 ? persistedPct : 100
    const hasRemainingQuantity = split?.remainingQtyTon !== undefined && split?.remainingQtyTon !== null && split?.remainingQtyTon !== ''
    const remainingQtyTon = hasRemainingQuantity ? n(split?.remainingQtyTon) : null
    const extraQtyTon = remainingQtyTon === null ? null : Number((remainingQtyTon * (amplificationPct / 100 - 1)).toFixed(6))
    return {
      original: split ? ton(split.splitQtyTon) : '待拆分',
      remaining: remainingQtyTon === null ? '待确认' : ton(remainingQtyTon),
      adjusted: remainingQtyTon === null || extraQtyTon === null ? '待确认' : ton(remainingQtyTon + extraQtyTon),
      extra: extraQtyTon === null ? '待确认' : `+${ton(extraQtyTon)}`,
    }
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
    const confirmed = await confirm({
      title: '确认同步分摊模板',
      message: `确认同步 ${templateFlow.preview.summary.templateCount} 个分摊模板？`,
      impact: templateFlow.preview.summary.overwriteTemplates > 0
        ? [`将覆盖 ${templateFlow.preview.summary.overwriteTemplates} 个同名模板。`]
        : undefined,
      confirmLabel: '同步模板',
    })
    if (!confirmed) return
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

  function renderPlanTable(planRows: CustomerPlanRow[], empty: string, target: 'current' | 'expired') {
    const matchingRows = flatPlanWarehouseRows(planRows).filter((row) => {
      if (savedPlanFilters.productId && row.plan.productId !== savedPlanFilters.productId) return false
      if (savedPlanFilters.month && row.plan.planStartDate.slice(0, 7) !== savedPlanFilters.month) return false
      if (savedPlanFilters.warehouseId && row.split?.warehouseId !== savedPlanFilters.warehouseId) return false
      return true
    })
    const firstVisiblePlanRows = new Set<string>()
    const tableRows = matchingRows.map((row) => {
      const isPlanFirstRow = !firstVisiblePlanRows.has(row.planId)
      firstVisiblePlanRows.add(row.planId)
      return { ...row, isPlanFirstRow }
    })
    const visibleIds = [...new Set(tableRows.map((row) => row.planId))]
    const selectedIds = selectedPlanIdsFor(target).filter((id) => visibleIds.includes(id))
    const selectedIdSet = new Set(selectedIds)
    const allSelected = visibleIds.length > 0 && selectedIds.length === visibleIds.length
    const isBatchMode = planBatchMode[target]
    return (
      <div className="plan-table-mode">
        {canEdit ? (
          <div className="plan-table-mode__actions">
            <Button
              disabled={Boolean(editingPlan) || Boolean(bulkPlanTarget)}
              onClick={() => {
                setPlanBatchMode((current) => ({ ...current, [target]: !current[target] }))
                if (isBatchMode) setSelectedPlanIds(target, () => [])
              }}
            >
              {isBatchMode ? '退出批量操作' : '批量操作'}
            </Button>
            {isBatchMode ? <span className="plan-table-mode__hint">仅支持批量修改；计划删除请在飞书完成后同步。</span> : null}
          </div>
        ) : null}
        <DataTable
        ariaLabel={target === 'current' ? '已保存计划' : '历史计划'}
        rows={tableRows}
        empty={empty}
        controlsPosition="bottom"
        bulkSelection={canEdit && isBatchMode ? {
          selectAllLabel: target === 'current' ? '选择全部当前计划' : '选择全部历史计划',
          selectedCount: selectedIds.length,
          totalCount: visibleIds.length,
          allSelected,
          disabled: !visibleIds.length || Boolean(editingPlan) || Boolean(bulkPlanTarget),
          onToggleAll: () => setSelectedPlanIds(target, (current) => toggleAllSelection(current, visibleIds)),
          actions: [
            { key: 'edit-plans', label: '修改所选计划', icon: <Edit3 size={15} />, disabled: !selectedIds.length || busy || Boolean(editingPlan), onClick: () => {
              setBulkPlanEditForm({ planStartDate: '', planEndDate: '' })
              setBulkPlanEditIds(selectedIds)
              setBulkPlanTarget(target)
            } },
          ],
        } : undefined}
        rowClassName={(row) => {
          const planRow = row as SavedPlanWarehouseRow
          return [
            planRow.plan.lifecycleStatus === 'expired' ? 'data-row--muted' : undefined,
            planRow.isPlanFirstRow ? 'plan-warehouse-row--first' : undefined,
          ].filter(Boolean).join(' ') || undefined
        }}
        rowPopupState={canOpenPlanActionMenu ? (row) => ({ hasPopup: 'menu', expanded: planActionMenu?.plan.id === (row as SavedPlanWarehouseRow).planId, controls: planActionMenu ? planActionMenuId : undefined }) : undefined}
        onRowClick={canOpenPlanActionMenu ? (row, meta) => openPlanActionMenu((row as SavedPlanWarehouseRow).plan, meta) : undefined}
        onRowContextMenu={canOpenPlanActionMenu ? (row, meta?: DataTableRowClickMeta) => openPlanActionMenu((row as SavedPlanWarehouseRow).plan, meta) : undefined}
        columns={[
          ...(canEdit && isBatchMode ? [{ key: 'select', title: '选择', width: 'compact-control' as const, render: (row: Record<string, unknown>) => {
            const planRow = row as SavedPlanWarehouseRow
            return planRow.isPlanFirstRow
              ? <Checkbox ariaLabel={`选择客户计划：${data.customers.find((customer) => customer.id === planRow.plan.customerId)?.customer_name ?? '客户待确认'} · ${formatPlanPeriod(planRow.plan.planStartDate, planRow.plan.planEndDate)} · ${productName(data, planRow.plan.productId)}`} checked={selectedIdSet.has(planRow.planId)} disabled={Boolean(editingPlan) || Boolean(bulkPlanTarget)} onCheckedChange={() => setSelectedPlanIds(target, (current) => toggleSelection(current, planRow.planId))} />
              : <span className="plan-selection-placeholder" aria-hidden="true" />
          } }] : []),
          { key: 'plan', title: '客户 / 计划', width: 'identity', render: (row) => {
            const planRow = row as SavedPlanWarehouseRow
            if (!planRow.isPlanFirstRow) return null
            const product = data.products.find((productRow) => productRow.id === planRow.plan.productId)
            return (
              <div className="plan-identity-cell">
                <strong className="plan-customer-name">{data.customers.find((customer) => customer.id === planRow.plan.customerId)?.customer_name ?? '客户待确认'}</strong>
                <span>{formatPlanPeriod(planRow.plan.planStartDate, planRow.plan.planEndDate)}</span>
                <span className="plan-product-name">{productName(data, planRow.plan.productId)}{product?.specification ? <small>· {product.specification}</small> : null}</span>
              </div>
            )
          } },
          { key: 'warehouse', title: '仓库', groupTitle: '大仓拆分', width: 'identity', render: (row) => {
            const planRow = row as SavedPlanWarehouseRow
            return planRow.split ? warehouseName(data, planRow.split.warehouseId) : '尚未拆分'
          } },
          { key: 'original', title: '原始计划', titleContent: <>原始计划 <small className="plan-metric-unit">吨</small></>, groupTitle: '大仓拆分', width: 'quantity', render: (row) => planMetrics((row as SavedPlanWarehouseRow).split, (row as SavedPlanWarehouseRow).plan).original },
          { key: 'remaining', title: '剩余计划', titleContent: <>剩余计划 <small className="plan-metric-unit">吨</small></>, groupTitle: '放大预测', width: 'quantity', render: (row) => planMetrics((row as SavedPlanWarehouseRow).split, (row as SavedPlanWarehouseRow).plan).remaining },
          { key: 'ratio', title: '放大比例', titleContent: <>放大比例 <small className="plan-metric-unit">%</small></>, groupTitle: '放大预测', width: 'quantity', render: (row) => {
            const planRow = row as SavedPlanWarehouseRow
            const ratio = Number(planRow.plan.amplificationPct ?? 100)
            const label = `${Number.isFinite(ratio) && ratio >= 100 ? ratio.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) : '100'}%`
            return onOpenPlanAmplification ? <TextAction onClick={() => onOpenPlanAmplification({ planId: planRow.plan.id, customerId: planRow.plan.customerId })}>{label}</TextAction> : label
          } },
          { key: 'adjusted', title: '调整后剩余', titleContent: <>调整后剩余 <small className="plan-metric-unit">吨</small></>, groupTitle: '放大预测', width: 'quantity', render: (row) => planMetrics((row as SavedPlanWarehouseRow).split, (row as SavedPlanWarehouseRow).plan).adjusted },
          { key: 'extra', title: '放大新增', titleContent: <>放大新增 <small className="plan-metric-unit">吨</small></>, groupTitle: '放大预测', width: 'quantity', render: (row) => planMetrics((row as SavedPlanWarehouseRow).split, (row as SavedPlanWarehouseRow).plan).extra },
          { key: 'lifecycle', title: '状态 / 接管', groupTitle: '状态', width: 'status', render: (row) => {
            const planRow = row as SavedPlanWarehouseRow
            return planRow.isPlanFirstRow ? <div className="plan-identity-cell">{lifecycleCell(planRow.plan)}{takeoverCell(planRow.plan)}</div> : null
          } },
        ]}
        />
        <div className="plan-table-filters" role="group" aria-label={target === 'current' ? '已保存计划筛选' : '历史计划筛选'}>
          <ChoiceSelectControl label="产品" ariaLabel={target === 'current' ? '筛选计划产品' : '筛选历史计划产品'} selectedValues={savedPlanFilters.productId ? [savedPlanFilters.productId] : []} onSelectedValuesChange={(values) => setSavedPlanFilters((current) => ({ ...current, productId: values[0] ?? '' }))} options={savedPlanProductOptions} allLabel="全部产品" />
          <ChoiceSelectControl label="月份" ariaLabel={target === 'current' ? '筛选计划月份' : '筛选历史计划月份'} selectedValues={savedPlanFilters.month ? [savedPlanFilters.month] : []} onSelectedValuesChange={(values) => setSavedPlanFilters((current) => ({ ...current, month: values[0] ?? '' }))} options={savedPlanMonthOptions} allLabel="全部月份" />
          <ChoiceSelectControl label="仓库" ariaLabel={target === 'current' ? '筛选计划仓库' : '筛选历史计划仓库'} selectedValues={savedPlanFilters.warehouseId ? [savedPlanFilters.warehouseId] : []} onSelectedValuesChange={(values) => setSavedPlanFilters((current) => ({ ...current, warehouseId: values[0] ?? '' }))} options={savedPlanWarehouseOptions} allLabel="全部仓库" />
        </div>
      </div>
    )
  }

  const headerActions = useMemo(() => {
    if (!canEdit && !onOpenPlanAmplification) return null
    return (
      <>
        {onOpenPlanAmplification ? (
          <Button icon={<ZoomIn size={15} />} onClick={() => onOpenPlanAmplification({ customerId: isAllCustomers ? undefined : customerId })}>
            {canEdit ? '计划放大设置' : '查看计划放大设置'}
          </Button>
        ) : null}
        {canEdit && !isAllCustomers ? (
          <>
            <Button
              icon={<Settings size={15} />}
              onClick={() => {
                templateFlow.reset()
                setShowTemplateManager(true)
              }}
            >
              管理分摊模板
            </Button>
            <Button icon={<Plus size={15} />} variant="primary" onClick={() => setShowPlanModal(true)}>新增计划</Button>
          </>
        ) : null}
      </>
    )
  }, [canEdit, customerId, isAllCustomers, onOpenPlanAmplification])

  useLayoutEffect(() => {
    onHeaderActions?.(headerActions)
    return () => onHeaderActions?.(null)
  }, [headerActions, onHeaderActions])

  return (
    <>
      <Message value={message} />
      <FloatingPopover
          anchorPoint={planActionMenu ? { x: planActionMenu.left ?? 12, y: planActionMenu.top ?? 12 } : undefined}
          className="plan-row-menu"
          contentRef={planActionMenuRef}
          id={planActionMenuId}
          initialFocus={planActionMenu?.keyboardTriggered ?? false}
          label="计划操作菜单"
          open={Boolean(planActionMenu)}
          role="menu"
          width={240}
          onClose={() => closePlanActionMenu()}
        >
          {planActionMenu ? <>{canEdit ? (
            <Button
              disabled={Boolean(editingPlan) || busy || Boolean(bulkPlanTarget)}
              icon={<Edit3 size={15} />}
              onClick={() => {
                startEditPlan(planActionMenu.plan)
                closePlanActionMenu()
              }}
              role="menuitem"
            >
              编辑计划
            </Button>
          ) : null}
          {onOpenPlanAmplification ? (
            <Button
              icon={<ZoomIn size={15} />}
              onClick={() => {
                onOpenPlanAmplification({ planId: planActionMenu.plan.id, customerId: planActionMenu.plan.customerId })
                closePlanActionMenu()
              }}
              role="menuitem"
            >
              计划放大
            </Button>
          ) : null}
          <PermissionGate allowed={canReadOperationHistory}>
            <Button
              icon={<History size={15} />}
              onClick={() => {
                setHistoryTarget({ objectType: 'customer_plan', objectId: planActionMenu.plan.id, title: '客户计划操作历史' })
                closePlanActionMenu()
              }}
              role="menuitem"
            >
              查看计划历史
            </Button>
          </PermissionGate>
          <p>计划删除请在飞书完成后同步。</p>
          </> : null}
        </FloatingPopover>
      <Modal title="分摊模板管理" open={showTemplateManager} onClose={() => setShowTemplateManager(false)}>
          <Stack compact>
            <DataTable
              rows={templateOptions as unknown as Record<string, unknown>[]}
              empty="当前客户暂无分摊模板"
              columns={[
                { key: 'name', title: '模板名称', width: 'identity', render: (row) => String(row.templateName ?? '') },
                { key: 'lines', title: '大仓比例', width: 'wide-content', render: (row) => (
                  <ChipList>
                    {(row as unknown as CustomerPlanSplitTemplateRow).lines.map((line) => (
                      <Chip key={line.id}>
                        {warehouseName(data, line.warehouseId)} {Number(line.splitRatioPct).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}%
                      </Chip>
                    ))}
                  </ChipList>
                ) },
                { key: 'action', title: '操作', width: 'actions', render: (row) => (
                  <TextAction danger icon={<Trash2 size={13} />} onClick={() => void deleteTemplate(row as unknown as CustomerPlanSplitTemplateRow)}>
                    删除
                  </TextAction>
                ) },
              ]}
            />
            <ImportForm
              busy={templateFlow.busy}
              busyLabel="正在核对分摊模板…"
              confirmDisabled={!templateFlow.preview || templateFlow.preview.summary.errorRows > 0 || templateFlow.preview.summary.templateCount === 0}
              errors={templateFlow.preview?.errors}
              file={templateFlow.file}
              fileLabel="分摊模板文件"
              filePlaceholder="请选择按当前客户分摊模板填写后的 XLSX 文件"
              previewIcon={<Upload size={15} />}
              previewLabel="重新预检"
              showPreviewAction={Boolean(templateFlow.file && templateFlow.previewStatus === 'error')}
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
              onPreview={() => void templateFlow.runPreview()}
            />
          </Stack>
        </Modal>
        <Modal title="修改所选计划" open={Boolean(bulkPlanTarget)} onClose={() => {
          if (!busy) {
            setBulkPlanTarget(null)
            setBulkPlanEditIds([])
          }
        }}>
          <FormGrid onSubmit={(event) => void saveBulkPlanEdit(event)}>
            <FormSummary>共同修改当前表中已选择的 {bulkPlanEditIds.length} 条计划；留空字段不会修改。</FormSummary>
            <Field label="计划开始" type="date" value={bulkPlanEditForm.planStartDate} onChange={(planStartDate) => setBulkPlanEditForm((current) => ({ ...current, planStartDate }))} />
            <Field label="计划结束" type="date" value={bulkPlanEditForm.planEndDate} onChange={(planEndDate) => setBulkPlanEditForm((current) => ({ ...current, planEndDate }))} />
            <FormActions><Button disabled={busy} type="submit" variant="primary">修改所选计划</Button><Button disabled={busy} onClick={() => { setBulkPlanTarget(null); setBulkPlanEditIds([]) }}>取消</Button></FormActions>
          </FormGrid>
        </Modal>
        <Modal className="plan-entry-modal" title="新增计划" open={showPlanModal} onClose={() => setShowPlanModal(false)}>
          <div className="plan-entry-layout plan-entry-layout--modal">
            <div className="plan-entry-form-pane">
              <Panel title="计划信息" titleHint="每次录入一个客户的一个 SKU；选择分摊模板后按整包装数拆分，吨数随 SKU 包装规格换算">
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
                  <label className="field">
                    <span>计划总量吨</span>
                    <input required aria-label="计划总量吨" type="number" min="0.001" max="999999999.999" step="0.001" value={form.totalQtyTon} onBlur={() => applyTemplateSplit(templateId, true)} onChange={(event) => setForm({ ...form, totalQtyTon: event.target.value, totalBoxQty: '' })} />
                  </label>
                  <label className="field">
                    <span>计划总包装数</span>
                    <input aria-label="计划总包装数" type="number" min="1" max="2147483647" step="1" value={form.totalBoxQty} onChange={(event) => setForm({ ...form, totalBoxQty: event.target.value })} />
                  </label>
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
                    总包装数：<strong>{totalBoxes > 0 ? totalBoxes.toLocaleString('zh-CN') : '-'}</strong>
                    <span>已拆分 {ton(splitTotalQty)} 吨 / {splitTotalBoxes.toLocaleString('zh-CN')} 个整包装</span>
                  </FormSummary>
                  <FormActions>
                    <Button icon={<Plus size={15} />} type="submit" variant="primary">保存客户计划</Button>
                    <Button onClick={() => setShowPlanModal(false)}>取消</Button>
                  </FormActions>
                </FormGrid>
              </Panel>
            </div>
            <div className="plan-entry-side-pane">
              <Panel title="大仓拆分" titleHint="客户计划直接拆到港口大仓；保存后会显示每个大仓放大量和总放大量">
                <DataTable
                  rows={splits as unknown as Record<string, unknown>[]}
                  columns={[
                    { key: 'warehouse', title: '港口大仓', width: 'identity', render: (row) => warehouseName(data, String(row.warehouseId)) },
                    { key: 'qty', title: '拆分吨数', width: 'quantity', render: (row) => (
                      <input
                        className="table-input table-input--number"
                        aria-label={`${warehouseName(data, String(row.warehouseId))}拆分吨数`}
                        type="number"
                        min="0.001"
                        max="999999999.999"
                        step="0.001"
                        value={String(row.splitQtyTon ?? '')}
                        onChange={(event) => {
                          const warehouseId = String(row.warehouseId)
                          setSplits((prev) => prev.map((split) => split.warehouseId === warehouseId
                            ? { ...split, splitQtyTon: event.target.value, splitBoxQty: '' }
                            : split))
                        }}
                      />
                    ) },
                    { key: 'box', title: '整包装数', width: 'quantity', render: (row) => (
                      <input
                        className="table-input table-input--number"
                        aria-label={`${warehouseName(data, String(row.warehouseId))}拆分整包装数`}
                        type="number"
                        min="1"
                        max="2147483647"
                        step="1"
                        value={String(row.splitBoxQty ?? '')}
                        onChange={(event) => {
                          const warehouseId = String(row.warehouseId)
                          setSplits((prev) => prev.map((split) => split.warehouseId === warehouseId ? { ...split, splitBoxQty: event.target.value } : split))
                        }}
                      />
                    ) },
                  ]}
                />
              </Panel>
            </div>
          </div>
        </Modal>
        <Modal className="plan-entry-modal" title="编辑计划" open={Boolean(editingPlan)} onClose={() => setEditingPlan(null)}>
          {editingPlan ? (
            <div className="plan-entry-layout plan-entry-layout--modal">
              <div className="plan-entry-form-pane">
                <Panel title="计划信息" titleHint="编辑已保存计划会同步刷新远期库存预警">
                  <FormGrid onSubmit={(event) => {
                    event.preventDefault()
                    void saveEditingPlan()
                  }}>
                    <div className="field choice-select-field field--wide">
                      <span>需求首选 SKU</span>
                      <ChoiceSelectControl
                        label="需求首选 SKU"
                        ariaLabel="编辑需求首选 SKU"
                        selectedValues={editingPlan.form.productId ? [editingPlan.form.productId] : []}
                        onSelectedValuesChange={(values) => updateEditingPlanForm({ productId: values[0] ?? '' })}
                        options={customerProducts(data, editingPlan.customerId).map((productRow) => ({ value: productRow.id, label: productLabel(productRow) }))}
                        allLabel="请选择"
                      />
                    </div>
                    <Field label="编辑计划开始" required type="date" value={editingPlan.form.planStartDate} onChange={(planStartDate) => updateEditingPlanForm({ planStartDate })} />
                    <Field label="编辑计划结束" required type="date" value={editingPlan.form.planEndDate} onChange={(planEndDate) => updateEditingPlanForm({ planEndDate })} />
                    <label className="field">
                      <span>编辑计划总量吨</span>
                      <input required aria-label="编辑计划总量吨" type="number" min="0.001" max="999999999.999" step="0.001" value={editingPlan.form.totalQtyTon} onChange={(event) => updateEditingPlanForm({ totalQtyTon: event.target.value, totalBoxQty: '' })} />
                    </label>
                    <label className="field">
                      <span>编辑计划总包装数</span>
                      <input aria-label="编辑计划总包装数" type="number" min="1" max="2147483647" step="1" value={editingPlan.form.totalBoxQty} onChange={(event) => updateEditingPlanForm({ totalBoxQty: event.target.value })} />
                    </label>
                    <FormActions>
                      <Button disabled={!canSaveEditingPlan || busy} icon={<Save size={15} />} type="submit" variant="primary">保存计划</Button>
                      <Button onClick={() => setEditingPlan(null)}>取消</Button>
                    </FormActions>
                  </FormGrid>
                </Panel>
              </div>
              <div className="plan-entry-side-pane">
                <Panel title="大仓拆分" titleHint="按港口大仓维护拆分吨数">
                  <DataTable
                    rows={editingPlan.splits as unknown as Record<string, unknown>[]}
                    columns={[
                      { key: 'warehouse', title: '港口大仓', width: 'identity', render: (row) => warehouseName(data, String(row.warehouseId)) },
                      { key: 'qty', title: '拆分吨数', width: 'quantity', render: (row) => {
                        const warehouseId = String(row.warehouseId)
                        const label = warehouseName(data, warehouseId)
                        return (
                          <input
                            className="table-input table-input--number"
                            aria-label={`编辑${label}拆分吨数`}
                            type="number"
                            min="0.001"
                            max="999999999.999"
                            step="0.001"
                            value={String(row.splitQtyTon ?? '')}
                            onChange={(event) => updateEditingPlanSplit(warehouseId, { splitQtyTon: event.target.value, splitBoxQty: '' })}
                          />
                        )
                      } },
                      { key: 'box', title: '整包装数', width: 'quantity', render: (row) => {
                        const warehouseId = String(row.warehouseId)
                        const label = warehouseName(data, warehouseId)
                        return (
                          <input
                            className="table-input table-input--number"
                            aria-label={`编辑${label}拆分整包装数`}
                            type="number"
                            min="1"
                            max="2147483647"
                            step="1"
                            value={String(row.splitBoxQty ?? '')}
                            onChange={(event) => updateEditingPlanSplit(warehouseId, { splitBoxQty: event.target.value })}
                          />
                        )
                      } },
                    ]}
                  />
                </Panel>
              </div>
            </div>
          ) : null}
        </Modal>
        {historyTarget ? <OperationHistoryDialog target={historyTarget} onClose={() => setHistoryTarget(null)} /> : null}
        {confirmDialog}
        {forecastWarnings.length > 0 ? (
          <Panel title="远期库存预警" titleHint="保存计划后若触发远期缺口，直接在页面内给出处理建议">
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
                  { key: 'date', title: '缺口日期', width: 'date', render: (row) => String(row.shortageDate ?? '-') },
                  { key: 'warehouse', title: '仓库', width: 'identity', render: (row) => String(row.warehouseName ?? row.warehouseId ?? '-') },
                  { key: 'product', title: '产品', width: 'identity', render: (row) => String(row.productName ?? row.productId ?? '-') },
                  { key: 'qty', title: '缺口吨数', width: 'quantity', render: (row) => ton(row.shortageQtyTon) },
                  { key: 'action', title: '生产/船期安排建议', width: 'wide-content', render: (row) => String(row.suggestedAction ?? '-') },
                ]}
              />
            </Stack>
          </Panel>
        ) : null}
        <div id={PLAN_TABLE_PANEL_ID}>
          <Panel title="已保存计划" titleHint="调整后剩余表示预测需求，不是实际库存。计划删除请在飞书完成后同步。">
            {renderPlanTable(currentPlanRows, '当前客户暂无有效计划', 'current')}
          </Panel>
          {expiredPlanRows.length > 0 ? (
            <CollapsiblePanel title={`历史计划（${expiredPlanRows.length}）`} titleHint="已过期计划默认折叠，保留为历史对比">
              {renderPlanTable(expiredPlanRows, '当前客户暂无历史计划', 'expired')}
            </CollapsiblePanel>
          ) : null}
        </div>
    </>
  )
}
