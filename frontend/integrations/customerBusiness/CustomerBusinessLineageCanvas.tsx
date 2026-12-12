import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react'
import {
  ArrowUpRight,
  Building2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  GitBranch,
  Layers,
  MousePointerClick,
  Package,
  ReceiptText,
  Truck,
  Warehouse,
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
  emptyTitle?: string
  emptyMessage?: string
}

type ColumnIndex = 1 | 2 | 3 | 4

interface RelationBadge {
  text: string
  tone: 'brand' | 'warning' | 'ok' | 'neutral'
}

interface SelectionFilterResult {
  selectedColumn: ColumnIndex
  selectedLabel: string
  visibleUpstreamIds: Set<string>
  visibleHubIds: Set<string>
  visibleSaleIds: Set<string>
  visibleSubIds: Set<string>
  relationBadges: Map<string, RelationBadge>
}

const EVIDENCE_META: Record<LineageEvidenceKind, { label: string; toneClass: string }> = {
  fulfilled: { label: '已发货', toneClass: 'cbp-micro-tag--ok' },
  supply_link: { label: '提前锁量（待发）', toneClass: 'cbp-micro-tag--warning' },
  contract_link: { label: '已绑定采销单', toneClass: 'cbp-micro-tag--brand' },
  same_deal: { label: '同业务采购', toneClass: '' },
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

function cleanRawEdgeQty(label: string | null): string | null {
  if (!label) return null
  const trimmed = label.trim()
  if (!trimmed) return null
  if (trimmed === '计划预占' || trimmed === '合同关联' || trimmed === '归属' || trimmed === '覆盖不累加') {
    return null
  }
  if (trimmed.startsWith('预占')) {
    const rest = trimmed.replace(/^预占\s*/, '').trim()
    return rest || null
  }
  return trimmed
}

function buildCol1ToCol2Badge(
  edge: LineageEdge,
  upstreamNode: LineageUpstreamPurchaseNode | undefined,
): RelationBadge {
  const qty = cleanRawEdgeQty(edge.label)
  if (edge.kind === 'supply_plan') {
    return {
      text: qty ? `从该采购单锁量 ${qty}` : '从该采购单提前锁量',
      tone: 'warning',
    }
  }
  if (edge.kind === 'contract_link') {
    return { text: '与该采购单绑定', tone: 'brand' }
  }
  if (upstreamNode?.kind === 'warehouse_pool') {
    return {
      text: qty ? `从该仓库出货 ${qty}` : '从该仓库出货',
      tone: 'brand',
    }
  }
  return {
    text: qty ? `从该采购单提货 ${qty}` : '从该采购单提货',
    tone: 'brand',
  }
}

function buildCol2ToCol1Badge(
  edge: LineageEdge,
  upstreamNode: LineageUpstreamPurchaseNode | undefined,
): RelationBadge {
  const qty = cleanRawEdgeQty(edge.label)
  if (edge.kind === 'supply_plan') {
    return {
      text: qty ? `提前锁量供给 ${qty}` : '提前锁量来源',
      tone: 'warning',
    }
  }
  if (edge.kind === 'contract_link') {
    return { text: '绑定采购单', tone: 'brand' }
  }
  if (upstreamNode?.kind === 'warehouse_pool') {
    return {
      text: qty ? `本车从该仓出货 ${qty}` : '供本车现货出库',
      tone: 'brand',
    }
  }
  return {
    text: qty ? `供本车 ${qty}` : '供本车货物',
    tone: 'brand',
  }
}

function buildCol2ToCol3Badge(edge: LineageEdge): RelationBadge {
  const qty = cleanRawEdgeQty(edge.label)
  if (edge.kind === 'supply_plan') {
    return {
      text: qty ? `提前锁量 ${qty}` : '已提前锁量',
      tone: 'warning',
    }
  }
  if (edge.kind === 'contract_link') {
    return { text: '绑定销售单', tone: 'brand' }
  }
  return {
    text: qty ? `本车送达 ${qty}` : '本车送往该合同',
    tone: 'ok',
  }
}

function buildCol3ToCol2Badge(edge: LineageEdge): RelationBadge {
  const qty = cleanRawEdgeQty(edge.label)
  if (edge.kind === 'supply_plan') {
    return {
      text: qty ? `为该合同锁量 ${qty}` : '为该合同提前锁量',
      tone: 'warning',
    }
  }
  if (edge.kind === 'contract_link') {
    return { text: '与该销售单绑定', tone: 'brand' }
  }
  return {
    text: qty ? `送往该销售单 ${qty}` : '送往该销售单',
    tone: 'ok',
  }
}

function buildCol3ToCol4Badge(edge: LineageEdge | undefined): RelationBadge {
  if (!edge) return { text: '该合同所属业务', tone: 'ok' }
  if (edge.label === '覆盖不累加') {
    return { text: '改价/改量（替代原单）', tone: 'warning' }
  }
  const qty = cleanRawEdgeQty(edge.label)
  return {
    text: qty ? `含该合同 ${qty}` : '该合同所属业务',
    tone: 'ok',
  }
}

function buildCol4ToCol3Badge(edge: LineageEdge | undefined): RelationBadge {
  if (!edge) return { text: '归属本业务', tone: 'ok' }
  if (edge.label === '覆盖不累加') {
    return { text: '改价/改量（替代原单）', tone: 'warning' }
  }
  const qty = cleanRawEdgeQty(edge.label)
  return {
    text: qty ? `归属本业务 · ${qty}` : '归属本业务',
    tone: 'ok',
  }
}

function stopCardToggle(e: MouseEvent | KeyboardEvent) {
  e.stopPropagation()
}

export function CustomerBusinessLineageCanvas({
  api,
  anchor,
  onSwitchAnchor,
  onPayloadLoaded,
  variant = 'modal',
  emptyTitle = '暂无关联单据',
  emptyMessage = '当前筛选下没有找到关联的采购、发货或销售记录。',
}: CustomerBusinessLineageCanvasProps) {
  const [payload, setPayload] = useState<CustomerBusinessLineagePayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [batchLimit, setBatchLimit] = useState(5)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({})
  const [showHubCosts, setShowHubCosts] = useState(false)

  const anchorKey = anchor ? `${anchor.anchorKind}:${anchor.anchorId}:${anchor.customerKey ?? ''}` : ''

  // Reset pagination, card selection & expansions when top-level anchor changes
  useEffect(() => {
    if (!anchorKey) {
      setPayload(null)
      setError(null)
      setSelectedNodeId(null)
      return
    }
    setBatchLimit(5)
    setSelectedNodeId(null)
    setExpandedCards({})
    setShowHubCosts(false)
  }, [anchorKey])

  // Fetch lineage payload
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
      })
      .then((res) => {
        if (cancelled) return
        setPayload(res)
        onPayloadLoaded?.(res)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : '加载业务链路失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [api, anchor, batchLimit, onPayloadLoaded])

  const toggleCardSection = useCallback((sectionKey: string) => {
    setExpandedCards((prev) => ({ ...prev, [sectionKey]: !prev[sectionKey] }))
  }, [])

  const toggleSelectNode = useCallback((nodeId: string) => {
    setSelectedNodeId((prev) => (prev === nodeId ? null : nodeId))
  }, [])

  const clearSelection = useCallback(() => {
    setSelectedNodeId(null)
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

  // Build Finder-style 4-column adjacency & directional filter state from payload.edges
  const selectionFilter = useMemo<SelectionFilterResult | null>(() => {
    if (!payload || !selectedNodeId) return null

    const upstreamById = new Map(payload.upstreamPurchases.map((u) => [u.nodeId, u]))
    const batchById = new Map(payload.fulfillmentHub.batches.map((b) => [b.nodeId, b]))
    const planById = new Map(payload.fulfillmentHub.supplyPlans.map((p) => [p.nodeId, p]))
    const bridgeById = new Map(payload.fulfillmentHub.contractLinkBridges.map((c) => [c.nodeId, c]))
    const saleById = new Map(payload.downstreamSales.map((s) => [s.nodeId, s]))
    const subById = new Map(payload.attribution.subBusinesses.map((sub) => [sub.nodeId, sub]))

    let selectedColumn: ColumnIndex | null = null
    let selectedLabel = ''

    if (upstreamById.has(selectedNodeId)) {
      selectedColumn = 1
      selectedLabel = upstreamById.get(selectedNodeId)!.code
    } else if (batchById.has(selectedNodeId)) {
      selectedColumn = 2
      selectedLabel = batchById.get(selectedNodeId)!.batchCode
    } else if (planById.has(selectedNodeId)) {
      selectedColumn = 2
      const plan = planById.get(selectedNodeId)!
      selectedLabel = `${plan.productName}（提前锁量）`
    } else if (bridgeById.has(selectedNodeId)) {
      selectedColumn = 2
      const bridge = bridgeById.get(selectedNodeId)!
      selectedLabel = `${bridge.purchaseContractCode} ➔ ${bridge.salesContractCode}`
    } else if (saleById.has(selectedNodeId)) {
      selectedColumn = 3
      selectedLabel = saleById.get(selectedNodeId)!.code
    } else if (subById.has(selectedNodeId)) {
      selectedColumn = 4
      selectedLabel = subById.get(selectedNodeId)!.name
    }

    if (selectedColumn === null) return null

    const edgesByFrom = new Map<string, LineageEdge[]>()
    const edgesByTo = new Map<string, LineageEdge[]>()
    const addEdgeIndex = (edge: LineageEdge) => {
      const fromList = edgesByFrom.get(edge.fromNodeId) ?? []
      fromList.push(edge)
      edgesByFrom.set(edge.fromNodeId, fromList)

      const toList = edgesByTo.get(edge.toNodeId) ?? []
      toList.push(edge)
      edgesByTo.set(edge.toNodeId, toList)
    }

    for (const edge of payload.edges) {
      addEdgeIndex(edge)
    }

    // Ensure subBusinesses[].saleNodeIds attribution links exist even if mock payloads omit edges
    for (const sub of payload.attribution.subBusinesses) {
      for (const saleNodeId of sub.saleNodeIds) {
        const already = (edgesByFrom.get(saleNodeId) ?? []).some((e) => e.toNodeId === sub.nodeId)
        if (!already && saleById.has(saleNodeId)) {
          addEdgeIndex({
            id: `implicit:${saleNodeId}->${sub.nodeId}`,
            fromNodeId: saleNodeId,
            toNodeId: sub.nodeId,
            kind: 'attribution',
            label: null,
          })
        }
      }
    }

    // Ensure supply plans & contract link bridges have structural fallback links
    for (const sp of payload.fulfillmentHub.supplyPlans) {
      if (sp.purchaseNodeId && upstreamById.has(sp.purchaseNodeId)) {
        const hasIn = (edgesByFrom.get(sp.purchaseNodeId) ?? []).some((e) => e.toNodeId === sp.nodeId)
        if (!hasIn) {
          addEdgeIndex({
            id: `implicit:${sp.purchaseNodeId}->${sp.nodeId}`,
            fromNodeId: sp.purchaseNodeId,
            toNodeId: sp.nodeId,
            kind: 'supply_plan',
            label: sp.plannedQuantity !== null ? `${sp.plannedQuantity}${sp.plannedUnit ?? ''}` : null,
          })
        }
      }
      const saleNodeId = `sale:${sp.salesContractId}`
      if (saleById.has(saleNodeId)) {
        const hasOut = (edgesByFrom.get(sp.nodeId) ?? []).some((e) => e.toNodeId === saleNodeId)
        if (!hasOut) {
          addEdgeIndex({
            id: `implicit:${sp.nodeId}->${saleNodeId}`,
            fromNodeId: sp.nodeId,
            toNodeId: saleNodeId,
            kind: 'supply_plan',
            label: sp.plannedQuantity !== null ? `${sp.plannedQuantity}${sp.plannedUnit ?? ''}` : null,
          })
        }
      }
    }

    for (const clb of payload.fulfillmentHub.contractLinkBridges) {
      if (upstreamById.has(clb.purchaseNodeId)) {
        const hasIn = (edgesByFrom.get(clb.purchaseNodeId) ?? []).some((e) => e.toNodeId === clb.nodeId)
        if (!hasIn) {
          addEdgeIndex({
            id: `implicit:${clb.purchaseNodeId}->${clb.nodeId}`,
            fromNodeId: clb.purchaseNodeId,
            toNodeId: clb.nodeId,
            kind: 'contract_link',
            label: null,
          })
        }
      }
      const saleNodeId = `sale:${clb.salesContractId}`
      if (saleById.has(saleNodeId)) {
        const hasOut = (edgesByFrom.get(clb.nodeId) ?? []).some((e) => e.toNodeId === saleNodeId)
        if (!hasOut) {
          addEdgeIndex({
            id: `implicit:${clb.nodeId}->${saleNodeId}`,
            fromNodeId: clb.nodeId,
            toNodeId: saleNodeId,
            kind: 'contract_link',
            label: null,
          })
        }
      }
    }

    const visibleUpstreamIds = new Set<string>()
    const visibleHubIds = new Set<string>()
    const visibleSaleIds = new Set<string>()
    const visibleSubIds = new Set<string>()
    const relationBadges = new Map<string, RelationBadge>()

    const isHubNode = (id: string) => batchById.has(id) || planById.has(id) || bridgeById.has(id)

    if (selectedColumn === 1) {
      // Selected column stays fully visible so user can click sibling purchase cards immediately
      for (const u of payload.upstreamPurchases) visibleUpstreamIds.add(u.nodeId)

      const selectedUpstream = upstreamById.get(selectedNodeId)
      const outEdges = edgesByFrom.get(selectedNodeId) ?? []
      for (const e of outEdges) {
        if (!isHubNode(e.toNodeId)) continue
        visibleHubIds.add(e.toNodeId)
        relationBadges.set(e.toNodeId, buildCol1ToCol2Badge(e, selectedUpstream))
      }

      if (visibleHubIds.size > 0) {
        for (const hubId of visibleHubIds) {
          for (const e of edgesByFrom.get(hubId) ?? []) {
            if (saleById.has(e.toNodeId)) {
              visibleSaleIds.add(e.toNodeId)
            }
          }
        }
      } else if (selectedUpstream?.evidenceKind === 'same_deal') {
        // same_deal purchase without dispatch/plan edges: keep same-deal sales and clarify no vehicle assigned
        const anchorDealId = payload.anchor.dealId
        const matchingSales = anchorDealId
          ? payload.downstreamSales.filter((s) => s.dealId === anchorDealId)
          : payload.downstreamSales
        const fallbackSales = matchingSales.length > 0 ? matchingSales : payload.downstreamSales
        for (const s of fallbackSales) {
          visibleSaleIds.add(s.nodeId)
          relationBadges.set(s.nodeId, { text: '同业务未指定车次', tone: 'neutral' })
        }
      }

      for (const saleId of visibleSaleIds) {
        for (const e of edgesByFrom.get(saleId) ?? []) {
          if (subById.has(e.toNodeId)) {
            visibleSubIds.add(e.toNodeId)
          }
        }
      }
      if (visibleSubIds.size === 0 && selectedUpstream?.evidenceKind === 'same_deal' && payload.anchor.dealId) {
        const dealSub = payload.attribution.subBusinesses.find((sub) => sub.subBusinessId === payload.anchor.dealId)
        if (dealSub) visibleSubIds.add(dealSub.nodeId)
      }
    } else if (selectedColumn === 2) {
      for (const b of payload.fulfillmentHub.batches) visibleHubIds.add(b.nodeId)
      for (const p of payload.fulfillmentHub.supplyPlans) visibleHubIds.add(p.nodeId)
      for (const c of payload.fulfillmentHub.contractLinkBridges) visibleHubIds.add(c.nodeId)

      for (const e of edgesByTo.get(selectedNodeId) ?? []) {
        if (!upstreamById.has(e.fromNodeId)) continue
        visibleUpstreamIds.add(e.fromNodeId)
        relationBadges.set(e.fromNodeId, buildCol2ToCol1Badge(e, upstreamById.get(e.fromNodeId)))
      }

      for (const e of edgesByFrom.get(selectedNodeId) ?? []) {
        if (!saleById.has(e.toNodeId)) continue
        visibleSaleIds.add(e.toNodeId)
        relationBadges.set(e.toNodeId, buildCol2ToCol3Badge(e))
      }

      for (const saleId of visibleSaleIds) {
        for (const e of edgesByFrom.get(saleId) ?? []) {
          if (subById.has(e.toNodeId)) {
            visibleSubIds.add(e.toNodeId)
          }
        }
      }
    } else if (selectedColumn === 3) {
      for (const s of payload.downstreamSales) visibleSaleIds.add(s.nodeId)

      for (const e of edgesByTo.get(selectedNodeId) ?? []) {
        if (!isHubNode(e.fromNodeId)) continue
        visibleHubIds.add(e.fromNodeId)
        relationBadges.set(e.fromNodeId, buildCol3ToCol2Badge(e))
      }

      for (const hubId of visibleHubIds) {
        for (const e of edgesByTo.get(hubId) ?? []) {
          if (upstreamById.has(e.fromNodeId)) {
            visibleUpstreamIds.add(e.fromNodeId)
          }
        }
      }

      // If no direct fulfillment/plan upstream exists, keep same_deal purchases in the same deal with plain note
      const selectedSale = saleById.get(selectedNodeId)
      if (visibleUpstreamIds.size === 0 && selectedSale) {
        for (const u of payload.upstreamPurchases) {
          if (u.evidenceKind === 'same_deal' && (!payload.anchor.dealId || selectedSale.dealId === payload.anchor.dealId)) {
            visibleUpstreamIds.add(u.nodeId)
            relationBadges.set(u.nodeId, { text: '同业务未指定车次', tone: 'neutral' })
          }
        }
      }

      for (const e of edgesByFrom.get(selectedNodeId) ?? []) {
        if (!subById.has(e.toNodeId)) continue
        visibleSubIds.add(e.toNodeId)
        relationBadges.set(e.toNodeId, buildCol3ToCol4Badge(e))
      }
    } else if (selectedColumn === 4) {
      for (const sub of payload.attribution.subBusinesses) visibleSubIds.add(sub.nodeId)

      for (const e of edgesByTo.get(selectedNodeId) ?? []) {
        if (!saleById.has(e.fromNodeId)) continue
        visibleSaleIds.add(e.fromNodeId)
        relationBadges.set(e.fromNodeId, buildCol4ToCol3Badge(e))
      }

      for (const saleId of visibleSaleIds) {
        for (const e of edgesByTo.get(saleId) ?? []) {
          if (isHubNode(e.fromNodeId)) {
            visibleHubIds.add(e.fromNodeId)
          }
        }
      }

      for (const hubId of visibleHubIds) {
        for (const e of edgesByTo.get(hubId) ?? []) {
          if (upstreamById.has(e.fromNodeId)) {
            visibleUpstreamIds.add(e.fromNodeId)
          }
        }
      }

      const selectedSub = subById.get(selectedNodeId)
      if (selectedSub && payload.anchor.dealId === selectedSub.subBusinessId) {
        for (const u of payload.upstreamPurchases) {
          if (u.evidenceKind === 'same_deal' && !visibleUpstreamIds.has(u.nodeId)) {
            visibleUpstreamIds.add(u.nodeId)
            relationBadges.set(u.nodeId, { text: '同业务未指定车次', tone: 'neutral' })
          }
        }
      }
    }

    return {
      selectedColumn,
      selectedLabel,
      visibleUpstreamIds,
      visibleHubIds,
      visibleSaleIds,
      visibleSubIds,
      relationBadges,
    }
  }, [payload, selectedNodeId])

  const visibleUpstreamPurchases = useMemo(() => {
    if (!payload) return []
    if (!selectionFilter || selectionFilter.selectedColumn === 1) return payload.upstreamPurchases
    return payload.upstreamPurchases.filter((u) => selectionFilter.visibleUpstreamIds.has(u.nodeId))
  }, [payload, selectionFilter])

  const visibleBatches = useMemo(() => {
    if (!payload) return []
    if (!selectionFilter || selectionFilter.selectedColumn === 2) return payload.fulfillmentHub.batches
    return payload.fulfillmentHub.batches.filter((b) => selectionFilter.visibleHubIds.has(b.nodeId))
  }, [payload, selectionFilter])

  const visibleSupplyPlans = useMemo(() => {
    if (!payload) return []
    if (!selectionFilter || selectionFilter.selectedColumn === 2) return payload.fulfillmentHub.supplyPlans
    return payload.fulfillmentHub.supplyPlans.filter((p) => selectionFilter.visibleHubIds.has(p.nodeId))
  }, [payload, selectionFilter])

  const visibleContractBridges = useMemo(() => {
    if (!payload) return []
    if (!selectionFilter || selectionFilter.selectedColumn === 2) return payload.fulfillmentHub.contractLinkBridges
    return payload.fulfillmentHub.contractLinkBridges.filter((c) => selectionFilter.visibleHubIds.has(c.nodeId))
  }, [payload, selectionFilter])

  const visibleDownstreamSales = useMemo(() => {
    if (!payload) return []
    if (!selectionFilter || selectionFilter.selectedColumn === 3) return payload.downstreamSales
    return payload.downstreamSales.filter((s) => selectionFilter.visibleSaleIds.has(s.nodeId))
  }, [payload, selectionFilter])

  const visibleSubBusinesses = useMemo(() => {
    if (!payload) return []
    if (!selectionFilter || selectionFilter.selectedColumn === 4) return payload.attribution.subBusinesses
    return payload.attribution.subBusinesses.filter((sub) => selectionFilter.visibleSubIds.has(sub.nodeId))
  }, [payload, selectionFilter])

  const totalHubItems = useMemo(() => {
    if (!payload) return 0
    return (
      payload.fulfillmentHub.batches.length +
      payload.fulfillmentHub.supplyPlans.length +
      payload.fulfillmentHub.contractLinkBridges.length
    )
  }, [payload])

  const visibleHubItemsCount = visibleBatches.length + visibleSupplyPlans.length + visibleContractBridges.length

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

  const getCardStateClasses = (nodeId: string, col: ColumnIndex) => {
    const isSelected = selectedNodeId === nodeId
    const isSameColSibling = Boolean(selectionFilter && selectionFilter.selectedColumn === col && !isSelected)
    const isLinkedTarget = Boolean(selectionFilter && selectionFilter.selectedColumn !== col)
    return {
      isSelected,
      classNames: [
        isSelected ? 'cbp-ln-card--selected' : '',
        isSameColSibling ? 'cbp-ln-card--sibling-dim' : '',
        isLinkedTarget ? 'cbp-ln-card--linked' : '',
      ],
    }
  }

  const renderRelationBanner = (nodeId: string) => {
    const badge = selectionFilter?.relationBadges.get(nodeId)
    if (!badge) return null
    return (
      <div
        className={`cbp-ln-rel-badge cbp-ln-rel-badge--${badge.tone}`}
        data-testid={`cbp-ln-rel-badge-${nodeId}`}
      >
        <span>{badge.text}</span>
      </div>
    )
  }

  const renderUpstreamCard = (node: LineageUpstreamPurchaseNode) => {
    const ev = EVIDENCE_META[node.evidenceKind]
    const addKey = `up-add:${node.nodeId}`
    const destKey = `up-dest:${node.nodeId}`
    const addOpen = Boolean(expandedCards[addKey])
    const destOpen = Boolean(expandedCards[destKey])
    const totalDestCount = node.otherDestinations.length + node.outOfScopeDestinationCount
    const { isSelected, classNames } = getCardStateClasses(node.nodeId, 1)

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
        onClick={() => toggleSelectNode(node.nodeId)}
        onKeyDown={handleCardKeyDown(node.nodeId)}
        className={[
          'cbp-ln-card',
          node.kind === 'warehouse_pool' ? 'cbp-ln-card--warehouse' : '',
          ...classNames,
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {renderRelationBanner(node.nodeId)}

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
            {isSelected ? <span className="cbp-micro-tag cbp-micro-tag--selected">已选中</span> : null}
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
              <span>合同吨数</span>
              <strong className="cbp-num">
                {node.agreedTon !== null
                  ? formatQuantity(node.agreedTon, { scale: 3, trimZeros: true, unit: '吨' })
                  : node.agreedQuantity !== null && node.agreedUnit
                    ? formatQuantity(node.agreedQuantity, { scale: 2, trimZeros: true, unit: node.agreedUnit })
                    : MISSING_VALUE}
              </strong>
            </div>
            <div className="cbp-ln-kv">
              <span>合同金额</span>
              <strong className="cbp-num">
                {node.totalTaxInclusiveAmount !== null && node.currency
                  ? formatMoney(node.totalTaxInclusiveAmount, { currency: node.currency, scale: 2 })
                  : MISSING_VALUE}
              </strong>
            </div>
          </div>
        ) : (
          <div className="cbp-ln-card__meta">仓库现货直发（未指定采购单）</div>
        )}

        {(node.linkedFulfilledTon !== null || node.linkedPlannedQty !== null) ? (
          <div className="cbp-ln-card__subline">
            {node.linkedFulfilledTon !== null ? (
              <span>
                已发货 <strong>{formatQuantity(node.linkedFulfilledTon, { scale: 3, trimZeros: true, unit: '吨' })}</strong>
              </span>
            ) : null}
            {node.linkedPlannedQty !== null ? (
              <span>
                提前锁量{' '}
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
          <div className="cbp-ln-card__note">归在同一业务下，暂未指定具体供哪车</div>
        ) : null}

        {hasActions ? (
          <div className="cbp-ln-card__actions" onClick={stopCardToggle}>
            {node.relatedAddendums.length > 0 ? (
              <button
                type="button"
                className="cbp-ln-mini-btn"
                onClick={(e) => {
                  stopCardToggle(e)
                  toggleCardSection(addKey)
                }}
              >
                {addOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                <span>补充协议 ({node.relatedAddendums.length})</span>
              </button>
            ) : null}
            {totalDestCount > 0 ? (
              <button
                type="button"
                className="cbp-ln-mini-btn"
                data-testid={`cbp-ln-dest-toggle-${node.nodeId}`}
                onClick={(e) => {
                  stopCardToggle(e)
                  toggleCardSection(destKey)
                }}
              >
                {destOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                <span>看供给了谁 ({totalDestCount})</span>
              </button>
            ) : null}
            {!node.isAnchor && node.folioContractId ? (
              <button
                type="button"
                className="cbp-ln-switch-link"
                data-testid={`cbp-ln-reanchor-${node.nodeId}`}
                onClick={(e) => {
                  stopCardToggle(e)
                  switchToContract(node.folioContractId!, node.code)
                }}
              >
                <span>切换到此单全貌</span>
                <ArrowUpRight size={11} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : null}

        {addOpen && node.relatedAddendums.length > 0 ? (
          <div className="cbp-ln-subtable" onClick={stopCardToggle}>
            <div className="cbp-ln-subtable__head">主合同与补充协议</div>
            {node.relatedAddendums.map((add) => (
              <div key={add.folioContractId} className="cbp-ln-subtable__row">
                <div className="cbp-ln-subtable__main">
                  <strong>{add.code}</strong>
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
                      ? '改价/改量（替代原单）'
                      : add.addendumMode === 'incremental'
                        ? '追加数量'
                        : '主合同'}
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
          <div
            className="cbp-ln-subtable"
            data-testid={`cbp-ln-dest-panel-${node.nodeId}`}
            onClick={stopCardToggle}
          >
            <div className="cbp-ln-subtable__head">这份采购供给了哪些销售单</div>
            {node.otherDestinations.map((dest) => (
              <div key={dest.folioContractId} className="cbp-ln-subtable__row">
                <div className="cbp-ln-subtable__main">
                  <button
                    type="button"
                    className="cbp-ln-link-btn"
                    onClick={(e) => {
                      stopCardToggle(e)
                      switchToContract(dest.folioContractId, dest.code)
                    }}
                  >
                    {dest.code}
                  </button>
                  <span className="cbp-muted">{dest.customerName || MISSING_VALUE}</span>
                </div>
                <div className="cbp-num">
                  {dest.fulfilledTon !== null
                    ? `已发货 ${formatQuantity(dest.fulfilledTon, { scale: 3, trimZeros: true, unit: '吨' })}`
                    : dest.plannedQuantity !== null
                      ? `提前锁量 ${formatQuantity(dest.plannedQuantity, { scale: 2, trimZeros: true, unit: dest.plannedUnit ?? '' })}`
                      : '已绑定'}
                </div>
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

  const renderBatchCard = (batch: LineageFulfillmentBatchNode) => {
    const splitKey = `batch-split:${batch.nodeId}`
    const splitOpen = Boolean(expandedCards[splitKey])
    const totalAllocs =
      batch.purchaseAllocations.length +
      batch.saleAllocations.length +
      batch.maskedPurchaseAllocationCount +
      batch.maskedSaleAllocationCount
    const { isSelected, classNames } = getCardStateClasses(batch.nodeId, 2)
    const hasActions = totalAllocs > 0 || batch.costCount > 0 || Boolean(!batch.isAnchor && batch.dispatchBatchId)

    return (
      <article
        key={batch.nodeId}
        role="button"
        tabIndex={0}
        aria-pressed={isSelected}
        data-testid={`cbp-lineage-node-${batch.nodeId}`}
        onClick={() => toggleSelectNode(batch.nodeId)}
        onKeyDown={handleCardKeyDown(batch.nodeId)}
        className={['cbp-ln-card', ...classNames].filter(Boolean).join(' ')}
      >
        {renderRelationBanner(batch.nodeId)}

        <div className="cbp-ln-card__head">
          <div className="cbp-ln-card__title-group">
            <Truck size={14} className="cbp-ln-card__icon" aria-hidden="true" />
            <span className="cbp-ln-card__code" title={batch.batchCode}>
              {batch.batchCode}
            </span>
          </div>
          <div className="cbp-ln-card__badges">
            {isSelected ? <span className="cbp-micro-tag cbp-micro-tag--selected">已选中</span> : null}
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
            <span>涉及合同</span>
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
              本车费用 {batch.costCount} 笔
              {batch.costsByCurrency.length > 0
                ? `（${batch.costsByCurrency.map((c) => formatMoney(c.amount, { currency: c.currency, scale: 2 })).join(' / ')}）`
                : ''}
            </span>
          </div>
        ) : null}

        {hasActions ? (
          <div className="cbp-ln-card__actions" onClick={stopCardToggle}>
            {totalAllocs > 0 || batch.costCount > 0 ? (
              <button
                type="button"
                className="cbp-ln-mini-btn"
                data-testid={`cbp-ln-batch-split-toggle-${batch.nodeId}`}
                onClick={(e) => {
                  stopCardToggle(e)
                  toggleCardSection(splitKey)
                }}
              >
                {splitOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                <span>看拼单与运费明细</span>
              </button>
            ) : null}
            {!batch.isAnchor && batch.dispatchBatchId ? (
              <button
                type="button"
                className="cbp-ln-switch-link"
                data-testid={`cbp-ln-reanchor-${batch.nodeId}`}
                onClick={(e) => {
                  stopCardToggle(e)
                  switchToBatch(batch.dispatchBatchId!, batch.batchCode)
                }}
              >
                <span>切换到此单全貌</span>
                <ArrowUpRight size={11} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : null}

        {splitOpen ? (
          <div
            className="cbp-ln-subtable"
            data-testid={`cbp-ln-batch-split-panel-${batch.nodeId}`}
            onClick={stopCardToggle}
          >
            <div className="cbp-ln-subtable__head">对应采购单</div>
            {batch.purchaseAllocations.length > 0 ? (
              batch.purchaseAllocations.map((pa) => (
                <div key={pa.allocationId} className="cbp-ln-subtable__row">
                  <div className="cbp-ln-subtable__main">
                    {pa.folioContractId && pa.contractCode ? (
                      <button
                        type="button"
                        className="cbp-ln-link-btn"
                        onClick={(e) => {
                          stopCardToggle(e)
                          switchToContract(pa.folioContractId!, pa.contractCode!)
                        }}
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
                {batch.shipFromWarehouseName ? `从仓库现货直接发出：${batch.shipFromWarehouseName}` : '未指定采购单'}
              </div>
            ) : null}
            {batch.maskedPurchaseAllocationCount > 0 ? (
              <div className="cbp-ln-masked-note">
                同车另拼有 {batch.maskedPurchaseAllocationCount} 笔其他客户货物
              </div>
            ) : null}

            <div className="cbp-ln-subtable__head" style={{ marginTop: 6 }}>
              对应销售单
            </div>
            {batch.saleAllocations.length > 0 ? (
              batch.saleAllocations.map((sa) => (
                <div key={sa.allocationId} className="cbp-ln-subtable__row">
                  <div className="cbp-ln-subtable__main">
                    {sa.folioContractId && sa.contractCode ? (
                      <button
                        type="button"
                        className="cbp-ln-link-btn"
                        onClick={(e) => {
                          stopCardToggle(e)
                          switchToContract(sa.folioContractId!, sa.contractCode!)
                        }}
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
              <div className="cbp-ln-subtable__empty">未指定销售单</div>
            ) : null}
            {batch.maskedSaleAllocationCount > 0 ? (
              <div className="cbp-ln-masked-note">
                同车另拼有 {batch.maskedSaleAllocationCount} 笔其他客户货物
              </div>
            ) : null}

            {batch.costItems.length > 0 ? (
              <>
                <div className="cbp-ln-subtable__head" style={{ marginTop: 6 }}>
                  本车运费与杂费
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
    const { isSelected, classNames } = getCardStateClasses(node.nodeId, 3)
    const hasActions = node.relatedAddendums.length > 0 || !node.isAnchor

    return (
      <article
        key={node.nodeId}
        role="button"
        tabIndex={0}
        aria-pressed={isSelected}
        data-testid={`cbp-lineage-node-${node.nodeId}`}
        onClick={() => toggleSelectNode(node.nodeId)}
        onKeyDown={handleCardKeyDown(node.nodeId)}
        className={['cbp-ln-card', ...classNames].filter(Boolean).join(' ')}
      >
        {renderRelationBanner(node.nodeId)}

        <div className="cbp-ln-card__head">
          <div className="cbp-ln-card__title-group">
            <Layers size={14} className="cbp-ln-card__icon" aria-hidden="true" />
            <span className="cbp-ln-card__code">{node.code}</span>
          </div>
          <div className="cbp-ln-card__badges">
            {isSelected ? <span className="cbp-micro-tag cbp-micro-tag--selected">已选中</span> : null}
            {node.addendumMode === 'override' ? (
              <span className="cbp-micro-tag cbp-micro-tag--warning">改价/改量（替代原单）</span>
            ) : node.addendumMode === 'incremental' ? (
              <span className="cbp-micro-tag cbp-micro-tag--ok">追加数量</span>
            ) : (
              <span className={`cbp-micro-tag ${ev.toneClass}`}>{ev.label}</span>
            )}
          </div>
        </div>

        <div className="cbp-ln-card__title" title={node.title}>
          {node.title}
        </div>

        {node.customerEntityNames.length > 0 ? (
          <div className="cbp-ln-card__meta">签约客户：{node.customerEntityNames.join('、')}</div>
        ) : null}

        <div className="cbp-ln-kv-grid">
          <div className="cbp-ln-kv">
            <span>合同吨数</span>
            <strong className="cbp-num">
              {node.agreedTon !== null
                ? formatQuantity(node.agreedTon, { scale: 3, trimZeros: true, unit: '吨' })
                : node.isFrameworkUnlimited
                  ? '框架不限量'
                  : MISSING_VALUE}
            </strong>
          </div>
          <div className="cbp-ln-kv">
            <span>合同金额</span>
            <strong className="cbp-num">
              {node.totalTaxInclusiveAmount !== null && node.currency
                ? formatMoney(node.totalTaxInclusiveAmount, { currency: node.currency, scale: 2 })
                : MISSING_VALUE}
            </strong>
          </div>
        </div>

        <div className="cbp-ln-card__subline">
          <span>
            待提 / 在途 / 实收：
            <strong className="cbp-num">
              {formatQuantity(node.pendingPickupTon, { scale: 2, trimZeros: true })} /{' '}
              {formatQuantity(node.inTransitTon, { scale: 2, trimZeros: true })} /{' '}
              {formatQuantity(node.receivedTon, { scale: 2, trimZeros: true })} 吨
            </strong>
          </span>
        </div>

        {hasActions ? (
          <div className="cbp-ln-card__actions" onClick={stopCardToggle}>
            {node.relatedAddendums.length > 0 ? (
              <button
                type="button"
                className="cbp-ln-mini-btn"
                data-testid={`cbp-ln-addendum-toggle-${node.nodeId}`}
                onClick={(e) => {
                  stopCardToggle(e)
                  toggleCardSection(addKey)
                }}
              >
                {addOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                <span>补充协议 ({node.relatedAddendums.length})</span>
              </button>
            ) : null}
            {!node.isAnchor ? (
              <button
                type="button"
                className="cbp-ln-switch-link"
                data-testid={`cbp-ln-reanchor-${node.nodeId}`}
                onClick={(e) => {
                  stopCardToggle(e)
                  switchToContract(node.folioContractId, node.code)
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
            className="cbp-ln-subtable"
            data-testid={`cbp-ln-addendum-panel-${node.nodeId}`}
            onClick={stopCardToggle}
          >
            <div className="cbp-ln-subtable__head">主合同与补充协议</div>
            {node.relatedAddendums.map((add) => (
              <div key={add.folioContractId} className="cbp-ln-subtable__row">
                <div className="cbp-ln-subtable__main">
                  <button
                    type="button"
                    className="cbp-ln-link-btn"
                    onClick={(e) => {
                      stopCardToggle(e)
                      switchToContract(add.folioContractId, add.code)
                    }}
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
                      ? '改价/改量（替代原单）'
                      : add.addendumMode === 'incremental'
                        ? '追加数量'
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
    const { isSelected, classNames } = getCardStateClasses(sub.nodeId, 4)
    const sharePct =
      sub.saleTonSharePercent !== null ? Math.max(0, Math.min(100, sub.saleTonSharePercent)) : null

    return (
      <article
        key={sub.nodeId}
        role="button"
        tabIndex={0}
        aria-pressed={isSelected}
        data-testid={`cbp-lineage-node-${sub.nodeId}`}
        onClick={() => toggleSelectNode(sub.nodeId)}
        onKeyDown={handleCardKeyDown(sub.nodeId)}
        className={['cbp-ln-card', ...classNames].filter(Boolean).join(' ')}
      >
        {renderRelationBanner(sub.nodeId)}

        <div className="cbp-ln-card__head">
          <div className="cbp-ln-card__title-group">
            <GitBranch size={14} className="cbp-ln-card__icon" aria-hidden="true" />
            <span className="cbp-ln-card__code">{sub.name}</span>
          </div>
          <div className="cbp-ln-card__badges">
            {isSelected ? <span className="cbp-micro-tag cbp-micro-tag--selected">已选中</span> : null}
            {sub.isVirtual ? <span className="cbp-micro-tag">零散单据</span> : null}
          </div>
        </div>

        <div className="cbp-ln-card__meta">
          {sub.code ? <span>{sub.code} · </span> : null}
          <span>
            销售 {sub.saleContractCount} 份 · 采购 {sub.purchaseContractCount} 份
          </span>
          {sub.ownerDisplayName ? <span> · {sub.ownerDisplayName}</span> : null}
        </div>

        <div className="cbp-ln-share-block">
          <div className="cbp-ln-share-block__row">
            <span>
              合同吨数{' '}
              <strong className="cbp-num">
                {sub.saleTon !== null
                  ? formatQuantity(sub.saleTon, { scale: 3, trimZeros: true, unit: '吨' })
                  : MISSING_VALUE}
              </strong>
            </span>
            <strong className="cbp-ln-share-block__pct cbp-num">
              {sharePct !== null
                ? `占该客户 ${formatPercent(sub.saleTonSharePercent!, { scale: 1, input: 'percent' })}`
                : `占该客户 ${MISSING_VALUE}`}
            </strong>
          </div>
          {sharePct !== null ? (
            <div className="cbp-ln-share-bar" aria-hidden="true">
              <div className="cbp-ln-share-bar__fill" style={{ width: `${sharePct}%` }} />
            </div>
          ) : null}
        </div>

        <div className="cbp-ln-kv-single">
          <span>销售金额</span>
          <strong className="cbp-num">
            {sub.saleAmountsByCurrency.length > 0
              ? sub.saleAmountsByCurrency
                  .map(
                    (a) =>
                      `${formatMoney(a.amount, { currency: a.currency, scale: 2 })}${
                        a.sharePercent !== null
                          ? `（占 ${formatPercent(a.sharePercent, { scale: 1, input: 'percent' })}）`
                          : ''
                      }`,
                  )
                  .join(' / ')
              : MISSING_VALUE}
          </strong>
        </div>

        <div className="cbp-ln-card__actions" onClick={stopCardToggle}>
          <button
            type="button"
            className="cbp-ln-mini-btn"
            data-testid={`cbp-ln-sub-ledger-toggle-${sub.nodeId}`}
            onClick={(e) => {
              stopCardToggle(e)
              toggleCardSection(ledgerKey)
            }}
          >
            {ledgerOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            <span>看业务费用</span>
          </button>
          {!sub.isAnchor && !sub.isVirtual ? (
            <button
              type="button"
              className="cbp-ln-switch-link"
              data-testid={`cbp-ln-reanchor-${sub.nodeId}`}
              onClick={(e) => {
                stopCardToggle(e)
                switchToDeal(sub.subBusinessId, sub.name)
              }}
            >
              <span>切换到此单全貌</span>
              <ArrowUpRight size={11} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        {ledgerOpen ? (
          <div
            className="cbp-ln-subtable"
            data-testid={`cbp-ln-sub-ledger-panel-${sub.nodeId}`}
            onClick={stopCardToggle}
          >
            <div className="cbp-ln-subtable__head">这块业务已发生的费用</div>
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
              <div className="cbp-ln-subtable__empty">暂无已登记的业务费用</div>
            )}
          </div>
        ) : null}
      </article>
    )
  }

  const renderHubCostSummary = (costs: LineageCostBrief[]) => {
    if (!payload) return null
    // Hide full-scope cost footer while single-card Finder filter is active so full-scope totals never clash with filtered trucks
    if (selectionFilter) return null
    const summary = payload.fulfillmentHub.costSummaryByBorneAndCurrency
    if (costs.length === 0 && payload.fulfillmentHub.dealBundleCostCount === 0) return null

    return (
      <div className="cbp-ln-cost-panel">
        <div className="cbp-ln-cost-panel__head">
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <ReceiptText size={13} aria-hidden="true" />
            <span>本范围运费与杂费 ({costs.length})</span>
          </div>
          {costs.length > 0 ? (
            <button
              type="button"
              className="cbp-ln-mini-btn"
              onClick={() => setShowHubCosts((v) => !v)}
            >
              {showHubCosts ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              <span>{showHubCosts ? '收起明细' : '看费用明细'}</span>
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
            另含 {payload.fulfillmentHub.dealBundleCostCount} 笔整块业务公摊费（点右侧业务「切换到此单全貌 ↗」可看全部）
          </div>
        ) : null}
        {showHubCosts && costs.length > 0 ? (
          <div className="cbp-ln-subtable" style={{ marginTop: 6 }}>
            {costs.map((c) => (
              <div
                key={c.id}
                className="cbp-ln-subtable__row"
                style={{ flexDirection: 'column', alignItems: 'stretch', gap: 3 }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span>
                    <strong>{c.code || c.label}</strong>
                    <span className="cbp-micro-tag" style={{ marginLeft: 4 }}>
                      {c.sourceScope === 'deal_bundle'
                        ? '整块业务公摊'
                        : c.sourceScope === 'order_allocated'
                          ? '按车分摊'
                          : '单合同费用'}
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
                    同车另拼有 {c.maskedAllocationCount} 笔其他客户货物，此处仅计当前查看范围金额
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    )
  }

  const renderLaneStatus = (col: ColumnIndex, visibleCount: number, totalCount: number, defaultLabel: string) => {
    const isFilteredCol = Boolean(selectionFilter && selectionFilter.selectedColumn !== col)
    if (isFilteredCol) {
      return (
        <div className="cbp-ln-lane__filter-meta">
          <span className="cbp-ln-lane__count cbp-ln-lane__count--filtered" data-testid={`cbp-ln-col-count-${col}`}>
            关联 {visibleCount} 项（共 {totalCount} 项）
          </span>
          <button
            type="button"
            className="cbp-ln-lane__reset"
            onClick={clearSelection}
          >
            显示全部
          </button>
        </div>
      )
    }
    return (
      <span className="cbp-ln-lane__count" data-testid={`cbp-ln-col-count-${col}`}>
        {defaultLabel}
      </span>
    )
  }

  const hubDefaultCountText = useMemo(() => {
    if (!payload) return ''
    const batchCount = payload.fulfillmentHub.totalBatchCount
    const planCount = payload.fulfillmentHub.supplyPlans.length
    const bridgeCount = payload.fulfillmentHub.contractLinkBridges.length
    if (planCount > 0) return `${batchCount} 车 · ${planCount} 笔待发锁量`
    if (bridgeCount > 0) return `${batchCount} 车 · ${bridgeCount} 笔已绑定`
    return `${batchCount} 车`
  }, [payload])

  return (
    <div
      className={['cbp-ln-shell', variant === 'board' ? 'cbp-ln-shell--board' : ''].filter(Boolean).join(' ')}
      data-testid={variant === 'modal' ? 'cbp-lineage-modal-body' : 'cbp-lineage-board-canvas-shell'}
    >
      {/* Top Current-View Bar + Plain-Language Selection Guide */}
      <div className="cbp-ln-toolbar">
        <div className="cbp-ln-toolbar__left">
          {payload ? (
            <>
              <span className="cbp-ln-anchor-pill" data-testid="cbp-ln-anchor-summary">
                当前查看：<strong>{payload.anchor.title}</strong>
              </span>
              <span className="cbp-ln-anchor-pill">
                客户：<strong>{payload.attribution.name}</strong>
              </span>
            </>
          ) : null}
        </div>
        <div className="cbp-ln-toolbar__right">
          {selectionFilter ? (
            <div className="cbp-ln-selection-bar" data-testid="cbp-ln-selection-bar">
              <span className="cbp-ln-selection-bar__text">
                已选中「<strong>{selectionFilter.selectedLabel}</strong>」· 其余三栏仅显示关联单据
              </span>
              <Button
                variant="secondary"
                data-testid="cbp-ln-clear-selection"
                onClick={clearSelection}
              >
                显示全部单据
              </Button>
            </div>
          ) : payload ? (
            <div className="cbp-ln-guide" data-testid="cbp-ln-guide">
              <MousePointerClick size={13} aria-hidden="true" />
              <span>提示：点击下方任意采购单、发货订单或销售合同，其余三栏会自动只保留与它关联的单据。</span>
            </div>
          ) : null}
        </div>
      </div>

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
          <div className="cbp-ln-canvas" data-testid="cbp-lineage-canvas">
            <div className="cbp-ln-grid">
              {/* Column ①: Upstream Purchases & Warehouse Pools */}
              <section
                className={[
                  'cbp-ln-lane',
                  selectionFilter?.selectedColumn === 1 ? 'cbp-ln-lane--source' : '',
                  selectionFilter && selectionFilter.selectedColumn !== 1 ? 'cbp-ln-lane--filtered' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                data-ring="upstream"
                aria-label="从哪买进（采购）"
              >
                <header className="cbp-ln-lane__head">
                  <div className="cbp-ln-lane__title-row">
                    <div className="cbp-ln-lane__title">
                      <span className="cbp-ln-lane__step">①</span>
                      <span>从哪买进（采购）</span>
                    </div>
                    <ChevronRight size={14} className="cbp-ln-lane__flow-arrow" aria-hidden="true" />
                  </div>
                  {renderLaneStatus(
                    1,
                    visibleUpstreamPurchases.length,
                    payload.upstreamPurchases.length,
                    `${payload.upstreamPurchases.length} 项`,
                  )}
                </header>
                <div className="cbp-ln-lane__body">
                  {visibleUpstreamPurchases.length > 0 ? (
                    visibleUpstreamPurchases.map(renderUpstreamCard)
                  ) : (
                    <div className="cbp-ln-lane__empty">
                      {selectionFilter ? '所选单据未关联具体采购单' : '暂无关联的采购单或仓库出货'}
                    </div>
                  )}
                </div>
              </section>

              {/* Column ②: Dispatch Batches, Supply Plans & Costs */}
              <section
                className={[
                  'cbp-ln-lane',
                  selectionFilter?.selectedColumn === 2 ? 'cbp-ln-lane--source' : '',
                  selectionFilter && selectionFilter.selectedColumn !== 2 ? 'cbp-ln-lane--filtered' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                data-ring="hub"
                aria-label="发货订单与费用"
              >
                <header className="cbp-ln-lane__head">
                  <div className="cbp-ln-lane__title-row">
                    <div className="cbp-ln-lane__title">
                      <span className="cbp-ln-lane__step">②</span>
                      <span>发货订单与费用</span>
                    </div>
                    <ChevronRight size={14} className="cbp-ln-lane__flow-arrow" aria-hidden="true" />
                  </div>
                  {renderLaneStatus(2, visibleHubItemsCount, totalHubItems, hubDefaultCountText)}
                </header>
                <div className="cbp-ln-lane__body">
                  {visibleBatches.map(renderBatchCard)}

                  {payload.fulfillmentHub.hasMoreBatches && (!selectionFilter || selectionFilter.selectedColumn === 2) ? (
                    <div className="cbp-ln-load-more">
                      <Button
                        variant="secondary"
                        loading={loading}
                        data-testid="cbp-ln-load-more-batches"
                        onClick={() => setBatchLimit((n) => Math.min(50, n + 10))}
                      >
                        加载更多发货订单（已显示 {payload.fulfillmentHub.batches.length} /{' '}
                        {payload.fulfillmentHub.totalBatchCount} 车）
                      </Button>
                    </div>
                  ) : null}

                  {visibleSupplyPlans.map((plan) => {
                    const { isSelected, classNames } = getCardStateClasses(plan.nodeId, 2)
                    return (
                      <article
                        key={plan.nodeId}
                        role="button"
                        tabIndex={0}
                        aria-pressed={isSelected}
                        data-testid={`cbp-lineage-node-${plan.nodeId}`}
                        onClick={() => toggleSelectNode(plan.nodeId)}
                        onKeyDown={handleCardKeyDown(plan.nodeId)}
                        className={['cbp-ln-card', 'cbp-ln-card--plan', ...classNames].filter(Boolean).join(' ')}
                      >
                        {renderRelationBanner(plan.nodeId)}
                        <div className="cbp-ln-card__head">
                          <span className="cbp-ln-card__code">{plan.productName}</span>
                          <div className="cbp-ln-card__badges">
                            {isSelected ? <span className="cbp-micro-tag cbp-micro-tag--selected">已选中</span> : null}
                            <span className="cbp-micro-tag cbp-micro-tag--warning">提前锁量（待发）</span>
                          </div>
                        </div>
                        <div className="cbp-ln-card__meta">
                          <span>
                            锁定量：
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
                          {plan.deliveryMode === 'direct_ship' ? '直接发往客户' : '先入港口/仓库中转'}
                          {plan.targetWarehouseName ? ` · ${plan.targetWarehouseName}` : ''}
                        </div>
                      </article>
                    )
                  })}

                  {visibleContractBridges.map((bridge) => {
                    const { isSelected, classNames } = getCardStateClasses(bridge.nodeId, 2)
                    return (
                      <article
                        key={bridge.nodeId}
                        role="button"
                        tabIndex={0}
                        aria-pressed={isSelected}
                        data-testid={`cbp-lineage-node-${bridge.nodeId}`}
                        onClick={() => toggleSelectNode(bridge.nodeId)}
                        onKeyDown={handleCardKeyDown(bridge.nodeId)}
                        className={['cbp-ln-card', 'cbp-ln-card--bridge', ...classNames].filter(Boolean).join(' ')}
                      >
                        {renderRelationBanner(bridge.nodeId)}
                        <div className="cbp-ln-card__head">
                          <span className="cbp-ln-card__code">已绑定采销单</span>
                          <div className="cbp-ln-card__badges">
                            {isSelected ? <span className="cbp-micro-tag cbp-micro-tag--selected">已选中</span> : null}
                            <span className="cbp-micro-tag cbp-micro-tag--brand">待发货</span>
                          </div>
                        </div>
                        <div className="cbp-ln-card__meta">
                          {bridge.purchaseContractCode} ➔ {bridge.salesContractCode}
                        </div>
                      </article>
                    )
                  })}

                  {visibleHubItemsCount === 0 ? (
                    <div className="cbp-ln-lane__empty">
                      {selectionFilter ? '所选单据暂无关联的发货订单或锁量' : '暂无发货订单或提前锁量'}
                    </div>
                  ) : null}

                  {renderHubCostSummary(payload.fulfillmentHub.costs)}
                </div>
              </section>

              {/* Column ③: Downstream Sales Contracts & Addendums */}
              <section
                className={[
                  'cbp-ln-lane',
                  selectionFilter?.selectedColumn === 3 ? 'cbp-ln-lane--source' : '',
                  selectionFilter && selectionFilter.selectedColumn !== 3 ? 'cbp-ln-lane--filtered' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                data-ring="downstream"
                aria-label="卖给哪家（销售）"
              >
                <header className="cbp-ln-lane__head">
                  <div className="cbp-ln-lane__title-row">
                    <div className="cbp-ln-lane__title">
                      <span className="cbp-ln-lane__step">③</span>
                      <span>卖给哪家（销售）</span>
                    </div>
                    <ChevronRight size={14} className="cbp-ln-lane__flow-arrow" aria-hidden="true" />
                  </div>
                  {renderLaneStatus(
                    3,
                    visibleDownstreamSales.length,
                    payload.downstreamSales.length,
                    `${payload.downstreamSales.length} 份`,
                  )}
                </header>
                <div className="cbp-ln-lane__body">
                  {visibleDownstreamSales.length > 0 ? (
                    visibleDownstreamSales.map(renderSaleCard)
                  ) : (
                    <div className="cbp-ln-lane__empty">
                      {selectionFilter ? '所选单据未关联到当前客户销售合同' : '暂无关联的销售合同'}
                    </div>
                  )}
                </div>
              </section>

              {/* Column ④: Sub-business & Customer Summary */}
              <section
                className={[
                  'cbp-ln-lane',
                  selectionFilter?.selectedColumn === 4 ? 'cbp-ln-lane--source' : '',
                  selectionFilter && selectionFilter.selectedColumn !== 4 ? 'cbp-ln-lane--filtered' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                data-ring="attribution"
                aria-label="归属哪块业务与客户"
              >
                <header className="cbp-ln-lane__head">
                  <div className="cbp-ln-lane__title-row">
                    <div className="cbp-ln-lane__title">
                      <span className="cbp-ln-lane__step">④</span>
                      <span>归属哪块业务与客户</span>
                    </div>
                  </div>
                  {renderLaneStatus(
                    4,
                    visibleSubBusinesses.length,
                    payload.attribution.subBusinesses.length,
                    `${payload.attribution.subBusinesses.length} 块业务`,
                  )}
                </header>
                <div className="cbp-ln-lane__body">
                  {/* Customer Total Summary Header */}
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
                        <span>该客户总销售量</span>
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
                        <span>该客户总销售额</span>
                        <strong className="cbp-num">
                          {payload.attribution.shareSummary.currencies.length > 0
                            ? payload.attribution.shareSummary.currencies
                                .map((c) => formatMoney(c.totalAmount, { currency: c.currency, scale: 2 }))
                                .join(' / ')
                            : MISSING_VALUE}
                        </strong>
                      </div>
                    </div>
                  </div>

                  {visibleSubBusinesses.length > 0 ? (
                    visibleSubBusinesses.map(renderSubBusinessCard)
                  ) : (
                    <div className="cbp-ln-lane__empty">所选单据暂未归属到具体业务</div>
                  )}
                </div>
              </section>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
