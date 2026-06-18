import { useMemo, useState } from 'react'
import { BarChart3, ClipboardList } from 'lucide-react'
import { requestErrorMessage, requestJson } from '../../api/client'
import { DrillDrawer } from '../../components/DrillDrawer'
import { LensSwitch, type CoverageLens } from '../../components/LensSwitch'
import { Button, DataSyncStatus, DataTable, Field, FormulaValue, MatrixTable, Page, PageActions, Panel, SegmentedControl, Stack, TextAction } from '../../components/Primitives'
import { EmptyState, ErrorState, Skeleton } from '../../components/states'
import { useAutoDataSync } from '../../hooks/useAutoDataSync'
import { useApi } from '../../hooks/useApi'
import { DEFAULT_PLAN_MODEL, type PlanModel } from '../../planModel'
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

type CoverageCell = CoverageContext & {
  periodKey: string
  periodLabel: string
  periodStart: string
  periodEnd: string
  lens: CoverageLens
  rowKey: string
  requiredQtyTon: string
  allocatedQtyTon: string
  shortageQtyTon: string
  coveragePercent: string
  openAlertCount: number
  totalAlertCount: number
  status: 'covered' | 'warning' | 'risk' | 'critical' | 'missing' | 'none'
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
  periods: Array<{ key: string; label: string; start: string; end: string }>
  rows: CoverageOverviewRow[]
}

type CoverageCardStatus = 'ok' | 'risk' | 'critical' | 'missing'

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
  status: string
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

const emptyOverview: CoverageOverviewResponse = { calculationRunId: null, periods: [], rows: [] }
const emptyWorklist: ShortageWorklistResponse = { rows: [] }
const COVERAGE_LEGEND_STATUSES: CoverageCardStatus[] = ['ok', 'risk', 'critical', 'missing']

function addDays(date: string, days: number) {
  const parsed = new Date(`${date}T00:00:00.000Z`)
  parsed.setUTCDate(parsed.getUTCDate() + days)
  return parsed.toISOString().slice(0, 10)
}

function coverageCardStatus(status: CoverageCell['status']): CoverageCardStatus {
  if (status === 'missing') return 'missing'
  if (status === 'critical') return 'critical'
  if (status === 'warning' || status === 'risk') return 'risk'
  return 'ok'
}

function coverageCardStatusLabel(status: CoverageCardStatus) {
  return {
    ok: '没问题',
    risk: '风险',
    critical: '高风险',
    missing: '断供',
  }[status]
}

function coverageCardHeadline(cell: CoverageCell) {
  const shortage = n(cell.shortageQtyTon)
  if (cell.status === 'none') return { value: '-', unit: '', label: '无需求' }
  if (shortage > 0) return { value: ton(shortage), unit: '吨', label: '缺口' }
  return { value: Number(cell.coveragePercent).toFixed(1), unit: '%', label: '覆盖' }
}

function cellContext(row: CoverageOverviewRow, cell: CoverageCell): CoverageContext {
  return {
    customerId: cell.customerId ?? row.customerId ?? null,
    warehouseId: cell.warehouseId ?? row.warehouseId ?? null,
    productId: cell.productId ?? row.productId ?? null,
    periodKey: cell.periodKey,
    from: cell.periodStart,
    to: cell.periodEnd,
    rowKey: row.rowKey,
  }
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

export function CoverageBoardPage({
  planModel = DEFAULT_PLAN_MODEL,
  onOpenShortage,
  onOpenTrend,
}: {
  planModel?: PlanModel
  onOpenShortage: (context: CoverageContext) => void
  onOpenTrend: (context: CoverageContext) => void
}) {
  const [lens, setLens] = useState<CoverageLens>('customer_product')
  const [periodMode, setPeriodMode] = useState<'fixed' | 'custom'>('fixed')
  const [customFrom, setCustomFrom] = useState(todayLocalDate())
  const [customTo, setCustomTo] = useState(() => addDays(todayLocalDate(), 13))
  const [selected, setSelected] = useState<{ row: CoverageOverviewRow; cell: CoverageCell } | null>(null)
  const [drill, setDrill] = useState<DrillPayload | null>(null)
  const [drillLoading, setDrillLoading] = useState(false)
  const [drillError, setDrillError] = useState('')
  const [summaryDrill, setSummaryDrill] = useState<{ mode: SummaryDrillMode; title: string } | null>(null)
  const [periodDetail, setPeriodDetail] = useState<PeriodDetailPayload | null>(null)
  const [periodDetailLoading, setPeriodDetailLoading] = useState(false)
  const [periodDetailError, setPeriodDetailError] = useState('')
  const url = periodMode === 'custom'
    ? `/api/coverage/overview?lens=${lens}&period=custom&from=${customFrom}&to=${customTo}&planModel=${planModel}`
    : `/api/coverage/overview?lens=${lens}&planModel=${planModel}`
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
  const totals = useMemo(() => {
    const cells = summaryPeriod
      ? overviewRows.map((row) => row.cells[summaryPeriod.key]).filter(Boolean)
      : []
    return cells.reduce((summary, cell) => ({
      required: summary.required + n(cell.requiredQtyTon),
      allocated: summary.allocated + n(cell.allocatedQtyTon),
      shortage: summary.shortage + n(cell.shortageQtyTon),
      alerts: summary.alerts + n(cell.openAlertCount),
    }), { required: 0, allocated: 0, shortage: 0, alerts: 0 })
  }, [overviewRows, summaryPeriod])
  const coveragePercent = totals.required > 0 ? Math.min((totals.allocated / totals.required) * 100, 999) : 0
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
  const hasSupplyRisk = periodReplenishmentSummary.comboCount > 0 || totals.alerts > 0 || (totals.required > 0 && coveragePercent < 100)
  const statusHeadline = periodReplenishmentSummary.comboCount > 0
    ? `${summaryLabel}有 ${periodReplenishmentSummary.comboCount} 个缺口组合需要处理`
    : totals.alerts > 0
      ? `${summaryLabel}有 ${totals.alerts} 条未处理预警`
      : totals.required > 0 && coveragePercent < 100
        ? `${summaryLabel}覆盖率 ${coveragePercent.toFixed(1)}%，需要复核缺口`
        : `${summaryLabel}无供货风险`
  const statusDescription = (() => {
    if (periodReplenishmentSummary.comboCount > 0) {
      const deadline = periodReplenishmentSummary.urgent ? `，最早 ${displayDate(periodReplenishmentSummary.urgent.demandDate)} 前入仓` : ''
      return `待安排 ${ton(periodReplenishmentSummary.totalShortage)} 吨${deadline}。`
    }

    if (totals.alerts > 0) {
      return `暂无待补吨数，请先处理 ${totals.alerts} 条未处理预警。`
    }

    if (totals.required > 0 && coveragePercent < 100) {
      return `已覆盖 ${ton(totals.allocated)} / ${ton(totals.required)} 吨，请复核供货矩阵。`
    }

    if (totals.required > 0) {
      return `${ton(totals.required)} 吨需求已覆盖，当前没有待补缺口或未处理预警。`
    }

    return '当前周期没有需求，也没有待补缺口或未处理预警。'
  })()

  useAutoDataSync(async () => {
    await Promise.all([reload(), reloadShortageWorklist()])
  })

  async function openCell(row: CoverageOverviewRow, cell: CoverageCell) {
    setSelected({ row, cell })
    setSummaryDrill(null)
    setPeriodDetail(null)
    setPeriodDetailError('')
    setDrill(null)
    setDrillError('')
    setDrillLoading(true)
    const params = new URLSearchParams({
      lens,
      rowKey: row.rowKey,
      periodKey: cell.periodKey,
      from: cell.periodStart,
      to: cell.periodEnd,
      planModel,
    })
    try {
      setDrill(await requestJson<DrillPayload>(`/api/coverage/drill?${params}`))
    } catch (nextError) {
      setDrillError(requestErrorMessage(nextError, '覆盖明细加载失败'))
    } finally {
      setDrillLoading(false)
    }
  }

  async function openPeriodDetail(mode: SummaryDrillMode) {
    if (!summaryPeriod) return
    setSelected(null)
    setDrill(null)
    setDrillError('')
    setSummaryDrill({ mode, title: summaryCopy[mode].title })
    setPeriodDetail(null)
    setPeriodDetailError('')
    setPeriodDetailLoading(true)
    const params = new URLSearchParams({
      lens,
      periodKey: summaryPeriod.key,
      from: summaryPeriod.start,
      to: summaryPeriod.end,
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
        { key: 'date', title: '需求日期', render: (row) => displayDate(row.demand_date) },
        { key: 'customer', title: '客户', render: (row) => String(row.customer_name ?? row.customer_id ?? '-') },
        { key: 'product', title: 'SKU', render: (row) => String(row.product_name ?? row.product_id ?? '-') },
        { key: 'warehouse', title: '目标仓', render: (row) => String(row.warehouse_name ?? row.warehouse_id ?? '-') },
        { key: 'qty', title: '需求吨数', render: (row) => `${ton(row.quantity_ton ?? row.required_qty_ton)} 吨` },
      ]} />
    )
  }

  function renderShortageTable(rows: Record<string, unknown>[]) {
    return (
      <DataTable rows={rows} empty="当前周期没有缺口" columns={[
        { key: 'date', title: '到仓截止', render: (row) => `${displayDate(row.demand_date)} 前入仓` },
        { key: 'customer', title: '客户', render: (row) => String(row.customer_name ?? row.customerName ?? row.customer_id ?? '-') },
        { key: 'product', title: 'SKU', render: (row) => String(row.product_name ?? row.productName ?? row.product_id ?? '-') },
        { key: 'warehouse', title: '目标仓', render: (row) => String(row.warehouse_name ?? row.warehouseName ?? row.warehouse_id ?? row.affected_warehouse_id ?? '-') },
        { key: 'qty', title: '需安排吨数', render: (row) => `${ton(row.shortage_qty_ton ?? row.shortageQtyTon)} 吨` },
        { key: 'reason', title: '原因', render: (row) => String(row.reason ?? '-') },
      ]} />
    )
  }

  function renderAlertTable(rows: Record<string, unknown>[]) {
    return (
      <DataTable rows={rows} empty="当前周期没有未处理预警" columns={[
        { key: 'type', title: '类型', render: (row) => row.alert_type ? alertTypeLabel(row.alert_type) : '-' },
        { key: 'date', title: '影响日期', render: (row) => displayDate(row.affected_date) },
        { key: 'customer', title: '客户', render: (row) => String(row.customer_name ?? row.customer_id ?? '-') },
        { key: 'product', title: 'SKU', render: (row) => String(row.product_name ?? row.product_id ?? '-') },
        { key: 'warehouse', title: '仓库', render: (row) => String(row.warehouse_name ?? row.warehouse_id ?? '-') },
        { key: 'qty', title: '影响吨数', render: (row) => `${ton(row.affected_qty_ton)} 吨` },
        { key: 'reason', title: '说明', render: (row) => String(row.reason ?? '-') },
      ]} />
    )
  }

  function renderAllocationTable(rows: Record<string, unknown>[]) {
    return (
      <DataTable rows={rows} empty="当前周期没有已覆盖来源" columns={[
        { key: 'warehouse', title: '仓库', render: (row) => String(row.warehouse_name ?? row.source_warehouse_id ?? '-') },
        { key: 'date', title: '可用日', render: (row) => displayDate(row.available_date) },
        { key: 'qty', title: '分配吨数', render: (row) => `${ton(row.allocated_qty_ton)} 吨` },
        { key: 'source', title: '来源', render: (row) => sourceLabel(row.source_type) },
      ]} />
    )
  }

  function renderRequirementTable(rows: Record<string, unknown>[]) {
    return (
      <DataTable rows={rows} empty="当前周期没有仓库补货基准" columns={[
        { key: 'warehouse', title: '仓库', render: (row) => String(row.warehouse_name ?? row.warehouse_id ?? '-') },
        { key: 'customer', title: '客户', render: (row) => String(row.customer_name ?? row.customer_id ?? '-') },
        { key: 'product', title: 'SKU', render: (row) => String(row.product_name ?? row.product_id ?? '-') },
        { key: 'period', title: '周期', render: (row) => displayDateRange(row.period_start, row.period_end) },
        { key: 'required', title: '应补基准', render: (row) => `${ton(row.required_qty_ton)} 吨` },
        { key: 'shortage', title: '需安排吨数', render: (row) => `${ton(row.shortage_qty_ton)} 吨` },
      ]} />
    )
  }

  return (
    <Page
      title="供货总览"
      description="先看当前周期缺口、补货截止和预警，再下钻到客户、SKU、仓库和周期明细。"
      action={(
        <DataSyncStatus
          error={error || shortageError}
          lastSyncedAt={lastSyncedAt}
          loading={loading || shortageLoading}
          onRetry={() => {
            void Promise.all([reload(), reloadShortageWorklist()])
          }}
        />
      )}
    >
      <Stack>
        <section className={hasSupplyRisk ? 'supply-status supply-status--risk' : 'supply-status supply-status--ok'} aria-label="供货状态摘要">
          <div className="supply-status__copy">
            <span>{summaryRangeLabel}</span>
            <h2>{statusHeadline}</h2>
            <p>{statusDescription}</p>
          </div>
          <div className="supply-status__metrics" aria-label="供货状态明细入口">
            <button type="button" onClick={() => void openPeriodDetail('shortages')} aria-label={`查看缺口组合，${periodReplenishmentSummary.comboCount}`}>
              <span>缺口组合</span>
              <strong>
                <FormulaValue label="缺口组合" formula={coverageFormula.shortageCombos}>
                  {periodReplenishmentSummary.comboCount}
                </FormulaValue>
              </strong>
            </button>
            <button type="button" onClick={() => void openPeriodDetail('requirements')} aria-label={`查看补货吨数，${ton(periodReplenishmentSummary.totalShortage)} 吨`}>
              <span>待安排</span>
              <strong>
                <FormulaValue label="待安排" formula={coverageFormula.replenishment}>
                  {ton(periodReplenishmentSummary.totalShortage)} 吨
                </FormulaValue>
              </strong>
            </button>
            <button type="button" onClick={() => void openPeriodDetail('deadline')} aria-label={`查看最早入仓截止，${periodReplenishmentSummary.urgent ? displayDate(periodReplenishmentSummary.urgent.demandDate) : '无'}`}>
              <span>最早风险</span>
              <strong>
                <FormulaValue label="最早风险" formula={coverageFormula.deadline}>
                  {periodReplenishmentSummary.urgent ? displayDate(periodReplenishmentSummary.urgent.demandDate) : '无'}
                </FormulaValue>
              </strong>
            </button>
            <button type="button" onClick={() => void openPeriodDetail('coverage')} aria-label={`查看覆盖率，${coveragePercent.toFixed(1)}%`}>
              <span>覆盖率</span>
              <strong>
                <FormulaValue label="覆盖率" formula={coverageFormula.coverage}>
                  {coveragePercent.toFixed(1)}%
                </FormulaValue>
              </strong>
            </button>
            <button type="button" onClick={() => void openPeriodDetail('demands')} aria-label={`查看需求吨数，${ton(totals.required)} 吨`}>
              <span>需求</span>
              <strong>
                <FormulaValue label="需求" formula={coverageFormula.demand}>
                  {ton(totals.required)} 吨
                </FormulaValue>
              </strong>
            </button>
            <button type="button" onClick={() => void openPeriodDetail('alerts')} aria-label={`查看未处理预警，${totals.alerts}`}>
              <span>预警</span>
              <strong>
                <FormulaValue label="预警" formula={coverageFormula.alerts}>
                  {totals.alerts}
                </FormulaValue>
              </strong>
            </button>
          </div>
        </section>
        <Panel title="补货优先级">
          {shortageError ? <p className="muted">{shortageError}</p> : null}
          {openShortageRows.length > 0 ? (
            <DataTable
              rows={openShortageRows.slice(0, 6) as unknown as Record<string, unknown>[]}
              columns={[
                { key: 'identity', title: '客户 / SKU', render: (row) => <strong>{String(row.customerName)} / {String(row.productName)}</strong> },
                { key: 'deadline', title: '到仓截止', render: (row) => `${displayDate(row.demandDate)} 前入仓` },
                { key: 'warehouse', title: '目标仓', render: (row) => String(row.warehouseName ?? '-') },
                { key: 'shortage', title: '需安排吨数', render: (row) => `${ton(row.shortageQtyTon)} 吨` },
                { key: 'action', title: '动作', render: (row) => (
                  <TextAction onClick={() => onOpenShortage(row as unknown as ShortageWorklistRow)}>
                    看补货建议
                  </TextAction>
                ) },
              ]}
            />
          ) : <EmptyState title="当前没有待补缺口" />}
        </Panel>
        <Panel title="供货矩阵" hint="按客户、SKU、仓库和周期看能否供上">
          <div className="coverage-controls">
            <LensSwitch value={lens} onChange={setLens} />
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

          {initialOverviewLoading ? <Skeleton label="供货总览加载中" /> : null}
          {error ? <ErrorState message={error} /> : null}
          {!loading && !error && !hasOverviewRows ? <EmptyState title="暂无覆盖数据" /> : null}

          {hasOverviewRows ? (
          <div className="full-matrix-board">
            <div className="full-matrix-legend coverage-matrix-legend">
              <span className="full-matrix-legend__items" role="img" aria-label="颜色说明">
                {COVERAGE_LEGEND_STATUSES.map((status) => (
                  <span key={status} className="full-matrix-legend__item">
                    <i className={`full-matrix-legend__swatch full-matrix-legend__swatch--${status}`} aria-hidden="true" />
                    {coverageCardStatusLabel(status)}
                  </span>
                ))}
              </span>
            </div>
            <MatrixTable wrapClassName="coverage-table-wrap" tableClassName="coverage-overview-table coverage-overview-table--cards" ariaLabel="供货矩阵">
              <thead>
                <tr>
                  <th>{lens === 'customer_product' ? '客户 / SKU' : lens === 'warehouse_product' ? '仓库 / SKU' : '客户 / 大仓'}</th>
                  {periods.map((period) => (
                    <th key={period.key}>
                      <strong>{displayDateRange(period.start, period.end)}</strong>
                      <span>{period.key === 'custom' ? '自定义日期' : '固定周期'}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {overviewRows.map((row) => (
                  <tr key={row.rowKey}>
                    <th scope="row">
                      <strong>{row.labelPrimary}</strong>
                      <span>{row.labelSecondary}</span>
                    </th>
                    {periods.map((period) => {
                      const cell = row.cells[period.key]
                      if (!cell) return <td key={period.key} className="full-matrix-empty">-</td>
                      const visibleStatus = coverageCardStatus(cell.status)
                      const headline = coverageCardHeadline(cell)
                      return (
                        <td key={period.key}>
                          <button
                            className={`full-matrix-cell coverage-matrix-card full-matrix-cell--${visibleStatus}`}
                            type="button"
                            aria-label={[
                              row.labelPrimary,
                              row.labelSecondary,
                              displayDateRange(cell.periodStart, cell.periodEnd),
                              coverageCardStatusLabel(visibleStatus),
                              `${headline.label} ${headline.value}${headline.unit ? ` ${headline.unit}` : ''}`,
                              `需求 ${ton(cell.requiredQtyTon)} 吨`,
                              `已覆盖 ${ton(cell.allocatedQtyTon)} 吨`,
                              `预警 ${n(cell.openAlertCount)} 条`,
                            ].join(' · ')}
                            disabled={cell.status === 'none'}
                            onClick={() => void openCell(row, cell)}
                          >
                            <span className="full-matrix-cell__headline">
                              <strong className={headline.value === '-' ? 'full-matrix-cell__value full-matrix-cell__value--empty' : 'full-matrix-cell__value'}>
                                <FormulaValue label={headline.label} formula={headline.label === '覆盖' ? coverageFormula.cardCoverage : coverageFormula.cardShortage}>
                                  {headline.value}
                                  {headline.unit ? <span className="full-matrix-cell__unit">{headline.unit}</span> : null}
                                </FormulaValue>
                              </strong>
                              <span className="full-matrix-cell__label">{headline.label}</span>
                            </span>
                            <span className="full-matrix-cell__rows">
                              <span className="full-matrix-cell__row"><span>需求</span><FormulaValue label="需求" formula={coverageFormula.demand}><span>{ton(cell.requiredQtyTon)}</span></FormulaValue></span>
                              <span className="full-matrix-cell__row"><span>已供</span><FormulaValue label="已覆盖" formula="已覆盖 = 当前可用库存与可用船期按需求顺序分配后的吨数。"><span>{ton(cell.allocatedQtyTon)}</span></FormulaValue></span>
                              <span className="full-matrix-cell__row">
                                <span>预警</span>
                                <FormulaValue label="预警" formula={coverageFormula.alerts} className={n(cell.openAlertCount) > 0 ? 'full-matrix-cell__num--neg' : undefined}>
                                  <span>{n(cell.openAlertCount)}</span>
                                </FormulaValue>
                              </span>
                            </span>
                          </button>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </MatrixTable>
          </div>
          ) : null}
        </Panel>
      </Stack>

      <DrillDrawer
        open={Boolean(selected)}
        title={selected ? `${selected.row.labelPrimary} / ${displayDateRange(selected.cell.periodStart, selected.cell.periodEnd)}` : '供货明细'}
        onClose={() => {
          setSelected(null)
          setDrill(null)
          setDrillError('')
          setDrillLoading(false)
        }}
      >
        {selected ? (
          <Stack>
            <div className="drawer-metrics">
              <div><span>应供量</span><strong>{ton(selected.cell.requiredQtyTon)} 吨</strong></div>
              <div><span>已覆盖</span><strong>{ton(selected.cell.allocatedQtyTon)} 吨</strong></div>
              <div><span>需补货</span><strong>{ton(selected.cell.shortageQtyTon)} 吨</strong></div>
              <div><span>到仓截止</span><strong>{selected.cell.periodEnd}</strong></div>
              <div><span>未处理预警</span><strong>{selected.cell.openAlertCount}</strong></div>
            </div>
            <PageActions>
              <Button icon={<ClipboardList size={15} />} onClick={() => onOpenShortage(cellContext(selected.row, selected.cell))}>
                补货建议
              </Button>
              <Button icon={<BarChart3 size={15} />} onClick={() => onOpenTrend(cellContext(selected.row, selected.cell))}>
                库存走势
              </Button>
            </PageActions>
            {drillLoading ? <Skeleton label="明细链路加载中" /> : null}
            {drillError ? <ErrorState message={drillError} /> : null}
            {drill ? (
              <>
                <Panel title="需求明细" hint={`${drill.demands.length} 条`}>
                  {renderDemandTable(drill.demands)}
                </Panel>
                <Panel title="缺口明细" hint={`${drill.shortages.length} 条`}>
                  {renderShortageTable(drill.shortages)}
                </Panel>
                <Panel title="已覆盖来源" hint={`${drill.allocations.length} 条`}>
                  {renderAllocationTable(drill.allocations)}
                </Panel>
                <Panel title="预警明细" hint={`${drill.alerts.length} 条`}>
                  {renderAlertTable(drill.alerts)}
                </Panel>
                <Panel title="仓库补货基准" hint={`${drill.replenishmentRequirements.length} 条`}>
                  {renderRequirementTable(drill.replenishmentRequirements)}
                </Panel>
              </>
            ) : null}
          </Stack>
        ) : null}
      </DrillDrawer>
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
              <span>{summaryPeriod ? `${summaryPeriod.label}：${summaryPeriod.start} 至 ${summaryPeriod.end}` : '当前周期'}</span>
              <p>{summaryCopy[summaryDrill.mode].description}</p>
            </div>
            {periodDetailLoading ? <Skeleton label="周期明细加载中" /> : null}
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
    </Page>
  )
}
