import { useMemo, useState } from 'react'
import { BarChart3, ClipboardList, RefreshCw, Ship } from 'lucide-react'
import { requestErrorMessage, requestJson } from '../../api/client'
import { CoverageBadge } from '../../components/CoverageBadge'
import { DrillDrawer } from '../../components/DrillDrawer'
import { LensSwitch, type CoverageLens } from '../../components/LensSwitch'
import { DataTable, Field, Page, Panel, StatGrid } from '../../components/Primitives'
import { EmptyState, ErrorState, Skeleton } from '../../components/states'
import { useApi } from '../../hooks/useApi'
import { alertTypeLabel, n, todayLocalDate, ton } from '../../utils/format'
import { CalculationHistoryPanel } from './CalculationHistoryPage'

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
  status: string
  rowKey: string
}

type ShortageWorklistResponse = {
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

const emptyOverview: CoverageOverviewResponse = { calculationRunId: null, periods: [], rows: [] }
const emptyWorklist: ShortageWorklistResponse = { rows: [] }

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

function riskRank(riskLevel: string) {
  return { P0: 0, P1: 1, P2: 2, P3: 3 }[riskLevel as 'P0' | 'P1' | 'P2' | 'P3'] ?? 9
}

function supplyCellLabel(cell: CoverageCell) {
  const shortage = n(cell.shortageQtyTon)
  if (cell.status === 'none') return '无需求'
  if (shortage > 0) return `${ton(shortage)} 吨`
  return '可供货'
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

export function CoverageBoardPage({
  onOpenShortage,
  onOpenTrend,
  onOpenShipments,
}: {
  onOpenShortage: (context: CoverageContext) => void
  onOpenTrend: (context: CoverageContext) => void
  onOpenShipments: () => void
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
  const { data: shortageWorklist, error: shortageError } = useApi<ShortageWorklistResponse>('/api/shortage-worklist', emptyWorklist)
  const periods = data.periods ?? emptyOverview.periods
  const overviewRows = data.rows ?? emptyOverview.rows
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
  const replenishmentSummary = useMemo(() => {
    const openRows = shortageRows.filter((row) => n(row.shortageQtyTon) > 0)
    const uniqueCombos = new Set(openRows.map((row) => row.rowKey || `${row.customerId ?? ''}::${row.productId ?? ''}`))
    const totalShortage = openRows.reduce((sum, row) => sum + n(row.shortageQtyTon), 0)
    const priorityRows = [...openRows]
      .sort((left, right) => (
        left.demandDate.localeCompare(right.demandDate) ||
        riskRank(left.riskLevel) - riskRank(right.riskLevel) ||
        n(right.shortageQtyTon) - n(left.shortageQtyTon)
      ))
    return {
      totalShortage,
      comboCount: uniqueCombos.size,
      priorityRows,
      urgent: priorityRows[0] ?? null,
    }
  }, [shortageRows])
  const coveragePercent = totals.required > 0 ? Math.min((totals.allocated / totals.required) * 100, 999) : 0
  const summaryLabel = summaryPeriod?.key === 'custom' ? '自定义' : summaryPeriod?.label ?? '当前'

  async function refreshOverview() {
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
      title="供货总览"
      action={(
        <button className="primary-button" type="button" disabled={loading} onClick={() => void refreshOverview()}>
          <RefreshCw size={15} />刷新
        </button>
      )}
    >
      <div className="stack">
        <StatGrid
          stats={[
            { label: '需补客户/SKU', value: replenishmentSummary.comboCount, tone: replenishmentSummary.comboCount > 0 ? 'danger' : 'ok' },
            { label: '待安排吨数', value: `${ton(replenishmentSummary.totalShortage)} 吨`, tone: replenishmentSummary.totalShortage > 0 ? 'danger' : 'ok' },
            { label: '最近到仓截止', value: replenishmentSummary.urgent ? replenishmentSummary.urgent.demandDate : '不断货', tone: replenishmentSummary.urgent ? 'danger' : 'ok' },
            { label: `${summaryLabel}覆盖`, value: `${coveragePercent.toFixed(1)}%`, tone: coveragePercent >= 100 ? 'ok' : coveragePercent >= 80 ? 'warn' : 'danger' },
            { label: `${summaryLabel}需求`, value: `${ton(totals.required)} 吨` },
            { label: '未处理预警', value: totals.alerts, tone: totals.alerts > 0 ? 'danger' : 'ok' },
          ]}
        />
        <Panel
          title="需要安排船期"
          hint={replenishmentSummary.urgent ? `${replenishmentSummary.urgent.demandDate} 前入仓` : '当前没有待补缺口'}
          actions={(
            <button className="secondary-button" type="button" onClick={onOpenShipments}>
              <Ship size={15} />未来供应
            </button>
          )}
        >
          <div className={replenishmentSummary.urgent ? 'supply-decision supply-decision--danger' : 'supply-decision supply-decision--ok'}>
            {replenishmentSummary.urgent ? (
              <>
                <div className="supply-decision__main">
                  <strong>{replenishmentSummary.urgent.customerName} / {replenishmentSummary.urgent.productName}</strong>
                  <span>{replenishmentSummary.urgent.demandDate} 前入仓</span>
                </div>
                <div className="supply-decision__meta">
                  <span>{replenishmentSummary.urgent.warehouseName}</span>
                  <strong>{ton(replenishmentSummary.urgent.shortageQtyTon)} 吨</strong>
                  <span>{replenishmentSummary.urgent.riskLevel}</span>
                </div>
              </>
            ) : (
              <>
                <div className="supply-decision__main">
                  <strong>当前库存和未来供应可覆盖已录入需求</strong>
                  <span>继续关注客户计划、客户订单和未来供应变更</span>
                </div>
                <div className="supply-decision__meta">
                  <strong>不断货</strong>
                </div>
              </>
            )}
          </div>
          {shortageError ? <p className="muted">{shortageError}</p> : null}
          {replenishmentSummary.priorityRows.length > 0 ? (
            <DataTable
              rows={replenishmentSummary.priorityRows.slice(0, 6) as unknown as Record<string, unknown>[]}
              columns={[
                { key: 'identity', title: '客户 / SKU', render: (row) => <strong>{String(row.customerName)} / {String(row.productName)}</strong> },
                { key: 'deadline', title: '到仓截止', render: (row) => `${row.demandDate} 前入仓` },
                { key: 'warehouse', title: '目标仓', render: (row) => String(row.warehouseName ?? '-') },
                { key: 'shortage', title: '需安排吨数', render: (row) => `${ton(row.shortageQtyTon)} 吨` },
                { key: 'risk', title: '风险', render: (row) => String(row.riskLevel ?? '-') },
                { key: 'action', title: '动作', render: (row) => (
                  <button className="text-action" type="button" onClick={() => onOpenShortage(row as unknown as ShortageWorklistRow)}>
                    看补货清单
                  </button>
                ) },
              ]}
            />
          ) : null}
        </Panel>
        <Panel title="供货矩阵" hint="按客户、SKU、仓库和周期看能否供上">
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

        {loading ? <Skeleton label="供货总览加载中" /> : null}
        {error ? <ErrorState message={error} /> : null}
        {!loading && !error && overviewRows.length === 0 ? <EmptyState title="暂无覆盖数据" /> : null}

        {!loading && !error && overviewRows.length > 0 ? (
          <div className="coverage-table-wrap">
            <table className="coverage-overview-table">
              <thead>
                <tr>
                  <th>{lens === 'customer_product' ? '客户 / SKU' : lens === 'warehouse_product' ? '仓库 / SKU' : '客户 / 大仓'}</th>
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
                              <strong>{supplyCellLabel(cell)}</strong>
                              <CoverageBadge percent={cell.status === 'none' ? undefined : Number(cell.coveragePercent)} status={cell.status} />
                            </span>
                            <span>需求 {ton(cell.requiredQtyTon)} 吨 / 已覆盖 {ton(cell.allocatedQtyTon)} 吨</span>
                            <span>{n(cell.shortageQtyTon) > 0 ? `${cell.periodEnd} 前补足` : statusLabel(cell.status)} · 预警 {cell.openAlertCount}</span>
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
        <CalculationHistoryPanel showHeading />
      </div>

      <DrillDrawer
        open={Boolean(selected)}
        title={selected ? `${selected.row.labelPrimary} / ${selected.cell.periodLabel}` : '供货明细'}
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
              <div><span>应供量</span><strong>{ton(selected.cell.requiredQtyTon)} 吨</strong></div>
              <div><span>已覆盖</span><strong>{ton(selected.cell.allocatedQtyTon)} 吨</strong></div>
              <div><span>需补货</span><strong>{ton(selected.cell.shortageQtyTon)} 吨</strong></div>
              <div><span>到仓截止</span><strong>{selected.cell.periodEnd}</strong></div>
              <div><span>未处理预警</span><strong>{selected.cell.openAlertCount}</strong></div>
            </div>
            <div className="page-actions">
              <button className="secondary-button" type="button" onClick={() => onOpenShortage(cellContext(selected.row, selected.cell))}>
                <ClipboardList size={15} />补货清单
              </button>
              <button className="secondary-button" type="button" onClick={() => onOpenTrend(cellContext(selected.row, selected.cell))}>
                <BarChart3 size={15} />库存走势
              </button>
              <button className="secondary-button" type="button" onClick={onOpenShipments}>
                <Ship size={15} />未来供应
              </button>
            </div>
            {drillLoading ? <Skeleton label="明细链路加载中" /> : null}
            {drillError ? <ErrorState message={drillError} /> : null}
            {drill ? (
              <>
                <Panel title="补货缺口" hint={`${drill.shortages.length} 条`}>
                  <DataTable rows={drill.shortages} columns={[
                    { key: 'date', title: '到仓截止', render: (row) => `${row.demand_date ?? '-'} 前入仓` },
                    { key: 'qty', title: '需安排吨数', render: (row) => `${ton(row.shortage_qty_ton)} 吨` },
                    { key: 'risk', title: '风险', render: (row) => String(row.risk_level ?? '-') },
                    { key: 'reason', title: '原因', render: (row) => String(row.reason ?? '-') },
                  ]} />
                </Panel>
                <Panel title="已覆盖来源" hint={`${drill.allocations.length} 条`}>
                  <DataTable rows={drill.allocations} columns={[
                    { key: 'warehouse', title: '仓库', render: (row) => String(row.warehouse_name ?? row.source_warehouse_id ?? '-') },
                    { key: 'date', title: '可用日', render: (row) => String(row.available_date ?? '-') },
                    { key: 'qty', title: '分配吨数', render: (row) => String(row.allocated_qty_ton ?? '-') },
                    { key: 'source', title: '来源', render: (row) => row.source_type === 'shipment' ? '未来供应' : '当前库存' },
                  ]} />
                </Panel>
                <Panel title="预警与补货需求" hint={`${drill.alerts.length + drill.replenishmentRequirements.length} 条`}>
                  <DataTable rows={[...drill.alerts, ...drill.replenishmentRequirements]} columns={[
                    { key: 'type', title: '类型', render: (row) => row.alert_type ? alertTypeLabel(row.alert_type) : '补货需求' },
                    { key: 'date', title: '到仓截止/周期', render: (row) => String(row.affected_date ?? `${row.period_start ?? '-'} 至 ${row.period_end ?? '-'}`) },
                    { key: 'qty', title: '吨数', render: (row) => `${ton(row.affected_qty_ton ?? row.shortage_qty_ton ?? row.required_qty_ton)} 吨` },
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
