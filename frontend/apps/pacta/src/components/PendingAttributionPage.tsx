import { useEffect, useState } from 'react'
import { Check, GitBranch, RefreshCw, Sparkles } from 'lucide-react'
import { Button, TextAction } from '@trada/ui/controls'
import { PageActions } from '@trada/ui/layout'
import { EmptyState, ErrorState, InlineStatus, LoadingState } from '@trada/ui/states'
import { Page } from '@trada/ui/surfaces'
import { api, ApiError, toast } from '../api'
import { pactaPendingCache } from '../dataCache'
import type { PactaPendingAttributionItem, PactaRecommendedContract } from '../types'

export function PendingAttributionPage({ onDataChanged }: { onDataChanged: () => void }) {
  const [items, setItems] = useState<PactaPendingAttributionItem[]>(() => pactaPendingCache.read()?.items ?? [])
  const [loading, setLoading] = useState(() => !pactaPendingCache.read())
  const [error, setError] = useState('')
  const [busyBatchId, setBusyBatchId] = useState<string | null>(null)

  const loadQueue = async (options?: { background?: boolean }) => {
    const background = Boolean(options?.background && pactaPendingCache.read())
    if (!background) {
      setLoading(true)
      setError('')
    }
    try {
      const data = await api.listPendingAttributions()
      pactaPendingCache.write(data)
      setItems(data.items)
    } catch (cause) {
      if (!background) {
        setError(cause instanceof ApiError ? cause.message : '加载待归属单据失败')
      }
    } finally {
      if (!background) setLoading(false)
    }
  }

  useEffect(() => {
    void loadQueue({ background: Boolean(pactaPendingCache.read()) })
  }, [])

  const handleAssignContract = async (
    item: PactaPendingAttributionItem,
    direction: 'sale' | 'purchase',
    rec: PactaRecommendedContract,
    useSplit = false,
  ) => {
    setBusyBatchId(item.batch.id)
    try {
      const lineAllocations: Array<{
        fulfillmentLineId: string
        direction: 'sale' | 'purchase'
        allocations: Array<{
          folioContractId: string
          allocatedOrderedBoxQty: number
          allocationMode?: 'single' | 'cross_contract_split'
          splitSequence?: number
        }>
      }> = []

      for (const line of item.batch.lines) {
        if (useSplit) {
          const splitRes = await api.previewSplit({
            primaryContractId: rec.contractId,
            productId: line.productId,
            requestedBoxQty: line.orderedBoxQty,
            unitWeightKg: line.unitWeightKg,
          })
          const confirmedParts = splitRes.preview.allocations.filter((a) => Boolean(a.folioContractId))
          lineAllocations.push({
            fulfillmentLineId: line.id,
            direction,
            allocations:
              confirmedParts.length > 0
                ? confirmedParts.map((a) => ({
                    folioContractId: a.folioContractId!,
                    allocatedOrderedBoxQty: a.allocatedBoxQty,
                    allocationMode: a.allocationMode,
                    splitSequence: a.splitSequence,
                  }))
                : [{ folioContractId: rec.contractId, allocatedOrderedBoxQty: line.orderedBoxQty }],
          })
        } else {
          lineAllocations.push({
            fulfillmentLineId: line.id,
            direction,
            allocations: [
              {
                folioContractId: rec.contractId,
                allocatedOrderedBoxQty: line.orderedBoxQty,
                allocationMode: 'single',
                splitSequence: 0,
              },
            ],
          })
        }
      }

      await api.confirmAttribution(item.batch.id, {
        mode: 'assign_contracts',
        lineAllocations,
      })
      toast(`已将 ${item.batch.code} 归入合同 ${rec.originalContractNumber || rec.code}`)
      await loadQueue()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '合同归属确认失败', 'error')
    } finally {
      setBusyBatchId(null)
    }
  }

  const handleAutoRematch = async (batchId: string, code: string) => {
    setBusyBatchId(batchId)
    try {
      await api.confirmAttribution(batchId, { mode: 'auto_rematch' })
      toast(`批次 ${code} 已自动重新匹配到 Folio 合同`)
      await loadQueue()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '自动重匹配未命中唯一合同', 'error')
    } finally {
      setBusyBatchId(null)
    }
  }

  const handleConfirmUncontracted = async (batchId: string, code: string, isSample: boolean) => {
    setBusyBatchId(batchId)
    try {
      await api.confirmAttribution(batchId, {
        mode: 'uncontracted',
        businessType: isSample ? 'sample' : 'normal_trade',
        reason: isSample ? '人工确认为样品单' : '人工确认为无合同散单',
      })
      toast(`已确认 ${code} 为${isSample ? '样品单' : '无合同散单'}`)
      await loadQueue()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '确认失败', 'error')
    } finally {
      setBusyBatchId(null)
    }
  }

  return (
    <Page
      title="待归属单据"
      action={
        <PageActions>
          <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void loadQueue()}>
            刷新
          </Button>
        </PageActions>
      }
    >
      <section className="panel">
        {error ? (
          <ErrorState message={error} action={<Button onClick={() => void loadQueue()}>重试</Button>} />
        ) : null}
        {loading ? (
          <LoadingState message="正在加载待归属单据..." />
        ) : items.length === 0 ? (
          <EmptyState title="暂无待归属单据" />
        ) : (
          <div className="pacta-pending-list">
            {items.map((item) => {
              const { batch, recommendations } = item
              const busy = busyBatchId === batch.id
              return (
                <div key={batch.id} className="pacta-pending-row">
                  <div className="pacta-form-stack">
                    <div className="pacta-inline-actions">
                      <strong className="pacta-row-code">{batch.code}</strong>
                      <span className="pacta-badge pacta-badge--warn">
                        {batch.sourceKind === 'formdesk_sync' ? 'FormDesk 同步' : 'Pacta 待补录'}
                      </span>
                      {batch.attributionReason ? (
                        <span className="pacta-badge pacta-badge--danger">{batch.attributionReason}</span>
                      ) : null}
                    </div>
                    {batch.revisionAlert ? <InlineStatus status="error" message={batch.revisionAlert} /> : null}
                    <div className="pacta-cell-stack">
                      <span>
                        客户：{batch.receivingCompanyName || batch.customerEntityName || batch.customerGroupName || '—'}
                      </span>
                      <span className="pacta-cell-secondary">
                        货物：{batch.lines.map((l) => `${l.productName} ${l.orderedBoxQty}${l.packageUnit}`).join('；')}
                      </span>
                      <span className="pacta-cell-secondary">
                        原始合同号：上游 {batch.rawUpstreamContractNumber || '未填'} · 下游{' '}
                        {batch.rawDownstreamContractNumber || '未填'}
                      </span>
                      <span className="pacta-cell-secondary">
                        大仓：{batch.shipFromWarehouseName || '待定'} → {batch.shipToLocationName || batch.destinationCity || '—'}
                      </span>
                    </div>
                    <div className="pacta-inline-actions">
                      {batch.rawDownstreamContractNumber || batch.rawUpstreamContractNumber ? (
                        <Button
                          icon={<Sparkles size={13} aria-hidden="true" />}
                          loading={busy}
                          onClick={() => void handleAutoRematch(batch.id, batch.code)}
                        >
                          重新自动匹配
                        </Button>
                      ) : null}
                      <TextAction
                        disabled={busy}
                        onClick={() => void handleConfirmUncontracted(batch.id, batch.code, false)}
                      >
                        确认为无合同散单
                      </TextAction>
                      <TextAction
                        disabled={busy}
                        onClick={() => void handleConfirmUncontracted(batch.id, batch.code, true)}
                      >
                        标记为样品
                      </TextAction>
                    </div>
                  </div>

                  <div className="pacta-pending-recs">
                    {recommendations.sale.length === 0 && recommendations.purchase.length === 0 ? (
                      <span className="pacta-cell-secondary">暂无自动推荐合同，请先在 Folio 建档后点击「重新自动匹配」</span>
                    ) : (
                      <>
                        {recommendations.sale.map((rec) => (
                          <div key={rec.contractId} className="pacta-rec-row">
                            <div className="pacta-cell-stack">
                              <span className="pacta-cell-primary">
                                [销售] {rec.originalContractNumber || rec.code} · {rec.counterpartyName || rec.title}
                              </span>
                              <span className="pacta-cell-secondary">
                                {rec.matchReason} · 剩余{' '}
                                {rec.isFrameworkUnlimited || rec.remainingAvailableQty == null
                                  ? '框架不限量'
                                  : `${rec.remainingAvailableQty} ${rec.agreedUnit || '箱'}`}
                              </span>
                            </div>
                            <div className="pacta-inline-actions">
                              <Button
                                variant="primary"
                                icon={<Check size={13} aria-hidden="true" />}
                                loading={busy}
                                onClick={() => void handleAssignContract(item, 'sale', rec, false)}
                              >
                                归入此合同
                              </Button>
                              {!rec.isFrameworkUnlimited &&
                              rec.remainingAvailableQty != null &&
                              batch.lines.some((l) => l.orderedBoxQty > rec.remainingAvailableQty!) ? (
                                <Button
                                  icon={<GitBranch size={13} aria-hidden="true" />}
                                  loading={busy}
                                  onClick={() => void handleAssignContract(item, 'sale', rec, true)}
                                >
                                  跨合同拆分
                                </Button>
                              ) : null}
                            </div>
                          </div>
                        ))}
                        {recommendations.purchase.map((rec) => (
                          <div key={rec.contractId} className="pacta-rec-row">
                            <div className="pacta-cell-stack">
                              <span className="pacta-cell-primary">
                                [采购] {rec.originalContractNumber || rec.code} · {rec.counterpartyName || rec.title}
                              </span>
                              <span className="pacta-cell-secondary">
                                {rec.matchReason} · 剩余{' '}
                                {rec.isFrameworkUnlimited || rec.remainingAvailableQty == null
                                  ? '框架不限量'
                                  : `${rec.remainingAvailableQty} ${rec.agreedUnit || '箱'}`}
                              </span>
                            </div>
                            <Button
                              icon={<Check size={13} aria-hidden="true" />}
                              loading={busy}
                              onClick={() => void handleAssignContract(item, 'purchase', rec, false)}
                            >
                              归入采购合同
                            </Button>
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>
    </Page>
  )
}
