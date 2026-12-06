import { formatMoney, formatPercent, formatQuantity, MISSING_VALUE } from '@trada/ui/format'
import type {
  BusinessCostType,
  InvoiceReturnReasonCode,
  LineageNodeData,
  SandboxState,
} from './types'

export const UNIT_WEIGHT_KG = 25
export const CARTONS_PER_TON = 1000 / UNIT_WEIGHT_KG // 40 箱 = 1.000 吨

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
  wrong_amount: '票面勾稽不符（标准码 · 零金额）',
  wrong_counterparty: '购销主体不符',
  unclear_attachment: '原件不清晰或残缺',
  duplicate_invoice: '重复提交发票',
  missing_delivery_proof: '缺少对应签收单据',
  period_mismatch: '开票账期不符',
}

export const CASE_MASTER_DATA = {
  ownEntity: { code: 'FE-000001', name: '广荟食品' },
  goodsSupplier: { code: 'FE-000012', name: '恒天然贸易' },
  logisticsSupplier: { code: 'FE-000035', name: '沪通冷链' },
  customerGroup: { code: 'FG-000008', name: '烘焙连锁集团' },
  customerAlpha: { code: 'FE-000021', name: '华东烘焙' },
  customerBeta: { code: 'FE-000022', name: '华南餐饮' },
  product: { name: '安佳无盐黄油 25kg/箱', unitWeightKg: UNIT_WEIGHT_KG },
  inventoryWarehouse: '上海洋山冷库（库存仓）',
  customerLocations: '苏州中心仓 / 广州配送站（客户地点）',
} as const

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
      shortageCartons: 40,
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
      externalTons: 10,
      aprilLocked: true,
      mayReconciled: true,
      mayActualCompanyCny: 7500,
      equalThreeWayTest: false,
    },
    topic4: {
      submittedBySales: true,
      financeAction: 'booked',
      returnReason: 'wrong_tax_id',
      allocMode: 'manual',
      manualAlphaAmountCny: 800000,
      redInvoiceAmountCny: 0,
      invoiceVoided: false,
    },
    topic5: {
      includeAlphaOrder: true,
      includeBetaOrder: true,
      includeEstimatedFreight: true,
      statementConfirmed: true,
      paymentScenario: 'regular_partial',
      paymentAmountCny: 600000,
      unbilledDirectPaidCny: 400000,
      locks: {
        statementConfirmed: true,
        paymentAllocated: true,
        verifiedProfitDeclared: false,
        specialDocConfirmed: false,
        businessCostReconciled: true,
      },
      lastPactaAction: null,
    },
    topic6: {
      activeLayer: 'L2',
      highlightAntiDoubleCount: true,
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
 * Exact replica of Trada Hamilton largest-remainder allocation in integer cents
 * with 0.1kg integer weight precision and lexicographical `lineKey` tie-breaker.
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
  frameworkAgreedTons: number
  frameworkAllocatedTons: number
  frameworkRemainingTons: number
  overrideExcludedFromFramework: boolean
  purchaseAgreedTons: number
  purchasePreAllocatedTons: number
  purchaseFlexOpenTons: number
  purchaseDispatchedTons: number
  purchaseRemainingTons: number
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
}

export function computeTopic1(state: SandboxState['topic1']): Topic1Result {
  const frameworkAgreedTons = 120
  const alphaBaseTons = 60
  const betaBaseTons = 30
  const incrementalAddendumTons = state.addendumMode === 'incremental' ? 20 : 0
  // Framework pool excludes `override` addenda to prevent double counting.
  const frameworkAllocatedTons = alphaBaseTons + betaBaseTons + incrementalAddendumTons
  const frameworkRemainingTons = round3(frameworkAgreedTons - frameworkAllocatedTons)

  const purchaseAgreedTons = 100
  const purchasePreAllocatedTons = alphaBaseTons + betaBaseTons // 90t locked by supply links
  const purchaseFlexOpenTons = round3(purchaseAgreedTons - purchasePreAllocatedTons) // 10t flex open

  const basePriceCny = 48000
  const revisedPriceCny = 50000
  const saleAlphaLockedBatchTons = 10
  const saleAlphaLockedBatchPriceCny = basePriceCny // locked batches never re-priced
  const saleAlphaInTransitTons = 25
  const saleAlphaInTransitPriceCny =
    state.addendumMode === 'override' && state.retroactiveInTransit ? revisedPriceCny : basePriceCny
  const saleAlphaEffectiveTons = alphaBaseTons + incrementalAddendumTons
  const saleAlphaEffectivePriceCny = state.addendumMode === 'override' ? revisedPriceCny : basePriceCny

  let directOrderBlockedReason: string | null = null
  if (state.attemptTarget === 'framework_parent') {
    directOrderBlockedReason =
      '拦截：框架合同（document_nature = framework）禁止直挂订单、禁止建配货预占、禁止进入跨合同自动顺延池，请先拆分正式可执行子合同。'
  } else if (state.attemptTarget === 'override_addendum') {
    directOrderBlockedReason =
      '拦截：修订补充协议（addendum_mode = override）仅回写父合同条款，禁止直挂订单或重复计入额度池，请挂载至父合同 FC-2001。'
  }

  // Whole-carton tail consolidation demo: 25.012t remaining -> floor(25012 / 25) = 1000 cartons + 12kg residual tail
  const baseRemainingTons = 25.012
  const baseWholeCartonsCap = Math.floor((baseRemainingTons * 1000) / UNIT_WEIGHT_KG) // 1000 cartons
  const residualTailKg = round3(baseRemainingTons * 1000 - baseWholeCartonsCap * UNIT_WEIGHT_KG) // 12 kg
  const orderCartons = Math.max(0, Math.trunc(state.orderCartons))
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

  const orderTons = round3(orderCartons / CARTONS_PER_TON)
  const saleAlphaUnshippedRemainingTons = round3(
    saleAlphaEffectiveTons - saleAlphaLockedBatchTons - saleAlphaInTransitTons,
  )

  // Supply mode impact on purchase contract FC-1001
  const purchaseDispatchedTons =
    state.supplyMode === 'inventory_cost_trace'
      ? 16 // Only Beta's direct 16t consumes FC-1001; inventory_cost_trace never double-deducts FC-1001
      : round3(16 + orderTons)
  const purchaseRemainingTons = round3(purchaseAgreedTons - purchaseDispatchedTons)

  const mwacUnitCostCny = state.mwacHasUnpricedInbound ? null : 40100
  const supplyImpactNote =
    state.supplyMode === 'direct'
      ? '直发模式：本批发运按实提箱/吨正常扣减上游采购合同 FC-1001 额度并生成采购应付。'
      : state.supplyMode === 'inventory_cost_trace'
        ? '备库溯源模式（inventory_cost_trace）：在合同额度扣减、配货矩阵余量与 Richer 应付拉取三处全部过滤排除，FC-1001 额度纹丝不动，仅继承原备库采购单价 40,000.00 CNY/吨。'
        : state.mwacHasUnpricedInbound
          ? '混放池 MWAC 已熔断：仓库池混入未定价入库行，has_unpriced_inbound = true，running_mwac_unit_cost = null（显示 —，严禁按 0 算成本）。'
          : '混放池 MWAC 正常：按 (上海洋山冷库, 安佳黄油, CNY, 含税) 四元组移动加权均价 40,100.00 CNY/吨 结转成本。'

  return {
    frameworkAgreedTons,
    frameworkAllocatedTons,
    frameworkRemainingTons,
    overrideExcludedFromFramework: state.addendumMode === 'override',
    purchaseAgreedTons,
    purchasePreAllocatedTons,
    purchaseFlexOpenTons,
    purchaseDispatchedTons,
    purchaseRemainingTons,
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
  frozenPurchaseUnitPriceCny: number
  saleContractDeductedCartons: number
  saleContractRestoredCartons: number
  purchaseContractDeductedCartons: number
  purchaseContractRestoredCartons: number
  saleRevenueCny: number
  purchaseCostCny: number
  unrecoveredDamageLossCny: number
  damageClaimOffsetCny: number
  deletedReason: string | null
  financialRowsActive: boolean
  lifecycleNote: string
}

export function computeTopic2(state: SandboxState['topic2']): Topic2Result {
  const dispatchedCartons = 1000
  const dispatchedTons = round3(dispatchedCartons / CARTONS_PER_TON) // 25.000t
  const effectiveShortage =
    state.stage === 'received' ? Math.min(Math.max(0, Math.trunc(state.shortageCartons)), dispatchedCartons) : 0
  const shortageTons = round3(effectiveShortage / CARTONS_PER_TON)
  const receivedCartons = dispatchedCartons - effectiveShortage
  const receivedTons = round3(receivedCartons / CARTONS_PER_TON)

  const pdfGenerated = state.stage === 'dispatched_pdf' || state.stage === 'received'
  const frozenBuyerName = CASE_MASTER_DATA.customerAlpha.name
  const liveFolioBuyerName = state.folioEntityRenamed ? '华东烘焙（更名后）' : frozenBuyerName
  const frozenSaleUnitPriceCny = 48000
  const liveParentSaleUnitPriceCny = state.parentPriceRevised ? 50000 : 48000
  const frozenPurchaseUnitPriceCny = 40000

  // Decoupled sales vs purchase variance restoration matrix
  let saleContractDeductedCartons = dispatchedCartons
  let saleContractRestoredCartons = 0
  let purchaseContractDeductedCartons = dispatchedCartons
  let purchaseContractRestoredCartons = 0
  let unrecoveredDamageLossCny = 0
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
      purchaseContractDeductedCartons = receivedCartons
      purchaseContractRestoredCartons = effectiveShortage
    } else {
      // damaged_loss: purchase contract stays locked at full dispatched qty
      purchaseContractDeductedCartons = dispatchedCartons
      purchaseContractRestoredCartons = 0
      const grossDamageCost = round2(shortageTons * frozenPurchaseUnitPriceCny)
      damageClaimOffsetCny = round2(Math.min(Math.max(0, state.damageClaimAmountCny), grossDamageCost))
      unrecoveredDamageLossCny = round2(grossDamageCost - damageClaimOffsetCny)
    }
  }

  const financialRowsActive = state.lifecycle === 'active'
  const deletedReason = state.lifecycle === 'active' ? null : 'batch_cancelled'

  const saleBillableTons = state.stage === 'received' ? receivedTons : dispatchedTons
  const purchaseBillableTons =
    state.stage === 'received' && state.returnDisposition === 'reusable' ? receivedTons : dispatchedTons

  const saleRevenueCny = financialRowsActive ? round2(saleBillableTons * frozenSaleUnitPriceCny) : 0
  const purchaseCostCny = financialRowsActive ? round2(purchaseBillableTons * frozenPurchaseUnitPriceCny) : 0

  const lifecycleNote =
    state.lifecycle === 'active'
      ? '批次处于活跃履约态，Richer executions 财务衍生行实时生效。'
      : state.lifecycle === 'cancelled'
        ? '批次已作废撤单：打标 deleted_reason = batch_cancelled，关联财务衍生行全部逻辑停用并回补额度。'
        : state.lifecycle === 'recycle_bin'
          ? '批次位于回收站：保留审计快照，下游财务行维持关闭。'
          : '已从回收站恢复单据档案：因历史标记 deleted_reason = batch_cancelled，系统严格禁止财务衍生行死灰复燃，须重新确认发运建账。'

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
    purchaseContractRestoredCartons: financialRowsActive ? purchaseContractRestoredCartons : dispatchedCartons,
    saleRevenueCny,
    purchaseCostCny,
    unrecoveredDamageLossCny: financialRowsActive ? unrecoveredDamageLossCny : 0,
    damageClaimOffsetCny: financialRowsActive ? damageClaimOffsetCny : 0,
    deletedReason,
    financialRowsActive,
    lifecycleNote,
  }
}

export interface CostEntryRow {
  id: string
  date: string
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
  headerDealIdDisplay: string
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
}

export function computeTopic3(state: SandboxState['topic3']): Topic3Result {
  const costTypeLabel = BUSINESS_COST_TYPE_LABELS[state.costType]
  const includedInCompanyCost = state.borneBy === 'company'

  const targets: HamiltonTarget[] = state.equalThreeWayTest
    ? [
        { lineKey: 'line:FL-001', orderCode: 'PD-000201', dealLabel: '归组 Alpha', weightDeciKg: 100000 },
        { lineKey: 'line:FL-002', orderCode: 'PD-000202', dealLabel: '归组 Beta', weightDeciKg: 100000 },
        { lineKey: 'line:FL-003', orderCode: 'PD-000203', dealLabel: '归组 Gamma', weightDeciKg: 100000 },
      ]
    : [
        { lineKey: 'line:FL-101', orderCode: 'PD-000101', dealLabel: '归组 Alpha', weightDeciKg: 240000 },
        { lineKey: 'line:FL-102', orderCode: 'PD-000102', dealLabel: '归组 Beta', weightDeciKg: 160000 },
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
      entryType: 'estimate',
      storedAmountCny: centsToAmount(companyEstimateCents),
      signedEffectCny: centsToAmount(companyEstimateCents),
      runningEffectiveCny: centsToAmount(companyEstimateCents),
      note: '4月录预估（非负入账）',
    },
  ]

  let effectiveCents = companyEstimateCents
  if (state.mayReconciled && !state.equalThreeWayTest) {
    effectiveCents = companyEstimateCents + mayActualCompanyCents - companyEstimateCents
    entries.push(
      {
        id: 'entry-act',
        date: '05-12',
        entryType: 'actual',
        storedAmountCny: centsToAmount(mayActualCompanyCents),
        signedEffectCny: centsToAmount(mayActualCompanyCents),
        runningEffectiveCny: null,
        note: '5月实绩确认（非负入账）',
      },
      {
        id: 'entry-off',
        date: '05-12',
        entryType: 'offset',
        storedAmountCny: centsToAmount(companyEstimateCents),
        signedEffectCny: -centsToAmount(companyEstimateCents),
        runningEffectiveCny: centsToAmount(effectiveCents),
        note: '5月全额冲抵预估（库内存正数，算式减扣）',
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
    // contract_only: no per-order allocation rows, stays at contract/deal level to avoid double counting
    ledgerRows = []
  }

  const totalMayCrossMonthDeltaCny = round2(ledgerRows.reduce((sum, row) => sum + row.mayDeltaCny, 0))
  const headerDealIdDisplay = state.allocationScope === 'order_allocated' ? '—' : 'DEAL-ALPHA'

  return {
    costTypeLabel,
    includedInCompanyCost,
    headerDealIdDisplay,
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
  }
}

export interface Topic4Result {
  pactaEightHeaderFields: ReadonlyArray<{ label: string; value: string }>
  pactaZeroAmountStatus: {
    alphaInvoiceStatus: '未开票' | '部分开票' | '已开票'
    betaInvoiceStatus: '未开票' | '部分开票' | '已开票'
    returnCodeMessage: string | null
  }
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
}

export function computeTopic4(state: SandboxState['topic4']): Topic4Result {
  const alphaSettled = 1152000 // 24t * 48,000
  const betaSettled = 784000 // 16t * 49,000
  const invoiceGrossCny = 1200000
  const invoiceNetWithoutTaxCny = round2(invoiceGrossCny / 1.13) // 1,061,946.90
  const invoiceTaxCny = round2(invoiceGrossCny - invoiceNetWithoutTaxCny) // 138,053.10
  const paidOnInvoiceCny = 600000

  const requestedRed = Math.max(0, round2(state.redInvoiceAmountCny))
  const isBookedAndActive = state.submittedBySales && state.financeAction === 'booked' && !state.invoiceVoided

  let redInvoiceBlockedReason: string | null = null
  let appliedRed = 0
  if (isBookedAndActive && requestedRed > 0) {
    const candidateNet = round2(invoiceGrossCny - requestedRed)
    if (candidateNet < paidOnInvoiceCny) {
      redInvoiceBlockedReason = `409 拦截：红冲后蓝票净额（${formatMoney(candidateNet, { currency: 'CNY' })}）低于已核销收付款额（${formatMoney(paidOnInvoiceCny, { currency: 'CNY' })}），请先反核销水单后再红冲。`
    } else {
      appliedRed = requestedRed
    }
  }

  const effectiveNetInvoiceCny = isBookedAndActive ? round2(invoiceGrossCny - appliedRed) : 0

  let alphaAlloc = 0
  let betaAlloc = 0
  if (effectiveNetInvoiceCny > 0) {
    if (state.allocMode === 'manual') {
      const clampedAlpha = Math.min(Math.max(0, round2(state.manualAlphaAmountCny)), Math.min(alphaSettled, effectiveNetInvoiceCny))
      alphaAlloc = clampedAlpha
      betaAlloc = round2(Math.min(betaSettled, Math.max(0, effectiveNetInvoiceCny - clampedAlpha)))
    } else if (state.allocMode === 'auto_unbilled_weight') {
      const totalSettled = alphaSettled + betaSettled
      alphaAlloc = round2((effectiveNetInvoiceCny * alphaSettled) / totalSettled)
      betaAlloc = round2(effectiveNetInvoiceCny - alphaAlloc)
    } else {
      // contract_pre_invoice: pre-invoice pushed down to FC-2001 first, remainder to FC-2002
      alphaAlloc = round2(Math.min(alphaSettled, effectiveNetInvoiceCny))
      betaAlloc = round2(Math.min(betaSettled, Math.max(0, effectiveNetInvoiceCny - alphaAlloc)))
    }
  }

  const alphaUnbilled = round2(alphaSettled - alphaAlloc)
  const betaUnbilled = round2(betaSettled - betaAlloc)

  const statusFor = (alloc: number, settled: number): '未开票' | '部分开票' | '已开票' => {
    if (alloc <= 0) return '未开票'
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

  return {
    pactaEightHeaderFields,
    pactaZeroAmountStatus: {
      alphaInvoiceStatus: alphaStatus,
      betaInvoiceStatus: betaStatus,
      returnCodeMessage:
        state.submittedBySales && state.financeAction === 'returned'
          ? `退回标准码：${INVOICE_RETURN_REASON_LABELS[state.returnReason]}（禁自由文本夹带金额）`
          : null,
    },
    invoiceGrossCny,
    invoiceNetWithoutTaxCny,
    invoiceTaxCny,
    paidOnInvoiceCny,
    redInvoiceAmountCny: appliedRed,
    redInvoiceBlockedReason,
    effectiveNetInvoiceCny,
    allocations: [
      {
        orderCode: 'PD-000101',
        dealLabel: '归组 Alpha · FC-2001',
        settledTaxIncludedCny: alphaSettled,
        allocatedInvoiceCny: alphaAlloc,
        unbilledBalanceCny: alphaUnbilled,
        statusLabel: alphaStatus,
      },
      {
        orderCode: 'PD-000102',
        dealLabel: '归组 Beta · FC-2002',
        settledTaxIncludedCny: betaSettled,
        allocatedInvoiceCny: betaAlloc,
        unbilledBalanceCny: betaUnbilled,
        statusLabel: betaStatus,
      },
    ],
  }
}

export interface Topic5Result {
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
    httpStatus: 200 | 409
    message: string
    redactedCount: number
  } | null
}

export function computeTopic5(state: SandboxState['topic5']): Topic5Result {
  const alphaOrderAmt = 1152000
  const betaOrderAmt = 784000
  const estimatedFreightAmt = 7500

  let statementTotalCny = 0
  let includedItemsCount = 0
  if (state.includeAlphaOrder) {
    statementTotalCny += alphaOrderAmt
    includedItemsCount += 1
  }
  if (state.includeBetaOrder) {
    statementTotalCny += betaOrderAmt
    includedItemsCount += 1
  }
  if (state.includeEstimatedFreight) {
    statementTotalCny += estimatedFreightAmt
    includedItemsCount += 1
  }

  const estimatedFreightLockedOnConfirm = state.includeEstimatedFreight && state.statementConfirmed

  // Dual-path anti-overcollection cap math:
  // Order receivable = 1,000,000 (clean demo) or statementTotalCny; use 1,000,000 benchmark in unbilled_then_invoiced scenario
  let invoiceFaceNetCny = 1000000
  let orderRemainingOpenClaimCny = statementTotalCny
  let dualPathInvoiceAllocCapCny = statementTotalCny
  let prepaymentPoolRemainingCny = 0

  if (state.paymentScenario === 'unbilled_then_invoiced') {
    const orderTotal = 1000000
    const directPaid = Math.min(Math.max(0, round2(state.unbilledDirectPaidCny)), orderTotal)
    invoiceFaceNetCny = 1000000
    orderRemainingOpenClaimCny = round2(orderTotal - directPaid)
    // min(invoiceUnpaidNet, Σ min(orderNetShareInInvoice, orderRemainingOpenClaim))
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

  const baseReceivable =
    state.paymentScenario === 'unbilled_then_invoiced'
      ? Math.max(0, round2(1000000 - Math.min(1000000, Math.max(0, state.unbilledDirectPaidCny)) - actualAppliedPaymentCny))
      : Math.max(0, round2(statementTotalCny - actualAppliedPaymentCny))

  const activeLockSources: string[] = []
  if (state.locks.statementConfirmed || state.statementConfirmed) activeLockSources.push('对账单已确认')
  if (state.locks.paymentAllocated && actualAppliedPaymentCny > 0) activeLockSources.push('票款已核销')
  if (state.locks.verifiedProfitDeclared) activeLockSources.push('月度核实利润已封账')
  if (state.locks.specialDocConfirmed) activeLockSources.push('特殊单已确认')
  if (state.locks.businessCostReconciled || estimatedFreightLockedOnConfirm) activeLockSources.push('费用已实绩对账')

  const isAnyLockActive = activeLockSources.length > 0

  let pactaActionFeedback: Topic5Result['pactaActionFeedback'] = null
  if (state.lastPactaAction === 'upload_pod') {
    pactaActionFeedback = {
      allowed: true,
      httpStatus: 200,
      message: '200 放行：补传签收单附件不改动发运数量、单价或结算事实，即便下游已全量锁账也始终允许上传。',
      redactedCount: 0,
    }
  } else if (state.lastPactaAction) {
    const actionLabelMap: Record<Exclude<NonNullable<SandboxState['topic5']['lastPactaAction']>, 'upload_pod'>, string> = {
      edit_qty: '修改实收箱数',
      delete_order: '删除发运订单',
      edit_cost: '修改业务费用金额',
      delete_contract: '删除上游合同',
    }
    const label = actionLabelMap[state.lastPactaAction]
    if (isAnyLockActive) {
      pactaActionFeedback = {
        allowed: false,
        httpStatus: 409,
        message: `409 财务锁账拦截：无法「${label}」，命中 ${activeLockSources.length} 项下游财务锁（${activeLockSources.join(' / ')}）。Pacta 端已自动脱敏财务单号与金额（redactedCount: ${activeLockSources.length}）。`,
        redactedCount: activeLockSources.length,
      }
    } else {
      pactaActionFeedback = {
        allowed: true,
        httpStatus: 200,
        message: `200 允许执行：当前无活跃财务锁，「${label}」可正常提交。`,
        redactedCount: 0,
      }
    }
  }

  return {
    statementTotalCny,
    includedItemsCount,
    estimatedFreightLockedOnConfirm,
    invoiceFaceNetCny,
    orderRemainingOpenClaimCny,
    dualPathInvoiceAllocCapCny,
    actualAppliedPaymentCny,
    paymentCapClamped,
    prepaymentPoolRemainingCny,
    remainingReceivableCny: baseReceivable,
    activeLockSources,
    isAnyLockActive,
    pactaProjection: {
      statementStatus: state.statementConfirmed ? '已对账' : includedItemsCount > 0 ? '草稿打包' : '未对账',
      paymentStatus:
        actualAppliedPaymentCny <= 0
          ? '未收款'
          : baseReceivable <= 0
            ? '已结清'
            : '部分收款',
      locked: isAnyLockActive,
    },
    pactaActionFeedback,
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
}

export function computeTopic6(state: SandboxState['topic6']): Topic6Result {
  const breakerReason = state.missingPurchaseUnitPrice
    ? '采购单价缺失 / 备库池含未定价入库（已熔断置 —，严禁补 0 虚增利润）'
    : state.purchaseUsdNoFxRate
      ? '采购币种 USD 与销售 CNY 异币且未填锁汇汇率（explicit_fx_rate = null，严禁跨币硬加）'
      : null

  const foreignUsd = state.includeForeignUsdCost ? 500 : null

  const buildLayer = (
    layer: 'L1' | 'L2' | 'L3',
    title: string,
    basisNote: string,
    tons: number,
    revenueCny: number,
    basePurchaseCostCny: number,
    orderAllocatedCostCny: number,
    crossMonthDeltaCny: number,
    contractOnlyCostCny: number,
  ): MarginLayerRow => {
    const purchaseCostCny = breakerReason ? null : basePurchaseCostCny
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
      revenueCny,
      purchaseCostCny,
      orderAllocatedCostCny,
      crossMonthDeltaCny,
      contractOnlyCostCny,
      grossMarginCny,
      grossMarginRate,
      breakerReason,
      foreignCurrencyCostUsd: foreignUsd,
    }
  }

  const layers: MarginLayerRow[] = [
    buildLayer(
      'L1',
      'L1 合同/配货计划预计',
      '按归组 Alpha 签约 60.000 吨与配货价测算（含税口径不一致时自动折不含税比对）',
      60,
      2880000,
      2400000,
      0,
      0,
      0,
    ),
    buildLayer(
      'L2',
      'L2 履约动态快照',
      '实收 24.000 吨；单笔快照已扣 4月运费 4,800，报表层仅追减 5月跨月费差 -300 与 contract_only 杂费 1,500',
      24,
      1152000,
      960000,
      4800,
      -300,
      1500,
    ),
    buildLayer(
      'L3',
      'L3 月度已核实利润申报',
      '全对账确认额 + 全实绩带凭证费用（4,500 运费 + 1,500 合同杂费）锁月封账',
      24,
      1152000,
      960000,
      4500,
      0,
      1500,
    ),
  ]

  const globalSummaryCurrencyMode =
    state.includeForeignUsdCost || state.purchaseUsdNoFxRate ? 'MIXED' : 'SINGLE_CNY'

  return {
    layers,
    globalSummaryCurrencyMode,
    antiDoubleCountNote:
      '防双计规则：order_allocated（4,800 CNY）已计入单笔 profit_snapshots；归组汇总层严格通过 isCompanyContractOnlyBusinessCost 仅扣减 contract_only（1,500 CNY）+ 跨月台账差额（-300 CNY），绝不重复扣除运费。',
  }
}

export function buildOverviewNodes(state: SandboxState): readonly LineageNodeData[] {
  const t1 = computeTopic1(state.topic1)
  const t2 = computeTopic2(state.topic2)
  const t3 = computeTopic3(state.topic3)
  const t4 = computeTopic4(state.topic4)
  const t5 = computeTopic5(state.topic5)
  const t6 = computeTopic6(state.topic6)
  const l2 = t6.layers[1]!

  return [
    // Lane 1: Folio
    {
      id: 'ov-folio-party',
      app: 'folio',
      domain: 'contract',
      code: 'FE-000001 / 12 / 21',
      title: '主体与集团主档',
      subtitle: '多选角色 + 供应商细分 · 集团非签约法人',
      statusLabel: '唯一主数据源',
      statusTone: 'info',
      roles: ['assistant', 'supply_chain', 'finance'],
      topicId: '1',
      fullMetrics: [
        { label: '我方主体', value: CASE_MASTER_DATA.ownEntity.name },
        { label: '下游集团', value: `${CASE_MASTER_DATA.customerGroup.name}（2法人）` },
      ],
      zeroAmountMetrics: [
        { label: '我方主体', value: CASE_MASTER_DATA.ownEntity.name },
        { label: '下游集团', value: '华东烘焙 / 华南餐饮' },
      ],
      liveLocation: {
        app: 'folio',
        appLabel: 'Folio（资料）',
        pagePath: 'Folio > 往来集团 / 往来主体 / 我方主体',
        physicalTables: 'folio.customer_groups / folio.counterparties / folio.own_entities',
        href: '/trada/folio/',
      },
    },
    {
      id: 'ov-folio-spec',
      app: 'folio',
      domain: 'contract',
      code: '25kg/箱 · 仓≠点',
      title: '产品规格与仓点隔离',
      subtitle: '40 箱 = 1.000 吨 · 库存仓与客户地点物理隔离',
      statusLabel: '换算基准',
      statusTone: 'neutral',
      roles: ['assistant', 'supply_chain', 'sales'],
      topicId: '1',
      fullMetrics: [
        { label: '库存仓', value: '上海洋山冷库' },
        { label: '客户地点', value: '苏州中心仓 / 广州配送站' },
      ],
      zeroAmountMetrics: [
        { label: '净重换算', value: '25 kg/箱（40 箱/吨）' },
        { label: '物理隔离', value: '库存仓 ≠ 客户地点' },
      ],
      liveLocation: {
        app: 'folio',
        appLabel: 'Folio（资料）',
        pagePath: 'Folio > 产品 / 仓库 / 印章与签名',
        physicalTables: 'folio.products / folio.locations / folio.signing_assets',
        href: '/trada/folio/',
      },
    },
    {
      id: 'ov-folio-contracts',
      app: 'folio',
      domain: 'contract',
      code: 'FC-1001 / FC-2001',
      title: '合同主档与补充协议',
      subtitle: state.topic1.addendumMode === 'incremental' ? '增量追加 +20t（可直挂订单）' : '修订调价至 50,000（禁直挂）',
      statusLabel: state.topic1.addendumMode === 'incremental' ? '增量协议' : '修订覆盖',
      statusTone: state.topic1.addendumMode === 'incremental' ? 'info' : 'warning',
      roles: ['sales', 'supply_chain', 'finance'],
      topicId: '1',
      waterline: {
        summary: `采余 ${formatQuantity(t1.purchaseRemainingTons, { scale: 3, trimZeros: true, unit: '吨' })} / 100 吨`,
        segments: [
          { id: 'used', label: '已发运', ratio: Math.min(1, t1.purchaseDispatchedTons / 100), tone: 'brand' },
          { id: 'flex', label: '机动敞口', ratio: 0.1, tone: 'info' },
        ],
      },
      fullMetrics: [
        { label: '采购主合同', value: '100.000 吨 · 40,000.00 CNY/吨', isNumeric: true },
        {
          label: 'Alpha 销售有效',
          value: `${formatQuantity(t1.saleAlphaEffectiveTons, { scale: 3, unit: '吨' })} · ${formatMoney(t1.saleAlphaEffectivePriceCny, { currency: 'CNY' })}`,
          isNumeric: true,
        },
      ],
      zeroAmountMetrics: [
        { label: '采购主合同', value: '100.000 吨（4,000 箱）', isNumeric: true },
        { label: 'Alpha 有效', value: formatQuantity(t1.saleAlphaEffectiveTons, { scale: 3, unit: '吨' }), isNumeric: true },
      ],
      liveLocation: {
        app: 'folio',
        appLabel: 'Folio / Pacta',
        pagePath: 'Folio > 合同  |  Pacta > 合同管理',
        physicalTables: 'folio.contracts / folio.contract_products / folio.contract_supply_links',
        href: '/trada/pacta/?view=contracts',
      },
    },

    // Lane 2: Pacta
    {
      id: 'ov-pacta-dispatch',
      app: 'pacta',
      domain: 'fulfillment',
      code: 'PD-000101 / PV-000088',
      title: '排车发运与同源 PDF',
      subtitle: '单价冻结快照 · 送货单身份证自动脱敏 /',
      statusLabel: t2.pdfGenerated ? '已出单冻结' : '待排车',
      statusTone: t2.pdfGenerated ? 'ok' : 'info',
      locked: t5.isAnyLockActive,
      lockSource: t5.activeLockSources[0],
      roles: ['sales', 'assistant', 'supply_chain'],
      topicId: '2',
      waterline: {
        summary: `实收 ${t2.receivedCartons} / 实提 ${t2.dispatchedCartons} 箱`,
        segments: [
          { id: 'recv', label: '实收', ratio: t2.receivedCartons / t2.dispatchedCartons, tone: 'ok' },
          { id: 'short', label: '少收', ratio: t2.shortageCartons / t2.dispatchedCartons, tone: 'warning' },
        ],
      },
      fullMetrics: [
        { label: '实收吨位', value: `${formatQuantity(t2.receivedTons, { scale: 3, unit: '吨' })}（${t2.receivedCartons} 箱）`, isNumeric: true },
        { label: '零金额协同', value: `${t5.pactaProjection.statementStatus} · ${t4.pactaZeroAmountStatus.alphaInvoiceStatus}` },
      ],
      zeroAmountMetrics: [
        { label: '实收吨位', value: `${formatQuantity(t2.receivedTons, { scale: 3, unit: '吨' })}（${t2.receivedCartons} 箱）`, isNumeric: true },
        { label: '财务微状态', value: `${t5.pactaProjection.statementStatus} · ${t5.pactaProjection.paymentStatus}` },
      ],
      liveLocation: {
        app: 'pacta',
        appLabel: 'Pacta（合同履约）',
        pagePath: 'Pacta > 订单管理 / 制单台',
        physicalTables: 'pacta.dispatch_batches / vehicle_groups / dispatch_documents / order_finance_status_projections',
        href: '/trada/pacta/?view=orders',
      },
    },
    {
      id: 'ov-pacta-costs',
      app: 'pacta',
      domain: 'cost',
      code: 'BC-000051',
      title: '统一业务费用与分摊',
      subtitle: '9 类费用 · 先切表外拼车 · 最大余数法',
      statusLabel: state.topic3.mayReconciled ? '已核平' : '预估态',
      statusTone: state.topic3.mayReconciled ? 'ok' : 'warning',
      locked: state.topic5.locks.businessCostReconciled || t5.estimatedFreightLockedOnConfirm,
      lockSource: '费用已实绩对账',
      roles: ['sales', 'supply_chain', 'finance'],
      topicId: '3',
      fullMetrics: [
        { label: '本司有效净额', value: formatMoney(t3.companyEffectiveCny, { currency: 'CNY' }), isNumeric: true },
        { label: '5月跨月费差', value: formatMoney(t3.totalMayCrossMonthDeltaCny, { currency: 'CNY' }), isNumeric: true },
      ],
      zeroAmountMetrics: [
        { label: '费用类型', value: t3.costTypeLabel },
        { label: '费用头归组', value: t3.headerDealIdDisplay },
      ],
      liveLocation: {
        app: 'pacta',
        appLabel: 'Pacta / Richer',
        pagePath: 'Pacta > 费用管理 > 业务费用  |  Richer > 履约核算',
        physicalTables: 'public.other_cost_items / other_cost_entries / other_cost_allocation_ledger',
        href: '/trada/pacta/?view=costs',
      },
    },
    {
      id: 'ov-pacta-invoice',
      app: 'pacta',
      domain: 'invoice',
      code: 'PI-000019',
      title: '按卡批量交票协同',
      subtitle: '1B 仅识 8 个票头字段 · 原件仅本人可读',
      statusLabel: t4.pactaZeroAmountStatus.alphaInvoiceStatus,
      statusTone: t4.pactaZeroAmountStatus.alphaInvoiceStatus === '已开票' ? 'ok' : 'info',
      roles: ['sales', 'assistant'],
      topicId: '4',
      fullMetrics: [
        { label: '业务侧金额', value: '物理零金额列（仅状态）', tone: 'muted' },
        { label: '订单微状态', value: `${t4.pactaZeroAmountStatus.alphaInvoiceStatus} / ${t4.pactaZeroAmountStatus.betaInvoiceStatus}` },
      ],
      zeroAmountMetrics: [
        { label: '可见字段', value: '仅 8 项票头 · 本人隔离' },
        { label: '协同回显', value: t4.pactaZeroAmountStatus.alphaInvoiceStatus },
      ],
      liveLocation: {
        app: 'pacta',
        appLabel: 'Pacta（合同履约）',
        pagePath: 'Pacta > 发票提交',
        physicalTables: 'pacta.invoice_submissions（P0-1 本人隔离）',
        href: '/trada/pacta/?view=invoices',
      },
    },

    // Lane 3: Richer
    {
      id: 'ov-richer-invoice',
      app: 'richer',
      domain: 'invoice',
      code: 'INV-000031',
      title: '财务发票账本多对多',
      subtitle: '同库待核验队列 → 未票余额扣减与红冲防倒挂',
      statusLabel: t4.redInvoiceBlockedReason ? '红冲被拦' : state.topic4.financeAction === 'booked' ? '已入账拆挂' : '待核验',
      statusTone: t4.redInvoiceBlockedReason ? 'danger' : state.topic4.financeAction === 'booked' ? 'ok' : 'warning',
      roles: ['finance'],
      topicId: '4',
      waterline: {
        summary: `已拆 ${formatMoney(t4.effectiveNetInvoiceCny, { currency: 'CNY', scale: 0 })} / 1,936,000 CNY`,
        segments: [
          { id: 'invoiced', label: '已开票', ratio: Math.min(1, t4.effectiveNetInvoiceCny / 1936000), tone: 'info' },
        ],
      },
      fullMetrics: [
        { label: '价税合计', value: formatMoney(t4.effectiveNetInvoiceCny, { currency: 'CNY' }), isNumeric: true },
        { label: 'Alpha 未票余', value: formatMoney(t4.allocations[0]!.unbilledBalanceCny, { currency: 'CNY' }), isNumeric: true },
      ],
      zeroAmountMetrics: [
        { label: '拆挂状态', value: t4.pactaZeroAmountStatus.alphaInvoiceStatus },
      ],
      liveLocation: {
        app: 'richer',
        appLabel: 'Richer（管理会计）',
        pagePath: 'Richer > 应收应付 > 发票管理',
        physicalTables: 'public.ar_ap_invoices / public.ar_ap_invoice_allocations',
        href: '/trada/richer/?view=finance&subview=invoices',
      },
    },
    {
      id: 'ov-richer-settle',
      app: 'richer',
      domain: 'settlement',
      code: 'ST-000009 / PAY-000015',
      title: '跨合同对账、核销与锁账',
      subtitle: '确认瞬间锁实际冲预估 · 5 类反向锁账护栏',
      statusLabel: t5.isAnyLockActive ? `已锁账(${t5.activeLockSources.length})` : '未锁账',
      statusTone: t5.isAnyLockActive ? 'warning' : 'neutral',
      locked: t5.isAnyLockActive,
      lockSource: '反向拦截 Pacta 删改',
      roles: ['finance', 'sales'],
      topicId: '5',
      waterline: {
        summary: `已核销 ${formatMoney(t5.actualAppliedPaymentCny, { currency: 'CNY', scale: 0 })} / ${formatMoney(t5.statementTotalCny, { currency: 'CNY', scale: 0 })}`,
        segments: [
          {
            id: 'paid',
            label: '已收款',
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
        appLabel: 'Richer（管理会计）',
        pagePath: 'Richer > 应收应付 > 账期对账单 / 收付款核销',
        physicalTables: 'public.ar_ap_statements / ar_ap_statement_lines / ar_ap_payments',
        href: '/trada/richer/?view=finance&subview=statements',
      },
    },
    {
      id: 'ov-richer-profit',
      app: 'richer',
      domain: t6.globalSummaryCurrencyMode === 'MIXED' ? 'currency' : 'settlement',
      code: 'L1 → L2 → L3',
      title: '三层分币种经营毛利',
      subtitle: '防双计 · 异币严禁混加 · 缺值显 — 不补 0',
      statusLabel: l2.grossMarginCny === null ? '已熔断 —' : t6.globalSummaryCurrencyMode === 'MIXED' ? '多币分列' : 'CNY 纯净',
      statusTone: l2.grossMarginCny === null ? 'danger' : t6.globalSummaryCurrencyMode === 'MIXED' ? 'warning' : 'ok',
      currencyTag: t6.globalSummaryCurrencyMode === 'MIXED' ? 'CNY + USD' : 'CNY',
      roles: ['finance'],
      topicId: '6',
      fullMetrics: [
        {
          label: 'Alpha L2 毛利',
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
                ? `${formatPercent(l2.grossMarginRate, { scale: 2, input: 'percent' })} · 另含 500.00 USD`
                : formatPercent(l2.grossMarginRate, { scale: 2, input: 'percent' }),
          isNumeric: true,
        },
      ],
      zeroAmountMetrics: [
        { label: '毛利可见性', value: '仅 Richer 授权可见', tone: 'muted' },
      ],
      liveLocation: {
        app: 'richer',
        appLabel: 'Richer（管理会计）',
        pagePath: 'Richer > 经营透视  |  Richer > 配货与毛利看板',
        physicalTables: 'public.profit_snapshots / warehouse_pool_cost_buckets / verified_profit_declarations',
        href: '/trada/richer/?view=analysis',
      },
    },
  ]
}
