import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, BarChart3, CalendarClock, PackageCheck, Pencil, Save, Scale, Ship } from 'lucide-react'
import { PermissionGate } from '@trada/ui/states'
import { patchJson, requestErrorMessage, requestJson } from '../../api/client'
import { Button, ButtonLink, DataSyncStatus, DataTable, DateInput, Field, FormGrid, FormSummary, Modal, ModalActions, Page, PageActions, Panel, SegmentedControl, Stack, TableControlSummary, TableFilterSelect, TextAction, type DataTableColumn, type TableFilterChip } from '../../components/Primitives'
import { EmptyState, ErrorState, LoadingState, MicroStatus, type StatusBadgeTone } from '@trada/ui/states'
import { DynamicSummary } from '@trada/ui/dynamicSummary'
import { dispatchToast } from '../../components/toastEvents'
import { useAutoDataSync } from '../../hooks/useAutoDataSync'
import { useApi } from '../../hooks/useApi'
import { canAccessView, hasStokaPermission } from '../../navigation'
import { createTableSortChips, moveTableSort, nextTableSort, removeTableSort, sameTableSortStack, tableSortLabelFromColumns } from '../../tableControls'
import { AppData, User } from '../../types'
import { getPlanViewToken } from '../../planViewContext'
import { DEFAULT_PLAN_MODEL, type PlanModel } from '../../planModel'
import { normalizeShortageStatus, shortageStatusLabel, shortageStatusOptions, type ShortageStatus } from '../../shortageWorklist'
import { activeProducts, activeWarehouses, alertTypeLabel, customerProducts, displayDate, displayDateRange, n, planningCustomers, ton, tonWithUnit, warehouseName } from '../../utils/format'
import type { CoverageContext } from '../workbench/CoverageBoardPage'

type ShortageWorklistRow = CoverageContext & {
  id: string
  demandId: string
  customerName: string
  warehouseName: string
  productName: string
  demandDate: string
  requiredQtyTon: string
  allocatedQtyTon: string
  shortageQtyTon: string
  riskLevel: string
  reason: string
  suggestedAction: string
  owner: string | null
  status: ShortageStatus
  rowKey: string
}

type ShortageWorklistResponse = {
  readOnly?: boolean
  isPersonalView?: boolean
  planModel?: PlanModel
  planModelLabel?: string
  rows: ShortageWorklistRow[]
}

type DrillPayload = {
  allocations: Record<string, unknown>[]
  alerts: Record<string, unknown>[]
  replenishmentRequirements: Record<string, unknown>[]
}

type ShortageFilters = {
  from?: string
  to?: string
  customerIds?: string[]
  customerId?: string
  warehouseId?: string
  productId?: string
}

type FilterOption = {
  id: string
  label: string
}

const emptyWorklist: ShortageWorklistResponse = { rows: [] }

type ShortageSortField = 'deadline' | 'customer' | 'product' | 'warehouse' | 'shortage' | 'covered'

type ShortageTableSort = {
  field: ShortageSortField
  direction: 'asc' | 'desc'
}

const defaultShortageSort: ShortageTableSort = { field: 'deadline', direction: 'asc' }
const defaultShortageSorts: ShortageTableSort[] = [defaultShortageSort]
const defaultProductionLeadDays = 7
const shortageOwnerMaxLength = 80
const staleCalculationMessageFragment = '历史计算结果已暂停展示，请重新计算'

function appViewHref(view: string) {
  const url = new URL(window.location.href)
  url.searchParams.set('view', view)
  url.searchParams.delete('subview')
  return `${url.pathname}${url.search}${url.hash}`
}

function queryString(filters: ShortageFilters, planModel: PlanModel) {
  const params = new URLSearchParams()
  params.set('planModel', planModel)
  if (filters.from) params.set('from', filters.from)
  if (filters.to) params.set('to', filters.to)
  if (filters.customerIds?.length) params.set('customerIds', filters.customerIds.join(','))
  if (filters.customerId) params.set('customerId', filters.customerId)
  if (filters.warehouseId) params.set('warehouseId', filters.warehouseId)
  if (filters.productId) params.set('productId', filters.productId)
  const text = params.toString()
  return text ? `?${text}` : ''
}

function validUrlCustomerIds(customers: Array<{ id: string }>) {
  const requested = new URLSearchParams(window.location.search).get('customerIds')
  if (!requested) return []
  const knownIds = new Set(customers.map((customer) => customer.id))
  return [...new Set(requested.split(',').map((id) => id.trim()).filter((id) => knownIds.has(id)))]
}

function defaultWorklistCustomerIds(customers: Array<{ id: string }>, user?: User) {
  if (user?.defaultAllCustomers || user?.defaultCustomerIds === null) return []
  const knownIds = new Set(customers.map((customer) => customer.id))
  return [...new Set((user?.defaultCustomerIds ?? []).filter((id) => knownIds.has(id)))]
}

function filtersFromContext(context: CoverageContext): ShortageFilters {
  return {
    from: context.from ?? '',
    to: context.to ?? '',
    customerId: context.customerId ?? '',
    warehouseId: context.warehouseId ?? '',
    productId: context.productId ?? '',
  }
}

function hasShortageFilterContext(context?: CoverageContext | null): context is CoverageContext {
  return Boolean(
    context?.from ||
    context?.to ||
    context?.customerId ||
    context?.warehouseId ||
    context?.productId,
  )
}

function shortageFilterContextKey(context?: CoverageContext | null) {
  if (!hasShortageFilterContext(context)) return ''
  const filters = filtersFromContext(context)
  return [
    filters.from ?? '',
    filters.to ?? '',
    filters.customerId ?? '',
    filters.warehouseId ?? '',
    filters.productId ?? '',
  ].join('|')
}

function compareText(left: string, right: string, direction: ShortageTableSort['direction']) {
  const compared = left.localeCompare(right, 'zh-Hans-CN')
  return direction === 'asc' ? compared : -compared
}

function compareNumber(left: string | number | null | undefined, right: string | number | null | undefined, direction: ShortageTableSort['direction']) {
  const first = n(left)
  const second = n(right)
  const compared = first === second ? 0 : first > second ? 1 : -1
  return direction === 'asc' ? compared : -compared
}

function compareShortageRows(left: ShortageWorklistRow, right: ShortageWorklistRow, sort: ShortageTableSort) {
  if (sort.field === 'deadline') {
    const compared = left.demandDate.localeCompare(right.demandDate)
    return sort.direction === 'asc' ? compared : -compared
  }
  if (sort.field === 'customer') return compareText(left.customerName, right.customerName, sort.direction)
  if (sort.field === 'product') return compareText(left.productName, right.productName, sort.direction)
  if (sort.field === 'warehouse') return compareText(left.warehouseName, right.warehouseName, sort.direction)
  if (sort.field === 'shortage') return compareNumber(left.shortageQtyTon, right.shortageQtyTon, sort.direction)
  if (sort.field === 'covered') return compareNumber(left.allocatedQtyTon, right.allocatedQtyTon, sort.direction)
  return 0
}

function compareShortageRowsBySorts(left: ShortageWorklistRow, right: ShortageWorklistRow, sorts: ShortageTableSort[]) {
  for (const sort of sorts) {
    const compared = compareShortageRows(left, right, sort)
    if (compared !== 0) return compared
  }
  return 0
}

function scrollToSection(id: string) {
  document.getElementById(id)?.scrollIntoView?.({ block: 'start' })
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00.000Z`)
  if (Number.isNaN(value.getTime())) return ''
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

function effectiveProductionLeadDays(value: string) {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : defaultProductionLeadDays
}

function suggestedProductionDate(deadline: string, leadDays: number) {
  return addDays(deadline, -leadDays)
}

function suggestedProductionLabel(deadline: string, leadDays: number) {
  const date = suggestedProductionDate(deadline, leadDays)
  return date ? `${displayDate(date)} 开始安排` : '-'
}

function mergeFilterOptions(...optionGroups: FilterOption[][]) {
  const optionsById = new Map<string, FilterOption>()
  for (const options of optionGroups) {
    for (const option of options) {
      if (!option.id || optionsById.has(option.id)) continue
      optionsById.set(option.id, option)
    }
  }
  return [...optionsById.values()]
}

function worklistOptions(
  rows: ShortageWorklistRow[],
  idKey: keyof Pick<ShortageWorklistRow, 'customerId' | 'productId' | 'warehouseId'>,
  labelKey: keyof Pick<ShortageWorklistRow, 'customerName' | 'productName' | 'warehouseName'>,
) {
  return mergeFilterOptions(rows.map((row) => ({
    id: String(row[idKey] ?? ''),
    label: String(row[labelKey] ?? row[idKey] ?? ''),
  })))
}

export function ResultPage({
  data,
  embedded = false,
  planModel = DEFAULT_PLAN_MODEL,
  initialContext,
  user,
  canOpenTrend = true,
  onSyncStatusChange,
  onOpenTrend,
  onOpenShipments,
}: {
  data: AppData
  embedded?: boolean
  planModel?: PlanModel
  initialContext?: CoverageContext | null
  user?: User
  canOpenTrend?: boolean
  onSyncStatusChange?: (syncStatus: ReactNode | null) => void
  onOpenTrend: (context: CoverageContext) => void
  onOpenShipments: (context?: CoverageContext) => void
}) {
  const visibleCustomers = useMemo(() => planningCustomers(data), [data])
  const explicitCustomerIds = useMemo(() => validUrlCustomerIds(visibleCustomers), [visibleCustomers])
  const defaultCustomerIds = useMemo(() => defaultWorklistCustomerIds(visibleCustomers, user), [visibleCustomers, user])
  const defaultManagedCustomerId = user?.defaultManagedCustomerIds?.find((customerId) =>
    visibleCustomers.some((row) => row.id === customerId),
  )
  const initialFilterContextKey = useMemo(() => shortageFilterContextKey(initialContext), [initialContext])
  const appliedInitialContextKeyRef = useRef(initialFilterContextKey)
  const pendingCustomerScopeBootstrapRef = useRef(data.customers.length === 0)
  const [manuallyChangedFilters, setManuallyChangedFilters] = useState(false)
  const [filters, setFilters] = useState<ShortageFilters>(() => (
    explicitCustomerIds.length
      ? { customerIds: explicitCustomerIds }
      : initialFilterContextKey && initialContext
      ? filtersFromContext(initialContext)
      : defaultCustomerIds.length
        ? { customerIds: defaultCustomerIds }
        : { customerId: user?.defaultCustomerIds === null ? defaultManagedCustomerId ?? '' : '' }
  ))
  const updateFilters = useCallback((updater: (current: ShortageFilters) => ShortageFilters) => {
    setManuallyChangedFilters(true)
    setFilters(updater)
  }, [])
  const [selected, setSelected] = useState<ShortageWorklistRow | null>(null)
  const [drill, setDrill] = useState<DrillPayload | null>(null)
  const [drillLoading, setDrillLoading] = useState(false)
  const [drillError, setDrillError] = useState('')
  const drillController = useRef<AbortController | null>(null)
  useEffect(() => {
    setSelected(null)
    setDrill(null)
    setDrillError('')
    setDrillLoading(false)
    return () => drillController.current?.abort()
  }, [filters, planModel])
  const [sort, setSort] = useState<ShortageTableSort[]>(defaultShortageSorts)
  const [productionLeadDays, setProductionLeadDays] = useState(String(defaultProductionLeadDays))
  const [editingShortage, setEditingShortage] = useState<{ row: ShortageWorklistRow; owner: string; status: ShortageStatus } | null>(null)
  const [editSubmitting, setEditSubmitting] = useState(false)
  const [editError, setEditError] = useState('')
  const { data: worklist, loading, refreshing, error, reload, lastSyncedAt } = useApi<ShortageWorklistResponse>(
    `/api/shortage-worklist${queryString(filters, planModel)}`,
    emptyWorklist,
  )
  const canEditShortageWorklist = !error && !worklist.readOnly && !getPlanViewToken() && user
    ? hasStokaPermission(user, 'workbench.shortage_worklist.write', ['admin', 'planner'])
    : false
  const canOpenShipmentsFromWorklist = user
    ? hasStokaPermission(user, 'entry.shipments.read', ['admin', 'sales_assistant', 'upstream_singapore', 'key_account'])
    : false
  const hasWorklistRows = worklist.rows.length > 0
  const initialWorklistLoading = loading && !hasWorklistRows
  const staleCalculation = error.includes(staleCalculationMessageFragment)
  const canOpenPlans = Boolean(user && canAccessView('demands', user))
  const productionLeadDayCount = useMemo(() => effectiveProductionLeadDays(productionLeadDays), [productionLeadDays])
  const customerOptions = useMemo(() => mergeFilterOptions(
    planningCustomers(data).map((row) => ({ id: row.id, label: row.customer_name })),
    worklistOptions(worklist.rows, 'customerId', 'customerName'),
  ), [data, worklist.rows])
  const filteredWarehouses = useMemo(() => mergeFilterOptions(
    activeWarehouses(data).map((row) => ({ id: row.id, label: warehouseName(data, row.id) })),
    worklistOptions(worklist.rows, 'warehouseId', 'warehouseName'),
  ), [data, worklist.rows])
  const filteredProducts = useMemo(() => {
    const sourceProducts = filters.customerId ? customerProducts(data, filters.customerId) : activeProducts(data)
    const matchingWorklistRows = filters.customerId
      ? worklist.rows.filter((row) => row.customerId === filters.customerId)
      : worklist.rows
    return mergeFilterOptions(
      sourceProducts.map((row) => ({ id: row.id, label: row.product_name })),
      worklistOptions(matchingWorklistRows, 'productId', 'productName'),
    )
  }, [data, filters.customerId, worklist.rows])
  const tableRows = worklist.rows
  const totals = useMemo(() => tableRows.reduce((summary, row) => ({
    required: summary.required + n(row.requiredQtyTon),
    allocated: summary.allocated + n(row.allocatedQtyTon),
    shortage: summary.shortage + n(row.shortageQtyTon),
  }), { required: 0, allocated: 0, shortage: 0 }), [tableRows])
  const sortedRows = useMemo(() => [...tableRows].sort((left, right) => compareShortageRowsBySorts(left, right, sort)), [sort, tableRows])
  const urgent = useMemo(() => [...tableRows].sort((left, right) => compareShortageRows(left, right, defaultShortageSort))[0] ?? null, [tableRows])
  const activeShortageFilters = useMemo(() => {
    const chips: Array<TableFilterChip | null> = [
      filters.from || filters.to
        ? {
            key: 'deadline',
            label: `日期：${filters.from ? displayDate(filters.from) : '开始'} 至 ${filters.to ? displayDate(filters.to) : '结束'}`,
            onClear: () => updateFilters((prev) => ({ ...prev, from: '', to: '' })),
        }
        : null,
      filters.customerIds?.length
        ? {
            key: 'customers',
            label: `客户：${filters.customerIds.map((customerId) => customerOptions.find((row) => row.id === customerId)?.label ?? customerId).join('、')}`,
            onClear: () => updateFilters((prev) => ({ ...prev, customerIds: [], productId: '' })),
          }
        : null,
      filters.customerId
        ? {
            key: 'customer',
            label: `客户：${customerOptions.find((row) => row.id === filters.customerId)?.label ?? filters.customerId}`,
            onClear: () => updateFilters((prev) => ({ ...prev, customerIds: [], customerId: '', productId: '' })),
          }
        : null,
      filters.warehouseId
        ? {
            key: 'warehouse',
            label: `目标仓：${filteredWarehouses.find((row) => row.id === filters.warehouseId)?.label ?? filters.warehouseId}`,
            onClear: () => updateFilters((prev) => ({ ...prev, warehouseId: '' })),
          }
        : null,
      filters.productId
        ? {
            key: 'product',
            label: `SKU：${filteredProducts.find((row) => row.id === filters.productId)?.label ?? filters.productId}`,
            onClear: () => updateFilters((prev) => ({ ...prev, productId: '' })),
          }
        : null,
    ]
    return chips.filter((chip): chip is TableFilterChip => Boolean(chip))
  }, [customerOptions, filteredProducts, filteredWarehouses, filters, updateFilters])
  const hasShortageControls = activeShortageFilters.length > 0 || !sameTableSortStack(sort, defaultShortageSorts)

  useEffect(() => {
    if (!pendingCustomerScopeBootstrapRef.current || data.customers.length === 0) return
    pendingCustomerScopeBootstrapRef.current = false
    if (manuallyChangedFilters) return
    if (explicitCustomerIds.length) {
      setFilters((previous) => ({ ...previous, customerIds: explicitCustomerIds, customerId: '', productId: '' }))
      return
    }
    if (initialFilterContextKey) return
    if (defaultCustomerIds.length) {
      setFilters((previous) => ({ ...previous, customerIds: defaultCustomerIds, customerId: '', productId: '' }))
      return
    }
    if (user?.defaultCustomerIds === null && defaultManagedCustomerId) {
      setFilters((previous) => ({ ...previous, customerIds: [], customerId: defaultManagedCustomerId, productId: '' }))
    }
  }, [data.customers.length, defaultCustomerIds, defaultManagedCustomerId, explicitCustomerIds, initialFilterContextKey, manuallyChangedFilters, user?.defaultCustomerIds])

  useEffect(() => {
    if (explicitCustomerIds.length) return
    if (!initialFilterContextKey) {
      appliedInitialContextKeyRef.current = ''
      return
    }
    if (appliedInitialContextKeyRef.current === initialFilterContextKey || !initialContext) return
    setFilters(filtersFromContext(initialContext))
    appliedInitialContextKeyRef.current = initialFilterContextKey
  }, [explicitCustomerIds.length, initialContext, initialFilterContextKey])

  useAutoDataSync(reload)

  const syncStatus = useMemo(() => (
    <DataSyncStatus
      error={error}
      lastSyncedAt={lastSyncedAt}
      loading={loading || refreshing}
      onRetry={() => void reload()}
    />
  ), [error, lastSyncedAt, loading, refreshing, reload])

  useEffect(() => {
    if (!embedded || !onSyncStatusChange) return
    onSyncStatusChange(syncStatus)
    return () => onSyncStatusChange(null)
  }, [embedded, onSyncStatusChange, syncStatus])

  function updateProductionLeadDays(value: string) {
    setProductionLeadDays(value.replace(/[^\d]/g, ''))
  }

  async function openRow(row: ShortageWorklistRow) {
    drillController.current?.abort()
    const controller = new AbortController()
    drillController.current = controller
    setSelected(row)
    setDrill(null)
    setDrillError('')
    setDrillLoading(true)
    const params = new URLSearchParams({
      lens: 'customer_product',
      rowKey: row.rowKey,
      periodKey: filters.from || filters.to ? 'custom' : (initialContext?.periodKey ?? 'this_week'),
      from: filters.from || row.demandDate,
      to: filters.to || row.demandDate,
      planModel,
    })
    try {
      const detail = await requestJson<DrillPayload>(`/api/coverage/drill?${params}`, { signal: controller.signal })
      if (!controller.signal.aborted) setDrill(detail)
    } catch (nextError) {
      if (!controller.signal.aborted) setDrillError(requestErrorMessage(nextError, '缺口解释加载失败'))
    } finally {
      if (!controller.signal.aborted) setDrillLoading(false)
    }
  }

  function openFirstMatchingRow(matches: (row: ShortageWorklistRow) => boolean) {
    const row = sortedRows.find(matches) ?? sortedRows[0]
    if (row) void openRow(row)
    scrollToSection('shortage-priority-panel')
  }

  function openEditShortage(row: ShortageWorklistRow) {
    if (!canEditShortageWorklist) return
    setEditingShortage({
      row,
      owner: row.owner ?? '',
      status: normalizeShortageStatus(row.status),
    })
    setEditError('')
  }

  function closeEditShortage() {
    if (editSubmitting) return
    setEditingShortage(null)
    setEditError('')
  }

  function updateEditingOwner(owner: string) {
    setEditingShortage((current) => (
      current ? { ...current, owner: owner.slice(0, shortageOwnerMaxLength) } : current
    ))
  }

  function updateEditingStatus(status: string) {
    setEditingShortage((current) => (
      current ? { ...current, status: normalizeShortageStatus(status) } : current
    ))
  }

  async function saveEditingShortage() {
    if (!editingShortage || !canEditShortageWorklist) return
    const owner = editingShortage.owner.trim()
    if (owner.length > shortageOwnerMaxLength) {
      setEditError(`负责人最多 ${shortageOwnerMaxLength} 个字符`)
      return
    }

    setEditSubmitting(true)
    setEditError('')
    try {
      const { row } = await patchJson<{ row: ShortageWorklistRow }>(
        `/api/shortage-worklist/${editingShortage.row.id}`,
        { owner, status: editingShortage.status },
      )
      setSelected((current) => current?.id === row.id ? row : current)
      await reload()
      setEditingShortage(null)
      dispatchToast('补货任务已更新', 'success')
    } catch (nextError) {
      setEditError(requestErrorMessage(nextError, '补货任务更新失败'))
    } finally {
      setEditSubmitting(false)
    }
  }

  const shortageTableColumns = [
    {
      key: 'deadline',
      title: '到仓截止',
      width: 'date',
      sortField: 'deadline',
      filterActive: Boolean(filters.from || filters.to),
      filterControl: (
        <div className="table-filter-date-range">
          <DateInput ariaLabel="筛选开始日期" value={filters.from ?? ''} onChange={(from) => updateFilters((prev) => ({ ...prev, from }))} />
          <DateInput ariaLabel="筛选结束日期" value={filters.to ?? ''} onChange={(to) => updateFilters((prev) => ({ ...prev, to }))} />
        </div>
      ),
      render: (row) => `${displayDate(row.demandDate)} 前入仓`,
    },
    {
      key: 'productionDate',
      title: '建议生产时间',
      width: 'date',
      render: (row) => suggestedProductionLabel(String(row.demandDate ?? ''), productionLeadDayCount),
    },
    {
      key: 'customer',
      title: '客户',
      width: 'identity',
      sortField: 'customer',
      filterActive: Boolean(filters.customerId),
      filterControl: (
        <TableFilterSelect
          label="筛选客户"
          value={filters.customerId ?? ''}
          onChange={(customerId) => updateFilters((prev) => ({ ...prev, customerIds: [], customerId, productId: '' }))}
          options={customerOptions.map((row) => ({ value: row.id, label: row.label }))}
          allLabel="全部客户"
        />
      ),
      render: (row) => String(row.customerName ?? '-'),
    },
    {
      key: 'product',
      title: 'SKU',
      width: 'identity',
      sortField: 'product',
      filterActive: Boolean(filters.productId),
      filterControl: (
        <TableFilterSelect
          label="筛选SKU"
          value={filters.productId ?? ''}
          onChange={(productId) => updateFilters((prev) => ({ ...prev, productId }))}
          options={filteredProducts.map((row) => ({ value: row.id, label: row.label }))}
          allLabel="全部SKU"
        />
      ),
      render: (row) => String(row.productName ?? '-'),
    },
    {
      key: 'warehouse',
      title: '目标仓',
      width: 'identity',
      sortField: 'warehouse',
      filterActive: Boolean(filters.warehouseId),
      filterControl: (
        <TableFilterSelect
          label="筛选目标仓"
          value={filters.warehouseId ?? ''}
          onChange={(warehouseId) => updateFilters((prev) => ({ ...prev, warehouseId }))}
          options={filteredWarehouses.map((row) => ({ value: row.id, label: row.label }))}
          allLabel="全部目标仓"
        />
      ),
      render: (row) => String(row.warehouseName ?? '-'),
    },
    {
      key: 'owner',
      title: '负责人',
      width: 'content',
      render: (row) => row.owner ? String(row.owner) : <span className="muted">未指派</span>,
    },
    {
      key: 'status',
      title: '处理状态',
      width: 'status',
      render: (row) => {
        const status = normalizeShortageStatus(String(row.status ?? ''))
        const toneMap: Record<ShortageStatus, StatusBadgeTone> = {
          open: 'danger',
          in_progress: 'info',
          waiting: 'warning',
          resolved: 'ok',
          dismissed: 'neutral',
        }
        return (
          <MicroStatus tone={toneMap[status]}>
            {shortageStatusLabel(String(row.status ?? ''))}
          </MicroStatus>
        )
      },
    },
    {
      key: 'shortage',
      title: '需安排吨数',
      width: 'quantity',
      numeric: true,
      sortField: 'shortage',
      render: (row) => (
        <span className={n(row.shortageQtyTon) > 0 ? 'shortage-quantity shortage-quantity--danger' : 'shortage-quantity'}>
          {tonWithUnit(row.shortageQtyTon)}
        </span>
      ),
    },
    { key: 'covered', title: '应供 / 已覆盖', width: 'quantity', numeric: true, sortField: 'covered', render: (row) => `${ton(row.requiredQtyTon)} / ${ton(row.allocatedQtyTon)} 吨` },
    ...(canEditShortageWorklist ? [{
      key: 'edit',
      title: '处理',
      width: 'actions' as const,
      render: (row: Record<string, unknown>) => {
        const shortage = row as unknown as ShortageWorklistRow
        return (
          <PermissionGate allowed={canEditShortageWorklist}>
            <TextAction
              aria-label={`编辑 ${shortage.customerName} ${shortage.productName}`}
              icon={<Pencil aria-hidden="true" size={14} />}
              onClick={(event) => {
                event.stopPropagation()
                openEditShortage(shortage)
              }}
            >
              编辑
            </TextAction>
          </PermissionGate>
        )
      },
    }] : []),
  ] satisfies Array<DataTableColumn<Record<string, unknown>>>

  const content = (
    <>
      <Stack>
        {!initialWorklistLoading && (!error || (lastSyncedAt !== null && !staleCalculation)) ? (
          <DynamicSummary
            preferenceKey="shortage-worklist"
            title="补货队列概览"
            defaultVisibleCount={5}
            items={[
              {
                id: 'shortage-tasks',
                label: '缺口任务数',
                value: worklist.rows.length,
                description: '客户、SKU、目标仓级缺口',
                icon: <AlertTriangle size={14} aria-hidden="true" />,
                severity: worklist.rows.length > 0 ? 'critical' : 'normal', active: worklist.rows.length > 0,
                onClick: () => scrollToSection('shortage-priority-panel'),
              },
              {
                id: 'shortage-quantity',
                label: '待补总吨数',
                value: tonWithUnit(totals.shortage),
                description: '当前筛选条件下所有缺口的合计吨数',
                icon: <Scale size={14} aria-hidden="true" />,
                severity: totals.shortage > 0 ? 'critical' : 'normal', active: totals.shortage > 0,
                dueAt: urgent?.demandDate,
                onClick: () => scrollToSection('shortage-priority-panel'),
              },
              {
                id: 'earliest-deadline',
                label: '最早入仓截止',
                value: urgent ? displayDate(urgent.demandDate) : '不断货',
                description: urgent ? '最早一条缺口必须在该日期前入仓' : '当前筛选范围没有待补缺口',
                icon: <CalendarClock size={14} aria-hidden="true" />,
                severity: urgent ? 'critical' : 'normal', active: Boolean(urgent), dueAt: urgent?.demandDate,
                onClick: () => openFirstMatchingRow(() => true),
              },
              {
                id: 'covered-supply',
                label: '已覆盖来源',
                value: tonWithUnit(totals.allocated),
                description: '已由当前库存或船期安排分配覆盖的吨数',
                icon: <PackageCheck size={14} aria-hidden="true" />,
                severity: 'info', active: totals.allocated > 0,
                onClick: () => openFirstMatchingRow((row) => n(row.allocatedQtyTon) > 0),
              },
            ]}
          />
        ) : null}
        {initialWorklistLoading ? <LoadingState message="缺口清单加载中" /> : null}
        {error ? (
          <ErrorState
            title={staleCalculation ? '补货队列暂不可用' : '补货队列加载失败'}
            message={staleCalculation
              ? '当前计算结果已过期，未生成可用的补货队列。请先核对最新计划与订单，再由具备计算权限的同事更新计划预警。'
              : lastSyncedAt ? `刷新失败，当前显示上次结果，数据待确认。${error}` : `${error}。当前无法读取补货队列，暂不展示统计和处置内容。`}
            action={(
              <PageActions>
                {staleCalculation && canOpenPlans ? <ButtonLink href={appViewHref('demands')}>查看计划与订单</ButtonLink> : null}
                <Button onClick={() => void reload().catch(() => undefined)}>重新读取</Button>
              </PageActions>
            )}
          />
        ) : null}
        {!loading && !error && !hasWorklistRows ? <EmptyState title="当前筛选没有待补缺口；可清除筛选或返回全盘透视定位风险组合。" /> : null}
        {(!error || (lastSyncedAt !== null && !staleCalculation)) && hasWorklistRows ? (
          <Panel
            title="补货优先级"
            hint={urgent ? `${urgent.customerName} / ${urgent.productName} ${displayDate(urgent.demandDate)} 前入仓` : undefined}
            actions={(
              <PageActions>
                <Button
                  disabled={!hasShortageControls}
                  onClick={() => {
                    updateFilters((prev) => ({ ...prev, from: '', to: '', customerIds: [], customerId: '', warehouseId: '', productId: '' }))
                    setSort(defaultShortageSorts)
                  }}
                >
                  清除筛选
                </Button>
                {canOpenShipmentsFromWorklist ? (
                  <Button icon={<Ship size={15} />} onClick={() => onOpenShipments()}>库存与在途</Button>
                ) : null}
              </PageActions>
            )}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 10, marginBottom: 10 }}>
              <Field
                label="排产提前期试算（天）"
                type="number"
                value={productionLeadDays}
                onChange={updateProductionLeadDays}
              />
            </div>
            <DataTable
              tableId="stoka.shortage_worklist.priorities"
              viewMode="full"
              resizable
              ariaLabel="补货优先级"
              rows={sortedRows as unknown as Record<string, unknown>[]}
              emptyTitle="当前筛选没有待补缺口"
              sort={sort}
              onSort={(field) => setSort((prev) => nextTableSort(prev, field as ShortageSortField))}
              controlSummary={(
                <TableControlSummary
                  sortLabel={tableSortLabelFromColumns(sort, shortageTableColumns)}
                  sortChips={createTableSortChips(sort, shortageTableColumns, (field) => setSort((prev) => removeTableSort(prev, field)))}
                  onSortReorder={(fromIndex, toIndex) => setSort((prev) => moveTableSort(prev, fromIndex, toIndex))}
                  filters={activeShortageFilters}
                />
              )}
              onRowClick={(row) => void openRow(row as unknown as ShortageWorklistRow)}
              rowClassName={(row) => {
                const shortage = row as unknown as ShortageWorklistRow
                if (selected && shortage.id === selected.id) return 'data-table-row--selected'
                return n(shortage.shortageQtyTon) > 0 ? 'table-row--danger' : undefined
              }}
              columns={shortageTableColumns}
            />
          </Panel>
        ) : null}
        {(!error || (lastSyncedAt !== null && !staleCalculation)) && selected ? (
          <>
            <Panel
              title={`安排建议：${selected.customerName} / ${selected.productName}`}
              hint={`${displayDate(selected.demandDate)} 前入仓 ${tonWithUnit(selected.shortageQtyTon)}`}
              actions={(
                <PageActions>
                  {canOpenTrend ? (
                    <Button icon={<BarChart3 size={15} />} onClick={() => onOpenTrend({ ...selected, from: filters.from, to: filters.to })}>SKU 时间线</Button>
                  ) : null}
                  {canOpenShipmentsFromWorklist ? (
                    <Button icon={<Ship size={15} />} onClick={() => onOpenShipments({ ...selected, from: filters.from, to: filters.to })}>库存与在途</Button>
                  ) : null}
                </PageActions>
              )}
            >
              <div className="drawer-metrics">
                <div><span>到仓截止</span><strong>{displayDate(selected.demandDate)}</strong></div>
                <div><span>建议生产</span><strong>{suggestedProductionLabel(selected.demandDate, productionLeadDayCount)}</strong></div>
                <div><span>需安排</span><strong>{tonWithUnit(selected.shortageQtyTon)}</strong></div>
                <div><span>应供量</span><strong>{tonWithUnit(selected.requiredQtyTon)}</strong></div>
                <div><span>已覆盖</span><strong>{tonWithUnit(selected.allocatedQtyTon)}</strong></div>
              </div>
              {(selected.reason || selected.suggestedAction) ? <p className="muted">{[selected.reason, selected.suggestedAction].filter(Boolean).join('，')}</p> : null}
            </Panel>
            {drillLoading ? <LoadingState message="解释区加载中" /> : null}
            {drillError ? <ErrorState message={drillError} /> : null}
            {drill ? (
              <>
                <Panel title="已覆盖来源" hint={`${drill.allocations.length} 条`}>
                  <DataTable tableId="stoka.shortage_worklist.allocations" viewMode="compact" rows={drill.allocations} columns={[
                    { key: 'warehouse', title: '仓库', width: 'identity', render: (row) => String(row.warehouse_name ?? row.source_warehouse_id ?? '-') },
                    { key: 'date', title: '可用日', width: 'date', render: (row) => displayDate(row.available_date) },
                    { key: 'qty', title: '分配吨数', width: 'quantity', numeric: true, render: (row) => String(row.allocated_qty_ton ?? '-') },
                    { key: 'source', title: '来源', width: 'content', render: (row) => row.source_type === 'shipment' ? '船期安排' : '当前库存' },
                  ]} />
                </Panel>
                <Panel title="预警" hint={`${drill.alerts.length} 条`}>
                  <DataTable tableId="stoka.shortage_worklist.alerts" viewMode="compact" rows={drill.alerts} columns={[
                    { key: 'type', title: '类型', width: 'status', render: (row) => row.alert_type ? alertTypeLabel(row.alert_type) : '-' },
                    { key: 'date', title: '影响日期', width: 'date', render: (row) => displayDate(row.affected_date) },
                    { key: 'reason', title: '说明', width: 'wide-content', render: (row) => String(row.reason ?? '-') },
                  ]} />
                </Panel>
                <Panel title="补货需求" hint={`${drill.replenishmentRequirements.length} 条`}>
                  <DataTable tableId="stoka.shortage_worklist.requirements" viewMode="compact" rows={drill.replenishmentRequirements} columns={[
                    { key: 'warehouse', title: '仓库', width: 'identity', render: (row) => String(row.warehouse_name ?? row.warehouse_id ?? '-') },
                    { key: 'period', title: '周期', width: 'date', render: (row) => displayDateRange(row.period_start, row.period_end) },
                    { key: 'required', title: '需求吨数', width: 'quantity', numeric: true, render: (row) => String(row.required_qty_ton ?? '-') },
                    { key: 'shortage', title: '需安排吨数', width: 'quantity', numeric: true, render: (row) => tonWithUnit(row.shortage_qty_ton) },
                  ]} />
                </Panel>
              </>
            ) : null}
          </>
        ) : null}
      </Stack>
      <Modal mobilePresentation="sheet" title="处理补货任务" open={Boolean(editingShortage)} onClose={closeEditShortage}>
        {editingShortage ? (
          <FormGrid
            variant="compact"
            onSubmit={(event) => {
              event.preventDefault()
              void saveEditingShortage()
            }}
          >
            <FormSummary tone="plain">
              <strong>{editingShortage.row.customerName} / {editingShortage.row.productName}</strong>
              <p>{editingShortage.row.warehouseName}，{displayDate(editingShortage.row.demandDate)} 前入仓，{tonWithUnit(editingShortage.row.shortageQtyTon)}</p>
            </FormSummary>
            <Field
              label="负责人"
              value={editingShortage.owner}
              onChange={updateEditingOwner}
              placeholder="未指派"
            />
            <div className="field shortage-edit-status-field">
              <span>处理状态</span>
              <SegmentedControl
                ariaLabel="处理状态"
                mode="group"
                value={editingShortage.status}
                options={[...shortageStatusOptions]}
                onChange={updateEditingStatus}
              />
            </div>
            {editError ? (
              <FormSummary tone="errors">
                <strong>保存失败</strong>
                <p>{editError}</p>
              </FormSummary>
            ) : null}
            <ModalActions align="end">
              <Button disabled={editSubmitting} onClick={closeEditShortage}>取消</Button>
              <Button disabled={editSubmitting || !canEditShortageWorklist} icon={<Save aria-hidden="true" size={15} />} type="submit" variant="primary" loading={editSubmitting}>
                {'保存'}
              </Button>
            </ModalActions>
          </FormGrid>
        ) : null}
      </Modal>
    </>
  )

  return embedded ? content : (
    <Page title="补货队列" action={syncStatus}>
      {content}
    </Page>
  )
}
