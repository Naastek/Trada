import { describe, expect, it } from 'vitest'
import {
  WORKFLOW_EDGES,
  allocateCentsByHamilton,
  buildWorkflowNodes,
  computeReachableSubgraph,
  computeSandboxChain,
  computeTopic1,
  computeTopic2,
  computeTopic4,
  computeTopic5,
  createDefaultSandboxState,
  isSandboxStateModified,
} from './sandboxEngine'
import {
  ALL_SANDBOX_MODULES,
  buildSandboxHref,
  buildWorkflowDataflowHref,
  isWorkflowDataflowSearch,
  legacyTopicToNodeId,
  normalizeSandboxSourceApp,
  normalizeSandboxTopicId,
  resolveSandboxReturnTarget,
  resolveWorkspaceActions,
} from './sandboxLinks'
import type { SandboxModuleKey } from './types'

describe('tradeLineage workflow-dataflow engine (12-node topology, cascading rules & permission-aware links)', () => {
  it('builds canonical /trada/?view=workflow links with allowlisted params and legacy mode=sandbox compatibility', () => {
    expect(buildWorkflowDataflowHref()).toBe('/trada/?view=workflow')
    expect(
      buildWorkflowDataflowHref({ lens: 'sales', stream: 'cost_alloc', node: 'N8', from: 'pacta' }),
    ).toBe('/trada/?view=workflow&lens=sales&stream=cost_alloc&node=N8&from=pacta')
    expect(buildWorkflowDataflowHref({ from: 'overview' })).toBe('/trada/?view=workflow')

    // Legacy topic mapping
    expect(buildSandboxHref('overview')).toBe('/trada/?view=workflow')
    expect(buildSandboxHref('3', { from: 'pacta' })).toBe('/trada/?view=workflow&node=N8&from=pacta')
    expect(legacyTopicToNodeId('1')).toBe('N4')
    expect(legacyTopicToNodeId('5')).toBe('N11')
    expect(legacyTopicToNodeId('6')).toBe('N12')
    expect(legacyTopicToNodeId('overview')).toBeNull()
    expect(isWorkflowDataflowSearch('?view=workflow')).toBe(true)
    expect(isWorkflowDataflowSearch('?mode=sandbox&topic=3')).toBe(true)
    expect(isWorkflowDataflowSearch('?view=account')).toBe(false)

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

  it('starts from a clean standard order baseline and detects modifications accurately', () => {
    const state = createDefaultSandboxState()
    const chain = computeSandboxChain(state)

    expect(isSandboxStateModified(state)).toBe(false)
    expect(
      isSandboxStateModified({
        ...state,
        topic1: { ...state.topic1, orderCartons: 1200 },
      }),
    ).toBe(true)

    expect(chain.planAmplify.amplifiedDemandTons).toBe(92)
    expect(chain.planAmplify.netShortfallTons).toBe(49)
    expect(chain.topic1.orderCartons).toBe(1000)
    expect(chain.topic1.purchaseRemainingTons).toBe(59)
    expect(chain.topic2.shortageCartons).toBe(0)
    expect(chain.topic2.receivedCartons).toBe(1000)
    expect(chain.topic2.saleRevenueCny).toBe(1200000)
    expect(chain.topic3.externalTons).toBe(0)
    expect(chain.topic3.totalMayCrossMonthDeltaCny).toBe(0)
    expect(chain.topic5.isAnyLockActive).toBe(false)
    expect(chain.topic5.statementTotalCny).toBe(1984000)
    expect(chain.topic6.layers[1]?.grossMarginCny).not.toBeNull()
  })

  it('cascades Topic 1 -> Topic 2 -> Topic 3 -> Topic 4 -> Topic 5 -> Topic 6 and N2 plan projection', () => {
    const base = createDefaultSandboxState()

    const expanded = computeSandboxChain({
      ...base,
      topic1: { ...base.topic1, orderCartons: 1200 },
    })
    expect(expanded.planAmplify.pactaProjectedOrderTons).toBe(30)
    expect(expanded.topic1.splitPreview.allocatedOnBaseCartons).toBe(1000)
    expect(expanded.topic1.splitPreview.spilledToAddendumCartons).toBe(200)
    expect(expanded.topic2.dispatchedCartons).toBe(1200)
    expect(expanded.topic2.receivedTons).toBe(30)
    expect(expanded.topic2.saleRevenueCny).toBe(1440000)
    expect(expanded.topic3.ledgerRows[0]?.weightTons).toBe(30)
    expect(expanded.topic4.allocations[0]?.settledTaxIncludedCny).toBe(1440000)
    expect(expanded.topic5.alphaOrderAmtCny).toBe(1440000)
    expect(expanded.topic6.layers[1]?.tons).toBe(30)
    expect(expanded.topic6.layers[1]?.revenueCny).toBe(1440000)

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
    expect(damaged.topic3.externalSharedCny).toBe(2000)
    expect(damaged.topic3.ledgerRows[0]?.aprilSnapshotCny).toBe(4800)
    expect(damaged.topic3.ledgerRows[0]?.mayDeltaCny).toBe(-300)
    expect(damaged.topic3.totalMayCrossMonthDeltaCny).toBe(-500)
    expect(damaged.topic4.allocations[0]?.settledTaxIncludedCny).toBe(1152000)
    expect(damaged.topic5.alphaOrderAmtCny).toBe(1152000)
    expect(damaged.topic6.layers[1]?.purchaseCostCny).toBe(975000)
    expect(damaged.topic6.layers[1]?.grossMarginCny).toBe(171000)
    expect(damaged.topic6.layers[2]?.grossMarginCny).toBe(171000)
  })

  it('never coerces null to 0 across unpriced warehouse pool, missing purchase price, or unlocked FX rate', () => {
    const base = createDefaultSandboxState()

    const unpricedPool = computeSandboxChain({
      ...base,
      topic1: { ...base.topic1, supplyMode: 'warehouse_pool_mwac', mwacHasUnpricedInbound: true },
    })
    expect(unpricedPool.topic1.resolvedPurchaseUnitPriceCny).toBeNull()
    expect(unpricedPool.topic2.purchaseCostCny).toBeNull()
    expect(unpricedPool.topic6.layers[0]?.grossMarginCny).toBeNull()
    expect(unpricedPool.topic6.layers[1]?.grossMarginCny).toBeNull()
    expect(unpricedPool.topic6.layers[2]?.grossMarginCny).toBeNull()

    const noFx = computeSandboxChain({
      ...base,
      topic6: { ...base.topic6, purchaseUsdNoFxRate: true },
    })
    expect(noFx.topic6.layers[1]?.grossMarginCny).toBeNull()
    expect(noFx.topic6.layers[1]?.grossMarginRate).toBeNull()
    expect(noFx.topic6.globalSummaryCurrencyMode).toBe('MIXED')

    const withUsd = computeSandboxChain({
      ...base,
      topic6: { ...base.topic6, includeForeignUsdCost: true },
    })
    expect(withUsd.topic6.layers[1]?.grossMarginCny).toBe(
      computeSandboxChain(base).topic6.layers[1]?.grossMarginCny,
    )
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

    const redBlocked = computeTopic4(
      { ...base.topic4, redInvoiceAmountCny: 700000 },
      { alphaSettledCny: 1200000, paidOnInvoiceCny: 600000 },
    )
    expect(redBlocked.redInvoiceBlockedReason).toContain('系统已拦截')
    expect(redBlocked.redInvoiceBlockedReason).not.toContain('409')
    expect(redBlocked.effectiveNetInvoiceCny).toBe(1200000)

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

    const restored = computeTopic2({ ...base.topic2, lifecycle: 'restored' })
    expect(restored.financialRowsActive).toBe(false)
    expect(restored.saleRevenueCny).toBe(0)
  })

  it('builds 12-node 4-lane topology with BFS spotlight reachability and permission-aware workspace actions', () => {
    const nodes = buildWorkflowNodes(createDefaultSandboxState())
    expect(nodes).toHaveLength(12)
    expect(nodes.map((n) => n.id)).toEqual([
      'N1',
      'N2',
      'N3',
      'N4',
      'N5',
      'N6',
      'N7',
      'N8',
      'N9',
      'N10',
      'N11',
      'N12',
    ])

    // BFS from N7 reaches upstream N1..N6 and downstream N8/N10/N11/N12
    const fromN7 = computeReachableSubgraph('N7', WORKFLOW_EDGES)
    expect(fromN7.directUpstream).toContain('N6')
    expect(fromN7.directDownstream).toContain('N8')
    expect(fromN7.directDownstream).toContain('N10')
    expect(fromN7.nodeIds.has('N1')).toBe(true)
    expect(fromN7.nodeIds.has('N12')).toBe(true)

    // Sales role masks N2, N10, N11, N12 while keeping N9 private-original rule
    const n1 = nodes.find((n) => n.id === 'N1')!
    const n2 = nodes.find((n) => n.id === 'N2')!
    const n9 = nodes.find((n) => n.id === 'N9')!
    const n11 = nodes.find((n) => n.id === 'N11')!
    expect(n2.perspectives.sales.state).toBe('masked')
    expect(n11.perspectives.sales.state).toBe('masked')
    expect(n9.perspectives.sales.valueText).toContain('原件仅本人可见')

    // Permission-aware workspace actions: zero 403 links for Pacta-only / Richer-only users
    const fullAuth = new Set<SandboxModuleKey>(ALL_SANDBOX_MODULES)
    const fullN1Links = resolveWorkspaceActions(n1.actions, fullAuth)
    expect(fullN1Links).toEqual([
      expect.objectContaining({ kind: 'link', href: '/trada/folio/?view=groups', isFallback: false }),
      expect.objectContaining({ kind: 'link', href: '/trada/folio/?view=entities', isFallback: false }),
      expect.objectContaining({ kind: 'link', href: '/trada/folio/?view=products', isFallback: false }),
    ])

    const pactaOnly = new Set<SandboxModuleKey>(['pacta'])
    const pactaN1 = resolveWorkspaceActions(n1.actions, pactaOnly, 'pacta')
    expect(pactaN1[0]).toMatchObject({
      kind: 'link',
      href: '/trada/pacta/?view=folio-groups',
      isFallback: true,
    })
    const pactaOnN11 = resolveWorkspaceActions(n11.actions, pactaOnly, 'pacta')
    expect(pactaOnN11.every((item) => item.kind === 'readonly')).toBe(true)
    expect(pactaOnN11[0]).toMatchObject({ kind: 'readonly', ownerNote: expect.stringContaining('Richer') })

    const richerOnly = new Set<SandboxModuleKey>(['richer'])
    const richerN1 = resolveWorkspaceActions(n1.actions, richerOnly, 'richer')
    expect(richerN1[0]).toMatchObject({
      kind: 'link',
      href: '/trada/richer/?view=folioGroups',
      isFallback: true,
    })
  })
})
