export type LineageAppSource = 'folio' | 'pacta' | 'richer'

export type SandboxModuleKey = 'folio' | 'pacta' | 'richer' | 'formdesk' | 'stoka'

export type SandboxSourceApp = 'overview' | 'pacta' | 'richer' | 'folio' | 'stoka'

export type LineageDomainKind =
  | 'contract'
  | 'fulfillment'
  | 'cost'
  | 'invoice'
  | 'settlement'
  | 'lock'
  | 'currency'

export type LineageDisplayMode = 'full' | 'zero-amount'

export type LineageBadgeTone = 'ok' | 'info' | 'warning' | 'danger' | 'neutral'

export type SandboxRoleFilter = 'all' | 'sales' | 'assistant' | 'supply_chain' | 'finance'

export type SandboxTopicId = 'overview' | '1' | '2' | '3' | '4' | '5' | '6'

export interface LineageWaterlineSegment {
  id: string
  label: string
  ratio: number
  tone: 'brand' | 'info' | 'ok' | 'warning' | 'danger' | 'neutral'
}

export interface LineageMetricItem {
  label: string
  value: string
  tone?: 'default' | 'ok' | 'warning' | 'danger' | 'muted'
  currencyCode?: string
  isNumeric?: boolean
}

export interface LineageWorkspaceAction {
  label: string
  app: SandboxModuleKey
  href: string
  fallbackPactaHref?: string
  fallbackPactaLabel?: string
  fallbackRicherHref?: string
  fallbackRicherLabel?: string
}

export interface LineageLiveLocation {
  app: LineageAppSource
  appLabel: string
  roleSummary: string
  pagePath: string
  actions: readonly LineageWorkspaceAction[]
  note?: string
}

export interface LineageNodeData {
  id: string
  app: LineageAppSource
  domain: LineageDomainKind
  code: string
  title: string
  subtitle?: string
  statusLabel?: string
  statusTone?: LineageBadgeTone
  locked?: boolean
  lockSource?: string
  currencyTag?: string
  waterline?: {
    summary: string
    overflowLabel?: string
    segments: readonly LineageWaterlineSegment[]
  }
  fullMetrics: readonly LineageMetricItem[]
  zeroAmountMetrics: readonly LineageMetricItem[]
  roles?: readonly Exclude<SandboxRoleFilter, 'all'>[]
  topicId?: Exclude<SandboxTopicId, 'overview'>
  rules?: readonly string[]
  liveLocation: LineageLiveLocation
}

export type LineageEdgeStyle =
  | 'solid'
  | 'thick'
  | 'dashed'
  | 'dash-dot'
  | 'dotted'
  | 'lock'
  | 'broken'

export interface LineageEdgeData {
  id: string
  from: string
  to: string
  style: LineageEdgeStyle
  label?: string
  reverseArrow?: boolean
}

export type BusinessCostType =
  | 'freight'
  | 'warehousing'
  | 'handling'
  | 'customs'
  | 'inspection'
  | 'insurance'
  | 'commission'
  | 'sample'
  | 'other'

export type CostBorneBy = 'company' | 'supplier' | 'customer'
export type CostAllocationScope = 'order_allocated' | 'contract_only'
export type SupplyMode = 'direct' | 'inventory_cost_trace' | 'warehouse_pool_mwac'
export type AddendumMode = 'incremental' | 'override'
export type FulfillmentStage = 'ordered' | 'dispatched_pdf' | 'received'
export type VarianceDisposition = 'keep_open' | 'close_as_fulfilled'
export type ReturnDisposition = 'reusable' | 'damaged_loss'
export type BatchLifecycleState = 'active' | 'cancelled' | 'recycle_bin' | 'restored'
export type InvoiceAllocMode = 'auto_unbilled_weight' | 'manual' | 'contract_pre_invoice'
export type InvoiceReturnReasonCode =
  | 'wrong_tax_id'
  | 'wrong_amount'
  | 'wrong_counterparty'
  | 'unclear_attachment'
  | 'duplicate_invoice'
  | 'missing_delivery_proof'
  | 'period_mismatch'
export type PaymentScenario = 'regular_partial' | 'prepayment_offset' | 'unbilled_then_invoiced'
export type MarginLayer = 'L1' | 'L2' | 'L3'

export interface SandboxState {
  topic1: {
    addendumMode: AddendumMode
    retroactiveInTransit: boolean
    attemptTarget: 'executable_sale' | 'framework_parent' | 'override_addendum'
    orderCartons: number
    enableCrossContractSplit: boolean
    supplyMode: SupplyMode
    mwacHasUnpricedInbound: boolean
  }
  topic2: {
    stage: FulfillmentStage
    folioEntityRenamed: boolean
    parentPriceRevised: boolean
    shortageCartons: number
    varianceDisposition: VarianceDisposition
    returnDisposition: ReturnDisposition
    damageClaimAmountCny: number
    lifecycle: BatchLifecycleState
  }
  topic3: {
    costType: BusinessCostType
    borneBy: CostBorneBy
    allocationScope: CostAllocationScope
    grossEstimateCny: number
    externalTons: number
    aprilLocked: boolean
    mayReconciled: boolean
    mayActualCompanyCny: number
    equalThreeWayTest: boolean
  }
  topic4: {
    submittedBySales: boolean
    financeAction: 'pending' | 'returned' | 'booked'
    returnReason: InvoiceReturnReasonCode
    allocMode: InvoiceAllocMode
    manualAlphaAmountCny: number
    redInvoiceAmountCny: number
    invoiceVoided: boolean
  }
  topic5: {
    includeAlphaOrder: boolean
    includeBetaOrder: boolean
    includeEstimatedFreight: boolean
    statementConfirmed: boolean
    paymentScenario: PaymentScenario
    paymentAmountCny: number
    unbilledDirectPaidCny: number
    locks: {
      statementConfirmed: boolean
      paymentAllocated: boolean
      verifiedProfitDeclared: boolean
      specialDocConfirmed: boolean
      businessCostReconciled: boolean
    }
    lastPactaAction: null | 'edit_qty' | 'delete_order' | 'edit_cost' | 'delete_contract' | 'upload_pod'
  }
  topic6: {
    activeLayer: MarginLayer
    highlightAntiDoubleCount: boolean
    includeForeignUsdCost: boolean
    purchaseUsdNoFxRate: boolean
    missingPurchaseUnitPrice: boolean
  }
}

export interface SandboxQuestionPreset {
  id: string
  question: string
  tag?: string
  apply: (state: SandboxState) => SandboxState
}
