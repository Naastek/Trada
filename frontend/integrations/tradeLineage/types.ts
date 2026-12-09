export type WorkflowAppKey = 'folio' | 'stoka' | 'pacta' | 'richer'

export type SandboxModuleKey = WorkflowAppKey

export type SandboxSourceApp = 'overview' | 'pacta' | 'richer' | 'folio' | 'stoka'

export type FlowNodeId =
  | 'N1'
  | 'N2'
  | 'N4'
  | 'N5'
  | 'N6'
  | 'N7'
  | 'N8'
  | 'N9'
  | 'N10'
  | 'N11'
  | 'N12'

export type WorkflowLaneId = 'laneA' | 'laneB' | 'laneC' | 'laneD'

export type WorkflowRoleLens = 'all' | 'sales' | 'supply' | 'logistics' | 'finance'

export type DataStreamId =
  | 'goods_quota'
  | 'docs_invoice'
  | 'cost_alloc'
  | 'settlement_lock'
  | 'margin'

export type WorkflowStreamFilter = 'all' | DataStreamId

export type NodeRoleState = 'operate' | 'readonly' | 'masked'

export type EdgeRouteHint =
  | 'straight-h'
  | 'straight-v'
  | 'elbow-right-down'
  | 'elbow-down-right'
  | 'bottom-rail-up-into-bottom'
  | 'corridor-over-to-right'
  | 'corridor-up-right'
  | 'elbow-right-drop-top'
  | 'step-right-up'
  | 'step-right-down'
  | 'reverse-lock-bus'
  | 'reverse-lock-up-right'

export type LineageEdgeStyle = 'flow' | 'thick' | 'dashed' | 'lock'

export interface LineageEdgeData {
  id: string
  from: FlowNodeId
  to: FlowNodeId
  primaryStream: DataStreamId
  streams: readonly DataStreamId[]
  style: LineageEdgeStyle
  route: EdgeRouteHint
  /** 仅在点亮/聚焦时显现于空白走廊，≤8 字 */
  injectLabel?: string
  reverseArrow?: boolean
  /** 同方向多线并行时的像素错位偏移 */
  laneOffset?: number
  /** 目标端口沿目标边宽度的比例（0~1），用于多条入边精确错位 */
  targetPortRatio?: number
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

export interface NodeRolePerspective {
  state: NodeRoleState
  /** 节点卡片单行实时流转值（≤16 字） */
  valueText: string
  /** 抽屉两列真值清单：左侧可见/可操作 */
  visibleItems: readonly string[]
  /** 抽屉两列真值清单：右侧遮罩隔离/锁死边界 */
  maskedItems: readonly string[]
}

export interface WorkflowNodeData {
  id: FlowNodeId
  col: 1 | 2 | 3 | 4 | 5
  lane: WorkflowLaneId
  slot?: 'single' | 'top' | 'bottom'
  /** 应用微标（1~2 个软件简称） */
  appBadge: string
  appKey: WorkflowAppKey
  /** 4~7 字动作名 */
  title: string
  /** 分合数量关系微标（1→N 拆出/分发，N→1 归拢/汇总） */
  scaleBadge?: '1→N' | 'N→1'
  /** 抽屉头部展示的单行「拆分 → 归拢路径」大白话说明 */
  rollupPath: string
  /** 是否为算法节点（右上角显 ƒ） */
  hasFormula: boolean
  /** 当前全局全景核心单行实时值（≤16 字） */
  liveValue: string
  /** 试算相对基准变化时的紧凑 Δ 微标（无变化时 undefined） */
  deltaTag?: string
  deltaTone?: 'ok' | 'warning' | 'danger'
  /** 是否命中反向财务锁 */
  locked?: boolean
  lockReason?: string
  /** 关联的数据流 */
  streams: readonly DataStreamId[]
  /** 4 种角色的视野真值配置 */
  perspectives: Record<Exclude<WorkflowRoleLens, 'all'>, NodeRolePerspective>
  /** 全局全景抽屉中的通用视野摘要 */
  allPerspective: Pick<NodeRolePerspective, 'visibleItems' | 'maskedItems'>
  /** 权限感知真实工作区直达 */
  actions: readonly LineageWorkspaceAction[]
  workspaceNote?: string
}

export type SandboxTopicId = 'overview' | '1' | '2' | '3' | '4' | '5' | '6'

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
  /** N2 Stoka 计划放大试算参数 */
  planAmplify: {
    baseDemandTons: number
    amplifyFactor: number
    warehouseStockTons: number
    inTransitTons: number
  }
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

export interface NodeScenarioPreset {
  id: string
  /** 4~6 字紧凑情景胶囊标题 */
  label: string
  apply: (state: SandboxState) => SandboxState
}
