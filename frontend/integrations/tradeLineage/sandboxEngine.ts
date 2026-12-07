import { formatMoney, formatPercent, formatQuantity, MISSING_VALUE } from '@trada/ui/format'
import type {
  BusinessCostType,
  InvoiceReturnReasonCode,
  LineageEdgeData,
  LineageNodeData,
  SandboxState,
  SupplyMode,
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

export interface SandboxChainResult {
  topic1: Topic1Result
  topic2: Topic2Result
  topic3: Topic3Result
  topic4: Topic4Result
  topic5: Topic5Result
  topic6: Topic6Result
}

/**
 * 真正贯通 ① → ② → ③ → ⑤ → ④ → ⑥ 的全链路实时推演入口。
 * 任一专题改参数，所有下游专题同步重算，零写死断层。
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

  return { topic1, topic2, topic3, topic4, topic5, topic6 }
}

/**
 * 总览页三泳道之间的真实业务流向与反向锁账连线。
 */
export const OVERVIEW_EDGES: readonly LineageEdgeData[] = [
  { id: 'e-party-spec', from: 'ov-folio-party', to: 'ov-folio-spec', style: 'solid' },
  { id: 'e-spec-contract', from: 'ov-folio-spec', to: 'ov-folio-contracts', style: 'solid' },
  { id: 'e-contract-dispatch', from: 'ov-folio-contracts', to: 'ov-pacta-dispatch', style: 'thick', label: '下单扣额度' },
  { id: 'e-dispatch-costs', from: 'ov-pacta-dispatch', to: 'ov-pacta-costs', style: 'solid' },
  { id: 'e-costs-invoice', from: 'ov-pacta-costs', to: 'ov-pacta-invoice', style: 'solid' },
  { id: 'e-pi-inv', from: 'ov-pacta-invoice', to: 'ov-richer-invoice', style: 'dashed', label: '送财务核票' },
  { id: 'e-cost-settle', from: 'ov-pacta-costs', to: 'ov-richer-settle', style: 'dashed', label: '费用进对账' },
  { id: 'e-inv-settle', from: 'ov-richer-invoice', to: 'ov-richer-settle', style: 'solid' },
  { id: 'e-settle-profit', from: 'ov-richer-settle', to: 'ov-richer-profit', style: 'thick' },
  {
    id: 'e-lock-back',
    from: 'ov-richer-settle',
    to: 'ov-pacta-dispatch',
    style: 'lock',
    label: '对账确认 → 锁死改单',
    reverseArrow: true,
  },
] as const

export function buildOverviewNodes(
  state: SandboxState,
  precomputed?: SandboxChainResult,
): readonly LineageNodeData[] {
  const chain = precomputed ?? computeSandboxChain(state)
  const { topic1: t1, topic2: t2, topic3: t3, topic4: t4, topic5: t5, topic6: t6 } = chain
  const l2 = t6.layers[1]!

  return [
    // 泳道 1：Folio 共同资料
    {
      id: 'ov-folio-party',
      app: 'folio',
      domain: 'contract',
      code: '第 1 步 · 主体建档',
      title: '往来集团与签约主体',
      subtitle: '集团用于归总管理，真正签约、开票与收付款必须落到法律主体',
      statusLabel: '共同资料',
      statusTone: 'info',
      roles: ['assistant', 'supply_chain', 'finance'],
      topicId: '1',
      rules: [
        '集团只用于业务归总统计，不直接签约、开票或收付款。',
        '法律主体支持多选角色（我方 / 客户 / 供应商），选供应商时须标明细分类型。',
        '建档一次全站复用，历史已出单据自动保留当时的主体名称快照。',
      ],
      fullMetrics: [
        { label: '我方主体', value: CASE_MASTER_DATA.ownEntity.name },
        { label: '下游集团', value: `${CASE_MASTER_DATA.customerGroup.name}（2 家法人）` },
      ],
      zeroAmountMetrics: [
        { label: '我方主体', value: CASE_MASTER_DATA.ownEntity.name },
        { label: '下游客户', value: '华东烘焙 / 华南餐饮（演示）' },
      ],
      liveLocation: {
        app: 'folio',
        appLabel: 'Folio 共同资料',
        roleSummary: '由资料管理员在 Folio 统一建档；业务员可在 Pacta 内查阅对应目录',
        pagePath: 'Folio 往来集团 / 往来主体',
        actions: [
          {
            label: '前往真实工作区：Folio 往来集团',
            app: 'folio',
            href: '/trada/folio/?view=groups',
            fallbackPactaHref: '/trada/pacta/?view=folio-groups',
            fallbackPactaLabel: '前往真实工作区：Pacta 往来集团',
            fallbackRicherHref: '/trada/richer/?view=folioGroups',
            fallbackRicherLabel: '前往真实工作区：Richer 往来集团',
          },
          {
            label: '前往真实工作区：Folio 往来主体',
            app: 'folio',
            href: '/trada/folio/?view=entities',
            fallbackPactaHref: '/trada/pacta/?view=folio-counterparties',
            fallbackPactaLabel: '前往真实工作区：Pacta 往来主体',
            fallbackRicherHref: '/trada/richer/?view=folioCounterparties',
            fallbackRicherLabel: '前往真实工作区：Richer 往来主体',
          },
        ],
      },
    },
    {
      id: 'ov-folio-spec',
      app: 'folio',
      domain: 'contract',
      code: '第 2 步 · 规格仓点',
      title: '产品规格与仓点隔离',
      subtitle: '40 箱 = 1 吨统一换算，库存仓与客户收货地点严格分开',
      statusLabel: '换算基准',
      statusTone: 'neutral',
      roles: ['assistant', 'supply_chain', 'sales'],
      topicId: '1',
      rules: [
        '产品净重（25kg/箱）决定了箱数与吨数的精准换算，下单按整箱取整避免半箱尾差。',
        '库存仓专管物理存货与发货，客户地点专管客户收货地址，两者严禁混用。',
        '企业印章与个人签名在 Folio 一站式托管，按授权复用于制单与用印。',
      ],
      fullMetrics: [
        { label: '库存发货仓', value: '上海洋山冷库' },
        { label: '客户收货点', value: '苏州中心仓 / 广州配送站' },
      ],
      zeroAmountMetrics: [
        { label: '换算标准', value: '25 公斤/箱（40 箱/吨）' },
        { label: '仓点原则', value: '库存仓与客户地点严格隔离' },
      ],
      liveLocation: {
        app: 'folio',
        appLabel: 'Folio 共同资料',
        roleSummary: '由资料管理员维护产品与仓点；业务员可在 Pacta 共同资料内查看',
        pagePath: 'Folio 产品目录 / 仓库与地点',
        actions: [
          {
            label: '前往真实工作区：Folio 产品目录',
            app: 'folio',
            href: '/trada/folio/?view=products',
            fallbackPactaHref: '/trada/pacta/?view=folio-products',
            fallbackPactaLabel: '前往真实工作区：Pacta 产品目录',
            fallbackRicherHref: '/trada/richer/?view=folioProducts',
            fallbackRicherLabel: '前往真实工作区：Richer 产品目录',
          },
          {
            label: '前往真实工作区：Folio 仓库与地点',
            app: 'folio',
            href: '/trada/folio/?view=locations',
            fallbackPactaHref: '/trada/pacta/?view=folio-locations',
            fallbackPactaLabel: '前往真实工作区：Pacta 仓库目录',
          },
        ],
      },
    },
    {
      id: 'ov-folio-contracts',
      app: 'folio',
      domain: 'contract',
      code: '第 3 步 · 合同额度',
      title: '采购与销售合同及补充协议',
      subtitle: state.topic1.addendumMode === 'incremental' ? '增量协议追加 20 吨（可自动顺延）' : '调价修订协议（更新单价不重复算量）',
      statusLabel: state.topic1.addendumMode === 'incremental' ? '增量追加' : '调价修订',
      statusTone: state.topic1.addendumMode === 'incremental' ? 'info' : 'warning',
      roles: ['sales', 'supply_chain', 'finance'],
      topicId: '1',
      rules: [
        '年度框架总协议不能直接挂单，必须先拆分正式可执行子合同。',
        '增量补充协议会增加总数量且允许超量自动顺延；调价修订协议只改条款不重复算额度。',
        '港口备库出货不再重复扣减采购合同额度，混放冷库缺价时显示 — 不补 0。',
      ],
      waterline: {
        summary: `采购剩余 ${formatQuantity(t1.purchaseRemainingTons, { scale: 3, trimZeros: true, unit: '吨' })} / ${t1.purchaseAgreedTons} 吨`,
        segments: [
          { id: 'used', label: '已发运', ratio: Math.min(1, t1.purchaseDispatchedTons / t1.purchaseAgreedTons), tone: 'brand' },
          { id: 'flex', label: '机动敞口', ratio: t1.purchaseFlexOpenTons / t1.purchaseAgreedTons, tone: 'info' },
        ],
      },
      fullMetrics: [
        { label: '采购主合同', value: '100 吨 · 40,000 元/吨', isNumeric: true },
        {
          label: '本单有效销售',
          value: `${formatQuantity(t1.saleAlphaEffectiveTons, { scale: 1, unit: '吨' })} · ${formatMoney(t1.saleAlphaEffectivePriceCny, { currency: 'CNY', scale: 0 })}`,
          isNumeric: true,
        },
      ],
      zeroAmountMetrics: [
        { label: '采购总量', value: '100 吨（4,000 箱）', isNumeric: true },
        { label: '销售有效量', value: formatQuantity(t1.saleAlphaEffectiveTons, { scale: 1, unit: '吨' }), isNumeric: true },
      ],
      liveLocation: {
        app: 'folio',
        appLabel: 'Folio / Pacta',
        roleSummary: '合同原件归档在 Folio，日常合同管理与配货下单在 Pacta 执行',
        pagePath: 'Folio 合同档案 / Pacta 合同管理',
        actions: [
          {
            label: '前往真实工作区：Pacta 合同管理',
            app: 'pacta',
            href: '/trada/pacta/?view=contracts',
          },
          {
            label: '前往真实工作区：Folio 合同档案',
            app: 'folio',
            href: '/trada/folio/?view=contracts',
            fallbackRicherHref: '/trada/richer/?view=folioContracts',
            fallbackRicherLabel: '前往真实工作区：Richer 合同档案',
          },
        ],
      },
    },

    // 泳道 2：Pacta 合同履约
    {
      id: 'ov-pacta-dispatch',
      app: 'pacta',
      domain: 'fulfillment',
      code: '第 4 步 · 排车签收',
      title: '排车发运、制单与签收',
      subtitle: '历史单据冻结原条款；少收时好货退回与在途货损分开算账',
      statusLabel: !t2.financialRowsActive ? '已撤单停用' : t2.shortageCartons > 0 ? `少收 ${t2.shortageCartons} 箱` : '正常签收',
      statusTone: !t2.financialRowsActive ? 'danger' : t2.shortageCartons > 0 ? 'warning' : 'ok',
      locked: t5.isAnyLockActive,
      lockSource: t5.activeLockSources[0],
      roles: ['sales', 'assistant', 'supply_chain'],
      topicId: '2',
      rules: [
        '排车导出提货单与送货单后，购方名称与执行单价自动冻结，不受后续改名或调价影响。',
        '送货单面向客户自动隐藏司机身份证号（显示 /），保护隐私。',
        '客户少收时：好货退回同步退还采购额度；在途货损锁死采购实提额度，通过物流赔付冲回损失。',
      ],
      waterline: {
        summary: `实收 ${t2.receivedCartons} / 实提 ${t2.dispatchedCartons} 箱`,
        segments: [
          { id: 'recv', label: '实收', ratio: t2.dispatchedCartons > 0 ? t2.receivedCartons / t2.dispatchedCartons : 0, tone: 'ok' },
          { id: 'short', label: '少收', ratio: t2.dispatchedCartons > 0 ? t2.shortageCartons / t2.dispatchedCartons : 0, tone: 'warning' },
        ],
      },
      fullMetrics: [
        { label: '本单实收', value: `${formatQuantity(t2.receivedTons, { scale: 3, unit: '吨' })}（${t2.receivedCartons} 箱）`, isNumeric: true },
        { label: '协同进度', value: `${t5.pactaProjection.statementStatus} · ${t4.pactaZeroAmountStatus.alphaInvoiceStatus}` },
      ],
      zeroAmountMetrics: [
        { label: '本单实收', value: `${formatQuantity(t2.receivedTons, { scale: 3, unit: '吨' })}（${t2.receivedCartons} 箱）`, isNumeric: true },
        { label: '财务微状态', value: `${t5.pactaProjection.statementStatus} · ${t5.pactaProjection.paymentStatus}` },
      ],
      liveLocation: {
        app: 'pacta',
        appLabel: 'Pacta 合同履约',
        roleSummary: '由业务员与供应链在 Pacta 订单管理、制单台完成发运与签收',
        pagePath: 'Pacta 订单管理 / 制单台 / FormDesk',
        actions: [
          { label: '前往真实工作区：Pacta 订单管理', app: 'pacta', href: '/trada/pacta/?view=orders' },
          { label: '前往真实工作区：Pacta 制单台', app: 'pacta', href: '/trada/pacta/?view=draft' },
          { label: '前往真实工作区：FormDesk 制单', app: 'formdesk', href: '/trada/formdesk/' },
        ],
      },
    },
    {
      id: 'ov-pacta-costs',
      app: 'pacta',
      domain: 'cost',
      code: '第 5 步 · 业务费用',
      title: '同车运费与业务费用分摊',
      subtitle: '先切出表外拼车，再按实收吨位精确分摊到分；跨月用差额追平',
      statusLabel: !t3.includedInCompanyCost ? '非我方承担' : state.topic3.mayReconciled ? '已跨月核平' : '预估分摊中',
      statusTone: !t3.includedInCompanyCost ? 'neutral' : state.topic3.mayReconciled ? 'ok' : 'info',
      locked: state.topic5.locks.businessCostReconciled || t5.estimatedFreightLockedOnConfirm,
      lockSource: '业务费用已实绩对账',
      roles: ['sales', 'supply_chain', 'finance'],
      topicId: '3',
      rules: [
        '同车拼装表外货时，先把外部吨位对应的运费切出去，绝不让本公司订单多背成本。',
        '按实收吨位精准分摊到整分，1 分钱尾差按稳定顺序归属，总额严丝合缝。',
        '上月已锁账时，下月运费实绩变动只补记当月差额，绝不倒改上月历史报表。',
      ],
      fullMetrics: [
        { label: '本司有效费用', value: formatMoney(t3.companyEffectiveCny, { currency: 'CNY' }), isNumeric: true },
        { label: '本单分摊额', value: formatMoney(t3.alphaOrderFullCycleCostCny, { currency: 'CNY' }), isNumeric: true },
      ],
      zeroAmountMetrics: [
        { label: '费用类型', value: t3.costTypeLabel },
        { label: '挂靠方式', value: state.topic3.allocationScope === 'order_allocated' ? '按订单分摊' : '仅挂合同' },
      ],
      liveLocation: {
        app: 'pacta',
        appLabel: 'Pacta / Richer',
        roleSummary: '业务端在 Pacta 登记费用，财务在 Richer 履约核算完成分摊与对账',
        pagePath: 'Pacta 业务费用 / Richer 履约核算',
        actions: [
          { label: '前往真实工作区：Pacta 业务费用', app: 'pacta', href: '/trada/pacta/?view=costs' },
          { label: '前往真实工作区：Richer 履约核算', app: 'richer', href: '/trada/richer/?view=fulfillmentCosting' },
        ],
      },
    },
    {
      id: 'ov-pacta-invoice',
      app: 'pacta',
      domain: 'invoice',
      code: '第 6 步 · 业务交票',
      title: '按单交票协同（业务零金额）',
      subtitle: '只识别 8 项票头信息与开票状态，不显示单价、税额与金额',
      statusLabel: t4.pactaZeroAmountStatus.alphaInvoiceStatus,
      statusTone: t4.pactaZeroAmountStatus.alphaInvoiceStatus === '已开票' ? 'ok' : 'info',
      roles: ['sales', 'assistant'],
      topicId: '4',
      rules: [
        '业务端交票界面物理隔离所有金额列，仅展示发票号、购销方等 8 项基础票头。',
        '发票原件严格按提交人本人私有隔离，其他人（包括直属主管）也无法查看下属原件。',
        '财务退回发票时只推送标准退回原因，杜绝备注文字里泄露金额。',
      ],
      fullMetrics: [
        { label: '业务侧可见', value: '零金额视图（仅票头与进度）', tone: 'muted' },
        { label: '本单开票进度', value: t4.pactaZeroAmountStatus.alphaInvoiceStatus },
      ],
      zeroAmountMetrics: [
        { label: '可见范围', value: '仅 8 项票头 · 本人原件隔离' },
        { label: '当前进度', value: t4.pactaZeroAmountStatus.alphaInvoiceStatus },
      ],
      liveLocation: {
        app: 'pacta',
        appLabel: 'Pacta 合同履约',
        roleSummary: '由业务员在 Pacta 发票提交页上传发票并跟踪核验状态',
        pagePath: 'Pacta 发票提交',
        note: '发票提交列表按提交人本人隔离，打开后仅展示您本人提交的真实记录。',
        actions: [
          { label: '前往真实工作区：Pacta 发票提交', app: 'pacta', href: '/trada/pacta/?view=invoices' },
        ],
      },
    },

    // 泳道 3：Richer 管理会计
    {
      id: 'ov-richer-invoice',
      app: 'richer',
      domain: 'invoice',
      code: '第 7 步 · 财务入票',
      title: '财务发票账本与多对多拆挂',
      subtitle: '实时接收业务交票，按未票余额拆分入账，红冲受已收款额保护',
      statusLabel: t4.redInvoiceBlockedReason ? '红冲已拦截' : state.topic4.invoiceVoided ? '已作废' : state.topic4.financeAction === 'booked' ? '已拆挂入账' : '待财务核验',
      statusTone: t4.redInvoiceBlockedReason ? 'danger' : state.topic4.financeAction === 'booked' ? 'ok' : 'warning',
      roles: ['finance'],
      topicId: '4',
      rules: [
        '一张发票可按未开票余额拆挂给多笔订单，也可多张发票对应同一笔订单。',
        '红字发票冲销不能把蓝票净额冲到低于已核销收款额，防止收款倒挂。',
        '发票作废后，原本扣减的订单未票余额自动全额回退。',
      ],
      waterline: {
        summary: `已开票 ${formatMoney(t4.effectiveNetInvoiceCny, { currency: 'CNY', scale: 0 })} / 应结 ${formatMoney(t4.totalRelatedSettledCny, { currency: 'CNY', scale: 0 })}`,
        segments: [
          {
            id: 'invoiced',
            label: '已开票',
            ratio: t4.totalRelatedSettledCny > 0 ? Math.min(1, t4.effectiveNetInvoiceCny / t4.totalRelatedSettledCny) : 0,
            tone: 'info',
          },
        ],
      },
      fullMetrics: [
        { label: '有效净票额', value: formatMoney(t4.effectiveNetInvoiceCny, { currency: 'CNY' }), isNumeric: true },
        { label: '本单未票余额', value: formatMoney(t4.allocations[0]!.unbilledBalanceCny, { currency: 'CNY' }), isNumeric: true },
      ],
      zeroAmountMetrics: [
        { label: '财务开票状态', value: t4.pactaZeroAmountStatus.alphaInvoiceStatus },
      ],
      liveLocation: {
        app: 'richer',
        appLabel: 'Richer 管理会计',
        roleSummary: '由财务团队在 Richer 应收应付 > 发票管理核验与拆挂',
        pagePath: 'Richer 发票管理',
        actions: [
          { label: '前往真实工作区：Richer 发票管理', app: 'richer', href: '/trada/richer/?view=finance&subview=invoices' },
        ],
      },
    },
    {
      id: 'ov-richer-settle',
      app: 'richer',
      domain: 'settlement',
      code: '第 8 步 · 对账锁账',
      title: '打包对账、核销与反向锁账',
      subtitle: '确认对账或收款后自动反向锁死业务改单，但始终放行补传签收单',
      statusLabel: t5.isAnyLockActive ? `已锁账（${t5.activeLockSources.length} 项）` : '未锁账',
      statusTone: t5.isAnyLockActive ? 'warning' : 'ok',
      locked: t5.isAnyLockActive,
      lockSource: '反向保护上游订单不被误改',
      roles: ['finance', 'sales'],
      topicId: '5',
      rules: [
        '同一往来主体、同一币种的多笔合同货款与费用，可打包进同一张账期对账单。',
        '无论先收款后开票还是先开票后收款，可核销金额自动封顶防超收。',
        '触发 5 类财务锁中任意一项，上游业务删改自动拦截，但补传签收单永远绿灯放行。',
      ],
      waterline: {
        summary: `已核销 ${formatMoney(t5.actualAppliedPaymentCny, { currency: 'CNY', scale: 0 })} / 对账 ${formatMoney(t5.statementTotalCny, { currency: 'CNY', scale: 0 })}`,
        segments: [
          {
            id: 'paid',
            label: '已核销',
            ratio: t5.statementTotalCny > 0 ? Math.min(1, t5.actualAppliedPaymentCny / t5.statementTotalCny) : 0,
            tone: 'ok',
          },
        ],
      },
      fullMetrics: [
        { label: '对账总额', value: formatMoney(t5.statementTotalCny, { currency: 'CNY' }), isNumeric: true },
        { label: '剩余应收敞口', value: formatMoney(t5.remainingReceivableCny, { currency: 'CNY' }), isNumeric: true },
      ],
      zeroAmountMetrics: [
        { label: '对账状态', value: t5.pactaProjection.statementStatus },
        { label: '收付状态', value: t5.pactaProjection.paymentStatus },
      ],
      liveLocation: {
        app: 'richer',
        appLabel: 'Richer 管理会计',
        roleSummary: '由财务团队在 Richer 完成对账确认与收付款核销',
        pagePath: 'Richer 账期对账单 / 收付款核销',
        actions: [
          { label: '前往真实工作区：Richer 账期对账单', app: 'richer', href: '/trada/richer/?view=finance&subview=statements' },
          { label: '前往真实工作区：Richer 收付款核销', app: 'richer', href: '/trada/richer/?view=finance&subview=payments' },
        ],
      },
    },
    {
      id: 'ov-richer-profit',
      app: 'richer',
      domain: t6.globalSummaryCurrencyMode === 'MIXED' ? 'currency' : 'settlement',
      code: '第 9 步 · 经营毛利',
      title: '三层分币种经营毛利核算',
      subtitle: '签约预计 → 履约快照 → 月度核实，缺价/未锁汇显 —，异币严禁混加',
      statusLabel: l2.grossMarginCny === null ? '缺价保护 —' : t6.globalSummaryCurrencyMode === 'MIXED' ? '多币种分列' : '人民币核算',
      statusTone: l2.grossMarginCny === null ? 'danger' : t6.globalSummaryCurrencyMode === 'MIXED' ? 'warning' : 'ok',
      currencyTag: t6.globalSummaryCurrencyMode === 'MIXED' ? 'CNY + USD' : 'CNY',
      roles: ['finance'],
      topicId: '6',
      rules: [
        '按签约预计、履约快照、月度核实三层推进，清晰看懂利润从预估到落袋的变化。',
        '单笔分摊运费与合同级杂费严格分账，绝不会把同一笔运费扣两次。',
        '遇到缺采购单价、未定价入库或外币未锁汇时统一显示 —，严禁补 0 虚增利润。',
      ],
      fullMetrics: [
        {
          label: '履约快照毛利',
          value: l2.grossMarginCny === null ? MISSING_VALUE : formatMoney(l2.grossMarginCny, { currency: 'CNY' }),
          tone: l2.grossMarginCny === null ? 'danger' : 'ok',
          isNumeric: true,
        },
        {
          label: '毛利率 / 异币',
          value:
            l2.grossMarginRate === null
              ? MISSING_VALUE
              : l2.foreignCurrencyCostUsd
                ? `${formatPercent(l2.grossMarginRate, { scale: 2, input: 'percent' })} · 另含 500 USD`
                : formatPercent(l2.grossMarginRate, { scale: 2, input: 'percent' }),
          isNumeric: true,
        },
      ],
      zeroAmountMetrics: [
        { label: '查看权限', value: '仅财务与授权管理层可见', tone: 'muted' },
      ],
      liveLocation: {
        app: 'richer',
        appLabel: 'Richer 管理会计',
        roleSummary: '由财务与管理层在 Richer 经营透视与配货毛利看板查阅',
        pagePath: 'Richer 经营透视 / 配货与毛利看板',
        actions: [
          { label: '前往真实工作区：Richer 经营透视', app: 'richer', href: '/trada/richer/?view=analysis' },
          { label: '前往真实工作区：Richer 配货与毛利看板', app: 'richer', href: '/trada/richer/?view=allocationMatrix' },
        ],
      },
    },
  ]
}
