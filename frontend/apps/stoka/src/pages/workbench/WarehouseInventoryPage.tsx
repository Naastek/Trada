import { useCallback, useEffect, useMemo, useState } from 'react'
import { WarehouseInventoryOverview, WarehouseInventoryPoolRow, WarehouseInventoryRow } from '../../types'
import { requestErrorMessage, requestJson } from '../../api/client'
import { DEFAULT_PLAN_MODEL, type PlanModel } from '../../planModel'
import { displayDate, todayLocalDate, ton } from '../../utils/format'
import { DataSyncStatus, DataTable, Field, FilterGrid, FormSummary, FormulaValue, Message, Page, Panel, SegmentedControl, SelectField, Stack, TextAction } from '../../components/Primitives'
import { useAutoDataSync } from '../../hooks/useAutoDataSync'
import type { CoverageContext } from './CoverageBoardPage'

type RiskFilter = 'all' | 'critical' | 'warning' | 'actionable'
type VisualRiskTone = 'covered' | 'warning' | 'critical' | 'neutral'

const riskLabels: Record<WarehouseInventoryRow['riskLevel'], string> = {
  critical: '当前缺口',
  warning: '未来缺口',
  ok: '库存满足',
}

const riskFilterLabels: Record<RiskFilter, string> = {
  all: '全部',
  critical: '当前缺口',
  warning: '未来缺口',
  actionable: '只看需处理',
}

function riskBadgeClass(riskLevel: WarehouseInventoryRow['riskLevel']) {
  return `coverage-badge coverage-badge--${riskLevel === 'ok' ? 'covered' : riskLevel}`
}

function visualRiskTone(riskLevel: WarehouseInventoryRow['riskLevel']): VisualRiskTone {
  if (riskLevel === 'critical') return 'critical'
  if (riskLevel === 'warning') return 'warning'
  return 'covered'
}

function cardToneClass(baseClass: string, tone: VisualRiskTone) {
  return `${baseClass} ${baseClass}--${tone}`
}

function riskRowClass(row: WarehouseInventoryPoolRow | WarehouseInventoryRow) {
  return `table-row--risk-${visualRiskTone(row.riskLevel)}`
}

function demandCustomerRiskRowClass(row: Record<string, unknown>) {
  return Number(row.shortageQtyTon) > 0 ? 'table-row--risk-critical' : 'table-row--risk-covered'
}

function riskRank(riskLevel: WarehouseInventoryRow['riskLevel']) {
  return { critical: 0, warning: 1, ok: 2 }[riskLevel]
}

function shortageTotal(row: Pick<WarehouseInventoryPoolRow | WarehouseInventoryRow, 'currentShortageQtyTon' | 'futureShortageQtyTon'>) {
  return Number(row.currentShortageQtyTon) + Number(row.futureShortageQtyTon)
}

function riskMatches(riskLevel: WarehouseInventoryRow['riskLevel'], filter: RiskFilter) {
  if (filter === 'all') return true
  if (filter === 'actionable') return riskLevel !== 'ok'
  return riskLevel === filter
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

const warehouseInventoryFormula = {
  currentShortageCount: '当前缺口池 = 当前日期已经缺货的仓库 × 产品系列池数量。',
  currentShortageQty: '当前缺口吨数 = 当前日期所有缺口产品池的缺口吨数求和。',
  futureShortageCount: '未来缺口池 = 预测窗口内将出现缺口的仓库 × 产品系列池数量。',
  futureShortageQty: '未来缺口吨数 = 预测窗口内所有未来缺口吨数求和。',
  earliestShortage: '最早缺货日 = 当前筛选范围内最早出现缺口的日期。',
  affectedCustomers: '影响客户数 = 供应和备选覆盖后仍有缺口的客户去重数量。',
}

function demandCustomerList(row: WarehouseInventoryRow) {
  return row.demandCustomers
    .filter((customer) => Number(customer.requiredQtyTon) > 0)
    .map((customer) => `${customer.customerName} ${ton(customer.requiredQtyTon)}吨${Number(customer.shortageQtyTon) > 0 ? `，缺${ton(customer.shortageQtyTon)}吨` : ''}`)
    .join(' / ') || '-'
}

function scrollToSection(id: string) {
  document.getElementById(id)?.scrollIntoView?.({ block: 'start' })
}

export function WarehouseInventoryPage({
  embedded = false,
  planModel = DEFAULT_PLAN_MODEL,
  onOpenTrend,
}: {
  embedded?: boolean
  planModel?: PlanModel
  onOpenTrend?: (context: CoverageContext) => void
}) {
  const [today, setToday] = useState(todayLocalDate())
  const [horizonDays, setHorizonDays] = useState('90')
  const [overview, setOverview] = useState<WarehouseInventoryOverview | null>(null)
  const [warehouseFilter, setWarehouseFilter] = useState('')
  const [riskFilter, setRiskFilter] = useState<RiskFilter>('actionable')
  const [selectedPoolId, setSelectedPoolId] = useState('')
  const [message, setMessage] = useState('')
  const [syncError, setSyncError] = useState('')
  const [loading, setLoading] = useState(true)
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null)

  const loadOverview = useCallback(async () => {
    setLoading(true)
    setMessage('')
    setSyncError('')
    try {
      const params = new URLSearchParams({ today, horizonDays, planModel })
      setOverview(await requestJson<WarehouseInventoryOverview>(`/api/warehouse-inventory/overview?${params.toString()}`))
      setLastSyncedAt(new Date())
    } catch (error) {
      const nextMessage = requestErrorMessage(error, '仓库产品池读取失败')
      setMessage(nextMessage)
      setSyncError(nextMessage)
    } finally {
      setLoading(false)
    }
  }, [horizonDays, planModel, today])

  useEffect(() => {
    void loadOverview()
  }, [loadOverview])

  useAutoDataSync(loadOverview)

  const warehouseOptions = useMemo(() => {
    const values = new Map<string, string>()
    for (const row of overview?.rows ?? []) values.set(row.warehouseId, row.warehouseName)
    return [...values.entries()].map(([value, label]) => ({ value, label }))
  }, [overview])

  const rows = useMemo(
    () => (overview?.rows ?? [])
      .filter((row) => !warehouseFilter || row.warehouseId === warehouseFilter)
      .filter((row) => riskMatches(row.riskLevel, riskFilter))
      .sort(riskSort)
      .map((row) => ({ ...row, id: `${row.warehouseId}-${row.productId}` })),
    [overview, riskFilter, warehouseFilter],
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
  const summary = overview?.summary ?? {
    currentShortageCount: 0,
    futureShortageCount: 0,
    okCount: 0,
    currentShortageQtyTon: '0',
    futureShortageQtyTon: '0',
    earliestShortageDate: null,
    affectedCustomerCount: 0,
  }
  const shortageSummaryTone: VisualRiskTone = Number(summary.currentShortageQtyTon) > 0 || summary.currentShortageCount > 0
    ? 'critical'
    : 'covered'
  const futureSummaryTone: VisualRiskTone = Number(summary.futureShortageQtyTon) > 0 || summary.futureShortageCount > 0
    ? 'warning'
    : 'covered'
  const nearestShortageTone: VisualRiskTone = summary.earliestShortageDate
    ? shortageSummaryTone === 'critical' ? 'critical' : 'warning'
    : 'covered'
  const affectedCustomerTone: VisualRiskTone = summary.affectedCustomerCount > 0 ? nearestShortageTone : 'covered'

  function filteredPoolsForSummary() {
    return (overview?.pools ?? [])
      .filter((row) => !warehouseFilter || row.warehouseId === warehouseFilter)
      .sort(riskSort)
  }

  function selectPoolForSummary(matches: (row: WarehouseInventoryPoolRow) => boolean) {
    const pool = filteredPoolsForSummary().find(matches) ?? filteredPoolsForSummary()[0]
    if (pool) setSelectedPoolId(pool.id)
    scrollToSection('warehouse-pool-detail-panel')
  }

  const syncStatus = (
    <DataSyncStatus
      error={syncError}
      lastSyncedAt={lastSyncedAt}
      loading={loading}
      onRetry={() => void loadOverview()}
    />
  )

  const content = (
    <>
      <Stack>
        <Message value={message} />
        <Panel title="查询条件" hint={overview ? `预测窗口：${displayDate(overview.today)} 至 ${displayDate(overview.horizonEnd)}` : '按仓库和 SKU 查看当前库存、远期缺口和客户供应范围'}>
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
        </Panel>
        <div className="coverage-summary-grid" aria-label="仓库产品池风险汇总">
          <button
            className={cardToneClass('coverage-summary-card', shortageSummaryTone)}
            type="button"
            onClick={() => {
              setRiskFilter('critical')
              scrollToSection('warehouse-pool-risk-panel')
            }}
          >
            <span>当前缺口池</span>
            <strong>
              <FormulaValue label="当前缺口池" formula={warehouseInventoryFormula.currentShortageCount}>
                {summary.currentShortageCount}
              </FormulaValue>
            </strong>
            <small>
              <FormulaValue label="当前缺口吨数" formula={warehouseInventoryFormula.currentShortageQty}>
                {ton(summary.currentShortageQtyTon)} 吨待补
              </FormulaValue>
            </small>
          </button>
          <button
            className={cardToneClass('coverage-summary-card', futureSummaryTone)}
            type="button"
            onClick={() => {
              setRiskFilter('warning')
              scrollToSection('warehouse-pool-risk-panel')
            }}
          >
            <span>未来缺口池</span>
            <strong>
              <FormulaValue label="未来缺口池" formula={warehouseInventoryFormula.futureShortageCount}>
                {summary.futureShortageCount}
              </FormulaValue>
            </strong>
            <small>
              <FormulaValue label="未来缺口吨数" formula={warehouseInventoryFormula.futureShortageQty}>
                {ton(summary.futureShortageQtyTon)} 吨窗口缺口
              </FormulaValue>
            </small>
          </button>
          <button
            className={cardToneClass('coverage-summary-card', nearestShortageTone)}
            type="button"
            onClick={() => {
              setRiskFilter('actionable')
              selectPoolForSummary((pool) => pool.nearestShortageDate === summary.earliestShortageDate)
            }}
          >
            <span>最早缺货日</span>
            <strong>
              <FormulaValue label="最早缺货日" formula={warehouseInventoryFormula.earliestShortage}>
                {summary.earliestShortageDate ? displayDate(summary.earliestShortageDate) : '不断货'}
              </FormulaValue>
            </strong>
            <small>按仓库 + 产品系列池统计</small>
          </button>
          <button
            className={cardToneClass('coverage-summary-card', affectedCustomerTone)}
            type="button"
            onClick={() => {
              setRiskFilter('actionable')
              selectPoolForSummary((pool) => pool.affectedCustomerCount > 0)
            }}
          >
            <span>影响客户数</span>
            <strong>
              <FormulaValue label="影响客户数" formula={warehouseInventoryFormula.affectedCustomers}>
                {summary.affectedCustomerCount}
              </FormulaValue>
            </strong>
            <small>供应和备选覆盖后仍有缺口</small>
          </button>
        </div>
        <div className="workbench-toolbar">
          <SegmentedControl
            label="风险筛选"
            value={riskFilter}
            options={(Object.keys(riskFilterLabels) as RiskFilter[]).map((filter) => ({
              value: filter,
              label: riskFilterLabels[filter],
            }))}
            onChange={(filter) => setRiskFilter(filter as RiskFilter)}
          />
          <FormSummary>当前显示 {pools.length} 个产品池 / {rows.length} 条 SKU 明细</FormSummary>
        </div>
        <div id="warehouse-pool-risk-panel">
        <Panel title="仓库产品池风险" hint="点行查看处理建议和客户需求；备选覆盖 SKU 来自客户正在供应的主要产品和已指定的同类备选产品">
          <DataTable
            rows={pools as unknown as Record<string, unknown>[]}
            empty={loading ? '读取中' : '当前筛选下暂无缺口产品池'}
            onRowClick={(row) => setSelectedPoolId((row as unknown as WarehouseInventoryPoolRow).id)}
            rowClassName={(row) => {
              const item = row as unknown as WarehouseInventoryPoolRow
              return [riskRowClass(item), item.id === selectedPoolId ? 'data-table-row--selected' : undefined].filter(Boolean).join(' ') || undefined
            }}
            columns={[
              { key: 'risk', title: '状态', render: (row) => {
                const item = row as unknown as WarehouseInventoryPoolRow
                return <span className={riskBadgeClass(item.riskLevel)}>{riskLabels[item.riskLevel] ?? '库存'}</span>
              } },
              { key: 'warehouse', title: '仓库', render: (row) => String((row as unknown as WarehouseInventoryPoolRow).warehouseName) },
              { key: 'family', title: '产品系列', render: (row) => String((row as unknown as WarehouseInventoryPoolRow).productFamily) },
              { key: 'stock', title: '系列可用', render: (row) => `${ton((row as unknown as WarehouseInventoryPoolRow).currentAvailableQtyTon)} 吨` },
              { key: 'inbound', title: '窗口入仓', render: (row) => `${ton((row as unknown as WarehouseInventoryPoolRow).futureInboundQtyTon)} 吨` },
              { key: 'shortage', title: '当前/未来缺口', render: (row) => {
                const item = row as unknown as WarehouseInventoryPoolRow
                return `${ton(item.currentShortageQtyTon)} / ${ton(item.futureShortageQtyTon)} 吨`
              } },
              { key: 'date', title: '最早缺货', render: (row) => {
                const item = row as unknown as WarehouseInventoryPoolRow
                return item.nearestShortageDate ? displayDate(item.nearestShortageDate) : '-'
              } },
              { key: 'coverage', title: '备选覆盖 SKU', render: (row) => {
                const item = row as unknown as WarehouseInventoryPoolRow
                return item.acceptedCoverageProductLabels.join(' / ') || '-'
              } },
              { key: 'customers', title: '客户影响', render: (row) => {
                const item = row as unknown as WarehouseInventoryPoolRow
                return `${item.affectedCustomerCount} 个受影响 / ${item.demandCustomerCount} 个有需求`
              } },
            ]}
          />
        </Panel>
        </div>
        {selectedPool ? (
          <div id="warehouse-pool-detail-panel">
          <Panel title={`${selectedPool.warehouseName} / ${selectedPool.productFamily} 处理建议`} hint={selectedPool.suggestedAction}>
            <div className="drawer-metrics">
              <div className={cardToneClass('drawer-metric', Number(selectedPool.currentShortageQtyTon) > 0 ? 'critical' : 'covered')}><span>当前缺口</span><strong>{ton(selectedPool.currentShortageQtyTon)} 吨</strong></div>
              <div className={cardToneClass('drawer-metric', Number(selectedPool.futureShortageQtyTon) > 0 ? 'warning' : 'covered')}><span>未来缺口</span><strong>{ton(selectedPool.futureShortageQtyTon)} 吨</strong></div>
              <div className={cardToneClass('drawer-metric', selectedPool.nearestShortageDate ? visualRiskTone(selectedPool.riskLevel) : 'covered')}><span>最早缺货</span><strong>{selectedPool.nearestShortageDate ? displayDate(selectedPool.nearestShortageDate) : '不断货'}</strong></div>
              <div className={cardToneClass('drawer-metric', 'neutral')}><span>备选覆盖 SKU</span><strong>{selectedPool.acceptedCoverageProductLabels.length}</strong></div>
            </div>
            <DataTable
              rows={selectedPool.demandCustomers as unknown as Record<string, unknown>[]}
              empty="当前产品池暂无客户需求"
              rowClassName={demandCustomerRiskRowClass}
              columns={[
                { key: 'customer', title: '客户', render: (row) => String(row.customerName ?? '-') },
                { key: 'required', title: '需求', render: (row) => `${ton(row.requiredQtyTon)} 吨` },
                { key: 'allocated', title: '已覆盖', render: (row) => `${ton(row.allocatedQtyTon)} 吨` },
                { key: 'shortage', title: '缺口', render: (row) => `${ton(row.shortageQtyTon)} 吨` },
                { key: 'date', title: '最近缺口', render: (row) => row.nearestShortageDate ? displayDate(row.nearestShortageDate) : '-' },
                { key: 'accepted', title: '供应/备选产品', render: (row) => {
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
        <Panel title="SKU 明细追溯" hint="库存、船期安排和分配仍按具体 SKU 记录；这里用于追溯产品池内每个 SKU 的库存和客户需求">
          <DataTable
            rows={rows as unknown as Record<string, unknown>[]}
            empty={loading ? '读取中' : '当前筛选下暂无 SKU 明细'}
            rowClassName={(row) => riskRowClass(row as unknown as WarehouseInventoryRow)}
            columns={[
              { key: 'risk', title: '状态', render: (row) => {
                const item = row as unknown as WarehouseInventoryRow
                return <span className={riskBadgeClass(item.riskLevel)}>{riskLabels[item.riskLevel] ?? '库存'}</span>
              } },
              { key: 'warehouse', title: '仓库', render: (row) => String((row as unknown as WarehouseInventoryRow).warehouseName) },
              { key: 'product', title: 'SKU', render: (row) => {
                const item = row as unknown as WarehouseInventoryRow
                return `${item.productName} / ${item.productFamily}`
              } },
              { key: 'stock', title: '当前可用', render: (row) => `${ton((row as unknown as WarehouseInventoryRow).currentAvailableQtyTon)} 吨` },
              { key: 'inbound', title: '窗口入仓', render: (row) => `${ton((row as unknown as WarehouseInventoryRow).futureInboundQtyTon)} 吨` },
              { key: 'shortage', title: '缺口', render: (row) => {
                const item = row as unknown as WarehouseInventoryRow
                return `${ton(item.currentShortageQtyTon)} / ${ton(item.futureShortageQtyTon)} 吨`
              } },
              { key: 'date', title: '最近缺口', render: (row) => {
                const item = row as unknown as WarehouseInventoryRow
                return item.nearestShortageDate ? `${displayDate(item.nearestShortageDate)} ${item.nearestShortageCustomerName ?? ''}` : '-'
              } },
              { key: 'accepted', title: '供应客户', render: (row) => customerList(row as unknown as WarehouseInventoryRow) },
              { key: 'demand', title: '客户需求', render: (row) => demandCustomerList(row as unknown as WarehouseInventoryRow) },
              ...(onOpenTrend ? [{
                key: 'action',
                title: '动作',
                render: (row: Record<string, unknown>) => {
                  const item = row as unknown as WarehouseInventoryRow
                  return (
                    <TextAction onClick={() => onOpenTrend({
                      customerId: item.nearestShortageCustomerId ?? item.acceptedCustomers[0]?.customerId ?? null,
                      warehouseId: item.warehouseId,
                      productId: item.productId,
                      from: today,
                      to: overview?.horizonEnd,
                    })}>
                      看 SKU 时间线
                    </TextAction>
                  )
                },
              }] : []),
            ]}
          />
        </Panel>
      </Stack>
    </>
  )

  if (embedded) {
    return (
      <section className="workbench-lens workbench-lens--warehouse" aria-label="仓库产品池视角">
        <div className="workbench-lens-hint">
          <span>仓库产品池：大仓 x 产品系列 库存与备选覆盖</span>
          {syncStatus}
        </div>
        {content}
      </section>
    )
  }

  return (
    <Page
      title="仓库产品池"
      description="按港口大仓和产品系列看当前库存、入仓和未来缺口；SKU 明细用于追溯库存权属。"
      action={syncStatus}
    >
      {content}
    </Page>
  )
}
