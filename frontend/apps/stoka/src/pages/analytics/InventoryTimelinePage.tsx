import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { ArrowLeft } from 'lucide-react'
import { requestErrorMessage, requestErrorStatus, requestJson } from '../../api/client'
import { AppData } from '../../types'
import { DEFAULT_PLAN_MODEL, type PlanModel } from '../../planModel'
import { activeCustomers, activeProducts, activeWarehouses, displayDate, n, productName, todayLocalDate, ton, warehouseName } from '../../utils/format'
import { Button, DataSyncStatus, DataTable, Field, FilterGrid, FormSummary, Message, Page, PageActions, Panel, SegmentedControl, SelectField, Stack } from '../../components/Primitives'
import { DynamicSummary } from '@trada/ui/dynamicSummary'
import { useAutoDataSync } from '../../hooks/useAutoDataSync'
import type { CoverageContext } from '../workbench/CoverageBoardPage'

type TrendPoint = {
  date: string
  openingBalanceQtyTon?: string | null
  plannedQtyTon: string
  bufferedPlannedQtyTon: string
  customerOrderQtyTon: string
  inboundQtyTon: string | null
  inventoryBalanceQtyTon: string | null
  netChangeQtyTon?: string | null
  inboundShipments?: TrendShipmentContributor[]
  customerOrders?: TrendCustomerOrderContributor[]
}

type TrendShipmentContributor = {
  id?: string
  shipmentCode: string
  qtyTon: string
  inboundDate?: string
  status?: string
}

type TrendCustomerOrderContributor = {
  id?: string
  customerId: string
  customerName: string
  qtyTon: string
  outboundDate?: string
  status?: string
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

type TrendSeriesTone = 'order' | 'plan' | 'buffer' | 'balance' | 'inbound'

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
  planModel?: PlanModel
  planModelLabel?: string
  from: string
  to: string
  openingInventoryQtyTon: string | null
  openingInventoryWarning: string | null
  transitSnapshotAvailable: boolean
  points: TrendPoint[]
}

function normalizeTrendResponse(response: TrendResponse): TrendResponse {
  return {
    ...response,
    points: Array.isArray(response.points)
      ? response.points.map((point) => ({
          ...point,
          inboundShipments: Array.isArray(point.inboundShipments) ? point.inboundShipments : [],
          customerOrders: Array.isArray(point.customerOrders) ? point.customerOrders : [],
        }))
      : [],
  }
}

const series = [
  { key: 'customerOrderQtyTon', label: '客户订单', tone: 'order' },
  { key: 'plannedQtyTon', label: '客户计划', tone: 'plan' },
  { key: 'inventoryBalanceQtyTon', label: '预测库存余量', tone: 'balance' },
] as const

const demandSeries = series.filter((item) => item.key !== 'inventoryBalanceQtyTon')
const balanceSeries = series.find((item) => item.key === 'inventoryBalanceQtyTon') ?? series[2]

function isPlanSeriesKey(key: string) {
  return key === 'plannedQtyTon' || key === 'bufferedPlannedQtyTon'
}

function shouldShowPlanSeries(date: string, today: string) {
  return date >= today
}

function visibleDemandSeriesForPoint(point: TrendPoint, today: string) {
  return demandSeries.filter((item) => !isPlanSeriesKey(item.key) || shouldShowPlanSeries(point.date, today))
}

function visibleSeriesForPoint(point: TrendPoint, today: string) {
  return series.filter((item) => !isPlanSeriesKey(item.key) || shouldShowPlanSeries(point.date, today))
}

const CHART = {
  width: 900,
  height: 360,
  left: 62,
  right: 26,
  balanceTop: 28,
  balanceBottom: 218,
  demandTop: 254,
  demandBottom: 316,
  xAxisY: 340,
}

const plotWidth = CHART.width - CHART.left - CHART.right
const balanceHeight = CHART.balanceBottom - CHART.balanceTop
const demandHeight = CHART.demandBottom - CHART.demandTop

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
  const quantity = knownBalance(value)
  return quantity === null ? '待确认' : quantity.toFixed(3)
}

function knownBalance(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const quantity = Number(value)
  return Number.isFinite(quantity) ? quantity : null
}

function sumKnown(points: TrendPoint[], read: (point: TrendPoint) => unknown) {
  let total = 0
  for (const point of points) {
    const quantity = knownBalance(read(point))
    if (quantity === null) return null
    total += quantity
  }
  return total
}

function balanceLabel(value: unknown) {
  const quantity = knownBalance(value)
  return quantity === null ? '待确认' : `${ton(quantity)} 吨`
}

function boundedDate(value: string, min: string, max: string) {
  if (value < min) return min
  if (value > max) return max
  return value
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value))
}

function chartX(index: number, total: number) {
  if (total <= 1) return CHART.left
  return CHART.left + (index / (total - 1)) * plotWidth
}

function chartXStep(total: number) {
  return total <= 1 ? plotWidth : plotWidth / (total - 1)
}

function centeredChartX(centerX: number, width: number) {
  return clamp(centerX - width / 2, CHART.left, CHART.left + plotWidth - width)
}

function balanceY(value: number, min: number, max: number) {
  const span = Math.max(max - min, 1)
  return CHART.balanceTop + ((max - value) / span) * balanceHeight
}

function demandBarHeight(value: number, max: number) {
  if (value <= 0) return 0
  return Math.max(2, (value / Math.max(max, 1)) * demandHeight)
}

function makeBalancePoints(points: TrendPoint[], min: number, max: number) {
  return points.map((point, index) => {
    const value = knownBalance(point.inventoryBalanceQtyTon)
    return {
      index,
      date: point.date,
      key: balanceSeries.key,
      value,
      x: chartX(index, points.length),
      y: value === null ? null : balanceY(value, min, max),
    }
  })
}

function makeAxisTickIndexes(points: TrendPoint[], maxTicks = 6) {
  if (points.length <= maxTicks) return points.map((_, index) => index)
  const lastIndex = points.length - 1
  const indexes = new Set<number>()
  for (let tick = 0; tick < maxTicks; tick += 1) {
    indexes.add(Math.round((tick * lastIndex) / (maxTicks - 1)))
  }
  return [...indexes].sort((left, right) => left - right)
}

function makeBalanceTickValues(min: number, max: number) {
  const values = [min, (min + max) / 2, max]
  if (min < 0 && max > 0) values.push(0)
  return [...new Set(values.map((value) => Number(value.toFixed(6))))].sort((left, right) => left - right)
}

function makeStepPath(points: ReturnType<typeof makeBalancePoints>) {
  const commands: string[] = []
  let previousY: number | null = null
  for (const point of points) {
    if (point.y === null) {
      previousY = null
      continue
    }
    if (previousY === null) commands.push(`M ${point.x.toFixed(1)} ${point.y.toFixed(1)}`)
    else {
      commands.push(`L ${point.x.toFixed(1)} ${previousY.toFixed(1)}`)
      commands.push(`L ${point.x.toFixed(1)} ${point.y.toFixed(1)}`)
    }
    previousY = point.y
  }
  return commands.join(' ')
}

function findStockoutWindows(points: TrendPoint[]): StockoutWindow[] {
  const windows: StockoutWindow[] = []
  let current: StockoutWindow | null = null

  points.forEach((point, index) => {
    const balance = knownBalance(point.inventoryBalanceQtyTon)
    if (balance !== null && balance < 0) {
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

function scrollToSection(id: string) {
  document.getElementById(id)?.scrollIntoView?.({ block: 'start' })
}

function trendSeriesColor(tone: TrendSeriesTone) {
  return `var(--trend-series-${tone})`
}

export function InventoryTimelinePage({
  data,
  initialContext,
  planModel = DEFAULT_PLAN_MODEL,
  onBackToWorkbench,
}: {
  data: AppData
  initialContext: CoverageContext
  planModel?: PlanModel
  onBackToWorkbench?: () => void
}) {
  const trendRequest = useRef(0)
  const trendController = useRef<AbortController | null>(null)
  const defaultProductId = initialContext.productId ?? data.products.find((row) => row.status === 'active')?.id ?? ''
  const today = todayLocalDate()
  const defaultFrom = addDays(today, -30)
  const defaultTo = addDays(today, 30)
  const [customerId, setCustomerId] = useState(initialContext.customerId ?? '')
  const [warehouseId, setWarehouseId] = useState(initialContext.warehouseId ?? '')
  const [productId, setProductId] = useState(defaultProductId)
  const [from, setFrom] = useState(initialContext.from ?? defaultFrom)
  const [to, setTo] = useState(initialContext.to ?? defaultTo)
  const [trend, setTrend] = useState<TrendResponse | null>(null)
  const [trendTableMode, setTrendTableMode] = useState<TrendTableMode>('day')
  const [activePointIndex, setActivePointIndex] = useState<number | null>(null)
  const [message, setMessage] = useState('')
  const [syncError, setSyncError] = useState('')
  const [loading, setLoading] = useState(true)
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null)
  const customerOptions = activeCustomers(data)
  const productOptions = activeProducts(data)
  const warehouseOptions = activeWarehouses(data)
  const chartScale = useMemo(() => {
    const values = trend?.points.flatMap((point) => knownBalance(point.inventoryBalanceQtyTon) ?? []) ?? [0]
    const rawMin = Math.min(0, ...values)
    const rawMax = Math.max(1, ...values)
    const padding = Math.max((rawMax - rawMin) * 0.08, 1)
    return {
      min: rawMin < 0 ? rawMin - padding : 0,
      max: rawMax + padding,
    }
  }, [trend])
  const demandMax = useMemo(() => {
    const values = trend?.points.flatMap((point) => visibleDemandSeriesForPoint(point, today).map((item) => n(point[item.key]))) ?? [0]
    return Math.max(1, ...values)
  }, [today, trend])
  const trendSummary = useMemo(() => {
    const points = trend?.points ?? []
    const firstStockout = points.find((point) => n(point.inventoryBalanceQtyTon) < 0) ?? null
    const inbound = sumKnown(points, (point) => point.inboundQtyTon)
    const orders = points.reduce((sum, point) => sum + n(point.customerOrderQtyTon), 0)
    const endingBalance = points.length ? knownBalance(points[points.length - 1].inventoryBalanceQtyTon) : null
    const incomplete = points.length === 0 || points.some((point) => knownBalance(point.inventoryBalanceQtyTon) === null)
    const minBalance = incomplete ? null : Math.min(...points.map((point) => Number(point.inventoryBalanceQtyTon)))
    return { firstStockout, inbound, orders, endingBalance, minBalance, incomplete }
  }, [trend])
  const summaryDataState = loading && !trend ? 'loading' as const : syncError ? 'error' as const : undefined
  const chartBalancePoints = useMemo(() => (trend ? makeBalancePoints(trend.points, chartScale.min, chartScale.max) : []), [trend, chartScale])
  const stockoutWindows = useMemo(() => findStockoutWindows(trend?.points ?? []), [trend])
  const xAxisTickIndexes = useMemo(() => makeAxisTickIndexes(trend?.points ?? []), [trend])
  const balanceTickValues = useMemo(() => makeBalanceTickValues(chartScale.min, chartScale.max), [chartScale])
  const visibleBalanceMarkerIndexes = useMemo(() => {
    const indexes = new Set<number>(xAxisTickIndexes)
    const points = trend?.points ?? []
    points.forEach((point, index) => {
      const hasDemand = visibleDemandSeriesForPoint(point, today).some((item) => n(point[item.key]) > 0)
      if (hasDemand || n(point.inboundQtyTon) > 0 || n(point.inventoryBalanceQtyTon) < 0) indexes.add(index)
    })
    if (activePointIndex !== null && activePointIndex >= 0 && activePointIndex < points.length) {
      indexes.add(activePointIndex)
    }
    return indexes
  }, [activePointIndex, today, trend, xAxisTickIndexes])
  const todayPointIndex = useMemo(() => {
    const points = trend?.points ?? []
    return points.findIndex((point) => point.date === today)
  }, [today, trend])
  const selectedPointIndex = useMemo(() => {
    const points = trend?.points ?? []
    if (points.length === 0) return null
    if (activePointIndex !== null && activePointIndex >= 0 && activePointIndex < points.length) return activePointIndex
    const firstStockoutIndex = points.findIndex((point) => n(point.inventoryBalanceQtyTon) < 0)
    return firstStockoutIndex >= 0 ? firstStockoutIndex : points.length - 1
  }, [activePointIndex, trend])
  const selectedPointInfo = useMemo(() => {
    if (!trend || selectedPointIndex === null) return null
    const point = trend.points[selectedPointIndex]
    const chartPoint = chartBalancePoints[selectedPointIndex]
    if (!point || !chartPoint) return null
    const previous = selectedPointIndex > 0 ? trend.points[selectedPointIndex - 1] : null
    const date = displayDate(point.date)
    const lines = visibleSeriesForPoint(point, today).map((item) => ({
      label: item.label,
      value: fixedTon(point[item.key]),
      tone: item.tone,
    }))
    const inboundLine = {
      label: '入仓补充',
      value: fixedTon(point.inboundQtyTon),
      tone: 'inbound' as TrendSeriesTone,
    }
    const previousBalance = knownBalance(previous ? previous.inventoryBalanceQtyTon : point.openingBalanceQtyTon === undefined ? trend.openingInventoryQtyTon : point.openingBalanceQtyTon)
    const currentBalance = knownBalance(point.inventoryBalanceQtyTon)
    const balanceChange = previousBalance === null || currentBalance === null ? null : currentBalance - previousBalance
    return {
      index: selectedPointIndex,
      x: chartPoint.x,
      date,
      lines: [...lines, inboundLine],
      inboundShipments: point.inboundShipments ?? [],
      customerOrders: point.customerOrders ?? [],
      balanceChange,
      isStockout: n(point.inventoryBalanceQtyTon) < 0,
    }
  }, [chartBalancePoints, selectedPointIndex, today, trend])
  const trendTableRows = useMemo((): TrendTableRow[] => {
    const points = trend?.points ?? []
    if (trendTableMode === 'day') {
      return points.map((point) => ({
        key: point.date,
        label: displayDate(point.date),
        openingBalanceQtyTon: fixedTon(point.openingBalanceQtyTon === undefined ? point.inventoryBalanceQtyTon : point.openingBalanceQtyTon),
        customerOrderQtyTon: fixedTon(point.customerOrderQtyTon),
        plannedQtyTon: shouldShowPlanSeries(point.date, today) ? fixedTon(point.plannedQtyTon) : '-',
        bufferedPlannedQtyTon: shouldShowPlanSeries(point.date, today) ? fixedTon(point.bufferedPlannedQtyTon) : '-',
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
        openingBalanceQtyTon: fixedTon(first?.openingBalanceQtyTon === undefined ? first?.inventoryBalanceQtyTon : first.openingBalanceQtyTon),
        customerOrderQtyTon: fixedTon(weekPoints.reduce((sum, point) => sum + n(point.customerOrderQtyTon), 0)),
        plannedQtyTon: fixedTon(weekPoints.reduce((sum, point) => sum + (shouldShowPlanSeries(point.date, today) ? n(point.plannedQtyTon) : 0), 0)),
        bufferedPlannedQtyTon: fixedTon(weekPoints.reduce((sum, point) => sum + (shouldShowPlanSeries(point.date, today) ? n(point.bufferedPlannedQtyTon) : 0), 0)),
        inboundQtyTon: fixedTon(sumKnown(weekPoints, (point) => point.inboundQtyTon)),
        inventoryBalanceQtyTon: fixedTon(last?.inventoryBalanceQtyTon),
      }
    })
  }, [today, trend, trendTableMode])

  function handleTrendPointerMove(event: MouseEvent<SVGSVGElement>) {
    if (chartBalancePoints.length === 0) return
    const rect = event.currentTarget.getBoundingClientRect()
    const viewX = ((event.clientX - rect.left) / rect.width) * CHART.width
    const xStep = chartXStep(chartBalancePoints.length)
    const nearestIndex = chartBalancePoints.length === 1
      ? 0
      : Math.round(clamp((viewX - CHART.left) / xStep, 0, chartBalancePoints.length - 1))
    setActivePointIndex(nearestIndex)
  }

  const loadTrend = useCallback(async () => {
    if (!productId || !from || !to) {
      setLoading(false)
      return
    }
    const requestId = ++trendRequest.current
    trendController.current?.abort()
    const controller = new AbortController()
    trendController.current = controller
    setLoading(true)
    setMessage('')
    setSyncError('')
    try {
      const params = new URLSearchParams({ productId, from, to, planModel })
      if (customerId) params.set('customerId', customerId)
      if (warehouseId) params.set('warehouseId', warehouseId)
      const response = await requestJson<TrendResponse>(`/api/inspection/sku-trend?${params}`, { signal: controller.signal })
      if (requestId !== trendRequest.current) return
      setTrend(normalizeTrendResponse(response))
      setLastSyncedAt(new Date())
    } catch (error) {
      if (requestId !== trendRequest.current) return
      const status = requestErrorStatus(error)
      if (status !== null && status < 500) { setTrend(null); setLastSyncedAt(null) }
      const nextMessage = requestErrorMessage(error, '趋势加载失败')
      setMessage(nextMessage)
      setSyncError(nextMessage)
    } finally {
      if (requestId === trendRequest.current) setLoading(false)
    }
  }, [customerId, from, planModel, productId, to, warehouseId])

  useEffect(() => {
    if (!productId && defaultProductId) setProductId(defaultProductId)
  }, [defaultProductId, productId])

  useEffect(() => {
    setTrend(null)
    setLastSyncedAt(null)
    setActivePointIndex(null)
    void loadTrend()
    return () => { trendRequest.current += 1; trendController.current?.abort() }
  }, [loadTrend])

  useAutoDataSync(loadTrend, { enabled: Boolean(productId && from && to) })

  useEffect(() => {
    setCustomerId(initialContext.customerId ?? '')
    setWarehouseId(initialContext.warehouseId ?? '')
    setProductId(initialContext.productId ?? defaultProductId)
    setFrom(initialContext.from ?? defaultFrom)
    setTo(initialContext.to ?? defaultTo)
  }, [defaultFrom, defaultProductId, defaultTo, initialContext])

  function selectTrendPoint(index: number | null) {
    if (index !== null && index >= 0) setActivePointIndex(index)
    scrollToSection('sku-trend-chart')
  }

  function selectFirstTrendPoint(matches: (point: TrendPoint) => boolean) {
    const points = trend?.points ?? []
    const index = points.findIndex(matches)
    selectTrendPoint(index >= 0 ? index : selectedPointIndex)
  }

  function selectMinBalancePoint() {
    const points = trend?.points ?? []
    if (points.length === 0) {
      selectTrendPoint(null)
      return
    }
    const knownPoints = points.map((point, index) => ({ index, value: knownBalance(point.inventoryBalanceQtyTon) }))
      .filter((point): point is { index: number; value: number } => point.value !== null)
    selectTrendPoint(knownPoints.sort((left, right) => left.value - right.value)[0]?.index ?? null)
  }

  return (
    <Page
      title="SKU 时间线"
      action={(
        <PageActions>
          {onBackToWorkbench ? (
            <Button icon={<ArrowLeft size={15} />} onClick={onBackToWorkbench}>回到全盘透视</Button>
          ) : null}
          <DataSyncStatus
            error={syncError}
            lastSyncedAt={lastSyncedAt}
            loading={loading}
            onRetry={() => void loadTrend()}
          />
        </PageActions>
      )}
    >
      <Stack>
        <Message value={message} />
        {trend?.openingInventoryWarning ? <FormSummary>{trend.openingInventoryWarning}</FormSummary> : null}
        <DynamicSummary
          preferenceKey="sku-timeline"
          title="SKU 时间线摘要"
          defaultVisibleCount={5}
          scopeLabel={trend ? `${displayDate(trend.from)} 至 ${displayDate(trend.to)}` : undefined}
          items={[
            {
              id: 'opening-inventory', label: '期初库存', value: balanceLabel(trend?.openingInventoryQtyTon),
              description: summaryDataState ? undefined : '查询起点的库存基线',
              severity: 'info', state: summaryDataState ?? (trend?.openingInventoryQtyTon === null || trend?.openingInventoryQtyTon === undefined ? 'unknown' : 'ready'), statusLabel: summaryDataState === 'error' ? '读取失败' : summaryDataState === 'loading' ? '读取中' : '待确认', active: !summaryDataState && trend?.openingInventoryQtyTon !== null && trend?.openingInventoryQtyTon !== undefined,
              onClick: summaryDataState ? undefined : () => selectTrendPoint(0),
            },
            {
              id: 'first-stockout', label: '最早断货', value: trendSummary.firstStockout ? displayDate(trendSummary.firstStockout.date) : '不断货',
              description: summaryDataState ? undefined : trendSummary.firstStockout ? '预测库存余量首次小于零的日期' : '当前已知预测范围未出现负库存',
              severity: trendSummary.firstStockout ? 'critical' : 'normal', state: summaryDataState ?? (trendSummary.incomplete && !trendSummary.firstStockout ? 'unknown' : 'ready'), statusLabel: summaryDataState === 'error' ? '读取失败' : summaryDataState === 'loading' ? '读取中' : '待确认', active: !summaryDataState && Boolean(trendSummary.firstStockout), dueAt: summaryDataState ? undefined : trendSummary.firstStockout?.date,
              onClick: summaryDataState ? undefined : () => selectFirstTrendPoint((point) => n(point.inventoryBalanceQtyTon) < 0),
            },
            {
              id: 'timeline-pending', label: '预测资料待确认', value: trend?.points.length ?? 0,
              description: summaryDataState ? undefined : trendSummary.incomplete ? '所选周期缺少预测库存或入仓资料' : '所选周期预测资料完整',
              state: summaryDataState ?? (trendSummary.incomplete ? 'unknown' : 'ready'), statusLabel: summaryDataState === 'error' ? '读取失败' : summaryDataState === 'loading' ? '读取中' : '待确认', active: !summaryDataState && trendSummary.incomplete, priority: 2,
              onClick: summaryDataState ? undefined : () => selectTrendPoint(0),
            },
            {
              id: 'inbound', label: '窗口预计入仓', value: balanceLabel(trendSummary.inbound),
              description: summaryDataState ? undefined : '按所选 SKU 和仓库的预计入仓吨数统计，不代表船舶或航次数量',
              severity: 'attention', state: summaryDataState ?? (trend?.transitSnapshotAvailable === false || trendSummary.inbound === null ? 'unknown' : 'ready'), statusLabel: summaryDataState === 'error' ? '读取失败' : summaryDataState === 'loading' ? '读取中' : '待确认', active: !summaryDataState && (trendSummary.inbound ?? 0) > 0,
              onClick: summaryDataState ? undefined : () => selectFirstTrendPoint((point) => n(point.inboundQtyTon) > 0),
            },
            {
              id: 'minimum-balance', label: '最低库存', value: balanceLabel(trendSummary.minBalance),
              description: summaryDataState ? undefined : '所选周期每日预测库存余量的最小值',
              severity: trendSummary.minBalance !== null && trendSummary.minBalance < 0 ? 'warning' : 'info', state: summaryDataState ?? (trendSummary.minBalance === null ? 'unknown' : 'ready'), statusLabel: summaryDataState === 'error' ? '读取失败' : summaryDataState === 'loading' ? '读取中' : '待确认', active: !summaryDataState && trendSummary.minBalance !== null,
              onClick: summaryDataState ? undefined : selectMinBalancePoint,
            },
            {
              id: 'orders', label: '订单需求', value: `${ton(trendSummary.orders)} 吨`,
              description: summaryDataState ? undefined : '查询窗口内已发布客户订单吨数', severity: 'info', state: summaryDataState ?? 'ready', statusLabel: summaryDataState === 'error' ? '读取失败' : summaryDataState === 'loading' ? '读取中' : undefined, active: !summaryDataState && trendSummary.orders > 0,
              onClick: summaryDataState ? undefined : () => selectFirstTrendPoint((point) => n(point.customerOrderQtyTon) > 0),
            },
            {
              id: 'ending-balance', label: '期末库存', value: balanceLabel(trendSummary.endingBalance),
              description: summaryDataState ? undefined : '查询窗口最后一天的预测库存余量', severity: trendSummary.endingBalance !== null && trendSummary.endingBalance < 0 ? 'warning' : 'info', state: summaryDataState ?? (trendSummary.endingBalance === null ? 'unknown' : 'ready'), statusLabel: summaryDataState === 'error' ? '读取失败' : summaryDataState === 'loading' ? '读取中' : '待确认', active: !summaryDataState && trendSummary.endingBalance !== null,
              onClick: summaryDataState ? undefined : () => selectTrendPoint((trend?.points.length ?? 0) > 0 ? (trend?.points.length ?? 1) - 1 : null),
            },
          ]}
        />
        <Panel title="筛选条件" titleHint="调整筛选后自动刷新走势">
          <FilterGrid variant="default">
            <SelectField
              label="客户"
              value={customerId}
              onChange={setCustomerId}
              options={customerOptions.map((row) => ({ value: row.id, label: row.customer_name }))}
              emptyLabel="全部客户"
            />
            <SelectField
              label="SKU"
              value={productId}
              onChange={setProductId}
              options={productOptions.map((row) => ({ value: row.id, label: row.product_name }))}
            />
            <SelectField
              label="港口大仓"
              value={warehouseId}
              onChange={setWarehouseId}
              options={warehouseOptions.map((row) => ({ value: row.id, label: warehouseName(data, row.id) }))}
            />
            <Field label="开始日期" type="date" value={from} onChange={setFrom} />
            <Field label="结束日期" type="date" value={to} onChange={setTo} />
          </FilterGrid>
        </Panel>
        <div id="sku-trend-chart">
          <Panel
            title="单 SKU 供货走势"
            hint={trendSummary.firstStockout
              ? `${productName(data, productId)} 预计 ${displayDate(trendSummary.firstStockout.date)} 起库存为负，需在此前补货入仓`
              : trendSummary.incomplete ? `${productName(data, productId)} 所选周期的预测库存资料待确认`
                : `${productName(data, productId)} 所选周期内预测库存余量未跌破 0`}
          >
          <div className="trend-chart-layout">
            <svg
              aria-label="库存时间线交互图"
              role="img"
              viewBox={`0 0 ${CHART.width} ${CHART.height}`}
              className="trend-chart"
              onMouseMove={handleTrendPointerMove}
            >
              <rect x={CHART.left} y={CHART.balanceTop} width={plotWidth} height={balanceHeight} rx="8" className="trend-chart__plot-bg" />
              <line x1={CHART.left} y1={CHART.balanceBottom} x2={CHART.left + plotWidth} y2={CHART.balanceBottom} className="trend-chart__axis" />
              <line x1={CHART.left} y1={CHART.balanceTop} x2={CHART.left} y2={CHART.balanceBottom} className="trend-chart__axis" />
              {balanceTickValues.map((value) => {
                const y = balanceY(value, chartScale.min, chartScale.max)
                return (
                  <g key={value}>
                    <line x1={CHART.left} y1={y} x2={CHART.left + plotWidth} y2={y} className="trend-chart__grid-line" />
                    <text x={CHART.left - 10} y={y + 4} className="trend-chart__axis-label" textAnchor="end">{ton(value)}</text>
                  </g>
                )
              })}
              {chartScale.min < 0 && chartScale.max > 0 ? (
                <line x1={CHART.left} y1={balanceY(0, chartScale.min, chartScale.max)} x2={CHART.left + plotWidth} y2={balanceY(0, chartScale.min, chartScale.max)} className="trend-chart__zero-line" />
              ) : null}
              {stockoutWindows.map((window, index) => {
                const startPoint = chartBalancePoints[window.startIndex]
                const endPoint = chartBalancePoints[window.endIndex]
                if (!startPoint || !endPoint) return null
                const step = chartXStep(chartBalancePoints.length)
                const x = clamp(startPoint.x - step / 2, CHART.left, CHART.left + plotWidth)
                const right = clamp(endPoint.x + step / 2, CHART.left, CHART.left + plotWidth)
                return (
                  <rect
                    key={`${window.startDate}-${window.endDate}`}
                    data-testid={`stockout-window-${index}`}
                    x={x}
                    y={CHART.balanceTop}
                    width={Math.max(right - x, 6)}
                    height={balanceHeight}
                    rx="6"
                    className="trend-chart__stockout-window"
                  />
                )
              })}
              {selectedPointInfo ? (
                <line
                  x1={selectedPointInfo.x}
                  y1={CHART.balanceTop}
                  x2={selectedPointInfo.x}
                  y2={CHART.demandBottom}
                  className={selectedPointInfo.isStockout ? 'trend-chart__active-date-line trend-chart__active-date-line--danger' : 'trend-chart__active-date-line'}
                />
              ) : null}
              {chartBalancePoints.length > 0 ? (
                <path
                  fill="none"
                  stroke={trendSeriesColor(balanceSeries.tone)}
                  strokeLinecap="round"
                  strokeLinejoin="miter"
                  strokeWidth="3.2"
                  d={makeStepPath(chartBalancePoints)}
                  className="trend-chart__balance-line"
                />
              ) : null}
              <g data-testid="trend-demand-lane" className="trend-chart__demand-lane">
                <line x1={CHART.left} y1={CHART.demandBottom} x2={CHART.left + plotWidth} y2={CHART.demandBottom} className="trend-chart__axis" />
                <text x={CHART.left} y={CHART.demandTop - 10} className="trend-chart__lane-label">当日需求量</text>
                {trend?.points.flatMap((point, pointIndex) => {
                  const visibleSeries = visibleDemandSeriesForPoint(point, today)
                  const step = chartXStep(trend.points.length)
                  const gap = step < 18 ? 1 : 2
                  const barWidth = clamp((Math.min(step * 0.72, 24) - gap * (visibleSeries.length - 1)) / Math.max(visibleSeries.length, 1), 2.5, 7)
                  const totalBarWidth = visibleSeries.length * barWidth + (visibleSeries.length - 1) * gap
                  return visibleSeries.map((item, seriesIndex) => {
                    const value = n(point[item.key])
                    if (value <= 0) return null
                    const height = demandBarHeight(value, demandMax)
                    const x = chartX(pointIndex, trend.points.length) - totalBarWidth / 2 + seriesIndex * (barWidth + gap)
                    return (
                      <rect
                        key={`${point.date}-${item.key}`}
                        x={x}
                        y={CHART.demandBottom - height}
                        width={barWidth}
                        height={height}
                        rx="2"
                        opacity="0.78"
                        data-testid={`trend-demand-bar-${point.date}-${item.key}`}
                        className={`trend-chart__demand-bar trend-chart__demand-bar--${item.tone}`}
                      />
                    )
                  })
                })}
              </g>
              {xAxisTickIndexes.map((index) => {
                const point = trend?.points[index]
                if (!point) return null
                const x = chartX(index, trend?.points.length ?? 0)
                return (
                  <g key={point.date} data-testid={`trend-axis-tick-${index}`}>
                    <line x1={x} y1={CHART.demandBottom + 4} x2={x} y2={CHART.demandBottom + 10} className="trend-chart__axis-tick" />
                    <text x={x} y={CHART.xAxisY} className="trend-chart__x-label" textAnchor="middle">{displayDate(point.date)}</text>
                  </g>
                )
              })}
              {todayPointIndex >= 0 ? (
                <g data-testid="trend-today-marker" className="trend-chart__today-marker">
                  <line
                    x1={chartX(todayPointIndex, trend?.points.length ?? 0)}
                    y1={CHART.balanceTop}
                    x2={chartX(todayPointIndex, trend?.points.length ?? 0)}
                    y2={CHART.demandBottom + 12}
                    className="trend-chart__today-line"
                  />
                  <text
                    x={chartX(todayPointIndex, trend?.points.length ?? 0)}
                    y={CHART.balanceTop - 10}
                    className="trend-chart__today-label"
                    textAnchor="middle"
                  >
                    今天
                  </text>
                </g>
              ) : null}
              {chartBalancePoints.map((point) => {
                if (point.y === null || !visibleBalanceMarkerIndexes.has(point.index)) return null
                const isActive = selectedPointInfo?.index === point.index
                return (
                  <circle
                    key={`${point.key}-${point.index}-${point.date}`}
                    cx={point.x}
                    cy={point.y}
                    r={isActive ? 5.5 : 3.8}
                    fill="var(--color-surface-control)"
                    stroke={trendSeriesColor(balanceSeries.tone)}
                    strokeWidth={isActive ? 2.8 : 2}
                    onMouseEnter={() => setActivePointIndex(point.index)}
                    onFocus={() => setActivePointIndex(point.index)}
                    data-testid={`trend-point-${point.key}-${point.index}`}
                    className="trend-chart__balance-point"
                  />
                )
              })}
              {trend?.points.map((point, index) => {
                const step = chartXStep(trend.points.length)
                const width = Math.max(Math.min(step, 44), 8)
                const x = centeredChartX(chartX(index, trend.points.length), width)
                return (
                  <rect
                    key={`${point.date}-hit`}
                    x={x}
                    y={CHART.balanceTop}
                    width={width}
                    height={CHART.demandBottom - CHART.balanceTop}
                    fill="transparent"
                    className="trend-chart__date-hit-area"
                    tabIndex={0}
                    aria-label={`${displayDate(point.date)} SKU 时间线`}
                    onMouseEnter={() => setActivePointIndex(index)}
                    onFocus={() => setActivePointIndex(index)}
                    onClick={() => setActivePointIndex(index)}
                  />
                )
              })}
            </svg>
            {selectedPointInfo ? (
              <aside className={selectedPointInfo.isStockout ? 'trend-detail-card trend-detail-card--danger' : 'trend-detail-card'} aria-label="选中日期明细">
                <div className="trend-detail-card__header">
                  <span>日期：{selectedPointInfo.date}</span>
                  <strong>{selectedPointInfo.balanceChange === null ? '变化待确认' : `${selectedPointInfo.balanceChange >= 0 ? '+' : ''}${fixedTon(selectedPointInfo.balanceChange)} 吨`}</strong>
                </div>
                <div className="trend-detail-card__body">
                  {selectedPointInfo.lines.map((line) => (
                    <span key={line.label} className={`trend-detail-card__line trend-detail-card__line--${line.tone}`}>
                      {line.label}: {line.value} 吨
                    </span>
                  ))}
                </div>
                {selectedPointInfo.inboundShipments.length > 0 ? (
                  <div className="trend-detail-card__contributors">
                    <strong>增加项</strong>
                    <ul>
                      {selectedPointInfo.inboundShipments.map((shipment) => (
                        <li key={shipment.id ?? `${shipment.shipmentCode}-${shipment.inboundDate ?? selectedPointInfo.date}`}>
                          <span>{shipment.shipmentCode}</span>
                          <b>{fixedTon(shipment.qtyTon)} 吨</b>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {selectedPointInfo.customerOrders.length > 0 ? (
                  <div className="trend-detail-card__contributors">
                    <strong>减少项</strong>
                    <ul>
                      {selectedPointInfo.customerOrders.map((order) => (
                        <li key={order.id ?? `${order.customerId}-${order.outboundDate ?? selectedPointInfo.date}`}>
                          <span>{order.customerName}</span>
                          <b>{fixedTon(order.qtyTon)} 吨</b>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </aside>
            ) : null}
          </div>
          <div className="legend-row">
            {series.map((item) => (
              <span key={item.key} className="legend-row__item">
                <i className={`legend-row__swatch legend-row__swatch--${item.tone}`} />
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
        </div>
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
              { key: 'date', title: '日期/周期', width: 'date', render: (row) => String(row.label) },
              { key: 'opening', title: '期初余量', width: 'quantity', render: (row) => String(row.openingBalanceQtyTon) },
              { key: 'actual', title: '客户订单', width: 'quantity', render: (row) => String(row.customerOrderQtyTon) },
              { key: 'plan', title: '客户计划', width: 'quantity', render: (row) => String(row.plannedQtyTon) },
              { key: 'inbound', title: '入仓补充', width: 'quantity', render: (row) => String(row.inboundQtyTon) },
              { key: 'balance', title: '期末余量', width: 'quantity', render: (row) => String(row.inventoryBalanceQtyTon) },
            ]}
            rowClassName={(row) => (n(row.inventoryBalanceQtyTon) < 0 ? 'table-row--danger' : undefined)}
          />
        </Panel>
      </Stack>
    </Page>
  )
}
