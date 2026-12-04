import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import {
  allocateByRatios,
  applyOverrideAddendumToParent,
  archiveFolioContract,
  buildPriceFreeAllocationMatrix,
  computeExecutionScheduleDates,
  createFolioContract,
  createFolioContractSupplyLink,
  createPactaOrderBatch,
  ensureCoreSchema,
  getContractFulfillmentProgress,
  getContractHierarchyPreview,
  inspectParentOverrideImpact,
  rebalanceOverflowQuantities,
  updateFolioContract,
} from './index.js'

function createTestPool() {
  const db = newDb()
  const { Pool } = db.adapters.createPg()
  return new Pool()
}

async function seedMaster(pool: ReturnType<typeof createTestPool>) {
  await ensureCoreSchema(pool)
  await pool.query(`
    INSERT INTO folio.records (id, kind, code, fields) VALUES
      ('grp-1', 'groups', 'FG-000001', '{"集团名称":"华东集团","往来角色":["客户"]}'::jsonb),
      ('own-1', 'entities', 'FE-000001', '{"全名":"恒伟实创","简称":"恒伟","主体用途":["我方主体"]}'::jsonb),
      ('sup-1', 'entities', 'FE-000002', '{"全名":"南侨食品","简称":"南侨","主体用途":["往来主体"],"往来角色":["供应商"]}'::jsonb),
      ('cust-1', 'entities', 'FE-000003', '{"全名":"正新餐饮","简称":"正新","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-1"]}'::jsonb),
      ('prod-1', 'products', 'FP-000001', '{"产品名称":"起酥油","规格名称":"16 kg/箱","包装单位":"箱","每包装净重":16}'::jsonb),
      ('wh-sh', 'locations', 'FL-000001', '{"仓库名称":"星双耀上海大仓","所在地区":"上海"}'::jsonb)
  `)
}

describe('Contract 3-level hierarchy, cycle lock, archive cascade & framework guards', () => {
  it('allows free documentNature nesting up to 3 levels and rejects 4th level, cross-direction & cycles', async () => {
    const pool = createTestPool()
    await seedMaster(pool)

    const l1 = await createFolioContract(pool, {
      title: '顶层正式采购主合同',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 1000, agreedUnit: '箱', unitPrice: 100 }],
    })
    const l2 = await createFolioContract(pool, {
      title: '二层正式子合同（不写死角色）',
      contractKind: 'purchase',
      documentNature: 'formal',
      parentContractId: l1.id,
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 400, agreedUnit: '箱', unitPrice: 100 }],
    })
    const l3 = await createFolioContract(pool, {
      title: '三层增量补充协议',
      contractKind: 'purchase',
      documentNature: 'addendum',
      addendumMode: 'incremental',
      parentContractId: l2.id,
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 100, agreedUnit: '箱', unitPrice: 98 }],
    })

    // Preview on L3 as candidate parent should block (resultingDepth = 4 > 3)
    const preview4 = await getContractHierarchyPreview(pool, {
      contractId: null,
      candidateParentId: l3.id,
      contractKind: 'purchase',
    })
    expect(preview4.canAttach).toBe(false)
    expect(preview4.resultingDepth).toBe(4)

    // Creating L4 must throw depth error
    await expect(
      createFolioContract(pool, {
        title: '违规四层子单',
        contractKind: 'purchase',
        documentNature: 'formal',
        parentContractId: l3.id,
        ownEntityIds: ['own-1'],
        counterpartyEntityIds: ['sup-1'],
      }),
    ).rejects.toThrow(/最多.*3.*层|层级/)

    // Cross-direction must throw
    await expect(
      createFolioContract(pool, {
        title: '违规跨方向销售挂采购',
        contractKind: 'sale',
        documentNature: 'formal',
        parentContractId: l1.id,
        ownEntityIds: ['own-1'],
        counterpartyEntityIds: ['cust-1'],
      }),
    ).rejects.toThrow(/方向/)

    // 3-node cycle L1 -> parent = L3 must throw cycle error
    await expect(
      updateFolioContract(pool, l1.id, { parentContractId: l3.id, expectedVersion: l1.version }),
    ).rejects.toThrow(/循环/)
  })

  it('archives parent and optionally cascades only to idle children while preserving active in-transit children', async () => {
    const pool = createTestPool()
    await seedMaster(pool)

    const fw = await createFolioContract(pool, {
      title: '年度采购框架',
      contractKind: 'purchase',
      documentNature: 'framework',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 2000, agreedUnit: '箱' }],
    })
    const idleChild = await createFolioContract(pool, {
      title: '空闲执行子单',
      contractKind: 'purchase',
      documentNature: 'formal',
      parentContractId: fw.id,
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 300, agreedUnit: '箱' }],
    })
    const activeChild = await createFolioContract(pool, {
      title: '在途履约子单',
      contractKind: 'purchase',
      documentNature: 'formal',
      parentContractId: fw.id,
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 500, agreedUnit: '箱' }],
    })

    // Place an active order on activeChild
    await createPactaOrderBatch(pool, {
      actorAuthUserId: 'u-1',
      businessType: 'normal_trade',
      lines: [
        {
          productId: 'prod-1',
          orderedBoxQty: 120,
          allocations: [{ contractDirection: 'purchase', folioContractId: activeChild.id, allocatedOrderedBoxQty: 120 }],
        },
      ],
    })

    const result = await archiveFolioContract(pool, fw.id, { archiveIdleChildren: true })
    expect(result.contract.status).toBe('archived')
    expect(result.archivedChildIds).toContain(idleChild.id)
    expect(result.archivedChildIds).not.toContain(activeChild.id)
    expect(result.skippedActiveChildIds.some((c) => c.id === activeChild.id)).toBe(true)

    // Attaching new child to archived parent must fail
    await expect(
      createFolioContract(pool, {
        title: '归档父单下新建子单',
        contractKind: 'purchase',
        documentNature: 'formal',
        parentContractId: fw.id,
        ownEntityIds: ['own-1'],
        counterpartyEntityIds: ['sup-1'],
      }),
    ).rejects.toThrow(/归档/)
  })

  it('blocks override addendum from shrinking parent quantity below already-fulfilled watermark', async () => {
    const pool = createTestPool()
    await seedMaster(pool)

    const parent = await createFolioContract(pool, {
      title: '主采购合同',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      currency: 'CNY',
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 500, agreedUnit: '箱', unitPrice: 120 }],
    })
    await createPactaOrderBatch(pool, {
      actorAuthUserId: 'u-1',
      businessType: 'normal_trade',
      lines: [
        {
          productId: 'prod-1',
          orderedBoxQty: 200,
          allocations: [{ contractDirection: 'purchase', folioContractId: parent.id, allocatedOrderedBoxQty: 200 }],
        },
      ],
    })

    const impact = await inspectParentOverrideImpact(pool, parent.id)
    expect(impact.products[0]?.totalFulfilledBoxQty).toBe(200)
    expect(impact.products[0]?.remainingUnshippedQty).toBe(300)

    const badAddendum = await createFolioContract(pool, {
      title: '违规减量修订补充协议',
      contractKind: 'purchase',
      documentNature: 'addendum',
      addendumMode: 'override',
      parentContractId: parent.id,
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 150, agreedUnit: '箱', unitPrice: 115 }],
    })
    await expect(
      applyOverrideAddendumToParent(pool, badAddendum, {
        actorAuthUserId: 'u-1',
      }),
    ).rejects.toThrow(/低于|无法覆盖/)
  })
})

describe('Allocation math, reconciliation schedule & price-free M2M matrix isolation', () => {
  it('allocates by ratios with deterministic remainder and rebalances overflow', () => {
    const alloc = allocateByRatios(100, [
      { key: 'a', ratioPercent: 33.33 },
      { key: 'b', ratioPercent: 33.33 },
      { key: 'c', ratioPercent: 33.34 },
    ], { step: 1 })
    expect(alloc.totalQty).toBe(100)
    expect(alloc.rows.reduce((acc, i) => acc + i.allocatedQty, 0)).toBe(100)

    const rebalanced = rebalanceOverflowQuantities([
      { key: 'a', allocatedQty: 60, availableQty: 40 },
      { key: 'b', allocatedQty: 40, availableQty: 80 },
    ], 1)
    expect(rebalanced.rows.find((i) => i.key === 'a')?.allocatedQty).toBe(40)
    expect(rebalanced.rows.find((i) => i.key === 'b')?.allocatedQty).toBe(60)
    expect(rebalanced.unallocatedOverflow).toBe(0)
  })

  it('distinguishes 0-day immediate settlement from null paymentDays and clamps month-end dates', () => {
    const zeroDay = computeExecutionScheduleDates({
      outboundDate: '2026-02-10',
      receivedDate: '2026-02-10',
      terms: {
        settlementCycle: 'monthly',
        reconciliationDay: 31,
        reconciliationDaySecondary: null,
        paymentAnchor: 'reconciliation_date',
        paymentDays: 0,
      },
    })
    expect(zeroDay.reconciliationDueDate).toBe('2026-02-28')
    expect(zeroDay.paymentDueDate).toBe('2026-02-28')

    const nullDays = computeExecutionScheduleDates({
      outboundDate: '2026-02-10',
      receivedDate: '2026-02-10',
      terms: {
        settlementCycle: 'monthly',
        reconciliationDay: 31,
        reconciliationDaySecondary: null,
        paymentAnchor: 'reconciliation_date',
        paymentDays: null,
      },
    })
    expect(nullDays.reconciliationDueDate).toBe('2026-02-28')
    expect(nullDays.paymentDueDate).toBeNull()
  })

  it('builds strictly price-free allocation matrix, excludes inventory_cost_trace from purchase usage & never fabricates 0 stock', async () => {
    const pool = createTestPool()
    await seedMaster(pool)

    const pContract = await createFolioContract(pool, {
      title: '港口备库采购合同',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      currency: 'CNY',
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 1000, agreedUnit: '箱', unitPrice: 150 }],
    })
    const sContract = await createFolioContract(pool, {
      title: '销售合同 A',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-1',
      currency: 'CNY',
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 600, agreedUnit: '箱', unitPrice: 200 }],
    })

    // 1. Stockpile inbound 400 boxes (direct_fulfillment -> counts as purchase used)
    await createPactaOrderBatch(pool, {
      actorAuthUserId: 'u-1',
      businessType: 'stockpile',
      shipFromWarehouseId: 'wh-sh',
      lines: [
        {
          productId: 'prod-1',
          orderedBoxQty: 400,
          allocations: [
            {
              contractDirection: 'purchase',
              folioContractId: pContract.id,
              allocatedOrderedBoxQty: 400,
              fulfillmentRole: 'direct_fulfillment',
              targetWarehouseFolioId: 'wh-sh',
            },
          ],
        },
      ],
    })

    // 2. Port warehouse sale outbound 250 boxes tracing back to pContract via inventory_cost_trace (MUST NOT double-deduct pContract!)
    await createPactaOrderBatch(pool, {
      actorAuthUserId: 'u-1',
      businessType: 'normal_trade',
      shipFromWarehouseId: 'wh-sh',
      lines: [
        {
          productId: 'prod-1',
          orderedBoxQty: 250,
          allocations: [
            {
              contractDirection: 'purchase',
              folioContractId: pContract.id,
              allocatedOrderedBoxQty: 250,
              fulfillmentRole: 'inventory_cost_trace',
              costSourceMode: 'contract_tier',
              targetWarehouseFolioId: 'wh-sh',
            },
            {
              contractDirection: 'sale',
              folioContractId: sContract.id,
              allocatedOrderedBoxQty: 250,
              targetWarehouseFolioId: 'wh-sh',
            },
          ],
        },
      ],
    })

    // 3. Also create supply link reserving 400 total (so net reservedPending = 400 - 250 = 150)
    await createFolioContractSupplyLink(pool, {
      purchaseContractId: pContract.id,
      salesContractId: sContract.id,
      productId: 'prod-1',
      deliveryMode: 'port_warehouse',
      targetWarehouseFolioId: 'wh-sh',
      costSourceMode: 'contract_tier',
      plannedQuantity: 400,
    })

    // Verify purchase progress only deducted 400 (NOT 400 + 250 = 650!)
    const progress = await getContractFulfillmentProgress(pool, pContract.id)
    expect(progress?.productProgress[0]?.orderedPendingPickupBoxQty).toBe(400)
    expect(progress?.productProgress[0]?.remainingAvailableQty).toBe(600)

    const matrix = await buildPriceFreeAllocationMatrix(pool, { perspective: 'purchase' })
    expect(matrix.rows).toHaveLength(1)
    const row = matrix.rows[0]!
    expect(row.purchaseUsedQty).toBe(400)
    expect(row.salesAllocatedQty).toBe(400) // 250 delivered + 150 net reserved
    expect(row.salesDeliveredQty).toBe(250)
    expect(row.salesReservedPendingQty).toBe(150)
    expect(row.unallocatedBalanceQty).toBe(600)
    // Stoka schema is absent in isolated test DB -> stock MUST be null (missing), NEVER silent 0
    expect(row.availableStockQtyTon).toBeNull()
    expect(row.stockBaselineStatus).toBe('missing')

    // STRICT PRICE-FREE ASSERTION: serialized JSON must contain ZERO price/cost/margin/profit/revenue keys!
    const serialized = JSON.stringify(matrix)
    for (const forbidden of [
      '"unitPrice"',
      '"lineTotalAmount"',
      '"totalAmount"',
      '"estimatedMarginAmount"',
      '"estimatedMarginRate"',
      '"estimatedRevenueAmount"',
      '"estimatedPurchaseCostAmount"',
      '"purchaseCostAmount"',
      '"revenueAmount"',
      '"profitSnapshot"',
      '"taxRate"',
    ]) {
      expect(serialized).not.toContain(forbidden)
    }
  })
})
