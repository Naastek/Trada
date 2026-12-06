import { describe, expect, it } from 'vitest'
import {
  allocateCentsByHamilton,
  buildOverviewNodes,
  computeTopic1,
  computeTopic2,
  computeTopic3,
  computeTopic4,
  computeTopic5,
  computeTopic6,
  createDefaultSandboxState,
} from './sandboxEngine'
import { buildSandboxHref, normalizeSandboxTopicId } from './sandboxLinks'

describe('tradeLineage sandboxEngine (1:1 production formulas)', () => {
  it('builds canonical sandbox links and normalizes topic params', () => {
    expect(buildSandboxHref('overview')).toBe('/trada/?mode=sandbox&topic=overview')
    expect(buildSandboxHref('3')).toBe('/trada/?mode=sandbox&topic=3')
    expect(normalizeSandboxTopicId('5')).toBe('5')
    expect(normalizeSandboxTopicId('invalid')).toBe('overview')
  })

  it('Topic 1: enforces framework/override direct-order blocks, excludes override from framework pool, and handles whole-carton split & MWAC breaker', () => {
    const base = createDefaultSandboxState().topic1

    // Incremental addendum counts toward framework pool (60 + 30 + 20 = 110t -> 10t remaining)
    const inc = computeTopic1(base)
    expect(inc.frameworkAllocatedTons).toBe(110)
    expect(inc.frameworkRemainingTons).toBe(10)
    expect(inc.directOrderBlockedReason).toBeNull()
    expect(inc.splitPreview.baseWholeCartonsCap).toBe(1000)
    expect(inc.splitPreview.residualTailKg).toBe(12)

    // Override addendum is excluded from framework pool to prevent double counting (60 + 30 = 90t -> 30t remaining)
    const ovDefault = computeTopic1({ ...base, addendumMode: 'override', retroactiveInTransit: false })
    expect(ovDefault.frameworkAllocatedTons).toBe(90)
    expect(ovDefault.frameworkRemainingTons).toBe(30)
    expect(ovDefault.saleAlphaLockedBatchPriceCny).toBe(48000)
    expect(ovDefault.saleAlphaInTransitPriceCny).toBe(48000) // Execution Freeze default
    expect(ovDefault.saleAlphaEffectivePriceCny).toBe(50000)

    // Explicit retroactive grant updates in-transit batch only, never locked batch
    const ovRetro = computeTopic1({ ...base, addendumMode: 'override', retroactiveInTransit: true })
    expect(ovRetro.saleAlphaLockedBatchPriceCny).toBe(48000)
    expect(ovRetro.saleAlphaInTransitPriceCny).toBe(50000)

    // Framework & override direct order attempts are hard-blocked
    expect(computeTopic1({ ...base, attemptTarget: 'framework_parent' }).directOrderBlockedReason).toContain('框架合同')
    expect(computeTopic1({ ...base, attemptTarget: 'override_addendum' }).directOrderBlockedReason).toContain('修订补充协议')

    // Whole-carton cross-contract split vs overflow warning
    const split = computeTopic1({ ...base, orderCartons: 1200, enableCrossContractSplit: true })
    expect(split.splitPreview.allocatedOnBaseCartons).toBe(1000)
    expect(split.splitPreview.spilledToAddendumCartons).toBe(200)
    expect(split.splitPreview.overflowCartons).toBe(0)

    const overflow = computeTopic1({ ...base, orderCartons: 1200, enableCrossContractSplit: false })
    expect(overflow.splitPreview.overflowCartons).toBe(200)
    expect(overflow.splitPreview.remainingAfterOrderCartons).toBe(-200)

    // Inventory cost trace never double-deducts purchase contract FC-1001
    const trace = computeTopic1({ ...base, supplyMode: 'inventory_cost_trace' })
    expect(trace.purchaseDispatchedTons).toBe(16)
    expect(trace.purchaseRemainingTons).toBe(84)

    // MWAC breaker sets unit cost to null (never 0) when unpriced inbound exists
    const mwacOk = computeTopic1({ ...base, supplyMode: 'warehouse_pool_mwac', mwacHasUnpricedInbound: false })
    expect(mwacOk.mwacUnitCostCny).toBe(40100)
    const mwacBroken = computeTopic1({ ...base, supplyMode: 'warehouse_pool_mwac', mwacHasUnpricedInbound: true })
    expect(mwacBroken.mwacUnitCostCny).toBeNull()
  })

  it('Topic 2: freezes document snapshot, decouples sales/purchase variance restoration, and blocks recycle-bin revival of financial rows', () => {
    const base = createDefaultSandboxState().topic2

    // Default: 40 cartons shortage, keep_open + reusable -> both sides restore 40 cartons
    const reusable = computeTopic2({ ...base, folioEntityRenamed: true, parentPriceRevised: true })
    expect(reusable.deliverySheetDriverIdDisplay).toBe('/')
    expect(reusable.frozenBuyerName).toBe('华东烘焙')
    expect(reusable.liveFolioBuyerName).toContain('更名后')
    expect(reusable.frozenSaleUnitPriceCny).toBe(48000)
    expect(reusable.liveParentSaleUnitPriceCny).toBe(50000)
    expect(reusable.saleContractRestoredCartons).toBe(40)
    expect(reusable.purchaseContractRestoredCartons).toBe(40)

    // Damaged loss + keep_open: sales restores 40 cartons, purchase stays locked at 1000 cartons
    const damaged = computeTopic2({
      ...base,
      varianceDisposition: 'keep_open',
      returnDisposition: 'damaged_loss',
      damageClaimAmountCny: 25000,
    })
    expect(damaged.saleContractDeductedCartons).toBe(960)
    expect(damaged.saleContractRestoredCartons).toBe(40)
    expect(damaged.purchaseContractDeductedCartons).toBe(1000)
    expect(damaged.purchaseContractRestoredCartons).toBe(0)
    expect(damaged.purchaseCostCny).toBe(1000000)
    expect(damaged.damageClaimOffsetCny).toBe(25000)
    expect(damaged.unrecoveredDamageLossCny).toBe(15000) // 1t * 40,000 - 25,000

    // Close as fulfilled: sales does not restore
    const closed = computeTopic2({ ...base, varianceDisposition: 'close_as_fulfilled' })
    expect(closed.saleContractRestoredCartons).toBe(0)
    expect(closed.saleContractDeductedCartons).toBe(1000)

    // Restored from recycle bin never revives cancelled financial rows
    const restored = computeTopic2({ ...base, lifecycle: 'restored' })
    expect(restored.deletedReason).toBe('batch_cancelled')
    expect(restored.financialRowsActive).toBe(false)
    expect(restored.saleRevenueCny).toBe(0)
  })

  it('Topic 3: cuts external carpool first, applies Hamilton largest-remainder tie-break, and keeps non-negative append-only entries across months', () => {
    // 100.00 CNY / 3 equal orders -> 33.34, 33.33, 33.33 with +0.01 to lexicographical first lineKey
    const threeWay = allocateCentsByHamilton(10000, [
      { lineKey: 'line:FL-003', orderCode: 'PD-3', dealLabel: 'Gamma', weightDeciKg: 100000 },
      { lineKey: 'line:FL-001', orderCode: 'PD-1', dealLabel: 'Alpha', weightDeciKg: 100000 },
      { lineKey: 'line:FL-002', orderCode: 'PD-2', dealLabel: 'Beta', weightDeciKg: 100000 },
    ])
    expect(threeWay.find((r) => r.lineKey === 'line:FL-001')?.allocatedCents).toBe(3334)
    expect(threeWay.find((r) => r.lineKey === 'line:FL-002')?.allocatedCents).toBe(3333)
    expect(threeWay.find((r) => r.lineKey === 'line:FL-003')?.allocatedCents).toBe(3333)

    // Default butter case: 10,000 gross, 10t external out of 50t -> 2,000 external, 8,000 company estimate
    // May reconciled to 7,500 -> April frozen at 4,800 / 3,200; May delta -300 / -200; entries all non-negative
    const base = createDefaultSandboxState().topic3
    const res = computeTopic3(base)
    expect(res.externalSharedCny).toBe(2000)
    expect(res.companyEstimateCny).toBe(8000)
    expect(res.companyEffectiveCny).toBe(7500)
    expect(res.headerDealIdDisplay).toBe('—')
    expect(res.entries.every((e) => e.storedAmountCny >= 0)).toBe(true)
    expect(res.ledgerRows[0]?.aprilSnapshotCny).toBe(4800)
    expect(res.ledgerRows[0]?.mayDeltaCny).toBe(-300)
    expect(res.ledgerRows[0]?.fullCycleTotalCny).toBe(4500)
    expect(res.ledgerRows[1]?.aprilSnapshotCny).toBe(3200)
    expect(res.ledgerRows[1]?.mayDeltaCny).toBe(-200)
    expect(res.ledgerRows[1]?.fullCycleTotalCny).toBe(3000)

    // Customer/supplier borne cost does not enter company cost
    const customerBorne = computeTopic3({ ...base, borneBy: 'customer' })
    expect(customerBorne.includedInCompanyCost).toBe(false)
    expect(customerBorne.companyEffectiveCny).toBe(0)
  })

  it('Topic 4: enforces 8-field zero-amount Pacta view, multi-order allocation, and 409 red-invoice guard below paid amount', () => {
    const base = createDefaultSandboxState().topic4
    const booked = computeTopic4(base)
    expect(booked.pactaEightHeaderFields).toHaveLength(8)
    expect(booked.allocations[0]?.allocatedInvoiceCny).toBe(800000)
    expect(booked.allocations[0]?.unbilledBalanceCny).toBe(352000)
    expect(booked.allocations[1]?.allocatedInvoiceCny).toBe(400000)
    expect(booked.allocations[1]?.unbilledBalanceCny).toBe(384000)
    expect(booked.pactaZeroAmountStatus.alphaInvoiceStatus).toBe('部分开票')

    // Red invoice pushing net below 600,000 paid triggers 409 block
    const blockedRed = computeTopic4({ ...base, redInvoiceAmountCny: 700000 })
    expect(blockedRed.redInvoiceBlockedReason).toContain('409')
    expect(blockedRed.effectiveNetInvoiceCny).toBe(1200000)

    // Valid red invoice (400,000 -> net 800,000 >= 600,000) succeeds
    const validRed = computeTopic4({ ...base, redInvoiceAmountCny: 400000 })
    expect(validRed.redInvoiceBlockedReason).toBeNull()
    expect(validRed.effectiveNetInvoiceCny).toBe(800000)
  })

  it('Topic 5: caps dual-path invoice settlement, blocks locked Pacta mutations with 409, and always allows upload_pod', () => {
    const base = createDefaultSandboxState().topic5

    // Unbilled direct paid 400k on 1,000k order + 1,000k invoice -> max invoice allocatable capped at 600k
    const capped = computeTopic5({
      ...base,
      paymentScenario: 'unbilled_then_invoiced',
      unbilledDirectPaidCny: 400000,
      paymentAmountCny: 800000,
    })
    expect(capped.dualPathInvoiceAllocCapCny).toBe(600000)
    expect(capped.actualAppliedPaymentCny).toBe(600000)
    expect(capped.paymentCapClamped).toBe(true)

    // Locked Pacta mutation blocked with 409 + redactedCount
    const blockedEdit = computeTopic5({ ...base, lastPactaAction: 'edit_qty' })
    expect(blockedEdit.pactaActionFeedback?.allowed).toBe(false)
    expect(blockedEdit.pactaActionFeedback?.httpStatus).toBe(409)
    expect(blockedEdit.pactaActionFeedback?.redactedCount).toBeGreaterThan(0)

    // Upload signed POD always allowed even under active locks
    const uploadPod = computeTopic5({ ...base, lastPactaAction: 'upload_pod' })
    expect(uploadPod.pactaActionFeedback?.allowed).toBe(true)
    expect(uploadPod.pactaActionFeedback?.httpStatus).toBe(200)
  })

  it('Topic 6: computes L1/L2/L3 margins without double counting, isolates foreign USD, and returns null (never 0) on missing price or FX rate', () => {
    const base = createDefaultSandboxState().topic6
    const clean = computeTopic6(base)
    expect(clean.layers[0]?.grossMarginCny).toBe(480000)
    // L2: 1,152,000 - 960,000 - 4,800 - (-300) - 1,500 = 186,000
    expect(clean.layers[1]?.grossMarginCny).toBe(186000)
    // L3: 1,152,000 - 960,000 - 4,500 - 0 - 1,500 = 186,000
    expect(clean.layers[2]?.grossMarginCny).toBe(186000)
    expect(clean.globalSummaryCurrencyMode).toBe('SINGLE_CNY')

    // Foreign USD cost stays separate without polluting CNY margin
    const withUsd = computeTopic6({ ...base, includeForeignUsdCost: true })
    expect(withUsd.layers[1]?.grossMarginCny).toBe(186000)
    expect(withUsd.layers[1]?.foreignCurrencyCostUsd).toBe(500)
    expect(withUsd.globalSummaryCurrencyMode).toBe('MIXED')

    // Missing FX rate or missing purchase unit price melts margin to null (never 0)
    const noFx = computeTopic6({ ...base, purchaseUsdNoFxRate: true })
    expect(noFx.layers[1]?.grossMarginCny).toBeNull()
    expect(noFx.layers[1]?.grossMarginRate).toBeNull()

    const noPrice = computeTopic6({ ...base, missingPurchaseUnitPrice: true })
    expect(noPrice.layers[1]?.purchaseCostCny).toBeNull()
    expect(noPrice.layers[1]?.grossMarginCny).toBeNull()
  })

  it('builds all 9 overview nodes across Folio, Pacta, and Richer lanes with live locations', () => {
    const nodes = buildOverviewNodes(createDefaultSandboxState())
    expect(nodes.filter((n) => n.app === 'folio')).toHaveLength(3)
    expect(nodes.filter((n) => n.app === 'pacta')).toHaveLength(3)
    expect(nodes.filter((n) => n.app === 'richer')).toHaveLength(3)
    for (const node of nodes) {
      expect(node.liveLocation.href).toMatch(/^\/trada\//)
      expect(node.liveLocation.physicalTables.length).toBeGreaterThan(0)
    }
  })
})
