import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { WarehouseInventoryHistory, WarehouseInventoryHistoryPoint, WarehouseInventoryOverview, WarehouseInventoryPoolRow, WarehouseInventoryRow } from '../../types'
import { requestErrorMessage, requestErrorStatus, requestJson } from '../../api/client'
import {
  readActiveStokaAuthUserId,
  readCachedStokaEndpoint,
  writeCachedStokaEndpoint,
} from '../../sessionDataCache'
import { DEFAULT_PLAN_MODEL, type PlanModel } from '../../planModel'
import { compactDateTime, displayDate, todayLocalDate, ton, tonWithUnit } from '../../utils/format'
import { DataSyncStatus, DataTable, Field, FilterGrid, FormSummary, Message, Page, Panel, SegmentedControl, SelectField, Stack, TableActions, TextAction } from '../../components/Primitives'
import { useAutoDataSync } from '../../hooks/useAutoDataSync'
import type { CoverageContext } from './CoverageBoardPage'
import { DrillDrawer } from '../../components/DrillDrawer'
import { EmptyState } from '@trada/ui/states'

type OverviewPeriod = { key: string; label: string; start: string; end: string }
type PeriodInventory = { period: OverviewPeriod; data: WarehouseInventoryOverview | null; error: string; ended: boolean }

type RiskFilter = 'all' | 'critical' | 'warning' | 'unknown' | 'actionable'
type VisualRiskTone = 'covered' | 'warning' | 'critical' | 'neutral'

const riskLabels: Record<WarehouseInventoryRow['riskLevel'], string> = {
  critical: '当前缺口',
  warning: '未来缺口',
  unknown: '预测待确认',
  ok: '库存满足',
}

const riskFilterLabels: Record<RiskFilter, string> = {
  all: '全部',
  critical: '当前缺口',
  warning: '未来缺口',
  unknown: '预测待确认',
  actionable: '只看需处理',
}

function riskBadgeClass(riskLevel: WarehouseInventoryRow['riskLevel']) {
  return `coverage-badge coverage-badge--${riskLevel === 'ok' ? 'covered' : riskLevel === 'unknown' ? 'none' : riskLevel}`
}

function visualRiskTone(riskLevel: WarehouseInventoryRow['riskLevel']): VisualRiskTone {
  if (riskLevel === 'critical') return 'critical'
  if (riskLevel === 'warning') return 'warning'
  if (riskLevel === 'unknown') return 'neutral'
  return 'covered'
}

function cardToneClass(baseClass: string, tone: VisualRiskTone) {
  return `${baseClass} ${baseClass}--${tone}`
}

function riskRowClass(row: WarehouseInventoryPoolRow | WarehouseInventoryRow) {
  return `table-row--risk-${visualRiskTone(row.riskLevel)}`
}

function forecastIsKnown(row: Pick<WarehouseInventoryPoolRow | WarehouseInventoryRow, 'forecastKnown'>) {
  return row.forecastKnown !== false
}

function inventoryForecastKnown(data: WarehouseInventoryOverview | null | undefined, row: WarehouseInventoryRow | undefined): row is WarehouseInventoryRow {
  return data?.transitSnapshotAvailable === true && row?.forecastKnown === true && row.riskLevel !== 'unknown'
    && [row.currentShortageQtyTon, row.futureShortageQtyTon].every((qty) => typeof qty === 'string' && qty.trim() !== '' && Number.isFinite(Number(qty)) && Number(qty) >= 0)
}

function demandCustomerRiskRowClass(row: Record<string, unknown>, forecastKnown: boolean | undefined) {
  if (forecastKnown === false) return 'table-row--risk-neutral'
  return Number(row.shortageQtyTon) > 0 ? 'table-row--risk-critical' : 'table-row--risk-covered'
}

function riskRank(riskLevel: WarehouseInventoryRow['riskLevel']) {
  return { critical: 0, warning: 1, unknown: 2, ok: 3 }[riskLevel]
}

function shortageTotal(row: Pick<WarehouseInventoryPoolRow | WarehouseInventoryRow, 'currentShortageQtyTon' | 'futureShortageQtyTon'>) {
  return Number(row.currentShortageQtyTon) + Number(row.futureShortageQtyTon)
}

function riskMatches(riskLevel: WarehouseInventoryRow['riskLevel'], filter: RiskFilter) {
  if (filter === 'all') return true
  if (filter === 'actionable') return riskLevel !== 'ok'
  return riskLevel === filter
}

function forecastQuantityLabel(value: string, forecastKnown: boolean | undefined) {
  return forecastKnown !== false ? tonWithUnit(value) : '待确认'
}

function currentInventoryLabel(value: string | null) {
  return value === null ? '待确认' : tonWithUnit(value)
}

function shortageLabel(row: Pick<WarehouseInventoryPoolRow | WarehouseInventoryRow, 'currentShortageQtyTon' | 'futureShortageQtyTon' | 'forecastKnown'>) {
  if (!forecastIsKnown(row)) return '待确认 / 待确认'
  return `${ton(row.currentShortageQtyTon)} / ${ton(row.futureShortageQtyTon)} 吨`
}

function shortageDateLabel(row: Pick<WarehouseInventoryPoolRow | WarehouseInventoryRow, 'forecastKnown' | 'nearestShortageDate'>) {
  return forecastIsKnown(row) && row.nearestShortageDate ? displayDate(row.nearestShortageDate) : '待确认'
}

function riskSort<T extends WarehouseInventoryPoolRow | WarehouseInventoryRow>(left: T, right: T) {
  const riskDiff = riskRank(left.riskLevel) - riskRank(right.riskLevel)
  if (riskDiff !== 0) return riskDiff
  const leftDate = left.nearestShortageDate ?? '9999-12-31'
  const rightDate = right.nearestShortageDate ?? '9999-12-31'
  if (leftDate !== rightDate) return leftDate.localeCompare(rightDate)
  const shortageDiff = shortageTotal(right) - shortageTotal(left)
  if (Math.abs(shortageDiff) > 0.000001) return shortageDiff
  if (left.warehouseCode !== right.warehouseCode) return left.warehouseCode.localeCompare(right.warehouseCode)
  const leftLabel = 'productLabels' in left ? left.productFamily : left.productCode
  const rightLabel = 'productLabels' in right ? right.productFamily : right.productCode
  return leftLabel.localeCompare(rightLabel)
}

function customerList(row: WarehouseInventoryRow) {
  return row.acceptedCustomers.map((customer) => customer.customerName).join(' / ') || '-'
}

function demandCustomerList(row: WarehouseInventoryRow) {
  return row.demandCustomers
    .filter((customer) => Number(customer.requiredQtyTon) > 0)
    .map((customer) => `${customer.customerName} ${ton(customer.requiredQtyTon)}吨${Number(customer.shortageQtyTon) > 0 ? `，缺${ton(customer.shortageQtyTon)}吨` : ''}`)
    .join(' / ') || '-'
}

function historyKindLabel(point: WarehouseInventoryHistoryPoint) {
  return point.kind === 'expected' ? '预计' : '已确认'
}

function historyRowClass(row: Record<string, unknown>) {
  const point = row as unknown as WarehouseInventoryHistoryPoint
  return point.kind === 'expected' ? 'table-row--risk-warning' : 'table-row--risk-covered'
}

export function WarehouseInventoryPage({
  embedded = false,
  overviewOnly = false,
  range,
  ranges,
  planModel = DEFAULT_PLAN_MODEL,
  onSyncStatusChange,
  onOpenTrend,
  onOpenShortage,
}: {
  embedded?: boolean
  overviewOnly?: boolean
  range?: { start: string; end: string }
  ranges?: OverviewPeriod[]
  planModel?: PlanModel
  onSyncStatusChange?: (syncStatus: ReactNode | null) => void
  onOpenTrend?: (context: CoverageContext) => void
  onOpenShortage?: (context: CoverageContext) => void
}) {
  const [today, setToday] = useState(todayLocalDate())
  const [horizonDays, setHorizonDays] = useState('90')
  const [overviewData, setOverview] = useState<WarehouseInventoryOverview | null>(null)
  const [loadedQuery, setLoadedQuery] = useState('')
  const [periodInventories, setPeriodInventories] = useState<PeriodInventory[]>([])
  const [warehouseFilter, setWarehouseFilter] = useState('')
  const [riskFilter, setRiskFilter] = useState<RiskFilter>('actionable')
  const [selectedPoolId, setSelectedPoolId] = useState('')
  const [message, setMessage] = useState('')
  const [syncError, setSyncError] = useState('')
  const [loading, setLoading] = useState(true)
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null)
  const [historyTarget, setHistoryTarget] = useState<WarehouseInventoryRow | null>(null)
  const [history, setHistory] = useState<WarehouseInventoryHistory | null>(null)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const overviewRequest = useRef(0)
  const overviewController = useRef<AbortController | null>(null)
  const historyRequest = useRef(0)
  const historyController = useRef<AbortController | null>(null)
  useEffect(() => () => { historyRequest.current += 1; historyController.current?.abort() }, [])
  // Current inventory cannot be used to reconstruct a historical opening balance.
  const rangeStart = ranges?.map((period) => period.start).sort()[0] ?? range?.start
  const rangeEnd = ranges?.map((period) => period.end).sort().at(-1) ?? range?.end
  const queryStart = rangeStart ? [rangeStart, todayLocalDate()].sort().at(-1)! : today
  const queryDays = rangeEnd ? Math.round((Date.parse(rangeEnd) - Date.parse(queryStart)) / 86400000) + 1 : Number(horizonDays)
  const validWindow = queryDays >= 1 && queryDays <= 365
  const rangesKey = JSON.stringify(ranges ?? null)
  const queryKey = `${queryStart}:${queryDays}:${planModel}:${rangesKey}`
  const currentPeriods = loadedQuery === queryKey ? periodInventories : []
  const overview = validWindow && loadedQuery === queryKey ? overviewData : null

  const loadOverview = useCallback(async () => {
    const requestId = ++overviewRequest.current
    overviewController.current?.abort()
    const controller = new AbortController()
    overviewController.current = controller
    const cacheKey = `/api/warehouse-inventory/overview:${queryKey}:${rangesKey}`
    const cached = validWindow
      ? readCachedStokaEndpoint<{ overview: WarehouseInventoryOverview | null; periodInventories: PeriodInventory[] }>(
          readActiveStokaAuthUserId(),
          cacheKey,
        )
      : null
    if (cached) {
      setOverview(cached.data.overview)
      setPeriodInventories(cached.data.periodInventories)
      setLoadedQuery(queryKey)
      setLastSyncedAt(new Date(cached.savedAt))
      setLoading(false)
    } else {
      setLoading(true)
    }
    setMessage('')
    setSyncError('')
    if (!validWindow) {
      setOverview(null)
      setLoading(false)
      return
    }
    try {
      const requestedPeriods = JSON.parse(rangesKey) as OverviewPeriod[] | null
      if (requestedPeriods) {
        const results = await Promise.all(requestedPeriods.map(async (period): Promise<PeriodInventory> => {
          const start = [period.start, todayLocalDate()].sort().at(-1)!
          const days = Math.round((Date.parse(period.end) - Date.parse(start)) / 86400000) + 1
          if (days < 1) return { period, data: null, error: '', ended: true }
          if (days > 365) return { period, data: null, error: '预测最多查看 365 天', ended: false }
          try {
            const params = new URLSearchParams({ today: start, horizonDays: String(days), planModel })
            return { period, data: await requestJson<WarehouseInventoryOverview>(`/api/warehouse-inventory/overview?${params}`, { signal: controller.signal }), error: '', ended: false }
          } catch (error) {
            return { period, data: null, error: requestErrorMessage(error, '读取失败'), ended: false }
          }
        }))
        if (requestId !== overviewRequest.current) return
        setPeriodInventories(results)
        const identities = new Map<string, WarehouseInventoryRow>()
        for (const result of results) for (const row of result.data?.rows ?? []) identities.set(`${row.warehouseId}::${row.productId}`, row)
        const rows = [...identities.values()].map((identity) => {
          const periodRows = results.map((result) => result.data?.rows.find((row) => row.warehouseId === identity.warehouseId && row.productId === identity.productId))
          const knownRows = periodRows.map((row, index) => inventoryForecastKnown(results[index].data, row) ? row : undefined)
          const known = knownRows.every((row) => Boolean(row))
          const current = Math.max(0, ...knownRows.map((row) => Number(row?.currentShortageQtyTon) || 0))
          const future = Math.max(0, ...knownRows.map((row) => Number(row?.futureShortageQtyTon) || 0))
          const riskLevel = current > 0 ? 'critical' as const : future > 0 ? 'warning' as const : !known || knownRows.some((row) => row?.riskLevel !== 'ok') ? 'unknown' as const : 'ok' as const
          return { ...identity, riskLevel, forecastKnown: known, currentShortageQtyTon: String(current), futureShortageQtyTon: String(future), nearestShortageDate: knownRows.flatMap((row) => row?.nearestShortageDate ? [row.nearestShortageDate] : []).sort()[0] ?? null }
        })
        const first = results.find((result) => result.data)?.data
        const nextOverview = first ? { ...first, rows, pools: [] } : null
        setOverview(nextOverview)
        setLoadedQuery(queryKey)
        const errors = results.filter((result) => result.error).map((result) => `${result.period.label}：${result.error}`).join('；')
        setMessage(errors)
        setSyncError(errors)
        if (!errors) {
          writeCachedStokaEndpoint(readActiveStokaAuthUserId(), cacheKey, { overview: nextOverview, periodInventories: results })
          setLastSyncedAt(new Date())
        }
        return
      }
      const params = new URLSearchParams({ today: queryStart, horizonDays: String(queryDays), planModel })
      const result = await requestJson<WarehouseInventoryOverview>(`/api/warehouse-inventory/overview?${params.toString()}`, { signal: controller.signal })
      if (requestId !== overviewRequest.current) return
      writeCachedStokaEndpoint(readActiveStokaAuthUserId(), cacheKey, { overview: result, periodInventories: [] })
      setOverview(result)
      setLoadedQuery(queryKey)
      setLastSyncedAt(new Date())
    } catch (error) {
      if (requestId !== overviewRequest.current) return
      const status = requestErrorStatus(error)
      if (status !== null && status < 500) { setOverview(null); setPeriodInventories([]); setLastSyncedAt(null) }
      const nextMessage = requestErrorMessage(error, '仓库产品池读取失败')
      setMessage(nextMessage)
      setSyncError(nextMessage)
    } finally {
      if (requestId === overviewRequest.current) setLoading(false)
    }
  }, [queryDays, planModel, queryStart, validWindow, queryKey, rangesKey])

  useEffect(() => {
    setLastSyncedAt(null)
    void loadOverview()
    return () => { overviewRequest.current += 1; overviewController.current?.abort() }
  }, [loadOverview])

  useAutoDataSync(loadOverview)

  const warehouseOptions = useMemo(() => {
    const values = new Map<string, string>()
    for (const row of overview?.rows ?? []) values.set(row.warehouseId, row.warehouseName)
    return [...values.entries()].map(([value, label]) => ({ value, label }))
  }, [overview])

  const scopedRows = useMemo(() => (overview?.rows ?? [])
    .filter((row) => !warehouseFilter || row.warehouseId === warehouseFilter)
    .map((row) => {
      if (!overviewOnly || ranges) return row
      const known = overview?.transitSnapshotAvailable === true && row.forecastKnown === true
        && [row.currentShortageQtyTon, row.futureShortageQtyTon].every((qty) => typeof qty === 'string' && qty.trim() !== '' && Number.isFinite(Number(qty)))
      return { ...row, forecastKnown: known, riskLevel: !known || row.riskLevel === 'unknown' ? 'unknown' as const
        : Number(row.currentShortageQtyTon) > 0 ? 'critical' as const
        : Number(row.futureShortageQtyTon) > 0 ? 'warning' as const : row.riskLevel }
    }), [overview, overviewOnly, warehouseFilter, ranges])
  const satisfiedCount = scopedRows.filter((row) => row.riskLevel === 'ok' && shortageTotal(row) === 0).length
  const rows = useMemo(
    () => scopedRows
      .filter((row) => overviewOnly ? row.riskLevel !== 'ok' : riskMatches(row.riskLevel, riskFilter))
      .sort(riskSort)
      .map((row) => ({ ...row, id: `${row.warehouseId}-${row.productId}` })),
    [overviewOnly, scopedRows, riskFilter],
  )
  const pools = useMemo(
    () => (overview?.pools ?? [])
      .filter((row) => !warehouseFilter || row.warehouseId === warehouseFilter)
      .filter((row) => riskMatches(row.riskLevel, riskFilter))
      .sort(riskSort),
    [overview, riskFilter, warehouseFilter],
  )
  const selectedPool = useMemo(
    () => pools.find((row) => row.id === selectedPoolId) ?? pools[0] ?? null,
    [pools, selectedPoolId],
  )
  const syncStatus = useMemo(() => (
    <DataSyncStatus
      error={syncError}
      lastSyncedAt={lastSyncedAt}
      loading={loading}
      onRetry={() => void loadOverview()}
    />
  ), [lastSyncedAt, loadOverview, loading, syncError])

  useEffect(() => {
    if (!embedded || !onSyncStatusChange) return
    onSyncStatusChange(syncStatus)
    return () => onSyncStatusChange(null)
  }, [embedded, onSyncStatusChange, syncStatus])

  async function openHistoryDrawer(row: WarehouseInventoryRow) {
    const requestId = ++historyRequest.current
    historyController.current?.abort()
    const controller = new AbortController()
    historyController.current = controller
    setHistoryTarget(row)
    setHistory(null)
    setHistoryError('')
    setHistoryLoading(true)
    try {
      const params = new URLSearchParams({ productId: row.productId })
      const result = await requestJson<WarehouseInventoryHistory>(`/api/warehouses/${row.warehouseId}/inventory-history?${params.toString()}`, { signal: controller.signal })
      if (requestId === historyRequest.current) setHistory(result)
    } catch (error) {
      if (requestId === historyRequest.current) setHistoryError(requestErrorMessage(error, '库存历史读取失败'))
    } finally {
      if (requestId === historyRequest.current) setHistoryLoading(false)
    }
  }

  function closeHistoryDrawer() {
    historyRequest.current += 1
    historyController.current?.abort()
    setHistoryTarget(null)
    setHistory(null)
    setHistoryError('')
    setHistoryLoading(false)
  }

  const content = (
    <>
      <Stack>
        <Message value={message} />
        {!validWindow ? <EmptyState title={queryDays < 1 ? '所选周期已结束，当前库存不用于历史预测' : '库存预测最多查看 365 天，请缩短日期范围'} /> : null}
        {!ranges && overview?.transitSnapshotAvailable === false ? <FormSummary>缺少当前在途快照，窗口入仓、预测缺口和断货日期待确认。</FormSummary> : null}
        <div className="workbench-toolbar">
          {overviewOnly ? <SelectField label="仓库" value={warehouseFilter} onChange={setWarehouseFilter} options={warehouseOptions} emptyLabel="全部仓库" /> : null}
          {!overviewOnly ? <SegmentedControl
            ariaLabel="风险筛选"
            mode="group"
            value={riskFilter}
            options={(Object.keys(riskFilterLabels) as RiskFilter[]).map((filter) => ({
              value: filter,
              label: riskFilterLabels[filter],
            }))}
            onChange={(filter) => setRiskFilter(filter as RiskFilter)}
          /> : null}
          {!overviewOnly ? <FormSummary>当前显示 {pools.length} 个产品池 / {rows.length} 条 SKU 明细</FormSummary> : syncError ? <TextAction onClick={() => void loadOverview()}>重试读取库存与需求</TextAction> : null}
        </div>
        {!overviewOnly ? <div id="warehouse-pool-risk-panel">
        <Panel title="仓库产品池风险">
          <DataTable
            tableId="stoka.warehouse_inventory.pools"
            viewMode="full"
            resizable
            rows={pools as unknown as Record<string, unknown>[]}
            emptyTitle={loading ? '读取中' : '当前筛选下暂无缺口产品池'}
            onRowClick={(row) => setSelectedPoolId((row as unknown as WarehouseInventoryPoolRow).id)}
            rowClassName={(row) => {
              const item = row as unknown as WarehouseInventoryPoolRow
              return [riskRowClass(item), item.id === selectedPoolId ? 'data-table-row--selected' : undefined].filter(Boolean).join(' ') || undefined
            }}
            columns={[
              { key: 'risk', title: '状态', width: 'status', render: (row) => {
                const item = row as unknown as WarehouseInventoryPoolRow
                return <span className={riskBadgeClass(item.riskLevel)}>{riskLabels[item.riskLevel] ?? '库存'}</span>
              } },
              { key: 'warehouse', title: '仓库', width: 'identity', render: (row) => String((row as unknown as WarehouseInventoryPoolRow).warehouseName) },
              { key: 'family', title: '产品系列', width: 'identity', render: (row) => String((row as unknown as WarehouseInventoryPoolRow).productFamily) },
              { key: 'stock', title: '系列库存', width: 'quantity', numeric: true, render: (row) => currentInventoryLabel((row as unknown as WarehouseInventoryPoolRow).currentInventoryQtyTon) },
              { key: 'inbound', title: '窗口入仓', width: 'quantity', numeric: true, render: (row) => {
                const item = row as unknown as WarehouseInventoryPoolRow
                return forecastQuantityLabel(item.futureInboundQtyTon, item.forecastKnown)
              } },
              { key: 'shortage', title: '当前/未来缺口', width: 'quantity', numeric: true, render: (row) => {
                const item = row as unknown as WarehouseInventoryPoolRow
                return shortageLabel(item)
              } },
              { key: 'date', title: '最早缺货', width: 'date', render: (row) => {
                const item = row as unknown as WarehouseInventoryPoolRow
                return shortageDateLabel(item)
              } },
              { key: 'coverage', title: '备选覆盖 SKU', width: 'wide-content', render: (row) => {
                const item = row as unknown as WarehouseInventoryPoolRow
                return item.acceptedCoverageProductLabels.join(' / ') || '-'
              } },
              { key: 'customers', title: '客户影响', width: 'content', render: (row) => {
                const item = row as unknown as WarehouseInventoryPoolRow
                return `${item.affectedCustomerCount} 个受影响 / ${item.demandCustomerCount} 个有需求`
              } },
            ]}
          />
        </Panel>
        </div> : null}
        {!overviewOnly && selectedPool ? (
          <div id="warehouse-pool-detail-panel">
          <Panel title={`${selectedPool.warehouseName} / ${selectedPool.productFamily} 处理建议`} hint={selectedPool.suggestedAction}>
            <div className="drawer-metrics">
              <div className={cardToneClass('drawer-metric', forecastIsKnown(selectedPool) ? Number(selectedPool.currentShortageQtyTon) > 0 ? 'critical' : 'covered' : 'neutral')}><span>当前缺口</span><strong>{forecastQuantityLabel(selectedPool.currentShortageQtyTon, selectedPool.forecastKnown)}</strong></div>
              <div className={cardToneClass('drawer-metric', forecastIsKnown(selectedPool) ? Number(selectedPool.futureShortageQtyTon) > 0 ? 'warning' : 'covered' : 'neutral')}><span>未来缺口</span><strong>{forecastQuantityLabel(selectedPool.futureShortageQtyTon, selectedPool.forecastKnown)}</strong></div>
              <div className={cardToneClass('drawer-metric', forecastIsKnown(selectedPool) ? selectedPool.nearestShortageDate ? visualRiskTone(selectedPool.riskLevel) : 'covered' : 'neutral')}><span>最早缺货</span><strong>{forecastIsKnown(selectedPool) ? selectedPool.nearestShortageDate ? displayDate(selectedPool.nearestShortageDate) : '不断货' : '待确认'}</strong></div>
              <div className={cardToneClass('drawer-metric', 'neutral')}><span>备选覆盖 SKU</span><strong>{selectedPool.acceptedCoverageProductLabels.length}</strong></div>
            </div>
            <DataTable
              tableId="stoka.warehouse_inventory.pool_customers"
              viewMode="compact"
              rows={selectedPool.demandCustomers as unknown as Record<string, unknown>[]}
              emptyTitle="当前产品池暂无客户需求"
              rowClassName={(row) => demandCustomerRiskRowClass(row, selectedPool.forecastKnown)}
              columns={[
                { key: 'customer', title: '客户', width: 'identity', render: (row) => String(row.customerName ?? '-') },
                { key: 'required', title: '需求', width: 'quantity', numeric: true, render: (row) => tonWithUnit(row.requiredQtyTon) },
                { key: 'allocated', title: '已覆盖', width: 'quantity', numeric: true, render: (row) => tonWithUnit(row.allocatedQtyTon) },
                { key: 'shortage', title: '缺口', width: 'quantity', numeric: true, render: (row) => tonWithUnit(row.shortageQtyTon) },
                { key: 'date', title: '最近缺口', width: 'date', render: (row) => row.nearestShortageDate ? displayDate(row.nearestShortageDate) : '-' },
                { key: 'accepted', title: '供应/备选产品', width: 'wide-content', render: (row) => {
                  const ids = new Set((row.acceptedProductIds as string[]) ?? [])
                  return selectedPool.skuRows
                    .filter((sku) => ids.has(sku.productId))
                    .map((sku) => sku.productName)
                    .join(' / ') || '-'
                } },
              ]}
            />
          </Panel>
          </div>
        ) : null}
        <Panel title={overviewOnly ? '仓库缺口与待确认' : 'SKU 明细追溯'} hint={!ranges && overview && validWindow ? `预测窗口：${displayDate(overview.today)} 至 ${displayDate(overview.horizonEnd)}` : undefined}>
          {overviewOnly && overview && !syncError && satisfiedCount > 0 ? (
            <FormSummary>{`${warehouseFilter ? warehouseOptions.find((option) => option.value === warehouseFilter)?.label ?? '所选仓库' : '所选范围'}：${satisfiedCount === scopedRows.length ? '全部满足' : '其余已满足'}，${satisfiedCount} 个仓库 / SKU 组合在${ranges ? '所有展示周期' : '所示预测窗口'}内无缺口。`}</FormSummary>
          ) : null}
          {(!overviewOnly || rows.length > 0 || satisfiedCount === 0) ? <DataTable
            tableId={overviewOnly ? 'stoka.coverage_board.warehouse_overview' : 'stoka.warehouse_inventory.sku_rows'}
            viewMode={overviewOnly ? 'compact' : 'full'}
            resizable={!overviewOnly}
            rows={rows as unknown as Record<string, unknown>[]}
            emptyTitle={loading ? '读取中' : syncError ? '数据读取失败，供货状态待确认' : '当前筛选下暂无 SKU 明细'}
            rowClassName={(row) => riskRowClass(row as unknown as WarehouseInventoryRow)}
            columns={ranges ? [
              { key: 'warehouse', title: '仓库', width: 'identity', render: (row) => String(row.warehouseName) },
              { key: 'product', title: 'SKU', width: 'identity', render: (row) => String(row.productName) },
              ...ranges.map((period) => ({
                key: period.key, title: period.label, width: 'content' as const, pixelWidth: 180,
                titleContent: <span className="overview-period-heading"><strong>{period.label}</strong><small>{displayDate(period.start)} 至 {displayDate(period.end)}</small></span>,
                render: (raw: Record<string, unknown>) => {
                  const result = currentPeriods.find((entry) => entry.period.key === period.key)
                  const row = result?.data?.rows.find((entry) => entry.warehouseId === raw.warehouseId && entry.productId === raw.productId)
                  if (!result) return loading ? '读取中' : '待确认'
                  if (result.ended) return '周期已结束'
                  if (result.error) return '读取失败'
                  if (!row) return '无记录'
                  const known = inventoryForecastKnown(result.data, row)
                  if (!known) return <span className="overview-risk-cell" data-state="unknown">预测待确认</span>
                  if (shortageTotal(row) === 0) return '满足'
                  return <div className="overview-risk-cell" data-state={row.riskLevel}>
                    <strong>{ton(shortageTotal(row))} 吨缺口</strong>
                    <span>{row.nearestShortageDate ? `${displayDate(row.nearestShortageDate)} 起` : '日期待确认'}</span>
                    {onOpenShortage ? <TextAction onClick={() => onOpenShortage({ warehouseId: row.warehouseId, productId: row.productId, from: result.data!.today, to: result.data!.horizonEnd })}>查看缺口明细</TextAction> : null}
                  </div>
                },
              })),
              { key: 'history', title: '库存追溯', width: 'wide-actions', render: (raw) => <TableActions>
                <TextAction onClick={() => void openHistoryDrawer(raw as unknown as WarehouseInventoryRow)}>查看历史</TextAction>
                {onOpenTrend ? <TextAction onClick={() => onOpenTrend({ warehouseId: String(raw.warehouseId), productId: String(raw.productId), from: queryStart, to: rangeEnd })}>看 SKU 时间线</TextAction> : null}
              </TableActions> },
            ] : [
              { key: 'risk', title: '状态', width: 'status', render: (row) => {
                const item = row as unknown as WarehouseInventoryRow
                return <span className={riskBadgeClass(item.riskLevel)}>{riskLabels[item.riskLevel] ?? '库存'}</span>
              } },
              { key: 'warehouse', title: '仓库', width: 'identity', render: (row) => String((row as unknown as WarehouseInventoryRow).warehouseName) },
              { key: 'product', title: 'SKU', width: 'identity', render: (row) => {
                const item = row as unknown as WarehouseInventoryRow
                return `${item.productName} / ${item.productFamily}`
              } },
              { key: 'stock', title: '当前库存', width: 'quantity', numeric: true, render: (row) => currentInventoryLabel((row as unknown as WarehouseInventoryRow).currentInventoryQtyTon) },
              { key: 'inbound', title: '窗口入仓', width: 'quantity', numeric: true, render: (row) => {
                const item = row as unknown as WarehouseInventoryRow
                return forecastQuantityLabel(item.futureInboundQtyTon, item.forecastKnown)
              } },
              { key: 'shortage', title: '缺口', width: 'quantity', numeric: true, render: (row) => {
                const item = row as unknown as WarehouseInventoryRow
                return shortageLabel(item)
              } },
              { key: 'date', title: '最近缺口', width: 'date', render: (row) => {
                const item = row as unknown as WarehouseInventoryRow
                return forecastIsKnown(item) && item.nearestShortageDate ? `${displayDate(item.nearestShortageDate)} ${item.nearestShortageCustomerName ?? ''}` : '待确认'
              } },
              { key: 'accepted', title: '供应客户', width: 'wide-content', render: (row) => customerList(row as unknown as WarehouseInventoryRow) },
              { key: 'demand', title: '客户需求', width: 'wide-content', render: (row) => demandCustomerList(row as unknown as WarehouseInventoryRow) },
              {
                key: 'action',
                title: '动作',
                width: 'wide-actions',
                render: (row: Record<string, unknown>) => {
                  const item = row as unknown as WarehouseInventoryRow
                  return (
                    <TableActions>
                      {overviewOnly && onOpenShortage && item.riskLevel !== 'unknown' ? (
                        <TextAction onClick={() => onOpenShortage({ warehouseId: item.warehouseId, productId: item.productId, from: queryStart, to: overview?.horizonEnd })}>查看缺口明细</TextAction>
                      ) : null}
                      <TextAction onClick={() => void openHistoryDrawer(item)}>
                        查看历史
                      </TextAction>
                      {onOpenTrend ? (
                        <TextAction onClick={() => onOpenTrend({
                          customerId: item.nearestShortageCustomerId ?? item.acceptedCustomers[0]?.customerId ?? null,
                          warehouseId: item.warehouseId,
                          productId: item.productId,
                          from: queryStart,
                          to: overview?.horizonEnd,
                        })}>
                          看 SKU 时间线
                        </TextAction>
                      ) : null}
                    </TableActions>
                  )
                },
              },
            ]}
          /> : null}
        </Panel>
        {!overviewOnly ? <Panel title="查询条件" hint={overview ? `预测窗口：${displayDate(overview.today)} 至 ${displayDate(overview.horizonEnd)}` : undefined}>
          <FilterGrid variant="compact">
            <Field label="起始日期" type="date" value={today} onChange={setToday} />
            <SelectField
              label="预测窗口"
              value={horizonDays}
              onChange={setHorizonDays}
              options={[
                { value: '30', label: '30 天' },
                { value: '60', label: '60 天' },
                { value: '90', label: '90 天' },
                { value: '180', label: '180 天' },
              ]}
            />
            <SelectField
              label="仓库"
              value={warehouseFilter}
              onChange={setWarehouseFilter}
              options={warehouseOptions}
              emptyLabel="全部仓库"
            />
          </FilterGrid>
        </Panel> : null}
      </Stack>
      <DrillDrawer
        open={Boolean(historyTarget)}
        title="库存历史"
        onClose={closeHistoryDrawer}
      >
        <Stack>
          <FormSummary>
            {history ? `${history.warehouseName} / ${history.productName}` : historyTarget ? `${historyTarget.warehouseName} / ${historyTarget.productName}` : '库存历史'}
          </FormSummary>
          {historyLoading ? <FormSummary>读取库存历史中</FormSummary> : null}
          {historyError ? <Message value={historyError} /> : null}
          <DataTable
            tableId="stoka.warehouse_inventory.history"
            viewMode="compact"
            rows={(history?.points ?? []) as unknown as Record<string, unknown>[]}
            emptyTitle={historyLoading ? '读取中' : '暂无库存历史'}
            rowClassName={historyRowClass}
            columns={[
              { key: 'kind', title: '类型', width: 'status', render: (row) => historyKindLabel(row as unknown as WarehouseInventoryHistoryPoint) },
              { key: 'source', title: '来源', width: 'identity', render: (row) => String((row as unknown as WarehouseInventoryHistoryPoint).sourceLabel || (row as unknown as WarehouseInventoryHistoryPoint).source) },
              { key: 'effective', title: '生效日期', width: 'date', render: (row) => displayDate(String((row as unknown as WarehouseInventoryHistoryPoint).effectiveDate)) },
              { key: 'qty', title: '数量', width: 'quantity', numeric: true, render: (row) => tonWithUnit((row as unknown as WarehouseInventoryHistoryPoint).qtyTon) },
              { key: 'balance', title: '结余', width: 'quantity', numeric: true, render: (row) => {
                const point = row as unknown as WarehouseInventoryHistoryPoint
                return point.balanceQtyTon == null ? '-' : tonWithUnit(point.balanceQtyTon)
              } },
              { key: 'shipment', title: '船期', width: 'identity', render: (row) => (row as unknown as WarehouseInventoryHistoryPoint).shipmentCode ?? '-' },
              { key: 'happened', title: '记录时间', width: 'date', render: (row) => compactDateTime(String((row as unknown as WarehouseInventoryHistoryPoint).happenedAt)) },
              { key: 'reason', title: '原因', width: 'wide-content', render: (row) => (row as unknown as WarehouseInventoryHistoryPoint).reason ?? '-' },
            ]}
          />
        </Stack>
      </DrillDrawer>
    </>
  )

  if (embedded) {
    return (
      <section className="workbench-lens workbench-lens--warehouse" aria-label="仓库产品池视角">
        {content}
      </section>
    )
  }

  return (
    <Page
      title="仓库产品池"
      action={syncStatus}
    >
      {content}
    </Page>
  )
}
