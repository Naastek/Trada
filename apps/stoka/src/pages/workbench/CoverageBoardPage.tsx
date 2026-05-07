import { useMemo, useState } from 'react'
import { BarChart3, ClipboardList, RefreshCw } from 'lucide-react'
import { requestErrorMessage, requestJson } from '../../api/client'
import { CoverageBadge } from '../../components/CoverageBadge'
import { DrillDrawer } from '../../components/DrillDrawer'
import { LensSwitch, type CoverageLens } from '../../components/LensSwitch'
import { DataTable, Field, Page, Panel, StatGrid } from '../../components/Primitives'
import { EmptyState, ErrorState, Skeleton } from '../../components/states'
import { useApi } from '../../hooks/useApi'
import { n, todayLocalDate, ton } from '../../utils/format'

export type CoverageContext = {
  customerId?: string | null
  dcId?: string | null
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
  periods: Array<{ key: string; label: string; start: string; end: string }>
  rows: CoverageOverviewRow[]
}

type DrillPayload = {
  lens: CoverageLens
  period: { key: string; label: string; start: string; end: string }
  context: CoverageContext & {
    customerName?: string | null
    dcName?: string | null
    warehouseName?: string | null
    productName?: string | null
  }
  demands: Record<string, unknown>[]
  allocations: Record<string, unknown>[]
  shortages: Record<string, unknown>[]
  replenishmentRequirements: Record<string, unknown>[]
  alerts: Record<string, unknown>[]
}

const emptyOverview: CoverageOverviewResponse = { calculationRunId: null, periods: [], rows: [] }

function addDays(date: string, days: number) {
  const parsed = new Date(`${date}T00:00:00.000Z`)
  parsed.setUTCDate(parsed.getUTCDate() + days)
  return parsed.toISOString().slice(0, 10)
}

function statusLabel(status: string) {
  return {
    covered: '已覆盖',
    warning: '关注',
    risk: '风险',
    critical: '高风险',
    missing: '无覆盖',
    none: '无需求',
  }[status] ?? status
}

function cellContext(row: CoverageOverviewRow, cell: CoverageCell): CoverageContext {
  return {
    customerId: cell.customerId ?? row.customerId ?? null,
    dcId: cell.dcId ?? row.dcId ?? null,
    warehouseId: cell.warehouseId ?? row.warehouseId ?? null,
    productId: cell.productId ?? row.productId ?? null,
    periodKey: cell.periodKey,
    from: cell.periodStart,
    to: cell.periodEnd,
    rowKey: row.rowKey,
  }
}

export function CoverageBoardPage({
  onRecalculate,
  busy,
  onOpenShortage,
  onOpenTrend,
}: {
  onRecalculate: () => Promise<void>
  busy: boolean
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
  const url = periodMode === 'custom'
    ? `/api/coverage/overview?lens=${lens}&period=custom&from=${customFrom}&to=${customTo}`
    : `/api/coverage/overview?lens=${lens}`
  const { data, loading, error, reload } = useApi<CoverageOverviewResponse>(url, emptyOverview)
  const periods = data.periods ?? emptyOverview.periods
  const overviewRows = data.rows ?? emptyOverview.rows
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
  const summaryLabel = summaryPeriod?.key === 'custom' ? '自定义' : summaryPeriod?.label ?? '当前'

  async function runCalculation() {
    await onRecalculate()
    await reload()
  }

  async function openCell(row: CoverageOverviewRow, cell: CoverageCell) {
    setSelected({ row, cell })
    setDrill(null)
    setDrillError('')
    setDrillLoading(true)
    const params = new URLSearchParams({
      lens,
      rowKey: row.rowKey,
      periodKey: cell.periodKey,
      from: cell.periodStart,
      to: cell.periodEnd,
    })
    try {
      setDrill(await requestJson<DrillPayload>(`/api/coverage/drill?${params}`))
    } catch (nextError) {
      setDrillError(requestErrorMessage(nextError, '覆盖明细加载失败'))
    } finally {
      setDrillLoading(false)
    }
  }

  return (
    <Page
      eyebrow="COVERAGE"
      title="覆盖看板"
      action={(
        <button className="primary-button" type="button" disabled={busy} onClick={() => void runCalculation()}>
          <RefreshCw size={15} />{busy ? '计算中' : '重新计算'}
        </button>
      )}
    >
      <div className="stack">
        <StatGrid
          stats={[
            { label: `${summaryLabel}覆盖`, value: `${coveragePercent.toFixed(1)}%`, tone: coveragePercent >= 100 ? 'ok' : coveragePercent >= 80 ? 'warn' : 'danger' },
            { label: `${summaryLabel}需求`, value: `${ton(totals.required)} 吨` },
            { label: `${summaryLabel}缺口`, value: `${ton(totals.shortage)} 吨`, tone: totals.shortage > 0 ? 'danger' : 'ok' },
            { label: '未处理预警', value: totals.alerts, tone: totals.alerts > 0 ? 'danger' : 'ok' },
          ]}
        />
        <Panel title="客户 x SKU" hint="覆盖看板按业务安排周期展示缺口">
          <div className="coverage-controls">
            <LensSwitch value={lens} onChange={setLens} />
            <div className="lens-switch" role="tablist" aria-label="周期模式">
              <button
                className={periodMode === 'fixed' ? 'lens-switch__item lens-switch__item--active' : 'lens-switch__item'}
                type="button"
                role="tab"
                aria-selected={periodMode === 'fixed'}
                onClick={() => setPeriodMode('fixed')}
              >
                本周 / 下周 / 本月 / 下月
              </button>
              <button
                className={periodMode === 'custom' ? 'lens-switch__item lens-switch__item--active' : 'lens-switch__item'}
                type="button"
                role="tab"
                aria-selected={periodMode === 'custom'}
                onClick={() => setPeriodMode('custom')}
              >
                自定义日期
              </button>
            </div>
            {periodMode === 'custom' ? (
              <div className="coverage-custom-range">
                <Field label="开始" type="date" value={customFrom} onChange={setCustomFrom} />
                <Field label="结束" type="date" value={customTo} onChange={setCustomTo} />
              </div>
            ) : null}
          </div>
        </Panel>

        {loading ? <Skeleton label="覆盖看板加载中" /> : null}
        {error ? <ErrorState message={error} /> : null}
        {!loading && !error && overviewRows.length === 0 ? <EmptyState title="暂无覆盖数据，请先运行计算" /> : null}

        {!loading && !error && overviewRows.length > 0 ? (
          <div className="coverage-table-wrap">
            <table className="coverage-overview-table">
              <thead>
                <tr>
                  <th>{lens === 'customer_product' ? '客户 x SKU' : lens === 'warehouse_product' ? '仓库 x SKU' : '客户 x DC'}</th>
                  {periods.map((period) => (
                    <th key={period.key}>
                      <strong>{period.label}</strong>
                      <span>{period.start} 至 {period.end}</span>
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
                      if (!cell) return <td key={period.key} className="coverage-cell coverage-cell--empty">-</td>
                      return (
                        <td key={period.key}>
                          <button
                            className={`coverage-cell coverage-cell--${cell.status}`}
                            type="button"
                            disabled={cell.status === 'none'}
                            onClick={() => void openCell(row, cell)}
                          >
                            <span className="coverage-cell__top">
                              <strong>{cell.status === 'none' ? '无需求' : `${Number(cell.coveragePercent).toFixed(1)}%`}</strong>
                              <CoverageBadge percent={cell.status === 'none' ? undefined : Number(cell.coveragePercent)} status={cell.status} />
                            </span>
                            <span>缺口 {ton(cell.shortageQtyTon)} 吨</span>
                            <span>{statusLabel(cell.status)} · 预警 {cell.openAlertCount}</span>
                          </button>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>

      <DrillDrawer
        open={Boolean(selected)}
        title={selected ? `${selected.row.labelPrimary} / ${selected.cell.periodLabel}` : '覆盖明细'}
        onClose={() => {
          setSelected(null)
          setDrill(null)
          setDrillError('')
          setDrillLoading(false)
        }}
      >
        {selected ? (
          <div className="stack">
            <div className="drawer-metrics">
              <div><span>需求</span><strong>{ton(selected.cell.requiredQtyTon)} 吨</strong></div>
              <div><span>已覆盖</span><strong>{ton(selected.cell.allocatedQtyTon)} 吨</strong></div>
              <div><span>缺口</span><strong>{ton(selected.cell.shortageQtyTon)} 吨</strong></div>
              <div><span>未处理预警</span><strong>{selected.cell.openAlertCount}</strong></div>
            </div>
            <div className="page-actions">
              <button className="secondary-button" type="button" onClick={() => onOpenShortage(cellContext(selected.row, selected.cell))}>
                <ClipboardList size={15} />缺口处理
              </button>
              <button className="secondary-button" type="button" onClick={() => onOpenTrend(cellContext(selected.row, selected.cell))}>
                <BarChart3 size={15} />SKU 趋势
              </button>
            </div>
            {drillLoading ? <Skeleton label="明细链路加载中" /> : null}
            {drillError ? <ErrorState message={drillError} /> : null}
            {drill ? (
              <>
                <Panel title="缺口清单" hint={`${drill.shortages.length} 条`}>
                  <DataTable rows={drill.shortages} columns={[
                    { key: 'date', title: '需求日', render: (row) => String(row.demand_date ?? '-') },
                    { key: 'qty', title: '缺口吨数', render: (row) => String(row.shortage_qty_ton ?? '-') },
                    { key: 'risk', title: '风险', render: (row) => String(row.risk_level ?? '-') },
                    { key: 'reason', title: '原因', render: (row) => String(row.reason ?? '-') },
                  ]} />
                </Panel>
                <Panel title="分配明细" hint={`${drill.allocations.length} 条`}>
                  <DataTable rows={drill.allocations} columns={[
                    { key: 'warehouse', title: '仓库', render: (row) => String(row.warehouse_name ?? row.source_warehouse_id ?? '-') },
                    { key: 'date', title: '可用日', render: (row) => String(row.available_date ?? '-') },
                    { key: 'qty', title: '分配吨数', render: (row) => String(row.allocated_qty_ton ?? '-') },
                    { key: 'source', title: '来源', render: (row) => String(row.source_type ?? '-') },
                  ]} />
                </Panel>
                <Panel title="预警与补货需求" hint={`${drill.alerts.length + drill.replenishmentRequirements.length} 条`}>
                  <DataTable rows={[...drill.alerts, ...drill.replenishmentRequirements]} columns={[
                    { key: 'type', title: '类型', render: (row) => row.alert_type ? '预警' : '补货需求' },
                    { key: 'date', title: '周期/日期', render: (row) => String(row.affected_date ?? `${row.period_start ?? '-'} 至 ${row.period_end ?? '-'}`) },
                    { key: 'qty', title: '吨数', render: (row) => String(row.affected_qty_ton ?? row.shortage_qty_ton ?? row.required_qty_ton ?? '-') },
                    { key: 'reason', title: '说明', render: (row) => String(row.reason ?? row.status ?? '-') },
                  ]} />
                </Panel>
              </>
            ) : null}
          </div>
        ) : null}
      </DrillDrawer>
    </Page>
  )
}
