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
  PageActions,
  SelectField,
  Stack,
  TableControlSummary,
  TableFilterNumber,
  TableFilterSelect,
  TextAction,
  type DataTableColumn,
  type TableFilterChip,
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
import { createPlanAchievementReader, type PlanAchievement } from './planAchievement'
import {
  defaultPlanTableSorts,
  filterAndSortPlanRows,
  isPlanTableFilterActive,
  planTableStateUpdates,
  readPlanTableState,
  type PlanTableFilters,
  type PlanTableRow,
  type PlanTableSortField,
} from '../../planTableControls'
import { isNumberFilterActive } from '../../tableColumnFilters'
import { createTableSortChips, moveTableSort, nextTableSort, removeTableSort, sameTableSortStack, tableSortLabelFromColumns } from '../../tableControls'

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

type FlatPlanWarehouseRow = {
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

function flatPlanWarehouseRows(planRows: CustomerPlanRow[]): FlatPlanWarehouseRow[] {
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
  canReadOrders = false,
  onHeaderActions,
  onOpenPlanAmplification,
}: {
  data: AppData
  reload: () => Promise<void>
  user?: User
  customerId: string
  canEdit?: boolean
  canReadOrders?: boolean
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
  const [planTableState, setPlanTableState] = useState(readPlanTableState)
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
    return `当前客户参考配置：主要产品 ${product.product_name}，备选产品 ${acceptedCoverageProducts.slice(1).map((row) => row.product_name).join('、')}。备选配置仅供参考，当前预测和缺口计算按产品独立计算，不自动替代。`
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
  const planAchievementReader = useMemo(
    () => createPlanAchievementReader(data.actualPickups, canReadOrders),
    [canReadOrders, data.actualPickups],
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
  const savedPlanCustomerOptions = useMemo(() => {
    const customerIds = new Set(customerPlanRows.map((row) => row.customerId))
    return data.customers
      .filter((row) => customerIds.has(row.id))
      .map((row) => ({ value: row.id, label: row.customer_name }))
  }, [customerPlanRows, data.customers])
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
  const savedPlanLifecycleOptions = useMemo(() => {
    const statuses = [...new Set(customerPlanRows.map((row) => row.lifecycleStatus ?? 'unknown'))]
    return statuses.map((value) => ({
      value,
      label: value === 'unknown' ? '待确认' : optionLabel(planLifecycleOptions, value),
    }))
  }, [customerPlanRows])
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
    const knownValues = {
      customerIds: new Set(savedPlanCustomerOptions.map((option) => option.value)),
      productIds: new Set(savedPlanProductOptions.map((option) => option.value)),
      months: new Set(savedPlanMonthOptions.map((option) => option.value)),
      warehouseIds: new Set(savedPlanWarehouseOptions.map((option) => option.value)),
      lifecycleStatuses: new Set(savedPlanLifecycleOptions.map((option) => option.value)),
    }
    const normalizedFilters: PlanTableFilters = {
      ...planTableState.filters,
      customerIds: planTableState.filters.customerIds.filter((value) => knownValues.customerIds.has(value)),
      productIds: planTableState.filters.productIds.filter((value) => knownValues.productIds.has(value)),
      months: planTableState.filters.months.filter((value) => knownValues.months.has(value)),
      warehouseIds: planTableState.filters.warehouseIds.filter((value) => knownValues.warehouseIds.has(value)),
      lifecycleStatuses: planTableState.filters.lifecycleStatuses.filter((value) => knownValues.lifecycleStatuses.has(value)),
    }
    if (JSON.stringify(normalizedFilters) !== JSON.stringify(planTableState.filters)) {
      setPlanTableState((current) => ({ ...current, filters: normalizedFilters }))
    }
    replaceSearchParams(planTableStateUpdates(normalizedFilters, planTableState.sort))
  }, [planTableState, savedPlanCustomerOptions, savedPlanLifecycleOptions, savedPlanMonthOptions, savedPlanProductOptions, savedPlanWarehouseOptions])

  useEffect(() => {
    const restoreFilters = () => setPlanTableState(readPlanTableState())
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
          整份计划已叫货 {ton(row.orderedQtyTon ?? 0)} 吨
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
    const originalQuantity = split && split.splitQtyTon !== undefined && split.splitQtyTon !== null && split.splitQtyTon !== ''
      ? Number(split.splitQtyTon)
      : null
    const originalQtyTon = originalQuantity !== null && Number.isFinite(originalQuantity) ? originalQuantity : null
    const hasRemainingQuantity = split?.remainingQtyTon !== undefined && split?.remainingQtyTon !== null && split?.remainingQtyTon !== ''
    const remainingQtyTon = hasRemainingQuantity ? n(split?.remainingQtyTon) : null
    const knownQuantity = (value: string | undefined) => value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null
    const adjustedQtyTon = remainingQtyTon === null ? null : knownQuantity(split?.adjustedQtyTon)
    const extraQtyTon = adjustedQtyTon === null ? null : knownQuantity(split?.extraQtyTon)
    return {
      originalQtyTon,
      remainingQtyTon,
      adjustedQtyTon,
      extraQtyTon,
      amplificationPct,
      original: split ? originalQtyTon === null ? '待确认' : ton(originalQtyTon) : '待拆分',
      remaining: remainingQtyTon === null ? '待确认' : ton(remainingQtyTon),
      adjusted: adjustedQtyTon === null ? '待确认' : ton(adjustedQtyTon),
      extra: extraQtyTon === null ? '待确认' : `${extraQtyTon >= 0 ? '+' : ''}${ton(extraQtyTon)}`,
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
    const tableRows = filterAndSortPlanRows(
      flatPlanWarehouseRows(planRows).map((row): PlanTableRow => {
        const metrics = planMetrics(row.split, row.plan)
        const achievement = planAchievementReader.forSplit(row.plan, row.split)
        return {
          ...row,
          customerName: data.customers.find((customer) => customer.id === row.plan.customerId)?.customer_name ?? '客户待确认',
          productName: productName(data, row.plan.productId),
          warehouseName: row.split ? warehouseName(data, row.split.warehouseId) : '尚未拆分',
          lifecycleStatus: row.plan.lifecycleStatus ?? 'unknown',
          originalQtyTon: metrics.originalQtyTon,
          remainingQtyTon: metrics.remainingQtyTon,
          adjustedQtyTon: metrics.adjustedQtyTon,
          extraQtyTon: metrics.extraQtyTon,
          amplificationPct: metrics.amplificationPct,
          achievementOriginalQtyTon: achievement.originalQtyTon,
          achievementOrderedQtyTon: achievement.orderedQtyTon,
          achievementRatePct: achievement.ratePct,
        }
      }),
      planTableState,
    )
    const visibleIds = [...new Set(tableRows.map((row) => row.planId))]
    const selectionRowIds = new Set<string>()
    const seenSelectedPlanIds = new Set<string>()
    for (const row of tableRows) {
      if (seenSelectedPlanIds.has(row.planId)) continue
      seenSelectedPlanIds.add(row.planId)
      selectionRowIds.add(row.id)
    }
    const selectedIds = selectedPlanIdsFor(target).filter((id) => visibleIds.includes(id))
    const selectedIdSet = new Set(selectedIds)
    const allSelected = visibleIds.length > 0 && selectedIds.length === visibleIds.length
    const isBatchMode = planBatchMode[target]
    const hasPlanControls = isPlanTableFilterActive(planTableState.filters) || !sameTableSortStack(planTableState.sort, defaultPlanTableSorts)
    const achievementSummary = planAchievementReader.summary(tableRows.map((row) => ({ plan: row.plan, split: row.split })))
    const sumVisibleMetric = (key: 'originalQtyTon' | 'remainingQtyTon' | 'adjustedQtyTon' | 'extraQtyTon') => {
      if (!tableRows.length) return '—'
      const values = tableRows.map((row) => row[key])
      if (values.some((value) => value === null)) return '待确认'
      return `${ton(values.reduce<number>((sum, value) => sum + (value ?? 0), 0))} 吨`
    }
    const updateFilters = (updater: (current: PlanTableFilters) => PlanTableFilters) => {
      setPlanTableState((current) => ({ ...current, filters: updater(current.filters) }))
    }
    const numberFilterLabel = (label: string, filter: PlanTableFilters['originalQtyTon']) => {
      if (!filter) return ''
      if (filter.op === 'empty') return `${label}：为空`
      if (filter.op === 'between') return `${label}：${filter.min || '不限'} 至 ${filter.max || '不限'}`
      const prefix = filter.op === 'gte' ? '≥' : filter.op === 'lte' ? '≤' : '='
      return `${label}：${prefix}${filter.value ?? ''}`
    }
    const activeFilters: TableFilterChip[] = [
      planTableState.filters.customerIds.length ? { key: 'customer', label: `客户：${planTableState.filters.customerIds.map((value) => savedPlanCustomerOptions.find((option) => option.value === value)?.label ?? value).join('、')}`, onClear: () => updateFilters((current) => ({ ...current, customerIds: [] })) } : null,
      planTableState.filters.productIds.length ? { key: 'product', label: `SKU：${planTableState.filters.productIds.map((value) => savedPlanProductOptions.find((option) => option.value === value)?.label ?? value).join('、')}`, onClear: () => updateFilters((current) => ({ ...current, productIds: [] })) } : null,
      planTableState.filters.months.length ? { key: 'month', label: `月份：${planTableState.filters.months.map((value) => savedPlanMonthOptions.find((option) => option.value === value)?.label ?? value).join('、')}`, onClear: () => updateFilters((current) => ({ ...current, months: [] })) } : null,
      planTableState.filters.warehouseIds.length ? { key: 'warehouse', label: `仓库：${planTableState.filters.warehouseIds.map((value) => savedPlanWarehouseOptions.find((option) => option.value === value)?.label ?? value).join('、')}`, onClear: () => updateFilters((current) => ({ ...current, warehouseIds: [] })) } : null,
      planTableState.filters.lifecycleStatuses.length ? { key: 'lifecycle', label: `状态：${planTableState.filters.lifecycleStatuses.map((value) => savedPlanLifecycleOptions.find((option) => option.value === value)?.label ?? value).join('、')}`, onClear: () => updateFilters((current) => ({ ...current, lifecycleStatuses: [] })) } : null,
      isNumberFilterActive(planTableState.filters.originalQtyTon) ? { key: 'original', label: numberFilterLabel('原始计划', planTableState.filters.originalQtyTon), onClear: () => updateFilters((current) => ({ ...current, originalQtyTon: null })) } : null,
      isNumberFilterActive(planTableState.filters.remainingQtyTon) ? { key: 'remaining', label: numberFilterLabel('剩余计划', planTableState.filters.remainingQtyTon), onClear: () => updateFilters((current) => ({ ...current, remainingQtyTon: null })) } : null,
      isNumberFilterActive(planTableState.filters.amplificationPct) ? { key: 'amplification', label: numberFilterLabel('放大比例', planTableState.filters.amplificationPct), onClear: () => updateFilters((current) => ({ ...current, amplificationPct: null })) } : null,
      isNumberFilterActive(planTableState.filters.adjustedQtyTon) ? { key: 'adjusted', label: numberFilterLabel('调整后剩余', planTableState.filters.adjustedQtyTon), onClear: () => updateFilters((current) => ({ ...current, adjustedQtyTon: null })) } : null,
      isNumberFilterActive(planTableState.filters.extraQtyTon) ? { key: 'extra', label: numberFilterLabel('放大新增', planTableState.filters.extraQtyTon), onClear: () => updateFilters((current) => ({ ...current, extraQtyTon: null })) } : null,
      isNumberFilterActive(planTableState.filters.achievementRatePct) ? { key: 'achievement', label: numberFilterLabel('计划达成率', planTableState.filters.achievementRatePct), onClear: () => updateFilters((current) => ({ ...current, achievementRatePct: null })) } : null,
    ].filter((filter): filter is TableFilterChip => Boolean(filter))
    const achievementLabel = (achievement: PlanAchievement, row: PlanTableRow) => {
      if (achievement.reason === 'orders_permission') return <span className="muted">需订单查看权限</span>
      if (achievement.reason === 'missing_data') return <span className="muted">待确认</span>
      if (achievement.ratePct === null) return <span className="muted">无计划基数</span>
      const phase = row.plan.planEndDate < todayLocalDate() ? '全周期' : '截至目前'
      return (
        <div className="plan-takeover-cell" title="按客户叫货订单统计；订单按出货日期落在完整计划周期内归属，包含已登记的未来出货日期，不等于实际发货；分母为原始计划，不含放大。">
          <strong>{achievement.ratePct.toLocaleString('zh-CN', { maximumFractionDigits: 1 })}%</strong>
          <small>{phase} · 已叫货 {ton(achievement.orderedQtyTon)} / 原始计划 {ton(achievement.originalQtyTon)} 吨</small>
        </div>
      )
    }
    const summaryAchievementLabel = () => {
      if (achievementSummary.reason === 'orders_permission') return '需订单查看权限'
      if (achievementSummary.reason === 'missing_data') return '待确认'
      if (achievementSummary.ratePct === null) return '无计划基数'
      return `${achievementSummary.ratePct.toLocaleString('zh-CN', { maximumFractionDigits: 1 })}% · ${ton(achievementSummary.orderedQtyTon)} / ${ton(achievementSummary.originalQtyTon)} 吨`
    }
    const tableColumns: Array<DataTableColumn<PlanTableRow>> = [
      ...(canEdit && isBatchMode ? [{ key: 'select', title: '选择', width: 'compact-control' as const, render: (planRow: PlanTableRow) => (
        selectionRowIds.has(planRow.id)
          ? <Checkbox ariaLabel={`选择客户计划：${planRow.customerName} · ${formatPlanPeriod(planRow.plan.planStartDate, planRow.plan.planEndDate)} · ${planRow.productName}`} checked={selectedIdSet.has(planRow.planId)} disabled={Boolean(editingPlan) || Boolean(bulkPlanTarget)} onCheckedChange={() => setSelectedPlanIds(target, (current) => toggleSelection(current, planRow.planId))} />
          : <span className="plan-selection-placeholder" aria-hidden="true" />
      ) }] : []),
      {
        key: 'plan', title: '客户 / 计划', width: 'identity', sortField: 'customer', footer: '合计',
        filterActive: Boolean(planTableState.filters.customerIds.length || planTableState.filters.productIds.length),
        filterControl: (
          <div className="table-filter-stack">
            <TableFilterSelect label="筛选客户" value={planTableState.filters.customerIds} onChange={(customerIds) => updateFilters((current) => ({ ...current, customerIds }))} options={savedPlanCustomerOptions} allLabel="全部客户" allowMultiSelect />
            <TableFilterSelect label="筛选 SKU" value={planTableState.filters.productIds} onChange={(productIds) => updateFilters((current) => ({ ...current, productIds }))} options={savedPlanProductOptions} allLabel="全部 SKU" allowMultiSelect />
          </div>
        ),
        render: (planRow) => {
          if (!planRow.isPlanFirstRow) return null
          const product = data.products.find((productRow) => productRow.id === planRow.plan.productId)
          return <div className="plan-identity-cell"><strong className="plan-customer-name">{planRow.customerName}</strong><span className="plan-product-name">{planRow.productName}{product?.specification ? <small>· {product.specification}</small> : null}</span></div>
        },
      },
      { key: 'month', title: '月份', width: 'date', sortField: 'month', filterActive: Boolean(planTableState.filters.months.length), filterControl: <TableFilterSelect label="筛选月份" value={planTableState.filters.months} onChange={(months) => updateFilters((current) => ({ ...current, months }))} options={savedPlanMonthOptions} allLabel="全部月份" allowMultiSelect />, render: (planRow) => planRow.isPlanFirstRow ? formatPlanPeriod(planRow.plan.planStartDate, planRow.plan.planEndDate) : null },
      { key: 'warehouse', title: '仓库', groupTitle: '大仓拆分', width: 'identity', sortField: 'warehouse', filterActive: Boolean(planTableState.filters.warehouseIds.length), filterControl: <TableFilterSelect label="筛选仓库" value={planTableState.filters.warehouseIds} onChange={(warehouseIds) => updateFilters((current) => ({ ...current, warehouseIds }))} options={savedPlanWarehouseOptions} allLabel="全部仓库" allowMultiSelect />, render: (planRow) => planRow.warehouseName },
      { key: 'original', title: '原始计划', titleContent: <>原始计划 <small className="plan-metric-unit">吨</small></>, groupTitle: '大仓拆分', width: 'quantity', sortField: 'original', filterActive: isNumberFilterActive(planTableState.filters.originalQtyTon), filterControl: <TableFilterNumber value={planTableState.filters.originalQtyTon} onChange={(originalQtyTon) => updateFilters((current) => ({ ...current, originalQtyTon }))} />, footer: sumVisibleMetric('originalQtyTon'), render: (planRow) => planMetrics(planRow.split, planRow.plan).original },
      { key: 'remaining', title: '剩余计划', titleContent: <>剩余计划 <small className="plan-metric-unit">吨</small></>, groupTitle: '放大预测', width: 'quantity', sortField: 'remaining', filterActive: isNumberFilterActive(planTableState.filters.remainingQtyTon), filterControl: <TableFilterNumber value={planTableState.filters.remainingQtyTon} onChange={(remainingQtyTon) => updateFilters((current) => ({ ...current, remainingQtyTon }))} />, footer: sumVisibleMetric('remainingQtyTon'), render: (planRow) => planMetrics(planRow.split, planRow.plan).remaining },
      { key: 'ratio', title: '放大比例', titleContent: <>放大比例 <small className="plan-metric-unit">%</small></>, groupTitle: '放大预测', width: 'quantity', sortField: 'amplification', filterActive: isNumberFilterActive(planTableState.filters.amplificationPct), filterControl: <TableFilterNumber value={planTableState.filters.amplificationPct} onChange={(amplificationPct) => updateFilters((current) => ({ ...current, amplificationPct }))} />, render: (planRow) => { const label = `${(planRow.amplificationPct ?? 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}%`; return onOpenPlanAmplification ? <TextAction onClick={() => onOpenPlanAmplification({ planId: planRow.plan.id, customerId: planRow.plan.customerId })}>{label}</TextAction> : label } },
      { key: 'adjusted', title: '调整后剩余', titleContent: <>调整后剩余 <small className="plan-metric-unit">吨</small></>, groupTitle: '放大预测', width: 'quantity', sortField: 'adjusted', filterActive: isNumberFilterActive(planTableState.filters.adjustedQtyTon), filterControl: <TableFilterNumber value={planTableState.filters.adjustedQtyTon} onChange={(adjustedQtyTon) => updateFilters((current) => ({ ...current, adjustedQtyTon }))} />, footer: sumVisibleMetric('adjustedQtyTon'), render: (planRow) => planMetrics(planRow.split, planRow.plan).adjusted },
      { key: 'extra', title: '放大新增', titleContent: <>放大新增 <small className="plan-metric-unit">吨</small></>, groupTitle: '放大预测', width: 'quantity', sortField: 'extra', filterActive: isNumberFilterActive(planTableState.filters.extraQtyTon), filterControl: <TableFilterNumber value={planTableState.filters.extraQtyTon} onChange={(extraQtyTon) => updateFilters((current) => ({ ...current, extraQtyTon }))} />, footer: sumVisibleMetric('extraQtyTon'), render: (planRow) => planMetrics(planRow.split, planRow.plan).extra },
      { key: 'lifecycle', title: '状态 / 接管', groupTitle: '状态', width: 'status', sortField: 'lifecycle', filterActive: Boolean(planTableState.filters.lifecycleStatuses.length), filterControl: <TableFilterSelect label="筛选状态" value={planTableState.filters.lifecycleStatuses} onChange={(lifecycleStatuses) => updateFilters((current) => ({ ...current, lifecycleStatuses }))} options={savedPlanLifecycleOptions} allLabel="全部状态" allowMultiSelect />, render: (planRow) => planRow.isPlanFirstRow ? <div className="plan-identity-cell">{lifecycleCell(planRow.plan)}{takeoverCell(planRow.plan)}</div> : null },
      { key: 'achievement', title: '计划达成率', titleContent: <>计划达成率 <small className="plan-metric-unit">%</small></>, groupTitle: '状态', width: 'wide-content', sortField: 'achievement', filterActive: isNumberFilterActive(planTableState.filters.achievementRatePct), filterControl: <TableFilterNumber value={planTableState.filters.achievementRatePct} onChange={(achievementRatePct) => updateFilters((current) => ({ ...current, achievementRatePct }))} />, footer: summaryAchievementLabel(), render: (planRow) => achievementLabel(planAchievementReader.forSplit(planRow.plan, planRow.split), planRow) },
    ]
    return (
      <div className="plan-table-mode">
        {canEdit || hasPlanControls ? (
          <div className="plan-table-toolbar">
            <PageActions>
              {canEdit ? (
                <Button
                  disabled={Boolean(editingPlan) || Boolean(bulkPlanTarget)}
                  onClick={() => {
                    setPlanBatchMode((current) => ({ ...current, [target]: !current[target] }))
                    if (isBatchMode) setSelectedPlanIds(target, () => [])
                  }}
                >
                  {isBatchMode ? '退出批量操作' : '批量操作'}
                </Button>
              ) : null}
              {hasPlanControls ? <Button onClick={() => setPlanTableState({ filters: { ...readPlanTableState('').filters }, sort: defaultPlanTableSorts })}>清除筛选和排序</Button> : null}
            </PageActions>
          </div>
        ) : null}
        {canEdit && isBatchMode ? <span className="plan-table-mode__hint">仅支持批量修改；计划删除请在飞书完成后同步。</span> : null}
        <DataTable
        ariaLabel={target === 'current' ? '已保存计划' : '历史计划'}
        rows={tableRows as Record<string, unknown>[]}
        empty={hasPlanControls ? '没有匹配结果，请调整筛选条件' : empty}
        controlMode
        sort={planTableState.sort}
        onSort={(field) => setPlanTableState((current) => ({ ...current, sort: nextTableSort(current.sort, field as PlanTableSortField) }))}
        controlsPosition="bottom"
        controlSummary={(
          <TableControlSummary
            sortLabel={tableSortLabelFromColumns(planTableState.sort, tableColumns)}
            sortChips={createTableSortChips(planTableState.sort, tableColumns, (field) => setPlanTableState((current) => ({ ...current, sort: removeTableSort(current.sort, field) })))}
            onSortReorder={(fromIndex, toIndex) => setPlanTableState((current) => ({ ...current, sort: moveTableSort(current.sort, fromIndex, toIndex) }))}
            filters={activeFilters}
          />
        )}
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
          const planRow = row as PlanTableRow
          return [
            planRow.plan.lifecycleStatus === 'expired' ? 'data-row--muted' : undefined,
            planRow.isPlanFirstRow ? 'plan-warehouse-row--first' : undefined,
          ].filter(Boolean).join(' ') || undefined
        }}
        rowPopupState={canOpenPlanActionMenu ? (row) => ({ hasPopup: 'menu', expanded: planActionMenu?.plan.id === (row as PlanTableRow).planId, controls: planActionMenu ? planActionMenuId : undefined }) : undefined}
        onRowClick={canOpenPlanActionMenu ? (row, meta) => openPlanActionMenu((row as PlanTableRow).plan, meta) : undefined}
        onRowContextMenu={canOpenPlanActionMenu ? (row, meta?: DataTableRowClickMeta) => openPlanActionMenu((row as PlanTableRow).plan, meta) : undefined}
        columns={tableColumns as unknown as Array<DataTableColumn<Record<string, unknown>>>}
        />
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
