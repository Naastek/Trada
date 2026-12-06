import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowRight,
  ChevronDown,
  Coins,
  ExternalLink,
  FileCheck2,
  FileSignature,
  GitBranch,
  Lock,
  RefreshCw,
  ShieldAlert,
  Truck,
} from 'lucide-react'
import { formatQuantity, MISSING_VALUE } from '@trada/ui/format'
import { Button, CopyButton } from '@trada/ui/controls'
import { EmptyState, ErrorState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { api, ApiError } from '../../api'
import type {
  PactaFulfillmentLineage,
  PactaLineageBatchNode,
  PactaLineageContractNode,
  PactaLineageExpenseNode,
  PactaLineageInvoiceSubmissionNode,
  PactaLineageRootKind,
} from '../../types'
import { EXPENSE_STATUS_META } from '../../utils/businessExpense'
import {
  computeContractWaterline,
  formatExpenseMetaSummary,
  formatExpenseShareLabel,
  formatLineageBatchProgress,
  getMicroStatusBadges,
  LINEAGE_CONTRACT_KIND_LABELS,
  LINEAGE_DOCUMENT_NATURE_LABELS,
  LINEAGE_FULFILLMENT_STATUS_META,
  LINEAGE_SUBMISSION_KIND_LABELS,
  LINEAGE_SUBMISSION_STATUS_META,
} from './lineageVisual'

export interface FulfillmentLineageRequest {
  rootKind: PactaLineageRootKind
  rootId: string
  title?: string
}

type SelectedLineageNode =
  | { kind: 'contract'; item: PactaLineageContractNode }
  | { kind: 'batch'; item: PactaLineageBatchNode }
  | { kind: 'expense'; item: PactaLineageExpenseNode }
  | { kind: 'invoice'; item: PactaLineageInvoiceSubmissionNode }

function pickInitialSelection(data: PactaFulfillmentLineage): SelectedLineageNode | null {
  if (data.rootKind === 'folio_contract') {
    const target = data.contracts.find((c) => c.isRoot) ?? data.contracts[0]
    return target ? { kind: 'contract', item: target } : null
  }
  if (data.rootKind === 'dispatch_batch' || data.rootKind === 'fulfillment_line') {
    const target = data.batches.find((b) => b.isRoot) ?? data.batches[0]
    return target ? { kind: 'batch', item: target } : null
  }
  if (data.rootKind === 'other_cost_item') {
    const target = data.expenses.find((e) => e.isRoot) ?? data.expenses[0]
    return target ? { kind: 'expense', item: target } : null
  }
  return null
}

function isNodeSelected(selected: SelectedLineageNode | null, kind: SelectedLineageNode['kind'], id: string): boolean {
  return Boolean(selected && selected.kind === kind && selected.item.id === id)
}

export function FulfillmentLineageModal({
  request,
  onClose,
  onOpenContract,
  onOpenDispatchBatch,
}: {
  request: FulfillmentLineageRequest | null
  onClose: () => void
  onOpenContract?: (contractId: string) => void
  onOpenDispatchBatch?: (batchId: string) => void
}) {
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [lineage, setLineage] = useState<PactaFulfillmentLineage | null>(null)
  const [batchLimit, setBatchLimit] = useState(5)
  const [selected, setSelected] = useState<SelectedLineageNode | null>(null)

  const fetchLineage = useCallback(
    async (req: FulfillmentLineageRequest, limit: number, options?: { appendExpand?: boolean }) => {
      if (options?.appendExpand) setLoadingMore(true)
      else setLoading(true)
      setError('')
      try {
        const res = await api.getFulfillmentLineage({
          rootKind: req.rootKind,
          rootId: req.rootId,
          batchLimit: limit,
        })
        setLineage(res.lineage)
        setSelected((prev) => {
          if (options?.appendExpand && prev) {
            if (prev.kind === 'contract') {
              const found = res.lineage.contracts.find((c) => c.id === prev.item.id)
              if (found) return { kind: 'contract', item: found }
            } else if (prev.kind === 'batch') {
              const found = res.lineage.batches.find((b) => b.id === prev.item.id)
              if (found) return { kind: 'batch', item: found }
            } else if (prev.kind === 'expense') {
              const found = res.lineage.expenses.find((e) => e.id === prev.item.id)
              if (found) return { kind: 'expense', item: found }
            } else if (prev.kind === 'invoice') {
              const found = res.lineage.invoiceSubmissions.find((s) => s.id === prev.item.id)
              if (found) return { kind: 'invoice', item: found }
            }
          }
          return pickInitialSelection(res.lineage)
        })
      } catch (cause) {
        setError(cause instanceof ApiError ? cause.message : '加载履约链路失败，请稍后重试')
      } finally {
        setLoading(false)
        setLoadingMore(false)
      }
    },
    [],
  )

  useEffect(() => {
    if (!request) {
      setLineage(null)
      setSelected(null)
      setError('')
      setBatchLimit(5)
      return
    }
    setBatchLimit(5)
    void fetchLineage(request, 5)
  }, [request, fetchLineage])

  const handleExpandBatches = () => {
    if (!request || !lineage?.batchCollapsedSummary) return
    const nextLimit = Math.min(100, lineage.batchCollapsedSummary.totalCount)
    setBatchLimit(nextLimit)
    void fetchLineage(request, nextLimit, { appendExpand: true })
  }

  const contractsByKind = useMemo(() => {
    const list = lineage?.contracts ?? []
    return {
      purchases: list.filter((c) => c.contractKind === 'purchase'),
      sales: list.filter((c) => c.contractKind === 'sale'),
      others: list.filter((c) => c.contractKind !== 'purchase' && c.contractKind !== 'sale'),
    }
  }, [lineage?.contracts])

  const modalTitle = request?.title
    ? `履约与协同进度链路 · ${request.title}`
    : lineage?.rootLabel
      ? `履约与协同进度链路 · ${lineage.rootLabel}`
      : '履约与协同进度链路'

  return (
    <Modal
      open={Boolean(request)}
      onClose={onClose}
      title={modalTitle}
      titleIcon={<GitBranch size={17} aria-hidden="true" />}
      className="pacta-lineage-modal"
      mobilePresentation="sheet"
      footer={
        <div className="pacta-lineage-footer">
          <span className="pacta-lineage-footer-note">
            仅展示箱/吨履约进度与零金额协同状态（物理隔离单价、总额、税额与毛利）
          </span>
          <ModalActions align="end">
            {request ? (
              <Button
                icon={<RefreshCw size={14} aria-hidden="true" />}
                disabled={loading || loadingMore}
                onClick={() => void fetchLineage(request, batchLimit)}
              >
                刷新链路
              </Button>
            ) : null}
            <Button onClick={onClose}>关闭</Button>
          </ModalActions>
        </div>
      }
    >
      {loading && !lineage ? (
        <LoadingState message="正在聚合合同、配货、发运与协同状态链路…" />
      ) : error && !lineage ? (
        <ErrorState
          message={error}
          action={
            request ? <Button onClick={() => void fetchLineage(request, batchLimit)}>重试</Button> : undefined
          }
        />
      ) : !lineage ? (
        <EmptyState title="暂无可展示的履约链路" message="未找到关联的合同、发运单或协同记录。" />
      ) : (
        <div className="pacta-lineage-workspace">
          {lineage.hasPrunedBranches || lineage.isTruncatedByNodeCap ? (
            <div className="pacta-lineage-notice" role="status">
              <ShieldAlert size={14} aria-hidden="true" />
              <span>
                {lineage.hasPrunedBranches
                  ? '已按当前账号客户集团权限自动过滤无关支路，非本人提交的交票单号与票面明细已严格脱敏。'
                  : '链路节点较多，已按有界上限截断展示。'}
              </span>
            </div>
          ) : null}

          <div className="pacta-lineage-split">
            {/* 左侧：动态关系节点画布 */}
            <div className="pacta-lineage-canvas" data-surface-layer="2" aria-label="履约链路关系图">
              {/* 1. 合同与补充协议层 */}
              <section className="pacta-lineage-lane" aria-label="合同与额度层">
                <div className="pacta-lineage-lane__header">
                  <FileSignature size={14} aria-hidden="true" />
                  <span>合同与补充协议（{lineage.contracts.length}）</span>
                </div>
                {lineage.contracts.length === 0 ? (
                  <p className="pacta-lineage-empty-hint">暂未关联合同主档（待归属或独立录单）</p>
                ) : (
                  <div className="pacta-lineage-grid">
                    {[...contractsByKind.purchases, ...contractsByKind.sales, ...contractsByKind.others].map((contract) => {
                      const primaryProduct = contract.products[0]
                      const water = computeContractWaterline(primaryProduct)
                      const active = isNodeSelected(selected, 'contract', contract.id)
                      const isAddendum = contract.documentNature === 'addendum'
                      const isFramework = contract.documentNature === 'framework'
                      return (
                        <button
                          key={contract.id}
                          type="button"
                          onClick={() => setSelected({ kind: 'contract', item: contract })}
                          className={`pacta-lineage-card pacta-lineage-card--contract${active ? ' is-selected' : ''}${contract.isRoot ? ' is-root' : ''}`}
                        >
                          <div className="pacta-lineage-card__head">
                            <span className="pacta-row-code">{contract.code}</span>
                            <div className="pacta-lineage-card__badges">
                              <MicroStatus tone={contract.contractKind === 'purchase' ? 'info' : 'neutral'}>
                                {LINEAGE_CONTRACT_KIND_LABELS[contract.contractKind]}
                              </MicroStatus>
                              <MicroStatus tone={isFramework ? 'warning' : 'neutral'}>
                                {isAddendum && contract.addendumMode === 'override'
                                  ? '修订协议'
                                  : isAddendum
                                    ? '增量补充'
                                    : LINEAGE_DOCUMENT_NATURE_LABELS[contract.documentNature]}
                              </MicroStatus>
                            </div>
                          </div>
                          <div className="pacta-lineage-card__title">{contract.title || contract.code}</div>
                          <div className="pacta-lineage-card__meta">
                            <span>{contract.counterpartyEntityNames.join('、') || contract.customerGroupName || MISSING_VALUE}</span>
                            {contract.dealName ? <span>归组：{contract.dealName}</span> : null}
                          </div>
                          {primaryProduct ? (
                            <div className="pacta-lineage-waterline">
                              <div className="pacta-lineage-waterline__labels">
                                <span>{primaryProduct.productName}</span>
                                <span className={water.isOver ? 'pacta-remaining-over' : ''}>
                                  {water.overLabel ?? water.remainingLabel} / {water.agreedLabel}
                                </span>
                              </div>
                              <div className="pacta-quota-track" aria-hidden="true">
                                <div
                                  className={`pacta-quota-fill${water.isOver ? ' pacta-quota-fill--over' : ''}`}
                                  style={{ width: `${water.isOver ? 100 : Math.min(100, water.receivedPct + water.inTransitPct)}%` }}
                                />
                              </div>
                            </div>
                          ) : null}
                        </button>
                      )
                    })}
                  </div>
                )}

                {lineage.supplyLinks.length > 0 ? (
                  <div className="pacta-lineage-supply-strip" aria-label="配货预占关联">
                    {lineage.supplyLinks.map((link) => (
                      <span key={link.id} className="pacta-lineage-link-pill">
                        <span>M2M 配货预占</span>
                        <ArrowRight size={12} aria-hidden="true" />
                        <span>{link.productName}</span>
                        <span>
                          {link.plannedQuantity != null
                            ? `${formatQuantity(link.plannedQuantity, { scale: 2, trimZeros: true, unit: link.plannedUnit ?? '' })}`
                            : MISSING_VALUE}
                        </span>
                        <span className="pacta-cell-secondary">
                          {link.costSourceMode === 'warehouse_pool_mwac'
                            ? `备库溯源${link.warehouseName ? `(${link.warehouseName})` : ''}`
                            : '直发配货 · 不扣采购额度'}
                        </span>
                      </span>
                    ))}
                  </div>
                ) : null}
              </section>

              {/* 2. 履约批次、制单与财务微状态层 */}
              <section className="pacta-lineage-lane" aria-label="发运批次与单据层">
                <div className="pacta-lineage-lane__header">
                  <Truck size={14} aria-hidden="true" />
                  <span>
                    发运批次与制单进度（
                    {lineage.batchCollapsedSummary
                      ? `${lineage.batches.length} / ${lineage.batchCollapsedSummary.totalCount}`
                      : lineage.batches.length}
                    ）
                  </span>
                </div>
                {lineage.batches.length === 0 ? (
                  <p className="pacta-lineage-empty-hint">暂无关联发运批次</p>
                ) : (
                  <div className="pacta-lineage-grid">
                    {lineage.batches.map((batch) => {
                      const active = isNodeSelected(selected, 'batch', batch.id)
                      const statusMeta =
                        LINEAGE_FULFILLMENT_STATUS_META[batch.fulfillmentStatus] ?? {
                          label: batch.fulfillmentStatus,
                          tone: 'neutral' as const,
                        }
                      const microBadges = getMicroStatusBadges(batch.financeSummary)
                      return (
                        <button
                          key={batch.id}
                          type="button"
                          onClick={() => setSelected({ kind: 'batch', item: batch })}
                          className={`pacta-lineage-card pacta-lineage-card--batch${active ? ' is-selected' : ''}${batch.isRoot ? ' is-root' : ''}`}
                        >
                          <div className="pacta-lineage-card__head">
                            <span className="pacta-row-code">{batch.code}</span>
                            <div className="pacta-lineage-card__badges">
                              <MicroStatus tone={statusMeta.tone}>{statusMeta.label}</MicroStatus>
                              {batch.financeSummary.isLocked ? (
                                <MicroStatus tone="warning">
                                  <Lock size={11} aria-hidden="true" /> 已锁账
                                </MicroStatus>
                              ) : null}
                            </div>
                          </div>
                          <div className="pacta-lineage-card__title">{formatLineageBatchProgress(batch)}</div>
                          <div className="pacta-lineage-card__meta">
                            <span>
                              {batch.shipFromWarehouseName || '待定仓库'} → {batch.shipToLocationName || MISSING_VALUE}
                            </span>
                            <span>
                              {batch.vehicleCount} 车 · 提货单 {batch.pickupDocumentCount} · 送货单 {batch.deliveryDocumentCount} · 签收附件 {batch.receiptFileCount}
                            </span>
                          </div>
                          <div className="pacta-lineage-micro-row">
                            {microBadges.map((b) => (
                              <MicroStatus key={b.key} tone={b.tone}>
                                {b.label}
                              </MicroStatus>
                            ))}
                          </div>
                        </button>
                      )
                    })}

                    {lineage.batchCollapsedSummary ? (
                      <div className="pacta-lineage-collapsed-card">
                        <div className="pacta-lineage-card__head">
                          <span className="pacta-cell-primary">
                            其余 {lineage.batchCollapsedSummary.remainingCount} 笔同构发运单
                          </span>
                          <MicroStatus tone="neutral">
                            共 {lineage.batchCollapsedSummary.totalCount} 笔
                          </MicroStatus>
                        </div>
                        <div className="pacta-lineage-card__meta">
                          <span>
                            总下单 {formatQuantity(lineage.batchCollapsedSummary.totalOrderedBoxQty, { scale: 0, unit: '箱' })} · 总实收{' '}
                            {formatQuantity(lineage.batchCollapsedSummary.totalReceivedBoxQty, { scale: 0, unit: '箱' })}
                          </span>
                          <span>
                            在途 {lineage.batchCollapsedSummary.stageBreakdown.inTransit} · 差额{' '}
                            {lineage.batchCollapsedSummary.stageBreakdown.withVariance} · 已锁账{' '}
                            {lineage.batchCollapsedSummary.lockedCount}
                          </span>
                        </div>
                        <Button
                          icon={<ChevronDown size={14} aria-hidden="true" />}
                          loading={loadingMore}
                          loadingLabel="正在展开…"
                          onClick={handleExpandBatches}
                        >
                          展开全部（+ {lineage.batchCollapsedSummary.remainingCount} 笔）
                        </Button>
                      </div>
                    ) : null}
                  </div>
                )}
              </section>

              {/* 3. 业务费用与交票协同层（严格零金额 + P0-1 本人隔离） */}
              {(lineage.expenses.length > 0 || lineage.invoiceSubmissions.length > 0) ? (
                <section className="pacta-lineage-lane" aria-label="业务费用与交票协同层">
                  <div className="pacta-lineage-lane__header">
                    <Coins size={14} aria-hidden="true" />
                    <span>
                      业务费用（{lineage.expenses.length}）与按卡交票（{lineage.invoiceSubmissions.length}）
                    </span>
                  </div>
                  <div className="pacta-lineage-grid">
                    {lineage.expenses.map((exp) => {
                      const active = isNodeSelected(selected, 'expense', exp.id)
                      const expMeta = EXPENSE_STATUS_META[exp.status]
                      return (
                        <button
                          key={exp.id}
                          type="button"
                          onClick={() => setSelected({ kind: 'expense', item: exp })}
                          className={`pacta-lineage-card pacta-lineage-card--expense pacta-lineage-card--expense-${exp.status}${active ? ' is-selected' : ''}${exp.isRoot ? ' is-root' : ''}`}
                        >
                          <div className="pacta-lineage-card__head">
                            <span className="pacta-row-code">{exp.code || '费用单'}</span>
                            <div className="pacta-lineage-card__badges">
                              <MicroStatus tone={expMeta.tone}>{expMeta.label}</MicroStatus>
                              {exp.financeStatus.isLocked ? (
                                <MicroStatus tone="warning">
                                  <Lock size={11} aria-hidden="true" /> 已锁账
                                </MicroStatus>
                              ) : null}
                            </div>
                          </div>
                          <div className="pacta-lineage-card__title">{exp.label}</div>
                          <div className="pacta-lineage-card__meta">
                            <span>{formatExpenseMetaSummary(exp)}</span>
                            <span>
                              分摊 {exp.allocations.length} 笔授权订单
                              {exp.isScopeTruncated ? '（跨集团已剪枝）' : ''}
                            </span>
                          </div>
                        </button>
                      )
                    })}

                    {lineage.invoiceSubmissions.map((sub) => {
                      const active = isNodeSelected(selected, 'invoice', sub.id)
                      const stMeta = LINEAGE_SUBMISSION_STATUS_META[sub.status]
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          onClick={() => setSelected({ kind: 'invoice', item: sub })}
                          className={`pacta-lineage-card pacta-lineage-card--invoice${active ? ' is-selected' : ''}`}
                        >
                          <div className="pacta-lineage-card__head">
                            <span className="pacta-row-code">
                              {sub.isRedacted ? '他人交票（已脱敏）' : sub.code || 'PI'}
                            </span>
                            <MicroStatus tone={stMeta.tone}>{stMeta.label}</MicroStatus>
                          </div>
                          <div className="pacta-lineage-card__title">
                            {LINEAGE_SUBMISSION_KIND_LABELS[sub.submissionKind]}
                            {!sub.isRedacted && sub.invoiceNumber ? ` · ${sub.invoiceNumber}` : ''}
                          </div>
                          <div className="pacta-lineage-card__meta">
                            <span>
                              {sub.isRedacted
                                ? '仅提交人本人可查看票号、PI 单号与原件'
                                : `发票日 ${sub.issueDate || MISSING_VALUE} · 关联 ${sub.links.length} 个对象`}
                            </span>
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </section>
              ) : null}
            </div>

            {/* 右侧：选中节点详情与现网跳转 */}
            <aside className="pacta-lineage-inspector" aria-label="节点履约进度拆解">
              {!selected ? (
                <EmptyState title="请选择左侧节点" message="点击左侧任一合同、发运单、费用或交票卡片查看详细进度。" />
              ) : selected.kind === 'contract' ? (
                <ContractInspector
                  contract={selected.item}
                  onOpenContract={onOpenContract}
                  onCloseModal={onClose}
                />
              ) : selected.kind === 'batch' ? (
                <BatchInspector
                  batch={selected.item}
                  onOpenDispatchBatch={onOpenDispatchBatch}
                  onCloseModal={onClose}
                />
              ) : selected.kind === 'expense' ? (
                <ExpenseInspector expense={selected.item} />
              ) : (
                <InvoiceInspector submission={selected.item} />
              )}
            </aside>
          </div>
        </div>
      )}
    </Modal>
  )
}

function ContractInspector({
  contract,
  onOpenContract,
  onCloseModal,
}: {
  contract: PactaLineageContractNode
  onOpenContract?: (contractId: string) => void
  onCloseModal: () => void
}) {
  return (
    <div className="pacta-lineage-detail">
      <div className="pacta-lineage-detail__header">
        <div>
          <div className="pacta-code-inline">
            <span className="pacta-row-code">{contract.code}</span>
            <CopyButton iconOnly label={`复制合同号 ${contract.code}`} value={contract.code} />
          </div>
          <h3 className="pacta-lineage-detail__title">{contract.title || contract.code}</h3>
        </div>
        {onOpenContract ? (
          <Button
            icon={<ExternalLink size={14} aria-hidden="true" />}
            onClick={() => {
              onCloseModal()
              onOpenContract(contract.id)
            }}
          >
            打开合同详情
          </Button>
        ) : null}
      </div>

      <dl className="pacta-lineage-kv">
        <div>
          <dt>方向与性质</dt>
          <dd>
            {LINEAGE_CONTRACT_KIND_LABELS[contract.contractKind]} ·{' '}
            {LINEAGE_DOCUMENT_NATURE_LABELS[contract.documentNature]}
            {contract.addendumMode === 'override'
              ? '（修订覆盖）'
              : contract.addendumMode === 'incremental'
                ? '（增量追加）'
                : ''}
          </dd>
        </div>
        <div>
          <dt>往来主体 / 集团</dt>
          <dd>
            {contract.counterpartyEntityNames.join('、') || MISSING_VALUE}
            {contract.customerGroupName ? ` · ${contract.customerGroupName}` : ''}
          </dd>
        </div>
        <div>
          <dt>所属业务归组</dt>
          <dd>{contract.dealName || MISSING_VALUE}</dd>
        </div>
        <div>
          <dt>合同有效期</dt>
          <dd>
            {contract.effectiveDate || MISSING_VALUE} ~ {contract.expiryDate || '长期'}
          </dd>
        </div>
      </dl>

      <div className="pacta-lineage-detail__section">
        <h4>产品履约额度进度（零金额视图）</h4>
        {contract.products.length === 0 ? (
          <p className="pacta-cell-secondary">未登记产品明细</p>
        ) : (
          <ul className="pacta-lineage-list">
            {contract.products.map((p) => {
              const water = computeContractWaterline(p)
              return (
                <li key={p.productId} className="pacta-lineage-list__item">
                  <div className="pacta-lineage-waterline__labels">
                    <strong>{p.productName}</strong>
                    <span className={water.isOver ? 'pacta-remaining-over' : ''}>
                      {water.overLabel ?? water.remainingLabel} / {water.agreedLabel}
                    </span>
                  </div>
                  <div className="pacta-cell-secondary">
                    待提 {formatQuantity(p.orderedPendingPickupBoxQty, { scale: 0, unit: p.packageUnit })} · 在途{' '}
                    {formatQuantity(p.pickedUpInTransitBoxQty, { scale: 0, unit: p.packageUnit })} · 实收{' '}
                    {formatQuantity(p.receivedBoxQty, { scale: 0, unit: p.packageUnit })}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}

function BatchInspector({
  batch,
  onOpenDispatchBatch,
  onCloseModal,
}: {
  batch: PactaLineageBatchNode
  onOpenDispatchBatch?: (batchId: string) => void
  onCloseModal: () => void
}) {
  const statusMeta =
    LINEAGE_FULFILLMENT_STATUS_META[batch.fulfillmentStatus] ?? {
      label: batch.fulfillmentStatus,
      tone: 'neutral' as const,
    }
  const badges = getMicroStatusBadges(batch.financeSummary)

  return (
    <div className="pacta-lineage-detail">
      <div className="pacta-lineage-detail__header">
        <div>
          <div className="pacta-code-inline">
            <span className="pacta-row-code">{batch.code}</span>
            <CopyButton iconOnly label={`复制批次号 ${batch.code}`} value={batch.code} />
          </div>
          <h3 className="pacta-lineage-detail__title">{formatLineageBatchProgress(batch)}</h3>
        </div>
        {onOpenDispatchBatch ? (
          <Button
            icon={<ExternalLink size={14} aria-hidden="true" />}
            onClick={() => {
              onCloseModal()
              onOpenDispatchBatch(batch.id)
            }}
          >
            打开制单台
          </Button>
        ) : null}
      </div>

      <div className="pacta-lineage-micro-row">
        <MicroStatus tone={statusMeta.tone}>{statusMeta.label}</MicroStatus>
        {badges.map((b) => (
          <MicroStatus key={b.key} tone={b.tone}>
            {b.label}
          </MicroStatus>
        ))}
        {batch.financeSummary.isLocked ? (
          <MicroStatus tone="warning">
            <Lock size={11} aria-hidden="true" /> 已财务锁账（仅可补传签收附件）
          </MicroStatus>
        ) : null}
      </div>

      <dl className="pacta-lineage-kv">
        <div>
          <dt>发运路径</dt>
          <dd>
            {batch.shipFromWarehouseName || '待定仓库'} → {batch.shipToLocationName || MISSING_VALUE}
          </dd>
        </div>
        <div>
          <dt>下单 / 提货 / 实收日</dt>
          <dd>
            {batch.orderDate || MISSING_VALUE} / {batch.pickupDate || MISSING_VALUE} /{' '}
            {batch.actualReceivedDate || MISSING_VALUE}
          </dd>
        </div>
        <div>
          <dt>排车与单据快照</dt>
          <dd>
            {batch.vehicles.length > 0
              ? batch.vehicles.map((v) => `${v.code}${v.vehicleNumber ? ` (${v.vehicleNumber})` : ''}`).join('、')
              : '待排车'}{' '}
            · 提货单 {batch.pickupDocumentCount} 份 · 送货单 {batch.deliveryDocumentCount} 份 · 签收附件 {batch.receiptFileCount} 份
          </dd>
        </div>
      </dl>

      <div className="pacta-lineage-detail__section">
        <h4>行明细与合同挂靠</h4>
        <ul className="pacta-lineage-list">
          {batch.lines.map((line) => (
            <li key={line.id} className="pacta-lineage-list__item">
              <div className="pacta-lineage-waterline__labels">
                <strong>
                  #{line.lineNo} {line.productName}
                </strong>
                <span>
                  订 {formatQuantity(line.orderedBoxQty, { scale: 0, unit: line.packageUnit })}
                  {line.receivedBoxQty != null
                    ? ` · 收 ${formatQuantity(line.receivedBoxQty, { scale: 0, unit: line.packageUnit })}`
                    : ''}
                </span>
              </div>
              <div className="pacta-cell-secondary">
                {line.allocations
                  .map(
                    (a) =>
                      `${a.contractDirection === 'purchase' ? '采' : '销'} ${a.contractCode} (${a.allocatedOrderedBoxQty}${line.packageUnit}${
                        a.fulfillmentRole === 'inventory_cost_trace' ? ' · 备库溯源' : ''
                      })`,
                  )
                  .join(' · ') || '待归属合同'}
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function ExpenseInspector({ expense }: { expense: PactaLineageExpenseNode }) {
  const expMeta = EXPENSE_STATUS_META[expense.status]
  const badges = getMicroStatusBadges(expense.financeStatus)

  return (
    <div className="pacta-lineage-detail">
      <div className="pacta-lineage-detail__header">
        <div>
          <span className="pacta-row-code">{expense.code || '业务费用'}</span>
          <h3 className="pacta-lineage-detail__title">{expense.label}</h3>
        </div>
        <MicroStatus tone={expMeta.tone}>{expMeta.label}</MicroStatus>
      </div>

      <div className="pacta-lineage-micro-row">
        {badges.map((b) => (
          <MicroStatus key={b.key} tone={b.tone}>
            {b.label}
          </MicroStatus>
        ))}
        {expense.financeStatus.isLocked ? (
          <MicroStatus tone="warning">
            <Lock size={11} aria-hidden="true" /> 财务已锁账
          </MicroStatus>
        ) : null}
      </div>

      <dl className="pacta-lineage-kv">
        <div>
          <dt>费用口径</dt>
          <dd>{formatExpenseMetaSummary(expense)}</dd>
        </div>
        <div>
          <dt>所属归组</dt>
          <dd>{expense.dealName || (expense.isScopeTruncated ? '跨归组拼单' : MISSING_VALUE)}</dd>
        </div>
      </dl>

      <div className="pacta-lineage-detail__section">
        <h4>订单分摊权重（严格零金额）</h4>
        {expense.allocations.length === 0 ? (
          <p className="pacta-cell-secondary">仅挂合同级，未按订单分摊</p>
        ) : (
          <ul className="pacta-lineage-list">
            {expense.allocations.map((a, idx) => (
              <li key={`${a.dispatchBatchId ?? a.fulfillmentLineId ?? idx}`} className="pacta-lineage-list__item">
                <div className="pacta-lineage-waterline__labels">
                  <strong>{a.batchCode || '关联单据'}</strong>
                  <span>{formatExpenseShareLabel(a.sharePercent, a.weightTon)}</span>
                </div>
                <div className="pacta-cell-secondary">
                  分摊依据：{a.weightSource}
                  {a.isManualOverride ? '（手工调整）' : ''}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

function InvoiceInspector({ submission }: { submission: PactaLineageInvoiceSubmissionNode }) {
  const stMeta = LINEAGE_SUBMISSION_STATUS_META[submission.status]
  return (
    <div className="pacta-lineage-detail">
      <div className="pacta-lineage-detail__header">
        <div>
          <span className="pacta-row-code">
            {submission.isRedacted ? '他人交票记录（P0-1 脱敏保护）' : submission.code || 'PI'}
          </span>
          <h3 className="pacta-lineage-detail__title">
            {LINEAGE_SUBMISSION_KIND_LABELS[submission.submissionKind]}
          </h3>
        </div>
        <MicroStatus tone={stMeta.tone}>{stMeta.label}</MicroStatus>
      </div>

      {submission.isRedacted ? (
        <div className="pacta-lineage-notice" role="status">
          <FileCheck2 size={14} aria-hidden="true" />
          <span>按交票本人隔离规范，仅显示协同状态；非本人提交的 PI 单号、票号与附件不在此展开。</span>
        </div>
      ) : (
        <dl className="pacta-lineage-kv">
          <div>
            <dt>票面发票号</dt>
            <dd>{submission.invoiceNumber || MISSING_VALUE}</dd>
          </div>
          <div>
            <dt>开票日期</dt>
            <dd>{submission.issueDate || MISSING_VALUE}</dd>
          </div>
          <div>
            <dt>原件文件名</dt>
            <dd>{submission.fileName || MISSING_VALUE}</dd>
          </div>
          {submission.returnReasonLabel ? (
            <div>
              <dt>退回原因</dt>
              <dd>{submission.returnReasonLabel}</dd>
            </div>
          ) : null}
        </dl>
      )}
    </div>
  )
}
