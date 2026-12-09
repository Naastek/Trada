export type WorkflowAppKey = 'folio' | 'stoka' | 'pacta' | 'richer'

export type SandboxModuleKey = WorkflowAppKey

export type SandboxSourceApp = 'overview' | 'pacta' | 'richer' | 'folio' | 'stoka'

export type WorkflowId =
  | 'global'
  | 'plan_supply'
  | 'contract_alloc'
  | 'dispatch_receipt'
  | 'cost_alloc'
  | 'invoice_settle_margin'

export type WorkflowGroupId = 'overview' | 'specialized'

export type WorkflowTrackRow = 'upper' | 'main' | 'lower'

export type EngineNodeKey =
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

export type GlobalNodeId =
  | 'G1'
  | 'G2'
  | 'G3'
  | 'G4'
  | 'G5'
  | 'G6'
  | 'G7'
  | 'G8'
  | 'G9'
  | 'G10'
  | 'G11'

export type PlanSupplyNodeId = 'P1' | 'P2' | 'P3' | 'P4' | 'P5'

export type ContractAllocNodeId = 'C0' | 'C1' | 'C2' | 'C3' | 'C4'

export type DispatchReceiptNodeId = 'D0' | 'D1' | 'D2' | 'D3' | 'D4'

export type CostAllocNodeId = 'E1' | 'E2' | 'E3' | 'E4' | 'E5'

export type InvoiceSettleMarginNodeId = 'F0' | 'F1' | 'F2' | 'F3' | 'F4' | 'F5'

export type FlowNodeId =
  | GlobalNodeId
  | PlanSupplyNodeId
  | ContractAllocNodeId
  | DispatchReceiptNodeId
  | CostAllocNodeId
  | InvoiceSettleMarginNodeId

export type WorkflowRoleLens = 'all' | 'sales' | 'supply' | 'logistics' | 'finance'

export type DataStreamId =
  | 'goods_quota'
  | 'docs_invoice'
  | 'cost_alloc'
  | 'settlement_lock'
  | 'margin'

export type NodeRoleState = 'operate' | 'readonly' | 'masked'

export type EdgeRouteHint =
  | 'straight-h'
  | 'straight-v'
  | 'elbow-right-down'
  | 'elbow-right-up'
  | 'corridor-up-right'
  | 'elbow-down-right'
  | 'step-col-up'
  | 'over-upper-main-corridor'
  | 'bottom-rail-up-into-bottom'
  | 'top-rail-down-into-top'
  | 'reverse-lock-main-lower-bus'

export type LineageEdgeStyle = 'flow' | 'thick' | 'dashed' | 'lock'

export interface LineageEdgeData {
  id: string
  from: FlowNodeId
  to: FlowNodeId
  primaryStream: DataStreamId
  style: LineageEdgeStyle
  route: EdgeRouteHint
  /** 仅在点亮/聚焦时显现于空白走廊，≤8 字 */
  injectLabel?: string
  reverseArrow?: boolean
  /** 同方向多线并行时的像素错位偏移 */
  laneOffset?: number
  /** 源端口沿起始边宽/高的比例（0~1） */
  sourcePortRatio?: number
  /** 目标端口沿目标边宽/高的比例（0~1），用于多条入边精确错位 */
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
  /** 节点卡片第 4 行实时流转值 */
  valueText: string
  /** 遮罩隔离态第 2 行右侧短标（默认按模块区分「零金额隔离」或「无权限」） */
  maskBadge?: string
  /** 抽屉两列真值清单：左侧可见/可操作 */
  visibleItems: readonly string[]
  /** 抽屉两列真值清单：右侧遮罩隔离/锁死边界 */
  maskedItems: readonly string[]
}

export interface EngineNodeData {
  id: EngineNodeKey
  appBadge: string
  appKey: WorkflowAppKey
  title: string
  scaleBadge?: '1→N' | 'N→1'
  rollupPath: string
  hasFormula: boolean
  liveValue: string
  deltaTag?: string
  deltaTone?: 'ok' | 'warning' | 'danger'
  locked?: boolean
  lockReason?: string
  perspectives: Record<Exclude<WorkflowRoleLens, 'all'>, NodeRolePerspective>
  allPerspective: Pick<NodeRolePerspective, 'visibleItems' | 'maskedItems'>
  actions: readonly LineageWorkspaceAction[]
  workspaceNote?: string
}

export interface WorkflowNodeData {
  id: FlowNodeId
  engineNodeKey: EngineNodeKey
  col: 1 | 2 | 3 | 4 | 5
  trackRow: WorkflowTrackRow
  /** 底层资料读取或只读投影支撑节点（按需就近出现在 lower 槽位，微虚线描边） */
  isSupport?: boolean
  /** 应用彩色微标（如 Folio / Pacta / Stoka / Richer / Pacta ⇢ Stoka） */
  appBadge: string
  appKey: WorkflowAppKey
  /** 第 1 行：100% 对应软件源码真实菜单的模块路径 */
  modulePath: string
  /** 第 2 行：负责该环节的接棒岗位 */
  actorRole: string
  /** 第 3 行：12~20 字直白动词短语 */
  workAction: string
  /** 抽屉标题与上下游跳转芯片短名 */
  title: string
  /** 分合数量关系微标（1→N 拆出/分发，N→1 归拢/汇总） */
  scaleBadge?: '1→N' | 'N→1'
  /** 抽屉头部展示的单行「拆分 → 归拢路径」大白话说明 */
  rollupPath: string
  /** 是否为算法节点（右上角显 ƒ） */
  hasFormula: boolean
  /** 第 4 行：当前实时算出的流转结果 */
  liveValue: string
  /** 试算相对基准变化时的紧凑 Δ 微标（无变化时 undefined） */
  deltaTag?: string
  deltaTone?: 'ok' | 'warning' | 'danger'
  /** 是否命中反向财务锁 */
  locked?: boolean
  lockReason?: string
  /** 4 种角色的视野真值配置 */
  perspectives: Record<Exclude<WorkflowRoleLens, 'all'>, NodeRolePerspective>
  /** 全部岗位抽屉中的通用视野摘要 */
  allPerspective: Pick<NodeRolePerspective, 'visibleItems' | 'maskedItems'>
  /** 权限感知真实工作区直达 */
  actions: readonly LineageWorkspaceAction[]
  workspaceNote?: string
}

export interface WorkflowStageColumn {
  col: 1 | 2 | 3 | 4 | 5
  label: string
}

export interface WorkflowDefinitionMeta {
  id: WorkflowId
  group: WorkflowGroupId
  navLabel: string
  title: string
  apps: readonly WorkflowAppKey[]
  stages: readonly WorkflowStageColumn[]
  edges: readonly LineageEdgeData[]
  hasTopRail?: boolean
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
