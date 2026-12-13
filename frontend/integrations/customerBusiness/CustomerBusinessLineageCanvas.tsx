import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react'
import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
} from 'lucide-react'
import { Button } from '@trada/ui/controls'
import {
  MISSING_VALUE,
  formatDate,
  formatMoney,
  formatPercent,
  formatQuantity,
} from '@trada/ui/format'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import {
  ALL_CUSTOMERS_KEY,
  PENDING_ATTRIBUTION_BUCKET_KEY,
  STOCKPILE_PURCHASE_BUCKET_KEY,
  type CustomerBusinessApiClient,
  type CustomerBusinessLineagePayload,
  type CustomerBusinessStatusFilter,
  type LineageAnchorKind,
  type LineageCostBrief,
  type LineageDownstreamSaleNode,
  type LineageEdge,
  type LineageFulfillmentBatchNode,
  type LineageUpstreamPurchaseNode,
  type PanoramaCostSummaryItem,
  type PanoramaOrderContractAllocation,
} from './types'
import './styles.css'

export interface CustomerBusinessLineageAnchor {
  anchorKind: LineageAnchorKind
  anchorId: string
  label: string
  customerKey?: string
}

export interface CustomerBusinessLineageCanvasProps {
  api: CustomerBusinessApiClient
  anchor: CustomerBusinessLineageAnchor | null
  onSwitchAnchor: (next: CustomerBusinessLineageAnchor) => void
  /** Optional callback invoked whenever a lineage payload finishes loading */
  onPayloadLoaded?: (payload: CustomerBusinessLineagePayload) => void
  /** Visual container mode: 'modal' caps scroll height, 'board' expands across the workspace */
  variant?: 'modal' | 'board'
  /** Keep-alive visibility flag */
  active?: boolean
  /** Optional contract status filter passed through to lineage queries (board mode) */
  statusFilter?: CustomerBusinessStatusFilter
  /** Optional live search query for filtering displayed rows across all 3 columns */
  searchQuery?: string
  emptyTitle?: string
  emptyMessage?: string
}

type ColumnIndex = 1 | 2 | 3

interface RelationBadge {
  text: string
  tone: 'rel' | 'warning' | 'muted'
}

interface FocusGraphResult {
  selectedColumn: ColumnIndex
  selectedLabel: string
  linkedIds: Set<string>
  linkedSubBusinessIds: Set<string>
  relationBadges: Map<string, RelationBadge>
}

interface TonAccum {
  priority: number
  prefix: string
  tone: 'rel' | 'warning' | 'muted'
  sumTon: number
  hasValidTon: boolean
  hasUnknownTon: boolean
  unit: string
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

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

function fmtTon(n: number): string {
  return formatQuantity(round3(n), { scale: 3, trimZeros: true, unit: '吨' })
}

function parseTonFromEdgeLabel(label: string | null): number | null {
  if (!label) return null
  const m = /^\s*(?:预占\s*)?(\d+(?:\.\d+)?)\s*吨\s*$/.exec(label.trim())
  if (!m) return null
  const val = Number(m[1])
  return Number.isFinite(val) ? val : null
}

function allocPrimaryTon(alloc: PanoramaOrderContractAllocation): number | null {
  const ton = alloc.receivedQtyTon ?? alloc.pickupQtyTon ?? alloc.orderedQtyTon
  return ton !== null && Number.isFinite(ton) ? ton : null
}

function summarizeCostItemsByCurrency(
  summary: PanoramaCostSummaryItem[],
): Array<{ currency: string; amount: string }> {
  const fenByCurrency = new Map<string, bigint>()
  for (const item of summary) {
    const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(item.totalScopedAmount.trim())
    if (!m) continue
    const sign = m[1] === '-' ? -1n : 1n
    const whole = BigInt(m[2]!)
    const frac = BigInt((m[3] ?? '').padEnd(2, '0'))
    const fen = sign * (whole * 100n + frac)
    fenByCurrency.set(item.currency, (fenByCurrency.get(item.currency) ?? 0n) + fen)
  }
  return [...fenByCurrency.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, fen]) => {
      const neg = fen < 0n ? '-' : ''
      const abs = fen < 0n ? -fen : fen
      const whole = abs / 100n
      const frac = (abs % 100n).toString().padStart(2, '0')
      return { currency, amount: `${neg}${whole.toString()}.${frac}` }
    })
}

function formatAllocationDisplay(alloc: PanoramaOrderContractAllocation): string {
  const label = alloc.contractTitle || alloc.contractCode || MISSING_VALUE
  const ton = allocPrimaryTon(alloc)
  if (ton !== null) {
    return `${label}（${fmtTon(ton)}）`
  }
  const box = alloc.receivedBoxQty ?? alloc.pickupBoxQty ?? alloc.orderedBoxQty
  if (box !== null && Number.isFinite(box)) {
    return `${label}（${formatQuantity(box, { scale: 2, trimZeros: true })}）`
  }
  return label
}

function getBatchStatusTone(status: string): 'ok' | 'brand' | 'muted' {
  if (status === 'received' || status === 'completed') return 'ok'
  if (status === 'dispatched' || status === 'partially_received') return 'brand'
  return 'muted'
}

function getSaleDefaultBadge(node: LineageDownstreamSaleNode): {
  text: string
  tone: 'ok' | 'brand' | 'warning' | 'muted'
} {
  if (node.addendumMode === 'override') {
    return { text: '改价/改量（替代原单）', tone: 'warning' }
  }
  if (node.addendumMode === 'incremental') {
    return { text: '追加数量', tone: 'ok' }
  }
  if (node.evidenceKind === 'fulfilled') {
    if (node.receivedTon > 0 && node.inTransitTon > 0) {
      return {
        text: `实收 ${formatQuantity(node.receivedTon, { scale: 2, trimZeros: true })}t · 在途 ${formatQuantity(node.inTransitTon, { scale: 2, trimZeros: true })}t`,
        tone: 'ok',
      }
    }
    if (node.inTransitTon > 0) {
      return { text: `在途 ${fmtTon(node.inTransitTon)}`, tone: 'ok' }
    }
    if (node.receivedTon > 0) {
      return { text: `已实收 ${fmtTon(node.receivedTon)}`, tone: 'ok' }
    }
    return { text: '已发货', tone: 'ok' }
  }
  if (node.evidenceKind === 'supply_link') {
    return { text: '提前锁量（待发）', tone: 'warning' }
  }
  if (node.evidenceKind === 'contract_link') {
    return { text: '已绑定货源（待发）', tone: 'brand' }
  }
  if (node.isFrameworkUnlimited || node.documentNature === 'framework') {
    return { text: '待排车 · 框架协议', tone: 'muted' }
  }
  return { text: '待排车', tone: 'muted' }
}

function getPurchaseDefaultBadge(
  node: LineageUpstreamPurchaseNode,
  linkedBatchCount: number,
): { text: string; tone: 'ok' | 'brand' | 'warning' | 'muted' } {
  if (node.kind === 'warehouse_pool') {
    return linkedBatchCount > 0
      ? { text: `现货出库 ${linkedBatchCount} 车`, tone: 'ok' }
      : { text: '现货库存池', tone: 'brand' }
  }
  if (linkedBatchCount > 0) {
    return { text: `已发 ${linkedBatchCount} 车`, tone: 'ok' }
  }
  if (node.evidenceKind === 'fulfilled') {
    return { text: '已发货', tone: 'ok' }
  }
  if (node.evidenceKind === 'supply_link') {
    return { text: '提前锁量（待发）', tone: 'warning' }
  }
  if (node.evidenceKind === 'contract_link') {
    return { text: '已绑定采销单', tone: 'brand' }
  }
  return { text: '待提货', tone: 'muted' }
}

function stopCardToggle(e: MouseEvent | KeyboardEvent) {
  e.stopPropagation()
}

function buildFocusGraph(
  payload: CustomerBusinessLineagePayload,
  selectedNodeId: string,
): FocusGraphResult | null {
  const upstreamById = new Map(payload.upstreamPurchases.map((u) => [u.nodeId, u]))
  const batchById = new Map(payload.fulfillmentHub.batches.map((b) => [b.nodeId, b]))
  const planById = new Map(payload.fulfillmentHub.supplyPlans.map((p) => [p.nodeId, p]))
  const bridgeById = new Map(payload.fulfillmentHub.contractLinkBridges.map((c) => [c.nodeId, c]))
  const saleById = new Map(payload.downstreamSales.map((s) => [s.nodeId, s]))

  let selectedColumn: ColumnIndex | null = null
  let selectedLabel = ''

  if (upstreamById.has(selectedNodeId)) {
    const u = upstreamById.get(selectedNodeId)!
    selectedColumn = 1
    selectedLabel = u.title || u.code
  } else if (batchById.has(selectedNodeId)) {
    const b = batchById.get(selectedNodeId)!
    selectedColumn = 2
    selectedLabel = b.shipToWarehouseName || b.batchCode
  } else if (planById.has(selectedNodeId)) {
    const p = planById.get(selectedNodeId)!
    selectedColumn = 2
    selectedLabel = `${p.productName}（提前锁量）`
  } else if (bridgeById.has(selectedNodeId)) {
    const c = bridgeById.get(selectedNodeId)!
    selectedColumn = 2
    selectedLabel = `${c.purchaseContractCode} ➔ ${c.salesContractCode}`
  } else if (saleById.has(selectedNodeId)) {
    const s = saleById.get(selectedNodeId)!
    selectedColumn = 3
    selectedLabel = s.title || s.code
  }

  if (selectedColumn === null) return null

  // Index edges for fallback lookups (including warehouse pool direct edges & minimal mock payloads)
  const edgesByFrom = new Map<string, LineageEdge[]>()
  const edgesByTo = new Map<string, LineageEdge[]>()
  for (const edge of payload.edges) {
    const f = edgesByFrom.get(edge.fromNodeId) ?? []
    f.push(edge)
    edgesByFrom.set(edge.fromNodeId, f)
    const t = edgesByTo.get(edge.toNodeId) ?? []
    t.push(edge)
    edgesByTo.set(edge.toNodeId, t)
  }

  // Extract authoritative per-batch upstream & downstream node maps (preserving null honesty on M:N or missing tonnage)
  interface BatchConnectivity {
    batch: LineageFulfillmentBatchNode
    upstreamTons: Map<string, number | null>
    downstreamTons: Map<string, number | null>
    totalUpstreamCount: number
    totalDownstreamCount: number
  }

  const batchConnMap = new Map<string, BatchConnectivity>()
  for (const batch of payload.fulfillmentHub.batches) {
    const upstreamTons = new Map<string, number | null>()
    const upstreamHasUnknown = new Set<string>()
    for (const pa of batch.purchaseAllocations) {
      if (!pa.folioContractId) continue
      const uid = `purchase:${pa.folioContractId}`
      if (!upstreamById.has(uid)) continue
      const ton = allocPrimaryTon(pa)
      if (ton === null) {
        upstreamHasUnknown.add(uid)
        upstreamTons.set(uid, null)
      } else if (!upstreamHasUnknown.has(uid)) {
        upstreamTons.set(uid, round3((upstreamTons.get(uid) ?? 0) + ton))
      }
    }
    for (const e of edgesByTo.get(batch.nodeId) ?? []) {
      if (!upstreamById.has(e.fromNodeId)) continue
      if (!upstreamTons.has(e.fromNodeId)) {
        upstreamTons.set(e.fromNodeId, parseTonFromEdgeLabel(e.label))
      }
    }

    const downstreamTons = new Map<string, number | null>()
    const downstreamHasUnknown = new Set<string>()
    for (const sa of batch.saleAllocations) {
      if (!sa.folioContractId) continue
      const sid = `sale:${sa.folioContractId}`
      if (!saleById.has(sid)) continue
      const ton = allocPrimaryTon(sa)
      if (ton === null) {
        downstreamHasUnknown.add(sid)
        downstreamTons.set(sid, null)
      } else if (!downstreamHasUnknown.has(sid)) {
        downstreamTons.set(sid, round3((downstreamTons.get(sid) ?? 0) + ton))
      }
    }
    for (const e of edgesByFrom.get(batch.nodeId) ?? []) {
      if (!saleById.has(e.toNodeId)) continue
      if (!downstreamTons.has(e.toNodeId)) {
        downstreamTons.set(e.toNodeId, parseTonFromEdgeLabel(e.label))
      }
    }

    batchConnMap.set(batch.nodeId, {
      batch,
      upstreamTons,
      downstreamTons,
      totalUpstreamCount: upstreamTons.size + batch.maskedPurchaseAllocationCount,
      totalDownstreamCount: downstreamTons.size + batch.maskedSaleAllocationCount,
    })
  }

  const linkedIds = new Set<string>()
  const linkedSubBusinessIds = new Set<string>()
  const accumMap = new Map<string, TonAccum>()

  const recordLink = (
    targetId: string,
    priority: number,
    prefix: string,
    ton: number | null,
    tone: 'rel' | 'warning' | 'muted' = 'rel',
    unit = '吨',
  ) => {
    linkedIds.add(targetId)
    const prev = accumMap.get(targetId)
    if (!prev || priority > prev.priority) {
      accumMap.set(targetId, {
        priority,
        prefix,
        tone,
        sumTon: ton !== null && Number.isFinite(ton) ? ton : 0,
        hasValidTon: ton !== null && Number.isFinite(ton),
        hasUnknownTon: priority === 3 && (ton === null || !Number.isFinite(ton)),
        unit,
      })
      return
    }
    if (priority < prev.priority) return
    // Same priority: accumulate tonnage strictly; if ANY edge has unknown (null) or mismatched unit, suppress fake partial sum
    if (unit !== prev.unit || ton === null || !Number.isFinite(ton)) {
      prev.hasUnknownTon = true
    } else {
      prev.sumTon = round3(prev.sumTon + ton)
      prev.hasValidTon = true
    }
  }

  const computePairTonOnBatch = (
    conn: BatchConnectivity,
    upstreamId: string,
    saleId: string,
  ): number | null => {
    if (conn.totalUpstreamCount === 1) {
      return conn.downstreamTons.get(saleId) ?? null
    }
    if (conn.totalDownstreamCount === 1) {
      return conn.upstreamTons.get(upstreamId) ?? null
    }
    // True M:N split in the same batch: never guess partial pair tonnage
    return null
  }

  if (selectedColumn === 1) {
    const selectedUpstream = upstreamById.get(selectedNodeId)!
    const isWh = selectedUpstream.kind === 'warehouse_pool'

    for (const conn of batchConnMap.values()) {
      if (!conn.upstreamTons.has(selectedNodeId)) continue
      const uTon = conn.upstreamTons.get(selectedNodeId) ?? null
      recordLink(conn.batch.nodeId, 3, isWh ? '出库' : '提货', uTon, 'rel')

      for (const saleId of conn.downstreamTons.keys()) {
        const pairTon = computePairTonOnBatch(conn, selectedNodeId, saleId)
        recordLink(saleId, 3, '供货', pairTon, 'rel')
        const sObj = saleById.get(saleId)
        if (sObj) linkedSubBusinessIds.add(sObj.subBusinessId)
      }
    }

    for (const sp of payload.fulfillmentHub.supplyPlans) {
      if (sp.purchaseNodeId !== selectedNodeId) continue
      const unit = sp.plannedUnit ?? ''
      recordLink(sp.nodeId, 2, '锁量', sp.plannedQuantity, 'warning', unit)
      const saleId = `sale:${sp.salesContractId}`
      if (saleById.has(saleId)) {
        recordLink(saleId, 2, '提前锁量', sp.plannedQuantity, 'warning', unit)
        linkedSubBusinessIds.add(saleById.get(saleId)!.subBusinessId)
      }
    }

    for (const clb of payload.fulfillmentHub.contractLinkBridges) {
      if (clb.purchaseNodeId !== selectedNodeId) continue
      recordLink(clb.nodeId, 1, '已绑定', null, 'rel')
      const saleId = `sale:${clb.salesContractId}`
      if (saleById.has(saleId)) {
        recordLink(saleId, 1, '已绑定供货', null, 'rel')
        linkedSubBusinessIds.add(saleById.get(saleId)!.subBusinessId)
      }
    }

    if (linkedIds.size === 0 && selectedUpstream.evidenceKind === 'same_deal') {
      const anchorDealId = payload.anchor.dealId
      const matchingSales = anchorDealId
        ? payload.downstreamSales.filter((s) => s.dealId === anchorDealId)
        : payload.downstreamSales
      const fallbackSales = matchingSales.length > 0 ? matchingSales : payload.downstreamSales
      for (const s of fallbackSales) {
        recordLink(s.nodeId, 0, '同业务待排车', null, 'muted')
        linkedSubBusinessIds.add(s.subBusinessId)
      }
      if (linkedSubBusinessIds.size === 0 && anchorDealId) {
        linkedSubBusinessIds.add(anchorDealId)
      }
    }
  } else if (selectedColumn === 2) {
    const conn = batchConnMap.get(selectedNodeId)
    if (conn) {
      for (const [uid, uTon] of conn.upstreamTons.entries()) {
        const isWh = upstreamById.get(uid)?.kind === 'warehouse_pool'
        recordLink(uid, 3, isWh ? '现货出库' : '供本车', uTon, 'rel')
      }
      for (const [sid, sTon] of conn.downstreamTons.entries()) {
        recordLink(sid, 3, '本车送达', sTon, 'rel')
        const sObj = saleById.get(sid)
        if (sObj) linkedSubBusinessIds.add(sObj.subBusinessId)
      }
    } else if (planById.has(selectedNodeId)) {
      const sp = planById.get(selectedNodeId)!
      const unit = sp.plannedUnit ?? ''
      if (sp.purchaseNodeId && upstreamById.has(sp.purchaseNodeId)) {
        recordLink(sp.purchaseNodeId, 2, '锁量来源', sp.plannedQuantity, 'warning', unit)
      }
      const saleId = `sale:${sp.salesContractId}`
      if (saleById.has(saleId)) {
        recordLink(saleId, 2, '提前锁量', sp.plannedQuantity, 'warning', unit)
        linkedSubBusinessIds.add(saleById.get(saleId)!.subBusinessId)
      }
    } else if (bridgeById.has(selectedNodeId)) {
      const clb = bridgeById.get(selectedNodeId)!
      if (upstreamById.has(clb.purchaseNodeId)) {
        recordLink(clb.purchaseNodeId, 1, '绑定采购单', null, 'rel')
      }
      const saleId = `sale:${clb.salesContractId}`
      if (saleById.has(saleId)) {
        recordLink(saleId, 1, '绑定销售单', null, 'rel')
        linkedSubBusinessIds.add(saleById.get(saleId)!.subBusinessId)
      }
    }
  } else if (selectedColumn === 3) {
    const selectedSale = saleById.get(selectedNodeId)!
    linkedSubBusinessIds.add(selectedSale.subBusinessId)

    for (const conn of batchConnMap.values()) {
      if (!conn.downstreamTons.has(selectedNodeId)) continue
      const sTon = conn.downstreamTons.get(selectedNodeId) ?? null
      recordLink(conn.batch.nodeId, 3, '送达', sTon, 'rel')

      for (const uid of conn.upstreamTons.keys()) {
        const pairTon = computePairTonOnBatch(conn, uid, selectedNodeId)
        const isWh = upstreamById.get(uid)?.kind === 'warehouse_pool'
        recordLink(uid, 3, isWh ? '现货供货' : '源头供货', pairTon, 'rel')
      }
    }

    for (const sp of payload.fulfillmentHub.supplyPlans) {
      if (sp.salesContractId !== selectedSale.folioContractId) continue
      const unit = sp.plannedUnit ?? ''
      recordLink(sp.nodeId, 2, '提前锁量', sp.plannedQuantity, 'warning', unit)
      if (sp.purchaseNodeId && upstreamById.has(sp.purchaseNodeId)) {
        recordLink(sp.purchaseNodeId, 2, '锁量供货', sp.plannedQuantity, 'warning', unit)
      }
    }

    for (const clb of payload.fulfillmentHub.contractLinkBridges) {
      if (clb.salesContractId !== selectedSale.folioContractId) continue
      recordLink(clb.nodeId, 1, '已绑定', null, 'rel')
      if (upstreamById.has(clb.purchaseNodeId)) {
        recordLink(clb.purchaseNodeId, 1, '已绑定货源', null, 'rel')
      }
    }

    // Fallback: unshipped same_deal sale highlights same_deal purchases in the same deal
    const hasUpstreamLink = [...linkedIds].some((id) => upstreamById.has(id))
    if (!hasUpstreamLink) {
      for (const u of payload.upstreamPurchases) {
        if (u.evidenceKind === 'same_deal' && (!payload.anchor.dealId || selectedSale.dealId === payload.anchor.dealId)) {
          recordLink(u.nodeId, 0, '同业务待排车', null, 'muted')
        }
      }
    }
  }

  const relationBadges = new Map<string, RelationBadge>()
  for (const [targetId, acc] of accumMap.entries()) {
    let text = acc.prefix
    if (acc.priority === 3 && acc.hasValidTon && !acc.hasUnknownTon) {
      text = `${acc.prefix} ${fmtTon(acc.sumTon)}`
    } else if (acc.priority === 2 && acc.hasValidTon && !acc.hasUnknownTon) {
      text = `${acc.prefix} ${formatQuantity(acc.sumTon, { scale: 2, trimZeros: true, unit: acc.unit })}`
    }
    relationBadges.set(targetId, { text, tone: acc.tone })
  }

  return {
    selectedColumn,
    selectedLabel,
    linkedIds,
    linkedSubBusinessIds,
    relationBadges,
  }
}

export function CustomerBusinessLineageCanvas({
  api,
  anchor,
  onSwitchAnchor,
  onPayloadLoaded,
  variant = 'modal',
  active = true,
  statusFilter,
  searchQuery = '',
  emptyTitle = '暂无关联单据',
  emptyMessage = '当前筛选下没有找到关联的采购、发货或销售记录。',
}: CustomerBusinessLineageCanvasProps) {
  const [payload, setPayload] = useState<CustomerBusinessLineagePayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [batchLimit, setBatchLimit] = useState(10)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({})
  const [showHubCosts, setShowHubCosts] = useState(false)
  const [showEntities, setShowEntities] = useState(false)

  const anchorKey = anchor
    ? `${anchor.anchorKind}:${anchor.anchorId}:${anchor.customerKey ?? ''}:${statusFilter ?? ''}`
    : ''

  useEffect(() => {
    if (!anchorKey) {
      setPayload(null)
      setError(null)
      setSelectedNodeId(null)
      return
    }
    setBatchLimit(10)
    setSelectedNodeId(null)
    setExpandedCards({})
    setShowHubCosts(false)
    setShowEntities(false)
  }, [anchorKey])

  useEffect(() => {
    if (!anchor) return
    if (!api.fetchLineage) {
      setError('当前工作台尚未接入业务链路查询接口')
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
        ...(statusFilter ? { status: statusFilter } : {}),
      })
      .then((res) => {
        if (cancelled) return
        if (!res) {
          setPayload(null)
          setError(null)
          return
        }
        setPayload(res)
        onPayloadLoaded?.(res)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        const status =
          err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
            ? (err as { status: number }).status
            : null
        if (anchor.anchorKind === 'customer' && anchor.anchorId === ALL_CUSTOMERS_KEY && status === 404) {
          setPayload(null)
          setError(null)
          return
        }
        setError(err instanceof Error ? err.message : '加载业务链路失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [api, anchor, batchLimit, statusFilter, onPayloadLoaded])

  // Escape key clears in-place card focus
  useEffect(() => {
    if (!selectedNodeId || !active) return
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSelectedNodeId(null)
      }
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [selectedNodeId, active])

  const toggleCardSection = useCallback((sectionKey: string) => {
    setExpandedCards((prev) => ({ ...prev, [sectionKey]: !prev[sectionKey] }))
  }, [])

  const toggleSelectNode = useCallback((nodeId: string) => {
    setSelectedNodeId((prev) => (prev === nodeId ? null : nodeId))
  }, [])

  const handleCardKeyDown = useCallback(
    (nodeId: string) => (e: KeyboardEvent<HTMLElement>) => {
      if (e.target !== e.currentTarget) return
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        toggleSelectNode(nodeId)
      }
    },
    [toggleSelectNode],
  )

  const focusGraph = useMemo<FocusGraphResult | null>(() => {
    if (!payload || !selectedNodeId) return null
    return buildFocusGraph(payload, selectedNodeId)
  }, [payload, selectedNodeId])

  const kw = searchQuery.trim().toLowerCase()

  const filteredPurchases = useMemo(() => {
    if (!payload) return []
    if (!kw) return payload.upstreamPurchases
    return payload.upstreamPurchases.filter((u) => {
      const hay = [u.title, u.code, ...u.supplierNames, ...u.productNames].join(' ').toLowerCase()
      return hay.includes(kw)
    })
  }, [payload, kw])

  const filteredBatches = useMemo(() => {
    if (!payload) return []
    if (!kw) return payload.fulfillmentHub.batches
    return payload.fulfillmentHub.batches.filter((b) => {
      const hay = [
        b.shipToWarehouseName ?? '',
        b.batchCode,
        b.productName,
        b.vehicleNumber ?? '',
        b.shipFromWarehouseName ?? '',
        ...b.purchaseAllocations.map((a) => `${a.contractTitle ?? ''} ${a.contractCode ?? ''}`),
        ...b.saleAllocations.map((a) => `${a.contractTitle ?? ''} ${a.contractCode ?? ''}`),
      ]
        .join(' ')
        .toLowerCase()
      return hay.includes(kw)
    })
  }, [payload, kw])

  const filteredSupplyPlans = useMemo(() => {
    if (!payload) return []
    if (!kw) return payload.fulfillmentHub.supplyPlans
    return payload.fulfillmentHub.supplyPlans.filter((sp) => {
      const hay = [sp.productName, sp.purchaseContractCode ?? '', sp.salesContractCode, sp.targetWarehouseName ?? '']
        .join(' ')
        .toLowerCase()
      return hay.includes(kw)
    })
  }, [payload, kw])

  const filteredBridges = useMemo(() => {
    if (!payload) return []
    if (!kw) return payload.fulfillmentHub.contractLinkBridges
    return payload.fulfillmentHub.contractLinkBridges.filter((c) => {
      const hay = `${c.purchaseContractCode} ${c.salesContractCode}`.toLowerCase()
      return hay.includes(kw)
    })
  }, [payload, kw])

  const filteredSales = useMemo(() => {
    if (!payload) return []
    if (!kw) return payload.downstreamSales
    return payload.downstreamSales.filter((s) => {
      const hay = [
        s.title,
        s.code,
        s.customerDisplayName ?? '',
        ...s.customerEntityNames,
        ...s.productNames,
        s.dealName ?? '',
      ]
        .join(' ')
        .toLowerCase()
      return hay.includes(kw)
    })
  }, [payload, kw])

  // Count how many batches touch each purchase/warehouse node for clean default status labels ("已发 2 车")
  const batchCountByUpstreamId = useMemo(() => {
    const map = new Map<string, number>()
    if (!payload) return map
    for (const b of payload.fulfillmentHub.batches) {
      const touched = new Set<string>()
      for (const pa of b.purchaseAllocations) {
        if (pa.folioContractId) touched.add(`purchase:${pa.folioContractId}`)
      }
      for (const e of payload.edges) {
        if (e.toNodeId === b.nodeId && (e.fromNodeId.startsWith('purchase:') || e.fromNodeId.startsWith('warehouse:'))) {
          touched.add(e.fromNodeId)
        }
      }
      for (const uid of touched) {
        map.set(uid, (map.get(uid) ?? 0) + 1)
      }
    }
    return map
  }, [payload])

  const costCurrencySummary = useMemo(() => {
    if (!payload) return []
    return summarizeCostItemsByCurrency(payload.fulfillmentHub.costSummaryByBorneAndCurrency)
  }, [payload])

  const switchToCustomer = useCallback(
    (customerKey: string, label: string) => {
      onSwitchAnchor({
        anchorKind: 'customer',
        anchorId: customerKey,
        label,
        customerKey,
      })
    },
    [onSwitchAnchor],
  )

  const switchToContract = useCallback(
    (folioContractId: string, label: string, keepCurrentCustomer = true) => {
      const currentCust = payload?.anchor.customerKey ?? anchor?.customerKey
      const nextCustomerKey =
        keepCurrentCustomer && currentCust && currentCust !== ALL_CUSTOMERS_KEY
          ? currentCust
          : undefined
      onSwitchAnchor({
        anchorKind: 'contract',
        anchorId: folioContractId,
        label,
        customerKey: nextCustomerKey,
      })
    },
    [onSwitchAnchor, payload, anchor],
  )

  const switchToDeal = useCallback(
    (subBusinessId: string, label: string) => {
      const currentCust = payload?.anchor.customerKey ?? anchor?.customerKey
      onSwitchAnchor({
        anchorKind: 'deal',
        anchorId: subBusinessId,
        label,
        customerKey: currentCust && currentCust !== ALL_CUSTOMERS_KEY ? currentCust : undefined,
      })
    },
    [onSwitchAnchor, payload, anchor],
  )

  const switchToBatch = useCallback(
    (dispatchBatchId: string, label: string) => {
      const currentCust = payload?.anchor.customerKey ?? anchor?.customerKey
      onSwitchAnchor({
        anchorKind: 'batch',
        anchorId: dispatchBatchId,
        label,
        customerKey: currentCust && currentCust !== ALL_CUSTOMERS_KEY ? currentCust : undefined,
      })
    },
    [onSwitchAnchor, payload, anchor],
  )

  const getItemFocusClass = (nodeId: string): string => {
    if (!focusGraph) return ''
    if (selectedNodeId === nodeId) return 'is-selected'
    return focusGraph.linkedIds.has(nodeId) ? 'is-linked' : 'is-dimmed'
  }

  const renderRightBadge = (
    nodeId: string,
    defaultText: string,
    defaultTone: 'ok' | 'brand' | 'warning' | 'muted',
  ) => {
    if (selectedNodeId === nodeId) {
      return (
        <span className="cbp-ln-tag cbp-ln-tag--focus" data-testid={`cbp-ln-focus-badge-${nodeId}`}>
          当前聚焦 ×
        </span>
      )
    }
    const rel = focusGraph?.relationBadges.get(nodeId)
    if (rel) {
      return (
        <span
          className={`cbp-ln-tag cbp-ln-tag--${rel.tone}`}
          data-testid={`cbp-ln-rel-badge-${nodeId}`}
        >
          {rel.text}
        </span>
      )
    }
    return <span className={`cbp-ln-tag cbp-ln-tag--${defaultTone}`}>{defaultText}</span>
  }

  const renderUpstreamRow = (node: LineageUpstreamPurchaseNode) => {
    const addKey = `up-add:${node.nodeId}`
    const destKey = `up-dest:${node.nodeId}`
    const addOpen = Boolean(expandedCards[addKey])
    const destOpen = Boolean(expandedCards[destKey])
    const totalDestCount = node.otherDestinations.length + node.outOfScopeDestinationCount
    const isSelected = selectedNodeId === node.nodeId
    const focusClass = getItemFocusClass(node.nodeId)
    const primaryTitle = node.title || node.code
    const defaultBadge = getPurchaseDefaultBadge(node, batchCountByUpstreamId.get(node.nodeId) ?? 0)

    const agreedLabel =
      node.agreedTon !== null
        ? fmtTon(node.agreedTon)
        : node.agreedQuantity !== null && node.agreedUnit
          ? formatQuantity(node.agreedQuantity, { scale: 2, trimZeros: true, unit: node.agreedUnit })
          : MISSING_VALUE
    const amountLabel =
      node.totalTaxInclusiveAmount !== null && node.currency
        ? formatMoney(node.totalTaxInclusiveAmount, { currency: node.currency, scale: 2 })
        : MISSING_VALUE
    const progressPct =
      node.kind === 'purchase_contract' &&
      node.agreedTon !== null &&
      node.agreedTon > 0 &&
      node.linkedFulfilledTon !== null &&
      node.linkedFulfilledTon > 0
        ? Math.min(100, Math.max(4, (node.linkedFulfilledTon / node.agreedTon) * 100))
        : 0

    const hasActions =
      node.relatedAddendums.length > 0 ||
      totalDestCount > 0 ||
      Boolean(!node.isAnchor && node.folioContractId)

    return (
      <article
        key={node.nodeId}
        role="button"
        tabIndex={0}
        aria-pressed={isSelected}
        data-testid={`cbp-lineage-node-${node.nodeId}`}
        data-card-id={node.nodeId}
        onClick={() => toggleSelectNode(node.nodeId)}
        onKeyDown={handleCardKeyDown(node.nodeId)}
        className={['cbp-ln-item', focusClass].filter(Boolean).join(' ')}
      >
        <div className="cbp-ln-item__top">
          <div className="cbp-ln-item__title" title={primaryTitle}>
            <span
              className={`cbp-ln-role ${node.kind === 'warehouse_pool' ? 'cbp-ln-role--wh' : 'cbp-ln-role--pur'}`}
              aria-hidden="true"
            >
              {node.kind === 'warehouse_pool' ? '仓' : '采'}
            </span>
            <span className="cbp-ln-item__title-text">{primaryTitle}</span>
          </div>
          <div className="cbp-ln-item__badge-slot">
            {renderRightBadge(node.nodeId, defaultBadge.text, defaultBadge.tone)}
          </div>
        </div>

        <div className="cbp-ln-item__sub">
          {node.kind === 'warehouse_pool' ? (
            <span>自有现货库存池（未指定采购单）</span>
          ) : (
            <>
              <span>供应商：{node.supplierNames.length > 0 ? node.supplierNames.join('、') : MISSING_VALUE}</span>
              <span aria-hidden="true">·</span>
              <span className="cbp-ln-mono">{node.code}</span>
            </>
          )}
        </div>

        {node.kind === 'purchase_contract' ? (
          <>
            <div className="cbp-ln-item__metrics">
              <span className="cbp-ln-item__metric-left">
                <span>
                  已提{' '}
                  <strong className="cbp-num">
                    {node.linkedFulfilledTon !== null ? fmtTon(node.linkedFulfilledTon) : MISSING_VALUE}
                  </strong>
                </span>
                <span className="cbp-muted"> / 总额度 {agreedLabel}</span>
                {node.linkedPlannedQty !== null ? (
                  <span className="cbp-muted">
                    {' '}
                    · 提前锁量{' '}
                    <strong className="cbp-num">
                      {formatQuantity(node.linkedPlannedQty, {
                        scale: 2,
                        trimZeros: true,
                        unit: node.linkedPlannedUnit ?? '',
                      })}
                    </strong>
                  </span>
                ) : null}
              </span>
              <strong className="cbp-num cbp-ln-item__amount">{amountLabel}</strong>
            </div>

            {progressPct > 0 ? (
              <div className="cbp-ln-item__bar" aria-hidden="true">
                <i style={{ width: `${progressPct}%` }} />
              </div>
            ) : null}
          </>
        ) : null}

        {hasActions ? (
          <div className="cbp-ln-item__actions" onClick={stopCardToggle}>
            {node.relatedAddendums.length > 0 ? (
              <button
                type="button"
                className="cbp-ln-text-action"
                onClick={(e) => {
                  stopCardToggle(e)
                  toggleCardSection(addKey)
                }}
              >
                {addOpen ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
                <span>补充协议 ({node.relatedAddendums.length})</span>
              </button>
            ) : null}
            {totalDestCount > 0 ? (
              <button
                type="button"
                className="cbp-ln-text-action"
                data-testid={`cbp-ln-dest-toggle-${node.nodeId}`}
                onClick={(e) => {
                  stopCardToggle(e)
                  toggleCardSection(destKey)
                }}
              >
                {destOpen ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
                <span>看供给了谁 ({totalDestCount})</span>
              </button>
            ) : null}
            {!node.isAnchor && node.folioContractId ? (
              <button
                type="button"
                className="cbp-ln-text-action cbp-ln-text-action--push"
                data-testid={`cbp-ln-reanchor-${node.nodeId}`}
                onClick={(e) => {
                  stopCardToggle(e)
                  switchToContract(node.folioContractId!, node.title || node.code)
                }}
              >
                <span>切换到此单全貌</span>
                <ArrowUpRight size={11} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : null}

        {addOpen && node.relatedAddendums.length > 0 ? (
          <div className="cbp-ln-inline-expand" onClick={stopCardToggle}>
            <div className="cbp-ln-inline-expand__head">主合同与补充协议</div>
            {node.relatedAddendums.map((add) => (
              <div key={add.folioContractId} className="cbp-ln-inline-expand__row">
                <div className="cbp-ln-inline-expand__main">
                  <span className="cbp-ln-mono">{add.code}</span>
                  <span>{add.title}</span>
                  <span className="cbp-muted">
                    {add.addendumMode === 'override'
                      ? '改价/改量（替代原单）'
                      : add.addendumMode === 'incremental'
                        ? '追加数量'
                        : '主合同'}
                  </span>
                </div>
                <span className="cbp-num">
                  {add.agreedTon !== null ? fmtTon(add.agreedTon) : MISSING_VALUE}
                </span>
              </div>
            ))}
          </div>
        ) : null}

        {destOpen && totalDestCount > 0 ? (
          <div
            className="cbp-ln-inline-expand"
            data-testid={`cbp-ln-dest-panel-${node.nodeId}`}
            onClick={stopCardToggle}
          >
            <div className="cbp-ln-inline-expand__head">这份采购供给了哪些销售单</div>
            {node.otherDestinations.map((dest) => (
              <div key={dest.folioContractId} className="cbp-ln-inline-expand__row">
                <div className="cbp-ln-inline-expand__main">
                  <button
                    type="button"
                    className="cbp-ln-link-btn"
                    onClick={(e) => {
                      stopCardToggle(e)
                      switchToContract(dest.folioContractId, dest.title || dest.code, dest.inCurrentCustomer)
                    }}
                  >
                    {dest.title || dest.code}
                  </button>
                  <span className="cbp-muted">{dest.customerName || MISSING_VALUE}</span>
                </div>
                <span className="cbp-num">
                  {dest.fulfilledTon !== null
                    ? `已发货 ${fmtTon(dest.fulfilledTon)}`
                    : dest.plannedQuantity !== null
                      ? `提前锁量 ${formatQuantity(dest.plannedQuantity, {
                          scale: 2,
                          trimZeros: true,
                          unit: dest.plannedUnit ?? '',
                        })}`
                      : '已绑定'}
                </span>
              </div>
            ))}
            {node.outOfScopeDestinationCount > 0 ? (
              <div className="cbp-ln-masked-note" data-testid={`cbp-ln-dest-masked-${node.nodeId}`}>
                另有 {node.outOfScopeDestinationCount} 笔其他客户订单（不在当前查看范围）
              </div>
            ) : null}
          </div>
        ) : null}
      </article>
    )
  }

  const renderBatchRow = (batch: LineageFulfillmentBatchNode) => {
    const costKey = `batch-cost:${batch.nodeId}`
    const costOpen = Boolean(expandedCards[costKey])
    const isSelected = selectedNodeId === batch.nodeId
    const focusClass = getItemFocusClass(batch.nodeId)

    const isMaskedOnlySale =
      batch.saleAllocations.length === 0 && batch.maskedSaleAllocationCount > 0
    const warehouseTitle =
      batch.shipToWarehouseName || (isMaskedOnlySale ? '其他客户收货仓' : '未填送货仓')
    const orderedQtyText =
      batch.orderedQtyTon !== null
        ? fmtTon(batch.orderedQtyTon)
        : batch.orderedBoxQty !== null
          ? formatQuantity(batch.orderedBoxQty, {
              scale: 2,
              trimZeros: true,
              unit: batch.packageUnit || '箱',
            })
          : MISSING_VALUE
    const batchMainTitle = `${warehouseTitle} · ${orderedQtyText}`
    const defaultStatusText = FULFILLMENT_STATUS_LABELS[batch.fulfillmentStatus] ?? batch.fulfillmentStatus
    const defaultStatusTone = getBatchStatusTone(batch.fulfillmentStatus)

    const purchaseLineParts: string[] = batch.purchaseAllocations.map(formatAllocationDisplay)
    if (purchaseLineParts.length === 0 && batch.maskedPurchaseAllocationCount === 0) {
      purchaseLineParts.push(
        batch.shipFromWarehouseName ? `现货仓直发：${batch.shipFromWarehouseName}` : MISSING_VALUE,
      )
    }
    if (batch.maskedPurchaseAllocationCount > 0) {
      purchaseLineParts.push(`另拼 ${batch.maskedPurchaseAllocationCount} 笔其他客户采购`)
    }

    const saleLineParts: string[] = batch.saleAllocations.map(formatAllocationDisplay)
    if (saleLineParts.length === 0 && batch.maskedSaleAllocationCount === 0) {
      saleLineParts.push(MISSING_VALUE)
    }
    if (batch.maskedSaleAllocationCount > 0) {
      saleLineParts.push(`另拼 ${batch.maskedSaleAllocationCount} 笔其他客户货物`)
    }

    const receivedText = batch.receivedQtyTon !== null ? fmtTon(batch.receivedQtyTon) : MISSING_VALUE
    const costSummaryText =
      batch.costCount > 0
        ? batch.costsByCurrency.length > 0
          ? `费用 ${batch.costsByCurrency.map((c) => formatMoney(c.amount, { currency: c.currency, scale: 2 })).join(' / ')}`
          : `费用 ${batch.costCount} 笔`
        : `费用 ${MISSING_VALUE}`

    const hasActions = batch.costItems.length > 0 || Boolean(!batch.isAnchor && batch.dispatchBatchId)

    return (
      <article
        key={batch.nodeId}
        role="button"
        tabIndex={0}
        aria-pressed={isSelected}
        data-testid={`cbp-lineage-node-${batch.nodeId}`}
        data-card-id={batch.nodeId}
        onClick={() => toggleSelectNode(batch.nodeId)}
        onKeyDown={handleCardKeyDown(batch.nodeId)}
        className={['cbp-ln-item', focusClass].filter(Boolean).join(' ')}
      >
        <div className="cbp-ln-item__top">
          <div className="cbp-ln-item__title" title={batchMainTitle}>
            <span className="cbp-ln-role cbp-ln-role--bat" aria-hidden="true">
              送
            </span>
            <span className="cbp-ln-item__title-text">
              {warehouseTitle} · <span className="cbp-num">{orderedQtyText}</span>
            </span>
          </div>
          <div className="cbp-ln-item__badge-slot">
            {renderRightBadge(batch.nodeId, defaultStatusText, defaultStatusTone)}
          </div>
        </div>

        <div className="cbp-ln-item__sub">
          {batch.dispatchDate ? (
            <>
              <span>{formatDate(batch.dispatchDate, { timeZone: 'Asia/Shanghai' })}</span>
              <span aria-hidden="true">·</span>
            </>
          ) : null}
          <span>{batch.productName}</span>
          {batch.vehicleNumber ? (
            <>
              <span aria-hidden="true">·</span>
              <span>车牌 {batch.vehicleNumber}</span>
            </>
          ) : null}
          <span aria-hidden="true">·</span>
          <span className="cbp-ln-mono">{batch.batchCode}</span>
        </div>

        <div className="cbp-ln-inline-route">
          <div>
            <span className="cbp-muted">买进合同：</span>
            <span>{purchaseLineParts.join('、')}</span>
          </div>
          <div>
            <span className="cbp-muted">卖出合同：</span>
            <span>{saleLineParts.join('；')}</span>
          </div>
          <div>
            <span className="cbp-muted">实收 / 费用：</span>
            <span className="cbp-num">
              实收 {receivedText} · {costSummaryText}
            </span>
          </div>
        </div>

        {hasActions ? (
          <div className="cbp-ln-item__actions" onClick={stopCardToggle}>
            {batch.costItems.length > 0 ? (
              <button
                type="button"
                className="cbp-ln-text-action"
                data-testid={`cbp-ln-batch-split-toggle-${batch.nodeId}`}
                onClick={(e) => {
                  stopCardToggle(e)
                  toggleCardSection(costKey)
                }}
              >
                {costOpen ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
                <span>费用明细 ({batch.costItems.length})</span>
              </button>
            ) : null}
            {!batch.isAnchor && batch.dispatchBatchId ? (
              <button
                type="button"
                className="cbp-ln-text-action cbp-ln-text-action--push"
                data-testid={`cbp-ln-reanchor-${batch.nodeId}`}
                onClick={(e) => {
                  stopCardToggle(e)
                  switchToBatch(batch.dispatchBatchId!, batch.shipToWarehouseName || batch.batchCode)
                }}
              >
                <span>切换到此单全貌</span>
                <ArrowUpRight size={11} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : null}

        {costOpen && batch.costItems.length > 0 ? (
          <div
            className="cbp-ln-inline-expand"
            data-testid={`cbp-ln-batch-split-panel-${batch.nodeId}`}
            onClick={stopCardToggle}
          >
            <div className="cbp-ln-inline-expand__head">本车运费与杂费</div>
            {batch.costItems.map((ci) => (
              <div key={ci.id} className="cbp-ln-inline-expand__row">
                <div className="cbp-ln-inline-expand__main">
                  <span className="cbp-ln-mono">{ci.code || ci.label}</span>
                  <span>{COST_TYPE_LABELS[ci.costType] ?? ci.costType}</span>
                  <span className="cbp-muted">{BORNE_BY_LABELS[ci.borneBy]}承担</span>
                </div>
                <strong className="cbp-num">
                  {ci.scopedAmount !== null
                    ? formatMoney(ci.scopedAmount, { currency: ci.currency, scale: 2 })
                    : MISSING_VALUE}
                </strong>
              </div>
            ))}
          </div>
        ) : null}
      </article>
    )
  }

  const renderSaleRow = (node: LineageDownstreamSaleNode) => {
    const addKey = `sale-add:${node.nodeId}`
    const addOpen = Boolean(expandedCards[addKey])
    const isSelected = selectedNodeId === node.nodeId
    const focusClass = getItemFocusClass(node.nodeId)
    const primaryTitle = node.title || node.code
    const defaultBadge = getSaleDefaultBadge(node)

    const agreedLabel =
      node.agreedTon !== null
        ? fmtTon(node.agreedTon)
        : node.isFrameworkUnlimited
          ? '框架不限量'
          : node.agreedQuantity !== null && node.agreedUnit
            ? formatQuantity(node.agreedQuantity, { scale: 2, trimZeros: true, unit: node.agreedUnit })
            : MISSING_VALUE
    const amountLabel =
      node.totalTaxInclusiveAmount !== null && node.currency
        ? formatMoney(node.totalTaxInclusiveAmount, { currency: node.currency, scale: 2 })
        : MISSING_VALUE
    const isUnshipped =
      node.orderCount === 0 &&
      node.inTransitTon === 0 &&
      node.receivedTon === 0 &&
      node.pendingPickupTon === 0
    const isUnshippedFramework =
      isUnshipped && (node.isFrameworkUnlimited || node.documentNature === 'framework')
    const fulfilledCombined = node.inTransitTon + node.receivedTon
    const progressPct =
      !isUnshipped && node.agreedTon !== null && node.agreedTon > 0 && fulfilledCombined > 0
        ? Math.min(100, Math.max(4, (fulfilledCombined / node.agreedTon) * 100))
        : 0

    const hasActions = node.relatedAddendums.length > 0 || !node.isAnchor

    const hasConcreteSaleCustomer = Boolean(
      node.customerKey &&
        (node.customerKey.startsWith('group:') || node.customerKey.startsWith('entity:')) &&
        node.customerDisplayName,
    )
    const showSaleCustomerBtn =
      hasConcreteSaleCustomer &&
      (payload?.attribution.customerKey === ALL_CUSTOMERS_KEY ||
        node.customerKey !== payload?.attribution.customerKey)

    return (
      <article
        key={node.nodeId}
        role="button"
        tabIndex={0}
        aria-pressed={isSelected}
        data-testid={`cbp-lineage-node-${node.nodeId}`}
        data-card-id={node.nodeId}
        onClick={() => toggleSelectNode(node.nodeId)}
        onKeyDown={handleCardKeyDown(node.nodeId)}
        className={['cbp-ln-item', focusClass].filter(Boolean).join(' ')}
      >
        <div className="cbp-ln-item__top">
          <div className="cbp-ln-item__title" title={primaryTitle}>
            <span className="cbp-ln-role cbp-ln-role--sal" aria-hidden="true">
              销
            </span>
            <span className="cbp-ln-item__title-text">{primaryTitle}</span>
          </div>
          <div className="cbp-ln-item__badge-slot">
            {renderRightBadge(node.nodeId, defaultBadge.text, defaultBadge.tone)}
          </div>
        </div>

        <div className="cbp-ln-item__sub">
          {showSaleCustomerBtn ? (
            <>
              <button
                type="button"
                className="cbp-ln-customer-chip"
                data-testid={`cbp-ln-sale-customer-${node.nodeId}`}
                onClick={(e) => {
                  stopCardToggle(e)
                  switchToCustomer(node.customerKey!, node.customerDisplayName!)
                }}
              >
                <span>{node.customerDisplayName}</span>
                <ArrowUpRight size={11} aria-hidden="true" />
              </button>
              <span aria-hidden="true">·</span>
            </>
          ) : null}
          <span>买方：{node.customerEntityNames.length > 0 ? node.customerEntityNames.join('、') : MISSING_VALUE}</span>
          <span aria-hidden="true">·</span>
          <span className="cbp-ln-mono">{node.code}</span>
        </div>

        <div className="cbp-ln-item__metrics">
          <span className="cbp-ln-item__metric-left">
            {isUnshippedFramework ? (
              <span className="cbp-muted">尚无排车发货记录（框架待排车）</span>
            ) : isUnshipped ? (
              <span className="cbp-muted">尚无排车发货记录 · 约定 {agreedLabel}</span>
            ) : (
              <>
                <span>
                  在途 <strong className="cbp-num">{fmtTon(node.inTransitTon)}</strong>
                </span>
                <span>
                  {' '}
                  · 实收 <strong className="cbp-num">{fmtTon(node.receivedTon)}</strong>
                </span>
                <span className="cbp-muted"> / {agreedLabel}</span>
              </>
            )}
          </span>
          <strong className="cbp-num cbp-ln-item__amount">{amountLabel}</strong>
        </div>

        {progressPct > 0 ? (
          <div className="cbp-ln-item__bar" aria-hidden="true">
            <i style={{ width: `${progressPct}%` }} />
          </div>
        ) : null}

        {hasActions ? (
          <div className="cbp-ln-item__actions" onClick={stopCardToggle}>
            {node.relatedAddendums.length > 0 ? (
              <button
                type="button"
                className="cbp-ln-text-action"
                data-testid={`cbp-ln-addendum-toggle-${node.nodeId}`}
                onClick={(e) => {
                  stopCardToggle(e)
                  toggleCardSection(addKey)
                }}
              >
                {addOpen ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
                <span>补充协议 ({node.relatedAddendums.length})</span>
              </button>
            ) : null}
            {!node.isAnchor ? (
              <button
                type="button"
                className="cbp-ln-text-action cbp-ln-text-action--push"
                data-testid={`cbp-ln-reanchor-${node.nodeId}`}
                onClick={(e) => {
                  stopCardToggle(e)
                  switchToContract(node.folioContractId, node.title || node.code)
                }}
              >
                <span>切换到此单全貌</span>
                <ArrowUpRight size={11} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : null}

        {addOpen && node.relatedAddendums.length > 0 ? (
          <div
            className="cbp-ln-inline-expand"
            data-testid={`cbp-ln-addendum-panel-${node.nodeId}`}
            onClick={stopCardToggle}
          >
            <div className="cbp-ln-inline-expand__head">主合同与补充协议</div>
            {node.relatedAddendums.map((add) => (
              <div key={add.folioContractId} className="cbp-ln-inline-expand__row">
                <div className="cbp-ln-inline-expand__main">
                  <button
                    type="button"
                    className="cbp-ln-link-btn"
                    onClick={(e) => {
                      stopCardToggle(e)
                      switchToContract(add.folioContractId, add.title || add.code)
                    }}
                  >
                    {add.title || add.code}
                  </button>
                  <span className="cbp-muted">
                    {add.addendumMode === 'override'
                      ? '改价/改量（替代原单）'
                      : add.addendumMode === 'incremental'
                        ? '追加数量'
                        : '主合同'}
                  </span>
                </div>
                <span className="cbp-num">
                  {add.agreedTon !== null ? fmtTon(add.agreedTon) : MISSING_VALUE}
                  {add.totalTaxInclusiveAmount && add.currency
                    ? ` · ${formatMoney(add.totalTaxInclusiveAmount, { currency: add.currency, scale: 2 })}`
                    : ''}
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </article>
    )
  }

  const renderCostDrawerRow = (cost: LineageCostBrief) => {
    const targetText =
      cost.allocationLines.length > 0
        ? cost.allocationLines
            .map((al) => {
              const code = al.batchCode || MISSING_VALUE
              return al.contractCodes.length > 0 ? `${code}（${al.contractCodes.join('、')}）` : code
            })
            .join('；')
        : cost.sourceScope === 'deal_bundle'
          ? '整块业务公摊'
          : '单合同费用'
    return (
      <div key={cost.id} className="cbp-ln-cost-drawer__item">
        <div className="cbp-ln-cost-drawer__row">
          <span className="cbp-ln-mono">{cost.code || cost.label}</span>
          <strong>{COST_TYPE_LABELS[cost.costType] ?? cost.costType}</strong>
          <span className="cbp-ln-cost-drawer__target" title={targetText}>
            {targetText}
          </span>
          <span className="cbp-muted">{BORNE_BY_LABELS[cost.borneBy]}承担</span>
          <strong className="cbp-num cbp-ln-cost-drawer__amount">
            {cost.scopedAmount !== null
              ? formatMoney(cost.scopedAmount, { currency: cost.currency, scale: 2 })
              : MISSING_VALUE}
          </strong>
        </div>
        {cost.maskedAllocationCount > 0 ? (
          <div className="cbp-ln-masked-note">
            同车另拼有 {cost.maskedAllocationCount} 笔其他客户货物，此处仅计当前查看范围金额
          </div>
        ) : null}
      </div>
    )
  }

  const hubItemsCount = filteredBatches.length + filteredSupplyPlans.length + filteredBridges.length
  const hubSummaryText = useMemo(() => {
    if (!payload) return '0 单'
    const parts = [`${filteredBatches.length} 单`]
    if (filteredSupplyPlans.length > 0) parts.push(`${filteredSupplyPlans.length} 锁量`)
    if (filteredBridges.length > 0) parts.push(`${filteredBridges.length} 绑定`)
    return parts.join(' · ')
  }, [payload, filteredBatches.length, filteredSupplyPlans.length, filteredBridges.length])

  const isAllCustomersOverview =
    Boolean(payload) &&
    payload!.anchor.anchorKind === 'customer' &&
    payload!.anchor.anchorId === ALL_CUSTOMERS_KEY

  const isCrossCustomerDocAnchor =
    Boolean(payload) &&
    (payload!.anchor.anchorKind === 'contract' || payload!.anchor.anchorKind === 'batch') &&
    payload!.attribution.customerKey === ALL_CUSTOMERS_KEY

  const hasCostInfo =
    Boolean(payload) &&
    (costCurrencySummary.length > 0 ||
      payload!.fulfillmentHub.costs.length > 0 ||
      payload!.fulfillmentHub.dealBundleCostCount > 0)

  const canSwitchToAllSubBusinesses =
    Boolean(payload) &&
    payload!.attribution.customerKey !== ALL_CUSTOMERS_KEY &&
    payload!.attribution.customerKey !== STOCKPILE_PURCHASE_BUCKET_KEY &&
    payload!.attribution.customerKey !== PENDING_ATTRIBUTION_BUCKET_KEY &&
    payload!.attribution.subBusinesses.length >= 2

  const renderAttributionBanner = () => {
    if (!payload || isAllCustomersOverview) return null

    // Mode B: Multi-customer / stockpile single-document anchor (38px slim 1-row bar)
    if (isCrossCustomerDocAnchor) {
      const involvedCustomers = payload.attribution.involvedCustomers ?? []
      const roleClass =
        payload.anchor.anchorKind === 'batch'
          ? 'cbp-ln-role--bat'
          : payload.anchor.contractKind === 'purchase'
            ? 'cbp-ln-role--pur'
            : payload.anchor.contractKind === 'sale'
              ? 'cbp-ln-role--sal'
              : 'cbp-ln-role--deal'
      const roleChar =
        payload.anchor.anchorKind === 'batch'
          ? '送'
          : payload.anchor.contractKind === 'purchase'
            ? '采'
            : payload.anchor.contractKind === 'sale'
              ? '销'
              : '单'

      return (
        <section
          className="cbp-ln-attr-panel cbp-ln-attr-panel--slim"
          data-testid="cbp-ln-customer-ledger"
          aria-label="单据归属说明"
        >
          <div className={['cbp-ln-attr-panel__top', showHubCosts ? 'has-below' : ''].filter(Boolean).join(' ')}>
            <div className="cbp-ln-attr-customer">
              <span className={`cbp-ln-role ${roleClass}`} aria-hidden="true">
                {roleChar}
              </span>
              <span className="cbp-ln-attr-customer__meta">当前单据：</span>
              <strong
                className="cbp-ln-attr-customer__name cbp-ln-ellipsis"
                title={payload.anchor.title}
                data-testid="cbp-ln-anchor-summary"
              >
                {payload.anchor.title}
              </strong>
              {involvedCustomers.length >= 2 ? (
                <>
                  <span className="cbp-ln-attr-customer__meta">
                    · 涉及 {involvedCustomers.length} 家客户：
                  </span>
                  <span className="cbp-ln-involved-customers">
                    {involvedCustomers.map((ic) => (
                      <button
                        key={ic.customerKey}
                        type="button"
                        className="cbp-ln-customer-link"
                        data-testid={`cbp-ln-involved-customer-${ic.customerKey}`}
                        onClick={() => switchToCustomer(ic.customerKey, ic.name)}
                      >
                        <span>{ic.name}</span>
                        <ArrowUpRight size={11} aria-hidden="true" />
                      </button>
                    ))}
                  </span>
                </>
              ) : (
                <span className="cbp-ln-attr-customer__meta" data-testid="cbp-ln-stockpile-hint">
                  · 备货采购（暂未关联下游客户）
                </span>
              )}
            </div>

            {hasCostInfo ? (
              <div className="cbp-ln-attr-totals">
                {costCurrencySummary.length > 0 ? (
                  <span>
                    物流杂费：
                    <strong className="cbp-num">
                      {costCurrencySummary
                        .map((c) => formatMoney(c.amount, { currency: c.currency, scale: 2 }))
                        .join(' / ')}
                    </strong>
                  </span>
                ) : null}
                {payload.fulfillmentHub.costs.length > 0 || payload.fulfillmentHub.dealBundleCostCount > 0 ? (
                  <button
                    type="button"
                    className="cbp-ln-ghost-btn"
                    data-testid="cbp-ln-cost-drawer-toggle"
                    aria-expanded={showHubCosts}
                    onClick={() => setShowHubCosts((v) => !v)}
                  >
                    <span>
                      {showHubCosts ? '收起费用' : `看费用明细 (${payload.fulfillmentHub.costs.length})`}
                    </span>
                    {showHubCosts ? (
                      <ChevronUp size={13} aria-hidden="true" />
                    ) : (
                      <ChevronDown size={13} aria-hidden="true" />
                    )}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          {showHubCosts ? (
            <div className="cbp-ln-cost-drawer" data-testid="cbp-ln-cost-drawer">
              {payload.fulfillmentHub.costs.length > 0 ? (
                payload.fulfillmentHub.costs.map(renderCostDrawerRow)
              ) : (
                <div className="cbp-muted">当前范围暂无已登记明细费用</div>
              )}
              {payload.fulfillmentHub.dealBundleCostCount > 0 ? (
                <div className="cbp-ln-masked-note">
                  另含 {payload.fulfillmentHub.dealBundleCostCount} 笔整块业务公摊费（切换客户或子业务可看全部）
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      )
    }

    // Mode C & D: Single-customer ultra-slim banner (1 row for <=1 sub-business; + 34px underline tabs for >=2)
    const entityNames = payload.attribution.entityNames
    const subBusinesses = payload.attribution.subBusinesses
    const hasMultipleSubBusinesses = subBusinesses.length >= 2
    const onlySubBusiness = subBusinesses.length === 1 ? subBusinesses[0]! : null
    const isDocAnchored = payload.anchor.anchorKind === 'contract' || payload.anchor.anchorKind === 'batch'
    const showSingleEntity = entityNames.length === 1 && entityNames[0] !== payload.attribution.name
    const showCollapsedEntities = entityNames.length >= 2
    const hasBelowTop =
      hasMultipleSubBusinesses || (showEntities && showCollapsedEntities) || showHubCosts

    return (
      <section className="cbp-ln-attr-panel" data-testid="cbp-ln-customer-ledger" aria-label="客户与业务归属">
        <div className={['cbp-ln-attr-panel__top', hasBelowTop ? 'has-below' : ''].filter(Boolean).join(' ')}>
          <div className="cbp-ln-attr-customer">
            <span className="cbp-ln-role cbp-ln-role--deal" aria-hidden="true">
              业
            </span>
            <strong className="cbp-ln-attr-customer__name">{payload.attribution.name}</strong>
            {payload.attribution.code ? (
              <span className="cbp-ln-mono">{payload.attribution.code}</span>
            ) : null}

            {showSingleEntity ? (
              <span className="cbp-ln-attr-customer__meta cbp-ln-ellipsis" title={entityNames[0]}>
                · 签约主体：{entityNames[0]}
              </span>
            ) : showCollapsedEntities ? (
              <>
                <span className="cbp-ln-attr-customer__sep" aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  className="cbp-ln-entities-trigger"
                  data-testid="cbp-ln-entities-toggle"
                  title={entityNames.join(' / ')}
                  aria-expanded={showEntities}
                  onClick={() => setShowEntities((v) => !v)}
                >
                  {entityNames.length} 家签约主体
                </button>
              </>
            ) : null}

            {onlySubBusiness ? (
              isDocAnchored ? (
                <>
                  <span className="cbp-ln-attr-customer__sep" aria-hidden="true">
                    ·
                  </span>
                  <button
                    type="button"
                    className="cbp-ln-inline-deal-btn"
                    data-testid={`cbp-ln-single-sub-${onlySubBusiness.subBusinessId}`}
                    onClick={() => switchToDeal(onlySubBusiness.subBusinessId, onlySubBusiness.name)}
                  >
                    业务：{onlySubBusiness.name}
                  </button>
                </>
              ) : (
                <span
                  className="cbp-ln-attr-customer__meta cbp-ln-ellipsis"
                  data-testid={`cbp-ln-single-sub-${onlySubBusiness.subBusinessId}`}
                  title={onlySubBusiness.name}
                >
                  · 业务：{onlySubBusiness.name}
                </span>
              )
            ) : null}

            {isDocAnchored ? (
              <span
                className="cbp-ln-attr-customer__meta cbp-ln-ellipsis"
                data-testid="cbp-ln-anchor-summary"
                title={payload.anchor.title}
              >
                · 单据：{payload.anchor.title}
              </span>
            ) : null}
          </div>

          <div className="cbp-ln-attr-totals">
            <span>
              总销量：
              <strong className="cbp-num">
                {payload.attribution.shareSummary.tonnage.totalTon !== null
                  ? fmtTon(payload.attribution.shareSummary.tonnage.totalTon)
                  : MISSING_VALUE}
              </strong>
            </span>
            <span>
              总签约额：
              <strong className="cbp-num">
                {payload.attribution.shareSummary.currencies.length > 0
                  ? payload.attribution.shareSummary.currencies
                      .map((c) => formatMoney(c.totalAmount, { currency: c.currency, scale: 2 }))
                      .join(' / ')
                  : MISSING_VALUE}
              </strong>
            </span>
            {hasCostInfo ? (
              <>
                {costCurrencySummary.length > 0 ? (
                  <span>
                    物流杂费：
                    <strong className="cbp-num">
                      {costCurrencySummary
                        .map((c) => formatMoney(c.amount, { currency: c.currency, scale: 2 }))
                        .join(' / ')}
                    </strong>
                  </span>
                ) : null}
                {payload.fulfillmentHub.costs.length > 0 || payload.fulfillmentHub.dealBundleCostCount > 0 ? (
                  <button
                    type="button"
                    className="cbp-ln-ghost-btn"
                    data-testid="cbp-ln-cost-drawer-toggle"
                    aria-expanded={showHubCosts}
                    onClick={() => setShowHubCosts((v) => !v)}
                  >
                    <span>
                      {showHubCosts ? '收起费用' : `看费用明细 (${payload.fulfillmentHub.costs.length})`}
                    </span>
                    {showHubCosts ? (
                      <ChevronUp size={13} aria-hidden="true" />
                    ) : (
                      <ChevronDown size={13} aria-hidden="true" />
                    )}
                  </button>
                ) : null}
              </>
            ) : null}
          </div>
        </div>

        {showEntities && showCollapsedEntities ? (
          <div className="cbp-ln-entities-panel" data-testid="cbp-ln-entities-panel">
            <span className="cbp-ln-entities-panel__label">签约主体（{entityNames.length} 家）：</span>
            <span className="cbp-ln-entities-panel__list">{entityNames.join(' · ')}</span>
          </div>
        ) : null}

        {hasMultipleSubBusinesses ? (
          <div className="cbp-ln-deal-tabs" role="tablist" aria-label="选择业务归属（子业务切换）">
            {canSwitchToAllSubBusinesses ? (
              <button
                type="button"
                role="tab"
                aria-selected={payload.anchor.anchorKind === 'customer'}
                data-testid="cbp-ln-sub-tab-all"
                className={`cbp-ln-deal-tab ${payload.anchor.anchorKind === 'customer' ? 'is-active' : ''}`}
                onClick={() =>
                  switchToCustomer(payload.attribution.customerKey, payload.attribution.name)
                }
              >
                <span className="cbp-ln-deal-tab__name">全部子业务 ({subBusinesses.length})</span>
              </button>
            ) : null}
            {subBusinesses.map((sub) => {
              const isActive =
                payload.anchor.anchorKind === 'deal' && payload.anchor.anchorId === sub.subBusinessId
              const isLinkedDeal =
                Boolean(focusGraph) && !isActive && focusGraph!.linkedSubBusinessIds.has(sub.subBusinessId)
              const tonText = sub.saleTon !== null ? fmtTon(sub.saleTon) : MISSING_VALUE
              const pctText =
                sub.saleTonSharePercent !== null
                  ? formatPercent(sub.saleTonSharePercent, { scale: 1, input: 'percent' })
                  : MISSING_VALUE
              return (
                <button
                  key={sub.nodeId}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  data-testid={`cbp-ln-sub-tab-${sub.subBusinessId}`}
                  className={[
                    'cbp-ln-deal-tab',
                    isActive ? 'is-active' : '',
                    isLinkedDeal ? 'is-linked-deal' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => switchToDeal(sub.subBusinessId, sub.name)}
                >
                  <span className="cbp-ln-deal-tab__name">{sub.name}</span>
                  <span className="cbp-ln-deal-tab__meta cbp-num">
                    {isLinkedDeal ? '← 归属' : `${tonText} (${pctText})`}
                  </span>
                </button>
              )
            })}
          </div>
        ) : null}

        {showHubCosts ? (
          <div className="cbp-ln-cost-drawer" data-testid="cbp-ln-cost-drawer">
            {payload.fulfillmentHub.costs.length > 0 ? (
              payload.fulfillmentHub.costs.map(renderCostDrawerRow)
            ) : (
              <div className="cbp-muted">当前范围暂无已登记明细费用</div>
            )}
            {payload.fulfillmentHub.dealBundleCostCount > 0 ? (
              <div className="cbp-ln-masked-note">
                另含 {payload.fulfillmentHub.dealBundleCostCount} 笔整块业务公摊费（切换上方子业务或「全部子业务」可看全部）
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    )
  }

  return (
    <div
      className={['cbp-ln-shell', variant === 'board' ? 'cbp-ln-shell--board' : ''].filter(Boolean).join(' ')}
      data-testid={variant === 'modal' ? 'cbp-lineage-modal-body' : 'cbp-lineage-board-canvas-shell'}
    >
      {loading && !payload ? (
        <LoadingState message="正在加载采购、发货、销售与业务归属信息..." />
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
          <div className="cbp-ln-stage" data-testid="cbp-lineage-canvas">
            {renderAttributionBanner()}

            {/* 3-Column Borderless Hairline Ledger (Zero Layout Shift on Selection!) */}
            <section className="cbp-ln-ledger-sheet" aria-label="三栏业务链路台账">
              {/* Column ①: 买进合同 / 现货仓 */}
              <div className="cbp-ln-ledger-col" data-ring="upstream">
                <header className="cbp-ln-ledger-col__head">
                  <span className="cbp-ln-ledger-col__title">
                    <span className="cbp-ln-role cbp-ln-role--pur" aria-hidden="true">
                      1
                    </span>
                    <span>买进合同 / 现货仓</span>
                  </span>
                  <span className="cbp-ln-ledger-col__summary cbp-num" data-testid="cbp-ln-col-count-1">
                    {filteredPurchases.length} 份
                  </span>
                </header>
                <div className="cbp-ln-ledger-list">
                  {filteredPurchases.length > 0 ? (
                    filteredPurchases.map(renderUpstreamRow)
                  ) : (
                    <div className="cbp-ln-ledger-empty">
                      {kw ? '没有匹配的买进合同或现货仓' : '暂无关联的买进合同或现货出库'}
                    </div>
                  )}
                </div>
              </div>

              {/* Column ②: 发货订单（按送货仓库）与费用 */}
              <div className="cbp-ln-ledger-col" data-ring="hub">
                <header className="cbp-ln-ledger-col__head">
                  <span className="cbp-ln-ledger-col__title">
                    <span className="cbp-ln-role cbp-ln-role--bat" aria-hidden="true">
                      2
                    </span>
                    <span>发货订单（按送货仓库）与费用</span>
                  </span>
                  <span className="cbp-ln-ledger-col__summary cbp-num" data-testid="cbp-ln-col-count-2">
                    {hubSummaryText}
                  </span>
                </header>
                <div className="cbp-ln-ledger-list">
                  {filteredBatches.map(renderBatchRow)}

                  {payload.fulfillmentHub.hasMoreBatches ? (
                    <div className="cbp-ln-load-more-row">
                      <Button
                        variant="secondary"
                        loading={loading}
                        data-testid="cbp-ln-load-more-batches"
                        onClick={() => setBatchLimit((n) => Math.min(50, n + 10))}
                      >
                        加载更多发货订单（已显示 {payload.fulfillmentHub.batches.length} /{' '}
                        {payload.fulfillmentHub.totalBatchCount} 单）
                      </Button>
                    </div>
                  ) : null}

                  {filteredSupplyPlans.map((plan) => {
                    const isSelected = selectedNodeId === plan.nodeId
                    const focusClass = getItemFocusClass(plan.nodeId)
                    const qtyText =
                      plan.plannedQuantity !== null
                        ? formatQuantity(plan.plannedQuantity, {
                            scale: 2,
                            trimZeros: true,
                            unit: plan.plannedUnit ?? '',
                          })
                        : MISSING_VALUE
                    return (
                      <article
                        key={plan.nodeId}
                        role="button"
                        tabIndex={0}
                        aria-pressed={isSelected}
                        data-testid={`cbp-lineage-node-${plan.nodeId}`}
                        data-card-id={plan.nodeId}
                        onClick={() => toggleSelectNode(plan.nodeId)}
                        onKeyDown={handleCardKeyDown(plan.nodeId)}
                        className={['cbp-ln-item', focusClass].filter(Boolean).join(' ')}
                      >
                        <div className="cbp-ln-item__top">
                          <div className="cbp-ln-item__title" title={`${plan.productName} · ${qtyText}`}>
                            <span className="cbp-ln-role cbp-ln-role--wh" aria-hidden="true">
                              锁
                            </span>
                            <span className="cbp-ln-item__title-text">
                              {plan.productName} · <span className="cbp-num">{qtyText}</span>
                            </span>
                          </div>
                          <div className="cbp-ln-item__badge-slot">
                            {renderRightBadge(plan.nodeId, '提前锁量（待发）', 'warning')}
                          </div>
                        </div>
                        <div className="cbp-ln-item__sub">
                          <span>{plan.deliveryMode === 'direct_ship' ? '直接发往客户' : '先入港口/仓库中转'}</span>
                          {plan.targetWarehouseName ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{plan.targetWarehouseName}</span>
                            </>
                          ) : null}
                          {plan.tierLabel ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>档位：{plan.tierLabel}</span>
                            </>
                          ) : null}
                        </div>
                      </article>
                    )
                  })}

                  {filteredBridges.map((bridge) => {
                    const isSelected = selectedNodeId === bridge.nodeId
                    const focusClass = getItemFocusClass(bridge.nodeId)
                    return (
                      <article
                        key={bridge.nodeId}
                        role="button"
                        tabIndex={0}
                        aria-pressed={isSelected}
                        data-testid={`cbp-lineage-node-${bridge.nodeId}`}
                        data-card-id={bridge.nodeId}
                        onClick={() => toggleSelectNode(bridge.nodeId)}
                        onKeyDown={handleCardKeyDown(bridge.nodeId)}
                        className={['cbp-ln-item', focusClass].filter(Boolean).join(' ')}
                      >
                        <div className="cbp-ln-item__top">
                          <div className="cbp-ln-item__title">
                            <span className="cbp-ln-role cbp-ln-role--deal" aria-hidden="true">
                              绑
                            </span>
                            <span className="cbp-ln-item__title-text">已绑定采销单</span>
                          </div>
                          <div className="cbp-ln-item__badge-slot">
                            {renderRightBadge(bridge.nodeId, '待排车', 'brand')}
                          </div>
                        </div>
                        <div className="cbp-ln-item__sub">
                          <span className="cbp-ln-mono">{bridge.purchaseContractCode}</span>
                          <span aria-hidden="true">➔</span>
                          <span className="cbp-ln-mono">{bridge.salesContractCode}</span>
                        </div>
                      </article>
                    )
                  })}

                  {hubItemsCount === 0 ? (
                    <div className="cbp-ln-ledger-empty">
                      {kw ? '没有匹配的发货订单或锁量' : '暂无发货订单或提前锁量'}
                    </div>
                  ) : null}
                </div>
              </div>

              {/* Column ③: 卖出合同（客户交付） */}
              <div className="cbp-ln-ledger-col" data-ring="downstream">
                <header className="cbp-ln-ledger-col__head">
                  <span className="cbp-ln-ledger-col__title">
                    <span className="cbp-ln-role cbp-ln-role--sal" aria-hidden="true">
                      3
                    </span>
                    <span>卖出合同（客户交付）</span>
                  </span>
                  <span className="cbp-ln-ledger-col__summary cbp-num" data-testid="cbp-ln-col-count-3">
                    {filteredSales.length} 份
                  </span>
                </header>
                <div className="cbp-ln-ledger-list">
                  {filteredSales.length > 0 ? (
                    filteredSales.map(renderSaleRow)
                  ) : (
                    <div className="cbp-ln-ledger-empty">
                      {kw ? '没有匹配的卖出合同' : '暂无关联的卖出合同'}
                    </div>
                  )}
                </div>
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  )
}
