import { formatMoney, formatPercent, formatQuantity, MISSING_VALUE } from '@trada/ui/format'
import type {
  BusinessCostType,
  FlowNodeId,
  InvoiceReturnReasonCode,
  LineageEdgeData,
  SandboxState,
  SupplyMode,
  WorkflowNodeData,
} from './types'

export const UNIT_WEIGHT_KG = 25
export const CARTONS_PER_TON = 1000 / UNIT_WEIGHT_KG // 40 箱 = 1.000 吨
export const BASE_PURCHASE_PRICE_CNY = 40000
export const MWAC_NORMAL_PRICE_CNY = 40100
export const BASE_SALE_PRICE_CNY = 48000
export const REVISED_SALE_PRICE_CNY = 50000
export const BETA_TONS = 16
export const BETA_SALE_PRICE_CNY = 49000
export const BETA_SETTLED_CNY = BETA_TONS * BETA_SALE_PRICE_CNY // 784,000
export const BASE_CONTRACT_ONLY_COST_CNY = 1500

export const BUSINESS_COST_TYPE_LABELS: Record<BusinessCostType, string> = {
  freight: '运费',
  warehousing: '仓储费',
  handling: '装卸费',
  customs: '报关清关费',
  inspection: '检验检疫费',
  insurance: '保险费',
  commission: '佣金',
  sample: '样品费',
  other: '其他杂费',
}

export const INVOICE_RETURN_REASON_LABELS: Record<InvoiceReturnReasonCode, string> = {
  wrong_tax_id: '税号有误',
  wrong_amount: '票面勾稽不符（仅传标准原因，不展示金额）',
  wrong_counterparty: '购销主体不符',
  unclear_attachment: '原件不清晰或残缺',
  duplicate_invoice: '重复提交发票',
  missing_delivery_proof: '缺少对应签收单据',
  period_mismatch: '开票账期不符',
}

export const CASE_MASTER_DATA = {
  ownEntity: { code: '示例-我方', name: '广荟食品（演示）' },
  goodsSupplier: { code: '示例-上游', name: '恒天然贸易（演示）' },
  logisticsSupplier: { code: '示例-物流', name: '沪通冷链（演示）' },
  customerGroup: { code: '示例-集团', name: '烘焙连锁集团（演示）' },
  customerAlpha: { code: '示例-客户A', name: '华东烘焙（演示）' },
  customerBeta: { code: '示例-客户B', name: '华南餐饮（演示）' },
  product: { name: '安佳无盐黄油 25kg/箱', unitWeightKg: UNIT_WEIGHT_KG },
  inventoryWarehouse: '上海洋山冷库（库存仓）',
  customerLocations: '苏州中心仓 / 广州配送站（客户收货点）',
} as const

/**
 * 干净标准的“正常一单”基准态：
 * - 无少收、无跨月调账、无红冲、未锁账、单一人民币币种
 * - 方便业务与财务从最干净的基准态出发，点击业务问答观察改前/改后变化
 */
export function createDefaultSandboxState(): SandboxState {
  return {
    planAmplify: {
      baseDemandTons: 80,
      amplifyFactor: 1.15,
      warehouseStockTons: 28,
      inTransitTons: 40,
    },
    topic1: {
      addendumMode: 'incremental',
      retroactiveInTransit: false,
      attemptTarget: 'executable_sale',
      orderCartons: 1000,
      enableCrossContractSplit: true,
      supplyMode: 'direct',
      mwacHasUnpricedInbound: false,
    },
    topic2: {
      stage: 'received',
      folioEntityRenamed: false,
      parentPriceRevised: false,
      shortageCartons: 0,
      varianceDisposition: 'keep_open',
      returnDisposition: 'reusable',
      damageClaimAmountCny: 0,
      lifecycle: 'active',
    },
    topic3: {
      costType: 'freight',
      borneBy: 'company',
      allocationScope: 'order_allocated',
      grossEstimateCny: 10000,
      externalTons: 0,
      aprilLocked: false,
      mayReconciled: false,
      mayActualCompanyCny: 7500,
      equalThreeWayTest: false,
    },
    topic4: {
      submittedBySales: true,
      financeAction: 'booked',
      returnReason: 'wrong_tax_id',
      allocMode: 'auto_unbilled_weight',
      manualAlphaAmountCny: 800000,
      redInvoiceAmountCny: 0,
      invoiceVoided: false,
    },
    topic5: {
      includeAlphaOrder: true,
      includeBetaOrder: true,
      includeEstimatedFreight: false,
      statementConfirmed: false,
      paymentScenario: 'regular_partial',
      paymentAmountCny: 0,
      unbilledDirectPaidCny: 400000,
      locks: {
        statementConfirmed: false,
        paymentAllocated: false,
        verifiedProfitDeclared: false,
        specialDocConfirmed: false,
        businessCostReconciled: false,
      },
      lastPactaAction: null,
    },
    topic6: {
      activeLayer: 'L2',
      highlightAntiDoubleCount: false,
      includeForeignUsdCost: false,
      purchaseUsdNoFxRate: false,
      missingPurchaseUnitPrice: false,
    },
  }
}

export function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100
}

export function centsToAmount(cents: number): number {
  return cents / 100
}

export function amountToCents(amount: number): number {
  return Math.round(amount * 100)
}

export interface HamiltonTarget {
  lineKey: string
  orderCode: string
  dealLabel: string
  weightDeciKg: number
}

export interface HamiltonAllocationRow {
  lineKey: string
  orderCode: string
  dealLabel: string
  weightTons: number
  weightRatio: number
  allocatedCents: number
  gotRemainderCent: boolean
}

/**
 * 按吨位权重分摊到整分（0.1kg 精度 + 余数最大者得 1 分，平局按订单顺序稳定分配）。
 */
export function allocateCentsByHamilton(
  totalCents: number,
  targets: readonly HamiltonTarget[],
): HamiltonAllocationRow[] {
  const validTargets = targets.filter((t) => t.weightDeciKg > 0)
  const totalWeight = validTargets.reduce((sum, t) => sum + t.weightDeciKg, 0)
  if (validTargets.length === 0 || totalWeight <= 0) {
    return targets.map((t) => ({
      lineKey: t.lineKey,
      orderCode: t.orderCode,
      dealLabel: t.dealLabel,
      weightTons: round3(t.weightDeciKg / 10000),
      weightRatio: 0,
      allocatedCents: 0,
      gotRemainderCent: false,
    }))
  }

  const sign = totalCents < 0 ? -1 : 1
  const absTotal = Math.abs(Math.trunc(totalCents))

  const drafts = validTargets.map((t) => {
    const exactNum = absTotal * t.weightDeciKg
    const base = Math.floor(exactNum / totalWeight)
    const remainder = exactNum % totalWeight
    return { target: t, base, remainder, extra: 0 }
  })

  const baseSum = drafts.reduce((sum, d) => sum + d.base, 0)
  let remaining = absTotal - baseSum

  const sortedForTie = [...drafts].sort((a, b) => {
    if (b.remainder !== a.remainder) return b.remainder - a.remainder
    return a.target.lineKey < b.target.lineKey ? -1 : a.target.lineKey > b.target.lineKey ? 1 : 0
  })

  for (let i = 0; i < sortedForTie.length && remaining > 0; i += 1) {
    sortedForTie[i]!.extra = 1
    remaining -= 1
  }

  const byKey = new Map(drafts.map((d) => [d.target.lineKey, d]))

  return targets.map((t) => {
    const draft = byKey.get(t.lineKey)
    const allocatedCents = draft ? sign * (draft.base + draft.extra) : 0
    return {
      lineKey: t.lineKey,
      orderCode: t.orderCode,
      dealLabel: t.dealLabel,
      weightTons: round3(t.weightDeciKg / 10000),
      weightRatio: totalWeight > 0 ? t.weightDeciKg / totalWeight : 0,
      allocatedCents,
      gotRemainderCent: Boolean(draft && draft.extra > 0),
    }
  })
}

export interface Topic1Result {
  orderCartons: number
  orderTons: number
  supplyMode: SupplyMode
  frameworkAgreedTons: number
  frameworkAllocatedTons: number
  frameworkRemainingTons: number
  overrideExcludedFromFramework: boolean
  purchaseAgreedTons: number
  purchasePreAllocatedTons: number
  purchaseFlexOpenTons: number
  purchaseOtherDispatchedTons: number
  purchaseCurrentOrderTons: number
  purchaseDispatchedTons: number
  purchaseRemainingTons: number
  resolvedPurchaseUnitPriceCny: number | null
  saleAlphaEffectiveTons: number
  saleAlphaEffectivePriceCny: number
  saleAlphaLockedBatchTons: number
  saleAlphaLockedBatchPriceCny: number
  saleAlphaInTransitTons: number
  saleAlphaInTransitPriceCny: number
  saleAlphaUnshippedRemainingTons: number
  addendumMode: SandboxState['topic1']['addendumMode']
  directOrderBlockedReason: string | null
  splitPreview: {
    baseRemainingTons: number
    baseWholeCartonsCap: number
    residualTailKg: number
    allocatedOnBaseCartons: number
    spilledToAddendumCartons: number
    overflowCartons: number
    remainingAfterOrderCartons: number
  }
  mwacUnitCostCny: number | null
  supplyImpactNote: string
  headline: string
}

export function computeTopic1(state: SandboxState['topic1']): Topic1Result {
  const frameworkAgreedTons = 120
  const alphaBaseTons = 60
  const betaBaseTons = 30
  const incrementalAddendumTons = state.addendumMode === 'incremental' ? 20 : 0
  // 框架额度池自动排除修订调价协议，防止把同一批货算两遍
  const frameworkAllocatedTons = alphaBaseTons + betaBaseTons + incrementalAddendumTons
  const frameworkRemainingTons = round3(frameworkAgreedTons - frameworkAllocatedTons)

  const purchaseAgreedTons = 100
  const purchasePreAllocatedTons = alphaBaseTons + betaBaseTons // 90 吨已配货预占
  const purchaseFlexOpenTons = round3(purchaseAgreedTons - purchasePreAllocatedTons) // 10 吨机动敞口

  const saleAlphaLockedBatchTons = 10
  const saleAlphaLockedBatchPriceCny = BASE_SALE_PRICE_CNY // 已锁账批次永不回溯调价
  const orderCartons = Math.max(0, Math.trunc(state.orderCartons))
  const orderTons = round3(orderCartons / CARTONS_PER_TON)
  const saleAlphaInTransitTons = orderTons
  const saleAlphaInTransitPriceCny =
    state.addendumMode === 'override' && state.retroactiveInTransit ? REVISED_SALE_PRICE_CNY : BASE_SALE_PRICE_CNY
  const saleAlphaEffectiveTons = alphaBaseTons + incrementalAddendumTons
  const saleAlphaEffectivePriceCny =
    state.addendumMode === 'override' ? REVISED_SALE_PRICE_CNY : BASE_SALE_PRICE_CNY

  let directOrderBlockedReason: string | null = null
  if (state.attemptTarget === 'framework_parent') {
    directOrderBlockedReason =
      '系统已拦截：年度框架总协议不能直接挂单或直接发货，请先拆出正式可执行子合同后再下单。'
  } else if (state.attemptTarget === 'override_addendum') {
    directOrderBlockedReason =
      '系统已拦截：调价修订协议只用来更新主合同条款，不能单独挂单，也不会把原合同额度算两遍，请在主合同下挂单。'
  }

  // 整箱尾差固化演示：主合同剩余 25.012 吨 → 向下取整 1,000 箱，多出的 12 公斤无法凑成一整箱
  const baseRemainingTons = 25.012
  const baseWholeCartonsCap = Math.floor((baseRemainingTons * 1000) / UNIT_WEIGHT_KG) // 1000 箱
  const residualTailKg = round3(baseRemainingTons * 1000 - baseWholeCartonsCap * UNIT_WEIGHT_KG) // 12 kg
  const addendumCapCartons = state.addendumMode === 'incremental' ? 20 * CARTONS_PER_TON : 0

  let allocatedOnBaseCartons = Math.min(orderCartons, baseWholeCartonsCap)
  let spilledToAddendumCartons = 0
  let overflowCartons = 0
  let remainingAfterOrderCartons = baseWholeCartonsCap - orderCartons

  if (orderCartons > baseWholeCartonsCap) {
    const excess = orderCartons - baseWholeCartonsCap
    if (state.enableCrossContractSplit && addendumCapCartons > 0) {
      spilledToAddendumCartons = Math.min(excess, addendumCapCartons)
      overflowCartons = Math.max(0, excess - addendumCapCartons)
      remainingAfterOrderCartons = baseWholeCartonsCap + addendumCapCartons - orderCartons
    } else {
      allocatedOnBaseCartons = orderCartons
      overflowCartons = excess
      remainingAfterOrderCartons = baseWholeCartonsCap - orderCartons
    }
  }

  const saleAlphaUnshippedRemainingTons = round3(
    Math.max(0, saleAlphaEffectiveTons - saleAlphaLockedBatchTons - saleAlphaInTransitTons),
  )

  const purchaseOtherDispatchedTons = BETA_TONS // 另一客户 Beta 已直发 16 吨
  const purchaseCurrentOrderTons = state.supplyMode === 'inventory_cost_trace' ? 0 : orderTons
  const purchaseDispatchedTons = round3(purchaseOtherDispatchedTons + purchaseCurrentOrderTons)
  const purchaseRemainingTons = round3(purchaseAgreedTons - purchaseDispatchedTons)

  const mwacUnitCostCny = state.mwacHasUnpricedInbound ? null : MWAC_NORMAL_PRICE_CNY
  const resolvedPurchaseUnitPriceCny =
    state.supplyMode === 'warehouse_pool_mwac' ? mwacUnitCostCny : BASE_PURCHASE_PRICE_CNY

  const supplyImpactNote =
    state.supplyMode === 'direct'
      ? `直发模式：本单发运 ${formatQuantity(orderTons, { scale: 3, unit: '吨' })}，正常扣减上游采购合同额度，剩余 ${formatQuantity(purchaseRemainingTons, { scale: 3, unit: '吨' })}。`
      : state.supplyMode === 'inventory_cost_trace'
        ? '备库出货模式：这批货早已入库结过账，本次发运不再重复扣减采购合同额度（采购余量保持 84.000 吨），只沿用原备库成本单价 40,000.00 元/吨。'
        : state.mwacHasUnpricedInbound
          ? '仓库混放均价已熔断：冷库里混入了还没定好单价的入库货，系统把成本单价显示为 —，绝不按 0 元假装算利润。'
          : '仓库混放均价正常：按上海洋山冷库安佳黄油的移动加权均价 40,100.00 元/吨 结转成本。'

  let headline = `标准一单：本次发运 ${orderCartons} 箱（${formatQuantity(orderTons, { scale: 3, unit: '吨' })}），采购合同剩余 ${formatQuantity(purchaseRemainingTons, { scale: 3, unit: '吨' })}，销售主合同在额度内正常承接。`
  if (directOrderBlockedReason) {
    headline = directOrderBlockedReason
  } else if (state.supplyMode === 'warehouse_pool_mwac' && state.mwacHasUnpricedInbound) {
    headline = '混放冷库里存在未定价入库货：系统触发保护，成本与下游毛利全部显示 —，杜绝把缺价当 0 元算。'
  } else if (state.supplyMode === 'inventory_cost_trace') {
    headline = '港口备库出货：上游采购合同不再重复扣额度（仍剩 84.000 吨），只继承原采购单价算成本。'
  } else if (spilledToAddendumCartons > 0 && overflowCartons === 0) {
    headline = `超出主合同上限的 ${spilledToAddendumCartons} 箱已自动顺延到增量补充协议，无需人工拆单，也没有超发。`
  } else if (overflowCartons > 0) {
    headline = `本单超出可发整箱上限 ${overflowCartons} 箱：未开启自动顺延或无增量协议可接，系统触发超发预警。`
  } else if (state.addendumMode === 'override') {
    headline = state.retroactiveInTransit
      ? '调价修订协议已勾选回溯在途：已锁账老批次仍守原价 48,000 元，在途未锁账批次与未发余量均按新价 50,000 元重算。'
      : '调价修订协议默认不改历史与在途单：已锁账和在途批次冻结原价 48,000 元，仅未发余量按新价 50,000 元执行。'
  }

  return {
    orderCartons,
    orderTons,
    supplyMode: state.supplyMode,
    frameworkAgreedTons,
    frameworkAllocatedTons,
    frameworkRemainingTons,
    overrideExcludedFromFramework: state.addendumMode === 'override',
    purchaseAgreedTons,
    purchasePreAllocatedTons,
    purchaseFlexOpenTons,
    purchaseOtherDispatchedTons,
    purchaseCurrentOrderTons,
    purchaseDispatchedTons,
    purchaseRemainingTons,
    resolvedPurchaseUnitPriceCny,
    saleAlphaEffectiveTons,
    saleAlphaEffectivePriceCny,
    saleAlphaLockedBatchTons,
    saleAlphaLockedBatchPriceCny,
    saleAlphaInTransitTons,
    saleAlphaInTransitPriceCny,
    saleAlphaUnshippedRemainingTons,
    addendumMode: state.addendumMode,
    directOrderBlockedReason,
    splitPreview: {
      baseRemainingTons,
      baseWholeCartonsCap,
      residualTailKg,
      allocatedOnBaseCartons,
      spilledToAddendumCartons,
      overflowCartons,
      remainingAfterOrderCartons,
    },
    mwacUnitCostCny,
    supplyImpactNote,
    headline,
  }
}

export interface Topic2Result {
  dispatchedCartons: number
  dispatchedTons: number
  shortageCartons: number
  shortageTons: number
  receivedCartons: number
  receivedTons: number
  pdfGenerated: boolean
  deliverySheetDriverIdDisplay: string
  pickupSheetDriverIdDisplay: string
  frozenBuyerName: string
  liveFolioBuyerName: string
  frozenSaleUnitPriceCny: number
  liveParentSaleUnitPriceCny: number
  frozenPurchaseUnitPriceCny: number | null
  saleContractDeductedCartons: number
  saleContractRestoredCartons: number
  purchaseContractDeductedCartons: number
  purchaseContractRestoredCartons: number
  saleRevenueCny: number
  purchaseCostCny: number | null
  grossDamageCostCny: number | null
  unrecoveredDamageLossCny: number | null
  damageClaimOffsetCny: number
  cancelledProtectionActive: boolean
  financialRowsActive: boolean
  lifecycleNote: string
  headline: string
}

export function computeTopic2(
  state: SandboxState['topic2'],
  upstream?: Pick<
    Topic1Result,
    'orderCartons' | 'saleAlphaInTransitPriceCny' | 'resolvedPurchaseUnitPriceCny' | 'supplyMode'
  >,
): Topic2Result {
  const dispatchedCartons = upstream ? Math.max(0, Math.trunc(upstream.orderCartons)) : 1000
  const dispatchedTons = round3(dispatchedCartons / CARTONS_PER_TON)
  const effectiveShortage =
    state.stage === 'received' ? Math.min(Math.max(0, Math.trunc(state.shortageCartons)), dispatchedCartons) : 0
  const shortageTons = round3(effectiveShortage / CARTONS_PER_TON)
  const receivedCartons = dispatchedCartons - effectiveShortage
  const receivedTons = round3(receivedCartons / CARTONS_PER_TON)

  const pdfGenerated = state.stage === 'dispatched_pdf' || state.stage === 'received'
  const frozenBuyerName = CASE_MASTER_DATA.customerAlpha.name
  const liveFolioBuyerName = state.folioEntityRenamed ? '华东烘焙（更名后）' : frozenBuyerName
  const frozenSaleUnitPriceCny = upstream ? upstream.saleAlphaInTransitPriceCny : BASE_SALE_PRICE_CNY
  const liveParentSaleUnitPriceCny = state.parentPriceRevised
    ? REVISED_SALE_PRICE_CNY
    : frozenSaleUnitPriceCny
  const frozenPurchaseUnitPriceCny = upstream
    ? upstream.resolvedPurchaseUnitPriceCny
    : BASE_PURCHASE_PRICE_CNY
  const isInventoryTrace = upstream?.supplyMode === 'inventory_cost_trace'

  let saleContractDeductedCartons = dispatchedCartons
  let saleContractRestoredCartons = 0
  let purchaseContractDeductedCartons = isInventoryTrace ? 0 : dispatchedCartons
  let purchaseContractRestoredCartons = 0
  let grossDamageCostCny: number | null = 0
  let unrecoveredDamageLossCny: number | null = 0
  let damageClaimOffsetCny = 0

  if (state.stage === 'received' && effectiveShortage > 0) {
    if (state.varianceDisposition === 'keep_open') {
      saleContractDeductedCartons = receivedCartons
      saleContractRestoredCartons = effectiveShortage
    } else {
      saleContractDeductedCartons = dispatchedCartons
      saleContractRestoredCartons = 0
    }

    if (state.returnDisposition === 'reusable') {
      purchaseContractDeductedCartons = isInventoryTrace ? 0 : receivedCartons
      purchaseContractRestoredCartons = isInventoryTrace ? 0 : effectiveShortage
    } else {
      // 在途货损：货物已从供应商提走且已损坏，不能退还供应商，采购额度按实提锁死
      purchaseContractDeductedCartons = isInventoryTrace ? 0 : dispatchedCartons
      purchaseContractRestoredCartons = 0
      if (frozenPurchaseUnitPriceCny === null) {
        grossDamageCostCny = null
        damageClaimOffsetCny = 0
        unrecoveredDamageLossCny = null
      } else {
        grossDamageCostCny = round2(shortageTons * frozenPurchaseUnitPriceCny)
        damageClaimOffsetCny = round2(Math.min(Math.max(0, state.damageClaimAmountCny), grossDamageCostCny))
        unrecoveredDamageLossCny = round2(grossDamageCostCny - damageClaimOffsetCny)
      }
    }
  }

  const financialRowsActive = state.lifecycle === 'active'
  const cancelledProtectionActive = state.lifecycle !== 'active'

  const saleBillableTons = state.stage === 'received' ? receivedTons : dispatchedTons
  const purchaseBillableTons =
    state.stage === 'received' && state.returnDisposition === 'reusable' ? receivedTons : dispatchedTons

  const saleRevenueCny = financialRowsActive ? round2(saleBillableTons * frozenSaleUnitPriceCny) : 0
  const purchaseCostCny = !financialRowsActive
    ? 0
    : frozenPurchaseUnitPriceCny === null
      ? null
      : round2(purchaseBillableTons * frozenPurchaseUnitPriceCny)

  const lifecycleNote =
    state.lifecycle === 'active'
      ? '本批次处于正常履约状态，财务应付应收明细实时生效。'
      : state.lifecycle === 'cancelled'
        ? '本批次已作废撤单：关联财务应收应付记录已停用，原先扣减的采销售额度全部退回合同。'
        : state.lifecycle === 'recycle_bin'
          ? '本批次位于回收站：仅保留历史留痕供核查，下游财务记录保持停用。'
          : '已从回收站恢复档案：系统带有作废保护标记，不会自动复活历史财务账目，必须重新确认发运才能重新入账。'

  let headline = `正常全额签收：实提 ${dispatchedCartons} 箱、实收 ${receivedCartons} 箱，无少收差额，采销均按 ${formatQuantity(receivedTons, { scale: 3, unit: '吨' })} 结算。`
  if (!financialRowsActive) {
    headline =
      state.lifecycle === 'restored'
        ? '从回收站恢复的撤单记录不会自动重新入账：防止历史作废单“复活”污染财务账本。'
        : '本单已作废撤单：采销售额度全额退回合同，关联财务应收应付同步停用。'
  } else if (state.folioEntityRenamed || state.parentPriceRevised) {
    headline = `历史单据已冻结保护：即使资料库改名或父合同调价到 ${formatMoney(liveParentSaleUnitPriceCny, { currency: 'CNY' })}，已出单仍锁定原购方和原单价 ${formatMoney(frozenSaleUnitPriceCny, { currency: 'CNY' })}。`
  } else if (effectiveShortage > 0) {
    if (state.returnDisposition === 'damaged_loss') {
      const lossText =
        unrecoveredDamageLossCny === null
          ? MISSING_VALUE
          : formatMoney(unrecoveredDamageLossCny, { currency: 'CNY' })
      headline = `少收 ${effectiveShortage} 箱且属在途货损：${state.varianceDisposition === 'keep_open' ? `销售退回 ${effectiveShortage} 箱待补发` : '销售按完结不补发'}，但货已提走损坏所以采购额度不退（仍按 ${dispatchedCartons} 箱付货款），扣除赔付后净货损 ${lossText}。`
    } else {
      headline = `少收 ${effectiveShortage} 箱且好货可退回：采购同步退回 ${purchaseContractRestoredCartons} 箱额度，销售侧${state.varianceDisposition === 'keep_open' ? `退回 ${saleContractRestoredCartons} 箱待补发` : '直接按完结不补发'}。`
    }
  } else if (state.stage === 'ordered') {
    headline = '订单已下达待提货：暂未生成提货委托书与送货单，发运前可正常调整排车信息。'
  } else if (state.stage === 'dispatched_pdf') {
    headline = '已排车并生成同源提货单/送货单：单据信息已冻结，送货单上的司机身份证号已自动脱敏为 /。'
  }

  return {
    dispatchedCartons,
    dispatchedTons,
    shortageCartons: effectiveShortage,
    shortageTons,
    receivedCartons,
    receivedTons,
    pdfGenerated,
    deliverySheetDriverIdDisplay: '/',
    pickupSheetDriverIdDisplay: '3101151988****2419',
    frozenBuyerName,
    liveFolioBuyerName,
    frozenSaleUnitPriceCny,
    liveParentSaleUnitPriceCny,
    frozenPurchaseUnitPriceCny,
    saleContractDeductedCartons: financialRowsActive ? saleContractDeductedCartons : 0,
    saleContractRestoredCartons: financialRowsActive ? saleContractRestoredCartons : dispatchedCartons,
    purchaseContractDeductedCartons: financialRowsActive ? purchaseContractDeductedCartons : 0,
    purchaseContractRestoredCartons: financialRowsActive
      ? purchaseContractRestoredCartons
      : isInventoryTrace
        ? 0
        : dispatchedCartons,
    saleRevenueCny,
    purchaseCostCny,
    grossDamageCostCny: financialRowsActive ? grossDamageCostCny : 0,
    unrecoveredDamageLossCny: financialRowsActive ? unrecoveredDamageLossCny : 0,
    damageClaimOffsetCny: financialRowsActive ? damageClaimOffsetCny : 0,
    cancelledProtectionActive,
    financialRowsActive,
    lifecycleNote,
    headline,
  }
}

export interface CostEntryRow {
  id: string
  date: string
  entryLabel: string
  entryType: 'estimate' | 'actual' | 'offset'
  storedAmountCny: number
  signedEffectCny: number
  runningEffectiveCny: number | null
  note: string
}

export interface CostLedgerRow {
  lineKey: string
  orderCode: string
  dealLabel: string
  weightTons: number
  weightRatio: number
  aprilSnapshotCny: number
  mayDeltaCny: number
  fullCycleTotalCny: number
  gotRemainderCent: boolean
}

export interface Topic3Result {
  costTypeLabel: string
  includedInCompanyCost: boolean
  headerScopeSummary: string
  grossEstimateCny: number
  externalTons: number
  companyTotalTons: number
  vehicleTotalTons: number
  externalSharedCny: number
  companyEstimateCny: number
  companyEffectiveCny: number
  entries: CostEntryRow[]
  ledgerRows: CostLedgerRow[]
  totalMayCrossMonthDeltaCny: number
  alphaOrderAprilCostCny: number
  alphaOrderMayDeltaCny: number
  alphaOrderFullCycleCostCny: number
  headline: string
}

export function computeTopic3(
  state: SandboxState['topic3'],
  upstream?: Pick<Topic2Result, 'receivedTons' | 'financialRowsActive'>,
): Topic3Result {
  const costTypeLabel = BUSINESS_COST_TYPE_LABELS[state.costType]
  const includedInCompanyCost = state.borneBy === 'company'

  const alphaTons = upstream ? (upstream.financialRowsActive ? upstream.receivedTons : 0) : 25
  const targets: HamiltonTarget[] = state.equalThreeWayTest
    ? [
        { lineKey: 'line:FL-001', orderCode: '演示单-01', dealLabel: '客户甲', weightDeciKg: 100000 },
        { lineKey: 'line:FL-002', orderCode: '演示单-02', dealLabel: '客户乙', weightDeciKg: 100000 },
        { lineKey: 'line:FL-003', orderCode: '演示单-03', dealLabel: '客户丙', weightDeciKg: 100000 },
      ]
    : [
        { lineKey: 'line:FL-101', orderCode: '演示单-A（本单）', dealLabel: '华东烘焙', weightDeciKg: Math.round(alphaTons * 10000) },
        { lineKey: 'line:FL-102', orderCode: '演示单-B（同车）', dealLabel: '华南餐饮', weightDeciKg: Math.round(BETA_TONS * 10000) },
      ]

  const companyDeciKg = targets.reduce((sum, t) => sum + t.weightDeciKg, 0)
  const externalTons = state.equalThreeWayTest ? 0 : Math.max(0, round3(state.externalTons))
  const externalDeciKg = Math.round(externalTons * 10000)
  const totalDeciKg = companyDeciKg + externalDeciKg

  const grossEstimateCny = state.equalThreeWayTest ? 100 : Math.max(0, round2(state.grossEstimateCny))
  const grossCents = amountToCents(grossEstimateCny)
  const externalSharedCents =
    totalDeciKg > 0 && externalDeciKg > 0 ? Math.round((grossCents * externalDeciKg) / totalDeciKg) : 0
  const companyEstimateCents = grossCents - externalSharedCents

  const mayActualCompanyCents = state.equalThreeWayTest
    ? companyEstimateCents
    : Math.max(0, amountToCents(state.mayActualCompanyCny))

  const entries: CostEntryRow[] = [
    {
      id: 'entry-est',
      date: '04-15',
      entryLabel: '预估入账',
      entryType: 'estimate',
      storedAmountCny: centsToAmount(companyEstimateCents),
      signedEffectCny: centsToAmount(companyEstimateCents),
      runningEffectiveCny: centsToAmount(companyEstimateCents),
      note: '4 月按整车预估扣除外部拼车后入账',
    },
  ]

  let effectiveCents = companyEstimateCents
  if (state.mayReconciled && !state.equalThreeWayTest) {
    effectiveCents = companyEstimateCents + mayActualCompanyCents - companyEstimateCents
    entries.push(
      {
        id: 'entry-act',
        date: '05-12',
        entryLabel: '实绩确认',
        entryType: 'actual',
        storedAmountCny: centsToAmount(mayActualCompanyCents),
        signedEffectCny: centsToAmount(mayActualCompanyCents),
        runningEffectiveCny: null,
        note: '5 月拿到物流对账单后确认实际运费',
      },
      {
        id: 'entry-off',
        date: '05-12',
        entryLabel: '冲销原预估',
        entryType: 'offset',
        storedAmountCny: centsToAmount(companyEstimateCents),
        signedEffectCny: -centsToAmount(companyEstimateCents),
        runningEffectiveCny: centsToAmount(effectiveCents),
        note: '系统自动补一条冲销分录抵掉原预估，保留完整留痕不删历史',
      },
    )
  }

  const effectiveForCostCents = includedInCompanyCost ? effectiveCents : 0
  const aprilAllocBaseCents = includedInCompanyCost ? companyEstimateCents : 0

  let ledgerRows: CostLedgerRow[] = []
  if (state.allocationScope === 'order_allocated') {
    const aprilAlloc = allocateCentsByHamilton(aprilAllocBaseCents, targets)
    const finalAlloc = allocateCentsByHamilton(effectiveForCostCents, targets)
    ledgerRows = aprilAlloc.map((apr, index) => {
      const fin = finalAlloc[index]!
      const deltaCents = state.mayReconciled && !state.equalThreeWayTest ? fin.allocatedCents - apr.allocatedCents : 0
      const aprilSnapshotCents = state.aprilLocked ? apr.allocatedCents : fin.allocatedCents
      const shownDeltaCents = state.aprilLocked ? deltaCents : 0
      return {
        lineKey: apr.lineKey,
        orderCode: apr.orderCode,
        dealLabel: apr.dealLabel,
        weightTons: apr.weightTons,
        weightRatio: apr.weightRatio,
        aprilSnapshotCny: centsToAmount(aprilSnapshotCents),
        mayDeltaCny: centsToAmount(shownDeltaCents),
        fullCycleTotalCny: centsToAmount(fin.allocatedCents),
        gotRemainderCent: fin.gotRemainderCent,
      }
    })
  } else {
    ledgerRows = []
  }

  const totalMayCrossMonthDeltaCny = round2(ledgerRows.reduce((sum, row) => sum + row.mayDeltaCny, 0))
  const headerScopeSummary =
    state.allocationScope === 'order_allocated'
      ? '跨两份合同按实收吨位分摊（不单独绑死在一份合同上）'
      : '仅挂在销售合同归组层统一扣减（不拆进单笔订单）'

  const alphaRow = !state.equalThreeWayTest ? ledgerRows[0] : undefined
  const alphaOrderAprilCostCny = alphaRow ? alphaRow.aprilSnapshotCny : 0
  const alphaOrderMayDeltaCny = alphaRow ? alphaRow.mayDeltaCny : 0
  const alphaOrderFullCycleCostCny = alphaRow ? alphaRow.fullCycleTotalCny : 0

  let headline = `同车混装分摊：本司有效${costTypeLabel} ${formatMoney(centsToAmount(effectiveForCostCents), { currency: 'CNY' })}，按实收吨位精准拆到每笔订单，尾差精确到分。`
  if (!includedInCompanyCost) {
    headline = `此笔${costTypeLabel}由${state.borneBy === 'customer' ? '客户' : '供应商'}承担：属代垫往来，不计入我方成本，也不拉低公司毛利。`
  } else if (state.equalThreeWayTest) {
    headline = '100.00 元均分 3 张等重订单：每单先分 33.33 元，多出的 0.01 元尾差稳定归到首单（33.34 元），合计严丝合缝等于 100.00 元。'
  } else if (state.allocationScope === 'contract_only') {
    headline = `仅挂合同级费用：这笔 ${formatMoney(centsToAmount(effectiveForCostCents), { currency: 'CNY' })} 不拆分到单笔订单，仅在合同汇总毛利时扣减一次，绝不重复计算。`
  } else if (state.mayReconciled && state.aprilLocked) {
    headline = `4 月已锁账，5 月实绩调整为 ${formatMoney(centsToAmount(mayActualCompanyCents), { currency: 'CNY' })}：4 月报表一分不改，5 月记账自动补记差额 ${formatMoney(totalMayCrossMonthDeltaCny, { currency: 'CNY' })} 追平。`
  } else if (externalTons > 0) {
    headline = `同车拼了 ${formatQuantity(externalTons, { scale: 1, unit: '吨' })} 表外货：先切出 ${formatMoney(centsToAmount(externalSharedCents), { currency: 'CNY' })} 外部运费，剩余 ${formatMoney(centsToAmount(companyEstimateCents), { currency: 'CNY' })} 再按实收吨位分给本司两单。`
  }

  return {
    costTypeLabel,
    includedInCompanyCost,
    headerScopeSummary,
    grossEstimateCny,
    externalTons,
    companyTotalTons: round3(companyDeciKg / 10000),
    vehicleTotalTons: round3(totalDeciKg / 10000),
    externalSharedCny: centsToAmount(externalSharedCents),
    companyEstimateCny: centsToAmount(companyEstimateCents),
    companyEffectiveCny: centsToAmount(effectiveForCostCents),
    entries,
    ledgerRows,
    totalMayCrossMonthDeltaCny,
    alphaOrderAprilCostCny,
    alphaOrderMayDeltaCny,
    alphaOrderFullCycleCostCny,
    headline,
  }
}

export interface Topic4Result {
  pactaEightHeaderFields: ReadonlyArray<{ label: string; value: string }>
  pactaZeroAmountStatus: {
    alphaInvoiceStatus: '未开票' | '部分开票' | '已开票'
    betaInvoiceStatus: '未开票' | '部分开票' | '已开票'
    returnCodeMessage: string | null
  }
  totalRelatedSettledCny: number
  invoiceGrossCny: number
  invoiceNetWithoutTaxCny: number
  invoiceTaxCny: number
  paidOnInvoiceCny: number
  redInvoiceAmountCny: number
  redInvoiceBlockedReason: string | null
  effectiveNetInvoiceCny: number
  allocations: ReadonlyArray<{
    orderCode: string
    dealLabel: string
    settledTaxIncludedCny: number
    allocatedInvoiceCny: number
    unbilledBalanceCny: number
    statusLabel: '未开票' | '部分开票' | '已开票'
  }>
  headline: string
}

export function computeTopic4(
  state: SandboxState['topic4'],
  upstream?: { alphaSettledCny: number; paidOnInvoiceCny?: number },
): Topic4Result {
  const alphaSettled = upstream ? round2(Math.max(0, upstream.alphaSettledCny)) : 1200000
  const betaSettled = BETA_SETTLED_CNY // 784,000
  const totalRelatedSettledCny = round2(alphaSettled + betaSettled)
  const invoiceGrossCny = 1200000
  const invoiceNetWithoutTaxCny = round2(invoiceGrossCny / 1.13)
  const invoiceTaxCny = round2(invoiceGrossCny - invoiceNetWithoutTaxCny)
  const paidOnInvoiceCny = upstream?.paidOnInvoiceCny !== undefined ? round2(Math.max(0, upstream.paidOnInvoiceCny)) : 600000

  const requestedRed = Math.max(0, round2(state.redInvoiceAmountCny))
  const isBookedAndActive = state.submittedBySales && state.financeAction === 'booked' && !state.invoiceVoided

  let redInvoiceBlockedReason: string | null = null
  let appliedRed = 0
  if (isBookedAndActive && requestedRed > 0) {
    const candidateNet = round2(invoiceGrossCny - requestedRed)
    if (candidateNet < paidOnInvoiceCny) {
      redInvoiceBlockedReason = `系统已拦截：红冲后这张发票只剩 ${formatMoney(candidateNet, { currency: 'CNY' })}，低于已经收款核销的 ${formatMoney(paidOnInvoiceCny, { currency: 'CNY' })}，请先反核销收款后再办理红冲。`
    } else {
      appliedRed = requestedRed
    }
  }

  const effectiveNetInvoiceCny = isBookedAndActive ? round2(invoiceGrossCny - appliedRed) : 0

  let alphaAlloc = 0
  let betaAlloc = 0
  if (effectiveNetInvoiceCny > 0 && totalRelatedSettledCny > 0) {
    if (state.allocMode === 'manual') {
      const clampedAlpha = Math.min(
        Math.max(0, round2(state.manualAlphaAmountCny)),
        Math.min(alphaSettled, effectiveNetInvoiceCny),
      )
      alphaAlloc = clampedAlpha
      betaAlloc = round2(Math.min(betaSettled, Math.max(0, effectiveNetInvoiceCny - clampedAlpha)))
    } else if (state.allocMode === 'auto_unbilled_weight') {
      alphaAlloc = round2((effectiveNetInvoiceCny * alphaSettled) / totalRelatedSettledCny)
      betaAlloc = round2(Math.min(betaSettled, Math.max(0, effectiveNetInvoiceCny - alphaAlloc)))
    } else {
      // 合同预开下推：优先冲抵主合同 Alpha，余量顺延给 Beta
      alphaAlloc = round2(Math.min(alphaSettled, effectiveNetInvoiceCny))
      betaAlloc = round2(Math.min(betaSettled, Math.max(0, effectiveNetInvoiceCny - alphaAlloc)))
    }
  }

  const alphaUnbilled = round2(Math.max(0, alphaSettled - alphaAlloc))
  const betaUnbilled = round2(Math.max(0, betaSettled - betaAlloc))

  const statusFor = (alloc: number, settled: number): '未开票' | '部分开票' | '已开票' => {
    if (alloc <= 0 || settled <= 0) return '未开票'
    if (alloc >= settled) return '已开票'
    return '部分开票'
  }

  const alphaStatus = statusFor(alphaAlloc, alphaSettled)
  const betaStatus = statusFor(betaAlloc, betaSettled)

  const pactaEightHeaderFields = [
    { label: '发票类型', value: '数电增值税专用发票' },
    { label: '发票代码', value: '3100241130' },
    { label: '发票号码', value: '243120000001892145' },
    { label: '开票日期', value: '2026-04-26' },
    { label: '销方名称', value: CASE_MASTER_DATA.ownEntity.name },
    { label: '销方税号', value: '91310115MA1K38GH01' },
    { label: '购方名称', value: CASE_MASTER_DATA.customerAlpha.name },
    { label: '购方税号', value: '91320500MA1X90HD21' },
  ] as const

  let headline = `业务端提交发票只显示 8 项票头和开票进度（零金额）；财务入账 ${formatMoney(effectiveNetInvoiceCny, { currency: 'CNY' })} 后自动拆挂到两笔订单。`
  if (!state.submittedBySales) {
    headline = '业务端尚未提交发票：两笔订单目前均为「未开票」，上传后财务待核验队列即可实时看到。'
  } else if (state.financeAction === 'returned') {
    headline = `财务已按标准原因「${INVOICE_RETURN_REASON_LABELS[state.returnReason]}」退回：业务端能立刻重传，且退回消息严禁夹带任何金额数字。`
  } else if (state.financeAction === 'pending') {
    headline = '发票正在财务待核验队列：财务确认入账前，订单开票进度维持「未开票」。'
  } else if (state.invoiceVoided) {
    headline = '发票已作废：原本拆挂给两笔订单的开票额全部回退，订单恢复为「未开票」待重开。'
  } else if (redInvoiceBlockedReason) {
    headline = redInvoiceBlockedReason
  } else if (appliedRed > 0) {
    headline = `已成功红冲 ${formatMoney(appliedRed, { currency: 'CNY' })}：发票有效净额降为 ${formatMoney(effectiveNetInvoiceCny, { currency: 'CNY' })}（不低于已收款 ${formatMoney(paidOnInvoiceCny, { currency: 'CNY' })}），订单未票余额同步释放。`
  }

  return {
    pactaEightHeaderFields,
    pactaZeroAmountStatus: {
      alphaInvoiceStatus: alphaStatus,
      betaInvoiceStatus: betaStatus,
      returnCodeMessage:
        state.submittedBySales && state.financeAction === 'returned'
          ? `退回原因：${INVOICE_RETURN_REASON_LABELS[state.returnReason]}`
          : null,
    },
    totalRelatedSettledCny,
    invoiceGrossCny,
    invoiceNetWithoutTaxCny,
    invoiceTaxCny,
    paidOnInvoiceCny,
    redInvoiceAmountCny: appliedRed,
    redInvoiceBlockedReason,
    effectiveNetInvoiceCny,
    allocations: [
      {
        orderCode: '演示单-A（本单）',
        dealLabel: '华东烘焙 · 销售主合同',
        settledTaxIncludedCny: alphaSettled,
        allocatedInvoiceCny: alphaAlloc,
        unbilledBalanceCny: alphaUnbilled,
        statusLabel: alphaStatus,
      },
      {
        orderCode: '演示单-B（同车）',
        dealLabel: '华南餐饮 · 销售合同',
        settledTaxIncludedCny: betaSettled,
        allocatedInvoiceCny: betaAlloc,
        unbilledBalanceCny: betaUnbilled,
        statusLabel: betaStatus,
      },
    ],
    headline,
  }
}

export interface Topic5Result {
  alphaOrderAmtCny: number
  betaOrderAmtCny: number
  estimatedFreightAmtCny: number
  statementTotalCny: number
  includedItemsCount: number
  estimatedFreightLockedOnConfirm: boolean
  invoiceFaceNetCny: number
  orderRemainingOpenClaimCny: number
  dualPathInvoiceAllocCapCny: number
  actualAppliedPaymentCny: number
  paymentCapClamped: boolean
  prepaymentPoolRemainingCny: number
  remainingReceivableCny: number
  activeLockSources: string[]
  isAnyLockActive: boolean
  pactaProjection: {
    statementStatus: '未对账' | '草稿打包' | '已对账'
    paymentStatus: '未收款' | '部分收款' | '已结清'
    locked: boolean
  }
  pactaActionFeedback: {
    allowed: boolean
    message: string
    lockCount: number
  } | null
  headline: string
}

export function computeTopic5(
  state: SandboxState['topic5'],
  upstream?: { alphaOrderAmtCny: number; estimatedFreightAmtCny: number },
): Topic5Result {
  const alphaOrderAmtCny = upstream ? round2(Math.max(0, upstream.alphaOrderAmtCny)) : 1200000
  const betaOrderAmtCny = BETA_SETTLED_CNY // 784,000
  const estimatedFreightAmtCny = upstream ? round2(Math.max(0, upstream.estimatedFreightAmtCny)) : 10000

  let statementTotalCny = 0
  let includedItemsCount = 0
  if (state.includeAlphaOrder) {
    statementTotalCny += alphaOrderAmtCny
    includedItemsCount += 1
  }
  if (state.includeBetaOrder) {
    statementTotalCny += betaOrderAmtCny
    includedItemsCount += 1
  }
  if (state.includeEstimatedFreight) {
    statementTotalCny += estimatedFreightAmtCny
    includedItemsCount += 1
  }
  statementTotalCny = round2(statementTotalCny)

  const estimatedFreightLockedOnConfirm = state.includeEstimatedFreight && state.statementConfirmed

  let invoiceFaceNetCny = 1000000
  let orderRemainingOpenClaimCny = statementTotalCny
  let dualPathInvoiceAllocCapCny = statementTotalCny
  let prepaymentPoolRemainingCny = 0

  if (state.paymentScenario === 'unbilled_then_invoiced') {
    const orderTotal = 1000000
    const directPaid = Math.min(Math.max(0, round2(state.unbilledDirectPaidCny)), orderTotal)
    invoiceFaceNetCny = 1000000
    orderRemainingOpenClaimCny = round2(orderTotal - directPaid)
    // 无票已先收 40 万，后开发票 100 万，可核销上限自动封顶为剩余债权 60 万
    dualPathInvoiceAllocCapCny = Math.min(
      invoiceFaceNetCny,
      Math.min(invoiceFaceNetCny, orderRemainingOpenClaimCny),
    )
  } else if (state.paymentScenario === 'prepayment_offset') {
    const prepayPool = 800000
    dualPathInvoiceAllocCapCny = Math.min(prepayPool, statementTotalCny)
    const applied = Math.min(Math.max(0, round2(state.paymentAmountCny)), dualPathInvoiceAllocCapCny)
    prepaymentPoolRemainingCny = round2(prepayPool - applied)
  } else {
    dualPathInvoiceAllocCapCny = statementTotalCny
  }

  const requestedPay = Math.max(0, round2(state.paymentAmountCny))
  const actualAppliedPaymentCny = Math.min(requestedPay, dualPathInvoiceAllocCapCny)
  const paymentCapClamped = requestedPay > dualPathInvoiceAllocCapCny

  const remainingReceivableCny =
    state.paymentScenario === 'unbilled_then_invoiced'
      ? Math.max(0, round2(1000000 - Math.min(1000000, Math.max(0, state.unbilledDirectPaidCny)) - actualAppliedPaymentCny))
      : Math.max(0, round2(statementTotalCny - actualAppliedPaymentCny))

  const activeLockSources: string[] = []
  if (state.locks.statementConfirmed || state.statementConfirmed) activeLockSources.push('对账单已确认')
  if (state.locks.paymentAllocated && actualAppliedPaymentCny > 0) activeLockSources.push('收付款已核销')
  if (state.locks.verifiedProfitDeclared) activeLockSources.push('月度核实利润已封账')
  if (state.locks.specialDocConfirmed) activeLockSources.push('特殊单据已确认')
  if (state.locks.businessCostReconciled || estimatedFreightLockedOnConfirm) activeLockSources.push('业务费用已实绩对账')

  const isAnyLockActive = activeLockSources.length > 0

  let pactaActionFeedback: Topic5Result['pactaActionFeedback'] = null
  if (state.lastPactaAction === 'upload_pod') {
    pactaActionFeedback = {
      allowed: true,
      message: '允许上传：补传客户签收单附件不会改动箱数、单价或账面金额，即使财务已经全面锁账也始终放行。',
      lockCount: 0,
    }
  } else if (state.lastPactaAction) {
    const actionLabelMap: Record<Exclude<NonNullable<SandboxState['topic5']['lastPactaAction']>, 'upload_pod'>, string> = {
      edit_qty: '修改实收箱数',
      delete_order: '删除发运订单',
      edit_cost: '修改业务费用',
      delete_contract: '删除上游合同',
    }
    const label = actionLabelMap[state.lastPactaAction]
    if (isAnyLockActive) {
      pactaActionFeedback = {
        allowed: false,
        message: `已被财务锁账拦截：无法「${label}」，当前命中 ${activeLockSources.length} 项财务保护（${activeLockSources.join('、')}）。业务端只看到锁账原因，不会泄露财务金额与单号。`,
        lockCount: activeLockSources.length,
      }
    } else {
      pactaActionFeedback = {
        allowed: true,
        message: `允许修改：目前尚未触发财务锁账，「${label}」可以正常提交。`,
        lockCount: 0,
      }
    }
  }

  let headline = '当前处于未锁账状态：财务还在草稿对账阶段，业务端可以正常修改箱数、费用或删单。'
  if (pactaActionFeedback) {
    headline = pactaActionFeedback.message
  } else if (state.paymentScenario === 'unbilled_then_invoiced') {
    headline = `双路径防超收：100 万订单此前无票先收了 ${formatMoney(state.unbilledDirectPaidCny, { currency: 'CNY' })}，后来补开 100 万发票时，系统自动把可核销上限封顶在 ${formatMoney(dualPathInvoiceAllocCapCny, { currency: 'CNY' })}，绝不重复多收。`
  } else if (isAnyLockActive) {
    headline = `财务已触发 ${activeLockSources.length} 项锁账（${activeLockSources.join('、')}）：业务端不能再改箱数、删单或改费用，但随时允许补传客户签收单。`
  }

  return {
    alphaOrderAmtCny,
    betaOrderAmtCny,
    estimatedFreightAmtCny,
    statementTotalCny,
    includedItemsCount,
    estimatedFreightLockedOnConfirm,
    invoiceFaceNetCny,
    orderRemainingOpenClaimCny,
    dualPathInvoiceAllocCapCny,
    actualAppliedPaymentCny,
    paymentCapClamped,
    prepaymentPoolRemainingCny,
    remainingReceivableCny,
    activeLockSources,
    isAnyLockActive,
    pactaProjection: {
      statementStatus: state.statementConfirmed ? '已对账' : includedItemsCount > 0 ? '草稿打包' : '未对账',
      paymentStatus:
        actualAppliedPaymentCny <= 0
          ? '未收款'
          : remainingReceivableCny <= 0
            ? '已结清'
            : '部分收款',
      locked: isAnyLockActive,
    },
    pactaActionFeedback,
    headline,
  }
}

export interface MarginLayerRow {
  layer: 'L1' | 'L2' | 'L3'
  title: string
  basisNote: string
  tons: number
  revenueCny: number
  purchaseCostCny: number | null
  orderAllocatedCostCny: number
  crossMonthDeltaCny: number
  contractOnlyCostCny: number
  grossMarginCny: number | null
  grossMarginRate: number | null
  breakerReason: string | null
  foreignCurrencyCostUsd: number | null
}

export interface Topic6Result {
  layers: readonly MarginLayerRow[]
  globalSummaryCurrencyMode: 'SINGLE_CNY' | 'MIXED'
  antiDoubleCountNote: string
  headline: string
}

export function computeTopic6(
  state: SandboxState['topic6'],
  upstream?: {
    t1: Topic1Result
    t2: Topic2Result
    t3: Topic3Result
    t3AllocationScope: SandboxState['topic3']['allocationScope']
  },
): Topic6Result {
  const upstreamUnpriced = upstream ? upstream.t1.resolvedPurchaseUnitPriceCny === null : false
  const breakerReason =
    state.missingPurchaseUnitPrice || upstreamUnpriced
      ? '缺少采购单价或仓库混放池含未定价入库货：系统已暂停计算并显示 —，绝不把缺价当成 0 元虚增利润。'
      : state.purchaseUsdNoFxRate
        ? '采购用美元、销售用人民币且尚未锁定换算汇率：系统显示 —，严禁直接把美元和人民币混在一起加减。'
        : null

  const foreignUsd = state.includeForeignUsdCost ? 500 : null

  const buildLayer = (
    layer: 'L1' | 'L2' | 'L3',
    title: string,
    basisNote: string,
    tons: number,
    revenueCny: number,
    basePurchaseCostCny: number | null,
    orderAllocatedCostCny: number,
    crossMonthDeltaCny: number,
    contractOnlyCostCny: number,
  ): MarginLayerRow => {
    const purchaseCostCny = breakerReason || basePurchaseCostCny === null ? null : round2(basePurchaseCostCny)
    const grossMarginCny =
      purchaseCostCny === null
        ? null
        : round2(revenueCny - purchaseCostCny - orderAllocatedCostCny - crossMonthDeltaCny - contractOnlyCostCny)
    const grossMarginRate =
      grossMarginCny === null || revenueCny <= 0 ? null : round2((grossMarginCny / revenueCny) * 100)

    return {
      layer,
      title,
      basisNote,
      tons,
      revenueCny: round2(revenueCny),
      purchaseCostCny,
      orderAllocatedCostCny: round2(orderAllocatedCostCny),
      crossMonthDeltaCny: round2(crossMonthDeltaCny),
      contractOnlyCostCny: round2(contractOnlyCostCny),
      grossMarginCny,
      grossMarginRate,
      breakerReason,
      foreignCurrencyCostUsd: foreignUsd,
    }
  }

  const l1Tons = upstream ? upstream.t1.saleAlphaEffectiveTons : 60
  const l1SalePrice = upstream ? upstream.t1.saleAlphaEffectivePriceCny : BASE_SALE_PRICE_CNY
  const l1PurchasePrice = upstream ? upstream.t1.resolvedPurchaseUnitPriceCny : BASE_PURCHASE_PRICE_CNY
  const l1Revenue = round2(l1Tons * l1SalePrice)
  const l1Purchase = l1PurchasePrice === null ? null : round2(l1Tons * l1PurchasePrice)

  const l2Tons = upstream ? (upstream.t2.financialRowsActive ? upstream.t2.receivedTons : 0) : 25
  const l2Revenue = upstream ? upstream.t2.saleRevenueCny : 1200000
  const l2NetPurchase = upstream
    ? upstream.t2.purchaseCostCny === null
      ? null
      : round2(Math.max(0, upstream.t2.purchaseCostCny - upstream.t2.damageClaimOffsetCny))
    : 1000000

  const orderAllocApril =
    upstream && upstream.t3AllocationScope === 'order_allocated' && upstream.t3.includedInCompanyCost
      ? upstream.t3.alphaOrderAprilCostCny
      : upstream
        ? 0
        : 6097.56
  const orderAllocMayDelta =
    upstream && upstream.t3AllocationScope === 'order_allocated' && upstream.t3.includedInCompanyCost
      ? upstream.t3.alphaOrderMayDeltaCny
      : 0
  const orderAllocFullCycle =
    upstream && upstream.t3AllocationScope === 'order_allocated' && upstream.t3.includedInCompanyCost
      ? upstream.t3.alphaOrderFullCycleCostCny
      : upstream
        ? 0
        : 6097.56
  const contractOnlyExtra =
    upstream && upstream.t3AllocationScope === 'contract_only' && upstream.t3.includedInCompanyCost
      ? upstream.t3.companyEffectiveCny
      : 0
  const contractOnlyCostCny = round2(BASE_CONTRACT_ONLY_COST_CNY + contractOnlyExtra)

  const layers: MarginLayerRow[] = [
    buildLayer(
      'L1',
      '第 1 层 · 签约计划预计毛利',
      `按签约有效量 ${formatQuantity(l1Tons, { scale: 1, unit: '吨' })} 与合同约定单价估算（尚未扣减履约运费杂费）`,
      l1Tons,
      l1Revenue,
      l1Purchase,
      0,
      0,
      0,
    ),
    buildLayer(
      'L2',
      '第 2 层 · 履约动态快照毛利',
      `按本单实收 ${formatQuantity(l2Tons, { scale: 3, unit: '吨' })} 测算；单笔分摊运费与合同级杂费分开记账，绝不重复扣减`,
      l2Tons,
      l2Revenue,
      l2NetPurchase,
      orderAllocApril,
      orderAllocMayDelta,
      contractOnlyCostCny,
    ),
    buildLayer(
      'L3',
      '第 3 层 · 月度已核实利润申报',
      `按最终对账确认实绩与带凭证费用（单笔实绩运费 ${formatMoney(orderAllocFullCycle, { currency: 'CNY' })} + 合同杂费 ${formatMoney(contractOnlyCostCny, { currency: 'CNY' })}）封账核算`,
      l2Tons,
      l2Revenue,
      l2NetPurchase,
      orderAllocFullCycle,
      0,
      contractOnlyCostCny,
    ),
  ]

  const globalSummaryCurrencyMode =
    state.includeForeignUsdCost || state.purchaseUsdNoFxRate ? 'MIXED' : 'SINGLE_CNY'

  const activeLayerRow = layers.find((l) => l.layer === state.activeLayer) ?? layers[1]!
  let headline = `当前焦点「${activeLayerRow.title}」：人民币经营毛利 ${activeLayerRow.grossMarginCny === null ? MISSING_VALUE : formatMoney(activeLayerRow.grossMarginCny, { currency: 'CNY' })}（毛利率 ${activeLayerRow.grossMarginRate === null ? MISSING_VALUE : formatPercent(activeLayerRow.grossMarginRate, { scale: 2, input: 'percent' })}）。`
  if (breakerReason) {
    headline = breakerReason
  } else if (state.includeForeignUsdCost) {
    headline = `人民币经营毛利保持纯净（${activeLayerRow.grossMarginCny === null ? MISSING_VALUE : formatMoney(activeLayerRow.grossMarginCny, { currency: 'CNY' })}），500.00 USD 异币费用单独分列，绝不把人民币和美元硬加在一起。`
  } else if (state.highlightAntiDoubleCount) {
    headline = `防重复扣费生效：按订单分摊的运费（${formatMoney(orderAllocApril, { currency: 'CNY' })}）只算在单笔里，合同级杂费（${formatMoney(contractOnlyCostCny, { currency: 'CNY' })}）只算在合同汇总里，两笔严格隔离。`
  }

  return {
    layers,
    globalSummaryCurrencyMode,
    antiDoubleCountNote: `防双计说明：按订单分摊的运费（${formatMoney(orderAllocApril, { currency: 'CNY' })}）已计入单笔履约核算；合同汇总层只追加扣减「仅挂合同」的杂费（${formatMoney(contractOnlyCostCny, { currency: 'CNY' })}）和跨月费差（${formatMoney(orderAllocMayDelta, { currency: 'CNY' })}），绝不会把同一笔运费扣两次。`,
    headline,
  }
}

export interface PlanAmplifyResult {
  baseDemandTons: number
  amplifyFactor: number
  amplifiedDemandTons: number
  warehouseStockTons: number
  inTransitTons: number
  availableSupplyTons: number
  pactaProjectedOrderTons: number
  netShortfallTons: number
}

export function computePlanAmplify(
  state: SandboxState['planAmplify'],
  pactaProjectedOrderTons: number,
): PlanAmplifyResult {
  const baseDemandTons = Math.max(0, round3(state.baseDemandTons))
  const amplifyFactor = Math.max(0.5, Math.min(2, round2(state.amplifyFactor)))
  const amplifiedDemandTons = round3(baseDemandTons * amplifyFactor)
  const warehouseStockTons = Math.max(0, round3(state.warehouseStockTons))
  const inTransitTons = Math.max(0, round3(state.inTransitTons))
  const availableSupplyTons = round3(warehouseStockTons + inTransitTons)
  const projected = Math.max(0, round3(pactaProjectedOrderTons))
  const netShortfallTons = round3(Math.max(0, amplifiedDemandTons + projected - availableSupplyTons))

  return {
    baseDemandTons,
    amplifyFactor,
    amplifiedDemandTons,
    warehouseStockTons,
    inTransitTons,
    availableSupplyTons,
    pactaProjectedOrderTons: projected,
    netShortfallTons,
  }
}

export interface SandboxChainResult {
  planAmplify: PlanAmplifyResult
  topic1: Topic1Result
  topic2: Topic2Result
  topic3: Topic3Result
  topic4: Topic4Result
  topic5: Topic5Result
  topic6: Topic6Result
}

/**
 * 真正贯通 N2 计划与 ① → ② → ③ → ⑤ → ④ → ⑥ 的全链路实时推演入口。
 * 任一节点改参数，所有下游同步重算，零写死断层。
 */
export function computeSandboxChain(state: SandboxState): SandboxChainResult {
  const topic1 = computeTopic1(state.topic1)
  const topic2 = computeTopic2(state.topic2, topic1)
  const topic3 = computeTopic3(state.topic3, topic2)
  const topic5 = computeTopic5(state.topic5, {
    alphaOrderAmtCny: topic2.saleRevenueCny,
    estimatedFreightAmtCny: topic3.companyEffectiveCny,
  })
  const topic4 = computeTopic4(state.topic4, {
    alphaSettledCny: topic2.saleRevenueCny,
    paidOnInvoiceCny: topic5.actualAppliedPaymentCny,
  })
  const topic6 = computeTopic6(state.topic6, {
    t1: topic1,
    t2: topic2,
    t3: topic3,
    t3AllocationScope: state.topic3.allocationScope,
  })
  const planAmplify = computePlanAmplify(state.planAmplify, topic1.orderTons)

  return { planAmplify, topic1, topic2, topic3, topic4, topic5, topic6 }
}

const DEFAULT_STATE_JSON = JSON.stringify(createDefaultSandboxState())

export function isSandboxStateModified(state: SandboxState): boolean {
  return JSON.stringify(state) !== DEFAULT_STATE_JSON
}

/**
 * 12 节点 × 5 条复合数据流的精准避让拓扑边定义。
 * 每条边均具备专属走廊路由与 ≤8 字的按需注入微标签（默认隐藏，点亮时显）。
 */
export const WORKFLOW_EDGES: readonly LineageEdgeData[] = [
  {
    id: 'e-n1-n2',
    from: 'N1',
    to: 'N2',
    primaryStream: 'goods_quota',
    streams: ['goods_quota'],
    style: 'flow',
    route: 'straight-h',
    injectLabel: '40箱=1t 整箱折算',
  },
  {
    id: 'e-n1-n4',
    from: 'N1',
    to: 'N4',
    primaryStream: 'goods_quota',
    streams: ['goods_quota', 'docs_invoice'],
    style: 'flow',
    route: 'elbow-down-right',
    injectLabel: 'FE法人主体签约',
  },
  {
    id: 'e-n3-n4',
    from: 'N3',
    to: 'N4',
    primaryStream: 'docs_invoice',
    streams: ['docs_invoice'],
    style: 'flow',
    route: 'straight-h',
    injectLabel: '测算底价与用印',
  },
  {
    id: 'e-n2-n5',
    from: 'N2',
    to: 'N5',
    primaryStream: 'goods_quota',
    streams: ['goods_quota'],
    style: 'dashed',
    route: 'elbow-down-right',
    injectLabel: '库存船期只读投影',
  },
  {
    id: 'e-n4-n5',
    from: 'N4',
    to: 'N5',
    primaryStream: 'goods_quota',
    streams: ['goods_quota', 'margin'],
    style: 'thick',
    route: 'straight-h',
    injectLabel: '超额顺延增量约',
  },
  {
    id: 'e-n5-n6',
    from: 'N5',
    to: 'N6',
    primaryStream: 'goods_quota',
    streams: ['goods_quota', 'margin'],
    style: 'thick',
    route: 'straight-v',
    injectLabel: '配货扣额下推排车',
  },
  {
    id: 'e-n6-n7',
    from: 'N6',
    to: 'N7',
    primaryStream: 'goods_quota',
    streams: ['goods_quota', 'margin'],
    style: 'thick',
    route: 'straight-h',
    injectLabel: '好货退/途损锁采',
  },
  {
    id: 'e-n6-n9',
    from: 'N6',
    to: 'N9',
    primaryStream: 'docs_invoice',
    streams: ['docs_invoice'],
    style: 'flow',
    route: 'corridor-up-right',
    injectLabel: '按单关联交票',
  },
  {
    id: 'e-n7-n8',
    from: 'N7',
    to: 'N8',
    primaryStream: 'cost_alloc',
    streams: ['cost_alloc', 'margin'],
    style: 'flow',
    route: 'corridor-left-bypass-up',
    injectLabel: '注入实收吨位权重',
  },
  {
    id: 'e-n9-n10',
    from: 'N9',
    to: 'N10',
    primaryStream: 'docs_invoice',
    streams: ['docs_invoice'],
    style: 'dashed',
    route: 'corridor-right-bypass-down',
    injectLabel: '推8项票头·原件私有',
  },
  {
    id: 'e-n7-n10',
    from: 'N7',
    to: 'N10',
    primaryStream: 'settlement_lock',
    streams: ['settlement_lock', 'docs_invoice', 'margin'],
    style: 'flow',
    route: 'straight-v',
    laneOffset: -12,
    injectLabel: '实收额建未票池',
  },
  {
    id: 'e-n8-n11',
    from: 'N8',
    to: 'N11',
    primaryStream: 'cost_alloc',
    streams: ['cost_alloc', 'settlement_lock', 'margin'],
    style: 'flow',
    route: 'elbow-right-drop-top',
    injectLabel: '整分分摊进对账',
  },
  {
    id: 'e-n10-n11',
    from: 'N10',
    to: 'N11',
    primaryStream: 'docs_invoice',
    streams: ['docs_invoice', 'settlement_lock'],
    style: 'flow',
    route: 'step-right-up',
    injectLabel: '未票权重拆挂入账',
  },
  {
    id: 'e-n10-n12',
    from: 'N10',
    to: 'N12',
    primaryStream: 'margin',
    streams: ['margin'],
    style: 'dashed',
    route: 'step-right-down',
    injectLabel: '含税票据与税负',
  },
  {
    id: 'e-n11-n12',
    from: 'N11',
    to: 'N12',
    primaryStream: 'margin',
    streams: ['margin'],
    style: 'thick',
    route: 'straight-v',
    injectLabel: 'L1→L2→L3分币毛利',
  },
  // 反向财务锁与零金额微状态回写总线（走泳道 C-D 走廊与 Col2 空白通道，零穿卡）
  {
    id: 'e-lock-n7',
    from: 'N11',
    to: 'N7',
    primaryStream: 'settlement_lock',
    streams: ['settlement_lock'],
    style: 'lock',
    route: 'reverse-lock-bus',
    reverseArrow: true,
    laneOffset: 14,
    injectLabel: '5类锁拦改·放行补POD',
  },
  {
    id: 'e-lock-n6',
    from: 'N11',
    to: 'N6',
    primaryStream: 'settlement_lock',
    streams: ['settlement_lock'],
    style: 'lock',
    route: 'reverse-lock-bus',
    reverseArrow: true,
    injectLabel: '回写零金额票款状态',
  },
  {
    id: 'e-lock-n4',
    from: 'N11',
    to: 'N4',
    primaryStream: 'settlement_lock',
    streams: ['settlement_lock'],
    style: 'lock',
    route: 'reverse-lock-bus',
    reverseArrow: true,
    injectLabel: '锁死上游合同删改',
  },
  {
    id: 'e-lock-n8',
    from: 'N11',
    to: 'N8',
    primaryStream: 'settlement_lock',
    streams: ['settlement_lock'],
    style: 'lock',
    route: 'reverse-lock-up-right',
    reverseArrow: true,
    injectLabel: '实绩对账锁费改',
  },
] as const

export interface ReachableSubgraph {
  nodeIds: Set<FlowNodeId>
  edgeIds: Set<string>
  directUpstream: FlowNodeId[]
  directDownstream: FlowNodeId[]
}

/**
 * 顺逆向 BFS 可达子图追踪：悬停或选中任一节点时点亮完整上下游关联路径。
 */
export function computeReachableSubgraph(
  focusNodeId: FlowNodeId | null,
  edges: readonly LineageEdgeData[] = WORKFLOW_EDGES,
): ReachableSubgraph {
  const nodeIds = new Set<FlowNodeId>()
  const edgeIds = new Set<string>()
  const directUpstream: FlowNodeId[] = []
  const directDownstream: FlowNodeId[] = []

  if (!focusNodeId) {
    return { nodeIds, edgeIds, directUpstream, directDownstream }
  }

  nodeIds.add(focusNodeId)

  for (const edge of edges) {
    if (edge.to === focusNodeId && !directUpstream.includes(edge.from)) {
      directUpstream.push(edge.from)
    }
    if (edge.from === focusNodeId && !directDownstream.includes(edge.to)) {
      directDownstream.push(edge.to)
    }
  }

  // Forward BFS (downstream)
  const forwardQueue: FlowNodeId[] = [focusNodeId]
  const forwardVisited = new Set<FlowNodeId>([focusNodeId])
  while (forwardQueue.length > 0) {
    const curr = forwardQueue.shift()!
    for (const edge of edges) {
      if (edge.from !== curr) continue
      // 避免顺向走反向锁进入无限环；仅当焦点本身是 N11 或直接连接时点亮锁线
      if (edge.style === 'lock' && curr !== focusNodeId) continue
      edgeIds.add(edge.id)
      nodeIds.add(edge.to)
      if (!forwardVisited.has(edge.to)) {
        forwardVisited.add(edge.to)
        forwardQueue.push(edge.to)
      }
    }
  }

  // Backward BFS (upstream)
  const backwardQueue: FlowNodeId[] = [focusNodeId]
  const backwardVisited = new Set<FlowNodeId>([focusNodeId])
  while (backwardQueue.length > 0) {
    const curr = backwardQueue.shift()!
    for (const edge of edges) {
      if (edge.to !== curr) continue
      if (edge.style === 'lock' && curr !== focusNodeId) continue
      edgeIds.add(edge.id)
      nodeIds.add(edge.from)
      if (!backwardVisited.has(edge.from)) {
        backwardVisited.add(edge.from)
        backwardQueue.push(edge.from)
      }
    }
  }

  return { nodeIds, edgeIds, directUpstream, directDownstream }
}

function compactWan(amount: number): string {
  if (Math.abs(amount) >= 10000) {
    const wan = round2(amount / 10000)
    return `${wan}万`
  }
  return formatMoney(amount, { currency: 'CNY' })
}

export function buildWorkflowNodes(
  state: SandboxState,
  precomputed?: SandboxChainResult,
  baselinePrecomputed?: SandboxChainResult,
): readonly WorkflowNodeData[] {
  const chain = precomputed ?? computeSandboxChain(state)
  const base = baselinePrecomputed ?? computeSandboxChain(createDefaultSandboxState())
  const { planAmplify: pa, topic1: t1, topic2: t2, topic3: t3, topic4: t4, topic5: t5, topic6: t6 } = chain
  const l2 = t6.layers[1]!
  const baseL2 = base.topic6.layers[1]!

  const supplyShortLabel =
    t1.supplyMode === 'direct'
      ? '直发'
      : t1.supplyMode === 'inventory_cost_trace'
        ? '备库'
        : t1.mwacUnitCostCny === null
          ? '混放—'
          : '混放均价'

  const l2MarginCompact =
    l2.grossMarginCny === null
      ? `L2 毛利 ${MISSING_VALUE}`
      : t6.globalSummaryCurrencyMode === 'MIXED'
        ? `L2 ${formatMoney(l2.grossMarginCny, { currency: 'CNY', scale: 0 })} + 500 USD`
        : `L2 ${formatMoney(l2.grossMarginCny, { currency: 'CNY' })}`

  // Delta tags relative to baseline (compact, only when changed)
  const n2Delta =
    pa.netShortfallTons !== base.planAmplify.netShortfallTons
      ? `Δ${pa.netShortfallTons - base.planAmplify.netShortfallTons > 0 ? '+' : ''}${round3(pa.netShortfallTons - base.planAmplify.netShortfallTons)}t`
      : undefined
  const n4Delta =
    t1.directOrderBlockedReason
      ? '已拦截'
      : t1.purchaseRemainingTons !== base.topic1.purchaseRemainingTons
        ? `Δ${round3(t1.purchaseRemainingTons - base.topic1.purchaseRemainingTons)}t`
        : t1.saleAlphaEffectivePriceCny !== base.topic1.saleAlphaEffectivePriceCny
          ? '调价'
          : undefined
  const n5Delta =
    t1.mwacUnitCostCny === null
      ? '缺价—'
      : t1.splitPreview.spilledToAddendumCartons > 0
        ? `顺延+${t1.splitPreview.spilledToAddendumCartons}箱`
        : t1.orderCartons !== base.topic1.orderCartons
          ? `Δ${t1.orderCartons - base.topic1.orderCartons > 0 ? '+' : ''}${t1.orderCartons - base.topic1.orderCartons}箱`
          : undefined
  const n7Delta =
    !t2.financialRowsActive
      ? '已撤单'
      : t2.shortageCartons > 0
        ? `少收${t2.shortageCartons}箱`
        : t2.receivedCartons !== base.topic2.receivedCartons
          ? `Δ${t2.receivedCartons - base.topic2.receivedCartons > 0 ? '+' : ''}${t2.receivedCartons - base.topic2.receivedCartons}箱`
          : undefined
  const n8Delta =
    t3.alphaOrderFullCycleCostCny !== base.topic3.alphaOrderFullCycleCostCny
      ? `Δ${t3.alphaOrderFullCycleCostCny - base.topic3.alphaOrderFullCycleCostCny > 0 ? '+' : ''}${round2(t3.alphaOrderFullCycleCostCny - base.topic3.alphaOrderFullCycleCostCny)}`
      : state.topic3.equalThreeWayTest
        ? '1分尾差'
        : undefined
  const n10Delta =
    t4.redInvoiceBlockedReason
      ? '拦截红冲'
      : state.topic4.invoiceVoided
        ? '已作废'
        : t4.effectiveNetInvoiceCny !== base.topic4.effectiveNetInvoiceCny
          ? `Δ${compactWan(t4.effectiveNetInvoiceCny - base.topic4.effectiveNetInvoiceCny)}`
          : undefined
  const n11Delta =
    t5.isAnyLockActive
      ? `${t5.activeLockSources.length}锁生效`
      : t5.actualAppliedPaymentCny !== base.topic5.actualAppliedPaymentCny
        ? `核销${compactWan(t5.actualAppliedPaymentCny)}`
        : undefined
  const n12Delta =
    l2.grossMarginCny === null
      ? '保护—'
      : baseL2.grossMarginCny !== null && l2.grossMarginCny !== baseL2.grossMarginCny
        ? `Δ${l2.grossMarginCny - baseL2.grossMarginCny > 0 ? '+' : ''}${round2(l2.grossMarginCny - baseL2.grossMarginCny)}`
        : t6.globalSummaryCurrencyMode === 'MIXED'
          ? '异币分列'
          : undefined

  return [
    {
      id: 'N1',
      col: 1,
      lane: 'laneA',
      slot: 'single',
      appBadge: 'Folio',
      appKey: 'folio',
      title: '主体规格与仓点',
      hasFormula: false,
      liveValue: '40箱/t · 仓点隔离',
      streams: ['goods_quota', 'docs_invoice'],
      allPerspective: {
        visibleItems: [
          'FE 法人主体签约开票与角色细分',
          '产品净重 25kg/箱（40箱=1t）全站复用',
          '企业印章与个人签名一站托管授权',
        ],
        maskedItems: [
          'FG 集团仅管理归总，禁直接签约开票',
          '物理库存仓与客户收货地点严格隔离',
          '已出单据冻结主体名称快照，改名不倒流',
        ],
      },
      perspectives: {
        sales: {
          state: 'readonly',
          valueText: 'Pacta查目录 · 个人签名',
          visibleItems: ['Pacta 内查阅授权往来目录', '调用本人签名与授权企业印章', '按 40箱=1t 引用商品规格'],
          maskedItems: ['无 Folio 独立编辑权（只读引用）', '禁跨集团查看未授权客户档案', '库存仓与收货地点不可混选'],
        },
        supply: {
          state: 'readonly',
          valueText: '库存仓 ≠ 客户收货点',
          visibleItems: ['查阅物理库存仓清单与商品净重', '核对供应商细分（货品/物流/仓储）'],
          maskedItems: ['禁止把客户收货点当物理库存仓', '不可直接删改已引用主档'],
        },
        logistics: {
          state: 'readonly',
          valueText: '仓点地址 · 授权签章',
          visibleItems: ['引用发货仓与客户收货地址', '制单调用已授权企业印章/签名'],
          maskedItems: ['无主档编辑与主体税号维护权', '无任何价格或财务字段'],
        },
        finance: {
          state: 'readonly',
          valueText: 'FE法人签约 · FG禁开票',
          visibleItems: ['核对 FE 法人税号与开票资质', '区分 FG 归总层与 FE 法律结算层'],
          maskedItems: ['FG 集团不可作为对账/开票主体', '历史改名不影响已冻结单据'],
        },
      },
      actions: [
        {
          label: 'Folio 往来集团',
          app: 'folio',
          href: '/trada/folio/?view=groups',
          fallbackPactaHref: '/trada/pacta/?view=folio-groups',
          fallbackPactaLabel: 'Pacta 往来集团',
          fallbackRicherHref: '/trada/richer/?view=folioGroups',
          fallbackRicherLabel: 'Richer 往来集团',
        },
        {
          label: 'Folio 往来主体',
          app: 'folio',
          href: '/trada/folio/?view=entities',
          fallbackPactaHref: '/trada/pacta/?view=folio-counterparties',
          fallbackPactaLabel: 'Pacta 往来主体',
          fallbackRicherHref: '/trada/richer/?view=folioCounterparties',
          fallbackRicherLabel: 'Richer 往来主体',
        },
        {
          label: 'Folio 产品与仓点',
          app: 'folio',
          href: '/trada/folio/?view=products',
          fallbackPactaHref: '/trada/pacta/?view=folio-products',
          fallbackPactaLabel: 'Pacta 产品目录',
        },
      ],
    },
    {
      id: 'N2',
      col: 2,
      lane: 'laneA',
      slot: 'single',
      appBadge: 'Stoka',
      appKey: 'stoka',
      title: '计划放大与船期',
      hasFormula: true,
      liveValue: `补采缺口 ${pa.netShortfallTons}t`,
      deltaTag: n2Delta,
      deltaTone: pa.netShortfallTons > base.planAmplify.netShortfallTons ? 'warning' : 'ok',
      streams: ['goods_quota'],
      allPerspective: {
        visibleItems: [
          '库存、周度船期在途与客户计划矩阵',
          '自动叠入 Pacta 客户订单只读投影',
          '按 (仓, 产品) 去重汇总物理吨数',
        ],
        maskedItems: [
          'Stoka 库存表物理无单价列',
          '客户订单仅只读投影，禁 Stoka 写入',
          '库存估值归 Richer MWAC/备库层',
        ],
      },
      perspectives: {
        sales: {
          state: 'masked',
          valueText: 'Stoka计划默认隔离',
          visibleItems: ['在 Pacta 提报客户需求与合同履约'],
          maskedItems: ['Stoka 全局库存与船期矩阵默认隔离', '不可见全司采购船期与备库池'],
        },
        supply: {
          state: 'operate',
          valueText: `物理 ${pa.availableSupplyTons}t · 无单价列`,
          visibleItems: ['维护库存、周度船期与放大系数', '实时查看 Pacta 订单只读投影', '计算净补采缺口（物理吨数）'],
          maskedItems: ['表内物理无单价列，不涉金额估值', '不可在 Stoka 改写 Pacta 订单'],
        },
        logistics: {
          state: 'masked',
          valueText: '计划矩阵隔离',
          visibleItems: ['按 Pacta 已下达排车指令提货'],
          maskedItems: ['无 Stoka 计划与船期矩阵访问权'],
        },
        finance: {
          state: 'readonly',
          valueText: '物理吨数 · 估值归Richer',
          visibleItems: ['读取 (仓, 产品) 去重物理吨数', '衔接 Richer 移动加权均价计算'],
          maskedItems: ['Stoka 仅存物理量，不存会计单价'],
        },
      },
      actions: [{ label: 'Stoka 计划矩阵', app: 'stoka', href: '/trada/stoka/' }],
    },
    {
      id: 'N3',
      col: 1,
      lane: 'laneB',
      slot: 'single',
      appBadge: 'Calc · Seal',
      appKey: 'calculator',
      title: '报价测算与用印',
      hasFormula: false,
      liveValue: '签前测算 · 审批盖章',
      streams: ['docs_invoice'],
      allPerspective: {
        visibleItems: [
          'Calculator 签约前试算报价与预估毛利',
          'Seal 飞书审批盖章、骑缝章与归档检索',
        ],
        maskedItems: [
          '测算结果属草稿试算，不自动入账',
          '正式用印受广荟单飞书审批流约束',
        ],
      },
      perspectives: {
        sales: {
          state: 'operate',
          valueText: '签前报价测算 · 发起用印',
          visibleItems: ['在 Calculator 试算含税报价与运杂', '在 Seal 发起飞书用印审批并盖章'],
          maskedItems: ['试算表不直接改写正式合同与账本', '印章授权受 Folio 托管控制'],
        },
        supply: {
          state: 'masked',
          valueText: '报价与用印隔离',
          visibleItems: ['合同生效后承接配货与排车'],
          maskedItems: ['报价毛利测算与用印审批默认隔离'],
        },
        logistics: {
          state: 'masked',
          valueText: '报价测算隔离',
          visibleItems: ['制单盖章走 FormDesk/Pacta 授权'],
          maskedItems: ['不可见报价底价与利润测算'],
        },
        finance: {
          state: 'readonly',
          valueText: '归档合同用印留痕',
          visibleItems: ['查阅已盖章归档件核对条款'],
          maskedItems: ['签前报价测算不作为会计确认依据'],
        },
      },
      actions: [
        { label: 'Calculator 盈利测算', app: 'calculator', href: '/trada/calculator/' },
        { label: 'Seal 用印审批', app: 'seal', href: '/trada/seal/' },
      ],
    },
    {
      id: 'N4',
      col: 2,
      lane: 'laneB',
      slot: 'single',
      appBadge: 'Folio · Pacta',
      appKey: 'pacta',
      title: '购销合同与补充',
      hasFormula: true,
      liveValue: `采剩 ${t1.purchaseRemainingTons}t · 销 ${t1.saleAlphaEffectiveTons}t`,
      deltaTag: n4Delta,
      deltaTone: t1.directOrderBlockedReason ? 'danger' : 'warning',
      locked: t5.isAnyLockActive,
      lockReason: t5.activeLockSources[0],
      streams: ['goods_quota', 'settlement_lock', 'margin'],
      allPerspective: {
        visibleItems: [
          '框架总约拆子合同；增量追加 vs 调价修订',
          '调价协议自动排除框架池防重复算量',
          '合同原件归档 Folio，履约管理在 Pacta',
        ],
        maskedItems: [
          '框架总约与调价协议严禁直接挂单发货',
          '财务锁账后拦截上游合同删除与条款改写',
          '日常合同管理台对业务员零金额脱敏',
        ],
      },
      perspectives: {
        sales: {
          state: 'operate',
          valueText: '录合同 · 日常台零金额',
          visibleItems: ['合同录入提交商业条款', '日常合同台跟踪执行进度与剩余吨数', '按集团/汇报树范围查看本组归组'],
          maskedItems: ['录入进日常合同管理即零单价/零总额', '框架总约禁直提，锁账后禁删合同', '跨未授权客户集团数据隔离'],
        },
        supply: {
          state: 'readonly',
          valueText: `采剩${t1.purchaseRemainingTons}t · 零金额`,
          visibleItems: ['查阅采购与销售合同可执行余量', '区分增量补充与调价协议'],
          maskedItems: ['不展示合同含税单价与总金额', '不可修改商业价格条款'],
        },
        logistics: {
          state: 'masked',
          valueText: '合同价税隔离',
          visibleItems: ['仅按已下达订单编号制单'],
          maskedItems: ['全部合同价税、补充条款与归组隔离'],
        },
        finance: {
          state: 'readonly',
          valueText: `冻结条款 · ${t1.saleAlphaEffectivePriceCny / 1000}k/t`,
          visibleItems: ['读取全部含税单价、币种与补充修订', '核验历史锁账批次价格冻结不回溯'],
          maskedItems: ['合同录入与归组操作归 Pacta 业务侧'],
        },
      },
      actions: [
        { label: 'Pacta 合同管理', app: 'pacta', href: '/trada/pacta/?view=contracts' },
        {
          label: 'Folio 合同档案',
          app: 'folio',
          href: '/trada/folio/?view=contracts',
          fallbackRicherHref: '/trada/richer/?view=folioContracts',
          fallbackRicherLabel: 'Richer 合同档案',
        },
      ],
    },
    {
      id: 'N5',
      col: 3,
      lane: 'laneB',
      slot: 'single',
      appBadge: 'Pacta',
      appKey: 'pacta',
      title: '一采多销配货',
      hasFormula: true,
      liveValue: `${supplyShortLabel} ${t1.orderCartons}箱(${t1.orderTons}t)`,
      deltaTag: n5Delta,
      deltaTone: t1.mwacUnitCostCny === null ? 'danger' : t1.splitPreview.spilledToAddendumCartons > 0 ? 'warning' : 'ok',
      streams: ['goods_quota', 'margin'],
      allPerspective: {
        visibleItems: [
          '整箱向下取整扣单，超额自动顺延增量约',
          '直发扣采额 / 备库不重复扣采额',
          '混放池 MWAC 按冷库移动加权算成本',
        ],
        maskedItems: [
          '混放池含未定价入库时成本熔断显 —',
          '一采多销顺查下游按授权客户集团剪枝',
        ],
      },
      perspectives: {
        sales: {
          state: 'readonly',
          valueText: `零金额配货 · ${t1.orderCartons}箱`,
          visibleItems: ['查看本集团销售配货余量与顺延提示', '核对整箱换算（40箱=1t）'],
          maskedItems: ['配货视图零采购价、零 MWAC 成本', '同采购单下他组客户配货自动剪枝'],
        },
        supply: {
          state: 'operate',
          valueText: `${supplyShortLabel} ${t1.orderCartons}箱 · 零金额`,
          visibleItems: ['统筹一采多销配货与直发/备库切换', '触发超额顺延增量补充协议'],
          maskedItems: ['配货台不暴露采购单价与毛利', '混放未定价仅提示需财务补价'],
        },
        logistics: {
          state: 'masked',
          valueText: '配货额度隔离',
          visibleItems: ['等待配货落单后进入排车制单'],
          maskedItems: ['采购余量、备库溯源与跨合同顺延隔离'],
        },
        finance: {
          state: 'readonly',
          valueText: t1.resolvedPurchaseUnitPriceCny === null ? `成本熔断 ${MISSING_VALUE}` : `溯源 ${t1.resolvedPurchaseUnitPriceCny / 1000}k/t`,
          visibleItems: ['按直发/备库/混放 MWAC 溯源单位成本', '缺价熔断显 — 绝不补 0 虚增毛利'],
          maskedItems: ['配货调度操作归供应链/业务侧'],
        },
      },
      actions: [
        { label: 'Pacta 合同配货', app: 'pacta', href: '/trada/pacta/?view=contracts' },
        { label: 'Richer 配货毛利', app: 'richer', href: '/trada/richer/?view=allocationMatrix' },
      ],
    },
    {
      id: 'N6',
      col: 3,
      lane: 'laneC',
      slot: 'single',
      appBadge: 'Pacta · FormDesk',
      appKey: 'pacta',
      title: '排车同源制单',
      hasFormula: false,
      liveValue: t2.pdfGenerated ? '双单冻结 · 证件隐 /' : '待排车出单',
      locked: t5.isAnyLockActive,
      lockReason: t5.activeLockSources[0],
      streams: ['goods_quota', 'docs_invoice', 'settlement_lock', 'margin'],
      allPerspective: {
        visibleItems: [
          '同源出具提货委托书与送货单 PDF',
          '出单即冻结购方名称与执行单价快照',
          '接收财务回写的零金额票款微状态',
        ],
        maskedItems: [
          '送货单面向客户自动隐去司机证件为 /',
          '回收站恢复撤单不自动复活财务账目',
          '财务锁账后拦截删单，保留补传 POD',
        ],
      },
      perspectives: {
        sales: {
          state: 'operate',
          valueText: `建单排车 · ${t5.pactaProjection.statementStatus}`,
          visibleItems: ['发起排车建单并查看零金额票款微状态', '查看锁账原因提示（无金额单号）'],
          maskedItems: ['履约响应严禁出现单价/总额/毛利', '跨未授权客户集团的同车下游单剪枝'],
        },
        supply: {
          state: 'operate',
          valueText: '排车调度 · 同源制单',
          visibleItems: ['安排拼车批次与出库仓调度', '接收财务锁账提示防止误删批次'],
          maskedItems: ['零金额视图，不展示货款金额'],
        },
        logistics: {
          state: 'operate',
          valueText: '提货验证件 · 送货隐 /',
          visibleItems: ['提货委托书含司机证件核验', '送货单自动脱敏司机证件为 /', 'FormDesk 排版叠章导出 A4 PDF'],
          maskedItems: ['全链路零合同单价与金额', '锁账后不可删改已发运批次'],
        },
        finance: {
          state: 'readonly',
          valueText: `快照冻结 · ${t2.dispatchedCartons}箱`,
          visibleItems: ['读取冻结主体与执行单价快照', '撤单/回收站停用标记防误入账'],
          maskedItems: ['排车与 PDF 制单归 Pacta / FormDesk'],
        },
      },
      actions: [
        { label: 'Pacta 制单台', app: 'pacta', href: '/trada/pacta/?view=draft' },
        { label: 'FormDesk 制单', app: 'formdesk', href: '/trada/formdesk/' },
      ],
    },
    {
      id: 'N7',
      col: 4,
      lane: 'laneC',
      slot: 'single',
      appBadge: 'Pacta',
      appKey: 'pacta',
      title: '实收与少收处置',
      hasFormula: true,
      liveValue: !t2.financialRowsActive
        ? '已撤单停用'
        : t2.shortageCartons > 0
          ? `实收${t2.receivedCartons}箱·少${t2.shortageCartons}`
          : `实收 ${t2.receivedCartons}箱(${t2.receivedTons}t)`,
      deltaTag: n7Delta,
      deltaTone: !t2.financialRowsActive || t2.shortageCartons > 0 ? 'warning' : 'ok',
      locked: t5.isAnyLockActive,
      lockReason: t5.activeLockSources[0],
      streams: ['goods_quota', 'cost_alloc', 'settlement_lock', 'margin'],
      allPerspective: {
        visibleItems: [
          '好货退回同步退还采销售额度',
          '在途破损锁死采购实提额，赔付冲减损失',
          '实收吨位实时注入同车运费分摊权重',
        ],
        maskedItems: [
          '财务锁账拦改箱数与删单，唯独补 POD 放行',
          '作废撤单同步停用财务应收应付行',
        ],
      },
      perspectives: {
        sales: {
          state: 'operate',
          valueText: `实收${t2.receivedCartons}箱 · 零金额`,
          visibleItems: ['登记客户实收与少收归因处置', '锁账后随时补传签收单 POD', '接收零金额对账/开票微状态'],
          maskedItems: ['不显示结算营收、货损金额与毛利', '财务锁账后拦截修改箱数或删单'],
        },
        supply: {
          state: 'operate',
          valueText: `实收${t2.receivedCartons}箱 · 看锁态`,
          visibleItems: ['跟进少收退补货与在途货损处理', '查看财务锁账状态'],
          maskedItems: ['不展示采购货款与货损赔付金额'],
        },
        logistics: {
          state: 'operate',
          valueText: t5.isAnyLockActive ? '锁后放行补传POD' : `实收${t2.receivedCartons}箱 · 补POD`,
          visibleItems: ['登记签收实收箱数与差异凭证', '财务锁账后补传签收单 POD 绿灯放行'],
          maskedItems: ['全部价税金额零可见', '锁账后禁止改动已确认实收箱数'],
        },
        finance: {
          state: 'readonly',
          valueText: `营收${compactWan(t2.saleRevenueCny)} · 净损${t2.unrecoveredDamageLossCny === null ? MISSING_VALUE : compactWan(t2.unrecoveredDamageLossCny)}`,
          visibleItems: ['按实收吨位确认含税应收营收', '途损按实提锁采购成本并抵扣理赔'],
          maskedItems: ['实收录入与 POD 上传归 Pacta 业务侧'],
        },
      },
      actions: [{ label: 'Pacta 订单管理', app: 'pacta', href: '/trada/pacta/?view=orders' }],
    },
    {
      id: 'N8',
      col: 4,
      lane: 'laneB',
      slot: 'top',
      appBadge: 'Pacta',
      appKey: 'pacta',
      title: '统一业务费用',
      hasFormula: true,
      liveValue: `本单摊 ${formatMoney(t3.alphaOrderFullCycleCostCny, { currency: 'CNY' })}`,
      deltaTag: n8Delta,
      deltaTone: t3.totalMayCrossMonthDeltaCny !== 0 ? 'warning' : 'ok',
      locked: state.topic5.locks.businessCostReconciled || t5.estimatedFreightLockedOnConfirm,
      lockReason: '业务费用已实绩对账',
      streams: ['cost_alloc', 'settlement_lock', 'margin'],
      allPerspective: {
        visibleItems: [
          '同车先切表外拼车，再按实收吨位整分分摊',
          '1 分尾差按 Hamilton 最大余数稳定归属',
          '上月锁账后跨月实绩只补记差额不倒流',
        ],
        maskedItems: [
          '跨集团拼车整车总额对业务员遮罩显 — 禁改',
          '按订单分摊与仅挂合同费用严格隔离防双计',
          '客户/供应商承担不计入我方经营成本',
        ],
      },
      perspectives: {
        sales: {
          state: 'operate',
          valueText: `本集团费 · 拼车总额 ${MISSING_VALUE}`,
          visibleItems: ['登记本集团业务费用 BC-xxxxxx', '选择按订单分摊或仅挂合同'],
          maskedItems: ['跨集团拼车整车总额强制遮罩显 — 且禁改', '实绩对账锁账后不可改写费用'],
        },
        supply: {
          state: 'readonly',
          valueText: `${t3.costTypeLabel} · ${state.topic3.allocationScope === 'order_allocated' ? '按单摊' : '挂合同'}`,
          visibleItems: ['查看同车实收吨位权重与承担方', '核对表外拼车切分吨数'],
          maskedItems: ['无财务实绩对账解锁权'],
        },
        logistics: {
          state: 'masked',
          valueText: '费用总额隔离',
          visibleItems: ['提供运输单据与签收吨位凭证'],
          maskedItems: ['运费单价、整车总额与分摊金额全隔离'],
        },
        finance: {
          state: 'readonly',
          valueText: `本司${formatMoney(t3.companyEffectiveCny, { currency: 'CNY', scale: 0 })} · 差${t3.totalMayCrossMonthDeltaCny}`,
          visibleItems: ['核对整车切分、整分分摊与跨月追平分录', '确认费用实绩后反向锁定 Pacta 改费'],
          maskedItems: ['预估费用原始录入在 Pacta 业务端'],
        },
      },
      actions: [
        { label: 'Pacta 业务费用', app: 'pacta', href: '/trada/pacta/?view=costs' },
        { label: 'Richer 履约核算', app: 'richer', href: '/trada/richer/?view=fulfillmentCosting' },
      ],
    },
    {
      id: 'N9',
      col: 4,
      lane: 'laneB',
      slot: 'bottom',
      appBadge: 'Pacta',
      appKey: 'pacta',
      title: '业务按单交票',
      hasFormula: false,
      liveValue: `8票头 · ${t4.pactaZeroAmountStatus.alphaInvoiceStatus}`,
      streams: ['docs_invoice'],
      allPerspective: {
        visibleItems: [
          '仅识别 8 项票头（代码/号码/日期/购销税号）',
          '实时推送财务待核验队列并回显进度状态',
          '退回仅传标准原因码，方便业务即时重传',
        ],
        maskedItems: [
          '物理零金额视图（无税额/无含税额/无单价）',
          '发票原件严格提交人本人私有（主管不可见）',
        ],
      },
      perspectives: {
        sales: {
          state: 'operate',
          valueText: '8票头 · 原件仅本人可见',
          visibleItems: ['按单提交 PI-xxxxxx 并核对 8 项票头', '查看未开票/部分/已开票状态与标准退回码'],
          maskedItems: ['🔒 原件仅提交人本人可见，直属主管亦不可见', '页面与退回原因严禁出现任何金额'],
        },
        supply: {
          state: 'masked',
          valueText: '他人交票原件不可见',
          visibleItems: ['仅在订单侧看零金额开票微状态'],
          maskedItems: ['不可查看他人提交的 PI 原件与票号'],
        },
        logistics: {
          state: 'masked',
          valueText: '交票原件隔离',
          visibleItems: ['提供签收单据作为财务核票依据'],
          maskedItems: ['无交票列表与发票原件访问权'],
        },
        finance: {
          state: 'readonly',
          valueText: state.topic4.financeAction === 'returned' ? '已按标准码退回' : '已入待核验队列',
          visibleItems: ['接收业务交票原件与关联订单进入核验台', '按标准原因码退回不泄露金额'],
          maskedItems: ['交票发起与重传操作归 Pacta 提交人本人'],
        },
      },
      actions: [{ label: 'Pacta 发票提交', app: 'pacta', href: '/trada/pacta/?view=invoices' }],
      workspaceNote: '仅展示提交人本人记录，主管亦不可见下属原件。',
    },
    {
      id: 'N10',
      col: 4,
      lane: 'laneD',
      slot: 'single',
      appBadge: 'Richer',
      appKey: 'richer',
      title: '蓝红票拆挂',
      hasFormula: true,
      liveValue: state.topic4.invoiceVoided
        ? '发票已作废回退'
        : `净票 ${compactWan(t4.effectiveNetInvoiceCny)} · 权重拆挂`,
      deltaTag: n10Delta,
      deltaTone: t4.redInvoiceBlockedReason ? 'danger' : 'warning',
      streams: ['docs_invoice', 'settlement_lock', 'margin'],
      allPerspective: {
        visibleItems: [
          '价税分离（含税/未税/税额）完整入账',
          '支持 M:N 按未票余额权重拆挂到多笔订单',
          '发票作废全额回退各订单未票余额',
        ],
        maskedItems: [
          '红冲护底：净票额不得低于已核销收款额',
          '完整含税账本仅财务与授权管理层可见',
        ],
      },
      perspectives: {
        sales: {
          state: 'masked',
          valueText: '财务账本 · 零单价毛利',
          visibleItems: ['仅在 Pacta 接收回写的零金额开票进度'],
          maskedItems: ['🔒 财务账本隔离 · 零单价/零税额/零毛利', '不可进入 Richer 发票拆挂与红冲台'],
        },
        supply: {
          state: 'masked',
          valueText: '含税发票账本隔离',
          visibleItems: ['仅看履约数量，不涉发票账本'],
          maskedItems: ['无 Richer 含税发票访问权限'],
        },
        logistics: {
          state: 'masked',
          valueText: '零金额隔离',
          visibleItems: ['无财务票据查看需求'],
          maskedItems: ['财务泳道全量隔离'],
        },
        finance: {
          state: 'operate',
          valueText: `净票${compactWan(t4.effectiveNetInvoiceCny)} · 税${compactWan(t4.invoiceTaxCny)}`,
          visibleItems: ['核验原件并执行 M:N 未票权重拆挂', '红冲校验已收款底线防收款倒挂', '作废自动释放订单未票余额'],
          maskedItems: ['红冲低于已收款额会被系统强制拦截'],
        },
      },
      actions: [{ label: 'Richer 发票管理', app: 'richer', href: '/trada/richer/?view=finance&subview=invoices' }],
    },
    {
      id: 'N11',
      col: 5,
      lane: 'laneD',
      slot: 'top',
      appBadge: 'Richer',
      appKey: 'richer',
      title: '打包对账与核销',
      hasFormula: true,
      liveValue: `${compactWan(t5.statementTotalCny)} · ${t5.isAnyLockActive ? `${t5.activeLockSources.length}锁生效` : '未锁'}`,
      deltaTag: n11Delta,
      deltaTone: t5.isAnyLockActive ? 'warning' : 'ok',
      locked: t5.isAnyLockActive,
      lockReason: t5.activeLockSources[0],
      streams: ['settlement_lock', 'cost_alloc', 'margin'],
      allPerspective: {
        visibleItems: [
          '同法人主体、同 ISO 币种跨合同打包对账',
          '双路径防超收：无票先收后开票自动封顶',
          '5 类财务锁实时联动上游保护历史事实',
        ],
        maskedItems: [
          '严禁跨币种直接相加对账或核销',
          '向 Pacta 仅回写零金额微状态与锁账原因',
          '锁账拦截改单但永远放行补传签收单 POD',
        ],
      },
      perspectives: {
        sales: {
          state: 'masked',
          valueText: '财务账本 · 零单价毛利',
          visibleItems: ['仅在 Pacta 订单侧看零金额票款微状态与锁因'],
          maskedItems: ['🔒 财务账本隔离 · 零单价/零金额/零毛利', '不可进入对账单与收付款核销台'],
        },
        supply: {
          state: 'masked',
          valueText: '财务对账核销隔离',
          visibleItems: ['仅在 Pacta 感知锁账状态避免误删批次'],
          maskedItems: ['对账总额、已收金额与应收敞口隔离'],
        },
        logistics: {
          state: 'masked',
          valueText: '零金额隔离',
          visibleItems: ['锁账后仍可补传签收单 POD'],
          maskedItems: ['财务对账与核销台全量隔离'],
        },
        finance: {
          state: 'operate',
          valueText: `对账${compactWan(t5.statementTotalCny)} · 余${compactWan(t5.remainingReceivableCny)}`,
          visibleItems: ['跨合同同币种打包对账并确认锁账', '双路径封顶核销（含预收池冲抵）', '控制 5 类反向财务锁生效与解锁'],
          maskedItems: ['异币单据严禁混入同一张对账单'],
        },
      },
      actions: [
        { label: 'Richer 账期对账单', app: 'richer', href: '/trada/richer/?view=finance&subview=statements' },
        { label: 'Richer 收付款核销', app: 'richer', href: '/trada/richer/?view=finance&subview=payments' },
      ],
    },
    {
      id: 'N12',
      col: 5,
      lane: 'laneD',
      slot: 'bottom',
      appBadge: 'Richer',
      appKey: 'richer',
      title: '三层分币种毛利',
      hasFormula: true,
      liveValue: l2MarginCompact,
      deltaTag: n12Delta,
      deltaTone: l2.grossMarginCny === null ? 'danger' : 'ok',
      streams: ['margin'],
      allPerspective: {
        visibleItems: [
          'L1 签约预计 → L2 履约快照 → L3 月度核实',
          '按单分摊运费与仅挂合同杂费严防双计',
          '异币费用单独分列（CNY / USD 不混加）',
        ],
        maskedItems: [
          '缺采购单价/未定价池/未锁汇一律显 —',
          '绝不静默补 0 虚增毛利，禁称净利润',
        ],
      },
      perspectives: {
        sales: {
          state: 'masked',
          valueText: '财务账本 · 零单价毛利',
          visibleItems: ['无经营毛利看板访问权'],
          maskedItems: ['🔒 财务账本隔离 · 零单价/零成本/零毛利'],
        },
        supply: {
          state: 'masked',
          valueText: '财务毛利账本隔离',
          visibleItems: ['通过 Stoka 与 Pacta 关注物理履约效率'],
          maskedItems: ['经营毛利与资金占用严格隔离'],
        },
        logistics: {
          state: 'masked',
          valueText: '零金额隔离',
          visibleItems: ['无毛利与成本看板访问权'],
          maskedItems: ['财务泳道全量隔离'],
        },
        finance: {
          state: 'operate',
          valueText: l2MarginCompact,
          visibleItems: ['逐层核对 L1 / L2 / L3 分币种经营毛利', '校验防双计隔离与月度核实封账申报'],
          maskedItems: ['缺价与未锁汇强制熔断显示 —，禁混币汇总'],
        },
      },
      actions: [
        { label: 'Richer 经营透视', app: 'richer', href: '/trada/richer/?view=analysis' },
        { label: 'Richer 配货毛利', app: 'richer', href: '/trada/richer/?view=allocationMatrix' },
      ],
    },
  ]
}

