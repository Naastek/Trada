import { useEffect, useMemo, useState } from 'react'
import { BarChart3, RefreshCw, Ship } from 'lucide-react'
import { requestErrorMessage, requestJson } from '../../api/client'
import { DataTable, Field, Message, Page, Panel, SelectField, StatGrid } from '../../components/Primitives'
import { EmptyState, ErrorState, Skeleton } from '../../components/states'
import { useApi } from '../../hooks/useApi'
import { AppData, User } from '../../types'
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
}

const emptyWorklist: ShortageWorklistResponse = { rows: [] }

function queryString(filters: ShortageFilters) {
  const params = new URLSearchParams()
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

function riskRank(riskLevel: string) {
  return { P0: 0, P1: 1, P2: 2, P3: 3 }[riskLevel as 'P0' | 'P1' | 'P2' | 'P3'] ?? 9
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

function ShortageOwnerInput({
  row,
  disabled,
  onCommit,
}: {
  row: ShortageWorklistRow
  disabled: boolean
  onCommit: (owner: string | null) => void
}) {
  const [owner, setOwner] = useState(row.owner ?? '')

  useEffect(() => {
    setOwner(row.owner ?? '')
  }, [row.id, row.owner])

  return (
    <input
      aria-label={`负责人 ${row.customerName} ${row.productName}`}
      className="shortage-owner-input"
      disabled={disabled}
      value={owner}
      onChange={(event) => setOwner(event.currentTarget.value)}
      onBlur={() => {
        const normalizedOwner = owner.trim()
        if (normalizedOwner !== (row.owner ?? '')) {
          onCommit(normalizedOwner || null)
        }
      }}
    />
  )
}

export function ResultPage({
  data,
  initialContext,
  user,
  onOpenTrend,
  onOpenShipments,
  canManageWorklist = false,
}: {
  data: AppData
  initialContext?: CoverageContext | null
  user?: User
  onOpenTrend: (context: CoverageContext) => void
  onOpenShipments: () => void
  canManageWorklist?: boolean
}) {
  const defaultManagedCustomerId = user?.defaultManagedCustomerIds?.find((customerId) =>
    data.customers.some((row) => row.id === customerId),
  )
  const [filters, setFilters] = useState<ShortageFilters>(() => (
    initialContext ? filtersFromContext(initialContext) : { customerId: defaultManagedCustomerId ?? '' }
  ))
  const [selected, setSelected] = useState<ShortageWorklistRow | null>(null)
  const [drill, setDrill] = useState<DrillPayload | null>(null)
  const [drillLoading, setDrillLoading] = useState(false)
  const [drillError, setDrillError] = useState('')
  const [worklistMessage, setWorklistMessage] = useState('')
  const [updatingShortageId, setUpdatingShortageId] = useState<string | null>(null)
  const { data: worklist, setData: setWorklist, loading, error, reload } = useApi<ShortageWorklistResponse>(
    `/api/shortage-worklist${queryString(filters)}`,
    emptyWorklist,
  )
  const customerOptions = activeCustomers(data)
  const filteredWarehouses = activeWarehouses(data)
  const filteredProducts = filters.customerId ? customerProducts(data, filters.customerId) : activeProducts(data)
  const totals = useMemo(() => worklist.rows.reduce((summary, row) => ({
    required: summary.required + n(row.requiredQtyTon),
    allocated: summary.allocated + n(row.allocatedQtyTon),
    shortage: summary.shortage + n(row.shortageQtyTon),
    p0: summary.p0 + (row.riskLevel === 'P0' ? 1 : 0),
  }), { required: 0, allocated: 0, shortage: 0, p0: 0 }), [worklist.rows])
  const sortedRows = useMemo(() => [...worklist.rows].sort((left, right) => (
    left.demandDate.localeCompare(right.demandDate) ||
    riskRank(left.riskLevel) - riskRank(right.riskLevel) ||
    n(right.shortageQtyTon) - n(left.shortageQtyTon)
  )), [worklist.rows])
  const urgent = sortedRows[0] ?? null

  useEffect(() => {
    if (!initialContext) return
    setFilters(filtersFromContext(initialContext))
  }, [initialContext])

  async function refreshWorklist() {
    await reload()
  }

  async function updateShortage(row: ShortageWorklistRow, patch: Partial<Pick<ShortageWorklistRow, 'owner' | 'status'>>) {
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
    })
    try {
      setDrill(await requestJson<DrillPayload>(`/api/coverage/drill?${params}`))
    } catch (nextError) {
      setDrillError(requestErrorMessage(nextError, '缺口解释加载失败'))
    } finally {
      setDrillLoading(false)
    }
  }

  return (
    <Page
      eyebrow="REPLENISH"
      title="补货清单"
      action={<button className="primary-button" onClick={() => void refreshWorklist()} disabled={loading}><RefreshCw size={15} />刷新</button>}
    >
      <div className="stack">
        <StatGrid
          stats={[
            {
              label: '缺口行数',
              value: worklist.rows.length,
              tone: worklist.rows.length > 0 ? 'danger' : 'ok',
              description: '每一行=客户+SKU+目标仓+到仓截止的一条缺口；不是单纯仓库数量。',
            },
            {
              label: '需安排吨数',
              value: `${ton(totals.shortage)} 吨`,
              tone: totals.shortage > 0 ? 'danger' : 'ok',
              description: '当前筛选条件下所有缺口的合计吨数。',
            },
            {
              label: '最近到仓截止',
              value: urgent ? displayDate(urgent.demandDate) : '不断货',
              tone: urgent ? 'danger' : 'ok',
              description: '最早一条缺口必须入仓的日期。',
            },
            {
              label: '已覆盖',
              value: `${ton(totals.allocated)} 吨`,
              description: '已由当前库存或未来供应分配覆盖的吨数。',
            },
            {
              label: 'P0 风险',
              value: totals.p0,
              tone: totals.p0 > 0 ? 'danger' : 'ok',
              description: '最高优先级缺口数量，需要先安排。',
            },
          ]}
        />
        <Panel title="筛选条件">
          <div className="form-grid form-grid--filters">
            <Field label="开始日期" type="date" value={filters.from ?? ''} onChange={(from) => setFilters((prev) => ({ ...prev, from }))} />
            <Field label="结束日期" type="date" value={filters.to ?? ''} onChange={(to) => setFilters((prev) => ({ ...prev, to }))} />
            <SelectField
              label="客户"
              value={filters.customerId ?? ''}
              onChange={(customerId) => setFilters((prev) => ({ ...prev, customerId, productId: '' }))}
              options={customerOptions.map((row) => ({ value: row.id, label: row.customer_name }))}
            />
            <SelectField
              label="港口大仓"
              value={filters.warehouseId ?? ''}
              onChange={(warehouseId) => setFilters((prev) => ({ ...prev, warehouseId }))}
              options={filteredWarehouses.map((row) => ({ value: row.id, label: warehouseName(data, row.id) }))}
            />
            <SelectField
              label="SKU"
              value={filters.productId ?? ''}
              onChange={(productId) => setFilters((prev) => ({ ...prev, productId }))}
              options={filteredProducts.map((row) => ({ value: row.id, label: row.product_name }))}
            />
          </div>
        </Panel>
        {loading ? <Skeleton label="缺口清单加载中" /> : null}
        {error ? <ErrorState message={error} /> : null}
        <Message value={worklistMessage} />
        {!loading && !error && worklist.rows.length === 0 ? <EmptyState title="当前筛选没有待补缺口" /> : null}
        {!loading && !error && worklist.rows.length > 0 ? (
          <Panel
            title="补货优先级"
            hint={urgent ? `${urgent.customerName} / ${urgent.productName} ${displayDate(urgent.demandDate)} 前入仓` : undefined}
            actions={<button className="secondary-button" type="button" onClick={onOpenShipments}><Ship size={15} />未来供应</button>}
          >
            <DataTable
              rows={sortedRows as unknown as Record<string, unknown>[]}
              columns={[
                { key: 'deadline', title: '到仓截止', render: (row) => `${displayDate(row.demandDate)} 前入仓` },
                { key: 'customer', title: '客户', render: (row) => String(row.customerName ?? '-') },
                { key: 'product', title: 'SKU', render: (row) => String(row.productName ?? '-') },
                { key: 'warehouse', title: '目标仓', render: (row) => String(row.warehouseName ?? '-') },
                { key: 'shortage', title: '需安排吨数', render: (row) => `${ton(row.shortageQtyTon)} 吨` },
                { key: 'covered', title: '应供 / 已覆盖', render: (row) => `${ton(row.requiredQtyTon)} / ${ton(row.allocatedQtyTon)} 吨` },
                { key: 'risk', title: '风险', render: (row) => String(row.riskLevel ?? '-') },
                {
                  key: 'owner',
                  title: '负责人',
                  render: (row) => {
                    const shortage = row as unknown as ShortageWorklistRow
                    if (!canManageWorklist) return shortage.owner || '-'
                    return (
                      <ShortageOwnerInput
                        row={shortage}
                        disabled={updatingShortageId === shortage.id}
                        onCommit={(owner) => void updateShortage(shortage, { owner })}
                      />
                    )
                  },
                },
                {
                  key: 'status',
                  title: '状态',
                  render: (row) => {
                    const shortage = row as unknown as ShortageWorklistRow
                    if (!canManageWorklist) return shortageStatusLabel(shortage.status)
                    return (
                      <select
                        aria-label={`状态 ${shortage.customerName} ${shortage.productName}`}
                        className="shortage-status-select"
                        disabled={updatingShortageId === shortage.id}
                        value={shortage.status}
                        onChange={(event) => void updateShortage(shortage, { status: event.currentTarget.value })}
                      >
                        {shortageStatusOptions.map((option) => (
                          <option key={option.value} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                    )
                  },
                },
                { key: 'suggestion', title: '下一步动作', render: (row) => <span className="shortage-next-action">{String(row.suggestedAction ?? '-')}</span> },
                { key: 'action', title: '操作', render: (row) => (
                  <button className="text-action" type="button" onClick={() => void openRow(row as unknown as ShortageWorklistRow)}>
                    看原因
                  </button>
                ) },
              ]}
            />
          </Panel>
        ) : null}
        {selected ? (
          <>
            <Panel
              title={`安排建议：${selected.customerName} / ${selected.productName}`}
              hint={`${displayDate(selected.demandDate)} 前入仓 ${ton(selected.shortageQtyTon)} 吨`}
              actions={(
                <div className="page-actions">
                  <button className="secondary-button" type="button" onClick={() => onOpenTrend({ ...selected, from: filters.from, to: filters.to })}><BarChart3 size={15} />库存走势</button>
                  <button className="secondary-button" type="button" onClick={onOpenShipments}><Ship size={15} />未来供应</button>
                </div>
              )}
            >
              <div className="drawer-metrics">
                <div><span>到仓截止</span><strong>{displayDate(selected.demandDate)}</strong></div>
                <div><span>需安排</span><strong>{ton(selected.shortageQtyTon)} 吨</strong></div>
                <div><span>应供量</span><strong>{ton(selected.requiredQtyTon)} 吨</strong></div>
                <div><span>已覆盖</span><strong>{ton(selected.allocatedQtyTon)} 吨</strong></div>
                <div><span>风险</span><strong>{selected.riskLevel}</strong></div>
                <div><span>状态</span><strong>{shortageStatusLabel(selected.status)}</strong></div>
                <div><span>负责人</span><strong>{selected.owner || '-'}</strong></div>
              </div>
              <p className="muted">预计入仓日期必须不晚于 {displayDate(selected.demandDate)}。{selected.reason} · {selected.suggestedAction}</p>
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
                    { key: 'source', title: '来源', render: (row) => row.source_type === 'shipment' ? '未来供应' : '当前库存' },
                  ]} />
                </Panel>
                <Panel title="预警" hint={`${drill.alerts.length} 条`}>
                  <DataTable rows={drill.alerts} columns={[
                    { key: 'type', title: '类型', render: (row) => row.alert_type ? alertTypeLabel(row.alert_type) : '-' },
                    { key: 'risk', title: '风险', render: (row) => String(row.risk_level ?? '-') },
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
      </div>
    </Page>
  )
}
