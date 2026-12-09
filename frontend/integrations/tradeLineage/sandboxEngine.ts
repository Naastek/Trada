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
      '第 1 级 · 签约预计毛利（合同组）',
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
      '第 2 级 · 订单→归组毛利',
      `单笔订单按实收 ${formatQuantity(l2Tons, { scale: 3, unit: '吨' })} 汇总至采销归组；按单分摊运费与仅挂合同杂费分开记账，严防双计`,
      l2Tons,
      l2Revenue,
      l2NetPurchase,
      orderAllocApril,
      orderAllocMayDelta,
      contractOnlyCostCny,
    ),
    buildLayer(
      'L3',
      '第 3 级 · 月度核实总毛利',
      `按月封账核实最终对账实绩与带凭证费用（单笔实绩运费 ${formatMoney(orderAllocFullCycle, { currency: 'CNY' })} + 合同杂费 ${formatMoney(contractOnlyCostCny, { currency: 'CNY' })}）`,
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
  remainingPlanTons: number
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
  // 按实盘规则：先对原始客户计划单次放大，再读取 Pacta 已发运订单自动扣减客户计划（余量下限 0）
  const remainingPlanTons = round3(Math.max(0, amplifiedDemandTons - projected))
  const totalDemandTons = Math.max(amplifiedDemandTons, projected)
  const netShortfallTons = round3(Math.max(0, totalDemandTons - availableSupplyTons))

  return {
    baseDemandTons,
    amplifyFactor,
    amplifiedDemandTons,
    warehouseStockTons,
    inTransitTons,
    availableSupplyTons,
    pactaProjectedOrderTons: projected,
    remainingPlanTons,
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
 * 11 节点 × 5 条复合数据流的零穿卡走廊拓扑边定义（仅保留 Folio / Stoka / Pacta / Richer 四大主干系统）。
 * 纵向 4 泳道从上到下：合同与费用(A) → 订单与交票(B) → 财务与归拢(C) → 资料与库存(D底座)。
 * Stoka 严格只接收来自 Folio 基础资料与 Pacta 订单发运的只读汇入，绝不指向 Pacta。
 */
export const WORKFLOW_EDGES: readonly LineageEdgeData[] = [
  {
    id: 'e-n1-n2',
    from: 'N1',
    to: 'N2',
    primaryStream: 'goods_quota',
    streams: ['goods_quota'],
    style: 'dashed',
    route: 'straight-h',
    injectLabel: '读取产品与仓库',
  },
  {
    id: 'e-n1-n4',
    from: 'N1',
    to: 'N4',
    primaryStream: 'goods_quota',
    streams: ['goods_quota', 'docs_invoice'],
    style: 'flow',
    route: 'straight-v',
    laneOffset: -14,
    injectLabel: '读取公司与签章',
  },
  {
    id: 'e-n1-n10',
    from: 'N1',
    to: 'N10',
    primaryStream: 'docs_invoice',
    streams: ['docs_invoice', 'settlement_lock'],
    style: 'dashed',
    route: 'bottom-rail-up-into-bottom',
    injectLabel: '读取公司与税号',
  },
  {
    id: 'e-n4-n5',
    from: 'N4',
    to: 'N5',
    primaryStream: 'goods_quota',
    streams: ['goods_quota', 'margin'],
    style: 'thick',
    route: 'straight-h',
    injectLabel: '归组配货顺延',
  },
  {
    id: 'e-n5-n6',
    from: 'N5',
    to: 'N6',
    primaryStream: 'goods_quota',
    streams: ['goods_quota', 'margin'],
    style: 'thick',
    route: 'straight-v',
    injectLabel: '1→N 拆出订单',
  },
  {
    id: 'e-n6-n2',
    from: 'N6',
    to: 'N2',
    primaryStream: 'goods_quota',
    streams: ['goods_quota'],
    style: 'dashed',
    route: 'straight-v',
    injectLabel: '订单自动扣计划',
  },
  {
    id: 'e-n6-n7',
    from: 'N6',
    to: 'N7',
    primaryStream: 'goods_quota',
    streams: ['goods_quota', 'margin'],
    style: 'thick',
    route: 'straight-h',
    laneOffset: 8,
    injectLabel: '分车发运待签收',
  },
  {
    id: 'e-n6-n9',
    from: 'N6',
    to: 'N9',
    primaryStream: 'docs_invoice',
    streams: ['docs_invoice'],
    style: 'flow',
    route: 'corridor-over-to-right',
    injectLabel: '按订单关联交票',
  },
  {
    id: 'e-n7-n8',
    from: 'N7',
    to: 'N8',
    primaryStream: 'cost_alloc',
    streams: ['cost_alloc', 'margin'],
    style: 'flow',
    route: 'corridor-up-right',
    injectLabel: '实收吨位拆运费',
  },
  {
    id: 'e-n7-n10',
    from: 'N7',
    to: 'N10',
    primaryStream: 'settlement_lock',
    streams: ['settlement_lock', 'docs_invoice', 'margin'],
    style: 'flow',
    route: 'elbow-down-right',
    injectLabel: '订单实收待票款',
  },
  {
    id: 'e-n9-n10',
    from: 'N9',
    to: 'N10',
    primaryStream: 'docs_invoice',
    streams: ['docs_invoice'],
    style: 'dashed',
    route: 'straight-v',
    injectLabel: '推8票头·原件私',
  },
  {
    id: 'e-n8-n11',
    from: 'N8',
    to: 'N11',
    primaryStream: 'cost_alloc',
    streams: ['cost_alloc', 'settlement_lock', 'margin'],
    style: 'flow',
    route: 'elbow-right-drop-top',
    targetPortRatio: 0.72,
    injectLabel: '订单与合同费入账',
  },
  {
    id: 'e-n10-n11',
    from: 'N10',
    to: 'N11',
    primaryStream: 'docs_invoice',
    streams: ['docs_invoice', 'settlement_lock'],
    style: 'flow',
    route: 'step-right-up',
    injectLabel: '跨合同多单打包',
  },
  {
    id: 'e-n10-n12',
    from: 'N10',
    to: 'N12',
    primaryStream: 'margin',
    streams: ['margin'],
    style: 'dashed',
    route: 'step-right-down',
    injectLabel: '价税与未票口径',
  },
  {
    id: 'e-n11-n12',
    from: 'N11',
    to: 'N12',
    primaryStream: 'margin',
    streams: ['margin'],
    style: 'thick',
    route: 'straight-v',
    injectLabel: '订单→归组→月度',
  },
  // 反向财务锁与零金额微状态回写总线（走泳道 B-C 走廊与 Col1/Col5 全空净空通道，零穿卡、零交叉）
  {
    id: 'e-lock-n8',
    from: 'N11',
    to: 'N8',
    primaryStream: 'settlement_lock',
    streams: ['settlement_lock'],
    style: 'lock',
    route: 'reverse-lock-up-right',
    reverseArrow: true,
    injectLabel: '对账锁死改费',
  },
  {
    id: 'e-lock-n7',
    from: 'N11',
    to: 'N7',
    primaryStream: 'settlement_lock',
    streams: ['settlement_lock'],
    style: 'lock',
    route: 'reverse-lock-bus',
    reverseArrow: true,
    targetPortRatio: 0.36,
    injectLabel: '锁箱数·放行签收',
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
    targetPortRatio: 0.72,
    injectLabel: '锁订单·回写状态',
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
    targetPortRatio: 0.68,
    injectLabel: '锁死上游合同',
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
          ? '冷库缺价—'
          : '冷库均价'

  const l2MarginCompact =
    l2.grossMarginCny === null
      ? `归组毛利 ${MISSING_VALUE}`
      : t6.globalSummaryCurrencyMode === 'MIXED'
        ? `归组 ${formatMoney(l2.grossMarginCny, { currency: 'CNY', scale: 0 })} + 500 USD`
        : `归组 ${formatMoney(l2.grossMarginCny, { currency: 'CNY' })}`

  // Delta tags relative to baseline (compact, only when changed)
  const n2Delta =
    pa.netShortfallTons !== base.planAmplify.netShortfallTons
      ? `缺口${pa.netShortfallTons - base.planAmplify.netShortfallTons > 0 ? '+' : ''}${round3(pa.netShortfallTons - base.planAmplify.netShortfallTons)}吨`
      : pa.remainingPlanTons !== base.planAmplify.remainingPlanTons
        ? `余计划${pa.remainingPlanTons - base.planAmplify.remainingPlanTons > 0 ? '+' : ''}${round3(pa.remainingPlanTons - base.planAmplify.remainingPlanTons)}吨`
        : undefined
  const n4Delta =
    t1.directOrderBlockedReason
      ? '已拦截'
      : t1.purchaseRemainingTons !== base.topic1.purchaseRemainingTons
        ? `Δ${round3(t1.purchaseRemainingTons - base.topic1.purchaseRemainingTons)}吨`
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

  const ROLLUP_PATHS = {
    master: '统一录入客户/供应商、产品规格与仓库地址 ──(1→N 单向只读供给)──▶ 合同订单、库存计划与财务开票对账',
    goods: '采销归组与合同 ──(1→N 配货拆单)──▶ 订单（分车提送货）──(N→1 签收归拢)──▶ 回冲采销合同额度 & 下沉扣减客户计划',
    cost: '同车运杂费（1→N 按实收吨位拆入订单）＋ 仅挂合同杂费 ──(N→1 于采销归组层合流，防重复扣减)──▶ 归组与月度成本',
    invoice: '业务按订单零金额交票 ──▶ 财务多张发票×多笔订单交叉拆挂 ──(N→1 归拢)──▶ 每笔订单与合同已票/未票余额',
    settlement: '跨多份合同的【订单货款 + 费用】──(同签约公司·同币种 N→1 打包)──▶ 1 张对账单统一核销 ──▶ 反向锁死包内全部订单与合同',
    margin: '① 单笔订单毛利 ──(N→1 汇总并扣仅挂合同杂费)──▶ ② 采销归组（整单生意）毛利 ──(按月封账)──▶ ③ 月度分币种总毛利',
  } as const

  return [
    {
      id: 'N1',
      col: 1,
      lane: 'laneD',
      slot: 'single',
      appBadge: 'Folio',
      appKey: 'folio',
      title: '基础资料基座',
      rollupPath: ROLLUP_PATHS.master,
      hasFormula: false,
      liveValue: '统一维护 · 全站只读',
      streams: ['goods_quota', 'docs_invoice', 'settlement_lock'],
      allPerspective: {
        visibleItems: [
          '新增与维护客户、供应商、我方公司基础资料',
          '维护产品与包装规格（25公斤/箱，40箱=1吨）',
          '向 Pacta、Stoka、Richer 单向提供统一只读资料',
        ],
        maskedItems: [
          '合同签约与开票绑定具体公司名称（不绑集团统称）',
          '物理库存仓库与客户收货地址严格隔离，绝不混用',
          '已出订单冻结公司名称快照，资料改名不倒改历史单据',
        ],
      },
      perspectives: {
        sales: {
          state: 'readonly',
          valueText: '读取目录 · 调用签章',
          visibleItems: [
            '在 Pacta 内读取授权的客户、供应商与产品资料',
            '调用本人签名与授权企业印章',
            '按 40箱=1吨 规格自动折算订单箱数与吨位',
          ],
          maskedItems: [
            '仅在需要新增或更正基础资料时经授权写入 Folio',
            '禁止跨客户集团查看未授权客户档案',
            '库存仓库与客户收货地址不可混选',
          ],
        },
        supply: {
          state: 'readonly',
          valueText: '读取产品与物理仓库',
          visibleItems: [
            '读取产品包装规格与物理库存仓库清单',
            '核对货品、物流、仓储三类供应商基础信息',
          ],
          maskedItems: [
            '客户收货地址不会进入物理库存仓库清单',
            '不可删除已被合同或订单引用的基础档案',
          ],
        },
        logistics: {
          state: 'readonly',
          valueText: '读取仓库与收货地址',
          visibleItems: [
            '读取发货仓库与客户收货地址信息',
            '排车出单调用已授权的企业印章与个人签名',
          ],
          maskedItems: [
            '无基础资料改写与公司税号维护权限',
            '不涉及任何价格或财务字段',
          ],
        },
        finance: {
          state: 'readonly',
          valueText: '读取公司与开票税号',
          visibleItems: [
            '读取具体签约公司的全称、税号与开票资质',
            '区分客户集团归总名称与具体签约结算公司',
          ],
          maskedItems: [
            '客户集团统称不可直接作为对账或开票方',
            '历史订单保持出单时的公司名称快照不被倒改',
          ],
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
          label: 'Folio 往来公司',
          app: 'folio',
          href: '/trada/folio/?view=entities',
          fallbackPactaHref: '/trada/pacta/?view=folio-counterparties',
          fallbackPactaLabel: 'Pacta 往来公司',
          fallbackRicherHref: '/trada/richer/?view=folioCounterparties',
          fallbackRicherLabel: 'Richer 往来公司',
        },
        {
          label: 'Folio 产品与仓库',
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
      lane: 'laneD',
      slot: 'single',
      appBadge: 'Stoka',
      appKey: 'stoka',
      title: '库存船期与计划',
      scaleBadge: 'N→1',
      rollupPath: ROLLUP_PATHS.goods,
      hasFormula: true,
      liveValue: `扣单余${pa.remainingPlanTons}吨 · 缺${pa.netShortfallTons}吨`,
      deltaTag: n2Delta,
      deltaTone: pa.netShortfallTons > base.planAmplify.netShortfallTons ? 'warning' : 'ok',
      streams: ['goods_quota'],
      allPerspective: {
        visibleItems: [
          '只读读取 Folio 产品规格与物理库存仓库',
          '只读汇入 Pacta 多笔发货订单，自动归拢扣减客户计划',
          '维护当前物理库存、按周船期在途与客户计划',
        ],
        maskedItems: [
          '仅作底座只读消费，绝不向 Pacta 写入或回传任何数据',
          '库存表仅记录物理吨数，不含单价或金额列',
          '财务库存估值与成本核算统一归 Richer 处理',
        ],
      },
      perspectives: {
        sales: {
          state: 'masked',
          valueText: '库存与船期底座隔离',
          visibleItems: ['在 Pacta 下达订单后，Stoka 自动汇入扣减客户计划'],
          maskedItems: ['Stoka 全局库存与按周船期看板默认隔离', '不可见全司采购船期与备库总量'],
        },
        supply: {
          state: 'operate',
          valueText: `可用${pa.availableSupplyTons}吨 · 扣单归拢`,
          visibleItems: [
            '维护物理库存、按周船期在途与客户计划放大倍数',
            '自动汇入 Pacta 发货订单归拢扣减客户剩余计划',
            '按物理吨数测算净补采缺口，辅助排产备货',
          ],
          maskedItems: [
            '仅记录物理吨数，不含任何采购或销售单价',
            '绝不可在 Stoka 改写或反向回传 Pacta 订单',
          ],
        },
        logistics: {
          state: 'masked',
          valueText: '计划与船期隔离',
          visibleItems: ['按 Pacta 已下达的订单排车执行提送货'],
          maskedItems: ['无 Stoka 库存计划与按周船期访问权限'],
        },
        finance: {
          state: 'readonly',
          valueText: '物理吨数 · 估值归Richer',
          visibleItems: [
            '看板可只读查看按仓库和产品去重后的物理库存吨数',
            '库存成本与冷库加权均价由 Richer 独立核算',
          ],
          maskedItems: ['Stoka 仅存物理重量，不存财务单价与金额'],
        },
      },
      actions: [{ label: 'Stoka 库存与计划', app: 'stoka', href: '/trada/stoka/' }],
    },
    {
      id: 'N4',
      col: 1,
      lane: 'laneA',
      slot: 'single',
      appBadge: 'Folio · Pacta',
      appKey: 'pacta',
      title: '合同与采销归组',
      scaleBadge: '1→N',
      rollupPath: ROLLUP_PATHS.goods,
      hasFormula: true,
      liveValue: `采剩${t1.purchaseRemainingTons}吨 · 销${t1.saleAlphaEffectiveTons}吨`,
      deltaTag: n4Delta,
      deltaTone: t1.directOrderBlockedReason ? 'danger' : 'warning',
      locked: t5.isAnyLockActive,
      lockReason: t5.activeLockSources[0],
      streams: ['goods_quota', 'settlement_lock', 'margin'],
      allPerspective: {
        visibleItems: [
          '框架总合同拆正式子合同，按采销归组承接下游 1→N 拆单',
          '调价修订自动排除框架额度池，防止把同一批货算两遍',
          '合同档案存入 Folio，日常归组与额度管理在 Pacta',
        ],
        maskedItems: [
          '框架总合同与调价协议严禁直接挂单发货',
          '财务对账锁单后拦截上游合同删除与条款改写',
          '日常合同台对普通业务员零金额脱敏',
        ],
      },
      perspectives: {
        sales: {
          state: 'operate',
          valueText: '录合同归组 · 零金额',
          visibleItems: [
            '合同录入提交商业条款、采销归组与履约数量',
            '日常合同台跟踪下游订单汇总回冲后的剩余吨数',
            '按客户集团与汇报树范围查看本组合同',
          ],
          maskedItems: [
            '日常合同管理台零单价、零总额展示',
            '框架总合同禁直接拆单，财务锁单后禁删合同',
            '跨未授权客户集团数据自动隔离',
          ],
        },
        supply: {
          state: 'readonly',
          valueText: `采剩${t1.purchaseRemainingTons}吨 · 零金额`,
          visibleItems: ['查阅采销归组与可执行合同余量', '区分增量补充协议与调价修订协议'],
          maskedItems: ['不展示合同含税单价与总金额', '不可修改商业价格条款'],
        },
        logistics: {
          state: 'masked',
          valueText: '合同价税隔离',
          visibleItems: ['仅按已拆出的订单编号执行排车制单'],
          maskedItems: ['全部合同价税、补充条款与归组信息隔离'],
        },
        finance: {
          state: 'readonly',
          valueText: `冻结条款 · ${t1.saleAlphaEffectivePriceCny / 10000}万/吨`,
          visibleItems: ['读取全部含税单价、币种与采销归组关系', '核验历史锁账批次价格冻结不回溯'],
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
      col: 2,
      lane: 'laneA',
      slot: 'single',
      appBadge: 'Pacta',
      appKey: 'pacta',
      title: '一采多销拆订单',
      scaleBadge: '1→N',
      rollupPath: ROLLUP_PATHS.goods,
      hasFormula: true,
      liveValue: `${supplyShortLabel}拆 ${t1.orderCartons}箱(${t1.orderTons}吨)`,
      deltaTag: n5Delta,
      deltaTone: t1.mwacUnitCostCny === null ? 'danger' : t1.splitPreview.spilledToAddendumCartons > 0 ? 'warning' : 'ok',
      streams: ['goods_quota', 'margin'],
      allPerspective: {
        visibleItems: [
          '1 份采购合同 1→N 配货拆出多笔销售订单，整箱向下取整顺延增量协议',
          '直发扣减采购额度，备库出货不重复扣减采购额度',
          '仓库混放按冷库加权均价结转成本',
        ],
        maskedItems: [
          '冷库混入未定价入库货时成本保护显示 —，绝不补 0',
          '一采多销拆单顺查下游时按授权客户集团自动剪枝',
        ],
      },
      perspectives: {
        sales: {
          state: 'readonly',
          valueText: `零金额拆单 · ${t1.orderCartons}箱`,
          visibleItems: ['查看本集团销售可拆单余量与顺延提示', '核对整箱换算（40箱=1吨）'],
          maskedItems: ['拆单视图零采购单价、零冷库加权成本', '同采购合同下其他集团的下游订单自动剪枝隐藏'],
        },
        supply: {
          state: 'operate',
          valueText: `${supplyShortLabel}拆单 ${t1.orderCartons}箱`,
          visibleItems: ['统筹一采多销配货拆订单与直发/备库切换', '触发超额顺延增量补充协议'],
          maskedItems: ['配货台不暴露采购单价与毛利', '冷库未定价仅提示需财务补录单价'],
        },
        logistics: {
          state: 'masked',
          valueText: '配货拆单隔离',
          visibleItems: ['等待拆出订单后进入订单排车与制单'],
          maskedItems: ['采购余量、备库溯源与跨合同顺延隔离'],
        },
        finance: {
          state: 'readonly',
          valueText:
            t1.resolvedPurchaseUnitPriceCny === null
              ? `缺价保护 ${MISSING_VALUE}`
              : `成本 ${t1.resolvedPurchaseUnitPriceCny / 10000}万/吨`,
          visibleItems: ['按直发、备库与冷库加权均价溯源单笔订单单位成本', '缺价保护显 —，绝不补 0 虚增毛利'],
          maskedItems: ['配货拆单操作归供应链与业务侧'],
        },
      },
      actions: [
        { label: 'Pacta 合同配货', app: 'pacta', href: '/trada/pacta/?view=contracts' },
        { label: 'Richer 配货毛利', app: 'richer', href: '/trada/richer/?view=allocationMatrix' },
      ],
    },
    {
      id: 'N6',
      col: 2,
      lane: 'laneB',
      slot: 'single',
      appBadge: 'Pacta',
      appKey: 'pacta',
      title: '订单下达与排车',
      scaleBadge: '1→N',
      rollupPath: ROLLUP_PATHS.goods,
      hasFormula: false,
      liveValue: t2.pdfGenerated ? '双单冻结 · 证件隐 /' : '待排车出单',
      locked: t5.isAnyLockActive,
      lockReason: t5.activeLockSources[0],
      streams: ['goods_quota', 'docs_invoice', 'settlement_lock', 'margin'],
      allPerspective: {
        visibleItems: [
          '以订单为核心 1→N 分车调度，同源出具提货委托书与送货单',
          '出单即冻结购方公司名称与执行单价快照',
          '下达订单自动下沉供 Stoka 扣减客户计划，并接收财务零金额票款状态',
        ],
        maskedItems: [
          '送货单面向客户自动隐去司机身份证号为 /',
          '回收站恢复撤单不会自动复活历史财务账目',
          '财务锁单后拦截删单，始终放行补传客户签收单',
        ],
      },
      perspectives: {
        sales: {
          state: 'operate',
          valueText: `订单排车 · ${t5.pactaProjection.statementStatus}`,
          visibleItems: ['发起订单排车并查看零金额开票/对账状态', '查看锁单原因提示（不含财务金额与单号）'],
          maskedItems: ['订单履约页严禁出现单价、总额与毛利', '同车中跨未授权客户集团的下游订单自动剪枝'],
        },
        supply: {
          state: 'operate',
          valueText: '分车调度 · 扣减计划',
          visibleItems: ['安排拼车车次与发货仓库调度', '订单落库后下沉 Stoka 自动扣减客户计划'],
          maskedItems: ['零金额视图，不展示货款金额'],
        },
        logistics: {
          state: 'operate',
          valueText: '提货验证件 · 送货隐 /',
          visibleItems: [
            '提货委托书保留司机证件用于冷库提货核验',
            '送货单自动脱敏司机证件为 /',
            '在 Pacta 制单台一站叠章导出打印单据',
          ],
          maskedItems: ['全链路零合同单价与金额', '锁单后不可删改已发运车次'],
        },
        finance: {
          state: 'readonly',
          valueText: `订单冻结 · ${t2.dispatchedCartons}箱`,
          visibleItems: ['读取订单冻结的公司名称与执行单价快照', '撤单与回收站停用标记防误入账'],
          maskedItems: ['订单排车调度与同源制单归 Pacta 执行'],
        },
      },
      actions: [
        { label: 'Pacta 制单台', app: 'pacta', href: '/trada/pacta/?view=draft' },
        { label: 'Pacta 订单管理', app: 'pacta', href: '/trada/pacta/?view=orders' },
      ],
    },
    {
      id: 'N7',
      col: 3,
      lane: 'laneB',
      slot: 'single',
      appBadge: 'Pacta',
      appKey: 'pacta',
      title: '订单实收归拢',
      scaleBadge: 'N→1',
      rollupPath: ROLLUP_PATHS.goods,
      hasFormula: true,
      liveValue: !t2.financialRowsActive
        ? '已撤单停用'
        : t2.shortageCartons > 0
          ? `实收${t2.receivedCartons}箱·少${t2.shortageCartons}`
          : `实收 ${t2.receivedCartons}箱(${t2.receivedTons}吨)`,
      deltaTag: n7Delta,
      deltaTone: !t2.financialRowsActive || t2.shortageCartons > 0 ? 'warning' : 'ok',
      locked: t5.isAnyLockActive,
      lockReason: t5.activeLockSources[0],
      streams: ['goods_quota', 'cost_alloc', 'settlement_lock', 'margin'],
      allPerspective: {
        visibleItems: [
          '多车签收 N→1 归拢为订单最终实收，回冲采销合同额度',
          '好货退回同步退还采销售额；在途破损锁死采购实提额',
          '订单实收吨位注入同车运费分摊，实收额进入待票池',
        ],
        maskedItems: [
          '财务锁单拦截修改箱数与删单，唯独补传客户签收单放行',
          '作废撤单同步停用财务应收应付记录',
        ],
      },
      perspectives: {
        sales: {
          state: 'operate',
          valueText: `订单实收${t2.receivedCartons}箱 · 零金额`,
          visibleItems: ['登记订单实收与少收处置原因', '锁单后随时补传客户签收单', '接收零金额对账与开票进度'],
          maskedItems: ['不显示结算营收、货损金额与毛利', '财务锁单后拦截修改箱数或删单'],
        },
        supply: {
          state: 'operate',
          valueText: `归拢实收${t2.receivedCartons}箱 · 看锁态`,
          visibleItems: ['跟进少收退补货与在途货损处理', '查看订单财务锁单状态'],
          maskedItems: ['不展示采购货款与货损赔付金额'],
        },
        logistics: {
          state: 'operate',
          valueText: t5.isAnyLockActive ? '锁后放行补签收单' : `实收${t2.receivedCartons}箱 · 签收单`,
          visibleItems: ['登记分车实收箱数归拢与差异凭证', '财务锁单后补传客户签收单绿灯放行'],
          maskedItems: ['全部价税金额零可见', '锁单后禁止改动已确认实收箱数'],
        },
        finance: {
          state: 'readonly',
          valueText: `营收${compactWan(t2.saleRevenueCny)} · 净损${t2.unrecoveredDamageLossCny === null ? MISSING_VALUE : compactWan(t2.unrecoveredDamageLossCny)}`,
          visibleItems: ['按订单实收吨位确认含税应收营收与待票池', '途损按实提锁采购成本并抵扣理赔'],
          maskedItems: ['实收录入与客户签收单上传归 Pacta 业务侧'],
        },
      },
      actions: [{ label: 'Pacta 订单管理', app: 'pacta', href: '/trada/pacta/?view=orders' }],
    },
    {
      id: 'N8',
      col: 4,
      lane: 'laneA',
      slot: 'single',
      appBadge: 'Pacta',
      appKey: 'pacta',
      title: '订单与合同费用',
      scaleBadge: '1→N',
      rollupPath: ROLLUP_PATHS.cost,
      hasFormula: true,
      liveValue: `按单摊 ${formatMoney(t3.alphaOrderFullCycleCostCny, { currency: 'CNY' })}`,
      deltaTag: n8Delta,
      deltaTone: t3.totalMayCrossMonthDeltaCny !== 0 ? 'warning' : 'ok',
      locked: state.topic5.locks.businessCostReconciled || t5.estimatedFreightLockedOnConfirm,
      lockReason: '业务费用已实绩对账',
      streams: ['cost_alloc', 'settlement_lock', 'margin'],
      allPerspective: {
        visibleItems: [
          '同车运杂费先切表外拼车，再 1→N 按实收吨位拆入订单到分',
          '仅挂合同杂费不拆进订单，与按单费用在采销归组层 N→1 合流',
          '上月锁账后跨月实绩只补记差额，绝不倒改上月报表',
        ],
        maskedItems: [
          '跨集团拼车整车总额对业务员遮罩显 — 且禁改',
          '按订单分摊与仅挂合同费用严格隔离防重复扣减',
          '客户或供应商承担的代垫费用不计入我方经营成本',
        ],
      },
      perspectives: {
        sales: {
          state: 'operate',
          valueText: `本集团费 · 拼车总额 ${MISSING_VALUE}`,
          visibleItems: ['登记本集团订单/合同费用明细', '选择按订单分摊或仅挂合同'],
          maskedItems: ['跨集团拼车整车总额强制遮罩显 — 且禁改', '实绩对账锁单后不可改写费用'],
        },
        supply: {
          state: 'readonly',
          valueText: `${t3.costTypeLabel} · ${state.topic3.allocationScope === 'order_allocated' ? '按单摊' : '挂合同'}`,
          visibleItems: ['查看同车实收吨位权重与费用承担方', '核对表外拼车切分吨数'],
          maskedItems: ['无财务实绩对账解锁权限'],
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
          visibleItems: ['核对整车切分、按单分摊到分与仅挂合同归组合流', '确认费用实绩后反向锁定 Pacta 改费'],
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
      slot: 'single',
      appBadge: 'Pacta',
      appKey: 'pacta',
      title: '业务按订单交票',
      rollupPath: ROLLUP_PATHS.invoice,
      hasFormula: false,
      liveValue: `8票头 · ${t4.pactaZeroAmountStatus.alphaInvoiceStatus}`,
      streams: ['docs_invoice'],
      allPerspective: {
        visibleItems: [
          '业务按订单交票，自动识票仅提 8 项票头（代码、号码、日期、购销税号）',
          '实时推送财务待核验队列并按订单回显开票进度',
          '退回仅传标准原因，方便业务即时重传',
        ],
        maskedItems: [
          '物理零金额视图（无税额、无含税额、无单价）',
          '发票原件严格提交人本人私有（直属主管亦不可见）',
        ],
      },
      perspectives: {
        sales: {
          state: 'operate',
          valueText: '8票头 · 原件仅本人可见',
          visibleItems: ['按订单提交交票记录并核对 8 项票头', '查看未开票/部分/已开票进度与退回原因'],
          maskedItems: ['🔒 原件仅提交人本人可见，直属主管亦不可见', '页面与退回原因严禁出现任何金额'],
        },
        supply: {
          state: 'masked',
          valueText: '他人交票原件不可见',
          visibleItems: ['仅在订单侧查看零金额开票状态'],
          maskedItems: ['不可查看他人提交的发票原件与票号'],
        },
        logistics: {
          state: 'masked',
          valueText: '交票原件隔离',
          visibleItems: ['提供客户签收单作为财务核票依据'],
          maskedItems: ['无交票列表与发票原件访问权限'],
        },
        finance: {
          state: 'readonly',
          valueText: state.topic4.financeAction === 'returned' ? '已按标准原因退回' : '已入待核验队列',
          visibleItems: ['接收业务按订单提交的原件进入财务拆挂台', '按标准原因退回，绝不泄露金额'],
          maskedItems: ['交票发起与重传操作归 Pacta 提交人本人'],
        },
      },
      actions: [{ label: 'Pacta 发票提交', app: 'pacta', href: '/trada/pacta/?view=invoices' }],
      workspaceNote: '仅展示提交人本人记录，主管亦不可见下属原件。',
    },
    {
      id: 'N10',
      col: 4,
      lane: 'laneC',
      slot: 'single',
      appBadge: 'Richer',
      appKey: 'richer',
      title: '发票拆挂与归拢',
      scaleBadge: 'N→1',
      rollupPath: ROLLUP_PATHS.invoice,
      hasFormula: true,
      liveValue: state.topic4.invoiceVoided
        ? '发票已作废回退'
        : `净票 ${compactWan(t4.effectiveNetInvoiceCny)} · 多单挂`,
      deltaTag: n10Delta,
      deltaTone: t4.redInvoiceBlockedReason ? 'danger' : 'warning',
      streams: ['docs_invoice', 'settlement_lock', 'margin'],
      allPerspective: {
        visibleItems: [
          '多张发票×多笔订单交叉拆挂，按未票余额权重 N→1 归拢订单与合同已票额',
          '价税分离（含税、未税、税额）完整入账',
          '发票作废全额释放各订单未票余额',
        ],
        maskedItems: [
          '红冲护底：净票额不得低于已核销收款额',
          '完整含税发票账本仅财务与授权管理层可见',
        ],
      },
      perspectives: {
        sales: {
          state: 'masked',
          valueText: '财务账本 · 零单价毛利',
          visibleItems: ['仅在 Pacta 订单侧接收回写的零金额开票进度'],
          maskedItems: ['🔒 财务账本隔离 · 零单价、零税额、零毛利', '不可进入 Richer 发票拆挂与红冲台'],
        },
        supply: {
          state: 'masked',
          valueText: '含税发票账本隔离',
          visibleItems: ['仅看订单履约数量，不涉及发票账本'],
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
          visibleItems: ['核验原件并执行多票多单交叉拆挂与余额归拢', '红冲校验已收款底线，防收款倒挂', '作废自动释放订单未票余额'],
          maskedItems: ['红冲低于已收款额会被系统强制拦截'],
        },
      },
      actions: [{ label: 'Richer 发票管理', app: 'richer', href: '/trada/richer/?view=finance&subview=invoices' }],
    },
    {
      id: 'N11',
      col: 5,
      lane: 'laneC',
      slot: 'top',
      appBadge: 'Richer',
      appKey: 'richer',
      title: '跨单打包对账单',
      scaleBadge: 'N→1',
      rollupPath: ROLLUP_PATHS.settlement,
      hasFormula: true,
      liveValue: `合${compactWan(t5.statementTotalCny)} · ${t5.isAnyLockActive ? `${t5.activeLockSources.length}锁生效` : '未锁'}`,
      deltaTag: n11Delta,
      deltaTone: t5.isAnyLockActive ? 'warning' : 'ok',
      locked: t5.isAnyLockActive,
      lockReason: t5.activeLockSources[0],
      streams: ['settlement_lock', 'cost_alloc', 'margin'],
      allPerspective: {
        visibleItems: [
          '同签约公司、同币种跨多份合同 N→1 打包【订单货款 + 费用】成 1 张对账单',
          '双路径防超收：无票先收后开票自动封顶核销',
          '确认或核销后反向锁死包内全部订单、费用与上游合同',
        ],
        maskedItems: [
          '严禁跨币种直接相加对账或核销',
          '向 Pacta 仅回写零金额对账进度与锁单原因',
          '锁单拦截改箱数删单，但永远放行补传客户签收单',
        ],
      },
      perspectives: {
        sales: {
          state: 'masked',
          valueText: '财务账本 · 零单价毛利',
          visibleItems: ['仅在 Pacta 订单侧看零金额票款状态与锁单原因'],
          maskedItems: ['🔒 财务账本隔离 · 零单价、零金额、零毛利', '不可进入对账单与收付款核销台'],
        },
        supply: {
          state: 'masked',
          valueText: '财务对账核销隔离',
          visibleItems: ['仅在 Pacta 感知订单锁态避免误删车次'],
          maskedItems: ['对账总额、已收金额与应收敞口隔离'],
        },
        logistics: {
          state: 'masked',
          valueText: '零金额隔离',
          visibleItems: ['锁单后仍可随时补传客户签收单'],
          maskedItems: ['财务对账与核销台全量隔离'],
        },
        finance: {
          state: 'operate',
          valueText: `对账${compactWan(t5.statementTotalCny)} · 余${compactWan(t5.remainingReceivableCny)}`,
          visibleItems: ['跨合同同币种打包多笔订单与费用并确认锁单', '双路径封顶核销（含预收池冲抵）', '控制 5 类反向财务锁生效与解锁'],
          maskedItems: ['不同币种单据严禁混入同一张对账单'],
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
      lane: 'laneC',
      slot: 'bottom',
      appBadge: 'Richer',
      appKey: 'richer',
      title: '三级毛利总归拢',
      scaleBadge: 'N→1',
      rollupPath: ROLLUP_PATHS.margin,
      hasFormula: true,
      liveValue: l2MarginCompact,
      deltaTag: n12Delta,
      deltaTone: l2.grossMarginCny === null ? 'danger' : 'ok',
      streams: ['margin'],
      allPerspective: {
        visibleItems: [
          '① 单笔订单毛利 → ② 采销归组毛利 → ③ 月度分币种总毛利逐级归拢',
          '按单分摊运费与仅挂合同杂费严防双计',
          '不同币种费用单独分列（人民币与美元不混加）',
        ],
        maskedItems: [
          '缺采购单价、未定价入库或未锁汇率一律显 —',
          '绝不静默补 0 虚增毛利，不称净利润',
        ],
      },
      perspectives: {
        sales: {
          state: 'masked',
          valueText: '财务账本 · 零单价毛利',
          visibleItems: ['无经营毛利看板访问权限'],
          maskedItems: ['🔒 财务账本隔离 · 零单价、零成本、零毛利'],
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
          visibleItems: ['无毛利与成本看板访问权限'],
          maskedItems: ['财务泳道全量隔离'],
        },
        finance: {
          state: 'operate',
          valueText: l2MarginCompact,
          visibleItems: ['逐级核对签约预计、订单→归组与月度核实总毛利', '校验防双计隔离与月度核实封账申报'],
          maskedItems: ['缺价与未锁汇率强制保护显示 —，禁混币汇总'],
        },
      },
      actions: [
        { label: 'Richer 经营透视', app: 'richer', href: '/trada/richer/?view=analysis' },
        { label: 'Richer 配货毛利', app: 'richer', href: '/trada/richer/?view=allocationMatrix' },
      ],
    },
  ]
}

