import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  ClipboardCheck,
  Coins,
  FileSignature,
  FileSpreadsheet,
  Globe,
  Landmark,
  Layers,
  Lock,
  RefreshCw,
  ShieldAlert,
  Truck,
} from 'lucide-react'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { formatDecimal, formatMoney, MISSING_VALUE } from '@trada/ui/format'
import { EmptyState, ErrorState, LoadingState, StatusBadge, type StatusBadgeTone } from '@trada/ui/states'
import {
  richerLineageApi,
  type CurrencyBucketTotal,
  type LineageAnchorTarget,
  type LineageAnchorType,
  type LineageEdgeDto,
  type LineageLane,
  type LineageNodeDto,
  type LineageNodeKind,
  type LineageTone,
  type TradeLineageGraphDto,
} from '../../lineageApi'
import { errorMessage } from '../../workspaceModel'
import './TradeLineage.css'

const LANE_META: Array<{ key: LineageLane; title: string; hint: string }> = [
  { key: 'folio', title: 'Folio · 合同主档与条款层', hint: '主合同 / 框架 / 增量与修订补充协议' },
  { key: 'pacta', title: 'Pacta · 履约执行与统一费用层', hint: '批次发运 / 实收 / 业务费用分摊与冲抵' },
  { key: 'richer', title: 'Richer · 财务账本、锁账与毛利层', hint: '归组 / 对账单 / 蓝红发票 / 水单核销' },
]

const KIND_FILTER_OPTIONS = [
  { value: 'all', label: '全链路' },
  { value: 'contract', label: '合同/归组' },
  { value: 'fulfillment', label: '履约/费用' },
  { value: 'finance', label: '票/账/款' },
] as const

type KindFilter = (typeof KIND_FILTER_OPTIONS)[number]['value']

function toBadgeTone(tone: LineageTone): StatusBadgeTone {
  return tone
}

function formatMoneyItem(amount: string | null, currency: string | null): string {
  if (amount === null || amount === '') return MISSING_VALUE
  return currency ? formatMoney(amount, { currency }) : formatDecimal(amount, { scale: 2 })
}

function formatBuckets(buckets: CurrencyBucketTotal[]): { text: string; hasNegative: boolean; hasMissing: boolean } {
  if (!buckets.length) return { text: MISSING_VALUE, hasNegative: false, hasMissing: false }
  let hasNegative = false
  let hasMissing = false
  const parts = buckets.map((b) => {
    if (b.amount === null) {
      hasMissing = true
      return `${MISSING_VALUE} (${b.currency})`
    }
    if (b.amount.startsWith('-')) hasNegative = true
    return formatMoney(b.amount, { currency: b.currency })
  })
  return { text: parts.join(' / '), hasNegative, hasMissing }
}

function NodeKindIcon({ kind, masked }: { kind: LineageNodeKind; masked: boolean }) {
  if (masked) return <ShieldAlert size={14} aria-hidden="true" />
  switch (kind) {
    case 'deal':
      return <Building2 size={14} aria-hidden="true" />
    case 'contract':
      return <FileSignature size={14} aria-hidden="true" />
    case 'execution':
      return <Truck size={14} aria-hidden="true" />
    case 'business_cost':
      return <Coins size={14} aria-hidden="true" />
    case 'invoice':
      return <FileSpreadsheet size={14} aria-hidden="true" />
    case 'statement':
      return <ClipboardCheck size={14} aria-hidden="true" />
    case 'payment':
      return <Landmark size={14} aria-hidden="true" />
    case 'collapsed_group':
      return <Layers size={14} aria-hidden="true" />
    default:
      return <ClipboardCheck size={14} aria-hidden="true" />
  }
}

function nodeDimensionClass(node: LineageNodeDto): string {
  if (node.masked) return 'richer-lineage__node--masked'
  if (node.kind === 'collapsed_group') return 'richer-lineage__node--collapsed'
  if (node.statusTone === 'danger') return 'richer-lineage__node--dim-danger'
  if (node.dimension === 'contract') return 'richer-lineage__node--dim-contract'
  if (node.dimension === 'fulfillment') return 'richer-lineage__node--dim-fulfillment'
  if (node.dimension === 'cost') return 'richer-lineage__node--dim-cost'
  if (node.dimension === 'invoice') return 'richer-lineage__node--dim-invoice'
  return 'richer-lineage__node--dim-settlement'
}

function canReanchorKind(kind: LineageNodeKind): kind is LineageAnchorType {
  return kind !== 'collapsed_group'
}

export function TradeLineageCanvas({
  anchorType,
  anchorId,
  initialTitle,
}: {
  anchorType: LineageAnchorType
  anchorId: string
  initialTitle?: string
}) {
  const [anchorStack, setAnchorStack] = useState<LineageAnchorTarget[]>([
    { anchorType, anchorId, title: initialTitle },
  ])
  const currentAnchor = anchorStack[anchorStack.length - 1] ?? { anchorType, anchorId, title: initialTitle }

  useEffect(() => {
    setAnchorStack([{ anchorType, anchorId, title: initialTitle }])
  }, [anchorType, anchorId, initialTitle])

  const [graph, setGraph] = useState<TradeLineageGraphDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [kindFilter, setKindFilter] = useState<KindFilter>('all')
  const [expandingGroupKey, setExpandingGroupKey] = useState<string | null>(null)

  const fetchGraph = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true)
      setLoadError('')
      try {
        const data = await richerLineageApi.getLineage(
          { anchorType: currentAnchor.anchorType, anchorId: currentAnchor.anchorId },
          signal,
        )
        if (signal?.aborted) return
        setGraph(data)
        setSelectedNodeId(data.anchor.nodeId)
      } catch (err) {
        if (signal?.aborted) return
        setLoadError(errorMessage(err, '加载单据全链路失败'))
      } finally {
        if (!signal?.aborted) setLoading(false)
      }
    },
    [currentAnchor.anchorId, currentAnchor.anchorType],
  )

  useEffect(() => {
    const controller = new AbortController()
    void fetchGraph(controller.signal)
    return () => controller.abort()
  }, [fetchGraph])

  const handleExpandGroup = async (collapsedNode: LineageNodeDto) => {
    const info = collapsedNode.collapsed
    if (!info || !graph) return
    setExpandingGroupKey(info.groupKey)
    try {
      const page = await richerLineageApi.expandLineageGroup({
        anchorType: currentAnchor.anchorType,
        anchorId: currentAnchor.anchorId,
        groupKey: info.groupKey,
        offset: info.shownCount,
        limit: 20,
      })
      setGraph((prev) => {
        if (!prev) return prev
        const existingNodeIds = new Set(prev.nodes.map((n) => n.id))
        const addedNodes = page.nodes.filter((n) => !existingNodeIds.has(n.id))
        const nextShown = info.shownCount + addedNodes.length
        const nextRemaining = page.remainingCount

        const updatedNodes = prev.nodes
          .map((n) => {
            if (n.id !== collapsedNode.id) return n
            if (nextRemaining <= 0) return null
            return {
              ...n,
              code: `其余 ${nextRemaining} 笔`,
              subtitle: `已展示前 ${nextShown} 笔，共 ${page.totalCount} 笔`,
              statusLabel: `可展开 +${nextRemaining}`,
              collapsed: {
                ...info,
                shownCount: nextShown,
                remainingCount: nextRemaining,
              },
            }
          })
          .filter((n): n is LineageNodeDto => Boolean(n))

        const mergedNodes = [...updatedNodes, ...addedNodes]
        const mergedIds = new Set(mergedNodes.map((n) => n.id))
        const existingEdgeIds = new Set(prev.edges.map((e) => e.id))
        const addedEdges = page.edges.filter(
          (e) => !existingEdgeIds.has(e.id) && mergedIds.has(e.source) && mergedIds.has(e.target),
        )
        const keptEdges = prev.edges.filter((e) => mergedIds.has(e.source) && mergedIds.has(e.target))

        return {
          ...prev,
          nodes: mergedNodes,
          edges: [...keptEdges, ...addedEdges],
          summary: {
            ...prev.summary,
            returnedNodes: mergedNodes.length,
            collapsedNodeCount: Math.max(0, prev.summary.collapsedNodeCount - addedNodes.length),
          },
        }
      })
    } catch (err) {
      setLoadError(errorMessage(err, '展开折叠单据失败'))
    } finally {
      setExpandingGroupKey(null)
    }
  }

  const nodeById = useMemo(() => {
    const map = new Map<string, LineageNodeDto>()
    for (const n of graph?.nodes ?? []) map.set(n.id, n)
    return map
  }, [graph])

  const filteredNodes = useMemo(() => {
    const list = graph?.nodes ?? []
    if (kindFilter === 'all') return list
    return list.filter((n) => {
      if (n.isAnchor) return true
      if (kindFilter === 'contract') return n.kind === 'deal' || n.kind === 'contract' || n.collapsed?.collapsedKind === 'contract'
      if (kindFilter === 'fulfillment') return n.kind === 'execution' || n.kind === 'business_cost' || n.collapsed?.collapsedKind === 'execution' || n.collapsed?.collapsedKind === 'business_cost'
      return n.kind === 'statement' || n.kind === 'invoice' || n.kind === 'payment' || n.kind === 'contract_amount_item' || n.collapsed?.collapsedKind === 'invoice' || n.collapsed?.collapsedKind === 'statement' || n.collapsed?.collapsedKind === 'payment'
    })
  }, [graph, kindFilter])

  const nodesByLane = useMemo(() => {
    const map: Record<LineageLane, LineageNodeDto[]> = { folio: [], pacta: [], richer: [] }
    for (const n of filteredNodes) {
      map[n.lane].push(n)
    }
    return map
  }, [filteredNodes])

  const selectedNode = (selectedNodeId ? nodeById.get(selectedNodeId) : null) ?? (graph ? nodeById.get(graph.anchor.nodeId) ?? graph.nodes[0] ?? null : null)

  const relatedEdges = useMemo(() => {
    if (!selectedNode || !graph) return { incoming: [] as LineageEdgeDto[], outgoing: [] as LineageEdgeDto[], locks: [] as LineageEdgeDto[] }
    const incoming: LineageEdgeDto[] = []
    const outgoing: LineageEdgeDto[] = []
    const locks: LineageEdgeDto[] = []
    for (const e of graph.edges) {
      if (e.style === 'lock' && (e.source === selectedNode.id || e.target === selectedNode.id)) {
        locks.push(e)
      } else if (e.target === selectedNode.id) {
        incoming.push(e)
      } else if (e.source === selectedNode.id) {
        outgoing.push(e)
      }
    }
    return { incoming, outgoing, locks }
  }, [graph, selectedNode])

  if (loading && !graph) {
    return <LoadingState variant="block" message="正在穿透聚合单据全链路…" />
  }

  if (loadError && !graph) {
    return (
      <ErrorState
        title="单据全链路加载失败"
        message={loadError}
        action={<Button onClick={() => void fetchGraph()}>重试</Button>}
      />
    )
  }

  if (!graph) {
    return <EmptyState title="暂无链路数据" message="未找到可展示的上下游关联单据。" />
  }

  const rev = formatBuckets(graph.summary.revenueByCurrency)
  const cost = formatBuckets(graph.summary.purchaseCostByCurrency)
  const bizCost = formatBuckets(graph.summary.businessCostByCurrency)
  const margin = formatBuckets(graph.summary.grossMarginByCurrency)
  const estMargin = formatBuckets(graph.summary.profitLayers?.estimated.grossMarginByCurrency ?? [])
  const verMargin = formatBuckets(graph.summary.profitLayers?.verified.grossMarginByCurrency ?? [])
  const invoiced = formatBuckets(graph.summary.invoicedByCurrency)
  const settled = formatBuckets(graph.summary.settledByCurrency)

  return (
    <div className="richer-lineage" data-testid="richer-trade-lineage">
      <div className="richer-lineage__header">
        <div className="richer-lineage__breadcrumbs">
          {anchorStack.length > 1 ? (
            <Button
              variant="secondary"
              icon={<ArrowLeft size={14} />}
              onClick={() => setAnchorStack((prev) => prev.slice(0, -1))}
            >
              返回上一锚点
            </Button>
          ) : null}
          <span>
            当前锚点：<strong>{graph.anchor.code}</strong> · {graph.anchor.title}
          </span>
          <StatusBadge indicator="icon" tone={graph.scopeMode === 'global' ? 'ok' : 'info'}>
            {graph.scopeMode === 'global' ? '全局财务视野' : '汇报树权限视野'}
          </StatusBadge>
          {graph.summary.isMultiCurrency ? (
            <span className="richer-lineage__currency-pill">
              <Globe size={11} aria-hidden="true" /> 多币种分列 ({graph.summary.currencies.join(' / ')})
            </span>
          ) : null}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <SegmentedControl
            ariaLabel="链路层级筛选"
            options={[...KIND_FILTER_OPTIONS]}
            value={kindFilter}
            onChange={setKindFilter}
          />
          <Button
            variant="secondary"
            icon={<RefreshCw size={14} />}
            loading={loading}
            onClick={() => void fetchGraph()}
          >
            刷新
          </Button>
        </div>
      </div>

      <div className="richer-lineage__summary-strip" aria-label="全链路分币种金额概览">
        <div className="richer-lineage__summary-cell">
          <span className="richer-lineage__summary-label">关联单据</span>
          <span className="richer-lineage__summary-value">
            {graph.summary.totalDiscoveredNodes} 节点
            {graph.summary.collapsedNodeCount > 0 ? `（折叠 ${graph.summary.collapsedNodeCount}）` : ''}
          </span>
        </div>
        <div className="richer-lineage__summary-cell">
          <span className="richer-lineage__summary-label">确认销售收入</span>
          <span className="richer-lineage__summary-value">{rev.text}</span>
        </div>
        <div className="richer-lineage__summary-cell">
          <span className="richer-lineage__summary-label">采购成本</span>
          <span className="richer-lineage__summary-value">{cost.text}</span>
        </div>
        <div className="richer-lineage__summary-cell">
          <span className="richer-lineage__summary-label">业务费用（防双计）</span>
          <span className="richer-lineage__summary-value">{bizCost.text}</span>
        </div>
        <div className="richer-lineage__summary-cell">
          <span className="richer-lineage__summary-label">三层毛利（预计 / 履约 / 核定实绩）</span>
          <span
            className={`richer-lineage__summary-value ${
              margin.hasNegative
                ? 'richer-lineage__summary-value--negative'
                : !margin.hasMissing && margin.text !== MISSING_VALUE
                  ? 'richer-lineage__summary-value--positive'
                  : ''
            }`}
          >
            {estMargin.text} / {margin.text} / {verMargin.text}
          </span>
        </div>
        <div className="richer-lineage__summary-cell">
          <span className="richer-lineage__summary-label">已入账发票 / 已核销</span>
          <span className="richer-lineage__summary-value">
            {invoiced.text} / {settled.text}
          </span>
        </div>
      </div>

      {graph.hasMaskedNodes ? (
        <div className="richer-lineage__notice" role="status">
          <ShieldAlert size={15} aria-hidden="true" />
          <span>
            当前链路包含 {graph.summary.maskedNodeCount} 处超出汇报树范围的跨归组关联单据，后端已在 DTO 层自动执行单号与金额局部遮罩。
          </span>
        </div>
      ) : null}

      {graph.summary.hasMissingValuation ? (
        <div className="richer-lineage__notice" role="status">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>
            部分履约单据缺失报价、利润快照或异币锁汇汇率，相关毛利严格显示为「{MISSING_VALUE}」且不按 0 补齐。
          </span>
        </div>
      ) : null}

      {graph.summary.truncated && graph.summary.truncationReason ? (
        <div className="richer-lineage__notice" role="status">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{graph.summary.truncationReason}</span>
        </div>
      ) : null}

      <div className="richer-lineage__workspace">
        <div className="richer-lineage__canvas" data-surface-layer="2" aria-label="业财三泳道关系画布">
          {LANE_META.map((lane) => {
            const laneNodes = nodesByLane[lane.key]
            if (!laneNodes.length) return null
            return (
              <section key={lane.key} className="richer-lineage__lane" aria-label={lane.title}>
                <div className="richer-lineage__lane-header">
                  <span>{lane.title}</span>
                  <span>{lane.hint}（{laneNodes.length}）</span>
                </div>
                <div className="richer-lineage__lane-grid">
                  {laneNodes.map((node) => {
                    const isSelected = selectedNode?.id === node.id
                    const waterlineWidth = node.waterline?.percent != null ? `${Math.min(100, Math.max(0, node.waterline.percent))}%` : '0%'
                    return (
                      <button
                        key={node.id}
                        type="button"
                        className={[
                          'richer-lineage__node',
                          nodeDimensionClass(node),
                          isSelected ? 'richer-lineage__node--selected' : '',
                          node.isAnchor ? 'richer-lineage__node--anchor' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        onClick={() => setSelectedNodeId(node.id)}
                      >
                        <div className="richer-lineage__node-top">
                          <span className="richer-lineage__node-code" title={node.code}>
                            <NodeKindIcon kind={node.kind} masked={node.masked} />
                            <span>{node.code}</span>
                          </span>
                          <StatusBadge indicator="icon" tone={toBadgeTone(node.statusTone)}>
                            {node.statusLabel}
                          </StatusBadge>
                        </div>

                        <div className="richer-lineage__node-title">{node.title}</div>
                        {node.subtitle ? <div className="richer-lineage__node-sub">{node.subtitle}</div> : null}

                        {node.waterline ? (
                          <div className="richer-lineage__waterline">
                            <div className="richer-lineage__waterline-track">
                              <div
                                className={`richer-lineage__waterline-fill ${node.waterline.overDispatched ? 'richer-lineage__waterline-fill--over' : ''}`}
                                style={{ width: waterlineWidth }}
                              />
                            </div>
                            <div className="richer-lineage__waterline-meta">
                              <span>{node.waterline.label}</span>
                              <span>
                                {node.waterline.filled ?? MISSING_VALUE} / {node.waterline.total ?? MISSING_VALUE} {node.waterline.unit}
                              </span>
                            </div>
                          </div>
                        ) : null}

                        {node.amounts.length > 0 ? (
                          <div className="richer-lineage__node-amounts">
                            {node.amounts.slice(0, 3).map((item, idx) => (
                              <div key={`${item.label}-${idx}`} className="richer-lineage__money-row">
                                <span className="richer-lineage__money-label">{item.label}</span>
                                <span
                                  className={`richer-lineage__money-val ${
                                    item.emphasis === 'positive'
                                      ? 'richer-lineage__money-val--positive'
                                      : item.emphasis === 'negative'
                                        ? 'richer-lineage__money-val--negative'
                                        : ''
                                  }`}
                                >
                                  {formatMoneyItem(item.amount, item.currency)}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : null}

                        {node.locks.length > 0 || node.isForeignCurrency || node.partiallyMasked ? (
                          <div className="richer-lineage__tags">
                            {node.locks.map((lk) => (
                              <span key={lk.code} className="richer-lineage__lock-pill">
                                <Lock size={11} aria-hidden="true" /> {lk.label}
                              </span>
                            ))}
                            {node.isForeignCurrency && node.currency ? (
                              <span className="richer-lineage__currency-pill">
                                <Globe size={11} aria-hidden="true" /> {node.currency}
                              </span>
                            ) : null}
                            {node.partiallyMasked ? (
                              <span className="richer-lineage__lock-pill">
                                <ShieldAlert size={11} aria-hidden="true" /> 局部遮罩
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </button>
                    )
                  })}
                </div>
              </section>
            )
          })}
        </div>

        <aside className="richer-lineage__inspector" aria-label="选中单据穿透拆解台">
          {selectedNode ? (
            <>
              <div className="richer-lineage__inspector-section">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <h4 className="richer-lineage__inspector-title">
                    {selectedNode.code} · {selectedNode.title}
                  </h4>
                  <StatusBadge indicator="icon" tone={toBadgeTone(selectedNode.statusTone)}>
                    {selectedNode.statusLabel}
                  </StatusBadge>
                </div>

                {selectedNode.collapsed ? (
                  <Button
                    variant="primary"
                    loading={expandingGroupKey === selectedNode.collapsed.groupKey}
                    onClick={() => void handleExpandGroup(selectedNode)}
                  >
                    展开下 {Math.min(20, selectedNode.collapsed.remainingCount)} 笔同构单据（剩余 {selectedNode.collapsed.remainingCount} 笔）
                  </Button>
                ) : !selectedNode.masked && selectedNode.entityId && !selectedNode.isAnchor && canReanchorKind(selectedNode.kind) ? (
                  <div>
                    <TextAction
                      onClick={() => {
                        setAnchorStack((prev) => [
                          ...prev,
                          {
                            anchorType: selectedNode.kind as LineageAnchorType,
                            anchorId: selectedNode.entityId!,
                            title: selectedNode.code,
                          },
                        ])
                      }}
                    >
                      以此单为新锚点穿透展开全链路
                    </TextAction>
                  </div>
                ) : null}

                {selectedNode.locks.length > 0 ? (
                  <div className="richer-lineage__tags">
                    {selectedNode.locks.map((lk) => (
                      <span key={lk.code} className="richer-lineage__lock-pill">
                        <Lock size={11} aria-hidden="true" /> {lk.label}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>

              {selectedNode.amounts.length > 0 ? (
                <div className="richer-lineage__inspector-section">
                  <h4 className="richer-lineage__inspector-title">金额与口径拆解</h4>
                  <div className="richer-lineage__kv-grid">
                    {selectedNode.amounts.map((item, idx) => (
                      <div key={`${item.label}-${idx}`} className="richer-lineage__kv-row">
                        <span className="richer-lineage__kv-key">
                          {item.label}
                          {item.missingReason ? `（${item.missingReason}）` : ''}
                        </span>
                        <span className="richer-lineage__kv-val">{formatMoneyItem(item.amount, item.currency)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="richer-lineage__inspector-section">
                <h4 className="richer-lineage__inspector-title">单据要素</h4>
                <div className="richer-lineage__kv-grid">
                  {selectedNode.ownEntityName ? (
                    <div className="richer-lineage__kv-row">
                      <span className="richer-lineage__kv-key">我方主体</span>
                      <span className="richer-lineage__kv-val">{selectedNode.ownEntityName}</span>
                    </div>
                  ) : null}
                  {selectedNode.counterpartyName ? (
                    <div className="richer-lineage__kv-row">
                      <span className="richer-lineage__kv-key">往来主体</span>
                      <span className="richer-lineage__kv-val">{selectedNode.counterpartyName}</span>
                    </div>
                  ) : null}
                  {selectedNode.details.map((d, idx) => (
                    <div key={`${d.label}-${idx}`} className="richer-lineage__kv-row">
                      <span className="richer-lineage__kv-key">{d.label}</span>
                      <span className="richer-lineage__kv-val">{d.value || MISSING_VALUE}</span>
                    </div>
                  ))}
                </div>
              </div>

              {relatedEdges.locks.length > 0 ? (
                <div className="richer-lineage__inspector-section">
                  <h4 className="richer-lineage__inspector-title">财务反向锁账约束（{relatedEdges.locks.length}）</h4>
                  <div className="richer-lineage__edge-list">
                    {relatedEdges.locks.map((e) => {
                      const peerId = e.source === selectedNode.id ? e.target : e.source
                      const peer = nodeById.get(peerId)
                      return (
                        <div key={e.id} className="richer-lineage__edge-item richer-lineage__edge-item--lock">
                          <button type="button" className="richer-lineage__edge-btn" onClick={() => setSelectedNodeId(peerId)}>
                            <Lock size={11} aria-hidden="true" /> {peer ? `${peer.code} · ${peer.title}` : peerId}
                          </button>
                          <span className="richer-lineage__edge-meta">{e.label ?? '已锁账'}</span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              ) : null}

              <div className="richer-lineage__inspector-section">
                <h4 className="richer-lineage__inspector-title">
                  上下游关系（上游 {relatedEdges.incoming.length} / 下游 {relatedEdges.outgoing.length}）
                </h4>
                {relatedEdges.incoming.length === 0 && relatedEdges.outgoing.length === 0 ? (
                  <span className="richer-lineage__node-sub">当前视图下无其他直连关系</span>
                ) : (
                  <div className="richer-lineage__edge-list">
                    {relatedEdges.incoming.map((e) => {
                      const peer = nodeById.get(e.source)
                      return (
                        <div key={e.id} className="richer-lineage__edge-item">
                          <button type="button" className="richer-lineage__edge-btn" onClick={() => setSelectedNodeId(e.source)}>
                            ← {peer ? `${peer.code} · ${peer.title}` : e.source}
                          </button>
                          <span className="richer-lineage__edge-meta">{e.label ?? MISSING_VALUE}</span>
                        </div>
                      )
                    })}
                    {relatedEdges.outgoing.map((e) => {
                      const peer = nodeById.get(e.target)
                      return (
                        <div key={e.id} className="richer-lineage__edge-item">
                          <button type="button" className="richer-lineage__edge-btn" onClick={() => setSelectedNodeId(e.target)}>
                            → {peer ? `${peer.code} · ${peer.title}` : e.target}
                          </button>
                          <span className="richer-lineage__edge-meta">{e.label ?? MISSING_VALUE}</span>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            </>
          ) : (
            <EmptyState title="未选择节点" message="点击左侧任一单据卡片查看金额拆解与上下游关系。" />
          )}
        </aside>
      </div>
    </div>
  )
}
