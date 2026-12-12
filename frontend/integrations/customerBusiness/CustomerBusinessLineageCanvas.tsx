import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  ChevronDown,
  ChevronUp,
  Crosshair,
  GitBranch,
  Layers,
  Package,
  ReceiptText,
  Truck,
  Warehouse,
} from 'lucide-react'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import {
  MISSING_VALUE,
  formatDate,
  formatMoney,
  formatPercent,
  formatQuantity,
} from '@trada/ui/format'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import type {
  CustomerBusinessApiClient,
  CustomerBusinessLineagePayload,
  LineageAnchorKind,
  LineageCostBrief,
  LineageDownstreamSaleNode,
  LineageEdge,
  LineageEvidenceKind,
  LineageFulfillmentBatchNode,
  LineageSubBusinessNode,
  LineageUpstreamPurchaseNode,
} from './types'
import './styles.css'

export interface CustomerBusinessLineageAnchor {
  anchorKind: LineageAnchorKind
  anchorId: string
  label: string
  customerKey?: string
}

export type LineageViewMode = 'focus' | 'all'

export interface CustomerBusinessLineageCanvasProps {
  api: CustomerBusinessApiClient
  anchor: CustomerBusinessLineageAnchor | null
  onSwitchAnchor: (next: CustomerBusinessLineageAnchor) => void
  /** Default ring expansion mode when uncontrolled ('focus' for modal, 'all' for standalone board) */
  defaultViewMode?: LineageViewMode
  /** Optional controlled view mode */
  viewMode?: LineageViewMode
  onViewModeChange?: (mode: LineageViewMode) => void
  /** Optional callback invoked whenever a lineage payload finishes loading */
  onPayloadLoaded?: (payload: CustomerBusinessLineagePayload) => void
  /** Visual container mode: 'modal' caps scroll height, 'board' expands across the workspace */
  variant?: 'modal' | 'board'
  /** Hide the built-in focus/all SegmentedControl when rendered externally (e.g. Board top bar) */
  hideModeToggle?: boolean
  /** Keep-alive visibility flag so SVG edges re-measure when tab becomes visible again */
  active?: boolean
  emptyTitle?: string
  emptyMessage?: string
}

interface RingVisibility {
  upstream: boolean
  hub: boolean
  downstream: boolean
  attribution: boolean
}

interface ComputedSvgEdge {
  id: string
  kind: LineageEdge['kind']
  d: string
  label: string | null
  labelX: number
  labelY: number
}

const EVIDENCE_META: Record<LineageEvidenceKind, { label: string; toneClass: string }> = {
  fulfilled: { label: '已履约', toneClass: 'cbp-micro-tag--ok' },
  supply_link: { label: '预占配货', toneClass: 'cbp-micro-tag--warning' },
  contract_link: { label: '合同关联', toneClass: 'cbp-micro-tag--brand' },
  same_deal: { label: '同子业务配套', toneClass: '' },
}

const BORNE_BY_LABELS: Record<'company' | 'supplier' | 'customer', string> = {
  company: '我方',
  supplier: '供应商',
  customer: '客户',
}

const COST_TYPE_LABELS: Record<string, string> = {
  freight: '运费',
  warehousing: '仓储费',
  handling: '装卸/操作费',
  customs: '报关/清关费',
  inspection: '检验检疫费',
  insurance: '保险费',
  commission: '佣金/代理费',
  sample: '样品费',
  other: '其他费用',
}

const FULFILLMENT_STATUS_LABELS: Record<string, string> = {
  draft: '草稿',
  ordered: '待提货',
  dispatched: '已排车',
  partially_received: '部分实收',
  received: '已实收',
  completed: '已完成',
  rejected: '已拒收',
  cancelled: '已取消',
}

function initialRingsForPayload(payload: CustomerBusinessLineagePayload): RingVisibility {
  if (payload.anchor.anchorKind === 'deal') {
    return { upstream: false, hub: false, downstream: true, attribution: true }
  }
  if (payload.anchor.anchorKind === 'batch') {
    return { upstream: true, hub: true, downstream: true, attribution: false }
  }
  if (payload.anchor.contractKind === 'purchase') {
    return { upstream: true, hub: true, downstream: false, attribution: false }
  }
  return { upstream: false, hub: true, downstream: true, attribution: false }
}

const ALL_RINGS_VISIBLE: RingVisibility = {
  upstream: true,
  hub: true,
  downstream: true,
  attribution: true,
}

export function CustomerBusinessLineageCanvas({
  api,
  anchor,
  onSwitchAnchor,
  defaultViewMode = 'focus',
  viewMode: controlledViewMode,
  onViewModeChange,
  onPayloadLoaded,
  variant = 'modal',
  hideModeToggle = false,
  active = true,
  emptyTitle = '暂无链路数据',
  emptyMessage = '未能找到该单据的上下游关联记录。',
}: CustomerBusinessLineageCanvasProps) {
  const [payload, setPayload] = useState<CustomerBusinessLineagePayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [batchLimit, setBatchLimit] = useState(5)

  const [internalViewMode, setInternalViewMode] = useState<LineageViewMode>(defaultViewMode)
  const effectiveViewMode: LineageViewMode = controlledViewMode ?? internalViewMode
  const viewModeRef = useRef<LineageViewMode>(effectiveViewMode)
  useEffect(() => {
    viewModeRef.current = effectiveViewMode
  }, [effectiveViewMode])

  const [rings, setRings] = useState<RingVisibility>(() =>
    defaultViewMode === 'all'
      ? ALL_RINGS_VISIBLE
      : { upstream: false, hub: true, downstream: true, attribution: false },
  )
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({})
  const [showHubCosts, setShowHubCosts] = useState(false)

  const canvasRef = useRef<HTMLDivElement | null>(null)
  const nodeElsRef = useRef<Map<string, HTMLElement>>(new Map())
  const [svgSize, setSvgSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 })
  const [computedEdges, setComputedEdges] = useState<ComputedSvgEdge[]>([])

  const setNodeRef = useCallback((nodeId: string) => {
    return (el: HTMLElement | null) => {
      if (el) nodeElsRef.current.set(nodeId, el)
      else nodeElsRef.current.delete(nodeId)
    }
  }, [])

  const anchorKey = anchor ? `${anchor.anchorKind}:${anchor.anchorId}:${anchor.customerKey ?? ''}` : ''

  // Sync ring visibility when controlled viewMode changes externally
  useEffect(() => {
    if (controlledViewMode === undefined) return
    if (controlledViewMode === 'all') {
      setRings(ALL_RINGS_VISIBLE)
    } else if (payload) {
      setRings(initialRingsForPayload(payload))
    }
  }, [controlledViewMode, payload])

  // Reset pagination & expansions when anchor changes
  useEffect(() => {
    if (!anchorKey) {
      setPayload(null)
      setError(null)
      return
    }
    setBatchLimit(5)
    setExpandedCards({})
    setShowHubCosts(false)
  }, [anchorKey])

  // Fetch lineage payload
  useEffect(() => {
    if (!anchor) return
    if (!api.fetchLineage) {
      setError('当前工作台尚未接入上下游链路查询接口')
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)

    api
      .fetchLineage({
        anchorKind: anchor.anchorKind,
        anchorId: anchor.anchorId,
        customerKey: anchor.customerKey,
        batchLimit,
      })
      .then((res) => {
        if (cancelled) return
        setPayload(res)
        onPayloadLoaded?.(res)
        if (batchLimit === 5) {
          setRings(
            viewModeRef.current === 'all'
              ? ALL_RINGS_VISIBLE
              : initialRingsForPayload(res),
          )
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : '加载上下游拆分与归属链路失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [api, anchor, batchLimit, onPayloadLoaded])

  const updateViewMode = useCallback(
    (next: LineageViewMode) => {
      if (controlledViewMode === undefined) {
        setInternalViewMode(next)
      }
      onViewModeChange?.(next)
    },
    [controlledViewMode, onViewModeChange],
  )

  const handleModeChange = useCallback(
    (next: LineageViewMode) => {
      updateViewMode(next)
      if (next === 'all') {
        setRings(ALL_RINGS_VISIBLE)
      } else if (payload) {
        setRings(initialRingsForPayload(payload))
      }
    },
    [payload, updateViewMode],
  )

  const toggleRing = useCallback(
    (key: keyof RingVisibility, nextVal?: boolean) => {
      setRings((prev) => {
        const updated = { ...prev, [key]: nextVal ?? !prev[key] }
        const allOpen = updated.upstream && updated.hub && updated.downstream && updated.attribution
        updateViewMode(allOpen ? 'all' : 'focus')
        return updated
      })
    },
    [updateViewMode],
  )

  const toggleCardSection = useCallback((sectionKey: string) => {
    setExpandedCards((prev) => ({ ...prev, [sectionKey]: !prev[sectionKey] }))
  }, [])

  // Measure node positions & compute non-overlapping SVG edges + anti-collision edge pills
  const recomputeEdges = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas || !payload || !active) {
      if (!payload) setComputedEdges([])
      return
    }
    const canvasRect = canvas.getBoundingClientRect()
    if (canvasRect.width === 0 || canvasRect.height === 0) return

    const width = Math.max(canvas.scrollWidth, Math.round(canvasRect.width))
    const height = Math.max(canvas.scrollHeight, Math.round(canvasRect.height))
    setSvgSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }))

    interface RawEdgeGeom {
      id: string
      kind: LineageEdge['kind']
      d: string
      label: string | null
      gapBucket: number
      midX: number
      midY: number
    }

    const rawGeoms: RawEdgeGeom[] = []

    for (const edge of payload.edges) {
      const fromEl = nodeElsRef.current.get(edge.fromNodeId)
      const toEl = nodeElsRef.current.get(edge.toNodeId)
      if (!fromEl || !toEl) continue

      const fromRect = fromEl.getBoundingClientRect()
      const toRect = toEl.getBoundingClientRect()
      if (fromRect.width === 0 || toRect.width === 0) continue

      const x1 = fromRect.right - canvasRect.left + canvas.scrollLeft
      const y1 = fromRect.top - canvasRect.top + canvas.scrollTop + fromRect.height / 2
      const x2 = toRect.left - canvasRect.left + canvas.scrollLeft
      const y2 = toRect.top - canvasRect.top + canvas.scrollTop + toRect.height / 2

      // Skip horizontal connectors when responsive CSS stacks columns vertically
      if (x2 <= x1 + 12) continue

      const span = x2 - x1
      const cOffset = Math.max(18, span * 0.45)
      const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + cOffset).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - cOffset).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`
      const midX = (x1 + x2) / 2
      const midY = (y1 + y2) / 2
      const gapBucket = Math.round(midX / 60)

      rawGeoms.push({
        id: edge.id,
        kind: edge.kind,
        d,
        label: edge.label,
        gapBucket,
        midX,
        midY,
      })
    }

    // Vertical anti-collision pass per column gap so edge pills NEVER overlap or clip
    const MIN_LABEL_GAP = 24
    const TOP_PAD = 16
    const BOTTOM_PAD = 16
    const buckets = new Map<number, RawEdgeGeom[]>()
    for (const g of rawGeoms) {
      if (!g.label) continue
      const list = buckets.get(g.gapBucket) ?? []
      list.push(g)
      buckets.set(g.gapBucket, list)
    }

    const adjustedY = new Map<string, number>()
    for (const list of buckets.values()) {
      list.sort((a, b) => a.midY - b.midY)
      let prevY = -Infinity
      for (const item of list) {
        const clamped = Math.max(TOP_PAD, Math.min(Math.max(TOP_PAD, height - BOTTOM_PAD), item.midY))
        const nextY = prevY === -Infinity ? clamped : Math.max(clamped, prevY + MIN_LABEL_GAP)
        adjustedY.set(item.id, nextY)
        prevY = nextY
      }
      // Pull back upward if last pill exceeds canvas bottom while preserving min spacing
      const maxAllowed = Math.max(TOP_PAD, height - BOTTOM_PAD)
      if (list.length > 0) {
        const last = list[list.length - 1]!
        const lastY = adjustedY.get(last.id) ?? last.midY
        if (lastY > maxAllowed) {
          let cursor = maxAllowed
          for (let i = list.length - 1; i >= 0; i -= 1) {
            const item = list[i]!
            const cur = adjustedY.get(item.id) ?? item.midY
            const pulled = Math.min(cur, cursor)
            adjustedY.set(item.id, Math.max(TOP_PAD, pulled))
            cursor = pulled - MIN_LABEL_GAP
          }
        }
      }
    }

    setComputedEdges(
      rawGeoms.map((g) => ({
        id: g.id,
        kind: g.kind,
        d: g.d,
        label: g.label,
        labelX: g.midX,
        labelY: adjustedY.get(g.id) ?? g.midY,
      })),
    )
  }, [payload, active])

  useLayoutEffect(() => {
    if (!anchor || !payload || !active) return
    const raf = requestAnimationFrame(recomputeEdges)
    return () => cancelAnimationFrame(raf)
  }, [anchor, payload, active, rings, expandedCards, showHubCosts, recomputeEdges])

  useEffect(() => {
    if (!anchor || !active) return
    const canvas = canvasRef.current
    if (!canvas || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      requestAnimationFrame(recomputeEdges)
    })
    ro.observe(canvas)
    window.addEventListener('resize', recomputeEdges)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', recomputeEdges)
    }
  }, [anchor, active, recomputeEdges])

  const hubItemCount = useMemo(() => {
    if (!payload) return 0
    return (
      payload.fulfillmentHub.batches.length +
      payload.fulfillmentHub.supplyPlans.length +
      payload.fulfillmentHub.contractLinkBridges.length
    )
  }, [payload])

  const switchToContract = useCallback(
    (folioContractId: string, label: string) => {
      onSwitchAnchor({
        anchorKind: 'contract',
        anchorId: folioContractId,
        label,
        customerKey: payload?.anchor.customerKey ?? anchor?.customerKey,
      })
    },
    [onSwitchAnchor, payload, anchor],
  )

  const switchToDeal = useCallback(
    (subBusinessId: string, label: string) => {
      onSwitchAnchor({
        anchorKind: 'deal',
        anchorId: subBusinessId,
        label,
        customerKey: payload?.anchor.customerKey ?? anchor?.customerKey,
      })
    },
    [onSwitchAnchor, payload, anchor],
  )

  const switchToBatch = useCallback(
    (dispatchBatchId: string, label: string) => {
      onSwitchAnchor({
        anchorKind: 'batch',
        anchorId: dispatchBatchId,
        label,
        customerKey: payload?.anchor.customerKey ?? anchor?.customerKey,
      })
    },
    [onSwitchAnchor, payload, anchor],
  )

  const renderUpstreamCard = (node: LineageUpstreamPurchaseNode) => {
    const ev = EVIDENCE_META[node.evidenceKind]
    const addKey = `up-add:${node.nodeId}`
    const destKey = `up-dest:${node.nodeId}`
    const addOpen = Boolean(expandedCards[addKey])
    const destOpen = Boolean(expandedCards[destKey])
    const totalDestCount = node.otherDestinations.length + node.outOfScopeDestinationCount

    return (
      <article
        key={node.nodeId}
        ref={setNodeRef(node.nodeId)}
        data-testid={`cbp-lineage-node-${node.nodeId}`}
        className={[
          'cbp-ln-card',
          node.isAnchor ? 'cbp-ln-card--anchor' : '',
          node.kind === 'warehouse_pool' ? 'cbp-ln-card--warehouse' : '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <div className="cbp-ln-card__head">
          <div className="cbp-ln-card__title-group">
            {node.kind === 'warehouse_pool' ? (
              <Warehouse size={14} className="cbp-ln-card__icon" aria-hidden="true" />
            ) : (
              <Package size={14} className="cbp-ln-card__icon" aria-hidden="true" />
            )}
            <span className="cbp-ln-card__code">{node.code}</span>
          </div>
          <div className="cbp-ln-card__badges">
            {node.isAnchor ? <span className="cbp-micro-tag cbp-micro-tag--brand">当前锚点</span> : null}
            <span className={`cbp-micro-tag ${ev.toneClass}`}>{ev.label}</span>
          </div>
        </div>

        <div className="cbp-ln-card__title" title={node.title}>
          {node.title}
        </div>

        {node.supplierNames.length > 0 ? (
          <div className="cbp-ln-card__meta">供应商：{node.supplierNames.join('、')}</div>
        ) : null}

        {node.kind === 'purchase_contract' ? (
          <div className="cbp-ln-kv-grid">
            <div className="cbp-ln-kv">
              <span>签约量</span>
              <strong className="cbp-num">
                {node.agreedTon !== null
                  ? formatQuantity(node.agreedTon, { scale: 3, trimZeros: true, unit: '吨' })
                  : node.agreedQuantity !== null && node.agreedUnit
                    ? formatQuantity(node.agreedQuantity, { scale: 2, trimZeros: true, unit: node.agreedUnit })
                    : MISSING_VALUE}
              </strong>
            </div>
            <div className="cbp-ln-kv">
              <span>合同含税额</span>
              <strong className="cbp-num">
                {node.totalTaxInclusiveAmount !== null && node.currency
                  ? formatMoney(node.totalTaxInclusiveAmount, { currency: node.currency, scale: 2 })
                  : MISSING_VALUE}
              </strong>
            </div>
          </div>
        ) : (
          <div className="cbp-ln-card__meta">无上游采购合同直出 / 仓池调拨来源</div>
        )}

        {(node.linkedFulfilledTon !== null || node.linkedPlannedQty !== null) ? (
          <div className="cbp-ln-card__subline">
            {node.linkedFulfilledTon !== null ? (
              <span>
                本链路已履约 <strong>{formatQuantity(node.linkedFulfilledTon, { scale: 3, trimZeros: true, unit: '吨' })}</strong>
              </span>
            ) : null}
            {node.linkedPlannedQty !== null ? (
              <span>
                计划预占{' '}
                <strong>
                  {formatQuantity(node.linkedPlannedQty, {
                    scale: 2,
                    trimZeros: true,
                    unit: node.linkedPlannedUnit ?? '',
                  })}
                </strong>
              </span>
            ) : null}
          </div>
        ) : null}

        {node.evidenceKind === 'same_deal' ? (
          <div className="cbp-ln-card__note">同子业务配套采购，尚未建立定量预占或同单履约关联</div>
        ) : null}

        <div className="cbp-ln-card__actions">
          {node.relatedAddendums.length > 0 ? (
            <button
              type="button"
              className="cbp-ln-mini-btn"
              onClick={() => toggleCardSection(addKey)}
            >
              {addOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              <span>额度/补充协议 ({node.relatedAddendums.length})</span>
            </button>
          ) : null}
          {totalDestCount > 0 ? (
            <button
              type="button"
              className="cbp-ln-mini-btn"
              data-testid={`cbp-ln-dest-toggle-${node.nodeId}`}
              onClick={() => toggleCardSection(destKey)}
            >
              {destOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              <span>去向拆分 ({totalDestCount})</span>
            </button>
          ) : null}
          {!rings.hub ? (
            <button
              type="button"
              className="cbp-ln-mini-btn cbp-ln-mini-btn--accent"
              onClick={() => toggleRing('hub', true)}
            >
              <span>展开配货与发运</span>
              <ArrowRight size={12} />
            </button>
          ) : null}
          {!node.isAnchor && node.folioContractId ? (
            <button
              type="button"
              className="cbp-ln-mini-btn"
              data-testid={`cbp-ln-reanchor-${node.nodeId}`}
              onClick={() => switchToContract(node.folioContractId!, node.code)}
            >
              <Crosshair size={12} />
              <span>以此合同为起点重查</span>
            </button>
          ) : null}
        </div>

        {addOpen && node.relatedAddendums.length > 0 ? (
          <div className="cbp-ln-subtable">
            <div className="cbp-ln-subtable__head">父子合同与补充协议</div>
            {node.relatedAddendums.map((add) => (
              <div key={add.folioContractId} className="cbp-ln-subtable__row">
                <div>
                  <strong>{add.code}</strong>
                  <span className="cbp-micro-tag" style={{ marginLeft: 4 }}>
                    {add.addendumMode === 'override'
                      ? '覆盖'
                      : add.addendumMode === 'incremental'
                        ? '增量'
                        : add.documentNature}
                  </span>
                </div>
                <div className="cbp-num">
                  {add.agreedTon !== null
                    ? formatQuantity(add.agreedTon, { scale: 3, trimZeros: true, unit: '吨' })
                    : MISSING_VALUE}
                </div>
              </div>
            ))}
          </div>
        ) : null}

        {destOpen && totalDestCount > 0 ? (
          <div className="cbp-ln-subtable" data-testid={`cbp-ln-dest-panel-${node.nodeId}`}>
            <div className="cbp-ln-subtable__head">本采购合同授权范围内去向</div>
            {node.otherDestinations.map((dest) => (
              <div key={dest.folioContractId} className="cbp-ln-subtable__row">
                <div className="cbp-ln-subtable__main">
                  <button
                    type="button"
                    className="cbp-ln-link-btn"
                    onClick={() => switchToContract(dest.folioContractId, dest.code)}
                  >
                    {dest.code}
                  </button>
                  <span className="cbp-muted">{dest.customerName || MISSING_VALUE}</span>
                </div>
                <div className="cbp-num">
                  {dest.fulfilledTon !== null
                    ? `已履约 ${formatQuantity(dest.fulfilledTon, { scale: 3, trimZeros: true, unit: '吨' })}`
                    : dest.plannedQuantity !== null
                      ? `预占 ${formatQuantity(dest.plannedQuantity, { scale: 2, trimZeros: true, unit: dest.plannedUnit ?? '' })}`
                      : '已关联'}
                </div>
              </div>
            ))}
            {node.outOfScopeDestinationCount > 0 ? (
              <div className="cbp-ln-masked-note" data-testid={`cbp-ln-dest-masked-${node.nodeId}`}>
                另有 {node.outOfScopeDestinationCount} 项范围外关联去向（已脱敏，不展示外客户与合同号）
              </div>
            ) : null}
          </div>
        ) : null}
      </article>
    )
  }

  const renderBatchCard = (batch: LineageFulfillmentBatchNode) => {
    const splitKey = `batch-split:${batch.nodeId}`
    const splitOpen = Boolean(expandedCards[splitKey])
    const totalAllocs =
      batch.purchaseAllocations.length +
      batch.saleAllocations.length +
      batch.maskedPurchaseAllocationCount +
      batch.maskedSaleAllocationCount

    return (
      <article
        key={batch.nodeId}
        ref={setNodeRef(batch.nodeId)}
        data-testid={`cbp-lineage-node-${batch.nodeId}`}
        className={['cbp-ln-card', batch.isAnchor ? 'cbp-ln-card--anchor' : ''].filter(Boolean).join(' ')}
      >
        <div className="cbp-ln-card__head">
          <div className="cbp-ln-card__title-group">
            <Truck size={14} className="cbp-ln-card__icon" aria-hidden="true" />
            <span className="cbp-ln-card__code" title={batch.batchCode}>{batch.batchCode}</span>
          </div>
          <div className="cbp-ln-card__badges">
            {batch.isAnchor ? <span className="cbp-micro-tag cbp-micro-tag--brand">当前锚点</span> : null}
            <span className="cbp-micro-tag cbp-micro-tag--ok">
              {FULFILLMENT_STATUS_LABELS[batch.fulfillmentStatus] ?? batch.fulfillmentStatus}
            </span>
          </div>
        </div>

        <div className="cbp-ln-card__meta">
          <span>{batch.productName}</span>
          {batch.dispatchDate ? <span>· {formatDate(batch.dispatchDate, { timeZone: 'Asia/Shanghai' })}</span> : null}
          {batch.vehicleNumber ? <span>· {batch.vehicleNumber}</span> : null}
        </div>

        <div className="cbp-ln-kv-grid">
          <div className="cbp-ln-kv">
            <span>下单 / 实收（吨）</span>
            <strong className="cbp-num">
              {batch.orderedQtyTon !== null
                ? formatQuantity(batch.orderedQtyTon, { scale: 3, trimZeros: true })
                : MISSING_VALUE}{' '}
              /{' '}
              {batch.receivedQtyTon !== null
                ? formatQuantity(batch.receivedQtyTon, { scale: 3, trimZeros: true })
                : MISSING_VALUE}
            </strong>
          </div>
          <div className="cbp-ln-kv">
            <span>采 / 销拆分</span>
            <strong className="cbp-num">
              采 {batch.purchaseAllocations.length + batch.maskedPurchaseAllocationCount} · 销{' '}
              {batch.saleAllocations.length + batch.maskedSaleAllocationCount}
            </strong>
          </div>
        </div>

        {batch.costCount > 0 ? (
          <div className="cbp-ln-card__subline">
            <ReceiptText size={12} aria-hidden="true" />
            <span>
              关联费用 {batch.costCount} 笔
              {batch.costsByCurrency.length > 0
                ? `（${batch.costsByCurrency.map((c) => formatMoney(c.amount, { currency: c.currency, scale: 2 })).join(' / ')}）`
                : ''}
            </span>
          </div>
        ) : null}

        <div className="cbp-ln-card__actions">
          {totalAllocs > 0 || batch.costCount > 0 ? (
            <button
              type="button"
              className="cbp-ln-mini-btn"
              data-testid={`cbp-ln-batch-split-toggle-${batch.nodeId}`}
              onClick={() => toggleCardSection(splitKey)}
            >
              {splitOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              <span>多合同与费用分摊</span>
            </button>
          ) : null}
          {!rings.upstream ? (
            <button
              type="button"
              className="cbp-ln-mini-btn cbp-ln-mini-btn--accent"
              onClick={() => toggleRing('upstream', true)}
            >
              <ArrowLeft size={12} />
              <span>追上游货源</span>
            </button>
          ) : null}
          {!rings.downstream ? (
            <button
              type="button"
              className="cbp-ln-mini-btn cbp-ln-mini-btn--accent"
              onClick={() => toggleRing('downstream', true)}
            >
              <span>展开去向拆分</span>
              <ArrowRight size={12} />
            </button>
          ) : null}
          {!batch.isAnchor && batch.dispatchBatchId ? (
            <button
              type="button"
              className="cbp-ln-mini-btn"
              data-testid={`cbp-ln-reanchor-${batch.nodeId}`}
              onClick={() => switchToBatch(batch.dispatchBatchId!, batch.batchCode)}
            >
              <Crosshair size={12} />
              <span>以此批次为起点重查</span>
            </button>
          ) : null}
        </div>

        {splitOpen ? (
          <div className="cbp-ln-subtable" data-testid={`cbp-ln-batch-split-panel-${batch.nodeId}`}>
            <div className="cbp-ln-subtable__head">采购侧拆分</div>
            {batch.purchaseAllocations.length > 0 ? (
              batch.purchaseAllocations.map((pa) => (
                <div key={pa.allocationId} className="cbp-ln-subtable__row">
                  <div className="cbp-ln-subtable__main">
                    {pa.folioContractId && pa.contractCode ? (
                      <button
                        type="button"
                        className="cbp-ln-link-btn"
                        onClick={() => switchToContract(pa.folioContractId!, pa.contractCode!)}
                      >
                        {pa.contractCode}
                      </button>
                    ) : (
                      <span>{pa.contractCode ?? MISSING_VALUE}</span>
                    )}
                    {pa.tierLabel ? <span className="cbp-micro-tag">{pa.tierLabel}</span> : null}
                  </div>
                  <div className="cbp-num">
                    {pa.receivedQtyTon ?? pa.pickupQtyTon ?? pa.orderedQtyTon !== null
                      ? formatQuantity(pa.receivedQtyTon ?? pa.pickupQtyTon ?? pa.orderedQtyTon!, {
                          scale: 3,
                          trimZeros: true,
                          unit: '吨',
                        })
                      : MISSING_VALUE}
                    {pa.amount && pa.currency
                      ? ` · ${formatMoney(pa.amount, { currency: pa.currency, scale: 2 })}`
                      : ''}
                  </div>
                </div>
              ))
            ) : batch.maskedPurchaseAllocationCount === 0 ? (
              <div className="cbp-ln-subtable__empty">
                {batch.shipFromWarehouseName ? `从仓库备货池出库：${batch.shipFromWarehouseName}` : '无上游采购合同分配'}
              </div>
            ) : null}
            {batch.maskedPurchaseAllocationCount > 0 ? (
              <div className="cbp-ln-masked-note">
                另含 {batch.maskedPurchaseAllocationCount} 条范围外采购分配（已脱敏）
              </div>
            ) : null}

            <div className="cbp-ln-subtable__head" style={{ marginTop: 6 }}>
              销售侧拆分
            </div>
            {batch.saleAllocations.length > 0 ? (
              batch.saleAllocations.map((sa) => (
                <div key={sa.allocationId} className="cbp-ln-subtable__row">
                  <div className="cbp-ln-subtable__main">
                    {sa.folioContractId && sa.contractCode ? (
                      <button
                        type="button"
                        className="cbp-ln-link-btn"
                        onClick={() => switchToContract(sa.folioContractId!, sa.contractCode!)}
                      >
                        {sa.contractCode}
                      </button>
                    ) : (
                      <span>{sa.contractCode ?? MISSING_VALUE}</span>
                    )}
                    {sa.tierLabel ? <span className="cbp-micro-tag">{sa.tierLabel}</span> : null}
                  </div>
                  <div className="cbp-num">
                    {sa.receivedQtyTon ?? sa.pickupQtyTon ?? sa.orderedQtyTon !== null
                      ? formatQuantity(sa.receivedQtyTon ?? sa.pickupQtyTon ?? sa.orderedQtyTon!, {
                          scale: 3,
                          trimZeros: true,
                          unit: '吨',
                        })
                      : MISSING_VALUE}
                    {sa.amount && sa.currency
                      ? ` · ${formatMoney(sa.amount, { currency: sa.currency, scale: 2 })}`
                      : ''}
                  </div>
                </div>
              ))
            ) : batch.maskedSaleAllocationCount === 0 ? (
              <div className="cbp-ln-subtable__empty">无下游销售合同分配</div>
            ) : null}
            {batch.maskedSaleAllocationCount > 0 ? (
              <div className="cbp-ln-masked-note">
                另含 {batch.maskedSaleAllocationCount} 条范围外销售分配（已脱敏）
              </div>
            ) : null}

            {batch.costItems.length > 0 ? (
              <>
                <div className="cbp-ln-subtable__head" style={{ marginTop: 6 }}>
                  本批次关联费用分摊
                </div>
                {batch.costItems.map((ci) => (
                  <div key={ci.id} className="cbp-ln-subtable__row">
                    <div className="cbp-ln-subtable__main">
                      <span>{COST_TYPE_LABELS[ci.costType] ?? ci.costType}</span>
                      <span className="cbp-muted">{ci.code || ci.label}</span>
                    </div>
                    <div className="cbp-num">
                      {ci.scopedAmount !== null
                        ? formatMoney(ci.scopedAmount, { currency: ci.currency, scale: 2 })
                        : MISSING_VALUE}
                    </div>
                  </div>
                ))}
              </>
            ) : null}
          </div>
        ) : null}
      </article>
    )
  }

  const renderSaleCard = (node: LineageDownstreamSaleNode) => {
    const addKey = `sale-add:${node.nodeId}`
    const addOpen = Boolean(expandedCards[addKey])
    const ev = EVIDENCE_META[node.evidenceKind]

    return (
      <article
        key={node.nodeId}
        ref={setNodeRef(node.nodeId)}
        data-testid={`cbp-lineage-node-${node.nodeId}`}
        className={['cbp-ln-card', node.isAnchor ? 'cbp-ln-card--anchor' : ''].filter(Boolean).join(' ')}
      >
        <div className="cbp-ln-card__head">
          <div className="cbp-ln-card__title-group">
            <Layers size={14} className="cbp-ln-card__icon" aria-hidden="true" />
            <span className="cbp-ln-card__code">{node.code}</span>
          </div>
          <div className="cbp-ln-card__badges">
            {node.isAnchor ? <span className="cbp-micro-tag cbp-micro-tag--brand">当前锚点</span> : null}
            {node.addendumMode === 'override' ? (
              <span className="cbp-micro-tag cbp-micro-tag--warning">覆盖不累加</span>
            ) : node.addendumMode === 'incremental' ? (
              <span className="cbp-micro-tag cbp-micro-tag--ok">增量补充</span>
            ) : (
              <span className={`cbp-micro-tag ${ev.toneClass}`}>{ev.label}</span>
            )}
          </div>
        </div>

        <div className="cbp-ln-card__title" title={node.title}>
          {node.title}
        </div>

        {node.customerEntityNames.length > 0 ? (
          <div className="cbp-ln-card__meta">签约主体：{node.customerEntityNames.join('、')}</div>
        ) : null}

        <div className="cbp-ln-kv-grid">
          <div className="cbp-ln-kv">
            <span>销售约定吨</span>
            <strong className="cbp-num">
              {node.agreedTon !== null
                ? formatQuantity(node.agreedTon, { scale: 3, trimZeros: true, unit: '吨' })
                : node.isFrameworkUnlimited
                  ? '框架不限量'
                  : MISSING_VALUE}
            </strong>
          </div>
          <div className="cbp-ln-kv">
            <span>含税合同额</span>
            <strong className="cbp-num">
              {node.totalTaxInclusiveAmount !== null && node.currency
                ? formatMoney(node.totalTaxInclusiveAmount, { currency: node.currency, scale: 2 })
                : MISSING_VALUE}
            </strong>
          </div>
        </div>

        <div className="cbp-ln-card__subline">
          <span>
            待提/在途/实收：
            <strong className="cbp-num">
              {formatQuantity(node.pendingPickupTon, { scale: 2, trimZeros: true })} /{' '}
              {formatQuantity(node.inTransitTon, { scale: 2, trimZeros: true })} /{' '}
              {formatQuantity(node.receivedTon, { scale: 2, trimZeros: true })} 吨
            </strong>
          </span>
        </div>

        <div className="cbp-ln-card__actions">
          {!rings.hub ? (
            <button
              type="button"
              className="cbp-ln-mini-btn cbp-ln-mini-btn--accent"
              data-testid={`cbp-ln-expand-hub-from-${node.nodeId}`}
              onClick={() => toggleRing('hub', true)}
            >
              <ArrowLeft size={12} />
              <span>追履约与货源</span>
            </button>
          ) : !rings.upstream ? (
            <button
              type="button"
              className="cbp-ln-mini-btn cbp-ln-mini-btn--accent"
              data-testid={`cbp-ln-expand-upstream-from-${node.nodeId}`}
              onClick={() => toggleRing('upstream', true)}
            >
              <ArrowLeft size={12} />
              <span>追上游货源</span>
            </button>
          ) : null}
          {!rings.attribution ? (
            <button
              type="button"
              className="cbp-ln-mini-btn cbp-ln-mini-btn--accent"
              data-testid={`cbp-ln-expand-attr-from-${node.nodeId}`}
              onClick={() => toggleRing('attribution', true)}
            >
              <span>追业务与集团归属</span>
              <ArrowRight size={12} />
            </button>
          ) : null}
          {node.relatedAddendums.length > 0 ? (
            <button
              type="button"
              className="cbp-ln-mini-btn"
              data-testid={`cbp-ln-addendum-toggle-${node.nodeId}`}
              onClick={() => toggleCardSection(addKey)}
            >
              {addOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              <span>额度/补充协议 ({node.relatedAddendums.length})</span>
            </button>
          ) : null}
          {!node.isAnchor ? (
            <button
              type="button"
              className="cbp-ln-mini-btn"
              data-testid={`cbp-ln-reanchor-${node.nodeId}`}
              onClick={() => switchToContract(node.folioContractId, node.code)}
            >
              <Crosshair size={12} />
              <span>以此合同为起点重查</span>
            </button>
          ) : null}
        </div>

        {addOpen && node.relatedAddendums.length > 0 ? (
          <div className="cbp-ln-subtable" data-testid={`cbp-ln-addendum-panel-${node.nodeId}`}>
            <div className="cbp-ln-subtable__head">父合同 / 补充协议拆分</div>
            {node.relatedAddendums.map((add) => (
              <div key={add.folioContractId} className="cbp-ln-subtable__row">
                <div className="cbp-ln-subtable__main">
                  <button
                    type="button"
                    className="cbp-ln-link-btn"
                    onClick={() => switchToContract(add.folioContractId, add.code)}
                  >
                    {add.code}
                  </button>
                  <span
                    className={`cbp-micro-tag ${
                      add.addendumMode === 'override'
                        ? 'cbp-micro-tag--warning'
                        : add.addendumMode === 'incremental'
                          ? 'cbp-micro-tag--ok'
                          : ''
                    }`}
                  >
                    {add.addendumMode === 'override'
                      ? '覆盖不累加'
                      : add.addendumMode === 'incremental'
                        ? '增量计入'
                        : '主合同'}
                  </span>
                </div>
                <div className="cbp-num">
                  {add.agreedTon !== null
                    ? formatQuantity(add.agreedTon, { scale: 3, trimZeros: true, unit: '吨' })
                    : MISSING_VALUE}
                  {add.totalTaxInclusiveAmount && add.currency
                    ? ` · ${formatMoney(add.totalTaxInclusiveAmount, { currency: add.currency, scale: 2 })}`
                    : ''}
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </article>
    )
  }

  const renderSubBusinessCard = (sub: LineageSubBusinessNode) => {
    const ledgerKey = `sub-ledger:${sub.nodeId}`
    const ledgerOpen = Boolean(expandedCards[ledgerKey])

    return (
      <article
        key={sub.nodeId}
        ref={setNodeRef(sub.nodeId)}
        data-testid={`cbp-lineage-node-${sub.nodeId}`}
        className={['cbp-ln-card', sub.isAnchor ? 'cbp-ln-card--anchor' : ''].filter(Boolean).join(' ')}
      >
        <div className="cbp-ln-card__head">
          <div className="cbp-ln-card__title-group">
            <GitBranch size={14} className="cbp-ln-card__icon" aria-hidden="true" />
            <span className="cbp-ln-card__code">{sub.name}</span>
          </div>
          <div className="cbp-ln-card__badges">
            {sub.isAnchor ? <span className="cbp-micro-tag cbp-micro-tag--brand">当前锚点</span> : null}
            {sub.isVirtual ? <span className="cbp-micro-tag">未归组散单</span> : null}
          </div>
        </div>

        <div className="cbp-ln-card__meta">
          {sub.code ? <span>{sub.code} · </span> : null}
          <span>
            销 {sub.saleContractCount} · 采 {sub.purchaseContractCount}
          </span>
          {sub.ownerDisplayName ? <span> · {sub.ownerDisplayName}</span> : null}
        </div>

        <div className="cbp-ln-kv-grid">
          <div className="cbp-ln-kv">
            <span>销售吨数 & 集团占比</span>
            <strong className="cbp-num">
              {sub.saleTon !== null
                ? formatQuantity(sub.saleTon, { scale: 3, trimZeros: true, unit: '吨' })
                : MISSING_VALUE}
              {sub.saleTonSharePercent !== null
                ? ` (${formatPercent(sub.saleTonSharePercent, { scale: 1, input: 'percent' })})`
                : ''}
            </strong>
          </div>
          <div className="cbp-ln-kv">
            <span>分币种含税销售</span>
            <strong className="cbp-num">
              {sub.saleAmountsByCurrency.length > 0
                ? sub.saleAmountsByCurrency
                    .map(
                      (a) =>
                        `${formatMoney(a.amount, { currency: a.currency, scale: 2 })}${
                          a.sharePercent !== null
                            ? ` (${formatPercent(a.sharePercent, { scale: 1, input: 'percent' })})`
                            : ''
                        }`,
                    )
                    .join(' / ')
                : MISSING_VALUE}
            </strong>
          </div>
        </div>

        <div className="cbp-ln-card__actions">
          <button
            type="button"
            className="cbp-ln-mini-btn"
            data-testid={`cbp-ln-sub-ledger-toggle-${sub.nodeId}`}
            onClick={() => toggleCardSection(ledgerKey)}
          >
            {ledgerOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            <span>子业务归拢账</span>
          </button>
          {!sub.isAnchor && !sub.isVirtual ? (
            <button
              type="button"
              className="cbp-ln-mini-btn"
              data-testid={`cbp-ln-reanchor-${sub.nodeId}`}
              onClick={() => switchToDeal(sub.subBusinessId, sub.name)}
            >
              <Crosshair size={12} />
              <span>以此子业务为起点重查</span>
            </button>
          ) : null}
        </div>

        {ledgerOpen ? (
          <div className="cbp-ln-subtable" data-testid={`cbp-ln-sub-ledger-panel-${sub.nodeId}`}>
            <div className="cbp-ln-subtable__head">本范围已归集业务费用汇总（去重）</div>
            {sub.costSummaryByBorneAndCurrency.length > 0 ? (
              sub.costSummaryByBorneAndCurrency.map((item) => (
                <div key={`${item.borneBy}-${item.currency}`} className="cbp-ln-subtable__row">
                  <span>
                    {BORNE_BY_LABELS[item.borneBy]}承担（{item.itemCount} 笔）
                  </span>
                  <strong className="cbp-num">
                    {formatMoney(item.totalScopedAmount, { currency: item.currency, scale: 2 })}
                  </strong>
                </div>
              ))
            ) : (
              <div className="cbp-ln-subtable__empty">暂无已归集业务费用</div>
            )}
          </div>
        ) : null}
      </article>
    )
  }

  const renderHubCostSummary = (costs: LineageCostBrief[]) => {
    if (!payload) return null
    const summary = payload.fulfillmentHub.costSummaryByBorneAndCurrency
    if (costs.length === 0 && payload.fulfillmentHub.dealBundleCostCount === 0) return null

    return (
      <div className="cbp-ln-cost-panel">
        <div className="cbp-ln-cost-panel__head">
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <ReceiptText size={13} aria-hidden="true" />
            <span>关联业务费用 ({costs.length})</span>
          </div>
          {costs.length > 0 ? (
            <button
              type="button"
              className="cbp-ln-mini-btn"
              onClick={() => setShowHubCosts((v) => !v)}
            >
              {showHubCosts ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              <span>{showHubCosts ? '收起明细' : '展开分摊'}</span>
            </button>
          ) : null}
        </div>
        {summary.length > 0 ? (
          <div className="cbp-ln-cost-panel__totals">
            {summary.map((s) => (
              <span key={`${s.borneBy}-${s.currency}`} className="cbp-num">
                {BORNE_BY_LABELS[s.borneBy]}：{formatMoney(s.totalScopedAmount, { currency: s.currency, scale: 2 })}
              </span>
            ))}
          </div>
        ) : null}
        {payload.fulfillmentHub.dealBundleCostCount > 0 ? (
          <div className="cbp-ln-card__note">
            另含 {payload.fulfillmentHub.dealBundleCostCount} 笔子业务统包费（点击右侧子业务重查可看全集）
          </div>
        ) : null}
        {showHubCosts && costs.length > 0 ? (
          <div className="cbp-ln-subtable" style={{ marginTop: 6 }}>
            {costs.map((c) => (
              <div key={c.id} className="cbp-ln-subtable__row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 3 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span>
                    <strong>{c.code || c.label}</strong>
                    <span className="cbp-micro-tag" style={{ marginLeft: 4 }}>
                      {c.sourceScope === 'deal_bundle'
                        ? '子业务统包'
                        : c.sourceScope === 'order_allocated'
                          ? '订单分摊'
                          : '关联合同'}
                    </span>
                  </span>
                  <span className="cbp-num">
                    {c.scopedAmount !== null
                      ? formatMoney(c.scopedAmount, { currency: c.currency, scale: 2 })
                      : MISSING_VALUE}
                  </span>
                </div>
                {c.allocationLines.length > 0 ? (
                  <div className="cbp-ln-cost-alloc-lines">
                    {c.allocationLines.map((al) => (
                      <div key={al.id} className="cbp-ln-cost-alloc-line">
                        <span>
                          {al.batchCode || MISSING_VALUE}
                          {al.contractCodes.length > 0 ? ` (${al.contractCodes.join('、')})` : ''}
                        </span>
                        <span className="cbp-num">
                          {al.allocatedAmount !== null
                            ? formatMoney(al.allocatedAmount, { currency: c.currency, scale: 2 })
                            : MISSING_VALUE}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
                {c.maskedAllocationCount > 0 ? (
                  <div className="cbp-ln-masked-note">
                    含 {c.maskedAllocationCount} 笔范围外拼车分摊（已脱敏，整票原额不展示）
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <div
      className={['cbp-ln-shell', variant === 'board' ? 'cbp-ln-shell--board' : ''].filter(Boolean).join(' ')}
      data-testid={variant === 'modal' ? 'cbp-lineage-modal-body' : 'cbp-lineage-board-canvas-shell'}
    >
      {/* Top Mode Bar + Legend */}
      <div className="cbp-ln-toolbar">
        <div className="cbp-ln-toolbar__left">
          {!hideModeToggle ? (
            <SegmentedControl<LineageViewMode>
              ariaLabel="链路展开模式"
              value={effectiveViewMode}
              onChange={handleModeChange}
              options={[
                { value: 'focus', label: '聚焦当前单据主干' },
                { value: 'all', label: '一键展开全部关联层' },
              ]}
            />
          ) : null}
          {payload ? (
            <>
              <span className="cbp-ln-anchor-pill" data-testid="cbp-ln-anchor-summary">
                当前锚点：<strong>{payload.anchor.title}</strong>
              </span>
              <span className="cbp-ln-anchor-pill">
                客户归属：<strong>{payload.attribution.name}</strong>
              </span>
            </>
          ) : null}
        </div>
        <div className="cbp-ln-legend" aria-label="连线图例">
          <span className="cbp-ln-legend__item">
            <span className="cbp-ln-legend__line cbp-ln-legend__line--fulfilled" />
            <span>实际履约</span>
          </span>
          <span className="cbp-ln-legend__item">
            <span className="cbp-ln-legend__line cbp-ln-legend__line--plan" />
            <span>计划预占</span>
          </span>
          <span className="cbp-ln-legend__item">
            <span className="cbp-ln-legend__line cbp-ln-legend__line--link" />
            <span>合同关联</span>
          </span>
          <span className="cbp-ln-legend__item">
            <span className="cbp-ln-legend__line cbp-ln-legend__line--attr" />
            <span>下游归属</span>
          </span>
        </div>
      </div>

      {loading && !payload ? (
        <LoadingState message="正在构建左采 — 中单拆分 — 右销与客户归属四环链路..." />
      ) : error ? (
        <ErrorState message={error} />
      ) : !anchor || !payload ? (
        <EmptyState title={emptyTitle} message={emptyMessage} />
      ) : (
        <div
          className={[
            'cbp-ln-canvas-scroll',
            variant === 'board' ? 'cbp-ln-canvas-scroll--board' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <div className="cbp-ln-canvas" ref={canvasRef} data-testid="cbp-lineage-canvas">
            {/* z-index: 1 — SVG Bezier Connectors (strictly in inter-column gaps, zero card piercing) */}
            <svg
              className="cbp-ln-svg"
              width={svgSize.width}
              height={svgSize.height}
              viewBox={`0 0 ${Math.max(1, svgSize.width)} ${Math.max(1, svgSize.height)}`}
              aria-hidden="true"
              data-testid="cbp-lineage-svg"
            >
              {computedEdges.map((edge) => (
                <path
                  key={edge.id}
                  d={edge.d}
                  className={`cbp-ln-edge cbp-ln-edge--${edge.kind}`}
                  fill="none"
                />
              ))}
            </svg>

            {/* z-index: 3 — Anti-collision edge quantity badges */}
            <div className="cbp-ln-edge-labels" aria-hidden="true">
              {computedEdges
                .filter((e) => Boolean(e.label))
                .map((edge) => (
                  <span
                    key={`lbl:${edge.id}`}
                    data-edge-label={edge.id}
                    className={`cbp-ln-edge-pill cbp-ln-edge-pill--${edge.kind}`}
                    style={{ left: `${edge.labelX}px`, top: `${edge.labelY}px` }}
                  >
                    {edge.label}
                  </span>
                ))}
            </div>

            {/* z-index: 0 & 2 — 4 Fixed Left-to-Right Swimlanes + Cards */}
            <div className="cbp-ln-grid">
              {/* Ring ①: Upstream Purchase & Warehouse Pools */}
              <section className="cbp-ln-lane" data-ring="upstream" aria-label="上游供应商与采购货源">
                <header className="cbp-ln-lane__head">
                  <div className="cbp-ln-lane__title">
                    <span className="cbp-ln-lane__step">①</span>
                    <span>上游采购货源 ({payload.upstreamPurchases.length})</span>
                  </div>
                  <TextAction onClick={() => toggleRing('upstream')}>
                    {rings.upstream ? '收起' : '展开'}
                  </TextAction>
                </header>
                {rings.upstream ? (
                  <div className="cbp-ln-lane__body">
                    {payload.upstreamPurchases.length > 0 ? (
                      payload.upstreamPurchases.map(renderUpstreamCard)
                    ) : (
                      <div className="cbp-ln-lane__empty">当前链路未关联上游采购合同或仓池</div>
                    )}
                  </div>
                ) : (
                  <div className="cbp-ln-collapsed-lane">
                    <span>已折叠 {payload.upstreamPurchases.length} 项上游货源</span>
                    <Button
                      variant="secondary"
                      icon={<ArrowLeft size={13} />}
                      data-testid="cbp-ln-expand-ring-upstream"
                      onClick={() => toggleRing('upstream', true)}
                    >
                      追上游货源 ({payload.upstreamPurchases.length})
                    </Button>
                  </div>
                )}
              </section>

              {/* Ring ②: Fulfillment Hub (Batches + Supply Plans + Costs) */}
              <section className="cbp-ln-lane" data-ring="hub" aria-label="配货拆分与履约发运批次">
                <header className="cbp-ln-lane__head">
                  <div className="cbp-ln-lane__title">
                    <span className="cbp-ln-lane__step">②</span>
                    <span>
                      配货拆分与履约 ({payload.fulfillmentHub.totalBatchCount} 批 /{' '}
                      {payload.fulfillmentHub.supplyPlans.length} 预占)
                    </span>
                  </div>
                  <TextAction onClick={() => toggleRing('hub')}>
                    {rings.hub ? '收起' : '展开'}
                  </TextAction>
                </header>
                {rings.hub ? (
                  <div className="cbp-ln-lane__body">
                    {payload.fulfillmentHub.batches.map(renderBatchCard)}

                    {payload.fulfillmentHub.hasMoreBatches ? (
                      <div className="cbp-ln-load-more">
                        <Button
                          variant="secondary"
                          loading={loading}
                          data-testid="cbp-ln-load-more-batches"
                          onClick={() => setBatchLimit((n) => Math.min(50, n + 10))}
                        >
                          加载更多批次（已展示 {payload.fulfillmentHub.batches.length} /{' '}
                          {payload.fulfillmentHub.totalBatchCount}）
                        </Button>
                      </div>
                    ) : null}

                    {payload.fulfillmentHub.supplyPlans.map((plan) => (
                      <article
                        key={plan.nodeId}
                        ref={setNodeRef(plan.nodeId)}
                        data-testid={`cbp-lineage-node-${plan.nodeId}`}
                        className="cbp-ln-card cbp-ln-card--plan"
                      >
                        <div className="cbp-ln-card__head">
                          <span className="cbp-ln-card__code">{plan.productName}</span>
                          <span className="cbp-micro-tag cbp-micro-tag--warning">计划预占</span>
                        </div>
                        <div className="cbp-ln-card__meta">
                          <span>
                            预占量：
                            <strong className="cbp-num">
                              {plan.plannedQuantity !== null
                                ? formatQuantity(plan.plannedQuantity, {
                                    scale: 2,
                                    trimZeros: true,
                                    unit: plan.plannedUnit ?? '',
                                  })
                                : MISSING_VALUE}
                            </strong>
                          </span>
                          {plan.tierLabel ? <span> · 档位：{plan.tierLabel}</span> : null}
                        </div>
                        <div className="cbp-ln-card__meta">
                          {plan.deliveryMode === 'direct_ship' ? '直发客户' : '港口/仓池中转'}
                          {plan.targetWarehouseName ? ` · ${plan.targetWarehouseName}` : ''}
                        </div>
                      </article>
                    ))}

                    {payload.fulfillmentHub.contractLinkBridges.map((bridge) => (
                      <article
                        key={bridge.nodeId}
                        ref={setNodeRef(bridge.nodeId)}
                        data-testid={`cbp-lineage-node-${bridge.nodeId}`}
                        className="cbp-ln-card cbp-ln-card--bridge"
                      >
                        <div className="cbp-ln-card__head">
                          <span className="cbp-ln-card__code">显式合同配对</span>
                          <span className="cbp-micro-tag cbp-micro-tag--brand">未发运</span>
                        </div>
                        <div className="cbp-ln-card__meta">
                          {bridge.purchaseContractCode} ➔ {bridge.salesContractCode}
                        </div>
                      </article>
                    ))}

                    {hubItemCount === 0 ? (
                      <div className="cbp-ln-lane__empty">尚未产生实际发运批次或定量预占记录</div>
                    ) : null}

                    {renderHubCostSummary(payload.fulfillmentHub.costs)}
                  </div>
                ) : (
                  <div className="cbp-ln-collapsed-lane">
                    <span>
                      已折叠 {payload.fulfillmentHub.totalBatchCount} 笔批次、
                      {payload.fulfillmentHub.supplyPlans.length} 条预占
                    </span>
                    <Button
                      variant="secondary"
                      data-testid="cbp-ln-expand-ring-hub"
                      onClick={() => toggleRing('hub', true)}
                    >
                      展开配货与履约批次
                    </Button>
                  </div>
                )}
              </section>

              {/* Ring ③: Downstream Sales Contracts & Addendums */}
              <section className="cbp-ln-lane" data-ring="downstream" aria-label="下游销售合同与补充协议">
                <header className="cbp-ln-lane__head">
                  <div className="cbp-ln-lane__title">
                    <span className="cbp-ln-lane__step">③</span>
                    <span>下游销售合同 ({payload.downstreamSales.length})</span>
                  </div>
                  <TextAction onClick={() => toggleRing('downstream')}>
                    {rings.downstream ? '收起' : '展开'}
                  </TextAction>
                </header>
                {rings.downstream ? (
                  <div className="cbp-ln-lane__body">
                    {payload.downstreamSales.length > 0 ? (
                      payload.downstreamSales.map(renderSaleCard)
                    ) : (
                      <div className="cbp-ln-lane__empty">当前链路尚未关联下游销售合同</div>
                    )}
                  </div>
                ) : (
                  <div className="cbp-ln-collapsed-lane">
                    <span>已折叠 {payload.downstreamSales.length} 份销售合同</span>
                    <Button
                      variant="secondary"
                      icon={<ArrowRight size={13} />}
                      data-testid="cbp-ln-expand-ring-downstream"
                      onClick={() => toggleRing('downstream', true)}
                    >
                      展开去向销售合同 ({payload.downstreamSales.length})
                    </Button>
                  </div>
                )}
              </section>

              {/* Ring ④: Sub-business & 100% Customer Group Attribution */}
              <section className="cbp-ln-lane" data-ring="attribution" aria-label="子业务归属与客户集团总账">
                <header className="cbp-ln-lane__head">
                  <div className="cbp-ln-lane__title">
                    <span className="cbp-ln-lane__step">④</span>
                    <span>子业务与客户集团归属</span>
                  </div>
                  <TextAction onClick={() => toggleRing('attribution')}>
                    {rings.attribution ? '收起' : '展开'}
                  </TextAction>
                </header>
                {rings.attribution ? (
                  <div className="cbp-ln-lane__body">
                    {/* 100% Customer Group Ledger Header */}
                    <div className="cbp-ln-customer-ledger" data-testid="cbp-ln-customer-ledger">
                      <div className="cbp-ln-customer-ledger__head">
                        <Building2 size={14} aria-hidden="true" />
                        <strong>{payload.attribution.name}</strong>
                        {payload.attribution.code ? (
                          <span className="cbp-micro-tag">{payload.attribution.code}</span>
                        ) : null}
                      </div>
                      <div className="cbp-ln-customer-ledger__totals">
                        <div>
                          <span>客户 100% 销售总吨</span>
                          <strong className="cbp-num">
                            {payload.attribution.shareSummary.tonnage.totalTon !== null
                              ? formatQuantity(payload.attribution.shareSummary.tonnage.totalTon, {
                                  scale: 3,
                                  trimZeros: true,
                                  unit: '吨',
                                })
                              : MISSING_VALUE}
                          </strong>
                        </div>
                        <div>
                          <span>分币种销售含税总额</span>
                          <strong className="cbp-num">
                            {payload.attribution.shareSummary.currencies.length > 0
                              ? payload.attribution.shareSummary.currencies
                                  .map((c) => formatMoney(c.totalAmount, { currency: c.currency, scale: 2 }))
                                  .join(' / ')
                              : MISSING_VALUE}
                          </strong>
                        </div>
                      </div>
                      <div className="cbp-ln-card__note">
                        分母仅计可执行销售合同（采购额与覆盖型补充协议不混入 100% 分母）
                      </div>
                    </div>

                    {payload.attribution.subBusinesses.map(renderSubBusinessCard)}
                  </div>
                ) : (
                  <div className="cbp-ln-collapsed-lane">
                    <span>已折叠 {payload.attribution.subBusinesses.length} 个子业务与集团总账</span>
                    <Button
                      variant="secondary"
                      icon={<ArrowRight size={13} />}
                      data-testid="cbp-ln-expand-ring-attribution"
                      onClick={() => toggleRing('attribution', true)}
                    >
                      追业务与集团归属
                    </Button>
                  </div>
                )}
              </section>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
