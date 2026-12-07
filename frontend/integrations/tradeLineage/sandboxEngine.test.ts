import { describe, expect, it } from 'vitest'
import {
  allocateCentsByHamilton,
  buildOverviewNodes,
  computeSandboxChain,
  computeTopic1,
  computeTopic2,
  computeTopic4,
  computeTopic5,
  createDefaultSandboxState,
} from './sandboxEngine'
import {
  ALL_SANDBOX_MODULES,
  buildSandboxHref,
  normalizeSandboxSourceApp,
  normalizeSandboxTopicId,
  resolveSandboxReturnTarget,
  resolveWorkspaceActions,
} from './sandboxLinks'
import type { SandboxModuleKey } from './types'

describe('tradeLineage sandboxEngine (cascading rules & permission-aware links)', () => {
  it('builds canonical sandbox links with safe from allowlist and return targets', () => {
    expect(buildSandboxHref('overview')).toBe('/trada/?mode=sandbox&topic=overview')
    expect(buildSandboxHref('3')).toBe('/trada/?mode=sandbox&topic=3')
    expect(buildSandboxHref('2', { from: 'pacta' })).toBe('/trada/?mode=sandbox&topic=2&from=pacta')
    expect(buildSandboxHref('5', { from: 'overview' })).toBe('/trada/?mode=sandbox&topic=5')
    expect(normalizeSandboxTopicId('5')).toBe('5')
    expect(normalizeSandboxTopicId('invalid')).toBe('overview')

    expect(normalizeSandboxSourceApp('pacta')).toBe('pacta')
    expect(normalizeSandboxSourceApp('richer')).toBe('richer')
    expect(normalizeSandboxSourceApp('https://evil.example')).toBeNull()

    expect(resolveSandboxReturnTarget('pacta')).toMatchObject({
      label: '返回 Pacta',
      href: '/trada/pacta/',
      isExternalApp: true,
    })
    expect(resolveSandboxReturnTarget('richer')).toMatchObject({
      label: '返回 Richer',
      href: '/trada/richer/',
      isExternalApp: true,
    })
    expect(resolveSandboxReturnTarget(null)).toMatchObject({
      label: '返回所有应用',
      href: '/trada/',
      isExternalApp: false,
    })
  })

  it('starts from a clean standard order baseline (no shortage, unlocked, no cross-month adjustment)', () => {
    const state = createDefaultSandboxState()
    const chain = computeSandboxChain(state)

    expect(chain.topic1.orderCartons).toBe(1000)
    expect(chain.topic1.purchaseRemainingTons).toBe(59)
    expect(chain.topic2.shortageCartons).toBe(0)
    expect(chain.topic2.receivedCartons).toBe(1000)
    expect(chain.topic2.saleRevenueCny).toBe(1200000)
    expect(chain.topic3.externalTons).toBe(0)
    expect(chain.topic3.totalMayCrossMonthDeltaCny).toBe(0)
    expect(chain.topic5.isAnyLockActive).toBe(false)
    expect(chain.topic5.statementTotalCny).toBe(1984000) // 1,200,000 + 784,000
    expect(chain.topic6.layers[1]?.grossMarginCny).not.toBeNull()
  })

  it('cascades Topic 1 -> Topic 2 -> Topic 3 -> Topic 4 -> Topic 5 -> Topic 6 from one live order chain', () => {
    const base = createDefaultSandboxState()

    // 1) Change Topic 1 orderCartons from 1000 (25t) -> 1200 (30t)
    const expanded = computeSandboxChain({
      ...base,
      topic1: { ...base.topic1, orderCartons: 1200 },
    })
    expect(expanded.topic1.splitPreview.allocatedOnBaseCartons).toBe(1000)
    expect(expanded.topic1.splitPreview.spilledToAddendumCartons).toBe(200)
    expect(expanded.topic2.dispatchedCartons).toBe(1200)
    expect(expanded.topic2.receivedTons).toBe(30)
    expect(expanded.topic2.saleRevenueCny).toBe(1440000)
    // Topic 3 weights now 30t vs 16t
    expect(expanded.topic3.ledgerRows[0]?.weightTons).toBe(30)
    expect(expanded.topic4.allocations[0]?.settledTaxIncludedCny).toBe(1440000)
    expect(expanded.topic5.alphaOrderAmtCny).toBe(1440000)
    expect(expanded.topic6.layers[1]?.tons).toBe(30)
    expect(expanded.topic6.layers[1]?.revenueCny).toBe(1440000)

    // 2) Topic 2 damaged loss 40 cartons + 25,000 claim cascades to Topic 3, 4, 5, 6
    const damaged = computeSandboxChain({
      ...base,
      topic2: {
        ...base.topic2,
        shortageCartons: 40,
        varianceDisposition: 'keep_open',
        returnDisposition: 'damaged_loss',
        damageClaimAmountCny: 25000,
      },
      topic3: {
        ...base.topic3,
        externalTons: 10,
        aprilLocked: true,
        mayReconciled: true,
        mayActualCompanyCny: 7500,
      },
    })
    expect(damaged.topic2.receivedTons).toBe(24)
    expect(damaged.topic2.purchaseContractDeductedCartons).toBe(1000)
    expect(damaged.topic2.unrecoveredDamageLossCny).toBe(15000)
    // Topic 3 classic 24t + 16t + 10t external = 50t -> external 2,000, company 8,000 -> reconciled 7,500
    expect(damaged.topic3.externalSharedCny).toBe(2000)
    expect(damaged.topic3.ledgerRows[0]?.aprilSnapshotCny).toBe(4800)
    expect(damaged.topic3.ledgerRows[0]?.mayDeltaCny).toBe(-300)
    expect(damaged.topic3.totalMayCrossMonthDeltaCny).toBe(-500)
    // Topic 4 & 5 follow 24t * 48,000 = 1,152,000
    expect(damaged.topic4.allocations[0]?.settledTaxIncludedCny).toBe(1152000)
    expect(damaged.topic5.alphaOrderAmtCny).toBe(1152000)
    // Topic 6 L2 purchase cost = 1,000,000 - 25,000 claim = 975,000; order cost 4,800; cross-month -300; contract-only 1,500
    // Gross margin = 1,152,000 - 975,000 - 4,800 - (-300) - 1,500 = 171,000
    expect(damaged.topic6.layers[1]?.purchaseCostCny).toBe(975000)
    expect(damaged.topic6.layers[1]?.grossMarginCny).toBe(171000)
    expect(damaged.topic6.layers[2]?.grossMarginCny).toBe(171000)
  })

  it('never coerces null to 0 across unpriced warehouse pool, missing purchase price, or unlocked FX rate', () => {
    const base = createDefaultSandboxState()

    // Unpriced warehouse pool inbound cascades null to Topic 2 & Topic 6
    const unpricedPool = computeSandboxChain({
      ...base,
      topic1: { ...base.topic1, supplyMode: 'warehouse_pool_mwac', mwacHasUnpricedInbound: true },
    })
    expect(unpricedPool.topic1.resolvedPurchaseUnitPriceCny).toBeNull()
    expect(unpricedPool.topic2.purchaseCostCny).toBeNull()
    expect(unpricedPool.topic6.layers[0]?.grossMarginCny).toBeNull()
    expect(unpricedPool.topic6.layers[1]?.grossMarginCny).toBeNull()
    expect(unpricedPool.topic6.layers[2]?.grossMarginCny).toBeNull()

    // Missing FX rate melts margin to null (never 0)
    const noFx = computeSandboxChain({
      ...base,
      topic6: { ...base.topic6, purchaseUsdNoFxRate: true },
    })
    expect(noFx.topic6.layers[1]?.grossMarginCny).toBeNull()
    expect(noFx.topic6.layers[1]?.grossMarginRate).toBeNull()
    expect(noFx.topic6.globalSummaryCurrencyMode).toBe('MIXED')

    // Foreign USD cost stays separate without polluting CNY margin
    const withUsd = computeSandboxChain({
      ...base,
      topic6: { ...base.topic6, includeForeignUsdCost: true },
    })
    expect(withUsd.topic6.layers[1]?.grossMarginCny).toBe(computeSandboxChain(base).topic6.layers[1]?.grossMarginCny)
    expect(withUsd.topic6.layers[1]?.foreignCurrencyCostUsd).toBe(500)
    expect(withUsd.topic6.globalSummaryCurrencyMode).toBe('MIXED')
  })

  it('prevents double counting between order_allocated and contract_only business costs', () => {
    const base = createDefaultSandboxState()
    const orderAlloc = computeSandboxChain({
      ...base,
      topic3: { ...base.topic3, allocationScope: 'order_allocated', grossEstimateCny: 10000 },
    })
    const contractOnly = computeSandboxChain({
      ...base,
      topic3: { ...base.topic3, allocationScope: 'contract_only', grossEstimateCny: 10000 },
    })

    expect(orderAlloc.topic6.layers[1]?.orderAllocatedCostCny).toBeGreaterThan(0)
    expect(orderAlloc.topic6.layers[1]?.contractOnlyCostCny).toBe(1500)

    expect(contractOnly.topic6.layers[1]?.orderAllocatedCostCny).toBe(0)
    expect(contractOnly.topic6.layers[1]?.contractOnlyCostCny).toBe(11500)
  })

  it('preserves core formula invariants: framework/override blocks, Hamilton 1-cent tie-break, red-invoice guard, and lock rules', () => {
    const base = createDefaultSandboxState()
    expect(computeTopic1({ ...base.topic1, attemptTarget: 'framework_parent' }).directOrderBlockedReason).toContain('拦截')
    expect(computeTopic1({ ...base.topic1, attemptTarget: 'override_addendum' }).directOrderBlockedReason).toContain('拦截')
    expect(computeTopic1({ ...base.topic1, addendumMode: 'override' }).frameworkRemainingTons).toBe(30)

    const threeWay = allocateCentsByHamilton(10000, [
      { lineKey: 'line:FL-003', orderCode: 'PD-3', dealLabel: 'C', weightDeciKg: 100000 },
      { lineKey: 'line:FL-001', orderCode: 'PD-1', dealLabel: 'A', weightDeciKg: 100000 },
      { lineKey: 'line:FL-002', orderCode: 'PD-2', dealLabel: 'B', weightDeciKg: 100000 },
    ])
    expect(threeWay.find((r) => r.lineKey === 'line:FL-001')?.allocatedCents).toBe(3334)
    expect(threeWay.find((r) => r.lineKey === 'line:FL-002')?.allocatedCents).toBe(3333)
    expect(threeWay.find((r) => r.lineKey === 'line:FL-003')?.allocatedCents).toBe(3333)

    // Red invoice pushing net below paid amount is blocked without exposing raw HTTP codes
    const redBlocked = computeTopic4(
      { ...base.topic4, redInvoiceAmountCny: 700000 },
      { alphaSettledCny: 1200000, paidOnInvoiceCny: 600000 },
    )
    expect(redBlocked.redInvoiceBlockedReason).toContain('系统已拦截')
    expect(redBlocked.redInvoiceBlockedReason).not.toContain('409')
    expect(redBlocked.effectiveNetInvoiceCny).toBe(1200000)

    // Dual-path settlement cap + lock guard vs upload_pod allow
    const capped = computeTopic5({
      ...base.topic5,
      statementConfirmed: true,
      paymentScenario: 'unbilled_then_invoiced',
      unbilledDirectPaidCny: 400000,
      paymentAmountCny: 800000,
      lastPactaAction: 'edit_qty',
    })
    expect(capped.dualPathInvoiceAllocCapCny).toBe(600000)
    expect(capped.actualAppliedPaymentCny).toBe(600000)
    expect(capped.paymentCapClamped).toBe(true)
    expect(capped.pactaActionFeedback?.allowed).toBe(false)

    const uploadPod = computeTopic5({
      ...base.topic5,
      statementConfirmed: true,
      lastPactaAction: 'upload_pod',
    })
    expect(uploadPod.pactaActionFeedback?.allowed).toBe(true)

    // Recycle-bin restored batch never revives financial rows
    const restored = computeTopic2({ ...base.topic2, lifecycle: 'restored' })
    expect(restored.financialRowsActive).toBe(false)
    expect(restored.saleRevenueCny).toBe(0)
  })

  it('resolves permission-aware workspace actions for full-access, Pacta-only, and Richer-only accounts without 403 dead links', () => {
    const nodes = buildOverviewNodes(createDefaultSandboxState())
    expect(nodes.filter((n) => n.app === 'folio')).toHaveLength(3)
    expect(nodes.filter((n) => n.app === 'pacta')).toHaveLength(3)
    expect(nodes.filter((n) => n.app === 'richer')).toHaveLength(3)

    const folioParty = nodes.find((n) => n.id === 'ov-folio-party')!
    const folioSpec = nodes.find((n) => n.id === 'ov-folio-spec')!
    const richerSettle = nodes.find((n) => n.id === 'ov-richer-settle')!
    const pactaDispatch = nodes.find((n) => n.id === 'ov-pacta-dispatch')!

    // 1) Full-access admin gets exact deep links (no bare /trada/folio/)
    const fullAuth = new Set<SandboxModuleKey>(ALL_SANDBOX_MODULES)
    const fullPartyLinks = resolveWorkspaceActions(folioParty.liveLocation.actions, fullAuth)
    expect(fullPartyLinks).toEqual([
      expect.objectContaining({ kind: 'link', href: '/trada/folio/?view=groups', isFallback: false }),
      expect.objectContaining({ kind: 'link', href: '/trada/folio/?view=entities', isFallback: false }),
    ])
    const fullSpecLinks = resolveWorkspaceActions(folioSpec.liveLocation.actions, fullAuth)
    expect(fullSpecLinks).toEqual([
      expect.objectContaining({ kind: 'link', href: '/trada/folio/?view=products' }),
      expect.objectContaining({ kind: 'link', href: '/trada/folio/?view=locations' }),
    ])
    const fullSettleLinks = resolveWorkspaceActions(richerSettle.liveLocation.actions, fullAuth)
    expect(fullSettleLinks).toEqual([
      expect.objectContaining({ kind: 'link', href: '/trada/richer/?view=finance&subview=statements' }),
      expect.objectContaining({ kind: 'link', href: '/trada/richer/?view=finance&subview=payments' }),
    ])

    // 2) Pacta-only user: Folio falls back to Pacta catalog; Richer renders readonly owner note (zero 403 links)
    const pactaOnly = new Set<SandboxModuleKey>(['pacta'])
    const pactaPartyLinks = resolveWorkspaceActions(folioParty.liveLocation.actions, pactaOnly, 'pacta')
    expect(pactaPartyLinks).toEqual([
      expect.objectContaining({ kind: 'link', href: '/trada/pacta/?view=folio-groups', isFallback: true, isCurrentApp: true }),
      expect.objectContaining({ kind: 'link', href: '/trada/pacta/?view=folio-counterparties', isFallback: true, isCurrentApp: true }),
    ])
    const pactaOnRicher = resolveWorkspaceActions(richerSettle.liveLocation.actions, pactaOnly, 'pacta')
    expect(pactaOnRicher.every((item) => item.kind === 'readonly')).toBe(true)
    expect(pactaOnRicher[0]).toMatchObject({ kind: 'readonly', ownerNote: expect.stringContaining('Richer') })

    // 3) Richer-only user: Folio falls back to Richer catalog; Pacta renders readonly owner note
    const richerOnly = new Set<SandboxModuleKey>(['richer'])
    const richerPartyLinks = resolveWorkspaceActions(folioParty.liveLocation.actions, richerOnly, 'richer')
    expect(richerPartyLinks).toEqual([
      expect.objectContaining({ kind: 'link', href: '/trada/richer/?view=folioGroups', isFallback: true }),
      expect.objectContaining({ kind: 'link', href: '/trada/richer/?view=folioCounterparties', isFallback: true }),
    ])
    const richerOnPacta = resolveWorkspaceActions(pactaDispatch.liveLocation.actions, richerOnly, 'richer')
    expect(richerOnPacta.every((item) => item.kind === 'readonly')).toBe(true)
  })
})
