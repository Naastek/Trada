import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { requestErrorMessage, requestJson } from '../../api/client'
import { DrillDrawer } from '../../components/DrillDrawer'
import { DataSyncStatus, DataTable, Field, Page, Panel, SegmentedControl, Stack, StatGrid, TextAction } from '../../components/Primitives'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { useAutoDataSync } from '../../hooks/useAutoDataSync'
import { useApi } from '../../hooks/useApi'
import { DEFAULT_PLAN_MODEL, type PlanModel } from '../../planModel'
import { shortageStatusBadgeClass, shortageStatusLabel, type ShortageStatus } from '../../shortageWorklist'
import { alertTypeLabel, displayDate, displayDateRange, n, todayLocalDate, ton } from '../../utils/format'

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
    title: '未处理预警明细',
    label: '未处理预警',
    description: '当前周期仍为未处理状态的预警数量。点击查看具体预警。',
  },
}

const coverageFormula = {
  shortageCombos: '缺口组合 = 当前周期内缺口吨数大于 0 的客户/SKU/仓库组合去重数量。',
  replenishment: '待安排 = 当前周期内所有开放缺口的缺口吨数求和。',
  deadline: '最早风险 = 当前周期内最早需要入仓补足的缺口需求日期。',
  coverage: '覆盖率 = 已覆盖吨数 / 需求吨数；无需求时显示 0%。',
  demand: '需求 = 当前周期内所有计划和订单应供吨数合计。',
  alerts: '预警 = 当前周期仍未处理的供货预警数量。',
  cardShortage: '缺口 = 应供吨数 - 已覆盖吨数；小于 0 时按 0 处理。',
  cardCoverage: '覆盖 = 已覆盖吨数 / 应供吨数。',
}

function sourceLabel(sourceType: unknown) {
  return sourceType === 'shipment' ? '船期安排' : '当前库存'
}

function shortageInPeriod(row: ShortageWorklistRow, period: { start: string; end: string } | undefined) {
  if (!period) return false
  return row.demandDate >= period.start && row.demandDate <= period.end
}

function summaryPeriodLabel(period: { key: string; label: string } | undefined) {
  if (!period) return '当前周期'
  if (period.key === 'custom') return '自定义'
  return period.label.replace(/\s*\(.+\)\s*$/, '') || '当前周期'
}

function coverageForecastKnown(response: CoverageOverviewResponse, cells: CoverageCell[]) {
  return response.transitSnapshotAvailable !== false && cells.every((cell) => cell.forecastKnown !== false)
}

export function CoverageBoardPage({
  embedded = false,
  planModel = DEFAULT_PLAN_MODEL,
  onSyncStatusChange,
  onOpenShortage,
}: {
  embedded?: boolean
  planModel?: PlanModel
  onSyncStatusChange?: (syncStatus: ReactNode | null) => void
  onOpenShortage: (context: CoverageContext) => void
}) {
  const [periodMode, setPeriodMode] = useState<'fixed' | 'custom'>('fixed')
  const [customFrom, setCustomFrom] = useState(todayLocalDate())
  const [customTo, setCustomTo] = useState(() => addDays(todayLocalDate(), 13))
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
  } = useApi<ShortageWorklistResponse>(`/api/shortage-worklist?planModel=${planModel}`, emptyWorklist)
  const periods = data.periods ?? emptyOverview.periods
  const overviewRows = data.rows ?? emptyOverview.rows
  const hasOverviewRows = overviewRows.length > 0
  const initialOverviewLoading = loading && !hasOverviewRows
  const shortageRows = shortageWorklist.rows ?? emptyWorklist.rows
  const summaryPeriod = periodMode === 'custom' ? periods[0] : periods.find((period) => period.key === 'this_week') ?? periods[0]
  const summaryCells = useMemo(() => (
    summaryPeriod
      ? overviewRows.map((row) => row.cells[summaryPeriod.key]).filter(Boolean)
      : []
  ), [overviewRows, summaryPeriod])
  const forecastKnown = coverageForecastKnown(data, summaryCells)
  const totals = useMemo(() => {
    return summaryCells.reduce((summary, cell) => ({
      required: summary.required + n(cell.requiredQtyTon),
      allocated: summary.allocated + n(cell.allocatedQtyTon),
      shortage: summary.shortage + n(cell.shortageQtyTon),
      alerts: summary.alerts + n(cell.openAlertCount),
    }), { required: 0, allocated: 0, shortage: 0, alerts: 0 })
  }, [summaryCells])
  const coveragePercent = totals.required > 0 ? Math.min((totals.allocated / totals.required) * 100, 999) : 0
  const periodSummaries = useMemo(() => periods.map((period) => {
    const cells = overviewRows.map((row) => row.cells[period.key]).filter(Boolean)
    const forecastKnown = coverageForecastKnown(data, cells)
    const periodTotals = cells.reduce((summary, cell) => ({
      required: summary.required + n(cell.requiredQtyTon),
      allocated: summary.allocated + n(cell.allocatedQtyTon),
      shortage: summary.shortage + n(cell.shortageQtyTon),
      alerts: summary.alerts + n(cell.openAlertCount),
      shortageCombos: summary.shortageCombos + (n(cell.shortageQtyTon) > 0 ? 1 : 0),
    }), { required: 0, allocated: 0, shortage: 0, alerts: 0, shortageCombos: 0 })
    const periodCoveragePercent = periodTotals.required > 0
      ? Math.min((periodTotals.allocated / periodTotals.required) * 100, 999)
      : 0
    const status = !forecastKnown
      ? '预测待确认'
      : periodTotals.shortage > 0
        ? '有缺口'
        : periodTotals.alerts > 0
          ? '有预警'
          : periodTotals.required > 0 && periodCoveragePercent < 100
            ? '待复核'
            : periodTotals.required > 0
              ? '已覆盖'
              : '无需求'

    return {
      ...period,
      range: displayDateRange(period.start, period.end),
      required: periodTotals.required,
      allocated: periodTotals.allocated,
      shortage: periodTotals.shortage,
      alerts: periodTotals.alerts,
      shortageCombos: periodTotals.shortageCombos,
      coveragePercent: periodCoveragePercent,
      forecastKnown,
      status,
    }
  }), [data, overviewRows, periods])
  const summaryLabel = summaryPeriodLabel(summaryPeriod)
  const summaryRangeLabel = summaryPeriod
    ? displayDateRange(summaryPeriod.start, summaryPeriod.end)
    : '当前周期'
  const openShortageRows = useMemo(() => (
    shortageRows
      .filter((row) => n(row.shortageQtyTon) > 0)
      .sort((left, right) => (
        left.demandDate.localeCompare(right.demandDate) ||
        n(right.shortageQtyTon) - n(left.shortageQtyTon)
      ))
  ), [shortageRows])
  const periodReplenishmentSummary = useMemo(() => {
    const rows = openShortageRows.filter((row) => shortageInPeriod(row, summaryPeriod))
    const uniqueCombos = new Set(rows.map((row) => row.rowKey || `${row.customerId ?? ''}::${row.productId ?? ''}`))
    return {
      totalShortage: rows.reduce((sum, row) => sum + n(row.shortageQtyTon), 0),
      comboCount: uniqueCombos.size,
      urgent: rows[0] ?? null,
    }
  }, [openShortageRows, summaryPeriod])
  const summaryPeriodStats = summaryPeriod
    ? periodSummaries.find((period) => period.key === summaryPeriod.key)
    : null
  const shortageComboCount = forecastKnown ? Math.max(periodReplenishmentSummary.comboCount, summaryPeriodStats?.shortageCombos ?? 0) : 0
  const actionableShortageQty = Math.max(periodReplenishmentSummary.totalShortage, totals.shortage)
  const hasSupplyRisk = shortageComboCount > 0 || totals.shortage > 0 || totals.alerts > 0 || (totals.required > 0 && coveragePercent < 100)
  const statusHeadline = !forecastKnown
    ? `${summaryLabel}预测供货待确认`
    : shortageComboCount > 0
    ? `${summaryLabel}有 ${shortageComboCount} 个缺口组合需要处理`
    : totals.alerts > 0
      ? `${summaryLabel}有 ${totals.alerts} 条未处理预警`
      : totals.required > 0 && coveragePercent < 100
        ? `${summaryLabel}覆盖率 ${coveragePercent.toFixed(1)}%，需要复核缺口`
        : `${summaryLabel}无供货风险`
  const statusDescription = (() => {
    if (!forecastKnown) {
      return '缺少当前在途快照，覆盖率、缺口和预警待确认；已知需求仍保留供查阅。'
    }
    if (shortageComboCount > 0) {
      const deadline = periodReplenishmentSummary.urgent ? `，最早 ${displayDate(periodReplenishmentSummary.urgent.demandDate)} 前入仓` : ''
      return `待安排 ${ton(actionableShortageQty)} 吨${deadline}。`
    }

    if (totals.alerts > 0) {
      return `暂无待补吨数，请先处理 ${totals.alerts} 条未处理预警。`
    }

    if (totals.required > 0 && coveragePercent < 100) {
      return `已覆盖 ${ton(totals.allocated)} / ${ton(totals.required)} 吨，请切到矩阵复核具体 SKU。`
    }

    if (totals.required > 0) {
      return `${ton(totals.required)} 吨需求已覆盖，当前没有待补缺口或未处理预警。`
    }

    return '当前周期没有需求，也没有待补缺口或未处理预警。'
  })()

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
        { key: 'date', title: '到仓截止', width: 'date', render: (row) => `${displayDate(row.demand_date)} 前入仓` },
        { key: 'customer', title: '客户', width: 'identity', render: (row) => String(row.customer_name ?? row.customerName ?? row.customer_id ?? '-') },
        { key: 'product', title: 'SKU', width: 'identity', render: (row) => String(row.product_name ?? row.productName ?? row.product_id ?? '-') },
        { key: 'warehouse', title: '目标仓', width: 'identity', render: (row) => String(row.warehouse_name ?? row.warehouseName ?? row.warehouse_id ?? row.affected_warehouse_id ?? '-') },
        { key: 'qty', title: '需安排吨数', width: 'quantity', render: (row) => `${ton(row.shortage_qty_ton ?? row.shortageQtyTon)} 吨` },
        { key: 'reason', title: '原因', width: 'wide-content', render: (row) => String(row.reason ?? '-') },
      ]} />
    )
  }

  function renderAlertTable(rows: Record<string, unknown>[]) {
    return (
      <DataTable rows={rows} empty="当前周期没有未处理预警" columns={[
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
        { key: 'shortage', title: '需安排吨数', width: 'quantity', render: (row) => `${ton(row.shortage_qty_ton)} 吨` },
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
        <section className={!forecastKnown ? 'supply-status' : hasSupplyRisk ? 'supply-status supply-status--risk' : 'supply-status supply-status--ok'} aria-label="供货状态摘要">
          <div className="supply-status__copy">
            <span>{summaryRangeLabel}</span>
            <h2>{statusHeadline}</h2>
            <p>{statusDescription}</p>
          </div>
          <div className="supply-status__kpis" aria-label="总览 KPI 下钻">
            <StatGrid
              stats={[
                {
                  label: '需求',
                  value: `${ton(totals.required)} 吨`,
                  formula: coverageFormula.demand,
                  description: `${summaryLabel}应供总量`,
                  onClick: () => void openPeriodDetail('demands'),
                  actionLabel: `需求，${ton(totals.required)} 吨，查看明细`,
                },
                {
                  label: '覆盖率',
                  value: forecastKnown ? `${coveragePercent.toFixed(1)}%` : '待确认',
                  tone: forecastKnown ? coveragePercent >= 100 ? 'ok' : coveragePercent >= 80 ? 'warn' : 'danger' : undefined,
                  formula: coverageFormula.coverage,
                  description: forecastKnown ? `已覆盖 ${ton(totals.allocated)} 吨` : '预测覆盖待确认',
                  onClick: forecastKnown ? () => void openPeriodDetail('coverage') : undefined,
                  actionLabel: forecastKnown ? `覆盖率，${coveragePercent.toFixed(1)}%，查看明细` : undefined,
                },
                {
                  label: '缺口',
                  value: forecastKnown ? `${ton(totals.shortage)} 吨` : '待确认',
                  tone: forecastKnown ? totals.shortage > 0 ? 'danger' : 'ok' : undefined,
                  formula: coverageFormula.cardShortage,
                  description: forecastKnown ? `${shortageComboCount} 个组合需处理` : '预测缺口待确认',
                  onClick: forecastKnown ? () => void openPeriodDetail('shortages') : undefined,
                  actionLabel: forecastKnown ? `缺口，${ton(totals.shortage)} 吨，查看明细` : undefined,
                },
                {
                  label: '预警',
                  value: forecastKnown ? `${totals.alerts}` : '待确认',
                  tone: forecastKnown ? totals.alerts > 0 ? 'warn' : 'ok' : undefined,
                  formula: coverageFormula.alerts,
                  description: forecastKnown ? '未处理供货预警' : '预测预警待确认',
                  onClick: forecastKnown ? () => void openPeriodDetail('alerts') : undefined,
                  actionLabel: forecastKnown ? `预警，${totals.alerts}，查看明细` : undefined,
                },
              ]}
            />
          </div>
        </section>
        <Panel title="补货优先级">
          {shortageError ? <p className="muted">{shortageError}</p> : null}
          {!forecastKnown ? <p className="muted">预测缺口待确认，暂不将历史缺口列为当前待补。</p> : openShortageRows.length > 0 ? (
            <DataTable
              rows={openShortageRows.slice(0, 6) as unknown as Record<string, unknown>[]}
              columns={[
                { key: 'identity', title: '客户 / SKU', width: 'wide-content', render: (row) => <strong>{String(row.customerName)} / {String(row.productName)}</strong> },
                { key: 'deadline', title: '到仓截止', width: 'date', render: (row) => `${displayDate(row.demandDate)} 前入仓` },
                { key: 'warehouse', title: '目标仓', width: 'identity', render: (row) => String(row.warehouseName ?? '-') },
                { key: 'shortage', title: '需安排吨数', width: 'quantity', render: (row) => `${ton(row.shortageQtyTon)} 吨` },
                { key: 'owner', title: '负责人', width: 'content', render: (row) => row.owner ? String(row.owner) : <span className="muted">未指派</span> },
                { key: 'status', title: '处理状态', width: 'status', render: (row) => (
                  <span className={shortageStatusBadgeClass(String(row.status ?? ''))}>
                    {shortageStatusLabel(String(row.status ?? ''))}
                  </span>
                ) },
                { key: 'action', title: '动作', width: 'actions', render: (row) => (
                  <TextAction onClick={() => onOpenShortage(row as unknown as ShortageWorklistRow)}>
                    看补货队列
                  </TextAction>
                ) },
              ]}
            />
          ) : <EmptyState title="当前没有待补缺口" />}
        </Panel>
        <Panel title="周期摘要" titleHint="按周期汇总需求、覆盖、缺口和预警；逐 SKU 横向扫描请切到矩阵">
          <div className="coverage-controls">
            <SegmentedControl
              label="周期模式"
              value={periodMode}
              options={[
                { value: 'fixed', label: '本周 / 下周 / 本月 / 下月' },
                { value: 'custom', label: '自定义日期' },
              ]}
              onChange={(value) => setPeriodMode(value as 'fixed' | 'custom')}
            />
            {periodMode === 'custom' ? (
              <div className="coverage-custom-range">
                <Field label="开始" type="date" value={customFrom} onChange={setCustomFrom} />
                <Field label="结束" type="date" value={customTo} onChange={setCustomTo} />
              </div>
            ) : null}
          </div>

          {initialOverviewLoading ? <LoadingState message="总览加载中" /> : null}
          {error ? <ErrorState message={error} /> : null}
          {!loading && !error && !hasOverviewRows ? <EmptyState title="暂无覆盖数据" /> : null}

          {periodSummaries.length > 0 ? (
            <DataTable
              ariaLabel="周期摘要"
              rows={periodSummaries as unknown as Record<string, unknown>[]}
              empty="暂无周期摘要"
              columns={[
                { key: 'period', title: '周期', width: 'wide-content', render: (row) => <strong>{String(row.label)} · {String(row.range)}</strong> },
                { key: 'status', title: '状态', width: 'status', render: (row) => String(row.status) },
                { key: 'coverage', title: '覆盖率', width: 'quantity', render: (row) => row.forecastKnown === false ? '待确认' : `${n(row.coveragePercent).toFixed(1)}%` },
                { key: 'shortage', title: '待安排', width: 'quantity', render: (row) => row.forecastKnown === false ? '待确认' : `${ton(row.shortage)} 吨` },
                { key: 'demand', title: '需求', width: 'quantity', render: (row) => `${ton(row.required)} 吨` },
                { key: 'alerts', title: '预警', width: 'quantity', render: (row) => row.forecastKnown === false ? '待确认' : `${n(row.alerts)} 条` },
                { key: 'action', title: '动作', width: 'actions', render: (row) => row.forecastKnown === false ? <span className="muted">待确认</span> : (
                  <TextAction onClick={() => void openPeriodDetail('coverage', row as unknown as CoveragePeriod)}>
                    看周期明细
                  </TextAction>
                ) },
              ]}
            />
          ) : null}
        </Panel>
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
      title="总览"
      action={syncStatus}
    >
      {content}
    </Page>
  )
}
