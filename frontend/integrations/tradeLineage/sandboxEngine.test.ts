import { describe, expect, it } from 'vitest'
import {
  allocateCentsByHamilton,
  buildEngineNodes,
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
  VALID_WORKFLOW_IDS,
  buildSandboxHref,
  buildWorkflowDataflowHref,
  isWorkflowDataflowSearch,
  legacyTopicToNodeId,
  normalizeFlowNodeId,
  normalizeSandboxSourceApp,
  normalizeSandboxTopicId,
  normalizeWorkflowId,
  resolveSandboxReturnTarget,
  resolveWorkspaceActions,
} from './sandboxLinks'
import { NODE_SCENARIO_PRESETS } from './sandboxPresets'
import {
  WORKFLOW_APP_LABELS,
  WORKFLOW_DEFINITIONS,
  WORKFLOW_NAV_GROUPS,
  buildWorkflowNodesForFlow,
  getWorkflowDefinition,
} from './workflowCatalog'
import type { SandboxModuleKey } from './types'

const FORBIDDEN_JARGON_PATTERN =
  /Calculator|Seal|FormDesk|formdesk|calculator|seal|用印|报价测算|利润测算|盈利测算|FE-|FG-|BC-|\bFE\b|\bFG\b|\bFC\b|\bFW\b|\bPD\b|\bPV\b|\bBC\b|\bPI\b|MWAC|POD|Hamilton|M:N|M2M|ISO\s*周|\b1B\b/

describe('tradeLineage multi-workflow engine (6 workflows, clean DAG, cascading rules & permission-aware links)', () => {
  it('builds canonical /trada/?view=workflow links with flow allowlist and legacy param compatibility', () => {
    expect(buildWorkflowDataflowHref()).toBe('/trada/?view=workflow')
    expect(buildWorkflowDataflowHref({ flow: 'global' })).toBe('/trada/?view=workflow')
    expect(
      buildWorkflowDataflowHref({
        flow: 'cost_alloc',
        lens: 'finance',
        node: 'E3',
        from: 'pacta',
      }),
    ).toBe('/trada/?view=workflow&flow=cost_alloc&lens=finance&node=E3&from=pacta')
    expect(buildWorkflowDataflowHref({ from: 'overview' })).toBe('/trada/?view=workflow')

    // Legacy stream -> flow smooth mapping
    expect(normalizeWorkflowId(null, 'cost_alloc')).toBe('cost_alloc')
    expect(normalizeWorkflowId(null, 'goods_quota')).toBe('contract_alloc')
    expect(normalizeWorkflowId(null, 'margin')).toBe('invoice_settle_margin')
    expect(normalizeWorkflowId('invalid')).toBe('global')

    // Legacy node & topic mapping
    expect(buildSandboxHref('overview')).toBe('/trada/?view=workflow')
    expect(buildSandboxHref('3', { from: 'pacta' })).toBe('/trada/?view=workflow&node=G7&from=pacta')
    expect(legacyTopicToNodeId('1')).toBe('G2')
    expect(legacyTopicToNodeId('5')).toBe('G10')
    expect(legacyTopicToNodeId('6')).toBe('G11')
    expect(legacyTopicToNodeId('overview')).toBeNull()
    expect(normalizeFlowNodeId('N8', 'global')).toBe('G7')
    expect(normalizeFlowNodeId('E2', 'cost_alloc')).toBe('E2')
    expect(normalizeFlowNodeId('E2', 'global')).toBeNull()

    expect(isWorkflowDataflowSearch('?view=workflow')).toBe(true)
    expect(isWorkflowDataflowSearch('?view=workflow&flow=plan_supply')).toBe(true)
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
    expect(chain.planAmplify.remainingPlanTons).toBe(67)
    expect(chain.planAmplify.netShortfallTons).toBe(24)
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

  it('cascades Topic 1 -> Topic 2 -> Topic 3 -> Topic 4 -> Topic 5 -> Topic 6 and Stoka plan projection', () => {
    const base = createDefaultSandboxState()

    const expanded = computeSandboxChain({
      ...base,
      topic1: { ...base.topic1, orderCartons: 1200 },
    })
    expect(expanded.planAmplify.pactaProjectedOrderTons).toBe(30)
    expect(expanded.planAmplify.remainingPlanTons).toBe(62)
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

  it('preserves core formula invariants: framework/override blocks, 1-cent tie-break, red-invoice guard, and lock rules', () => {
    const base = createDefaultSandboxState()
    expect(computeTopic1({ ...base.topic1, attemptTarget: 'framework_parent' }).directOrderBlockedReason).toContain('拦截')
    expect(computeTopic1({ ...base.topic1, attemptTarget: 'override_addendum' }).directOrderBlockedReason).toContain('拦截')
    expect(computeTopic1({ ...base.topic1, addendumMode: 'override' }).frameworkRemainingTons).toBe(30)

    const threeWay = allocateCentsByHamilton(10000, [
      { lineKey: 'line:order-003', orderCode: '演示单-3', dealLabel: 'C', weightDeciKg: 100000 },
      { lineKey: 'line:order-001', orderCode: '演示单-1', dealLabel: 'A', weightDeciKg: 100000 },
      { lineKey: 'line:order-002', orderCode: '演示单-2', dealLabel: 'B', weightDeciKg: 100000 },
    ])
    expect(threeWay.find((r) => r.lineKey === 'line:order-001')?.allocatedCents).toBe(3334)
    expect(threeWay.find((r) => r.lineKey === 'line:order-002')?.allocatedCents).toBe(3333)
    expect(threeWay.find((r) => r.lineKey === 'line:order-003')?.allocatedCents).toBe(3333)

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

  it('defines 1 global + 5 specialized workflows with strict app scoping, clean DAG topology, and zero forbidden jargon', () => {
    expect(WORKFLOW_NAV_GROUPS.map((g) => g.label)).toEqual(['全景总览', '专项工作流'])
    expect(WORKFLOW_NAV_GROUPS.flatMap((g) => g.flowIds)).toEqual([...VALID_WORKFLOW_IDS])

    const state = createDefaultSandboxState()
    const allVisibleStrings: string[] = [
      ...Object.values(WORKFLOW_APP_LABELS),
      ...Object.values(NODE_SCENARIO_PRESETS).flatMap((list) => (list ?? []).map((p) => p.label)),
    ]

    // Strict app scoping per workflow
    expect(WORKFLOW_DEFINITIONS.global.apps).toEqual(['folio', 'pacta', 'stoka', 'richer'])
    expect(WORKFLOW_DEFINITIONS.plan_supply.apps).toEqual(['folio', 'stoka', 'pacta'])
    expect(WORKFLOW_DEFINITIONS.contract_alloc.apps).toEqual(['folio', 'pacta', 'richer'])
    expect(WORKFLOW_DEFINITIONS.dispatch_receipt.apps).toEqual(['folio', 'pacta', 'richer'])
    expect(WORKFLOW_DEFINITIONS.cost_alloc.apps).toEqual(['pacta', 'richer'])
    expect(WORKFLOW_DEFINITIONS.invoice_settle_margin.apps).toEqual(['folio', 'pacta', 'richer'])

    for (const flowId of VALID_WORKFLOW_IDS) {
      const def = getWorkflowDefinition(flowId)
      const nodes = buildWorkflowNodesForFlow(flowId, state)
      const nodeIds = new Set(nodes.map((n) => n.id))
      const allowedApps = new Set(def.apps)

      // Every node belongs strictly to declared workflow apps and has all 4-layer guidance fields
      for (const node of nodes) {
        expect(allowedApps.has(node.appKey), `${flowId}:${node.id} app ${node.appKey}`).toBe(true)
        expect(node.modulePath.length).toBeGreaterThan(0)
        expect(node.actorRole.length).toBeGreaterThan(0)
        expect(node.workAction.length).toBeGreaterThanOrEqual(8)
        expect(node.liveValue.length).toBeGreaterThan(0)
        expect(node.actions.every((a) => allowedApps.has(a.app))).toBe(true)
      }

      // Every edge connects valid nodes in the same workflow
      for (const edge of def.edges) {
        expect(nodeIds.has(edge.from), `${flowId}:${edge.id} from`).toBe(true)
        expect(nodeIds.has(edge.to), `${flowId}:${edge.id} to`).toBe(true)
      }

      // Collect all user-visible text across all 6 workflows for zero-jargon verification
      allVisibleStrings.push(
        def.navLabel,
        def.title,
        ...def.stages.map((s) => s.label),
        ...def.edges.map((e) => e.injectLabel ?? ''),
        ...nodes.flatMap((n) => [
          n.appBadge,
          n.modulePath,
          n.actorRole,
          n.workAction,
          n.title,
          n.scaleBadge ?? '',
          n.rollupPath,
          n.liveValue,
          n.workspaceNote ?? '',
          ...n.allPerspective.visibleItems,
          ...n.allPerspective.maskedItems,
          ...Object.values(n.perspectives).flatMap((p) => [
            p.valueText,
            p.maskBadge ?? '',
            ...p.visibleItems,
            ...p.maskedItems,
          ]),
          ...n.actions.flatMap((a) => [a.label, a.href, a.fallbackPactaLabel ?? '', a.fallbackRicherLabel ?? '']),
        ]),
      )
    }

    const corpus = allVisibleStrings.join('\n')
    expect(corpus).not.toMatch(FORBIDDEN_JARGON_PATTERN)

    // Global workflow specifics: 11 nodes, 19 edges, Stoka (G5) read-only sink (in-edges G1 & G4, out-degree 0)
    const globalDef = getWorkflowDefinition('global')
    const globalNodes = buildWorkflowNodesForFlow('global', state)
    expect(globalNodes).toHaveLength(11)
    expect(globalDef.edges).toHaveLength(19)
    expect(globalDef.edges.filter((e) => e.to === 'G5').map((e) => e.from).sort()).toEqual(['G1', 'G4'])
    expect(globalDef.edges.filter((e) => e.from === 'G5')).toHaveLength(0)

    const fromG6 = computeReachableSubgraph('G6', globalDef.edges)
    expect(fromG6.directUpstream).toContain('G4')
    expect(fromG6.directDownstream).toContain('G7')
    expect(fromG6.directDownstream).toContain('G9')
    expect(fromG6.nodeIds.has('G1')).toBe(true)
    expect(fromG6.nodeIds.has('G11')).toBe(true)

    // contract_alloc dynamically omits unused upper track
    const contractNodes = buildWorkflowNodesForFlow('contract_alloc', state)
    expect(contractNodes.some((n) => n.trackRow === 'upper')).toBe(false)
    expect(contractNodes.some((n) => n.trackRow === 'main')).toBe(true)
    expect(contractNodes.some((n) => n.trackRow === 'lower')).toBe(true)

    // Permission-aware workspace actions: zero 403 links for Pacta-only / Richer-only users
    const engineNodes = buildEngineNodes(state)
    const n1 = engineNodes.find((n) => n.id === 'N1')!
    const n11 = engineNodes.find((n) => n.id === 'N11')!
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
