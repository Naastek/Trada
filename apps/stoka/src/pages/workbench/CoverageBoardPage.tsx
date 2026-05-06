import { useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { CoverageBoardResponse, CoverageBoardRow, CoverageProduct } from '../../types'
import { useApi } from '../../hooks/useApi'
import { requestErrorMessage, requestJson } from '../../api/client'
import { todayLocalDate } from '../../utils/format'
import { Page, Panel, DataTable } from '../../components/Primitives'
import { CoverageBadge } from '../../components/CoverageBadge'
import { DrillDrawer } from '../../components/DrillDrawer'
import { LensSwitch, type CoverageLens } from '../../components/LensSwitch'
import { MiniTimeline } from '../../components/MiniTimeline'
import { EmptyState, ErrorState, Skeleton } from '../../components/states'

const emptyBoard: CoverageBoardResponse = { period: { start: '', end: '' }, rows: [] }

function addDays(date: string, days: number) {
  const parsed = new Date(`${date}T00:00:00.000Z`)
  parsed.setUTCDate(parsed.getUTCDate() + days)
  return parsed.toISOString().slice(0, 10)
}

type DrillPayload = {
  effectiveDemand?: {
    totalQtyTon?: string
    sourceTier?: string | null
    sourceDemandIds?: string[]
  }
  allocations?: unknown[]
  shortages?: unknown[]
  quotas?: unknown[]
  alerts?: unknown[]
  shortage?: {
    qtyTon?: string
    reason?: string | null
    riskLevel?: string | null
    suggestedAction?: string | null
  }
}

function sourceLabel(value: unknown) {
  if (value === 'customer_plan') return '客户计划'
  if (value === 'actual_pickup') return '历史提货'
  if (value === 'rough_midterm' || value === 'detailed_nearterm') return '历史计划'
  return String(value ?? '-')
}

function rowKeyFor(lens: CoverageLens, row: CoverageBoardRow, product: CoverageProduct) {
  if (lens === 'customer_product') return `${row.customerId}::${product.productId}`
  return row.customerId
}

function queryForProduct(
  lens: CoverageLens,
  period: CoverageBoardResponse['period'],
  row: CoverageBoardRow,
  product: CoverageProduct,
) {
  const params = new URLSearchParams({
    lens,
    rowKey: rowKeyFor(lens, row, product),
    weekStart: period.from ?? period.start,
    weekEnd: period.to ?? period.end,
  })
  const meta = { ...(row.meta ?? {}), ...(product.meta ?? {}) }
  if (lens === 'customer_product') {
    params.set('customerId', row.customerId)
    params.set('productId', product.productId)
  }
  for (const key of ['customerId', 'productId', 'warehouseId', 'dcId']) {
    const value = meta[key]
    if (typeof value === 'string' && value) params.set(key, value)
  }
  return `/api/coverage/cell?${params}`
}

export function CoverageBoardPage({
  onRecalculate,
  busy,
}: {
  onRecalculate: () => Promise<void>
  busy: boolean
}) {
  const [period, setPeriod] = useState('this_week')
  const [customFrom, setCustomFrom] = useState(todayLocalDate())
  const [customTo, setCustomTo] = useState(() => addDays(todayLocalDate(), 6))
  const [lens, setLens] = useState<CoverageLens>('customer_product')
  const [drillTitle, setDrillTitle] = useState('')
  const [drillSummary, setDrillSummary] = useState<CoverageProduct | null>(null)
  const [drill, setDrill] = useState<DrillPayload | null>(null)
  const [drillLoading, setDrillLoading] = useState(false)
  const [drillError, setDrillError] = useState('')
  const url = period === 'custom'
    ? `/api/coverage/board?period=custom&from=${customFrom}&to=${customTo}&lens=${lens}`
    : `/api/coverage/board?period=${period}&lens=${lens}`
  const { data, loading, error, reload } = useApi<CoverageBoardResponse>(url, emptyBoard)
  const totals = useMemo(
    () => data.rows.reduce((summary, row) => ({
      required: summary.required + Number(row.requiredQtyTon),
      allocated: summary.allocated + Number(row.allocatedQtyTon),
      shortage: summary.shortage + Number(row.shortageQtyTon),
      alerts: summary.alerts + row.alertCounts.open,
    }), { required: 0, allocated: 0, shortage: 0, alerts: 0 }),
    [data.rows],
  )
  const coveragePercent = totals.required > 0 ? Math.min((totals.allocated / totals.required) * 100, 999) : 0

  async function runCalculation() {
    await onRecalculate()
    await reload()
  }

  async function openProduct(row: CoverageBoardRow, product: CoverageProduct) {
    setDrillTitle(`${row.customerName} / ${product.productName}`)
    setDrillSummary(product)
    setDrill(null)
    setDrillError('')
    setDrillLoading(true)
    try {
      setDrill(await requestJson<DrillPayload>(queryForProduct(lens, data.period, row, product)))
    } catch (error) {
      setDrillError(requestErrorMessage(error, '明细加载失败'))
    } finally {
      setDrillLoading(false)
    }
  }

  return (
    <Page
      eyebrow="COVERAGE"
      title="覆盖看板"
      action={(
        <div className="page-actions">
          <select className="header-select" value={period} onChange={(event) => setPeriod(event.target.value)}>
            <option value="this_week">本周</option>
            <option value="next_week">下周</option>
            <option value="this_month">本月</option>
            <option value="custom">自定义</option>
          </select>
          {period === 'custom' ? (
            <>
              <input className="header-select" type="date" value={customFrom} onChange={(event) => setCustomFrom(event.target.value)} />
              <input className="header-select" type="date" value={customTo} onChange={(event) => setCustomTo(event.target.value)} />
            </>
          ) : null}
          <button className="primary-button" type="button" disabled={busy} onClick={() => void runCalculation()}>
            <RefreshCw size={15} />{busy ? '计算中' : '重新计算'}
          </button>
        </div>
      )}
    >
      <div className="stack">
        <div className="workbench-toolbar">
          <LensSwitch value={lens} onChange={setLens} />
          <span className="muted">{data.period?.from && data.period?.to ? `${data.period.label ?? ''} ${data.period.from} 至 ${data.period.to}` : '等待数据'}</span>
        </div>
        <section className="coverage-summary-grid" aria-label="覆盖汇总">
          <div className="coverage-summary-card">
            <span>整体覆盖</span>
            <strong>{coveragePercent.toFixed(1)}%</strong>
            <CoverageBadge percent={coveragePercent} />
          </div>
          <div className="coverage-summary-card">
            <span>需求</span>
            <strong>{totals.required.toLocaleString('zh-CN')}</strong>
            <small>吨</small>
          </div>
          <div className="coverage-summary-card">
            <span>缺口</span>
            <strong>{totals.shortage.toLocaleString('zh-CN')}</strong>
            <small>吨</small>
          </div>
          <div className="coverage-summary-card">
            <span>未处理预警</span>
            <strong>{totals.alerts}</strong>
            <small>条</small>
          </div>
        </section>
        {loading ? <Skeleton label="覆盖看板加载中" /> : null}
        {error ? <ErrorState message={error} /> : null}
        {!loading && !error && data.rows.length === 0 ? <EmptyState title="暂无覆盖数据，请先运行计算" /> : null}
        <div className="coverage-card-grid">
          {data.rows.map((row) => (
            <Panel
              key={row.customerId}
              title={row.customerName}
              hint={`缺口 ${Number(row.shortageQtyTon).toLocaleString('zh-CN')} 吨，较上期 ${row.deltaVsPreviousPeriod ? `${row.deltaVsPreviousPeriod.coveragePercent}%` : '无基线'}`}
              actions={<CoverageBadge percent={Number(row.coveragePercent)} status={row.status} />}
            >
              <div className="customer-coverage-card">
                <div className="customer-coverage-card__stats">
                  <span>需求 {Number(row.requiredQtyTon).toLocaleString('zh-CN')} 吨</span>
                  <span>已覆盖 {Number(row.allocatedQtyTon).toLocaleString('zh-CN')} 吨</span>
                  <span>预警 {row.alertCounts.open} / {row.alertCounts.total}</span>
                </div>
                <MiniTimeline values={row.products.slice(0, 8).map((product) => ({ label: product.productName, percent: Number(product.coveragePercent) }))} />
                <div className="coverage-product-list">
                  {row.products.map((product) => (
                    <button
                      className="coverage-product-row"
                      type="button"
                      key={product.productId}
                      onClick={() => void openProduct(row, product)}
                    >
                      <span>{product.productName}</span>
                      <strong>{Number(product.shortageQtyTon) > 0 ? `缺 ${Number(product.shortageQtyTon).toLocaleString('zh-CN')} 吨` : '无缺口'}</strong>
                      <CoverageBadge percent={Number(product.coveragePercent)} status={product.status} />
                    </button>
                  ))}
                </div>
              </div>
            </Panel>
          ))}
        </div>
      </div>
      <DrillDrawer
        open={Boolean(drillTitle)}
        title={drillTitle || '覆盖明细'}
        onClose={() => {
          setDrillTitle('')
          setDrillSummary(null)
          setDrill(null)
          setDrillError('')
          setDrillLoading(false)
        }}
      >
        {drillError ? <ErrorState message={drillError} /> : null}
        {drillSummary ? (
          <div className="stack">
            <div className="drawer-metrics">
              <div><span>需求</span><strong>{Number(drillSummary.requiredQtyTon).toLocaleString('zh-CN')} 吨</strong></div>
              <div><span>已覆盖</span><strong>{Number(drillSummary.allocatedQtyTon).toLocaleString('zh-CN')} 吨</strong></div>
              <div><span>缺口</span><strong>{Number(drillSummary.shortageQtyTon).toLocaleString('zh-CN')} 吨</strong></div>
              <div><span>覆盖率</span><strong>{Number(drillSummary.coveragePercent).toFixed(1)}%</strong></div>
            </div>
            {drillLoading ? <Skeleton label="明细链路加载中" /> : null}
            {drill ? (
              <>
                <Panel title="生效需求" hint={`${drill.effectiveDemand?.totalQtyTon ?? '0.000'} 吨`}>
                  <DataTable rows={[drill.effectiveDemand ?? {}] as Record<string, unknown>[]} columns={[
                    { key: 'tier', title: '需求来源', render: (row) => sourceLabel(row.sourceTier) },
                    { key: 'qty', title: '吨数', render: (row) => String(row.totalQtyTon ?? '-') },
                    { key: 'ids', title: '需求单', render: (row) => Array.isArray(row.sourceDemandIds) ? row.sourceDemandIds.join(', ') : '-' },
                  ]} />
                </Panel>
                <Panel title="分配链路" hint={`${drill.allocations?.length ?? 0} 条`}>
                  <DataTable rows={(drill.allocations ?? []) as Record<string, unknown>[]} columns={[
                    { key: 'source', title: '来源', render: (row) => String(row.sourceType ?? row.source_type ?? '-') },
                    { key: 'warehouse', title: '仓库', render: (row) => String(row.warehouseName ?? row.warehouse_name ?? row.source_warehouse_id ?? '-') },
                    { key: 'qty', title: '吨数', render: (row) => String(row.qtyTon ?? row.allocated_qty_ton ?? '-') },
                    { key: 'date', title: '可用日', render: (row) => String(row.availableDate ?? row.available_date ?? '-') },
                  ]} />
                </Panel>
                <Panel title="缺口与预警" hint={drill.shortage?.riskLevel ? String(drill.shortage.riskLevel) : '当前链路'}>
                  <DataTable rows={[drill.shortage ?? {}, ...(drill.shortages ?? []), ...(drill.alerts ?? []), ...(drill.quotas ?? [])] as Record<string, unknown>[]} columns={[
                    { key: 'type', title: '类型', render: (row) => String(row.alert_type ? '预警' : row.shortage_qty_ton || row.qtyTon ? '缺口' : '额度') },
                    { key: 'reason', title: '说明', render: (row) => String(row.reason ?? row.suggestedAction ?? row.suggested_action ?? row.status ?? '-') },
                    { key: 'qty', title: '吨数', render: (row) => String(row.qtyTon ?? row.shortage_qty_ton ?? row.affected_qty_ton ?? row.required_qty_ton ?? '-') },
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
