import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { requestErrorMessage, requestJson } from '../../api/client'
import { DrillDrawer } from '../../components/DrillDrawer'
import { DataSyncStatus, DataTable, Field, Page, Panel, SegmentedControl, Stack } from '../../components/Primitives'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { readAllowedSearchParam, replaceSearchParams } from '@trada/shared/navigationState'
import { useAutoDataSync } from '../../hooks/useAutoDataSync'
import { useApi } from '../../hooks/useApi'
import { DEFAULT_PLAN_MODEL, type PlanModel } from '../../planModel'
import type { ShortageStatus } from '../../shortageWorklist'
import { alertTypeLabel, displayDate, displayDateRange, n, todayLocalDate, ton } from '../../utils/format'
import { WarehouseInventoryPage } from './WarehouseInventoryPage'
import './CoverageBoardPage.css'

export type CoverageContext = {
  customerId?: string | null
  warehouseId?: string | null
  productId?: string | null
  periodKey?: string
  from?: string
  to?: string
  rowKey?: string
}

type CoverageLens = 'customer_product' | 'warehouse_product' | 'customer_warehouse'

type CoverageCell = CoverageContext & {
  periodKey: string
  periodLabel: string
  periodStart: string
  periodEnd: string
  lens: CoverageLens
  rowKey: string
  requiredQtyTon: string
  allocatedQtyTon: string | null
  shortageQtyTon: string | null
  coveragePercent: string | null
  openAlertCount: number
  totalAlertCount: number
  status: 'covered' | 'warning' | 'risk' | 'critical' | 'missing' | 'none' | 'unknown'
  forecastKnown?: boolean
}

type CoverageOverviewRow = CoverageContext & {
  rowKey: string
  labelPrimary: string
  labelSecondary: string
  cells: Record<string, CoverageCell>
}

type CoverageOverviewResponse = {
  calculationRunId: string | null
  planModel?: PlanModel
  planModelLabel?: string
  transitSnapshotAvailable?: boolean
  periods: Array<{ key: string; label: string; start: string; end: string }>
  rows: CoverageOverviewRow[]
}

type ShortageWorklistRow = CoverageContext & {
  id: string
  demandId: string
  customerName: string
  warehouseName: string
  productName: string
  demandDate: string | null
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
  planModel?: PlanModel
  planModelLabel?: string
  rows: ShortageWorklistRow[]
}

type DrillPayload = {
  lens: CoverageLens
  period: { key: string; label: string; start: string; end: string }
  context: CoverageContext & {
    customerName?: string | null
    warehouseName?: string | null
    productName?: string | null
  }
  demands: Record<string, unknown>[]
  allocations: Record<string, unknown>[]
  shortages: Record<string, unknown>[]
  replenishmentRequirements: Record<string, unknown>[]
  alerts: Record<string, unknown>[]
}

type PeriodDetailPayload = Pick<DrillPayload, 'lens' | 'period' | 'demands' | 'allocations' | 'shortages' | 'replenishmentRequirements' | 'alerts'>

type SummaryDrillMode = 'shortages' | 'requirements' | 'deadline' | 'coverage' | 'demands' | 'alerts'
type CoveragePeriod = { key: string; label: string; start: string; end: string }

const emptyOverview: CoverageOverviewResponse = { calculationRunId: null, periods: [], rows: [] }
const emptyWorklist: ShortageWorklistResponse = { rows: [] }
const SUPPLY_MATRIX_LENS: CoverageLens = 'warehouse_product'

function addDays(date: string, days: number) {
  const parsed = new Date(`${date}T00:00:00.000Z`)
  parsed.setUTCDate(parsed.getUTCDate() + days)
  return parsed.toISOString().slice(0, 10)
}

const summaryCopy: Record<SummaryDrillMode, { title: string; label: string; description: string }> = {
  shortages: {
    title: '缺口明细',
    label: '缺口组合',
    description: '当前周期内有缺口的客户/SKU组合数，点击查看分别缺在哪个仓。',
  },
  requirements: {
    title: '补货吨数明细',
    label: '待安排补货',
    description: '需要用船期安排、调拨或库存修正补足的吨数，点击查看仓库补货基准。',
  },
  deadline: {
    title: '最早入仓截止明细',
    label: '最早入仓截止',
    description: '最早一条缺口必须入仓的日期，晚于这个日期就会断供。',
  },
  coverage: {
    title: '覆盖率明细',
    label: '覆盖率',
    description: '已覆盖吨数 / 应供吨数；低于100%说明仍有缺口。',
  },
  demands: {
    title: '需求明细',
    label: '需求吨数',
    description: '当前周期内需要供货的总吨数，点击查看客户、SKU、仓库和日期。',
  },
  alerts: {
    title: '供货预警明细',
    label: '供货预警',
    description: '当前周期计算生成的供货预警，断货情况以库存预测为准。',
  },
}

const fixedPeriodKeys = ['this_week', 'next_week', 'this_month', 'next_month'] as const
const periodLabels: Record<string, string> = { this_week: '本周', next_week: '下周', this_month: '本月', next_month: '下月', custom: '自定义' }

function overviewDateFromUrl(key: string, fallback: string) {
  const value = new URLSearchParams(window.location.search).get(key)
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return fallback
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : fallback
}

// Weekly plan shortages identify a demand week, not an exact stockout day.
function shortageTimeLabel(value: unknown, planModel: PlanModel) {
  if (!value) return '待确认'
  const date = String(value).slice(0, 10)
  const parsed = new Date(`${date}T00:00:00.000Z`)
  if (!Number.isFinite(parsed.getTime())) return '待确认'
  if (planModel === 'daily_linear') return displayDate(date)
  const daysSinceMonday = (parsed.getUTCDay() + 6) % 7
  return `${displayDate(addDays(date, -daysSinceMonday))} 当周`
}

function sourceLabel(sourceType: unknown) {
  return sourceType === 'shipment' ? '船期安排' : '当前库存'
}

function shortageInPeriod(row: ShortageWorklistRow, period: { start: string; end: string } | undefined) {
  if (!period || !row.demandDate) return false
  return row.demandDate >= period.start && row.demandDate <= period.end
}

function summaryPeriodLabel(period: { key: string; label: string } | undefined) {
  if (!period) return '当前周期'
  if (periodLabels[period.key]) return periodLabels[period.key]
  return period.label.replace(/\s*\(.+\)\s*$/, '') || '当前周期'
}

function coverageForecastKnown(response: CoverageOverviewResponse, cells: CoverageCell[]) {
  return response.transitSnapshotAvailable !== false && cells.every((cell) => cell.forecastKnown !== false)
}

export function CoverageBoardPage({
  embedded = false,
  planModel = DEFAULT_PLAN_MODEL,
  onSyncStatusChange,
  onOpenTrend,
  canReadShortage = true,
  onOpenShortage,
}: {
  embedded?: boolean
  planModel?: PlanModel
  onSyncStatusChange?: (syncStatus: ReactNode | null) => void
  onOpenTrend?: (context: CoverageContext) => void
  canReadShortage?: boolean
  onOpenShortage: (context: CoverageContext) => void
}) {
  const [periodMode, setPeriodMode] = useState<'fixed' | 'custom'>(() => readAllowedSearchParam('overviewPeriod', ['custom']) === 'custom' ? 'custom' : 'fixed')
  const [customFrom, setCustomFrom] = useState(() => overviewDateFromUrl('overviewFrom', todayLocalDate()))
  const [customTo, setCustomTo] = useState(() => overviewDateFromUrl('overviewTo', addDays(todayLocalDate(), 13)))
  const [summaryDrill, setSummaryDrill] = useState<{ mode: SummaryDrillMode; title: string; period: CoveragePeriod } | null>(null)
  const [periodDetail, setPeriodDetail] = useState<PeriodDetailPayload | null>(null)
  const [periodDetailLoading, setPeriodDetailLoading] = useState(false)
  const [periodDetailError, setPeriodDetailError] = useState('')
  const url = periodMode === 'custom'
    ? `/api/coverage/overview?lens=${SUPPLY_MATRIX_LENS}&period=custom&from=${customFrom}&to=${customTo}&planModel=${planModel}`
    : `/api/coverage/overview?lens=${SUPPLY_MATRIX_LENS}&planModel=${planModel}`
  const { data, loading, error, reload, lastSyncedAt } = useApi<CoverageOverviewResponse>(url, emptyOverview)
  const {
    data: shortageWorklist,
    loading: shortageLoading,
    error: shortageError,
    reload: reloadShortageWorklist,
  } = useApi<ShortageWorklistResponse>(canReadShortage ? `/api/shortage-worklist?planModel=${planModel}` : null, emptyWorklist)
  const periods = data.periods ?? emptyOverview.periods
  const overviewRows = data.rows ?? emptyOverview.rows
  const hasOverviewRows = overviewRows.length > 0
  const initialOverviewLoading = loading && !hasOverviewRows
  const shortageRows = canReadShortage && !shortageError ? shortageWorklist.rows ?? emptyWorklist.rows : emptyWorklist.rows
  const visiblePeriods = useMemo(() => periodMode === 'custom'
    ? periods
    : fixedPeriodKeys.flatMap((key) => periods.filter((period) => period.key === key)), [periodMode, periods])
  const summaryPeriod = visiblePeriods[0]
  const shortageTimeTitle = planModel === 'iso_week_linear' ? '预计断货周' : '预计断货日期'
  const openShortageRows = useMemo(() => shortageRows
    .filter((row) => n(row.shortageQtyTon) > 0)
    .sort((left, right) => (left.demandDate || '9999-12-31').localeCompare(right.demandDate || '9999-12-31') || n(right.shortageQtyTon) - n(left.shortageQtyTon)), [shortageRows])
  const priorityShortageRows = useMemo(() => openShortageRows.filter((row) => !row.demandDate || !visiblePeriods.length || visiblePeriods.some((period) => shortageInPeriod(row, period))), [openShortageRows, visiblePeriods])
  const undatedShortageCount = openShortageRows.filter((row) => !row.demandDate).length
  const periodSummaries = useMemo(() => visiblePeriods.map((period) => {
    const cells = overviewRows.map((row) => row.cells[period.key]).filter(Boolean)
    const knownCells = data.transitSnapshotAvailable === false ? [] : cells.filter((cell) => cell.forecastKnown !== false)
    const known = cells.length > 0 && coverageForecastKnown(data, cells)
    const required = cells.reduce((sum, cell) => sum + n(cell.requiredQtyTon), 0)
    const allocated = knownCells.reduce((sum, cell) => sum + n(cell.allocatedQtyTon), 0)
    const shortage = knownCells.reduce((sum, cell) => sum + n(cell.shortageQtyTon), 0)
    const alerts = knownCells.reduce((sum, cell) => sum + n(cell.openAlertCount), 0)
    const unknownCount = cells.length - knownCells.length
    const label = summaryPeriodLabel(period)
    const status = !cells.length ? '暂无覆盖数据' : !known ? '预测供货待确认' : shortage > 0 ? `缺口 ${ton(shortage)} 吨` : required > 0 ? '需求已覆盖' : '暂无需求'
    return { period, label, required, allocated, shortage, alerts, unknownCount, known, status, coverage: required > 0 ? Math.min(allocated / required * 100, 999) : null }
  }), [data, overviewRows, visiblePeriods])

  function shortageForecastKnown(row: ShortageWorklistRow) {
    if (data.transitSnapshotAvailable === false || error) return false
    // One unrelated unknown SKU must never suppress known customer shortages.
    const matching = overviewRows.filter((candidate) => candidate.warehouseId === row.warehouseId && candidate.productId === row.productId)
      .flatMap((candidate) => visiblePeriods.filter((period) => !row.demandDate || shortageInPeriod(row, period)).map((period) => candidate.cells[period.key]).filter(Boolean))
    return matching.length > 0 && matching.every((cell) => cell.forecastKnown !== false)
  }

  useAutoDataSync(async () => {
    await Promise.all([reload(), reloadShortageWorklist()])
  })

  async function openPeriodDetail(mode: SummaryDrillMode, period: CoveragePeriod | undefined = summaryPeriod) {
    if (!period) return
    setSummaryDrill({ mode, title: summaryCopy[mode].title, period })
    setPeriodDetail(null)
    setPeriodDetailError('')
    setPeriodDetailLoading(true)
    const params = new URLSearchParams({
      lens: SUPPLY_MATRIX_LENS,
      periodKey: period.key,
      from: period.start,
      to: period.end,
      planModel,
    })
    try {
      setPeriodDetail(await requestJson<PeriodDetailPayload>(`/api/coverage/period-detail?${params}`))
    } catch (nextError) {
      setPeriodDetailError(requestErrorMessage(nextError, '周期明细加载失败'))
    } finally {
      setPeriodDetailLoading(false)
    }
  }

  function renderDemandTable(rows: Record<string, unknown>[]) {
    return (
      <DataTable rows={rows} empty="当前周期没有需求明细" columns={[
        { key: 'date', title: '需求日期', width: 'date', render: (row) => displayDate(row.demand_date) },
        { key: 'customer', title: '客户', width: 'identity', render: (row) => String(row.customer_name ?? row.customer_id ?? '-') },
        { key: 'product', title: 'SKU', width: 'identity', render: (row) => String(row.product_name ?? row.product_id ?? '-') },
        { key: 'warehouse', title: '目标仓', width: 'identity', render: (row) => String(row.warehouse_name ?? row.warehouse_id ?? '-') },
        { key: 'qty', title: '需求吨数', width: 'quantity', render: (row) => `${ton(row.quantity_ton ?? row.required_qty_ton)} 吨` },
      ]} />
    )
  }

  function renderShortageTable(rows: Record<string, unknown>[]) {
    return (
      <DataTable rows={rows} empty="当前周期没有缺口" columns={[
        { key: 'date', title: shortageTimeTitle, width: 'date', render: (row) => shortageTimeLabel(row.demand_date, planModel) },
        { key: 'customer', title: '客户', width: 'identity', render: (row) => String(row.customer_name ?? row.customerName ?? row.customer_id ?? '-') },
        { key: 'product', title: 'SKU', width: 'identity', render: (row) => String(row.product_name ?? row.productName ?? row.product_id ?? '-') },
        { key: 'warehouse', title: '目标仓', width: 'identity', render: (row) => String(row.warehouse_name ?? row.warehouseName ?? row.warehouse_id ?? row.affected_warehouse_id ?? '-') },
        { key: 'qty', title: '缺口吨数', width: 'quantity', render: (row) => `${ton(row.shortage_qty_ton ?? row.shortageQtyTon)} 吨` },
        { key: 'reason', title: '原因', width: 'wide-content', render: (row) => String(row.reason ?? '-') },
      ]} />
    )
  }

  function renderAlertTable(rows: Record<string, unknown>[]) {
    return (
      <DataTable rows={rows} empty="当前周期没有供货预警" columns={[
        { key: 'type', title: '类型', width: 'status', render: (row) => row.alert_type ? alertTypeLabel(row.alert_type) : '-' },
        { key: 'date', title: '影响日期', width: 'date', render: (row) => displayDate(row.affected_date) },
        { key: 'customer', title: '客户', width: 'identity', render: (row) => String(row.customer_name ?? row.customer_id ?? '-') },
        { key: 'product', title: 'SKU', width: 'identity', render: (row) => String(row.product_name ?? row.product_id ?? '-') },
        { key: 'warehouse', title: '仓库', width: 'identity', render: (row) => String(row.warehouse_name ?? row.warehouse_id ?? '-') },
        { key: 'qty', title: '影响吨数', width: 'quantity', render: (row) => `${ton(row.affected_qty_ton)} 吨` },
        { key: 'reason', title: '说明', width: 'wide-content', render: (row) => String(row.reason ?? '-') },
      ]} />
    )
  }

  function renderAllocationTable(rows: Record<string, unknown>[]) {
    return (
      <DataTable rows={rows} empty="当前周期没有已覆盖来源" columns={[
        { key: 'warehouse', title: '仓库', width: 'identity', render: (row) => String(row.warehouse_name ?? row.source_warehouse_id ?? '-') },
        { key: 'date', title: '可用日', width: 'date', render: (row) => displayDate(row.available_date) },
        { key: 'qty', title: '分配吨数', width: 'quantity', render: (row) => `${ton(row.allocated_qty_ton)} 吨` },
        { key: 'source', title: '来源', width: 'content', render: (row) => sourceLabel(row.source_type) },
      ]} />
    )
  }

  function renderRequirementTable(rows: Record<string, unknown>[]) {
    return (
      <DataTable rows={rows} empty="当前周期没有仓库补货基准" columns={[
        { key: 'warehouse', title: '仓库', width: 'identity', render: (row) => String(row.warehouse_name ?? row.warehouse_id ?? '-') },
        { key: 'customer', title: '客户', width: 'identity', render: (row) => String(row.customer_name ?? row.customer_id ?? '-') },
        { key: 'product', title: 'SKU', width: 'identity', render: (row) => String(row.product_name ?? row.product_id ?? '-') },
        { key: 'period', title: '周期', width: 'date', render: (row) => displayDateRange(row.period_start, row.period_end) },
        { key: 'required', title: '应补基准', width: 'quantity', render: (row) => `${ton(row.required_qty_ton)} 吨` },
        { key: 'shortage', title: '缺口吨数', width: 'quantity', render: (row) => `${ton(row.shortage_qty_ton)} 吨` },
      ]} />
    )
  }

  const syncStatus = useMemo(() => (
    <DataSyncStatus
      error={error || shortageError}
      lastSyncedAt={lastSyncedAt}
      loading={loading || shortageLoading}
      onRetry={() => {
        void Promise.all([reload(), reloadShortageWorklist()])
      }}
    />
  ), [error, lastSyncedAt, loading, reload, reloadShortageWorklist, shortageError, shortageLoading])

  useEffect(() => {
    if (!embedded || !onSyncStatusChange) return
    onSyncStatusChange(syncStatus)
    return () => onSyncStatusChange(null)
  }, [embedded, onSyncStatusChange, syncStatus])

  const content = (
    <>
      <Stack>
        <div className="coverage-controls">
          <SegmentedControl label="周期模式" value={periodMode} options={[
            { value: 'fixed', label: '本周 · 下周 · 本月 · 下月' },
            { value: 'custom', label: '自定义日期' },
          ]} onChange={(value) => {
            setPeriodMode(value as 'fixed' | 'custom')
            replaceSearchParams({ overviewPeriod: value === 'custom' ? 'custom' : null, overviewFrom: customFrom, overviewTo: customTo })
          }} />
          {periodMode === 'custom' ? <div className="coverage-custom-range">
            <Field label="开始" type="date" value={customFrom} onChange={(value) => { setCustomFrom(value); replaceSearchParams({ overviewFrom: value }) }} />
            <Field label="结束" type="date" value={customTo} onChange={(value) => { setCustomTo(value); replaceSearchParams({ overviewTo: value }) }} />
          </div> : null}
        </div>
        {initialOverviewLoading ? <LoadingState message="总览加载中" /> : null}
        {error ? <ErrorState message={error} /> : null}
        {!loading && !error && !hasOverviewRows ? <EmptyState title="暂无覆盖数据" /> : null}

        {visiblePeriods.length > 0 && !error ? <Panel title="供货概况" titleHint="四个周期分别统计，周与月可能重叠，不能相加。缺少资料的组合保留待确认；已知缺口不受其它组合影响。点击指标查看来源。">
          <section className="coverage-periods" aria-label="供货状态摘要">
            {periodSummaries.map(({ period, label, required, shortage, alerts, unknownCount, known, status, coverage }) => <section key={period.key} className="coverage-period" data-state={!known ? 'unknown' : shortage > 0 ? 'risk' : 'ok'} aria-label={`${label}供货摘要`}>
              <header><h3>{label}</h3><span>{displayDateRange(period.start, period.end)}</span></header>
              <div className="coverage-period__status"><strong>{status}</strong>{unknownCount > 0 ? <span>{unknownCount} 个组合待确认</span> : null}</div>
              <dl className="coverage-period__metrics">
                {[
                  { mode: 'demands' as const, label: '需求', value: `${ton(required)} 吨`, enabled: true },
                  { mode: 'coverage' as const, label: '覆盖率', value: known ? coverage === null ? '无需求' : `${coverage.toFixed(1)}%` : '待确认', enabled: known },
                  { mode: 'shortages' as const, label: known ? '缺口' : '已知缺口', value: `${ton(shortage)} 吨`, enabled: known || shortage > 0 },
                  { mode: 'alerts' as const, label: known ? '预警' : '已知预警', value: String(alerts), enabled: known || alerts > 0 },
                ].map((metric) => <div key={metric.mode}>
                  <dt>{metric.label}</dt><dd>{metric.enabled ? <button type="button" aria-label={`${label}${metric.label}，${metric.value}，查看明细`} onClick={() => void openPeriodDetail(metric.mode, period)}>{metric.value}</button> : metric.value}</dd>
                </div>)}
              </dl>
            </section>)}
          </section>
        </Panel> : null}

        {canReadShortage ? <Panel title="客户缺口" titleHint="同一条缺口仅列一次，所属周期可以重叠。周线性显示缺口所在周，日线性显示需求日期；无日期缺口不计入周期汇总。点行查看原因和处理记录。">
          {shortageError ? <ErrorState message={shortageError} /> : shortageLoading && shortageRows.length === 0 ? <LoadingState message="缺口明细加载中" /> : <>
            {undatedShortageCount > 0 ? <p className="coverage-unknown-note">{undatedShortageCount} 条缺口日期待确认</p> : null}
            {priorityShortageRows.length > 0 ? <DataTable ariaLabel="客户缺口" rows={priorityShortageRows as unknown as Record<string, unknown>[]} onRowClick={(raw) => {
              const row = raw as unknown as ShortageWorklistRow
              onOpenShortage({ customerId: row.customerId, warehouseId: row.warehouseId, productId: row.productId, ...(row.demandDate ? { from: row.demandDate, to: row.demandDate } : {}) })
            }} columns={[
              { key: 'identity', title: '客户 / SKU', width: 'wide-content', render: (row) => <strong>{String(row.customerName)} / {String(row.productName)}</strong> },
              { key: 'warehouse', title: '目标仓', width: 'identity', render: (row) => String(row.warehouseName ?? '-') },
              { key: 'period', title: '所属周期', width: 'content', render: (raw) => { const row = raw as unknown as ShortageWorklistRow; return row.demandDate ? visiblePeriods.filter((period) => shortageInPeriod(row, period)).map(summaryPeriodLabel).join(' / ') || '周期外' : '日期待确认' } },
              { key: 'stockout', title: shortageTimeTitle, width: 'date', render: (row) => shortageTimeLabel(row.demandDate, planModel) },
              { key: 'shortage', title: '缺口（吨）', width: 'quantity', render: (row) => shortageForecastKnown(row as unknown as ShortageWorklistRow) ? `${ton(row.shortageQtyTon)} 吨` : '待确认' },
              { key: 'reason', title: '缺口原因', width: 'wide-content', render: (row) => String(row.reason || '待核对') },
            ]} /> : <EmptyState title="当前没有已知客户缺口" />}
          </>}
        </Panel> : null}
        {visiblePeriods.length > 0 && !error ? <WarehouseInventoryPage embedded overviewOnly ranges={visiblePeriods.map((period) => ({ ...period, label: summaryPeriodLabel(period) }))} planModel={planModel} onOpenTrend={onOpenTrend} onOpenShortage={canReadShortage ? onOpenShortage : undefined} /> : null}
      </Stack>

      <DrillDrawer
        open={Boolean(summaryDrill)}
        title={summaryDrill?.title ?? '周期明细'}
        onClose={() => {
          setSummaryDrill(null)
          setPeriodDetail(null)
          setPeriodDetailError('')
          setPeriodDetailLoading(false)
        }}
      >
        {summaryDrill ? (
          <Stack>
            <div className="summary-drill-note">
              <strong>{summaryDrill.title}</strong>
              <span>{`${summaryDrill.period.label}：${summaryDrill.period.start} 至 ${summaryDrill.period.end}`}</span>
              <p>{summaryCopy[summaryDrill.mode].description}</p>
            </div>
            {periodDetailLoading ? <LoadingState message="周期明细加载中" /> : null}
            {periodDetailError ? <ErrorState message={periodDetailError} /> : null}
            {periodDetail ? (
              <>
                {summaryDrill.mode === 'alerts' ? (
                  <Panel title="具体预警" hint={`${periodDetail.alerts.length} 条`}>
                    {renderAlertTable(periodDetail.alerts)}
                  </Panel>
                ) : null}
                {summaryDrill.mode === 'demands' || summaryDrill.mode === 'coverage' ? (
                  <Panel title="需求明细" hint={`${periodDetail.demands.length} 条`}>
                    {renderDemandTable(periodDetail.demands)}
                  </Panel>
                ) : null}
                {summaryDrill.mode === 'shortages' || summaryDrill.mode === 'deadline' || summaryDrill.mode === 'coverage' ? (
                  <Panel title="缺口明细" hint={`${periodDetail.shortages.length} 条`}>
                    {renderShortageTable(periodDetail.shortages)}
                  </Panel>
                ) : null}
                {summaryDrill.mode === 'coverage' ? (
                  <Panel title="已覆盖来源" hint={`${periodDetail.allocations.length} 条`}>
                    {renderAllocationTable(periodDetail.allocations)}
                  </Panel>
                ) : null}
                {summaryDrill.mode === 'requirements' || summaryDrill.mode === 'coverage' ? (
                  <Panel title="仓库补货基准" hint={`${periodDetail.replenishmentRequirements.length} 条`}>
                    {renderRequirementTable(periodDetail.replenishmentRequirements)}
                  </Panel>
                ) : null}
              </>
            ) : null}
          </Stack>
        ) : null}
      </DrillDrawer>
    </>
  )

  if (embedded) {
    return (
      <section className="workbench-lens workbench-lens--overview" aria-label="总览视角">
        {content}
      </section>
    )
  }

  return (
    <Page
      className="coverage-board-page"
      title="总览"
      action={syncStatus}
    >
      {content}
    </Page>
  )
}
