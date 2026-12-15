import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  FileText,
} from 'lucide-react'
import { Button, CopyButton } from '@trada/ui/controls'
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
  type LineageBatchVehicleInfo,
  type LineageCostBrief,
  type LineageDownstreamSaleNode,
  type LineageEdge,
  type LineageFulfillmentBatchNode,
  type LineageOrderFulfillmentMode,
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
  /** Optional Pacta callback: jump to the draft workbench to edit a dispatch batch */
  onOpenDispatchBatch?: (dispatchBatchId: string) => void
  /** Optional callback invoked whenever a lineage payload finishes loading */
  onPayloadLoaded?: (payload: CustomerBusinessLineagePayload) => void
  /** Visual container mode: 'modal' caps scroll height, 'board' expands across the workspace */
  variant?: 'modal' | 'board'
  /** Keep-alive visibility flag */
  active?: boolean
  /** Optional contract status filter passed through to lineage queries (board mode) */
  statusFilter?: CustomerBusinessStatusFilter
  /** Optional fulfillment mode filter for middle-column orders */
  fulfillmentModeFilter?: 'all' | LineageOrderFulfillmentMode
  /** Optional live search query for filtering displayed rows across all 3 columns */
  searchQuery?: string
  emptyTitle?: string
  emptyMessage?: string
}

type ColumnIndex = 1 | 2 | 3
type LaneDensity = 'compact' | 'balanced' | 'deep'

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

const PICKUP_STATUS_LABELS: Record<string, string> = {
  pending_pickup: '待提货',
  picked_up: '已实提',
  cancelled: '已取消',
}

const RECEIPT_STATUS_LABELS: Record<string, string> = {
  pending_receipt: '待签收',
  received: '已实收一致',
  partial_return: '部分退货',
  rejected: '已拒收',
  received_with_variance: '实收有差额',
}

interface FulfillmentModeMeta {
  label: string
  shortLabel: string
  tagClass: string
  legRole: string
  legRoleLong: string
  fromRole: string
  toRole: string
}

function resolveBatchFulfillmentMode(batch: LineageFulfillmentBatchNode): LineageOrderFulfillmentMode {
  if (batch.fulfillmentMode) return batch.fulfillmentMode
  if (batch.businessType === 'transfer' || batch.businessType === 'sample') {
    return 'transfer_or_sample'
  }
  const hasPurchase = batch.purchaseAllocations.length > 0 || batch.maskedPurchaseAllocationCount > 0
  const hasSale = batch.saleAllocations.length > 0 || batch.maskedSaleAllocationCount > 0
  if (batch.businessType === 'stockpile' || (hasPurchase && !hasSale)) {
    return 'stockpile_inbound'
  }
  const hasWarehousePoolMwac =
    batch.purchaseAllocations.some((a) => a.costSourceMode === 'warehouse_pool_mwac') ||
    batch.saleAllocations.some((a) => a.costSourceMode === 'warehouse_pool_mwac')
  if ((batch.shipFromWarehouseKind === 'xsy_port_warehouse' && !hasPurchase) || hasWarehousePoolMwac) {
    return 'warehouse_outbound'
  }
  return 'direct_ship'
}

function getFulfillmentModeMeta(
  mode: LineageOrderFulfillmentMode,
  businessType: string | null | undefined,
): FulfillmentModeMeta {
  if (mode === 'stockpile_inbound') {
    return {
      label: '提货入仓',
      shortLabel: '入仓',
      tagClass: 'cbp-kind-tag--pickup',
      legRole: '提货车',
      legRoleLong: '提货车（前程入仓）',
      fromRole: '提货点（供应商/工厂）',
      toRole: '入库目的地（备库仓）',
    }
  }
  if (mode === 'warehouse_outbound') {
    return {
      label: '备库出仓送货',
      shortLabel: '出仓',
      tagClass: 'cbp-kind-tag--outbound',
      legRole: '送货车',
      legRoleLong: '送货车（与前程提货不同车）',
      fromRole: '出库仓（备库中转仓）',
      toRole: '客户收货仓',
    }
  }
  if (mode === 'transfer_or_sample') {
    if (businessType === 'sample') {
      return {
        label: '样品寄送',
        shortLabel: '样品',
        tagClass: 'cbp-kind-tag--transfer',
        legRole: '调拨车辆',
        legRoleLong: '样品发运车辆',
        fromRole: '发出仓库',
        toRole: '样品收货地',
      }
    }
    return {
      label: '移库调拨',
      shortLabel: '调拨',
      tagClass: 'cbp-kind-tag--transfer',
      legRole: '调拨车辆',
      legRoleLong: '仓间调拨专车',
      fromRole: '调出仓库',
      toRole: '调入仓库',
    }
  }
  return {
    label: '采销同车直发',
    shortLabel: '直发',
    tagClass: 'cbp-kind-tag--direct',
    legRole: '全程同车',
    legRoleLong: '全程同车直达',
    fromRole: '提货点（直发装车）',
    toRole: '客户收货仓（一车直达）',
  }
}

function buildBatchRouteTitle(
  batch: LineageFulfillmentBatchNode,
  mode: LineageOrderFulfillmentMode,
): string {
  const isMaskedOnlySale = batch.saleAllocations.length === 0 && batch.maskedSaleAllocationCount > 0
  const from = batch.shipFromWarehouseName?.trim() || null
  const to = batch.shipToWarehouseName?.trim() || (isMaskedOnlySale ? '其他客户收货仓' : null)

  if (mode === 'stockpile_inbound') {
    if (from && to) return `${from} → 入${to}`
    if (to) return `提货入 ${to}`
    if (from) return `${from} → 提货入仓`
    return `提货入仓 · ${batch.batchCode}`
  }
  if (mode === 'warehouse_outbound') {
    if (from && to) return `${from} → 送${to}`
    if (to) return `备库出仓 → 送${to}`
    if (from) return `${from} → 出仓送货`
    return `备库出仓送货 · ${batch.batchCode}`
  }
  if (mode === 'transfer_or_sample') {
    if (batch.businessType === 'sample') {
      if (from && to) return `${from} → 寄样${to}`
      if (to) return `样品寄送 → ${to}`
      return `样品寄送 · ${batch.batchCode}`
    }
    if (from && to) return `${from} → 调拨${to}`
    if (to) return `移库调拨 → ${to}`
    if (from) return `${from} → 移库调拨`
    return `移库调拨 · ${batch.batchCode}`
  }
  if (from && to) return `${from} → 直发${to}`
  if (to) return `直发 ${to}`
  if (from) return `${from} → 直发客户`
  return `采销直发 · ${batch.batchCode}`
}

function resolveBatchVehicles(batch: LineageFulfillmentBatchNode): LineageBatchVehicleInfo[] {
  if (batch.vehicles && batch.vehicles.length > 0) return batch.vehicles
  if (batch.vehicleNumber) {
    return [
      {
        id: `legacy:${batch.nodeId}`,
        code: batch.vehicleGroupCode,
        vehicleNumber: batch.vehicleNumber,
        vehicleType: null,
        driverName: null,
        driverPhone: null,
        externalSharedTonnage: null,
        isAssignedToLine: true,
      },
    ]
  }
  return []
}

function summarizeAllocList(
  allocs: PanoramaOrderContractAllocation[],
  maskedCount: number,
  unit: string,
): { names: string; qtyText: string } {
  const nameParts = allocs.map((a) => a.contractTitle || a.contractCode || MISSING_VALUE)
  if (maskedCount > 0) {
    nameParts.push(`含 ${maskedCount} 笔范围外配货`)
  }
  if (allocs.length === 0) {
    return { names: nameParts.join('；'), qtyText: MISSING_VALUE }
  }
  let tonSum = 0
  let allHaveTon = true
  let boxSum = 0
  let allHaveBox = true
  for (const a of allocs) {
    const t = allocPrimaryTon(a)
    if (t === null) allHaveTon = false
    else tonSum += t
    const b = a.receivedBoxQty ?? a.pickupBoxQty ?? a.orderedBoxQty
    if (b === null || !Number.isFinite(b)) allHaveBox = false
    else boxSum += b
  }
  const qtyText =
    maskedCount > 0
      ? MISSING_VALUE
      : allHaveTon
        ? fmtTon(tonSum)
        : allHaveBox
          ? formatQuantity(boxSum, { scale: 2, trimZeros: true, unit })
          : MISSING_VALUE
  return { names: nameParts.join('、'), qtyText }
}

function formatQtyPair(
  ton: number | null | undefined,
  box: number | null | undefined,
  unit: string,
): { main: string; sub: string | null } {
  const hasTon = ton !== null && ton !== undefined && Number.isFinite(ton)
  const hasBox = box !== null && box !== undefined && Number.isFinite(box)
  if (hasTon) {
    return {
      main: fmtTon(ton),
      sub: hasBox ? formatQuantity(box, { scale: 2, trimZeros: true, unit }) : null,
    }
  }
  if (hasBox) {
    return {
      main: formatQuantity(box, { scale: 2, trimZeros: true, unit }),
      sub: null,
    }
  }
  return { main: MISSING_VALUE, sub: null }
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
  onOpenDispatchBatch,
  onPayloadLoaded,
  variant = 'modal',
  active = true,
  statusFilter,
  fulfillmentModeFilter = 'all',
  searchQuery = '',
  emptyTitle = '暂无关联单据',
  emptyMessage = '当前筛选下没有找到关联的采购、发货或销售记录。',
}: CustomerBusinessLineageCanvasProps) {
  const [payload, setPayload] = useState<CustomerBusinessLineagePayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [batchLimit, setBatchLimit] = useState(10)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [zoomedLane, setZoomedLane] = useState<ColumnIndex | null>(2)
  const [expandedOrderIds, setExpandedOrderIds] = useState<Record<string, boolean>>({})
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
      setZoomedLane(2)
      setExpandedOrderIds({})
      return
    }
    setBatchLimit(10)
    setSelectedNodeId(null)
    setExpandedOrderIds({})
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

  const toggleZoomLane = useCallback((lane: ColumnIndex) => {
    setZoomedLane((prev) => (prev === lane ? null : lane))
  }, [])

  const toggleOrderDetail = useCallback((nodeId: string) => {
    setExpandedOrderIds((prev) => ({ ...prev, [nodeId]: !prev[nodeId] }))
  }, [])

  // Keyboard shortcuts: 1/2/3 toggle lane zoom (outside inputs), Escape restores 3-column balance then clears selection
  useEffect(() => {
    if (!active) return
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (variant === 'board' && document.querySelector('[role="dialog"], [aria-modal="true"]')) {
        return
      }
      const target = event.target as HTMLElement | null
      const isEditable =
        Boolean(target) &&
        (target!.matches('input, textarea, select') || target!.isContentEditable)
      if (isEditable) {
        if (event.key === 'Escape') {
          target!.blur()
        }
        return
      }
      if (event.key === '1' || event.key === '2' || event.key === '3') {
        toggleZoomLane(Number(event.key) as ColumnIndex)
        return
      }
      if (event.key === 'Escape') {
        if (zoomedLane !== null) {
          setZoomedLane(null)
        } else if (selectedNodeId) {
          setSelectedNodeId(null)
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [active, variant, zoomedLane, selectedNodeId, toggleZoomLane])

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
    return payload.fulfillmentHub.batches.filter((b) => {
      if (fulfillmentModeFilter !== 'all' && resolveBatchFulfillmentMode(b) !== fulfillmentModeFilter) {
        return false
      }
      if (!kw) return true
      const vehicleHay = (b.vehicles ?? [])
        .map((v) => `${v.vehicleNumber ?? ''} ${v.code ?? ''} ${v.driverName ?? ''} ${v.driverPhone ?? ''}`)
        .join(' ')
      const hay = [
        b.shipToWarehouseName ?? '',
        b.shipFromWarehouseName ?? '',
        b.batchCode,
        b.productName,
        b.vehicleNumber ?? '',
        b.receivingCompanyName ?? '',
        b.receiverName ?? '',
        vehicleHay,
        ...b.purchaseAllocations.map(
          (a) => `${a.contractTitle ?? ''} ${a.contractCode ?? ''} ${a.counterpartyName ?? ''}`,
        ),
        ...b.saleAllocations.map(
          (a) => `${a.contractTitle ?? ''} ${a.contractCode ?? ''} ${a.counterpartyName ?? ''}`,
        ),
      ]
        .join(' ')
        .toLowerCase()
      return hay.includes(kw)
    })
  }, [payload, fulfillmentModeFilter, kw])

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

  // Reverse-lookup batches hitting each upstream purchase / warehouse pool node (for Lane 1 deep view)
  const batchesByUpstreamNodeId = useMemo(() => {
    const map = new Map<
      string,
      Array<{
        batch: LineageFulfillmentBatchNode
        allocTon: number | null
        allocBox: number | null
      }>
    >()
    if (!payload) return map
    for (const node of payload.upstreamPurchases) {
      const matched: Array<{
        batch: LineageFulfillmentBatchNode
        allocTon: number | null
        allocBox: number | null
      }> = []
      const seenBatchIds = new Set<string>()
      for (const batch of payload.fulfillmentHub.batches) {
        const matchingAllocs = batch.purchaseAllocations.filter(
          (pa) =>
            (node.folioContractId && pa.folioContractId === node.folioContractId) ||
            (node.legalContractId && pa.legalContractId === node.legalContractId),
        )
        const matchingEdges = payload.edges.filter(
          (e) => e.fromNodeId === node.nodeId && e.toNodeId === batch.nodeId,
        )
        if (matchingAllocs.length === 0 && matchingEdges.length === 0) continue
        if (seenBatchIds.has(batch.nodeId)) continue
        seenBatchIds.add(batch.nodeId)

        let allocTon: number | null = null
        let allocBox: number | null = null
        if (matchingAllocs.length > 0) {
          let tonSum = 0
          let tonAllKnown = true
          let boxSum = 0
          let boxAllKnown = true
          for (const pa of matchingAllocs) {
            const t = allocPrimaryTon(pa)
            if (t === null) tonAllKnown = false
            else tonSum += t
            const b = pa.receivedBoxQty ?? pa.pickupBoxQty ?? pa.orderedBoxQty
            if (b === null || !Number.isFinite(b)) boxAllKnown = false
            else boxSum += b
          }
          allocTon = tonAllKnown ? round3(tonSum) : null
          allocBox = boxAllKnown ? boxSum : null
        } else {
          const edgeTon = parseTonFromEdgeLabel(matchingEdges[0]?.label ?? null)
          allocTon = edgeTon ?? (batch.receivedQtyTon ?? batch.pickupQtyTon ?? batch.orderedQtyTon)
          allocBox = batch.receivedBoxQty ?? batch.pickupBoxQty ?? batch.orderedBoxQty ?? null
        }
        matched.push({ batch, allocTon, allocBox })
      }
      map.set(node.nodeId, matched)
    }
    return map
  }, [payload])

  // Reverse-lookup batches hitting each downstream sale contract node (for Lane 3 deep view)
  const batchesBySaleNodeId = useMemo(() => {
    const map = new Map<
      string,
      Array<{
        batch: LineageFulfillmentBatchNode
        allocTon: number | null
        allocBox: number | null
      }>
    >()
    if (!payload) return map
    for (const node of payload.downstreamSales) {
      const matched: Array<{
        batch: LineageFulfillmentBatchNode
        allocTon: number | null
        allocBox: number | null
      }> = []
      const seenBatchIds = new Set<string>()
      for (const batch of payload.fulfillmentHub.batches) {
        const matchingAllocs = batch.saleAllocations.filter(
          (sa) =>
            sa.folioContractId === node.folioContractId ||
            (node.legalContractId && sa.legalContractId === node.legalContractId),
        )
        const matchingEdges = payload.edges.filter(
          (e) => e.fromNodeId === batch.nodeId && e.toNodeId === node.nodeId,
        )
        if (matchingAllocs.length === 0 && matchingEdges.length === 0) continue
        if (seenBatchIds.has(batch.nodeId)) continue
        seenBatchIds.add(batch.nodeId)

        let allocTon: number | null = null
        let allocBox: number | null = null
        if (matchingAllocs.length > 0) {
          let tonSum = 0
          let tonAllKnown = true
          let boxSum = 0
          let boxAllKnown = true
          for (const sa of matchingAllocs) {
            const t = allocPrimaryTon(sa)
            if (t === null) tonAllKnown = false
            else tonSum += t
            const b = sa.receivedBoxQty ?? sa.pickupBoxQty ?? sa.orderedBoxQty
            if (b === null || !Number.isFinite(b)) boxAllKnown = false
            else boxSum += b
          }
          allocTon = tonAllKnown ? round3(tonSum) : null
          allocBox = boxAllKnown ? boxSum : null
        } else {
          const edgeTon = parseTonFromEdgeLabel(matchingEdges[0]?.label ?? null)
          allocTon = edgeTon ?? (batch.receivedQtyTon ?? batch.pickupQtyTon ?? batch.orderedQtyTon)
          allocBox = batch.receivedBoxQty ?? batch.pickupBoxQty ?? batch.orderedBoxQty ?? null
        }
        matched.push({ batch, allocTon, allocBox })
      }
      map.set(node.nodeId, matched)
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

  const sortLinkedFirst = useCallback(
    <T extends { nodeId: string }>(items: T[], enabled: boolean): T[] => {
      if (!enabled || !selectedNodeId || !focusGraph) return items
      return [...items].sort((a, b) => {
        const rankA = a.nodeId === selectedNodeId ? 2 : focusGraph.linkedIds.has(a.nodeId) ? 1 : 0
        const rankB = b.nodeId === selectedNodeId ? 2 : focusGraph.linkedIds.has(b.nodeId) ? 1 : 0
        return rankB - rankA
      })
    },
    [selectedNodeId, focusGraph],
  )

  const renderUpstreamRow = (node: LineageUpstreamPurchaseNode, density: LaneDensity) => {
    const addKey = `up-add:${node.nodeId}`
    const destKey = `up-dest:${node.nodeId}`
    const addOpen = Boolean(expandedCards[addKey])
    const destOpen = Boolean(expandedCards[destKey])
    const totalDestCount = node.otherDestinations.length + node.outOfScopeDestinationCount
    const isSelected = selectedNodeId === node.nodeId
    const focusClass = getItemFocusClass(node.nodeId)
    const primaryTitle = node.title || node.code
    const defaultBadge = getPurchaseDefaultBadge(node, batchCountByUpstreamId.get(node.nodeId) ?? 0)

    const supplierText = node.supplierNames.length > 0 ? node.supplierNames.join('、') : MISSING_VALUE
    const ownEntityText = node.ownEntityNames.length > 0 ? node.ownEntityNames.join('、') : null
    const productText = node.productNames.length > 0 ? node.productNames.join(' / ') : MISSING_VALUE
    const agreedLabel =
      node.agreedTon !== null
        ? fmtTon(node.agreedTon)
        : node.agreedQuantity !== null && node.agreedUnit
          ? formatQuantity(node.agreedQuantity, { scale: 2, trimZeros: true, unit: node.agreedUnit })
          : MISSING_VALUE
    const agreedBoxSub =
      node.agreedTon !== null && node.agreedQuantity !== null && node.agreedUnit && node.agreedUnit !== '吨'
        ? formatQuantity(node.agreedQuantity, { scale: 2, trimZeros: true, unit: node.agreedUnit })
        : null
    const amountLabel =
      node.totalTaxInclusiveAmount !== null && node.currency
        ? formatMoney(node.totalTaxInclusiveAmount, { currency: node.currency, scale: 2 })
        : MISSING_VALUE

    const hasOverallFulfillment =
      node.inTransitTon !== undefined || node.receivedTon !== undefined
    const pickedTon = hasOverallFulfillment
      ? round3((node.inTransitTon ?? 0) + (node.receivedTon ?? 0))
      : (node.linkedFulfilledTon ?? 0)
    const isFramework = Boolean(node.isFrameworkUnlimited || node.documentNature === 'framework')
    const hasFiniteQuota =
      node.kind === 'purchase_contract' &&
      !isFramework &&
      node.agreedTon !== null &&
      node.agreedTon > 0
    const pickedPct = hasFiniteQuota
      ? Math.min(100, Math.max(0, (pickedTon / node.agreedTon!) * 100))
      : 0

    const hasActions =
      node.relatedAddendums.length > 0 ||
      totalDestCount > 0 ||
      Boolean(!node.isAnchor && node.folioContractId)

    if (density === 'compact') {
      const hasFocusOrRel = isSelected || Boolean(focusGraph?.relationBadges.has(node.nodeId))
      const compactProgText =
        node.kind === 'warehouse_pool'
          ? '现货库存池'
          : hasFiniteQuota
            ? `${formatQuantity(pickedTon, { scale: 1, trimZeros: true })} / ${fmtTon(node.agreedTon!)}`
            : pickedTon > 0
              ? `已提 ${fmtTon(pickedTon)}`
              : isFramework
                ? '框架不限量'
                : agreedLabel
      return (
        <article
          key={node.nodeId}
          role="button"
          tabIndex={0}
          aria-pressed={isSelected}
          data-testid={`cbp-lineage-node-${node.nodeId}`}
          data-card-id={node.nodeId}
          data-compact="true"
          onClick={(e) => {
            e.stopPropagation()
            toggleSelectNode(node.nodeId)
          }}
          onKeyDown={handleCardKeyDown(node.nodeId)}
          className={['cbp-ln-item', 'cbp-ln-item--compact', focusClass].filter(Boolean).join(' ')}
        >
          <div className="cbp-ln-compact__top">
            <span
              className={`cbp-kind-tag ${node.kind === 'warehouse_pool' ? 'cbp-kind-tag--outbound' : 'cbp-kind-tag--buy'}`}
              aria-hidden="true"
            >
              {node.kind === 'warehouse_pool' ? '现货仓' : '买进'}
            </span>
            {hasFocusOrRel ? (
              renderRightBadge(node.nodeId, defaultBadge.text, defaultBadge.tone)
            ) : (
              <span className="cbp-ln-mono cbp-ln-compact__code" title={node.code}>
                {node.code}
              </span>
            )}
          </div>
          <div className="cbp-ln-compact__name" title={primaryTitle}>
            {primaryTitle}
          </div>
          {hasFiniteQuota ? (
            <div className="cbp-mini-bar" aria-hidden="true">
              <span style={{ width: `${pickedPct}%` }} />
            </div>
          ) : null}
          <div className="cbp-ln-compact__sub">
            <span className="cbp-ln-compact__metric cbp-num" title={compactProgText}>
              {compactProgText}
            </span>
          </div>
        </article>
      )
    }

    if (density === 'deep') {
      const matchedBatches = batchesByUpstreamNodeId.get(node.nodeId) ?? []
      return (
        <article
          key={node.nodeId}
          role="button"
          tabIndex={0}
          aria-pressed={isSelected}
          data-testid={`cbp-lineage-node-${node.nodeId}`}
          data-card-id={node.nodeId}
          data-deep="true"
          onClick={() => toggleSelectNode(node.nodeId)}
          onKeyDown={handleCardKeyDown(node.nodeId)}
          className={['cbp-ln-item', 'cbp-ln-item--deep', focusClass].filter(Boolean).join(' ')}
        >
          {/* 1. Header: Kind + Title + Code + Status + Re-anchor */}
          <div className="cbp-ln-deep-head">
            <div className="cbp-ln-deep-head__main">
              <span
                className={`cbp-kind-tag ${node.kind === 'warehouse_pool' ? 'cbp-kind-tag--outbound' : 'cbp-kind-tag--buy'}`}
                aria-hidden="true"
              >
                {node.kind === 'warehouse_pool' ? '现货仓' : '买进'}
              </span>
              <span className="cbp-ln-deep-head__title" title={primaryTitle}>
                {primaryTitle}
              </span>
              {node.kind === 'purchase_contract' ? (
                <span className="cbp-ln-mono cbp-party-code">{node.code}</span>
              ) : null}
              {renderRightBadge(node.nodeId, defaultBadge.text, defaultBadge.tone)}
            </div>
            <div className="cbp-ln-deep-head__actions" onClick={stopCardToggle}>
              {!node.isAnchor && node.folioContractId ? (
                <button
                  type="button"
                  className="cbp-ln-link-action"
                  data-testid={`cbp-ln-reanchor-${node.nodeId}`}
                  onClick={(e) => {
                    stopCardToggle(e)
                    switchToContract(node.folioContractId!, node.title || node.code)
                  }}
                >
                  <span>查看此单链路</span>
                  <ArrowUpRight size={12} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>

          {/* 1b. Party, Own Entity, Product & Tax-Inclusive Amount */}
          <div className="cbp-ln-deep-meta">
            <span className="cbp-ln-deep-meta__item">
              <span className="cbp-ln-deep-meta__label">
                {node.kind === 'warehouse_pool' ? '货源池' : '供应商'}
              </span>
              <strong className="cbp-ln-deep-meta__val">
                {node.kind === 'warehouse_pool' ? '自有现货库存池（未指定采购单）' : supplierText}
              </strong>
            </span>
            {ownEntityText ? (
              <span className="cbp-ln-deep-meta__item">
                <span className="cbp-ln-deep-meta__label">我方签约主体</span>
                <span className="cbp-ln-deep-meta__val">{ownEntityText}</span>
              </span>
            ) : null}
            <span className="cbp-ln-deep-meta__item">
              <span className="cbp-ln-deep-meta__label">标的产品</span>
              <span className="cbp-ln-deep-meta__val">{productText}</span>
            </span>
            {node.kind === 'purchase_contract' ? (
              <span
                className="cbp-ln-deep-meta__item cbp-ln-deep-meta__item--push"
                title={node.amountMissingReason ?? undefined}
              >
                <span className="cbp-ln-deep-meta__label">合同总额</span>
                <strong className="cbp-num cbp-ln-item__amount">{amountLabel}</strong>
              </span>
            ) : null}
          </div>

          {/* 2. Four-State Fulfillment Progress Band */}
          {node.kind === 'purchase_contract' ? (
            <div className="cbp-ln-deep-progress-wrap">
              {hasFiniteQuota ? (
                <div
                  className="cbp-wide-progress"
                  role="progressbar"
                  aria-label="采购提货进度"
                  aria-valuemin={0}
                  aria-valuemax={node.agreedTon!}
                  aria-valuenow={pickedTon}
                  data-testid={`cbp-ln-wide-progress-${node.nodeId}`}
                >
                  <div className="cbp-wide-progress__fills" aria-hidden="true">
                    <div className="cbp-wide-progress__fill-main" style={{ width: `${pickedPct}%` }} />
                  </div>
                  <div className="cbp-wide-progress__label">
                    <span className="cbp-wide-progress__text">
                      已提 {fmtTon(pickedTon)} / 总量 {fmtTon(node.agreedTon!)}
                    </span>
                    <span className="cbp-wide-progress__pct">
                      {formatPercent(pickedPct, { scale: 1, input: 'percent' })}
                    </span>
                  </div>
                </div>
              ) : (
                <div
                  className="cbp-wide-progress cbp-wide-progress--unlimited"
                  data-testid={`cbp-ln-wide-progress-${node.nodeId}`}
                >
                  <div className="cbp-wide-progress__label">
                    <span className="cbp-wide-progress__text">
                      {pickedTon > 0
                        ? `已提 ${fmtTon(pickedTon)} / 总额度 ${MISSING_VALUE}`
                        : isFramework
                          ? '尚未提货 · 框架不限量'
                          : `已提 ${MISSING_VALUE} / 总额度 ${agreedLabel}`}
                    </span>
                    <span className="cbp-wide-progress__pct">
                      {isFramework ? '框架不限量' : MISSING_VALUE}
                    </span>
                  </div>
                </div>
              )}

              <div className="cbp-ln-4state">
                <div className="cbp-ln-4state__cell">
                  <span className="cbp-ln-4state__label">约定总量</span>
                  <strong className="cbp-ln-4state__val cbp-num">
                    {isFramework ? '框架不限量' : agreedLabel}
                  </strong>
                  {agreedBoxSub ? <span className="cbp-ln-4state__sub cbp-num">{agreedBoxSub}</span> : null}
                </div>
                <div className="cbp-ln-4state__cell">
                  <span className="cbp-ln-4state__label">已实收吨数</span>
                  <strong className="cbp-ln-4state__val cbp-num">
                    {node.receivedTon !== undefined ? fmtTon(node.receivedTon) : MISSING_VALUE}
                  </strong>
                </div>
                <div className="cbp-ln-4state__cell">
                  <span className="cbp-ln-4state__label">在途吨数</span>
                  <strong className="cbp-ln-4state__val cbp-num">
                    {node.inTransitTon !== undefined ? fmtTon(node.inTransitTon) : MISSING_VALUE}
                  </strong>
                </div>
                <div className="cbp-ln-4state__cell">
                  <span className="cbp-ln-4state__label">待提余量</span>
                  <strong className="cbp-ln-4state__val cbp-num">
                    {isFramework
                      ? `框架不限量 / ${MISSING_VALUE}`
                      : node.pendingPickupTon !== undefined
                        ? fmtTon(node.pendingPickupTon)
                        : MISSING_VALUE}
                  </strong>
                </div>
              </div>
            </div>
          ) : null}

          {/* 3. Directly Expanded Supply Batches & Downstream Destinations */}
          <section
            className="cbp-ln-deep-section"
            data-testid={`cbp-ln-purchase-deep-supply-${node.nodeId}`}
            onClick={stopCardToggle}
          >
            <div className="cbp-ln-deep-section__head">
              <span>供货车次与下游去向明细</span>
              <span className="cbp-muted cbp-num">
                {matchedBatches.length > 0 ? `${matchedBatches.length} 车次` : '0 车次'}
                {totalDestCount > 0 ? ` · ${totalDestCount} 项下游去向` : ''}
              </span>
            </div>

            {matchedBatches.length > 0 ? (
              <table className="cbp-ln-deep-table">
                <thead>
                  <tr>
                    <th>订单号</th>
                    <th>履约模式</th>
                    <th>起止仓路线</th>
                    <th>车牌司机</th>
                    <th className="cbp-od-table__num">本单提货</th>
                    <th>下游去向</th>
                  </tr>
                </thead>
                <tbody>
                  {matchedBatches.map(({ batch, allocTon, allocBox }) => {
                    const bMode = resolveBatchFulfillmentMode(batch)
                    const bMeta = getFulfillmentModeMeta(bMode, batch.businessType)
                    const bRoute = buildBatchRouteTitle(batch, bMode)
                    const bVehicles = resolveBatchVehicles(batch)
                    const vFirst = bVehicles[0] ?? null
                    const vehicleText = vFirst
                      ? `${vFirst.vehicleNumber || '待排车'}${vFirst.driverName ? ` ${vFirst.driverName}` : ''}${bVehicles.length > 1 ? ` 等${bVehicles.length}车` : ''}`
                      : '待排车'
                    const allocQtyText =
                      allocTon !== null
                        ? fmtTon(allocTon)
                        : allocBox !== null
                          ? formatQuantity(allocBox, { scale: 2, trimZeros: true, unit: batch.packageUnit || '箱' })
                          : MISSING_VALUE
                    return (
                      <tr key={batch.nodeId}>
                        <td className="cbp-ln-mono">
                          {batch.dispatchBatchId ? (
                            <button
                              type="button"
                              className="cbp-ln-link-btn cbp-ln-mono"
                              onClick={() => switchToBatch(batch.dispatchBatchId!, bRoute)}
                            >
                              {batch.batchCode}
                            </button>
                          ) : (
                            batch.batchCode
                          )}
                        </td>
                        <td>
                          <span className={`cbp-kind-tag ${bMeta.tagClass}`}>{bMeta.shortLabel}</span>
                        </td>
                        <td>{bRoute}</td>
                        <td>{vehicleText}</td>
                        <td className="cbp-od-table__num cbp-num">{allocQtyText}</td>
                        <td>
                          {batch.saleAllocations.length > 0 ? (
                            <div className="cbp-ln-deep-dests">
                              {batch.saleAllocations.map((sa) =>
                                sa.folioContractId ? (
                                  <button
                                    key={sa.allocationId}
                                    type="button"
                                    className="cbp-ln-link-btn"
                                    onClick={() =>
                                      switchToContract(
                                        sa.folioContractId!,
                                        sa.contractTitle || sa.contractCode || sa.folioContractId!,
                                      )
                                    }
                                  >
                                    {sa.contractTitle || sa.contractCode || MISSING_VALUE}
                                  </button>
                                ) : (
                                  <span key={sa.allocationId}>
                                    {sa.contractTitle || sa.contractCode || MISSING_VALUE}
                                  </span>
                                ),
                              )}
                              {batch.maskedSaleAllocationCount > 0 ? (
                                <span className="cbp-ln-masked-note">
                                  另有 {batch.maskedSaleAllocationCount} 笔其他客户订单（不在当前查看范围）
                                </span>
                              ) : null}
                            </div>
                          ) : batch.maskedSaleAllocationCount > 0 ? (
                            <span className="cbp-ln-masked-note">
                              其他客户订单（{batch.maskedSaleAllocationCount} 笔不在当前查看范围）
                            </span>
                          ) : bMode === 'stockpile_inbound' ? (
                            <span className="cbp-muted">
                              入库备库仓{batch.shipToWarehouseName ? `：${batch.shipToWarehouseName}` : ''}
                            </span>
                          ) : (
                            <span className="cbp-muted">{MISSING_VALUE}</span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            ) : totalDestCount === 0 ? (
              <div className="cbp-ln-deep-empty">尚无提货排车记录</div>
            ) : null}

            {totalDestCount > 0 ? (
              <div
                className="cbp-ln-deep-sublist"
                data-testid={`cbp-ln-dest-panel-${node.nodeId}`}
              >
                <div className="cbp-ln-inline-expand__head">关联下游销售合同去向汇总</div>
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
                      <span className="cbp-ln-mono">{dest.code}</span>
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
          </section>

          {/* 4. Directly Expanded Related Addendums (No secondary collapse) */}
          {node.relatedAddendums.length > 0 ? (
            <section
              className="cbp-ln-deep-section"
              data-testid={`cbp-ln-addendum-panel-${node.nodeId}`}
              onClick={stopCardToggle}
            >
              <div className="cbp-ln-deep-section__head">
                <span>主合同与补充协议</span>
                <span className="cbp-muted cbp-num">{node.relatedAddendums.length} 份</span>
              </div>
              {node.relatedAddendums.map((add) => (
                <div key={add.folioContractId} className="cbp-ln-inline-expand__row">
                  <div className="cbp-ln-inline-expand__main">
                    <span className="cbp-ln-mono">{add.code}</span>
                    <span>{add.title}</span>
                    <span className="cbp-micro-tag">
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
            </section>
          ) : null}
        </article>
      )
    }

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
              className={`cbp-kind-tag ${node.kind === 'warehouse_pool' ? 'cbp-kind-tag--outbound' : 'cbp-kind-tag--buy'}`}
              aria-hidden="true"
            >
              {node.kind === 'warehouse_pool' ? '现货仓' : '买进'}
            </span>
            <span className="cbp-ln-item__title-text">{primaryTitle}</span>
          </div>
          <div className="cbp-ln-item__badge-slot">
            {renderRightBadge(node.nodeId, defaultBadge.text, defaultBadge.tone)}
          </div>
        </div>

        <div className="cbp-party-spotlight">
          <div className="cbp-party-spotlight__main">
            <span className="cbp-party-role">
              {node.kind === 'warehouse_pool' ? '货源' : '供应商'}
            </span>
            <span
              className="cbp-party-name"
              title={node.kind === 'warehouse_pool' ? '自有现货库存池（未指定采购单）' : supplierText}
            >
              {node.kind === 'warehouse_pool' ? '自有现货库存池（未指定采购单）' : supplierText}
            </span>
          </div>
          {node.kind === 'purchase_contract' ? (
            <span className="cbp-ln-mono cbp-party-code">{node.code}</span>
          ) : null}
        </div>

        {node.kind === 'purchase_contract' ? (
          <>
            {hasFiniteQuota ? (
              <div
                className="cbp-wide-progress"
                role="progressbar"
                aria-label="采购提货进度"
                aria-valuemin={0}
                aria-valuemax={node.agreedTon!}
                aria-valuenow={pickedTon}
                data-testid={`cbp-ln-wide-progress-${node.nodeId}`}
              >
                <div className="cbp-wide-progress__fills" aria-hidden="true">
                  <div className="cbp-wide-progress__fill-main" style={{ width: `${pickedPct}%` }} />
                </div>
                <div className="cbp-wide-progress__label">
                  <span className="cbp-wide-progress__text">
                    已提 {fmtTon(pickedTon)} / 总量 {fmtTon(node.agreedTon!)}
                  </span>
                  <span className="cbp-wide-progress__pct">
                    {formatPercent(pickedPct, { scale: 1, input: 'percent' })}
                  </span>
                </div>
              </div>
            ) : (
              <div
                className="cbp-wide-progress cbp-wide-progress--unlimited"
                data-testid={`cbp-ln-wide-progress-${node.nodeId}`}
              >
                <div className="cbp-wide-progress__label">
                  <span className="cbp-wide-progress__text">
                    {pickedTon > 0
                      ? `已提 ${fmtTon(pickedTon)} / 总额度 ${MISSING_VALUE}`
                      : isFramework
                        ? '尚未提货 · 框架不限量'
                        : `已提 ${MISSING_VALUE} / 总额度 ${agreedLabel}`}
                  </span>
                  <span className="cbp-wide-progress__pct">
                    {isFramework ? '框架不限量' : MISSING_VALUE}
                  </span>
                </div>
              </div>
            )}

            <div className="cbp-contract-meta-row">
              <span className="cbp-contract-meta-row__left" title={productText}>
                <span>{productText}</span>
                {node.linkedPlannedQty !== null ? (
                  <span className="cbp-muted">
                    {' '}
                    · 锁量{' '}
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
          </>
        ) : null}

        {hasActions ? (
          <div className="cbp-ln-item__foot" onClick={stopCardToggle}>
            <div className="cbp-ln-item__foot-left">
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
            </div>
            {!node.isAnchor && node.folioContractId ? (
              <button
                type="button"
                className="cbp-ln-link-action"
                data-testid={`cbp-ln-reanchor-${node.nodeId}`}
                onClick={(e) => {
                  stopCardToggle(e)
                  switchToContract(node.folioContractId!, node.title || node.code)
                }}
              >
                <span>查看此单链路</span>
                <ArrowUpRight size={12} aria-hidden="true" />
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

  const renderBatchRow = (batch: LineageFulfillmentBatchNode, density: LaneDensity) => {
    const isSelected = selectedNodeId === batch.nodeId
    const isDetailExpanded = Boolean(expandedOrderIds[batch.nodeId])
    const focusClass = getItemFocusClass(batch.nodeId)
    const mode = resolveBatchFulfillmentMode(batch)
    const modeMeta = getFulfillmentModeMeta(mode, batch.businessType)
    const routeTitle = buildBatchRouteTitle(batch, mode)
    const defaultStatusText = FULFILLMENT_STATUS_LABELS[batch.fulfillmentStatus] ?? batch.fulfillmentStatus
    const defaultStatusTone = getBatchStatusTone(batch.fulfillmentStatus)
    const unit = batch.packageUnit || '箱'

    // Module 1: Buy & Sell pairing
    const buyAllocSummary = summarizeAllocList(batch.purchaseAllocations, batch.maskedPurchaseAllocationCount, unit)
    const outboundWarehouseLabel = batch.shipFromWarehouseName
      ? batch.shipFromWarehouseName.includes('备库')
        ? `${batch.shipFromWarehouseName}出库`
        : `${batch.shipFromWarehouseName}备库出库`
      : '备库出库'
    const buyRowText =
      batch.purchaseAllocations.length > 0 || batch.maskedPurchaseAllocationCount > 0
        ? buyAllocSummary.names
        : mode === 'warehouse_outbound'
          ? outboundWarehouseLabel
          : batch.shipFromWarehouseName
            ? `现货仓出库：${batch.shipFromWarehouseName}`
            : MISSING_VALUE
    const buyRowQty =
      batch.purchaseAllocations.length > 0 || batch.maskedPurchaseAllocationCount > 0
        ? buyAllocSummary.qtyText
        : batch.orderedQtyTon !== null
          ? fmtTon(batch.orderedQtyTon)
          : MISSING_VALUE

    const sellAllocSummary = summarizeAllocList(batch.saleAllocations, batch.maskedSaleAllocationCount, unit)
    const isSellEmpty =
      batch.saleAllocations.length === 0 && batch.maskedSaleAllocationCount === 0
    const sellRowText = !isSellEmpty
      ? sellAllocSummary.names
      : mode === 'stockpile_inbound'
        ? '暂未绑定销售单（备库入仓）'
        : mode === 'transfer_or_sample'
          ? batch.businessType === 'sample'
            ? '样品寄送（不计销售）'
            : '内部仓间移库（不计销售）'
          : MISSING_VALUE
    const sellRowQty = !isSellEmpty ? sellAllocSummary.qtyText : MISSING_VALUE

    // Module 2: Ordered / Picked / Received 3-cell strip
    const orderedPair = formatQtyPair(batch.orderedQtyTon, batch.orderedBoxQty, unit)
    const pickedPair = formatQtyPair(batch.pickupQtyTon, batch.pickupBoxQty, unit)
    const receivedPair = formatQtyPair(batch.receivedQtyTon, batch.receivedBoxQty, unit)
    const hasVariance =
      batch.varianceBoxQty !== null &&
      batch.varianceBoxQty !== undefined &&
      batch.varianceBoxQty !== 0
    const varianceLabel = hasVariance
      ? `差 ${batch.varianceBoxQty! > 0 ? `+${batch.varianceBoxQty}` : batch.varianceBoxQty} ${unit}`
      : null
    const pickedSubText =
      pickedPair.sub ??
      (pickedPair.main === MISSING_VALUE && batch.pickupStatus === 'pending_pickup'
        ? '待提货'
        : null)
    const receivedSubText = hasVariance
      ? receivedPair.sub
        ? `${receivedPair.sub}（${varianceLabel}）`
        : varianceLabel
      : receivedPair.sub ??
        (receivedPair.main === MISSING_VALUE && batch.receiptStatus === 'pending_receipt'
          ? '待签收'
          : null)

    // Module 3: Driver / Vehicle / Phone Zone
    const vehicles = resolveBatchVehicles(batch)
    const primaryVehicle = vehicles[0] ?? null
    const extraVehicleCount = Math.max(0, vehicles.length - 1)
    const plateLabel = primaryVehicle?.vehicleNumber || '待排车'
    const driverNameLabel = primaryVehicle?.driverName || null
    const driverPhone = primaryVehicle?.driverPhone || null

    // Module 4: Schedule dates
    const dateLabel = batch.dispatchDate
      ? formatDate(batch.dispatchDate, { timeZone: 'Asia/Shanghai' })
      : null

    if (density === 'compact') {
      const hasFocusOrRel = isSelected || Boolean(focusGraph?.relationBadges.has(batch.nodeId))
      const compactMetric = `${orderedPair.main} · ${defaultStatusText}`
      return (
        <article
          key={batch.nodeId}
          role="button"
          tabIndex={0}
          aria-pressed={isSelected}
          data-testid={`cbp-lineage-node-${batch.nodeId}`}
          data-card-id={batch.nodeId}
          data-fulfillment-mode={mode}
          data-compact="true"
          onClick={(e) => {
            e.stopPropagation()
            toggleSelectNode(batch.nodeId)
          }}
          onKeyDown={handleCardKeyDown(batch.nodeId)}
          className={['cbp-ln-item', 'cbp-ln-item--compact', focusClass].filter(Boolean).join(' ')}
        >
          <div className="cbp-ln-compact__top">
            <span
              className={`cbp-kind-tag ${modeMeta.tagClass}`}
              data-testid={`cbp-ln-mode-tag-${batch.nodeId}`}
            >
              {modeMeta.shortLabel}
            </span>
            {hasFocusOrRel ? (
              renderRightBadge(batch.nodeId, defaultStatusText, defaultStatusTone)
            ) : (
              <span className="cbp-ln-mono cbp-ln-compact__code" title={batch.batchCode}>
                {batch.batchCode || plateLabel}
              </span>
            )}
          </div>
          <div className="cbp-ln-compact__name" title={routeTitle}>
            {routeTitle}
          </div>
          <div className="cbp-ln-compact__sub">
            <span className="cbp-ln-compact__metric cbp-num" title={compactMetric}>
              {compactMetric}
            </span>
          </div>
        </article>
      )
    }

    if (density === 'deep') {
      const isMaskedOnlySale =
        batch.saleAllocations.length === 0 && batch.maskedSaleAllocationCount > 0
      const pickupDateStr = batch.pickupDate
        ? formatDate(batch.pickupDate, { timeZone: 'Asia/Shanghai' })
        : null
      const shippingDateStr = batch.shippingDate
        ? formatDate(batch.shippingDate, { timeZone: 'Asia/Shanghai' })
        : dateLabel
      const arrivalDateStr = batch.arrivalDate
        ? formatDate(batch.arrivalDate, { timeZone: 'Asia/Shanghai' })
        : null
      const actualReceivedDateStr = batch.actualReceivedDate
        ? formatDate(batch.actualReceivedDate, { timeZone: 'Asia/Shanghai' })
        : null

      const scheduleChips = [
        pickupDateStr ? `提货 ${pickupDateStr}` : null,
        shippingDateStr && shippingDateStr !== pickupDateStr ? `发运 ${shippingDateStr}` : null,
        arrivalDateStr ? `预计到货 ${arrivalDateStr}` : null,
        actualReceivedDateStr ? `实收 ${actualReceivedDateStr}` : null,
      ].filter(Boolean)

      const fromPlace = batch.shipFromWarehouseName || MISSING_VALUE
      const toPlace =
        batch.shipToWarehouseName || (isMaskedOnlySale ? '其他客户收货仓' : MISSING_VALUE)
      const fromMetaParts = [
        pickupDateStr ? `提货：${pickupDateStr}` : null,
        batch.pickupStatus && PICKUP_STATUS_LABELS[batch.pickupStatus]
          ? PICKUP_STATUS_LABELS[batch.pickupStatus]
          : null,
      ].filter(Boolean)
      const toMetaParts = [
        batch.receivingCompanyName ? `收货单位：${batch.receivingCompanyName}` : null,
        batch.receiverName
          ? `收货人：${batch.receiverName}${batch.receiverPhone ? ` ${batch.receiverPhone}` : ''}`
          : batch.receiverPhone
            ? `收货电话：${batch.receiverPhone}`
            : null,
        batch.receiverAddress ? `地址：${batch.receiverAddress}` : null,
      ].filter(Boolean)

      const formatAllocQty = (a: PanoramaOrderContractAllocation): string => {
        const ton = allocPrimaryTon(a)
        const box = a.receivedBoxQty ?? a.pickupBoxQty ?? a.orderedBoxQty
        if (ton !== null && box !== null && Number.isFinite(box)) {
          return `${fmtTon(ton)}（${formatQuantity(box, { scale: 2, trimZeros: true, unit })}）`
        }
        if (ton !== null) return fmtTon(ton)
        if (box !== null && Number.isFinite(box)) {
          return formatQuantity(box, { scale: 2, trimZeros: true, unit })
        }
        return MISSING_VALUE
      }

      const firstPhoneVehicleId = vehicles.find((v) => Boolean(v.driverPhone))?.id ?? null

      return (
        <article
          key={batch.nodeId}
          role="button"
          tabIndex={0}
          aria-pressed={isSelected}
          data-testid={`cbp-lineage-node-${batch.nodeId}`}
          data-card-id={batch.nodeId}
          data-fulfillment-mode={mode}
          data-deep="true"
          onClick={() => toggleSelectNode(batch.nodeId)}
          onKeyDown={handleCardKeyDown(batch.nodeId)}
          className={['cbp-ln-item', 'cbp-ln-item--deep', focusClass].filter(Boolean).join(' ')}
        >
          {/* 1. Route, Schedule, Batch Code, Status & Actions Header */}
          <div className="cbp-ln-deep-head">
            <div className="cbp-ln-deep-head__main">
              <span
                className={`cbp-kind-tag ${modeMeta.tagClass}`}
                data-testid={`cbp-ln-mode-tag-${batch.nodeId}`}
              >
                {modeMeta.label}
              </span>
              <span className="cbp-ln-deep-head__title" title={routeTitle}>
                {routeTitle}
              </span>
              <span className="cbp-order-product-tag">{batch.productName}</span>
              <span className="cbp-ln-mono">{batch.batchCode}</span>
              {renderRightBadge(batch.nodeId, defaultStatusText, defaultStatusTone)}
            </div>
            <div className="cbp-ln-deep-head__actions" onClick={stopCardToggle}>
              {onOpenDispatchBatch && batch.dispatchBatchId ? (
                <button
                  type="button"
                  className="cbp-ln-text-action"
                  data-testid={`cbp-ln-order-edit-draft-${batch.nodeId}`}
                  onClick={(e) => {
                    stopCardToggle(e)
                    onOpenDispatchBatch(batch.dispatchBatchId!)
                  }}
                >
                  <FileText size={12} aria-hidden="true" />
                  <span>去制单台编辑</span>
                </button>
              ) : null}
              {!batch.isAnchor && batch.dispatchBatchId ? (
                <button
                  type="button"
                  className="cbp-ln-link-action"
                  data-testid={`cbp-ln-reanchor-${batch.nodeId}`}
                  onClick={(e) => {
                    stopCardToggle(e)
                    switchToBatch(batch.dispatchBatchId!, routeTitle)
                  }}
                >
                  <span>查看此单链路</span>
                  <ArrowUpRight size={12} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>

          {scheduleChips.length > 0 ? (
            <div className="cbp-ln-deep-schedule cbp-num">
              {scheduleChips.map((chip, idx) => (
                <span key={chip}>
                  {idx > 0 ? <span className="cbp-ln-deep-schedule__sep" aria-hidden="true">·</span> : null}
                  {chip}
                </span>
              ))}
            </div>
          ) : null}

          {hasVariance ? (
            <div className="cbp-ln-inline-od__variance">
              <strong>回单实收差额：{varianceLabel}</strong>
              <span>{batch.varianceReason || '存在实收差额，请关注后续差额处理'}</span>
            </div>
          ) : null}

          {/* 2. Full-Width Multi-Block Deep Detail Grid (Directly Visible, Zero Hidden Details) */}
          <div
            className="cbp-ln-order-deep-grid"
            data-testid={`cbp-ln-order-inline-detail-${batch.nodeId}`}
            onClick={stopCardToggle}
          >
            {/* Block 1: Buy & Sell Allocations + 3-Cell Quantity & Variance */}
            <section className="cbp-ln-order-deep-block">
              <div className="cbp-ln-deep-section__head">
                <span>采销合同配货与数量核对</span>
                <span className="cbp-muted">
                  {batch.receiptStatus && RECEIPT_STATUS_LABELS[batch.receiptStatus]
                    ? RECEIPT_STATUS_LABELS[batch.receiptStatus]
                    : defaultStatusText}
                </span>
              </div>

              <div className="cbp-ln-deep-allocs">
                {batch.purchaseAllocations.map((pa) => (
                  <div key={pa.allocationId} className="cbp-ln-deep-alloc-row">
                    <span className="cbp-kind-tag cbp-kind-tag--buy">买进</span>
                    <div className="cbp-ln-deep-alloc-row__main">
                      {pa.folioContractId ? (
                        <button
                          type="button"
                          className="cbp-ln-link-btn"
                          onClick={() =>
                            switchToContract(
                              pa.folioContractId!,
                              pa.contractTitle || pa.contractCode || pa.folioContractId!,
                            )
                          }
                        >
                          {pa.contractTitle || pa.contractCode || MISSING_VALUE}
                        </button>
                      ) : (
                        <span>{pa.contractTitle || pa.contractCode || MISSING_VALUE}</span>
                      )}
                      {pa.contractCode ? <span className="cbp-ln-mono">{pa.contractCode}</span> : null}
                      {pa.counterpartyName ? <span className="cbp-muted">{pa.counterpartyName}</span> : null}
                    </div>
                    <span className="cbp-alloc-line__qty cbp-num">{formatAllocQty(pa)}</span>
                  </div>
                ))}
                {batch.purchaseAllocations.length === 0 && batch.maskedPurchaseAllocationCount === 0 ? (
                  <div className="cbp-ln-deep-alloc-row">
                    <span className="cbp-kind-tag cbp-kind-tag--outbound">货源</span>
                    <div className="cbp-ln-deep-alloc-row__main cbp-muted">{buyRowText}</div>
                    <span className="cbp-alloc-line__qty cbp-num">{buyRowQty}</span>
                  </div>
                ) : null}
                {batch.maskedPurchaseAllocationCount > 0 ? (
                  <div className="cbp-ln-masked-note">
                    另含 {batch.maskedPurchaseAllocationCount} 笔范围外采购配货（不在当前查看范围）
                  </div>
                ) : null}

                {batch.saleAllocations.map((sa) => (
                  <div key={sa.allocationId} className="cbp-ln-deep-alloc-row">
                    <span className="cbp-kind-tag cbp-kind-tag--sell">卖出</span>
                    <div className="cbp-ln-deep-alloc-row__main">
                      {sa.folioContractId ? (
                        <button
                          type="button"
                          className="cbp-ln-link-btn"
                          onClick={() =>
                            switchToContract(
                              sa.folioContractId!,
                              sa.contractTitle || sa.contractCode || sa.folioContractId!,
                            )
                          }
                        >
                          {sa.contractTitle || sa.contractCode || MISSING_VALUE}
                        </button>
                      ) : (
                        <span>{sa.contractTitle || sa.contractCode || MISSING_VALUE}</span>
                      )}
                      {sa.contractCode ? <span className="cbp-ln-mono">{sa.contractCode}</span> : null}
                      {sa.counterpartyName ? <span className="cbp-muted">{sa.counterpartyName}</span> : null}
                    </div>
                    <span className="cbp-alloc-line__qty cbp-num">{formatAllocQty(sa)}</span>
                  </div>
                ))}
                {batch.saleAllocations.length === 0 && batch.maskedSaleAllocationCount === 0 ? (
                  <div className="cbp-ln-deep-alloc-row">
                    <span className="cbp-kind-tag cbp-kind-tag--sell">卖出</span>
                    <div className="cbp-ln-deep-alloc-row__main cbp-muted">{sellRowText}</div>
                    <span className="cbp-alloc-line__qty cbp-num">{MISSING_VALUE}</span>
                  </div>
                ) : null}
                {batch.maskedSaleAllocationCount > 0 ? (
                  <div className="cbp-ln-masked-note">
                    另含 {batch.maskedSaleAllocationCount} 笔范围外销售配货（不在当前查看范围）
                  </div>
                ) : null}
              </div>

              <div className="cbp-order-mod-qtys cbp-order-mod-qtys--deep">
                <div className="cbp-qty-cell">
                  <span className="cbp-qty-cell__label">订单数量</span>
                  <span className="cbp-qty-cell__val cbp-num">{orderedPair.main}</span>
                  {orderedPair.sub ? <span className="cbp-qty-cell__sub cbp-num">{orderedPair.sub}</span> : null}
                </div>
                <div className="cbp-qty-cell">
                  <span className="cbp-qty-cell__label">实提数量</span>
                  <span className="cbp-qty-cell__val cbp-num">{pickedPair.main}</span>
                  {pickedSubText ? <span className="cbp-qty-cell__sub cbp-num">{pickedSubText}</span> : null}
                </div>
                <div className="cbp-qty-cell">
                  <span className="cbp-qty-cell__label">实收数量</span>
                  <span className="cbp-qty-cell__val cbp-num">{receivedPair.main}</span>
                  {receivedSubText ? (
                    <span
                      className={['cbp-qty-cell__sub cbp-num', hasVariance ? 'cbp-qty-cell__sub--warn' : '']
                        .filter(Boolean)
                        .join(' ')}
                    >
                      {receivedSubText}
                    </span>
                  ) : null}
                </div>
              </div>
            </section>

            {/* Block 2: All Vehicles & Drivers + Origin/Destination Warehouse Contacts */}
            <section
              className="cbp-ln-order-deep-block"
              data-testid={`cbp-ln-driver-zone-${batch.nodeId}`}
            >
              <div className="cbp-ln-deep-section__head">
                <span>承运车辆明细（{vehicles.length > 0 ? `共 ${vehicles.length} 辆车` : '待排车'}）</span>
                <span className="cbp-muted">{modeMeta.legRoleLong}</span>
              </div>

              {vehicles.length > 0 ? (
                <div className="cbp-ln-inline-od__vehicles">
                  {vehicles.map((v, idx) => (
                    <div key={v.id} className="cbp-ln-inline-od__veh-row">
                      <div className="cbp-ln-inline-od__veh-ident">
                        <span className="cbp-ln-inline-od__veh-seq">第 {idx + 1} 车</span>
                        <span className="cbp-leg-label">{modeMeta.legRole}</span>
                        <span className="cbp-plate-badge">{v.vehicleNumber || '待排车'}</span>
                        <strong className="cbp-driver-person">{v.driverName || MISSING_VALUE}</strong>
                        {v.vehicleType ? <span className="cbp-muted">{v.vehicleType}</span> : null}
                        {v.isAssignedToLine && vehicles.length > 1 ? (
                          <span className="cbp-ln-tag cbp-ln-tag--brand">本行车辆</span>
                        ) : null}
                        {v.externalSharedTonnage !== null ? (
                          <span className="cbp-muted">外部拼车 {fmtTon(v.externalSharedTonnage)}</span>
                        ) : null}
                      </div>
                      <div className="cbp-ln-inline-od__veh-phone">
                        {v.driverPhone ? (
                          <>
                            <span className="cbp-ln-mono cbp-driver-phone-text">{v.driverPhone}</span>
                            <CopyButton
                              value={v.driverPhone}
                              label="复制"
                              copiedLabel="已复制"
                              variant="secondary"
                              className="cbp-driver-copy-btn"
                              aria-label={`复制第 ${idx + 1} 车司机电话 ${v.driverPhone}`}
                              data-testid={
                                v.id === firstPhoneVehicleId
                                  ? `cbp-ln-copy-phone-${batch.nodeId}`
                                  : `cbp-ln-copy-phone-${batch.nodeId}-${idx}`
                              }
                            />
                          </>
                        ) : (
                          <span className="cbp-ln-mono cbp-muted">{MISSING_VALUE}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="cbp-ln-deep-empty">尚未登记排车与司机信息（{MISSING_VALUE}）</div>
              )}

              <div className="cbp-od-route-grid cbp-od-route-grid--deep">
                <div className="cbp-od-route-stop">
                  <span className="cbp-od-route-stop__role">{modeMeta.fromRole}</span>
                  <span className="cbp-od-route-stop__place">{fromPlace}</span>
                  <span className="cbp-od-route-stop__meta">
                    {fromMetaParts.length > 0 ? fromMetaParts.join(' · ') : MISSING_VALUE}
                  </span>
                </div>
                <div className="cbp-od-route-arrow" aria-hidden="true">
                  <ArrowRight size={14} />
                </div>
                <div className="cbp-od-route-stop">
                  <span className="cbp-od-route-stop__role">{modeMeta.toRole}</span>
                  <span className="cbp-od-route-stop__place">{toPlace}</span>
                  <span className="cbp-od-route-stop__meta">
                    {toMetaParts.length > 0 ? toMetaParts.join(' · ') : MISSING_VALUE}
                  </span>
                </div>
              </div>

              {batch.notes ? (
                <div className="cbp-ln-deep-notes">
                  <span className="cbp-ln-deep-meta__label">单据备注：</span>
                  <span>{batch.notes}</span>
                </div>
              ) : null}
            </section>

            {/* Block 3: Direct Costs & Allocation Breakdown */}
            <section className="cbp-ln-order-deep-block cbp-ln-order-deep-block--full">
              <div className="cbp-ln-deep-section__head">
                <span>直连费用与分摊明细</span>
                <span className="cbp-muted cbp-num">
                  {batch.costItems.length > 0
                    ? `${batch.costItems.length} 笔`
                    : batch.costsByCurrency.length > 0
                      ? batch.costsByCurrency
                          .map((c) => formatMoney(c.amount, { currency: c.currency, scale: 2 }))
                          .join(' / ')
                      : MISSING_VALUE}
                </span>
              </div>
              {batch.costItems.length > 0 ? (
                <div className="cbp-ln-deep-costs-list">
                  {batch.costItems.map((ci) => (
                    <div key={ci.id} className="cbp-ln-deep-cost-row">
                      <span className="cbp-ln-mono">{ci.code || ci.label}</span>
                      <strong>{COST_TYPE_LABELS[ci.costType] ?? ci.costType}</strong>
                      <span className="cbp-muted">{BORNE_BY_LABELS[ci.borneBy]}承担</span>
                      {ci.isScopeTruncated ? (
                        <span className="cbp-ln-masked-note">仅计当前查看范围分摊额</span>
                      ) : (
                        <span className="cbp-muted">{ci.label}</span>
                      )}
                      <strong className="cbp-num cbp-od-table__num">
                        {ci.scopedAmount !== null
                          ? formatMoney(ci.scopedAmount, { currency: ci.currency, scale: 2 })
                          : ci.effectiveAmount !== null && !ci.isScopeTruncated
                            ? formatMoney(ci.effectiveAmount, { currency: ci.currency, scale: 2 })
                            : MISSING_VALUE}
                      </strong>
                    </div>
                  ))}
                </div>
              ) : batch.costsByCurrency.length > 0 ? (
                <div className="cbp-costs-items" style={{ justifyContent: 'flex-start' }}>
                  {batch.costsByCurrency.map((c) => (
                    <span key={c.currency} className="cbp-cost-chip cbp-num">
                      直连费用合计 {formatMoney(c.amount, { currency: c.currency, scale: 2 })}
                    </span>
                  ))}
                </div>
              ) : (
                <div className="cbp-ln-deep-empty">暂无关联直连费用 {MISSING_VALUE}</div>
              )}
            </section>
          </div>
        </article>
      )
    }

    return (
      <article
        key={batch.nodeId}
        role="button"
        tabIndex={0}
        aria-pressed={isSelected}
        data-testid={`cbp-lineage-node-${batch.nodeId}`}
        data-card-id={batch.nodeId}
        data-fulfillment-mode={mode}
        onClick={() => toggleSelectNode(batch.nodeId)}
        onKeyDown={handleCardKeyDown(batch.nodeId)}
        className={[
          'cbp-ln-item',
          isDetailExpanded ? 'cbp-ln-item--detail-open' : '',
          focusClass,
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <div className="cbp-ln-item__top">
          <div className="cbp-ln-item__title" title={routeTitle}>
            <span
              className={`cbp-kind-tag ${modeMeta.tagClass}`}
              data-testid={`cbp-ln-mode-tag-${batch.nodeId}`}
            >
              {modeMeta.label}
            </span>
            <span className="cbp-ln-item__title-text">{routeTitle}</span>
          </div>
          <div className="cbp-ln-item__badge-slot">
            {renderRightBadge(batch.nodeId, defaultStatusText, defaultStatusTone)}
          </div>
        </div>

        <div className="cbp-order-route-bar">
          <span>
            <span className="cbp-order-product-tag">{batch.productName}</span>
            {dateLabel ? ` · ${dateLabel}` : ''}
          </span>
          <span className="cbp-ln-mono">{batch.batchCode}</span>
        </div>

        {/* Module 1: Buy & Sell Pairing */}
        <div className="cbp-order-mod-contracts">
          <div className="cbp-alloc-line">
            <span className="cbp-alloc-line__tag">买进</span>
            <span
              className={['cbp-alloc-line__name', buyRowText === MISSING_VALUE ? 'cbp-alloc-line__name--empty' : '']
                .filter(Boolean)
                .join(' ')}
              title={buyRowText}
            >
              {buyRowText}
            </span>
            <span className="cbp-alloc-line__qty">{buyRowQty}</span>
          </div>
          <div className="cbp-alloc-line">
            <span className="cbp-alloc-line__tag">卖出</span>
            <span
              className={['cbp-alloc-line__name', isSellEmpty ? 'cbp-alloc-line__name--empty' : '']
                .filter(Boolean)
                .join(' ')}
              title={sellRowText}
            >
              {sellRowText}
            </span>
            <span className="cbp-alloc-line__qty">{sellRowQty}</span>
          </div>
        </div>

        {/* Module 2: Ordered / Picked / Received 3-Cell Strip */}
        <div className="cbp-order-mod-qtys">
          <div className="cbp-qty-cell">
            <span className="cbp-qty-cell__label">订单数量</span>
            <span className="cbp-qty-cell__val cbp-num">{orderedPair.main}</span>
            {orderedPair.sub ? <span className="cbp-qty-cell__sub cbp-num">{orderedPair.sub}</span> : null}
          </div>
          <div className="cbp-qty-cell">
            <span className="cbp-qty-cell__label">实提数量</span>
            <span className="cbp-qty-cell__val cbp-num">{pickedPair.main}</span>
            {pickedSubText ? <span className="cbp-qty-cell__sub cbp-num">{pickedSubText}</span> : null}
          </div>
          <div className="cbp-qty-cell">
            <span className="cbp-qty-cell__label">实收数量</span>
            <span className="cbp-qty-cell__val cbp-num">{receivedPair.main}</span>
            {receivedSubText ? (
              <span
                className={['cbp-qty-cell__sub cbp-num', hasVariance ? 'cbp-qty-cell__sub--warn' : '']
                  .filter(Boolean)
                  .join(' ')}
              >
                {receivedSubText}
              </span>
            ) : null}
          </div>
        </div>

        {/* Module 3: Dedicated Driver, License Plate & Phone Zone */}
        <div className="cbp-order-mod-driver" data-testid={`cbp-ln-driver-zone-${batch.nodeId}`}>
          <div className="cbp-driver-left">
            <span className="cbp-leg-label">{modeMeta.legRole}</span>
            <span className="cbp-plate-badge">{plateLabel}</span>
            {driverNameLabel ? <span className="cbp-driver-person">{driverNameLabel}</span> : null}
            {extraVehicleCount > 0 ? (
              <span className="cbp-ln-tag cbp-ln-tag--pickup">+另 {extraVehicleCount} 车</span>
            ) : null}
          </div>
          <div className="cbp-driver-right" onClick={stopCardToggle}>
            {driverPhone ? (
              <>
                <span className="cbp-ln-mono cbp-driver-phone-text">{driverPhone}</span>
                <CopyButton
                  value={driverPhone}
                  label="复制"
                  copiedLabel="已复制"
                  variant="secondary"
                  className="cbp-driver-copy-btn"
                  aria-label={`复制司机电话 ${driverPhone}`}
                  data-testid={`cbp-ln-copy-phone-${batch.nodeId}`}
                />
              </>
            ) : (
              <span className="cbp-ln-mono cbp-muted">{MISSING_VALUE}</span>
            )}
          </div>
        </div>

        {/* Module 4: Other Expenses */}
        <div className="cbp-order-mod-costs">
          <span className="cbp-costs-label">其他费用</span>
          <div className="cbp-costs-items">
            {batch.costItems.length > 0 ? (
              batch.costItems.map((ci) => (
                <span key={ci.id} className="cbp-cost-chip cbp-num">
                  {COST_TYPE_LABELS[ci.costType] ?? ci.costType}{' '}
                  {ci.scopedAmount !== null
                    ? formatMoney(ci.scopedAmount, { currency: ci.currency, scale: 2 })
                    : MISSING_VALUE}
                </span>
              ))
            ) : batch.costsByCurrency.length > 0 ? (
              batch.costsByCurrency.map((c) => (
                <span key={c.currency} className="cbp-cost-chip cbp-num">
                  {formatMoney(c.amount, { currency: c.currency, scale: 2 })}
                </span>
              ))
            ) : (
              <span className="cbp-muted">{MISSING_VALUE}</span>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="cbp-ln-item__foot" onClick={stopCardToggle}>
          <button
            type="button"
            className={['cbp-btn-modal-trigger', isDetailExpanded ? 'is-expanded' : '']
              .filter(Boolean)
              .join(' ')}
            aria-expanded={isDetailExpanded}
            data-testid={`cbp-ln-open-order-detail-${batch.nodeId}`}
            onClick={(e) => {
              stopCardToggle(e)
              toggleOrderDetail(batch.nodeId)
            }}
          >
            {isDetailExpanded ? (
              <ChevronUp size={13} aria-hidden="true" />
            ) : (
              <FileText size={12} aria-hidden="true" />
            )}
            <span>{isDetailExpanded ? '收起详情' : '打开订单详情'}</span>
          </button>
          {!batch.isAnchor && batch.dispatchBatchId ? (
            <button
              type="button"
              className="cbp-ln-link-action"
              data-testid={`cbp-ln-reanchor-${batch.nodeId}`}
              onClick={(e) => {
                stopCardToggle(e)
                switchToBatch(batch.dispatchBatchId!, routeTitle)
              }}
            >
              <span>查看此单链路</span>
              <ArrowUpRight size={12} aria-hidden="true" />
            </button>
          ) : null}
        </div>
        {isDetailExpanded ? renderInlineOrderDetail(batch) : null}
      </article>
    )
  }

  const renderSaleRow = (node: LineageDownstreamSaleNode, density: LaneDensity) => {
    const addKey = `sale-add:${node.nodeId}`
    const addOpen = Boolean(expandedCards[addKey])
    const isSelected = selectedNodeId === node.nodeId
    const focusClass = getItemFocusClass(node.nodeId)
    const primaryTitle = node.title || node.code
    const defaultBadge = getSaleDefaultBadge(node)

    const buyerText =
      node.customerEntityNames.length > 0 ? node.customerEntityNames.join('、') : MISSING_VALUE
    const ownEntityText = node.ownEntityNames.length > 0 ? node.ownEntityNames.join('、') : null
    const amountLabel =
      node.totalTaxInclusiveAmount !== null && node.currency
        ? formatMoney(node.totalTaxInclusiveAmount, { currency: node.currency, scale: 2 })
        : MISSING_VALUE
    const isFramework = Boolean(node.isFrameworkUnlimited || node.documentNature === 'framework')
    const hasFiniteQuota = !isFramework && node.agreedTon !== null && node.agreedTon > 0
    const agreedBoxSub =
      node.agreedTon !== null && node.agreedQuantity !== null && node.agreedUnit && node.agreedUnit !== '吨'
        ? formatQuantity(node.agreedQuantity, { scale: 2, trimZeros: true, unit: node.agreedUnit })
        : null
    const recPct = hasFiniteQuota
      ? Math.min(100, Math.max(0, (node.receivedTon / node.agreedTon!) * 100))
      : 0
    const trPct = hasFiniteQuota
      ? Math.min(100 - recPct, Math.max(0, (node.inTransitTon / node.agreedTon!) * 100))
      : 0
    const totalPct = recPct + trPct
    const hasAnyFulfilled = node.receivedTon > 0 || node.inTransitTon > 0

    const hasConcreteSaleCustomer = Boolean(
      node.customerKey &&
        (node.customerKey.startsWith('group:') || node.customerKey.startsWith('entity:')) &&
        node.customerDisplayName,
    )
    const showSaleCustomerBtn =
      hasConcreteSaleCustomer &&
      (payload?.attribution.customerKey === ALL_CUSTOMERS_KEY ||
        node.customerKey !== payload?.attribution.customerKey)

    const hasActions = node.relatedAddendums.length > 0 || showSaleCustomerBtn || !node.isAnchor
    const productOrNoteText =
      node.productNames.length > 0
        ? node.productNames.join(' / ')
        : isFramework
          ? '年度框架主协议（不限量）'
          : node.dealName || MISSING_VALUE

    if (density === 'compact') {
      const hasFocusOrRel = isSelected || Boolean(focusGraph?.relationBadges.has(node.nodeId))
      const compactProgText = hasFiniteQuota
        ? `${formatQuantity(round3(node.receivedTon + node.inTransitTon), { scale: 1, trimZeros: true })} / ${fmtTon(node.agreedTon!)}`
        : hasAnyFulfilled
          ? `已发 ${fmtTon(round3(node.receivedTon + node.inTransitTon))}`
          : isFramework
            ? '框架不限量'
            : '待排车'
      return (
        <article
          key={node.nodeId}
          role="button"
          tabIndex={0}
          aria-pressed={isSelected}
          data-testid={`cbp-lineage-node-${node.nodeId}`}
          data-card-id={node.nodeId}
          data-compact="true"
          onClick={(e) => {
            e.stopPropagation()
            toggleSelectNode(node.nodeId)
          }}
          onKeyDown={handleCardKeyDown(node.nodeId)}
          className={['cbp-ln-item', 'cbp-ln-item--compact', focusClass].filter(Boolean).join(' ')}
        >
          <div className="cbp-ln-compact__top">
            <span className="cbp-kind-tag cbp-kind-tag--sell" aria-hidden="true">
              卖出
            </span>
            {hasFocusOrRel ? (
              renderRightBadge(node.nodeId, defaultBadge.text, defaultBadge.tone)
            ) : (
              <span className="cbp-ln-mono cbp-ln-compact__code" title={node.code}>
                {node.code}
              </span>
            )}
          </div>
          <div className="cbp-ln-compact__name" title={primaryTitle}>
            {primaryTitle}
          </div>
          {hasFiniteQuota ? (
            <div className="cbp-mini-bar" aria-hidden="true">
              <span style={{ width: `${Math.min(100, totalPct)}%` }} />
            </div>
          ) : null}
          <div className="cbp-ln-compact__sub">
            <span className="cbp-ln-compact__metric cbp-num" title={compactProgText}>
              {compactProgText}
            </span>
          </div>
        </article>
      )
    }

    if (density === 'deep') {
      const matchedBatches = batchesBySaleNodeId.get(node.nodeId) ?? []
      const matchedPlans = (payload?.fulfillmentHub.supplyPlans ?? []).filter(
        (sp) => sp.salesContractId === node.folioContractId,
      )
      const matchedBridges = (payload?.fulfillmentHub.contractLinkBridges ?? []).filter(
        (clb) => clb.salesContractId === node.folioContractId,
      )

      return (
        <article
          key={node.nodeId}
          role="button"
          tabIndex={0}
          aria-pressed={isSelected}
          data-testid={`cbp-lineage-node-${node.nodeId}`}
          data-card-id={node.nodeId}
          data-deep="true"
          onClick={() => toggleSelectNode(node.nodeId)}
          onKeyDown={handleCardKeyDown(node.nodeId)}
          className={['cbp-ln-item', 'cbp-ln-item--deep', focusClass].filter(Boolean).join(' ')}
        >
          {/* 1. Header: Kind + Title + Code + Status + Customer / Re-anchor */}
          <div className="cbp-ln-deep-head">
            <div className="cbp-ln-deep-head__main">
              <span className="cbp-kind-tag cbp-kind-tag--sell" aria-hidden="true">
                卖出
              </span>
              <span className="cbp-ln-deep-head__title" title={primaryTitle}>
                {primaryTitle}
              </span>
              <span className="cbp-ln-mono cbp-party-code">{node.code}</span>
              {renderRightBadge(node.nodeId, defaultBadge.text, defaultBadge.tone)}
            </div>
            <div className="cbp-ln-deep-head__actions" onClick={stopCardToggle}>
              {showSaleCustomerBtn ? (
                <button
                  type="button"
                  className="cbp-ln-link-action"
                  data-testid={`cbp-ln-sale-customer-${node.nodeId}`}
                  onClick={(e) => {
                    stopCardToggle(e)
                    switchToCustomer(node.customerKey!, node.customerDisplayName!)
                  }}
                >
                  <span>{node.customerDisplayName}</span>
                  <ArrowUpRight size={11} aria-hidden="true" />
                </button>
              ) : null}
              {!node.isAnchor ? (
                <button
                  type="button"
                  className="cbp-ln-link-action"
                  data-testid={`cbp-ln-reanchor-${node.nodeId}`}
                  onClick={(e) => {
                    stopCardToggle(e)
                    switchToContract(node.folioContractId, node.title || node.code)
                  }}
                >
                  <span>查看此单链路</span>
                  <ArrowUpRight size={12} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>

          {/* 1b. Buyer, Own Entity, Sub-Business, Product & Tax-Inclusive Amount */}
          <div className="cbp-ln-deep-meta">
            <span className="cbp-ln-deep-meta__item">
              <span className="cbp-ln-deep-meta__label">买方签约主体</span>
              <strong className="cbp-ln-deep-meta__val">{buyerText}</strong>
            </span>
            {ownEntityText ? (
              <span className="cbp-ln-deep-meta__item">
                <span className="cbp-ln-deep-meta__label">我方销售主体</span>
                <span className="cbp-ln-deep-meta__val">{ownEntityText}</span>
              </span>
            ) : null}
            {node.dealName ? (
              <span className="cbp-ln-deep-meta__item" onClick={stopCardToggle}>
                <span className="cbp-ln-deep-meta__label">所属子业务</span>
                {node.dealId ? (
                  <button
                    type="button"
                    className="cbp-ln-link-btn"
                    onClick={() => switchToDeal(node.dealId!, node.dealName!)}
                  >
                    {node.dealName}
                  </button>
                ) : (
                  <span className="cbp-ln-deep-meta__val">{node.dealName}</span>
                )}
              </span>
            ) : null}
            <span className="cbp-ln-deep-meta__item">
              <span className="cbp-ln-deep-meta__label">标的产品</span>
              <span className="cbp-ln-deep-meta__val">{productOrNoteText}</span>
            </span>
            <span
              className="cbp-ln-deep-meta__item cbp-ln-deep-meta__item--push"
              title={node.amountMissingReason ?? undefined}
            >
              <span className="cbp-ln-deep-meta__label">销售含税总额</span>
              <strong className="cbp-num cbp-ln-item__amount">{amountLabel}</strong>
            </span>
          </div>

          {/* 2. Four-State Delivery Progress Band */}
          <div className="cbp-ln-deep-progress-wrap">
            {hasFiniteQuota ? (
              <div
                className="cbp-wide-progress"
                role="progressbar"
                aria-label="销售交付进度"
                aria-valuemin={0}
                aria-valuemax={node.agreedTon!}
                aria-valuenow={round3(node.receivedTon + node.inTransitTon)}
                data-testid={`cbp-ln-wide-progress-${node.nodeId}`}
              >
                <div className="cbp-wide-progress__fills" aria-hidden="true">
                  <div className="cbp-wide-progress__fill-main" style={{ width: `${recPct}%` }} />
                  <div className="cbp-wide-progress__fill-transit" style={{ width: `${trPct}%` }} />
                </div>
                <div className="cbp-wide-progress__label">
                  <span className="cbp-wide-progress__text">
                    实收 {formatQuantity(round3(node.receivedTon), { scale: 2, trimZeros: true })} · 在途{' '}
                    {formatQuantity(round3(node.inTransitTon), { scale: 2, trimZeros: true })} / 总量{' '}
                    {fmtTon(node.agreedTon!)}
                  </span>
                  <span className="cbp-wide-progress__pct">
                    {formatPercent(totalPct, { scale: 1, input: 'percent' })}
                  </span>
                </div>
              </div>
            ) : (
              <div
                className="cbp-wide-progress cbp-wide-progress--unlimited"
                data-testid={`cbp-ln-wide-progress-${node.nodeId}`}
              >
                <div className="cbp-wide-progress__label">
                  <span className="cbp-wide-progress__text">
                    {hasAnyFulfilled
                      ? `实收 ${fmtTon(node.receivedTon)} · 在途 ${fmtTon(node.inTransitTon)} / 总额度 ${MISSING_VALUE}`
                      : isFramework
                        ? '尚无排车记录 · 框架不限量'
                        : '尚无排车记录'}
                  </span>
                  <span className="cbp-wide-progress__pct">
                    {isFramework && hasAnyFulfilled ? '框架不限量' : MISSING_VALUE}
                  </span>
                </div>
              </div>
            )}

            <div className="cbp-ln-4state">
              <div className="cbp-ln-4state__cell">
                <span className="cbp-ln-4state__label">签约总量</span>
                <strong className="cbp-ln-4state__val cbp-num">
                  {isFramework
                    ? '框架不限量'
                    : node.agreedTon !== null
                      ? fmtTon(node.agreedTon)
                      : MISSING_VALUE}
                </strong>
                {agreedBoxSub ? <span className="cbp-ln-4state__sub cbp-num">{agreedBoxSub}</span> : null}
              </div>
              <div className="cbp-ln-4state__cell">
                <span className="cbp-ln-4state__label">客户已实收</span>
                <strong className="cbp-ln-4state__val cbp-num">{fmtTon(node.receivedTon)}</strong>
              </div>
              <div className="cbp-ln-4state__cell">
                <span className="cbp-ln-4state__label">在途配送中</span>
                <strong className="cbp-ln-4state__val cbp-num">{fmtTon(node.inTransitTon)}</strong>
              </div>
              <div className="cbp-ln-4state__cell">
                <span className="cbp-ln-4state__label">待排车余量</span>
                <strong className="cbp-ln-4state__val cbp-num">
                  {isFramework ? `框架不限量 / ${MISSING_VALUE}` : fmtTon(node.pendingPickupTon)}
                </strong>
              </div>
            </div>
          </div>

          {/* 3. Directly Expanded Upstream Supply Sources & Delivery Batches */}
          <section
            className="cbp-ln-deep-section"
            data-testid={`cbp-ln-sale-deep-delivery-${node.nodeId}`}
            onClick={stopCardToggle}
          >
            <div className="cbp-ln-deep-section__head">
              <span>供货来源与交付车次明细</span>
              <span className="cbp-muted cbp-num">
                {matchedBatches.length > 0 ? `${matchedBatches.length} 车次` : '0 车次'}
                {matchedPlans.length > 0 ? ` · ${matchedPlans.length} 锁量` : ''}
                {matchedBridges.length > 0 ? ` · ${matchedBridges.length} 绑定` : ''}
              </span>
            </div>

            {matchedBatches.length > 0 ? (
              <table className="cbp-ln-deep-table">
                <thead>
                  <tr>
                    <th>订单号</th>
                    <th>履约模式</th>
                    <th>上游货源</th>
                    <th>送货车牌司机</th>
                    <th className="cbp-od-table__num">实提 / 实收</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  {matchedBatches.map(({ batch }) => {
                    const bMode = resolveBatchFulfillmentMode(batch)
                    const bMeta = getFulfillmentModeMeta(bMode, batch.businessType)
                    const bRoute = buildBatchRouteTitle(batch, bMode)
                    const bVehicles = resolveBatchVehicles(batch)
                    const vFirst = bVehicles[0] ?? null
                    const vehicleText = vFirst
                      ? `${vFirst.vehicleNumber || '待排车'}${vFirst.driverName ? ` ${vFirst.driverName}` : ''}${bVehicles.length > 1 ? ` 等${bVehicles.length}车` : ''}`
                      : '待排车'
                    const bStatusText = FULFILLMENT_STATUS_LABELS[batch.fulfillmentStatus] ?? batch.fulfillmentStatus
                    const bStatusTone = getBatchStatusTone(batch.fulfillmentStatus)
                    const pickTonText = batch.pickupQtyTon !== null ? fmtTon(batch.pickupQtyTon) : MISSING_VALUE
                    const recTonText = batch.receivedQtyTon !== null ? fmtTon(batch.receivedQtyTon) : MISSING_VALUE

                    return (
                      <tr key={batch.nodeId}>
                        <td className="cbp-ln-mono">
                          {batch.dispatchBatchId ? (
                            <button
                              type="button"
                              className="cbp-ln-link-btn cbp-ln-mono"
                              onClick={() => switchToBatch(batch.dispatchBatchId!, bRoute)}
                            >
                              {batch.batchCode}
                            </button>
                          ) : (
                            batch.batchCode
                          )}
                        </td>
                        <td>
                          <span className={`cbp-kind-tag ${bMeta.tagClass}`}>{bMeta.shortLabel}</span>
                        </td>
                        <td>
                          {batch.purchaseAllocations.length > 0 ? (
                            <div className="cbp-ln-deep-dests">
                              {batch.purchaseAllocations.map((pa) =>
                                pa.folioContractId ? (
                                  <button
                                    key={pa.allocationId}
                                    type="button"
                                    className="cbp-ln-link-btn"
                                    onClick={() =>
                                      switchToContract(
                                        pa.folioContractId!,
                                        pa.contractTitle || pa.contractCode || pa.folioContractId!,
                                      )
                                    }
                                  >
                                    {pa.contractTitle || pa.contractCode || MISSING_VALUE}
                                  </button>
                                ) : (
                                  <span key={pa.allocationId}>
                                    {pa.contractTitle || pa.contractCode || MISSING_VALUE}
                                  </span>
                                ),
                              )}
                              {batch.maskedPurchaseAllocationCount > 0 ? (
                                <span className="cbp-ln-masked-note">
                                  另含 {batch.maskedPurchaseAllocationCount} 笔范围外采购配货
                                </span>
                              ) : null}
                            </div>
                          ) : batch.maskedPurchaseAllocationCount > 0 ? (
                            <span className="cbp-ln-masked-note">
                              范围外采购配货（{batch.maskedPurchaseAllocationCount} 笔）
                            </span>
                          ) : (
                            <span className="cbp-muted">
                              {batch.shipFromWarehouseName
                                ? `现货备库仓：${batch.shipFromWarehouseName}`
                                : '现货备库出库'}
                            </span>
                          )}
                        </td>
                        <td>{vehicleText}</td>
                        <td className="cbp-od-table__num cbp-num">
                          {pickTonText} / {recTonText}
                        </td>
                        <td>
                          <span className={`cbp-ln-tag cbp-ln-tag--${bStatusTone}`}>{bStatusText}</span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            ) : matchedPlans.length === 0 && matchedBridges.length === 0 ? (
              <div className="cbp-ln-deep-empty">尚无交付排车记录</div>
            ) : null}

            {matchedPlans.length > 0 || matchedBridges.length > 0 ? (
              <div className="cbp-ln-deep-sublist">
                {matchedPlans.map((sp) => (
                  <div key={sp.nodeId} className="cbp-ln-inline-expand__row">
                    <div className="cbp-ln-inline-expand__main">
                      <span className="cbp-kind-tag cbp-kind-tag--outbound">提前锁量</span>
                      <span>
                        {sp.purchaseContractCode ? `采购单 ${sp.purchaseContractCode}` : '现货备库池'} · {sp.productName}
                      </span>
                      {sp.targetWarehouseName ? <span className="cbp-muted">→ {sp.targetWarehouseName}</span> : null}
                    </div>
                    <span className="cbp-num">
                      {sp.plannedQuantity !== null
                        ? formatQuantity(sp.plannedQuantity, {
                            scale: 2,
                            trimZeros: true,
                            unit: sp.plannedUnit ?? '',
                          })
                        : MISSING_VALUE}
                    </span>
                  </div>
                ))}
                {matchedBridges.map((clb) => (
                  <div key={clb.nodeId} className="cbp-ln-inline-expand__row">
                    <div className="cbp-ln-inline-expand__main">
                      <span className="cbp-kind-tag cbp-kind-tag--direct">绑定货源</span>
                      <span className="cbp-ln-mono">{clb.purchaseContractCode}</span>
                      <span className="cbp-muted">已绑定待排车</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </section>

          {/* 4. Directly Expanded Related Addendums (No secondary collapse) */}
          {node.relatedAddendums.length > 0 ? (
            <section
              className="cbp-ln-deep-section"
              data-testid={`cbp-ln-addendum-panel-${node.nodeId}`}
              onClick={stopCardToggle}
            >
              <div className="cbp-ln-deep-section__head">
                <span>主合同与补充协议</span>
                <span className="cbp-muted cbp-num">{node.relatedAddendums.length} 份</span>
              </div>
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
                    <span className="cbp-ln-mono">{add.code}</span>
                    <span className="cbp-micro-tag">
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
            </section>
          ) : null}
        </article>
      )
    }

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
            <span className="cbp-kind-tag cbp-kind-tag--sell" aria-hidden="true">
              卖出
            </span>
            <span className="cbp-ln-item__title-text">{primaryTitle}</span>
          </div>
          <div className="cbp-ln-item__badge-slot">
            {renderRightBadge(node.nodeId, defaultBadge.text, defaultBadge.tone)}
          </div>
        </div>

        <div className="cbp-party-spotlight">
          <div className="cbp-party-spotlight__main">
            <span className="cbp-party-role">买方客户</span>
            <span className="cbp-party-name" title={buyerText}>
              {buyerText}
            </span>
          </div>
          <span className="cbp-ln-mono cbp-party-code">{node.code}</span>
        </div>

        {hasFiniteQuota ? (
          <div
            className="cbp-wide-progress"
            role="progressbar"
            aria-label="销售交付进度"
            aria-valuemin={0}
            aria-valuemax={node.agreedTon!}
            aria-valuenow={round3(node.receivedTon + node.inTransitTon)}
            data-testid={`cbp-ln-wide-progress-${node.nodeId}`}
          >
            <div className="cbp-wide-progress__fills" aria-hidden="true">
              <div className="cbp-wide-progress__fill-main" style={{ width: `${recPct}%` }} />
              <div className="cbp-wide-progress__fill-transit" style={{ width: `${trPct}%` }} />
            </div>
            <div className="cbp-wide-progress__label">
              <span className="cbp-wide-progress__text">
                实收 {formatQuantity(round3(node.receivedTon), { scale: 2, trimZeros: true })} · 在途{' '}
                {formatQuantity(round3(node.inTransitTon), { scale: 2, trimZeros: true })} / 总量{' '}
                {fmtTon(node.agreedTon!)}
              </span>
              <span className="cbp-wide-progress__pct">
                {formatPercent(totalPct, { scale: 1, input: 'percent' })}
              </span>
            </div>
          </div>
        ) : (
          <div
            className="cbp-wide-progress cbp-wide-progress--unlimited"
            data-testid={`cbp-ln-wide-progress-${node.nodeId}`}
          >
            <div className="cbp-wide-progress__label">
              <span className="cbp-wide-progress__text">
                {hasAnyFulfilled
                  ? `实收 ${fmtTon(node.receivedTon)} · 在途 ${fmtTon(node.inTransitTon)} / 总额度 ${MISSING_VALUE}`
                  : isFramework
                    ? '尚无排车记录 · 框架不限量'
                    : '尚无排车记录'}
              </span>
              <span className="cbp-wide-progress__pct">
                {isFramework && hasAnyFulfilled ? '框架不限量' : MISSING_VALUE}
              </span>
            </div>
          </div>
        )}

        <div className="cbp-contract-meta-row">
          <span className="cbp-contract-meta-row__left" title={productOrNoteText}>
            {productOrNoteText}
          </span>
          <strong className="cbp-num cbp-ln-item__amount">{amountLabel}</strong>
        </div>

        {hasActions ? (
          <div className="cbp-ln-item__foot" onClick={stopCardToggle}>
            <div className="cbp-ln-item__foot-left">
              {showSaleCustomerBtn ? (
                <button
                  type="button"
                  className="cbp-ln-link-action"
                  data-testid={`cbp-ln-sale-customer-${node.nodeId}`}
                  onClick={(e) => {
                    stopCardToggle(e)
                    switchToCustomer(node.customerKey!, node.customerDisplayName!)
                  }}
                >
                  <span>{node.customerDisplayName}</span>
                  <ArrowUpRight size={11} aria-hidden="true" />
                </button>
              ) : null}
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
            </div>
            {!node.isAnchor ? (
              <button
                type="button"
                className="cbp-ln-link-action"
                data-testid={`cbp-ln-reanchor-${node.nodeId}`}
                onClick={(e) => {
                  stopCardToggle(e)
                  switchToContract(node.folioContractId, node.title || node.code)
                }}
              >
                <span>查看此单链路</span>
                <ArrowUpRight size={12} aria-hidden="true" />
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

  const renderInlineOrderDetail = (batch: LineageFulfillmentBatchNode) => {
    const mode = resolveBatchFulfillmentMode(batch)
    const modeMeta = getFulfillmentModeMeta(mode, batch.businessType)
    const unit = batch.packageUnit || '箱'
    const vehicles = resolveBatchVehicles(batch)
    const isMaskedOnlySale =
      batch.saleAllocations.length === 0 && batch.maskedSaleAllocationCount > 0

    const hasVariance =
      batch.varianceBoxQty !== null &&
      batch.varianceBoxQty !== undefined &&
      batch.varianceBoxQty !== 0
    const varianceTitle = hasVariance
      ? `${batch.varianceBoxQty! > 0 ? `+${batch.varianceBoxQty}` : batch.varianceBoxQty} ${unit}`
      : batch.receiptStatus && RECEIPT_STATUS_LABELS[batch.receiptStatus]
        ? RECEIPT_STATUS_LABELS[batch.receiptStatus]!
        : MISSING_VALUE
    const varianceSub = hasVariance
      ? batch.varianceReason || '存在实收差额，请关注后续差额处理'
      : batch.actualReceivedDate
        ? `实收日期：${formatDate(batch.actualReceivedDate, { timeZone: 'Asia/Shanghai' })}`
        : batch.receiptStatus === 'pending_receipt'
          ? '尚未登记回单实收'
          : MISSING_VALUE

    const pickupDateStr = batch.pickupDate
      ? formatDate(batch.pickupDate, { timeZone: 'Asia/Shanghai' })
      : null
    const shippingDateStr = batch.shippingDate
      ? formatDate(batch.shippingDate, { timeZone: 'Asia/Shanghai' })
      : batch.dispatchDate
        ? formatDate(batch.dispatchDate, { timeZone: 'Asia/Shanghai' })
        : null
    const arrivalDateStr = batch.arrivalDate
      ? formatDate(batch.arrivalDate, { timeZone: 'Asia/Shanghai' })
      : null
    const actualReceivedDateStr = batch.actualReceivedDate
      ? formatDate(batch.actualReceivedDate, { timeZone: 'Asia/Shanghai' })
      : null

    const fromPlace = batch.shipFromWarehouseName || MISSING_VALUE
    const toPlace =
      batch.shipToWarehouseName || (isMaskedOnlySale ? '其他客户收货仓' : MISSING_VALUE)

    const fromMetaParts = [
      pickupDateStr ? `提货日期：${pickupDateStr}` : null,
      shippingDateStr && shippingDateStr !== pickupDateStr ? `发运日期：${shippingDateStr}` : null,
      batch.pickupStatus && PICKUP_STATUS_LABELS[batch.pickupStatus]
        ? `提货状态：${PICKUP_STATUS_LABELS[batch.pickupStatus]}`
        : null,
    ].filter(Boolean)

    const toMetaParts = [
      batch.receivingCompanyName ? `收货单位：${batch.receivingCompanyName}` : null,
      batch.receiverName
        ? `收货人：${batch.receiverName}${batch.receiverPhone ? ` ${batch.receiverPhone}` : ''}`
        : batch.receiverPhone
          ? `收货电话：${batch.receiverPhone}`
          : null,
      batch.receiverAddress ? `地址：${batch.receiverAddress}` : null,
      actualReceivedDateStr
        ? `实收日期：${actualReceivedDateStr}`
        : arrivalDateStr
          ? `预计到货：${arrivalDateStr}`
          : null,
    ].filter(Boolean)

    const formatAllocQty = (a: PanoramaOrderContractAllocation): string => {
      const ton = allocPrimaryTon(a)
      const box = a.receivedBoxQty ?? a.pickupBoxQty ?? a.orderedBoxQty
      if (ton !== null && box !== null && Number.isFinite(box)) {
        return `${fmtTon(ton)}（${formatQuantity(box, { scale: 2, trimZeros: true, unit })}）`
      }
      if (ton !== null) return fmtTon(ton)
      if (box !== null && Number.isFinite(box)) {
        return formatQuantity(box, { scale: 2, trimZeros: true, unit })
      }
      return MISSING_VALUE
    }

    return (
      <div
        className="cbp-ln-inline-od"
        data-testid={`cbp-ln-order-inline-detail-${batch.nodeId}`}
        onClick={stopCardToggle}
      >
        {hasVariance ? (
          <div className="cbp-ln-inline-od__variance">
            <strong>回单实收差额：{varianceTitle}</strong>
            <span>{varianceSub}</span>
          </div>
        ) : null}

        {/* Vehicles (All trucks, driver & copyable phone, strictly honoring redaction) */}
        <section className="cbp-ln-inline-od__sec">
          <div className="cbp-ln-inline-od__title">
            <span>承运车辆与司机（{vehicles.length > 0 ? `共 ${vehicles.length} 辆车` : '待排车'}）</span>
            <span>{modeMeta.legRoleLong}</span>
          </div>
          {vehicles.length > 0 ? (
            <div className="cbp-ln-inline-od__vehicles">
              {vehicles.map((v, idx) => (
                <div key={v.id} className="cbp-ln-inline-od__veh-row">
                  <div className="cbp-ln-inline-od__veh-ident">
                    <span className="cbp-ln-inline-od__veh-seq">第 {idx + 1} 车</span>
                    <span className="cbp-plate-badge">{v.vehicleNumber || '待排车'}</span>
                    <strong className="cbp-driver-person">{v.driverName || MISSING_VALUE}</strong>
                    {v.isAssignedToLine && vehicles.length > 1 ? (
                      <span className="cbp-ln-tag cbp-ln-tag--brand">本行车辆</span>
                    ) : null}
                    {v.vehicleType ? <span className="cbp-muted">{v.vehicleType}</span> : null}
                    {v.externalSharedTonnage !== null ? (
                      <span className="cbp-muted">外部拼车 {fmtTon(v.externalSharedTonnage)}</span>
                    ) : null}
                    {v.code ? <span className="cbp-ln-mono">{v.code}</span> : null}
                  </div>
                  <div className="cbp-ln-inline-od__veh-phone">
                    {v.driverPhone ? (
                      <>
                        <span className="cbp-ln-mono">{v.driverPhone}</span>
                        <CopyButton
                          value={v.driverPhone}
                          label="复制"
                          copiedLabel="已复制"
                          variant="secondary"
                          className="cbp-driver-copy-btn"
                          aria-label={`复制第 ${idx + 1} 车司机电话 ${v.driverPhone}`}
                        />
                      </>
                    ) : (
                      <span className="cbp-ln-mono cbp-muted">{MISSING_VALUE}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="cbp-od-empty">尚未登记排车与司机信息（{MISSING_VALUE}）</div>
          )}
        </section>

        {/* Origin & Destination Warehouse Handover */}
        <section className="cbp-ln-inline-od__sec">
          <div className="cbp-ln-inline-od__title">
            <span>提送货路线与仓库交接</span>
            <span>
              回单状态：{varianceTitle}
              {!hasVariance && varianceSub !== MISSING_VALUE ? ` · ${varianceSub}` : ''}
            </span>
          </div>
          <div className="cbp-od-route-grid">
            <div className="cbp-od-route-stop">
              <span className="cbp-od-route-stop__role">{modeMeta.fromRole}</span>
              <span className="cbp-od-route-stop__place">{fromPlace}</span>
              <span className="cbp-od-route-stop__meta">
                {fromMetaParts.length > 0 ? fromMetaParts.join(' · ') : MISSING_VALUE}
              </span>
            </div>
            <div className="cbp-od-route-arrow" aria-hidden="true">
              <ArrowRight size={14} />
            </div>
            <div className="cbp-od-route-stop">
              <span className="cbp-od-route-stop__role">{modeMeta.toRole}</span>
              <span className="cbp-od-route-stop__place">{toPlace}</span>
              <span className="cbp-od-route-stop__meta">
                {toMetaParts.length > 0 ? toMetaParts.join(' · ') : MISSING_VALUE}
              </span>
            </div>
          </div>
        </section>

        {/* Buy & Sell Contract Allocations */}
        <section className="cbp-ln-inline-od__sec">
          <div className="cbp-ln-inline-od__title">
            <span>买进 / 卖出合同配货归属</span>
          </div>
          <table className="cbp-od-table">
            <thead>
              <tr>
                <th>方向</th>
                <th>合同 / 货源名称</th>
                <th className="cbp-od-table__num">本单分配数量</th>
              </tr>
            </thead>
            <tbody>
              {batch.purchaseAllocations.map((pa) => (
                <tr key={pa.allocationId}>
                  <td>
                    <span className="cbp-kind-tag cbp-kind-tag--buy">买进</span>
                  </td>
                  <td>
                    {pa.folioContractId ? (
                      <button
                        type="button"
                        className="cbp-ln-link-btn"
                        onClick={() =>
                          switchToContract(
                            pa.folioContractId!,
                            pa.contractTitle || pa.contractCode || pa.folioContractId!,
                          )
                        }
                      >
                        {pa.contractTitle || pa.contractCode || MISSING_VALUE}
                      </button>
                    ) : (
                      <span>{pa.contractTitle || pa.contractCode || MISSING_VALUE}</span>
                    )}
                    {pa.contractCode ? (
                      <span className="cbp-ln-mono cbp-od-table__code">{pa.contractCode}</span>
                    ) : null}
                    {pa.counterpartyName ? (
                      <span className="cbp-muted"> · {pa.counterpartyName}</span>
                    ) : null}
                  </td>
                  <td className="cbp-od-table__num cbp-num">{formatAllocQty(pa)}</td>
                </tr>
              ))}
              {batch.purchaseAllocations.length === 0 && batch.maskedPurchaseAllocationCount === 0 ? (
                <tr>
                  <td>
                    <span className="cbp-kind-tag cbp-kind-tag--outbound">货源</span>
                  </td>
                  <td className="cbp-muted">
                    {batch.shipFromWarehouseName
                      ? batch.shipFromWarehouseName.includes('备库')
                        ? `${batch.shipFromWarehouseName}出库`
                        : `${batch.shipFromWarehouseName}备库出库`
                      : MISSING_VALUE}
                  </td>
                  <td className="cbp-od-table__num cbp-num">{MISSING_VALUE}</td>
                </tr>
              ) : null}
              {batch.maskedPurchaseAllocationCount > 0 ? (
                <tr>
                  <td>
                    <span className="cbp-kind-tag cbp-kind-tag--buy">买进</span>
                  </td>
                  <td colSpan={2} className="cbp-ln-masked-note">
                    另含 {batch.maskedPurchaseAllocationCount} 笔范围外采购配货（不在当前查看范围）
                  </td>
                </tr>
              ) : null}

              {batch.saleAllocations.map((sa) => (
                <tr key={sa.allocationId}>
                  <td>
                    <span className="cbp-kind-tag cbp-kind-tag--sell">卖出</span>
                  </td>
                  <td>
                    {sa.folioContractId ? (
                      <button
                        type="button"
                        className="cbp-ln-link-btn"
                        onClick={() =>
                          switchToContract(
                            sa.folioContractId!,
                            sa.contractTitle || sa.contractCode || sa.folioContractId!,
                          )
                        }
                      >
                        {sa.contractTitle || sa.contractCode || MISSING_VALUE}
                      </button>
                    ) : (
                      <span>{sa.contractTitle || sa.contractCode || MISSING_VALUE}</span>
                    )}
                    {sa.contractCode ? (
                      <span className="cbp-ln-mono cbp-od-table__code">{sa.contractCode}</span>
                    ) : null}
                    {sa.counterpartyName ? (
                      <span className="cbp-muted"> · {sa.counterpartyName}</span>
                    ) : null}
                  </td>
                  <td className="cbp-od-table__num cbp-num">{formatAllocQty(sa)}</td>
                </tr>
              ))}
              {batch.saleAllocations.length === 0 && batch.maskedSaleAllocationCount === 0 ? (
                <tr>
                  <td>
                    <span className="cbp-kind-tag cbp-kind-tag--sell">卖出</span>
                  </td>
                  <td className="cbp-muted">
                    {mode === 'stockpile_inbound'
                      ? '暂未绑定销售单（备库入仓）'
                      : mode === 'transfer_or_sample'
                        ? batch.businessType === 'sample'
                          ? '样品寄送（不计销售）'
                          : '内部仓间移库（不计销售）'
                        : MISSING_VALUE}
                  </td>
                  <td className="cbp-od-table__num cbp-num">{MISSING_VALUE}</td>
                </tr>
              ) : null}
              {batch.maskedSaleAllocationCount > 0 ? (
                <tr>
                  <td>
                    <span className="cbp-kind-tag cbp-kind-tag--sell">卖出</span>
                  </td>
                  <td colSpan={2} className="cbp-ln-masked-note">
                    另含 {batch.maskedSaleAllocationCount} 笔范围外销售配货（不在当前查看范围）
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </section>

        {/* Other Costs Breakdown */}
        <section className="cbp-ln-inline-od__sec">
          <div className="cbp-ln-inline-od__title">
            <span>其他费用分摊明细</span>
          </div>
          <table className="cbp-od-table">
            <thead>
              <tr>
                <th>费用单号</th>
                <th>费用类型</th>
                <th>承担方</th>
                <th className="cbp-od-table__num">本单分摊金额</th>
              </tr>
            </thead>
            <tbody>
              {batch.costItems.length > 0 ? (
                batch.costItems.map((ci) => (
                  <tr key={ci.id}>
                    <td className="cbp-ln-mono">{ci.code || ci.label}</td>
                    <td>{COST_TYPE_LABELS[ci.costType] ?? ci.costType}</td>
                    <td>{BORNE_BY_LABELS[ci.borneBy]}承担</td>
                    <td className="cbp-od-table__num cbp-num">
                      <strong>
                        {ci.scopedAmount !== null
                          ? formatMoney(ci.scopedAmount, { currency: ci.currency, scale: 2 })
                          : MISSING_VALUE}
                      </strong>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={4} className="cbp-muted">
                    本单暂无登记其他费用（{MISSING_VALUE}）
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>

        {batch.notes ? (
          <section className="cbp-ln-inline-od__sec">
            <div className="cbp-ln-inline-od__title">
              <span>批次备注</span>
            </div>
            <div className="cbp-od-notes">{batch.notes}</div>
          </section>
        ) : null}

        {onOpenDispatchBatch && batch.dispatchBatchId ? (
          <div className="cbp-ln-inline-od__actions">
            <Button
              variant="secondary"
              data-testid={`cbp-ln-order-edit-draft-${batch.nodeId}`}
              onClick={() => onOpenDispatchBatch(batch.dispatchBatchId!)}
            >
              去制单台编辑此单
            </Button>
          </div>
        ) : null}
      </div>
    )
  }

  const compactLane1 = zoomedLane === 2 || zoomedLane === 3
  const compactLane2 = zoomedLane === 1 || zoomedLane === 3
  const compactLane3 = zoomedLane === 1 || zoomedLane === 2

  const densityLane1: LaneDensity = zoomedLane === 1 ? 'deep' : compactLane1 ? 'compact' : 'balanced'
  const densityLane2: LaneDensity = zoomedLane === 2 ? 'deep' : compactLane2 ? 'compact' : 'balanced'
  const densityLane3: LaneDensity = zoomedLane === 3 ? 'deep' : compactLane3 ? 'compact' : 'balanced'

  const orderedPurchases = sortLinkedFirst(filteredPurchases, compactLane1)
  const orderedBatches = sortLinkedFirst(filteredBatches, compactLane2)
  const orderedSupplyPlans = sortLinkedFirst(filteredSupplyPlans, compactLane2)
  const orderedBridges = sortLinkedFirst(filteredBridges, compactLane2)
  const orderedSales = sortLinkedFirst(filteredSales, compactLane3)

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

            {/* 3-Column Recessed Lane Trays: Balanced by Default, Zoomable per Lane (1/2/3 & Esc) */}
            <section
              className="cbp-ln-ledger-sheet"
              data-zoom={zoomedLane ?? 0}
              data-testid="cbp-ln-ledger-sheet"
              aria-label="三栏业务链路台账"
            >
              {/* Column ①: 买进合同 / 现货备库池 */}
              <div
                className={['cbp-ln-ledger-col', zoomedLane === 1 ? 'is-zoomed' : '', compactLane1 ? 'is-compact' : '']
                  .filter(Boolean)
                  .join(' ')}
                data-ring="upstream"
                data-lane="1"
                data-active={zoomedLane === 1 ? 'true' : 'false'}
                onClick={compactLane1 ? () => setZoomedLane(1) : undefined}
              >
                <header
                  className="cbp-ln-ledger-col__head"
                  title={compactLane1 ? '点击展开 1 买进合同主舞台（快捷键 1）' : undefined}
                >
                  <span className="cbp-ln-ledger-col__title">
                    <span className="cbp-ln-role cbp-ln-role--pur" aria-hidden="true">
                      1
                    </span>
                    <span className="cbp-ln-ledger-col__title-txt">买进合同 / 现货备库池</span>
                  </span>
                  <div className="cbp-ln-ledger-col__right">
                    <span className="cbp-ln-ledger-col__summary cbp-num" data-testid="cbp-ln-col-count-1">
                      {filteredPurchases.length} 份
                    </span>
                    <button
                      type="button"
                      className="cbp-ln-zoom-btn"
                      aria-pressed={zoomedLane === 1}
                      data-testid="cbp-ln-zoom-btn-1"
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleZoomLane(1)
                      }}
                    >
                      {zoomedLane === 1 ? '三栏平铺' : compactLane1 ? '展开' : '放大此栏'}
                    </button>
                  </div>
                </header>
                <div className="cbp-ln-ledger-list">
                  {orderedPurchases.length > 0 ? (
                    orderedPurchases.map((node) => renderUpstreamRow(node, densityLane1))
                  ) : (
                    <div className="cbp-ln-ledger-empty">
                      {kw ? '没有匹配的买进合同或现货备库池' : '暂无关联的买进合同或现货出库'}
                    </div>
                  )}
                </div>
              </div>

              {/* Column ②: 履约订单（分模式 · 数量 · 司机 · 费用） */}
              <div
                className={['cbp-ln-ledger-col', zoomedLane === 2 ? 'is-zoomed' : '', compactLane2 ? 'is-compact' : '']
                  .filter(Boolean)
                  .join(' ')}
                data-ring="hub"
                data-lane="2"
                data-active={zoomedLane === 2 ? 'true' : 'false'}
                onClick={compactLane2 ? () => setZoomedLane(2) : undefined}
              >
                <header
                  className="cbp-ln-ledger-col__head"
                  title={compactLane2 ? '点击展开 2 履约订单主舞台（快捷键 2）' : undefined}
                >
                  <span className="cbp-ln-ledger-col__title">
                    <span className="cbp-ln-role cbp-ln-role--bat" aria-hidden="true">
                      2
                    </span>
                    <span className="cbp-ln-ledger-col__title-txt">履约订单（分模式 · 数量 · 司机 · 费用）</span>
                  </span>
                  <div className="cbp-ln-ledger-col__right">
                    <span className="cbp-ln-ledger-col__summary cbp-num" data-testid="cbp-ln-col-count-2">
                      {hubSummaryText}
                    </span>
                    <button
                      type="button"
                      className="cbp-ln-zoom-btn"
                      aria-pressed={zoomedLane === 2}
                      data-testid="cbp-ln-zoom-btn-2"
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleZoomLane(2)
                      }}
                    >
                      {zoomedLane === 2 ? '三栏平铺' : compactLane2 ? '展开' : '放大此栏'}
                    </button>
                  </div>
                </header>
                <div className="cbp-ln-ledger-list">
                  {orderedBatches.map((batch) => renderBatchRow(batch, densityLane2))}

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

                  {orderedSupplyPlans.map((plan) => {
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
                    if (compactLane2) {
                      return (
                        <article
                          key={plan.nodeId}
                          role="button"
                          tabIndex={0}
                          aria-pressed={isSelected}
                          data-testid={`cbp-lineage-node-${plan.nodeId}`}
                          data-card-id={plan.nodeId}
                          data-compact="true"
                          onClick={(e) => {
                            e.stopPropagation()
                            toggleSelectNode(plan.nodeId)
                          }}
                          onKeyDown={handleCardKeyDown(plan.nodeId)}
                          className={['cbp-ln-item', 'cbp-ln-item--compact', focusClass]
                            .filter(Boolean)
                            .join(' ')}
                        >
                          <div className="cbp-ln-compact__top">
                            <span className="cbp-kind-tag cbp-kind-tag--outbound">提前锁量</span>
                            {renderRightBadge(plan.nodeId, qtyText, 'warning')}
                          </div>
                          <div className="cbp-ln-compact__name" title={`${plan.productName} · ${qtyText}`}>
                            {plan.productName}
                          </div>
                        </article>
                      )
                    }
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

                  {orderedBridges.map((bridge) => {
                    const isSelected = selectedNodeId === bridge.nodeId
                    const focusClass = getItemFocusClass(bridge.nodeId)
                    if (compactLane2) {
                      return (
                        <article
                          key={bridge.nodeId}
                          role="button"
                          tabIndex={0}
                          aria-pressed={isSelected}
                          data-testid={`cbp-lineage-node-${bridge.nodeId}`}
                          data-card-id={bridge.nodeId}
                          data-compact="true"
                          onClick={(e) => {
                            e.stopPropagation()
                            toggleSelectNode(bridge.nodeId)
                          }}
                          onKeyDown={handleCardKeyDown(bridge.nodeId)}
                          className={['cbp-ln-item', 'cbp-ln-item--compact', focusClass]
                            .filter(Boolean)
                            .join(' ')}
                        >
                          <div className="cbp-ln-compact__top">
                            <span className="cbp-kind-tag cbp-kind-tag--direct">采销绑定</span>
                            {renderRightBadge(bridge.nodeId, '待排车', 'brand')}
                          </div>
                          <div className="cbp-ln-compact__name cbp-ln-mono">
                            {bridge.purchaseContractCode} ➔ {bridge.salesContractCode}
                          </div>
                        </article>
                      )
                    }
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
                      {kw || fulfillmentModeFilter !== 'all'
                        ? '没有匹配的履约订单或锁量'
                        : '暂无履约订单或提前锁量'}
                    </div>
                  ) : null}
                </div>
              </div>

              {/* Column ③: 卖出合同（客户交付） */}
              <div
                className={['cbp-ln-ledger-col', zoomedLane === 3 ? 'is-zoomed' : '', compactLane3 ? 'is-compact' : '']
                  .filter(Boolean)
                  .join(' ')}
                data-ring="downstream"
                data-lane="3"
                data-active={zoomedLane === 3 ? 'true' : 'false'}
                onClick={compactLane3 ? () => setZoomedLane(3) : undefined}
              >
                <header
                  className="cbp-ln-ledger-col__head"
                  title={compactLane3 ? '点击展开 3 卖出合同主舞台（快捷键 3）' : undefined}
                >
                  <span className="cbp-ln-ledger-col__title">
                    <span className="cbp-ln-role cbp-ln-role--sal" aria-hidden="true">
                      3
                    </span>
                    <span className="cbp-ln-ledger-col__title-txt">卖出合同（客户交付）</span>
                  </span>
                  <div className="cbp-ln-ledger-col__right">
                    <span className="cbp-ln-ledger-col__summary cbp-num" data-testid="cbp-ln-col-count-3">
                      {filteredSales.length} 份
                    </span>
                    <button
                      type="button"
                      className="cbp-ln-zoom-btn"
                      aria-pressed={zoomedLane === 3}
                      data-testid="cbp-ln-zoom-btn-3"
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleZoomLane(3)
                      }}
                    >
                      {zoomedLane === 3 ? '三栏平铺' : compactLane3 ? '展开' : '放大此栏'}
                    </button>
                  </div>
                </header>
                <div className="cbp-ln-ledger-list">
                  {orderedSales.length > 0 ? (
                    orderedSales.map((node) => renderSaleRow(node, densityLane3))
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
