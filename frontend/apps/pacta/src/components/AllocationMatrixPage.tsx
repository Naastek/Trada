import { Fragment, useCallback, useDeferredValue, useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react'
import { Button, SegmentedControl } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { PageActions } from '@trada/ui/layout'
import { EmptyState, ErrorState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Page, Panel } from '@trada/ui/surfaces'
import { TableToolbar } from '@trada/ui/table'
import { api, ApiError } from '../api'
import type { PactaAllocationMatrixResult } from '../types'

function fmtQty(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined) return '未设上限'
  return `${value.toLocaleString('zh-CN', { maximumFractionDigits: 3 })} ${unit}`
}

function fmtPct(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return '—'
  return `${(ratio * 100).toFixed(1)}%`
}

/**
 * Pacta price-free multi-to-multi allocation matrix page (Decision 4A).
 * Strictly displays the 4 quantity metrics & stock facts with ZERO price/cost/margin columns.
 */
export function AllocationMatrixPage() {
  const [perspective, setPerspective] = useState<'purchase' | 'sales'>('purchase')
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query.trim())
  const [data, setData] = useState<PactaAllocationMatrixResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set())

  const loadMatrix = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await api.getAllocationMatrix({
        perspective,
        query: deferredQuery || undefined,
      })
      setData(res)
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '加载配货统计看板失败')
    } finally {
      setLoading(false)
    }
  }, [perspective, deferredQuery])

  useEffect(() => {
    void loadMatrix()
  }, [loadMatrix])

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const summary = data?.summary ?? null
  const rows = data?.rows ?? []

  return (
    <Page
      title="多对多配货统计看板"
      action={
        <PageActions>
          <SegmentedControl
            ariaLabel="配货看板视角"
            value={perspective}
            onChange={(val) => {
              setExpandedKeys(new Set())
              setPerspective(val as 'purchase' | 'sales')
            }}
            options={[
              { value: 'purchase', label: '采购视角（1 采对多销）' },
              { value: 'sales', label: '销售视角（1 销对多采/备库）' },
            ]}
          />
          <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void loadMatrix()}>
            刷新
          </Button>
        </PageActions>
      }
    >
      <div style={{ display: 'grid', gap: 14 }}>
        <Panel title="配货数量与港口库存概览">
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
              gap: 12,
            }}
          >
            <div style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--color-surface-subtle)' }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>采购已用量汇总</div>
              <strong style={{ fontSize: 18, fontVariantNumeric: 'tabular-nums' }}>
                {summary ? summary.totalPurchaseUsedQty.toLocaleString('zh-CN') : '—'}
              </strong>
              <div style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>仅计直发与备库入库，防重复扣减</div>
            </div>
            <div style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--color-surface-subtle)' }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>销售已分配量汇总</div>
              <strong style={{ fontSize: 18, fontVariantNumeric: 'tabular-nums' }}>
                {summary ? summary.totalSalesAllocatedQty.toLocaleString('zh-CN') : '—'}
              </strong>
              <div style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>已出库 + 净预占待发</div>
            </div>
            <div style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--color-surface-subtle)' }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>未分配余额汇总</div>
              <strong
                style={{
                  fontSize: 18,
                  fontVariantNumeric: 'tabular-nums',
                  color: summary && summary.overAllocatedRowCount > 0 ? 'var(--color-critical, #b91c1c)' : undefined,
                }}
              >
                {summary ? summary.totalUnallocatedBalanceQty.toLocaleString('zh-CN') : '—'}
              </strong>
              <div style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                {summary && summary.overAllocatedRowCount > 0
                  ? `${summary.overAllocatedRowCount} 项存在超额预警`
                  : `覆盖 ${summary?.contractProductRowCount ?? 0} 条合同产品线`}
              </div>
            </div>
            <div style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--color-surface-subtle)' }}>
              <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>港口实时可用库存（按仓×品去重）</div>
              <strong style={{ fontSize: 18, fontVariantNumeric: 'tabular-nums' }}>
                {summary?.deduplicatedAvailableStockTon != null
                  ? `${summary.deduplicatedAvailableStockTon.toLocaleString('zh-CN')} 吨`
                  : '库存待确认'}
              </strong>
              <div style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                {summary
                  ? `去重 ${summary.deduplicatedWarehouseProductPairs} 组${
                      summary.stockMissingBaselinePairs + summary.stockStaleBaselinePairs > 0
                        ? ` · ${summary.stockMissingBaselinePairs + summary.stockStaleBaselinePairs} 组待补盘点`
                        : ''
                    }`
                  : '来自 Stoka 实时库存'}
              </div>
            </div>
          </div>
        </Panel>

        <Panel title="双向配货分配明细">
          <TableToolbar
            label="筛选配货明细"
            summary={`共 ${rows.length} 条记录`}
            onReset={query ? () => setQuery('') : undefined}
          >
            <SearchField
              ariaLabel="搜索合同或产品"
              placeholder="搜索合同编号、名称、往来主体或产品"
              value={query}
              onValueChange={setQuery}
            />
          </TableToolbar>

          {error ? <ErrorState message={error} action={<Button onClick={() => void loadMatrix()}>重试</Button>} /> : null}
          {loading ? (
            <LoadingState message="正在加载多对多配货数量与实时库存…" />
          ) : rows.length === 0 ? (
            <EmptyState
              title="暂无配货记录"
              message="建立生效采销合同、供需预占或提货单后，系统将自动聚合多对多配货与在港余量。"
            />
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--color-divider)', textAlign: 'left', color: 'var(--color-text-secondary)' }}>
                    <th style={{ padding: '8px 6px', width: 28 }} />
                    <th style={{ padding: '8px 8px' }}>合同与主体</th>
                    <th style={{ padding: '8px 8px' }}>产品与规格</th>
                    <th style={{ padding: '8px 8px', textAlign: 'right' }}>采购已用</th>
                    <th style={{ padding: '8px 8px', textAlign: 'right' }}>销售已分配</th>
                    <th style={{ padding: '8px 8px', textAlign: 'right' }}>未分配余额</th>
                    <th style={{ padding: '8px 8px', textAlign: 'right' }}>可用库存</th>
                    <th style={{ padding: '8px 8px', textAlign: 'right' }}>已匹配比例</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const expanded = expandedKeys.has(row.rowKey)
                    return (
                      <Fragment key={row.rowKey}>
                        <tr
                          style={{
                            borderBottom: '1px solid var(--color-divider)',
                            cursor: row.children.length > 0 ? 'pointer' : 'default',
                          }}
                          onClick={() => {
                            if (row.children.length > 0) toggleExpand(row.rowKey)
                          }}
                        >
                          <td style={{ padding: '10px 6px' }}>
                            {row.children.length > 0 ? (
                              expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />
                            ) : null}
                          </td>
                          <td style={{ padding: '10px 8px' }}>
                            <div style={{ display: 'grid', gap: 2 }}>
                              <strong>{row.contractCode} · {row.contractTitle || '未命名'}</strong>
                              <span style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                                {row.counterpartyName} · 约定 {fmtQty(row.agreedQty, row.unit)}
                              </span>
                            </div>
                          </td>
                          <td style={{ padding: '10px 8px' }}>
                            <div style={{ display: 'grid', gap: 2 }}>
                              <span>{row.productName}</span>
                              {row.productSpec ? (
                                <span style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>{row.productSpec}</span>
                              ) : null}
                            </div>
                          </td>
                          <td style={{ padding: '10px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                            <div>{fmtQty(row.purchaseUsedQty, row.unit)}</div>
                            <div style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                              已提 {row.purchasePickedUpQty} / 待提 {row.purchasePendingPickupQty}
                            </div>
                          </td>
                          <td style={{ padding: '10px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                            <div>{fmtQty(row.salesAllocatedQty, row.unit)}</div>
                            <div style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                              已发 {row.salesDeliveredQty} / 预占 {row.salesReservedPendingQty}
                            </div>
                          </td>
                          <td style={{ padding: '10px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                            {row.isOverAllocated ? (
                              <MicroStatus tone="danger" indicator="none">
                                超额 {fmtQty(Math.abs(row.unallocatedBalanceQty ?? 0), row.unit)}
                              </MicroStatus>
                            ) : (
                              fmtQty(row.unallocatedBalanceQty, row.unit)
                            )}
                          </td>
                          <td style={{ padding: '10px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                            {row.stockMode === 'direct_ship' ? (
                              <span style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>直发不经大仓</span>
                            ) : row.availableStockQtyTon !== null ? (
                              <div>
                                <strong>{row.availableStockQtyTon} 吨</strong>
                                <div style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                                  {row.warehouseName || '港口仓'} · {row.stockBalanceDate}
                                </div>
                              </div>
                            ) : (
                              <MicroStatus tone="warning" indicator="none">
                                {row.stockBaselineNote || '库存待确认'}
                              </MicroStatus>
                            )}
                          </td>
                          <td style={{ padding: '10px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                            {fmtPct(row.matchedCoverageRatio)}
                          </td>
                        </tr>

                        {expanded && row.children.length > 0 ? (
                          <tr style={{ background: 'var(--color-surface-subtle)' }}>
                            <td colSpan={8} style={{ padding: '8px 16px 12px 36px' }}>
                              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                                <thead>
                                  <tr style={{ borderBottom: '1px solid var(--color-divider)', color: 'var(--color-text-secondary)', textAlign: 'left' }}>
                                    <th style={{ padding: '6px 6px' }}>
                                      {perspective === 'purchase' ? '销售去向 / 备库敞口' : '采供来源 / 备库池 / 配货缺口'}
                                    </th>
                                    <th style={{ padding: '6px 6px' }}>供货模式</th>
                                    <th style={{ padding: '6px 6px', textAlign: 'right' }}>已出库</th>
                                    <th style={{ padding: '6px 6px', textAlign: 'right' }}>净预占待发</th>
                                    <th style={{ padding: '6px 6px', textAlign: 'right' }}>配货合计</th>
                                    <th style={{ padding: '6px 6px', textAlign: 'right' }}>占比</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {row.children.map((child) => (
                                    <tr key={child.rowKey} style={{ borderBottom: '1px solid var(--color-divider)' }}>
                                      <td style={{ padding: '6px 6px' }}>
                                        <strong>
                                          {child.counterpartContractCode
                                            ? `${child.counterpartContractCode} · ${child.counterpartContractTitle || ''}`
                                            : child.counterpartContractTitle || '—'}
                                        </strong>
                                        {child.counterpartTierLabel ? `（${child.counterpartTierLabel}）` : ''}
                                        {child.counterpartPartyName ? (
                                          <span style={{ marginLeft: 6, color: 'var(--color-text-secondary)' }}>
                                            {child.counterpartPartyName}
                                          </span>
                                        ) : null}
                                      </td>
                                      <td style={{ padding: '6px 6px' }}>
                                        <MicroStatus
                                          tone={
                                            child.rowType === 'unmatched_gap'
                                              ? 'warning'
                                              : child.costSourceMode === 'warehouse_pool_mwac'
                                                ? 'info'
                                                : 'neutral'
                                          }
                                          indicator="none"
                                        >
                                          {child.rowType === 'stockpile_exposure'
                                            ? '在港备库敞口'
                                            : child.rowType === 'unmatched_gap'
                                              ? '未配货缺口'
                                              : child.costSourceMode === 'warehouse_pool_mwac'
                                                ? '混放备库池'
                                                : child.supplyMode === 'port_warehouse'
                                                  ? '指定备库合同'
                                                  : '直发配货'}
                                        </MicroStatus>
                                      </td>
                                      <td style={{ padding: '6px 6px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                        {child.deliveredQty} {child.unit}
                                      </td>
                                      <td style={{ padding: '6px 6px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                        {child.reservedPendingQty} {child.unit}
                                      </td>
                                      <td style={{ padding: '6px 6px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                        <strong>{child.matchedTotalQty} {child.unit}</strong>
                                      </td>
                                      <td style={{ padding: '6px 6px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                        {child.sharePercent !== null ? `${child.sharePercent}%` : '—'}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </td>
                          </tr>
                        ) : null}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
    </Page>
  )
}
