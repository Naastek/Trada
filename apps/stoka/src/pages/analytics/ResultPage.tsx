import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, BarChart3, CalendarClock, PackageCheck, RefreshCw, Scale, Ship } from 'lucide-react'
import { requestErrorMessage, requestJson } from '../../api/client'
import { Button, ChoiceSelectControl, DataTable, DateInput, Field, Message, Page, PageActions, Panel, Stack, SummaryStrip, TableControlSummary, TableFilterSelect, type DataTableColumn, type TableFilterChip } from '../../components/Primitives'
import { EmptyState, ErrorState, Skeleton } from '../../components/states'
import { useApi } from '../../hooks/useApi'
import { createTableSortChips, moveTableSort, nextTableSort, removeTableSort, sameTableSortStack, tableSortLabelFromColumns } from '../../tableControls'
import { AppData, User } from '../../types'
import { DEFAULT_PLAN_MODEL, type PlanModel } from '../../planModel'
import { activeCustomers, activeProducts, activeWarehouses, alertTypeLabel, customerProducts, displayDate, displayDateRange, n, ton, warehouseName } from '../../utils/format'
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
  status: string
  rowKey: string
}

type ShortageWorklistResponse = {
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
  customerId?: string
  warehouseId?: string
  productId?: string
  status?: string
}

type FilterOption = {
  id: string
  label: string
}

const emptyWorklist: ShortageWorklistResponse = { rows: [] }

type ShortageSortField = 'deadline' | 'customer' | 'product' | 'warehouse' | 'shortage' | 'covered' | 'status'

type ShortageTableSort = {
  field: ShortageSortField
  direction: 'asc' | 'desc'
}

const defaultShortageSort: ShortageTableSort = { field: 'deadline', direction: 'asc' }
const defaultShortageSorts: ShortageTableSort[] = [defaultShortageSort]
const defaultProductionLeadDays = 28

function queryString(filters: ShortageFilters, planModel: PlanModel) {
  const params = new URLSearchParams()
  params.set('planModel', planModel)
  if (filters.from) params.set('from', filters.from)
  if (filters.to) params.set('to', filters.to)
  if (filters.customerId) params.set('customerId', filters.customerId)
  if (filters.warehouseId) params.set('warehouseId', filters.warehouseId)
  if (filters.productId) params.set('productId', filters.productId)
  const text = params.toString()
  return text ? `?${text}` : ''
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
  return compareText(shortageStatusLabel(left.status), shortageStatusLabel(right.status), sort.direction)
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

const shortageStatusOptions = [
  { value: 'open', label: '未处理' },
  { value: 'in_progress', label: '处理中' },
  { value: 'waiting', label: '等待供应' },
  { value: 'resolved', label: '已解决' },
  { value: 'dismissed', label: '已忽略' },
]

function shortageStatusLabel(status: string) {
  return shortageStatusOptions.find((option) => option.value === status)?.label ?? status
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
  planModel = DEFAULT_PLAN_MODEL,
  initialContext,
  user,
  onOpenTrend,
  onOpenShipments,
  canManageWorklist = false,
}: {
  data: AppData
  planModel?: PlanModel
  initialContext?: CoverageContext | null
  user?: User
  onOpenTrend: (context: CoverageContext) => void
  onOpenShipments: (context?: CoverageContext) => void
  canManageWorklist?: boolean
}) {
  const defaultManagedCustomerId = user?.defaultManagedCustomerIds?.find((customerId) =>
    data.customers.some((row) => row.id === customerId),
  )
  const initialFilterContextKey = useMemo(() => shortageFilterContextKey(initialContext), [initialContext])
  const appliedInitialContextKeyRef = useRef(initialFilterContextKey)
  const [filters, setFilters] = useState<ShortageFilters>(() => (
    initialFilterContextKey && initialContext
      ? filtersFromContext(initialContext)
      : { customerId: defaultManagedCustomerId ?? '' }
  ))
  const [selected, setSelected] = useState<ShortageWorklistRow | null>(null)
  const [drill, setDrill] = useState<DrillPayload | null>(null)
  const [drillLoading, setDrillLoading] = useState(false)
  const [drillError, setDrillError] = useState('')
  const [worklistMessage, setWorklistMessage] = useState('')
  const [updatingShortageId, setUpdatingShortageId] = useState<string | null>(null)
  const [sort, setSort] = useState<ShortageTableSort[]>(defaultShortageSorts)
  const [productionLeadDays, setProductionLeadDays] = useState(String(defaultProductionLeadDays))
  const { data: worklist, setData: setWorklist, loading, error, reload } = useApi<ShortageWorklistResponse>(
    `/api/shortage-worklist${queryString(filters, planModel)}`,
    emptyWorklist,
  )
  const hasWorklistRows = worklist.rows.length > 0
  const initialWorklistLoading = loading && !hasWorklistRows
  const productionLeadDayCount = useMemo(() => effectiveProductionLeadDays(productionLeadDays), [productionLeadDays])
  const customerOptions = useMemo(() => mergeFilterOptions(
    activeCustomers(data).map((row) => ({ id: row.id, label: row.customer_name })),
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
  const tableRows = useMemo(() => worklist.rows.filter((row) => {
    if (filters.status && row.status !== filters.status) return false
    return true
  }), [filters.status, worklist.rows])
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
            onClear: () => setFilters((prev) => ({ ...prev, from: '', to: '' })),
          }
        : null,
      filters.customerId
        ? {
            key: 'customer',
            label: `客户：${customerOptions.find((row) => row.id === filters.customerId)?.label ?? filters.customerId}`,
            onClear: () => setFilters((prev) => ({ ...prev, customerId: '', productId: '' })),
          }
        : null,
      filters.warehouseId
        ? {
            key: 'warehouse',
            label: `目标仓：${filteredWarehouses.find((row) => row.id === filters.warehouseId)?.label ?? filters.warehouseId}`,
            onClear: () => setFilters((prev) => ({ ...prev, warehouseId: '' })),
          }
        : null,
      filters.productId
        ? {
            key: 'product',
            label: `SKU：${filteredProducts.find((row) => row.id === filters.productId)?.label ?? filters.productId}`,
            onClear: () => setFilters((prev) => ({ ...prev, productId: '' })),
          }
        : null,
      filters.status
        ? {
            key: 'status',
            label: `状态：${shortageStatusLabel(filters.status)}`,
            onClear: () => setFilters((prev) => ({ ...prev, status: '' })),
          }
        : null,
    ]
    return chips.filter((chip): chip is TableFilterChip => Boolean(chip))
  }, [customerOptions, filteredProducts, filteredWarehouses, filters])
  const hasShortageControls = activeShortageFilters.length > 0 || !sameTableSortStack(sort, defaultShortageSorts)

  useEffect(() => {
    if (!initialFilterContextKey) {
      appliedInitialContextKeyRef.current = ''
      return
    }
    if (appliedInitialContextKeyRef.current === initialFilterContextKey || !initialContext) return
    setFilters(filtersFromContext(initialContext))
    appliedInitialContextKeyRef.current = initialFilterContextKey
  }, [initialContext, initialFilterContextKey])

  async function refreshWorklist() {
    await reload()
  }

  function updateProductionLeadDays(value: string) {
    setProductionLeadDays(value.replace(/[^\d]/g, ''))
  }

  async function updateShortage(row: ShortageWorklistRow, patch: Partial<Pick<ShortageWorklistRow, 'status'>>) {
    if (!canManageWorklist || updatingShortageId) return
    setUpdatingShortageId(row.id)
    setWorklistMessage('')
    try {
      const response = await requestJson<{ row: ShortageWorklistRow }>(`/api/shortage-worklist/${row.id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      })
      setWorklist((current) => ({
        rows: current.rows.map((currentRow) => (currentRow.id === response.row.id ? response.row : currentRow)),
      }))
      setSelected((current) => (current?.id === response.row.id ? response.row : current))
      setWorklistMessage('补货处理状态已更新')
    } catch (nextError) {
      setWorklistMessage(requestErrorMessage(nextError, '补货处理状态更新失败'))
    } finally {
      setUpdatingShortageId(null)
    }
  }

  async function openRow(row: ShortageWorklistRow) {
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
      setDrill(await requestJson<DrillPayload>(`/api/coverage/drill?${params}`))
    } catch (nextError) {
      setDrillError(requestErrorMessage(nextError, '缺口解释加载失败'))
    } finally {
      setDrillLoading(false)
    }
  }

  function openFirstMatchingRow(matches: (row: ShortageWorklistRow) => boolean) {
    const row = sortedRows.find(matches) ?? sortedRows[0]
    if (row) void openRow(row)
    scrollToSection('shortage-priority-panel')
  }

  const shortageTableColumns: Array<DataTableColumn<Record<string, unknown>>> = [
    {
      key: 'deadline',
      title: '到仓截止',
      sortField: 'deadline',
      filterActive: Boolean(filters.from || filters.to),
      filterControl: (
        <div className="table-filter-date-range">
          <DateInput ariaLabel="筛选开始日期" value={filters.from ?? ''} onChange={(from) => setFilters((prev) => ({ ...prev, from }))} />
          <DateInput ariaLabel="筛选结束日期" value={filters.to ?? ''} onChange={(to) => setFilters((prev) => ({ ...prev, to }))} />
        </div>
      ),
      render: (row) => `${displayDate(row.demandDate)} 前入仓`,
    },
    {
      key: 'productionDate',
      title: '建议生产时间',
      render: (row) => suggestedProductionLabel(String(row.demandDate ?? ''), productionLeadDayCount),
    },
    {
      key: 'customer',
      title: '客户',
      sortField: 'customer',
      filterActive: Boolean(filters.customerId),
      filterControl: (
        <TableFilterSelect
          label="筛选客户"
          value={filters.customerId ?? ''}
          onChange={(customerId) => setFilters((prev) => ({ ...prev, customerId, productId: '' }))}
          options={customerOptions.map((row) => ({ value: row.id, label: row.label }))}
          allLabel="全部客户"
        />
      ),
      render: (row) => String(row.customerName ?? '-'),
    },
    {
      key: 'product',
      title: 'SKU',
      sortField: 'product',
      filterActive: Boolean(filters.productId),
      filterControl: (
        <TableFilterSelect
          label="筛选SKU"
          value={filters.productId ?? ''}
          onChange={(productId) => setFilters((prev) => ({ ...prev, productId }))}
          options={filteredProducts.map((row) => ({ value: row.id, label: row.label }))}
          allLabel="全部SKU"
        />
      ),
      render: (row) => String(row.productName ?? '-'),
    },
    {
      key: 'warehouse',
      title: '目标仓',
      sortField: 'warehouse',
      filterActive: Boolean(filters.warehouseId),
      filterControl: (
        <TableFilterSelect
          label="筛选目标仓"
          value={filters.warehouseId ?? ''}
          onChange={(warehouseId) => setFilters((prev) => ({ ...prev, warehouseId }))}
          options={filteredWarehouses.map((row) => ({ value: row.id, label: row.label }))}
          allLabel="全部目标仓"
        />
      ),
      render: (row) => String(row.warehouseName ?? '-'),
    },
    { key: 'shortage', title: '需安排吨数', sortField: 'shortage', render: (row) => `${ton(row.shortageQtyTon)} 吨` },
    { key: 'covered', title: '应供 / 已覆盖', sortField: 'covered', render: (row) => `${ton(row.requiredQtyTon)} / ${ton(row.allocatedQtyTon)} 吨` },
    {
      key: 'status',
      title: '状态',
      sortField: 'status',
      filterActive: Boolean(filters.status),
      filterControl: (
        <TableFilterSelect
          label="筛选状态"
          value={filters.status ?? ''}
          onChange={(status) => setFilters((prev) => ({ ...prev, status }))}
          options={shortageStatusOptions}
          allLabel="全部状态"
        />
      ),
      render: (row) => {
        const shortage = row as unknown as ShortageWorklistRow
        if (!canManageWorklist) return shortageStatusLabel(shortage.status)
        return (
          <span onClick={(event) => event.stopPropagation()}>
            <ChoiceSelectControl
              label="状态"
              ariaLabel={`状态 ${shortage.customerName} ${shortage.productName}`}
              selectedValues={shortage.status ? [shortage.status] : []}
              onSelectedValuesChange={(values) => void updateShortage(shortage, { status: values[0] ?? shortage.status })}
              options={shortageStatusOptions}
              allLabel="请选择"
              disabled={updatingShortageId === shortage.id}
              triggerClassName="choice-select-trigger shortage-status-select"
            />
          </span>
        )
      },
    },
  ]

  return (
    <Page
      eyebrow="REPLENISH"
      title="补货建议"
      description="把缺口转成客户、SKU、目标仓和到仓截止的待办清单，方便安排船期或调货。"
      action={<Button disabled={loading} icon={<RefreshCw size={15} />} variant="primary" onClick={() => void refreshWorklist()}>刷新</Button>}
    >
      <Stack>
        <SummaryStrip
          label="补货建议概览"
          items={[
            {
              key: 'shortage-count',
              label: '缺口任务数',
              value: worklist.rows.length,
              tone: worklist.rows.length > 0 ? 'danger' : 'ok',
              note: '客户/SKU/目标仓级缺口',
              icon: <AlertTriangle size={14} aria-hidden="true" />,
              onClick: () => scrollToSection('shortage-priority-panel'),
            },
            {
              key: 'shortage-ton',
              label: '待补总吨数',
              value: `${ton(totals.shortage)} 吨`,
              tone: totals.shortage > 0 ? 'danger' : 'ok',
              note: '当前筛选条件下所有缺口的合计吨数。',
              icon: <Scale size={14} aria-hidden="true" />,
              onClick: () => scrollToSection('shortage-priority-panel'),
            },
            {
              key: 'deadline',
              label: '最早入仓截止',
              value: urgent ? displayDate(urgent.demandDate) : '不断货',
              tone: urgent ? 'danger' : 'ok',
              note: '最早一条缺口必须入仓的日期。',
              icon: <CalendarClock size={14} aria-hidden="true" />,
              onClick: () => openFirstMatchingRow(() => true),
            },
            {
              key: 'covered-source',
              label: '已覆盖来源',
              value: `${ton(totals.allocated)} 吨`,
              note: '已由当前库存或船期安排分配覆盖的吨数。',
              icon: <PackageCheck size={14} aria-hidden="true" />,
              onClick: () => openFirstMatchingRow((row) => n(row.allocatedQtyTon) > 0),
            },
          ]}
        />
        {initialWorklistLoading ? <Skeleton label="缺口清单加载中" /> : null}
        {error ? <ErrorState message={error} /> : null}
        <Message value={worklistMessage} />
        {!loading && !error && !hasWorklistRows ? <EmptyState title="当前筛选没有待补缺口" /> : null}
        {hasWorklistRows ? (
          <Panel
            title="补货优先级"
            hint={urgent ? `${urgent.customerName} / ${urgent.productName} ${displayDate(urgent.demandDate)} 前入仓 · 点行查看原因` : '点行查看原因'}
            actions={(
              <PageActions>
                <Field
                  label="生产提前期天数"
                  type="number"
                  value={productionLeadDays}
                  onChange={updateProductionLeadDays}
                />
                <Button
                  disabled={!hasShortageControls}
                  onClick={() => {
                    setFilters((prev) => ({ ...prev, from: '', to: '', customerId: '', warehouseId: '', productId: '', status: '' }))
                    setSort(defaultShortageSorts)
                  }}
                >
                  清除筛选
                </Button>
                <Button icon={<Ship size={15} />} onClick={() => onOpenShipments()}>船期安排</Button>
              </PageActions>
            )}
          >
            <DataTable
              ariaLabel="补货优先级"
              rows={sortedRows as unknown as Record<string, unknown>[]}
              empty="当前筛选没有待补缺口"
              controlMode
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
              rowClassName={(row) => (selected && (row as unknown as ShortageWorklistRow).id === selected.id ? 'data-table-row--selected' : undefined)}
              columns={shortageTableColumns}
            />
          </Panel>
        ) : null}
        {selected ? (
          <>
            <Panel
              title={`安排建议：${selected.customerName} / ${selected.productName}`}
              hint={`${displayDate(selected.demandDate)} 前入仓 ${ton(selected.shortageQtyTon)} 吨`}
              actions={(
                <PageActions>
                  <Button icon={<BarChart3 size={15} />} onClick={() => onOpenTrend({ ...selected, from: filters.from, to: filters.to })}>库存走势</Button>
                  <Button icon={<Ship size={15} />} onClick={() => onOpenShipments({ ...selected, from: filters.from, to: filters.to })}>船期安排</Button>
                </PageActions>
              )}
            >
              <div className="drawer-metrics">
                <div><span>到仓截止</span><strong>{displayDate(selected.demandDate)}</strong></div>
                <div><span>建议生产</span><strong>{suggestedProductionLabel(selected.demandDate, productionLeadDayCount)}</strong></div>
                <div><span>需安排</span><strong>{ton(selected.shortageQtyTon)} 吨</strong></div>
                <div><span>应供量</span><strong>{ton(selected.requiredQtyTon)} 吨</strong></div>
                <div><span>已覆盖</span><strong>{ton(selected.allocatedQtyTon)} 吨</strong></div>
                <div><span>状态</span><strong>{shortageStatusLabel(selected.status)}</strong></div>
              </div>
              <p className="muted">预计入仓日期必须不晚于 {displayDate(selected.demandDate)}；建议生产时间按当前页面提前期倒推，仅用于显示。{selected.reason} · {selected.suggestedAction}</p>
            </Panel>
            {drillLoading ? <Skeleton label="解释区加载中" /> : null}
            {drillError ? <ErrorState message={drillError} /> : null}
            {drill ? (
              <>
                <Panel title="已覆盖来源" hint={`${drill.allocations.length} 条`}>
                  <DataTable rows={drill.allocations} columns={[
                    { key: 'warehouse', title: '仓库', render: (row) => String(row.warehouse_name ?? row.source_warehouse_id ?? '-') },
                    { key: 'date', title: '可用日', render: (row) => displayDate(row.available_date) },
                    { key: 'qty', title: '分配吨数', render: (row) => String(row.allocated_qty_ton ?? '-') },
                    { key: 'source', title: '来源', render: (row) => row.source_type === 'shipment' ? '船期安排' : '当前库存' },
                  ]} />
                </Panel>
                <Panel title="预警" hint={`${drill.alerts.length} 条`}>
                  <DataTable rows={drill.alerts} columns={[
                    { key: 'type', title: '类型', render: (row) => row.alert_type ? alertTypeLabel(row.alert_type) : '-' },
                    { key: 'date', title: '影响日期', render: (row) => displayDate(row.affected_date) },
                    { key: 'reason', title: '说明', render: (row) => String(row.reason ?? '-') },
                  ]} />
                </Panel>
                <Panel title="补货需求" hint={`${drill.replenishmentRequirements.length} 条`}>
                  <DataTable rows={drill.replenishmentRequirements} columns={[
                    { key: 'warehouse', title: '仓库', render: (row) => String(row.warehouse_name ?? row.warehouse_id ?? '-') },
                    { key: 'period', title: '周期', render: (row) => displayDateRange(row.period_start, row.period_end) },
                    { key: 'required', title: '需求吨数', render: (row) => String(row.required_qty_ton ?? '-') },
                    { key: 'shortage', title: '需安排吨数', render: (row) => `${ton(row.shortage_qty_ton)} 吨` },
                  ]} />
                </Panel>
              </>
            ) : null}
          </>
        ) : null}
      </Stack>
    </Page>
  )
}
