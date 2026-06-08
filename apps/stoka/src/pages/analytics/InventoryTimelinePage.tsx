import { useEffect, useMemo, useState, type MouseEvent } from 'react'
import { RefreshCw } from 'lucide-react'
import { requestJson } from '../../api/client'
import { AppData } from '../../types'
import { activeCustomers, activeProducts, activeWarehouses, customerProducts, displayDate, n, productName, todayLocalDate, ton, warehouseName } from '../../utils/format'
import { Page, Panel, DataTable, Field, SelectField, Message, SegmentedControl, StatGrid } from '../../components/Primitives'
import type { CoverageContext } from '../workbench/CoverageBoardPage'

type TrendPoint = {
  date: string
  openingBalanceQtyTon?: string
  plannedQtyTon: string
  bufferedPlannedQtyTon: string
  customerOrderQtyTon: string
  inboundQtyTon: string
  inventoryBalanceQtyTon: string
}

type TrendTableMode = 'day' | 'week'

type TrendTableRow = {
  key: string
  label: string
  openingBalanceQtyTon: string
  customerOrderQtyTon: string
  plannedQtyTon: string
  bufferedPlannedQtyTon: string
  inboundQtyTon: string
  inventoryBalanceQtyTon: string
}

type StockoutWindow = {
  startIndex: number
  endIndex: number
  startDate: string
  endDate: string
  minBalanceQtyTon: number
}

type TrendResponse = {
  productId: string
  customerId: string | null
  warehouseId: string | null
  from: string
  to: string
  openingInventoryQtyTon: string
  openingInventoryWarning: string | null
  points: TrendPoint[]
}

const series = [
  { key: 'customerOrderQtyTon', label: '客户订单', color: '#c2410c' },
  { key: 'plannedQtyTon', label: '客户计划', color: '#2563eb' },
  { key: 'bufferedPlannedQtyTon', label: '安全计划', color: '#7c3aed' },
  { key: 'inventoryBalanceQtyTon', label: '预测库存余量', color: '#15803d' },
] as const

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00.000Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

function startOfIsoWeek(date: string) {
  const value = new Date(`${date}T00:00:00.000Z`)
  const day = value.getUTCDay() || 7
  value.setUTCDate(value.getUTCDate() - day + 1)
  return value.toISOString().slice(0, 10)
}

function fixedTon(value: unknown) {
  return n(value).toFixed(3)
}

function boundedDate(value: string, min: string, max: string) {
  if (value < min) return min
  if (value > max) return max
  return value
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value))
}

function chartY(value: number, min: number, max: number) {
  const height = 240
  const span = Math.max(max - min, 1)
  return 20 + ((max - value) / span) * height
}

function makeSeriesPoints(points: TrendPoint[], key: (typeof series)[number]['key'], min: number, max: number) {
  const width = 760
  const xStep = points.length === 1 ? 0 : width / (points.length - 1)
  return points.map((point, index) => {
    const value = n(point[key])
    return {
      index,
      date: point.date,
      key,
      value,
      x: 40 + index * xStep,
      y: chartY(value, min, max),
    }
  })
}

function makeStepPath(points: ReturnType<typeof makeSeriesPoints>) {
  if (points.length === 0) return ''
  if (points.length === 1) {
    return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`
  }

  const commands = [`M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`]
  for (let index = 1; index < points.length; index += 1) {
    const current = points[index]
    const previous = points[index - 1]
    commands.push(`L ${current.x.toFixed(1)} ${previous.y.toFixed(1)}`)
    commands.push(`L ${current.x.toFixed(1)} ${current.y.toFixed(1)}`)
  }

  return commands.join(' ')
}

function findStockoutWindows(points: TrendPoint[]): StockoutWindow[] {
  const windows: StockoutWindow[] = []
  let current: StockoutWindow | null = null

  points.forEach((point, index) => {
    const balance = n(point.inventoryBalanceQtyTon)
    if (balance < 0) {
      if (!current) {
        current = {
          startIndex: index,
          endIndex: index,
          startDate: point.date,
          endDate: point.date,
          minBalanceQtyTon: balance,
        }
      } else {
        current.endIndex = index
        current.endDate = point.date
        current.minBalanceQtyTon = Math.min(current.minBalanceQtyTon, balance)
      }
      return
    }

    if (current) {
      windows.push(current)
      current = null
    }
  })

  if (current) {
    windows.push(current)
  }

  return windows
}

export function InventoryTimelinePage({ data, initialContext }: { data: AppData; initialContext: CoverageContext }) {
  const defaultProductId = initialContext.productId ?? data.products.find((row) => row.status === 'active')?.id ?? ''
  const [customerId, setCustomerId] = useState(initialContext.customerId ?? '')
  const [warehouseId, setWarehouseId] = useState(initialContext.warehouseId ?? '')
  const [productId, setProductId] = useState(defaultProductId)
  const [from, setFrom] = useState(initialContext.from ?? todayLocalDate())
  const [to, setTo] = useState(initialContext.to ?? addDays(todayLocalDate(), 30))
  const [trend, setTrend] = useState<TrendResponse | null>(null)
  const [trendTableMode, setTrendTableMode] = useState<TrendTableMode>('day')
  const [hoveredPoint, setHoveredPoint] = useState<{ index: number } | null>(null)
  const [message, setMessage] = useState('')
  const customerOptions = activeCustomers(data)
  const filteredProducts = customerId ? customerProducts(data, customerId) : activeProducts(data)
  const warehouseOptions = activeWarehouses(data)
  const chartScale = useMemo(() => {
    const values = trend?.points.flatMap((point) => series.map((item) => n(point[item.key]))) ?? [0]
    const rawMin = Math.min(0, ...values)
    const rawMax = Math.max(1, ...values)
    const padding = Math.max((rawMax - rawMin) * 0.08, 1)
    return {
      min: rawMin < 0 ? rawMin - padding : 0,
      max: rawMax + padding,
    }
  }, [trend])
  const trendSummary = useMemo(() => {
    const points = trend?.points ?? []
    const firstStockout = points.find((point) => n(point.inventoryBalanceQtyTon) < 0) ?? null
    const inbound = points.reduce((sum, point) => sum + n(point.inboundQtyTon), 0)
    const orders = points.reduce((sum, point) => sum + n(point.customerOrderQtyTon), 0)
    const endingBalance = points.length ? n(points[points.length - 1].inventoryBalanceQtyTon) : 0
    const minBalance = points.length ? Math.min(...points.map((point) => n(point.inventoryBalanceQtyTon))) : 0
    return { firstStockout, inbound, orders, endingBalance, minBalance }
  }, [trend])
  const chartSeries = useMemo(() => {
    return trend
      ? series.map((item) => ({
          ...item,
          points: makeSeriesPoints(trend.points, item.key, chartScale.min, chartScale.max),
        }))
      : []
  }, [trend, chartScale])
  const chartChangePoints = useMemo(() => {
    const changed: Array<{ index: number; date: string; x: number; y: number; key: (typeof series)[number]['key']; color: string }> = []
    for (const seriesItem of chartSeries) {
      for (const point of seriesItem.points) {
        const previous = point.index === 0 ? null : seriesItem.points[point.index - 1]
        if (point.index === 0 || Math.abs(point.value - (previous?.value ?? 0)) > 0.000001) {
          changed.push({
            index: point.index,
            date: point.date,
            x: point.x,
            y: point.y,
            key: point.key,
            color: seriesItem.color,
          })
        }
      }
    }
    return changed
  }, [chartSeries])
  const chartBalancePoints = useMemo(() => chartSeries.find((item) => item.key === 'inventoryBalanceQtyTon')?.points ?? [], [chartSeries])
  const stockoutWindows = useMemo(() => findStockoutWindows(trend?.points ?? []), [trend])
  const changeDateIndexes = useMemo(() => {
    const indexes = new Set<number>()
    for (const point of chartChangePoints) {
      indexes.add(point.index)
    }
    return indexes
  }, [chartChangePoints])
  const tooltipInfo = useMemo(() => {
    if (!trend || !hoveredPoint || !chartBalancePoints[hoveredPoint.index]) return null
    const point = trend.points[hoveredPoint.index]
    const chartPoint = chartBalancePoints[hoveredPoint.index]
    if (!point) return null
    const date = displayDate(point.date)
    const lines = series.map((item) => ({
      label: item.label,
      value: fixedTon(point[item.key]),
      color: item.color,
    }))
    const lineHeight = 16
    const width = 228
    const verticalPadding = 8
    const height = 20 + verticalPadding + lines.length * (lineHeight + 2) + verticalPadding
    const x = clamp(chartPoint.x - width / 2, 46, 800 - width - 8)
    const y = clamp(chartPoint.y - height - 12, 16, 264 - height - 8)
    return { x, y, width, height, date, lines }
  }, [chartBalancePoints, hoveredPoint, trend])
  const trendTableRows = useMemo((): TrendTableRow[] => {
    const points = trend?.points ?? []
    if (trendTableMode === 'day') {
      return points.map((point) => ({
        key: point.date,
        label: displayDate(point.date),
        openingBalanceQtyTon: fixedTon(point.openingBalanceQtyTon ?? point.inventoryBalanceQtyTon),
        customerOrderQtyTon: fixedTon(point.customerOrderQtyTon),
        plannedQtyTon: fixedTon(point.plannedQtyTon),
        bufferedPlannedQtyTon: fixedTon(point.bufferedPlannedQtyTon),
        inboundQtyTon: fixedTon(point.inboundQtyTon),
        inventoryBalanceQtyTon: fixedTon(point.inventoryBalanceQtyTon),
      }))
    }

    const grouped = new Map<string, TrendPoint[]>()
    for (const point of points) {
      const weekStart = startOfIsoWeek(point.date)
      grouped.set(weekStart, [...(grouped.get(weekStart) ?? []), point])
    }

    return [...grouped.entries()].map(([weekStart, weekPoints]) => {
      const first = weekPoints[0]
      const last = weekPoints[weekPoints.length - 1]
      const weekEnd = addDays(weekStart, 6)
      const periodStart = boundedDate(weekStart, trend?.from ?? weekStart, trend?.to ?? weekEnd)
      const periodEnd = boundedDate(weekEnd, trend?.from ?? weekStart, trend?.to ?? weekEnd)
      return {
        key: weekStart,
        label: `${displayDate(periodStart)} 至 ${displayDate(periodEnd)}`,
        openingBalanceQtyTon: fixedTon(first?.openingBalanceQtyTon ?? first?.inventoryBalanceQtyTon),
        customerOrderQtyTon: fixedTon(weekPoints.reduce((sum, point) => sum + n(point.customerOrderQtyTon), 0)),
        plannedQtyTon: fixedTon(weekPoints.reduce((sum, point) => sum + n(point.plannedQtyTon), 0)),
        bufferedPlannedQtyTon: fixedTon(weekPoints.reduce((sum, point) => sum + n(point.bufferedPlannedQtyTon), 0)),
        inboundQtyTon: fixedTon(weekPoints.reduce((sum, point) => sum + n(point.inboundQtyTon), 0)),
        inventoryBalanceQtyTon: fixedTon(last?.inventoryBalanceQtyTon),
      }
    })
  }, [trend, trendTableMode])

  function handleTrendPointerMove(event: MouseEvent<SVGSVGElement>) {
    if (chartBalancePoints.length === 0) return
    const rect = event.currentTarget.getBoundingClientRect()
    const viewX = ((event.clientX - rect.left) / rect.width) * 840
    const xStep = chartBalancePoints.length === 1 ? 0 : 760 / (chartBalancePoints.length - 1)
    const nearestIndex = chartBalancePoints.length === 1
      ? 0
      : Math.round(clamp((viewX - 40) / xStep, 0, chartBalancePoints.length - 1))
    setHoveredPoint({ index: nearestIndex })
  }

  async function loadTrend() {
    if (!productId || !from || !to) return
    setMessage('')
    try {
      const params = new URLSearchParams({ productId, from, to })
      if (customerId) params.set('customerId', customerId)
      if (warehouseId) params.set('warehouseId', warehouseId)
      setTrend(await requestJson<TrendResponse>(`/api/inspection/sku-trend?${params}`))
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '趋势加载失败')
    }
  }

  useEffect(() => {
    if (!productId && defaultProductId) setProductId(defaultProductId)
  }, [defaultProductId, productId])

  useEffect(() => {
    void loadTrend()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productId, customerId, warehouseId, from, to])

  useEffect(() => {
    setCustomerId(initialContext.customerId ?? '')
    setWarehouseId(initialContext.warehouseId ?? '')
    setProductId(initialContext.productId ?? defaultProductId)
    setFrom(initialContext.from ?? todayLocalDate())
    setTo(initialContext.to ?? addDays(todayLocalDate(), 30))
  }, [defaultProductId, initialContext])

  return (
    <Page
      eyebrow="INSPECTION"
      title="库存走势"
      action={<button className="secondary-button" type="button" onClick={() => void loadTrend()}><RefreshCw size={15} />刷新</button>}
    >
      <div className="stack">
        <Message value={message} />
        <Message value={trend?.openingInventoryWarning ?? ''} />
        <StatGrid
          stats={[
            { label: '期初库存', value: `${ton(trend?.openingInventoryQtyTon)} 吨` },
            { label: '预计入仓', value: `${ton(trendSummary.inbound)} 吨` },
            { label: '客户订单', value: `${ton(trendSummary.orders)} 吨` },
            { label: '最早断货日', value: trendSummary.firstStockout ? displayDate(trendSummary.firstStockout.date) : '不断货', tone: trendSummary.firstStockout ? 'danger' : 'ok' },
            { label: '最低余量', value: `${ton(trendSummary.minBalance)} 吨`, tone: trendSummary.minBalance < 0 ? 'danger' : 'ok' },
            { label: '期末余量', value: `${ton(trendSummary.endingBalance)} 吨`, tone: trendSummary.endingBalance < 0 ? 'danger' : 'ok' },
          ]}
        />
        <Panel title="库存判断" hint={trendSummary.firstStockout ? `${displayDate(trendSummary.firstStockout.date)} 前补货入仓` : '所选周期不断货'}>
          <div className={trendSummary.firstStockout ? 'supply-decision supply-decision--danger' : 'supply-decision supply-decision--ok'}>
            <div className="supply-decision__main">
              <strong>{productName(data, productId)}</strong>
              <span>
                {trendSummary.firstStockout
                  ? `预计 ${displayDate(trendSummary.firstStockout.date)} 起库存为负，未来供应需在此前入仓`
                  : '所选周期内预测库存余量未跌破 0'}
              </span>
            </div>
            <div className="supply-decision__meta">
              <strong>{trendSummary.firstStockout ? `${ton(Math.abs(n(trendSummary.firstStockout.inventoryBalanceQtyTon)))} 吨` : `${ton(trendSummary.endingBalance)} 吨`}</strong>
            </div>
          </div>
        </Panel>
        <Panel title="筛选条件">
          <div className="form-grid">
            <SelectField
              label="客户"
              value={customerId}
              onChange={(nextCustomerId) => {
                setCustomerId(nextCustomerId)
                setProductId('')
              }}
              options={customerOptions.map((row) => ({ value: row.id, label: row.customer_name }))}
            />
            <SelectField
              label="港口大仓"
              value={warehouseId}
              onChange={setWarehouseId}
              options={warehouseOptions.map((row) => ({ value: row.id, label: warehouseName(data, row.id) }))}
            />
            <SelectField
              label="SKU"
              value={productId}
              onChange={setProductId}
              options={filteredProducts.map((row) => ({ value: row.id, label: row.product_name }))}
            />
            <Field label="开始日期" type="date" value={from} onChange={setFrom} />
            <Field label="结束日期" type="date" value={to} onChange={setTo} />
            <div className="form-actions">
              <button className="primary-button" type="button" onClick={() => void loadTrend()}>查看趋势</button>
            </div>
          </div>
        </Panel>
        <Panel title="单 SKU 供货走势" hint="客户订单、客户计划、安全计划和预测库存余量">
          <div className="form-summary">
            <strong>{productName(data, productId)}</strong>
            <span>期初库存 {ton(trend?.openingInventoryQtyTon)} 吨</span>
          </div>
          <svg
            aria-label="库存走势折线图"
            role="img"
            viewBox="0 0 840 300"
            className="trend-chart"
            onMouseMove={handleTrendPointerMove}
            onMouseLeave={() => setHoveredPoint(null)}
            onMouseEnter={handleTrendPointerMove}
            style={{ cursor: 'crosshair' }}
          >
            <line x1="40" y1="260" x2="800" y2="260" stroke="#d8dee4" />
            <line x1="40" y1="20" x2="40" y2="260" stroke="#d8dee4" />
            {[chartScale.min, (chartScale.min + chartScale.max) / 2, chartScale.max].map((value) => (
              <g key={value}>
                <line x1="40" y1={chartY(value, chartScale.min, chartScale.max)} x2="800" y2={chartY(value, chartScale.min, chartScale.max)} stroke="#eef1f4" />
                <text x="6" y={chartY(value, chartScale.min, chartScale.max) + 4} fontSize="11" fill="#68717d">{ton(value)}</text>
              </g>
            ))}
            {chartScale.min < 0 ? (
              <line x1="40" y1={chartY(0, chartScale.min, chartScale.max)} x2="800" y2={chartY(0, chartScale.min, chartScale.max)} stroke="#9f2f2f" strokeDasharray="4 4" />
            ) : null}
            {stockoutWindows.map((window, index) => {
              const startPoint = chartBalancePoints[window.startIndex]
              const endPoint = chartBalancePoints[window.endIndex]
              if (!startPoint || !endPoint) return null
              const step = chartBalancePoints.length <= 1 ? 32 : 760 / (chartBalancePoints.length - 1)
              const x = clamp(startPoint.x - step / 2, 40, 800)
              const right = clamp(endPoint.x + step / 2, 40, 800)
              return (
                <rect
                  key={`${window.startDate}-${window.endDate}`}
                  data-testid={`stockout-window-${index}`}
                  x={x}
                  y="20"
                  width={Math.max(right - x, 6)}
                  height="240"
                  rx="6"
                  fill="#b91c1c"
                  fillOpacity="0.08"
                  stroke="#b91c1c"
                  strokeDasharray="4 4"
                  strokeOpacity="0.35"
                />
              )
            })}
            {trend ? chartSeries.map((seriesItem) => (
              <path
                key={seriesItem.key}
                fill="none"
                stroke={seriesItem.color}
                strokeLinecap="round"
                strokeLinejoin="miter"
                strokeWidth="3"
                d={makeStepPath(seriesItem.points)}
              />
            )) : null}
            {chartSeries[0]?.points.map((point) => {
              if (!changeDateIndexes.has(point.index)) return null
              return (
                <text key={`${point.date}-x`} x={point.x} y="286" fontSize="11" fill="#68717d" textAnchor="middle">
                  {displayDate(point.date)}
                </text>
              )
            })}
            {chartChangePoints.map((point) => (
              <circle
                key={`${point.key}-${point.index}-${point.date}`}
                cx={point.x}
                cy={point.y}
                r="4.5"
                fill="#ffffff"
                stroke={point.color}
                strokeWidth="2"
                onMouseEnter={() => setHoveredPoint({ index: point.index })}
                onMouseLeave={() => setHoveredPoint(null)}
                onFocus={() => setHoveredPoint({ index: point.index })}
                onBlur={() => setHoveredPoint(null)}
                data-testid={`trend-point-${point.key}-${point.index}`}
              />
            ))}
            {tooltipInfo ? (
              <g>
                <rect
                  x={tooltipInfo.x}
                  y={tooltipInfo.y}
                  width={tooltipInfo.width}
                  height={tooltipInfo.height}
                  rx="8"
                  fill="#0f172a"
                  fillOpacity="0.95"
                />
                <text x={tooltipInfo.x + 10} y={tooltipInfo.y + 20} fontSize="11" fill="#f8fafc">
                  日期：{tooltipInfo.date}
                </text>
                {tooltipInfo.lines.map((line, lineIndex) => (
                  <text
                    key={line.label}
                    x={tooltipInfo.x + 10}
                    y={tooltipInfo.y + 38 + lineIndex * 18}
                    fontSize="11"
                    fill={line.color}
                  >
                    {line.label}: {line.value} 吨
                  </text>
                ))}
              </g>
            ) : null}
          </svg>
          <div className="legend-row">
            {series.map((item) => (
              <span key={item.key} className="legend-row__item">
                <i style={{ background: item.color }} />
                {item.label}
              </span>
            ))}
          </div>
          {stockoutWindows.length > 0 ? (
            <div className="stockout-window-list" aria-label="断货窗口">
              {stockoutWindows.map((window) => (
                <div className="stockout-window-item" key={`${window.startDate}-${window.endDate}`}>
                  <strong>断货窗口：{displayDate(window.startDate)} 至 {displayDate(window.endDate)}</strong>
                  <span>至少补 {ton(Math.abs(window.minBalanceQtyTon))} 吨可回正</span>
                </div>
              ))}
            </div>
          ) : null}
        </Panel>
        <Panel
          title="库存变更总表"
          hint={`显示 ${trendTableRows.length} ${trendTableMode === 'day' ? '天' : '周'}`}
          actions={(
            <SegmentedControl
              label="库存变更表视图"
              value={trendTableMode}
              options={[
                { value: 'day', label: '日' },
                { value: 'week', label: '周' },
              ]}
              onChange={(value) => setTrendTableMode(value as TrendTableMode)}
            />
          )}
        >
          <DataTable
            ariaLabel="库存变更总表"
            rows={trendTableRows as unknown as Record<string, unknown>[]}
            columns={[
              { key: 'date', title: '日期/周期', render: (row) => String(row.label) },
              { key: 'opening', title: '期初余量', render: (row) => String(row.openingBalanceQtyTon) },
              { key: 'actual', title: '客户订单', render: (row) => String(row.customerOrderQtyTon) },
              { key: 'plan', title: '客户计划', render: (row) => String(row.plannedQtyTon) },
              { key: 'buffer', title: '放大计划', render: (row) => String(row.bufferedPlannedQtyTon) },
              { key: 'inbound', title: '入仓补充', render: (row) => String(row.inboundQtyTon) },
              { key: 'balance', title: '期末余量', render: (row) => String(row.inventoryBalanceQtyTon) },
            ]}
            rowClassName={(row) => (n(row.inventoryBalanceQtyTon) < 0 ? 'table-row--danger' : undefined)}
          />
        </Panel>
      </div>
    </Page>
  )
}
