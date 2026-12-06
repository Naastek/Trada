import { request } from './api'

export type LineageAnchorType =
  | 'deal'
  | 'contract'
  | 'execution'
  | 'business_cost'
  | 'contract_amount_item'
  | 'invoice'
  | 'statement'
  | 'payment'

export type LineageLane = 'folio' | 'pacta' | 'richer'

export type LineageDimension =
  | 'contract'
  | 'fulfillment'
  | 'cost'
  | 'invoice'
  | 'settlement'
  | 'lock'
  | 'currency'

export type LineageNodeKind =
  | 'deal'
  | 'contract'
  | 'execution'
  | 'business_cost'
  | 'contract_amount_item'
  | 'invoice'
  | 'statement'
  | 'payment'
  | 'collapsed_group'

export type LineageTone = 'neutral' | 'info' | 'ok' | 'warning' | 'danger'

export type LineageMoneyItem = {
  label: string
  amount: string | null
  currency: string | null
  missingReason?: string | null
  emphasis?: 'primary' | 'secondary' | 'positive' | 'negative'
}

export type LineageWaterline = {
  label: string
  unit: string
  total: string | null
  filled: string | null
  inTransit?: string | null
  remaining: string | null
  percent: number | null
  overDispatched?: boolean
}

export type LineageLockTag = {
  code: string
  label: string
}

export type LineageNodeDto = {
  id: string
  kind: LineageNodeKind
  entityId: string | null
  lane: LineageLane
  dimension: LineageDimension
  isAnchor: boolean
  masked: boolean
  partiallyMasked: boolean
  code: string
  title: string
  subtitle: string | null
  statusLabel: string
  statusTone: LineageTone
  dateLabel: string | null
  ownEntityName: string | null
  counterpartyName: string | null
  currency: string | null
  isForeignCurrency: boolean
  hasMissingValue: boolean
  waterline: LineageWaterline | null
  amounts: LineageMoneyItem[]
  locks: LineageLockTag[]
  badges: Array<{ label: string; tone: LineageTone }>
  details: Array<{ label: string; value: string }>
  collapsed?: {
    groupKey: string
    collapsedKind: Exclude<LineageNodeKind, 'collapsed_group'>
    totalCount: number
    shownCount: number
    remainingCount: number
    maskedCount: number
    totalsByCurrency: Array<{ currency: string; amount: string }>
  }
}

export type LineageEdgeStyle = 'solid' | 'dashed' | 'dashdot' | 'lock' | 'broken'

export type LineageEdgeDto = {
  id: string
  source: string
  target: string
  relation: string
  label: string | null
  style: LineageEdgeStyle
  dimension: LineageDimension
  masked: boolean
}

export type CurrencyBucketTotal = {
  currency: string
  amount: string | null
  missingReason?: string | null
}

export type LineageProfitLayerDto = {
  layer: 'estimated' | 'fulfillment' | 'verified'
  label: string
  revenueByCurrency: CurrencyBucketTotal[]
  purchaseCostByCurrency: CurrencyBucketTotal[]
  businessCostByCurrency: CurrencyBucketTotal[]
  grossMarginByCurrency: CurrencyBucketTotal[]
  hasMissingValuation: boolean
  note: string | null
}

export type LineageSummaryDto = {
  totalDiscoveredNodes: number
  returnedNodes: number
  collapsedNodeCount: number
  maskedNodeCount: number
  truncated: boolean
  truncationReason: string | null
  isMultiCurrency: boolean
  currencies: string[]
  hasMissingValuation: boolean
  revenueByCurrency: CurrencyBucketTotal[]
  purchaseCostByCurrency: CurrencyBucketTotal[]
  businessCostByCurrency: CurrencyBucketTotal[]
  grossMarginByCurrency: CurrencyBucketTotal[]
  invoicedByCurrency: CurrencyBucketTotal[]
  settledByCurrency: CurrencyBucketTotal[]
  profitLayers?: {
    estimated: LineageProfitLayerDto
    fulfillment: LineageProfitLayerDto
    verified: LineageProfitLayerDto
  }
}

export type TradeLineageGraphDto = {
  anchor: {
    anchorType: LineageAnchorType
    anchorId: string
    nodeId: string
    code: string
    title: string
  }
  scopeMode: 'global' | 'reporting_tree'
  hasMaskedNodes: boolean
  nodes: LineageNodeDto[]
  edges: LineageEdgeDto[]
  summary: LineageSummaryDto
}

export type LineageGroupPageDto = {
  groupKey: string
  offset: number
  limit: number
  totalCount: number
  remainingCount: number
  nodes: LineageNodeDto[]
  edges: LineageEdgeDto[]
}

export type LineageAnchorTarget = {
  anchorType: LineageAnchorType
  anchorId: string
  title?: string
}

export const richerLineageApi = {
  getLineage(
    params: { anchorType: LineageAnchorType; anchorId: string; maxNodes?: number },
    signal?: AbortSignal,
  ): Promise<TradeLineageGraphDto> {
    const query = new URLSearchParams({
      anchorType: params.anchorType,
      anchorId: params.anchorId,
    })
    if (params.maxNodes) query.set('maxNodes', String(params.maxNodes))
    return request<TradeLineageGraphDto>(`/lineage?${query.toString()}`, { signal })
  },

  expandLineageGroup(
    params: {
      anchorType: LineageAnchorType
      anchorId: string
      groupKey: string
      offset: number
      limit?: number
    },
    signal?: AbortSignal,
  ): Promise<LineageGroupPageDto> {
    const query = new URLSearchParams({
      anchorType: params.anchorType,
      anchorId: params.anchorId,
      groupKey: params.groupKey,
      offset: String(params.offset),
    })
    if (params.limit) query.set('limit', String(params.limit))
    return request<LineageGroupPageDto>(`/lineage/group?${query.toString()}`, { signal })
  },
}
