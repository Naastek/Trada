import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import {
  RatioAllocationError,
  allocateByRatios,
  applyOverrideAddendumToParent,
  archiveFolioContract,
  assignPactaDispatchAndPickup,
  buildPriceFreeAllocationMatrix,
  computeExecutionScheduleDates,
  createFolioContract,
  createFolioContractSupplyLink,
  createPactaOrderBatch,
  ensureCoreSchema,
  getContractFulfillmentProgress,
  getContractHierarchyPreview,
  inspectCoreHierarchyRollbackConflicts,
  inspectParentOverrideImpact,
  loadStokaLiveStockMap,
  rebalanceOverflowQuantities,
  recordPactaReceipt,
  rollbackContractHierarchyAndM2mSchema,
  updateFolioContract,
} from './index.js'
import { listActiveOverrideRetroactiveGrants } from './richerFinance.js'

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
      ('prod-1', 'products', 'FP-000001', '{"产品名称":"起酥油","规格名称":"16 kg/箱","包装单位":"箱","每包装净重":16,"净重单位":"kg"}'::jsonb),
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
    const stockpileBatch = await createPactaOrderBatch(pool, {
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
    const saleOutboundBatch = await createPactaOrderBatch(pool, {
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

    // 3. Also create supply link reserving 400 total (so net reservedPending = 400 - delivered)
    await createFolioContractSupplyLink(pool, {
      purchaseContractId: pContract.id,
      salesContractId: sContract.id,
      productId: 'prod-1',
      deliveryMode: 'port_warehouse',
      targetWarehouseFolioId: 'wh-sh',
      costSourceMode: 'contract_tier',
      plannedQuantity: 400,
    })

    // Before dispatch (pending_pickup), salesDeliveredQty MUST remain 0 (never count unshipped ordered qty as delivered!)
    const matrixBeforePickup = await buildPriceFreeAllocationMatrix(pool, { perspective: 'purchase' })
    expect(matrixBeforePickup.rows[0]!.salesDeliveredQty).toBe(0)
    expect(matrixBeforePickup.rows[0]!.salesReservedPendingQty).toBe(400)

    // Verify purchase progress only deducted 400 (NOT 400 + 250 = 650!)
    const progress = await getContractFulfillmentProgress(pool, pContract.id)
    expect(progress?.productProgress[0]?.orderedPendingPickupBoxQty).toBe(400)
    expect(progress?.productProgress[0]?.remainingAvailableQty).toBe(600)

    // Dispatch both batches so 250 boxes are genuinely picked up / delivered
    await assignPactaDispatchAndPickup(pool, stockpileBatch.dispatchBatchId, {
      pickupDate: '2026-04-05',
      vehicles: [{ vehicleNumber: '沪A10001', lineUpdates: [{ fulfillmentLineId: stockpileBatch.lineIds[0]!, pickupBoxQty: 400 }] }],
    })
    await assignPactaDispatchAndPickup(pool, saleOutboundBatch.dispatchBatchId, {
      pickupDate: '2026-04-06',
      vehicles: [{ vehicleNumber: '沪A10002', lineUpdates: [{ fulfillmentLineId: saleOutboundBatch.lineIds[0]!, pickupBoxQty: 250 }] }],
    })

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

  it('[Blocker 4] never emits negative remainder lines and rejects impossible positive integer splits', () => {
    // 2 boxes split into 4 x 25% with step=1 CANNOT give 4 positive integer rows -> must throw RatioAllocationError
    expect(() =>
      allocateByRatios(
        2,
        [
          { key: 'a', ratioPercent: 25 },
          { key: 'b', ratioPercent: 25 },
          { key: 'c', ratioPercent: 25 },
          { key: 'd', ratioPercent: 25 },
        ],
        { step: 1 },
      ),
    ).toThrow(RatioAllocationError)

    // 5 boxes split into 4 x 25% with step=1 -> all positive, exact sum = 5, zero negatives
    const valid = allocateByRatios(
      5,
      [
        { key: 'a', ratioPercent: 25 },
        { key: 'b', ratioPercent: 25 },
        { key: 'c', ratioPercent: 25 },
        { key: 'd', ratioPercent: 25 },
      ],
      { step: 1 },
    )
    expect(valid.ratioBalanced).toBe(true)
    expect(valid.rows.every((r) => r.allocatedQty > 0)).toBe(true)
    expect(valid.rows.reduce((acc, r) => acc + r.allocatedQty, 0)).toBe(5)
  })

  it('[Blocker 3] excludes pending_pickup from framework rollup, blocks mixed-unit naive summation, and replays Stoka stock through asOfDate', async () => {
    const pool = createTestPool()
    await seedMaster(pool)

    // Framework contract in 吨
    const fw = await createFolioContract(pool, {
      title: '年度吨数框架',
      contractKind: 'purchase',
      documentNature: 'framework',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 100, agreedUnit: '吨' }],
    })
    // Child 1 in 吨 (10 吨), with an unshipped pending_pickup order -> MUST NOT count as fulfilled!
    const childTon = await createFolioContract(pool, {
      title: '吨数子单',
      contractKind: 'purchase',
      documentNature: 'formal',
      parentContractId: fw.id,
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 10, agreedUnit: '吨' }],
    })
    await createPactaOrderBatch(pool, {
      actorAuthUserId: 'u-1',
      businessType: 'normal_trade',
      lines: [
        {
          productId: 'prod-1',
          orderedBoxQty: 500, // 8 tons if picked up, but still pending_pickup!
          allocations: [{ contractDirection: 'purchase', folioContractId: childTon.id, allocatedOrderedBoxQty: 500 }],
        },
      ],
    })

    const fwBeforePickup = await getContractFulfillmentProgress(pool, fw.id)
    expect(fwBeforePickup?.frameworkRollup?.committedByChildrenQty).toBe(10)
    expect(fwBeforePickup?.frameworkRollup?.fulfilledViaChildrenQty).toBe(0)
    expect(fwBeforePickup?.frameworkRollup?.fulfilledViaChildrenTon).toBe(0)

    // Child 2 in incompatible unit '托' (no conversion to 吨) -> committedByChildrenQty MUST be null, NEVER 10 + 50 = 60!
    await createFolioContract(pool, {
      title: '不同单位无换算子单',
      contractKind: 'purchase',
      documentNature: 'formal',
      parentContractId: fw.id,
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 50, agreedUnit: '托' }],
    })
    const fwMixedUnit = await getContractFulfillmentProgress(pool, fw.id)
    expect(fwMixedUnit?.frameworkRollup?.committedByChildrenQty).toBeNull()
    expect(fwMixedUnit?.frameworkRollup?.remainingUncommittedQty).toBeNull()
    expect(fwMixedUnit?.frameworkRollup?.unitMismatchReason).toBeTruthy()

    // Now verify Stoka live stock replay: balance (100t on 2026-04-01) + post-balance arrival (30t) - post-balance net outbound (40t) = 90t
    await pool.query(`
      CREATE SCHEMA IF NOT EXISTS stoka;
      CREATE TABLE stoka.warehouses (id text PRIMARY KEY, warehouse_name text);
      CREATE TABLE stoka.shipment_schedule_snapshots (id text PRIMARY KEY, is_current boolean NOT NULL, source_document jsonb NOT NULL);
      CREATE TABLE stoka.folio_source_bindings (source_table text NOT NULL, source_id text NOT NULL, folio_record_id text NOT NULL, status text NOT NULL);
      CREATE TABLE stoka.inventories (id text PRIMARY KEY, warehouse_id text NOT NULL, product_id text NOT NULL, on_hand_qty_ton numeric(18,3) NOT NULL, balance_date date NOT NULL, source_snapshot_id text NOT NULL, status text NOT NULL, update_source text NOT NULL);
      CREATE TABLE stoka.shipment_schedule_lines (id text PRIMARY KEY, snapshot_id text NOT NULL, target_warehouse_id text NOT NULL, product_id text NOT NULL, quantity_ton numeric(18,3) NOT NULL, available_date date NOT NULL, delay_days integer NOT NULL DEFAULT 0);

      INSERT INTO stoka.warehouses (id, warehouse_name) VALUES ('st-wh-1', '星双耀上海大仓');
      INSERT INTO stoka.shipment_schedule_snapshots (id, is_current, source_document) VALUES ('snap-1', true, '{"kind":"web_matrix"}'::jsonb);
      INSERT INTO stoka.folio_source_bindings (source_table, source_id, folio_record_id, status) VALUES
        ('warehouses', 'st-wh-1', 'wh-sh', 'active'),
        ('products', 'st-prod-1', 'prod-1', 'active');
      INSERT INTO stoka.inventories (id, warehouse_id, product_id, on_hand_qty_ton, balance_date, source_snapshot_id, status, update_source)
        VALUES ('inv-1', 'st-wh-1', 'st-prod-1', 100, '2026-04-01', 'snap-1', 'normal', 'web_matrix');
      -- Pre-balance arrival (2026-03-31) MUST be ignored; post-balance arrival (2026-04-05) +30t MUST be added; future arrival (2026-04-20 > asOfDate) MUST be ignored
      INSERT INTO stoka.shipment_schedule_lines (id, snapshot_id, target_warehouse_id, product_id, quantity_ton, available_date, delay_days) VALUES
        ('arr-old', 'snap-1', 'st-wh-1', 'st-prod-1', 50, '2026-03-31', 0),
        ('arr-post', 'snap-1', 'st-wh-1', 'st-prod-1', 30, '2026-04-03', 2),
        ('arr-future', 'snap-1', 'st-wh-1', 'st-prod-1', 40, '2026-04-20', 0);
    `)

    // Outbound 1: normal picked_up 1000 boxes @ 16kg = 16t on 2026-04-06
    const ob1 = await createPactaOrderBatch(pool, {
      actorAuthUserId: 'u-1',
      businessType: 'normal_trade',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipFromWarehouseId: 'wh-sh',
      lines: [{ productId: 'prod-1', orderedBoxQty: 1000 }],
    })
    await assignPactaDispatchAndPickup(pool, ob1.dispatchBatchId, {
      pickupDate: '2026-04-06',
      vehicles: [{ vehicleNumber: '沪B10001', lineUpdates: [{ fulfillmentLineId: ob1.lineIds[0]!, pickupBoxQty: 1000 }] }],
    })

    // Outbound 2: partial return reusable (picked up 1000 boxes = 16t, received 500 boxes = 8t -> net outbound = 8t!)
    const ob2 = await createPactaOrderBatch(pool, {
      actorAuthUserId: 'u-1',
      businessType: 'normal_trade',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipFromWarehouseId: 'wh-sh',
      lines: [{ productId: 'prod-1', orderedBoxQty: 1000 }],
    })
    await assignPactaDispatchAndPickup(pool, ob2.dispatchBatchId, {
      pickupDate: '2026-04-08',
      vehicles: [{ vehicleNumber: '沪B10002', lineUpdates: [{ fulfillmentLineId: ob2.lineIds[0]!, pickupBoxQty: 1000 }] }],
    })
    await recordPactaReceipt(pool, ob2.lineIds[0]!, {
      receivedBoxQty: 500,
      returnDisposition: 'reusable',
    })

    // Outbound 3: partial return damaged_loss (picked up 1000 boxes = 16t, received 500 -> damaged goods do NOT return, net outbound = full 16t!)
    const ob3 = await createPactaOrderBatch(pool, {
      actorAuthUserId: 'u-1',
      businessType: 'normal_trade',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipFromWarehouseId: 'wh-sh',
      lines: [{ productId: 'prod-1', orderedBoxQty: 1000 }],
    })
    await assignPactaDispatchAndPickup(pool, ob3.dispatchBatchId, {
      pickupDate: '2026-04-09',
      vehicles: [{ vehicleNumber: '沪B10003', lineUpdates: [{ fulfillmentLineId: ob3.lineIds[0]!, pickupBoxQty: 1000 }] }],
    })
    await recordPactaReceipt(pool, ob3.lineIds[0]!, {
      receivedBoxQty: 500,
      returnDisposition: 'damaged_loss',
    })

    // Outbound 4: still pending_pickup -> MUST NOT deduct physical warehouse stock
    await createPactaOrderBatch(pool, {
      actorAuthUserId: 'u-1',
      businessType: 'normal_trade',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipFromWarehouseId: 'wh-sh',
      lines: [{ productId: 'prod-1', orderedBoxQty: 2000 }],
    })

    const stockMap = await loadStokaLiveStockMap(pool, '2026-04-15')
    const fact = stockMap.get('wh-sh::prod-1')
    expect(fact?.baselineStatus).toBe('ok')
    expect(fact?.baselineQtyTon).toBe(100)
    expect(fact?.arrivalsAfterBalanceTon).toBe(30)
    expect(fact?.netOutboundAfterBalanceTon).toBe(40) // 16 + 8 + 16
    expect(fact?.onHandQtyTon).toBe(90) // 100 + 30 - 40
  })

  it('[Blocker 5] inspects all executions split from one fulfillment_line, aborts on lock-check failure, and persists retroactive grants', async () => {
    const pool = createTestPool()
    await seedMaster(pool)

    const parent = await createFolioContract(pool, {
      title: '被修订主采购合同',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      currency: 'CNY',
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 500, agreedUnit: '箱', unitPrice: 100 }],
    })
    const batch = await createPactaOrderBatch(pool, {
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
    await assignPactaDispatchAndPickup(pool, batch.dispatchBatchId, {
      pickupDate: '2026-04-05',
      vehicles: [{ vehicleNumber: '沪C10001', lineUpdates: [{ fulfillmentLineId: batch.lineIds[0]!, pickupBoxQty: 200 }] }],
    })

    const allocIdRes = await pool.query<{ id: string }>(
      `SELECT id FROM pacta.contract_allocations WHERE fulfillment_line_id = $1`,
      [batch.lineIds[0]],
    )
    const purchaseAllocId = allocIdRes.rows[0]!.id

    // Simulate Richer tables with 2 executions split from the SAME fulfillment_line (exec-locked & exec-unlocked)
    await pool.query(`
      CREATE TABLE public.legal_contracts (id text PRIMARY KEY, folio_contract_id text);
      CREATE TABLE public.executions (
        id text PRIMARY KEY,
        pacta_fulfillment_line_id text,
        pacta_purchase_allocation_id text,
        pacta_sale_allocation_id text,
        quantity numeric(18,3) NOT NULL,
        execution_date date NOT NULL
      );
      CREATE TABLE public.settlement_periods (id text PRIMARY KEY, legal_contract_id text, status text NOT NULL, period_start date NOT NULL, period_end date NOT NULL);
      CREATE TABLE public.settlement_revisions (id text PRIMARY KEY, period_id text NOT NULL);
      CREATE TABLE public.settlement_lines (id text PRIMARY KEY, revision_id text NOT NULL, execution_id text NOT NULL);

      INSERT INTO public.legal_contracts (id, folio_contract_id) VALUES ('rc-1', $1);
      INSERT INTO public.executions (id, pacta_fulfillment_line_id, pacta_purchase_allocation_id, quantity, execution_date) VALUES
        ('exec-1', $2, $3, 120, '2026-04-05'),
        ('exec-2', $2, $3, 80, '2026-04-05');
      INSERT INTO public.settlement_periods (id, legal_contract_id, status, period_start, period_end) VALUES ('sp-1', 'rc-1', 'confirmed', '2026-04-01', '2026-04-04');
      INSERT INTO public.settlement_revisions (id, period_id) VALUES ('sr-1', 'sp-1');
      INSERT INTO public.settlement_lines (id, revision_id, execution_id) VALUES ('sl-1', 'sr-1', 'exec-1');
    `, [parent.id, batch.lineIds[0], purchaseAllocId])

    // Both executions from the same fulfillment_line MUST appear (never overwrite exec-1 with exec-2!)
    const impact = await inspectParentOverrideImpact(pool, parent.id)
    expect(impact.lockedBatches.map((b) => b.executionId)).toEqual(['exec-1'])
    expect(impact.inTransitUnlockedBatches.map((b) => b.executionId)).toEqual(['exec-2'])

    // Lock-check DB failure MUST throw OVERRIDE_LOCK_CHECK_FAILED rather than returning empty locks!
    const failingClient = {
      query: async (sql: string, params?: unknown[]) => {
        if (typeof sql === 'string' && sql.includes('settlement_lines')) {
          throw new Error('simulated connection reset during lock check')
        }
        return pool.query(sql, params)
      },
    }
    await expect(inspectParentOverrideImpact(failingClient, parent.id)).rejects.toThrow(/锁账状态核验失败/)

    // Applying override addendum checking locked exec-1 MUST be rejected (409)
    const addendum = await createFolioContract(pool, {
      title: '调价修订补充协议',
      contractKind: 'purchase',
      documentNature: 'addendum',
      addendumMode: 'override',
      parentContractId: parent.id,
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 500, agreedUnit: '箱', unitPrice: 120 }],
    })
    await expect(
      applyOverrideAddendumToParent(pool, addendum, {
        recalculateExecutionIds: ['exec-1'],
        actorAuthUserId: 'u-1',
      }),
    ).rejects.toThrow(/已财务对账锁账/)

    // Applying override addendum checking unlocked exec-2 persists explicit grant in folio.override_retroactive_grants
    const applied = await applyOverrideAddendumToParent(pool, addendum, {
      recalculateExecutionIds: ['exec-2'],
      actorAuthUserId: 'u-1',
    })
    expect(applied.approvedRetroactiveExecutionIds).toEqual(['exec-2'])
    const grants = await listActiveOverrideRetroactiveGrants(pool, ['exec-1', 'exec-2'])
    expect(grants).toHaveLength(1)
    expect(grants[0]!.executionId).toBe('exec-2')
    expect(grants[0]!.addendumContractId).toBe(addendum.id)
    expect(grants[0]!.parentContractId).toBe(parent.id)
  })

  it('[Blocker 7] blocks Core rollback when multi-tier quotas exist and restores original composite PK after cleanup', async () => {
    const pool = createTestPool()
    await seedMaster(pool)

    // Create a legacy single-tier contract and a new multi-tier contract
    const legacy = await createFolioContract(pool, {
      title: '历史单档合同',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 300, agreedUnit: '箱', unitPrice: 100 }],
    })
    const multiTier = await createFolioContract(pool, {
      title: '同品多档新合同',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      productQuotas: [
        { productId: 'prod-1', tierIndex: 0, tierLabel: 'A 档', agreedQuantity: 100, agreedUnit: '箱', unitPrice: 100 },
        { productId: 'prod-1', tierIndex: 1, tierLabel: 'B 档', agreedQuantity: 200, agreedUnit: '箱', unitPrice: 95 },
      ],
    })

    // Conflict check MUST detect multi-tier contract and rollback MUST abort explicitly!
    const conflicts = await inspectCoreHierarchyRollbackConflicts(pool)
    expect(conflicts.length).toBeGreaterThan(0)
    expect(conflicts.some((c) => c.kind === 'multi_tier_contract_product' && c.samples.some((s) => s.includes(multiTier.id)))).toBe(true)
    await expect(rollbackContractHierarchyAndM2mSchema(pool)).rejects.toThrow(/CORE_ROLLBACK_CONFLICT_DETECTED/)

    // Remove the non-zero tier rows, then rollback MUST succeed and preserve legacy contract data
    await pool.query(`DELETE FROM folio.contract_products WHERE contract_id = $1 AND tier_index > 0`, [multiTier.id])
    await rollbackContractHierarchyAndM2mSchema(pool)

    const remaining = await pool.query<{ contract_id: string; product_id: string }>(
      `SELECT contract_id, product_id FROM folio.contract_products WHERE contract_id = $1`,
      [legacy.id],
    )
    expect(remaining.rows).toHaveLength(1)

    // Verify old composite PK (contract_id, product_id) is restored: duplicate (contract_id, product_id) insert MUST now fail!
    await expect(
      pool.query(
        `INSERT INTO folio.contract_products (contract_id, product_id, sort_order) VALUES ($1, 'prod-1', 1)`,
        [legacy.id],
      ),
    ).rejects.toThrow()

    // Verify newly introduced tables were cleanly dropped
    await expect(pool.query(`SELECT 1 FROM folio.contract_supply_links LIMIT 0`)).rejects.toThrow()
    await expect(pool.query(`SELECT 1 FROM folio.override_retroactive_grants LIMIT 0`)).rejects.toThrow()
  })

  it('[V2 Wave 1B] conserves delivered qty across sibling supply links, keeps null plannedQuantity as null, and never swallows non-42P01 DB errors', async () => {
    const pool = createTestPool()
    await seedMaster(pool)

    const pContract = await createFolioContract(pool, {
      title: '双预占防翻倍采购合同',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 300, agreedUnit: '箱' }],
    })
    const sContract = await createFolioContract(pool, {
      title: '双预占防翻倍销售合同',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-1',
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 300, agreedUnit: '箱' }],
    })

    // Two sibling supply links on the exact same (purchase, sale, product): 50 + 50
    await createFolioContractSupplyLink(pool, {
      purchaseContractId: pContract.id,
      salesContractId: sContract.id,
      productId: 'prod-1',
      deliveryMode: 'direct_ship',
      costSourceMode: 'contract_tier',
      plannedQuantity: 50,
    })
    await createFolioContractSupplyLink(pool, {
      purchaseContractId: pContract.id,
      salesContractId: sContract.id,
      productId: 'prod-1',
      deliveryMode: 'direct_ship',
      costSourceMode: 'contract_tier',
      plannedQuantity: 50,
    })

    // Actual shipped quantity = 40 (MUST NOT become 80 across the 2 links!)
    const batch1 = await createPactaOrderBatch(pool, {
      actorAuthUserId: 'u-1',
      businessType: 'normal_trade',
      lines: [
        {
          productId: 'prod-1',
          orderedBoxQty: 40,
          allocations: [
            { contractDirection: 'purchase', folioContractId: pContract.id, allocatedOrderedBoxQty: 40 },
            { contractDirection: 'sale', folioContractId: sContract.id, allocatedOrderedBoxQty: 40 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batch1.dispatchBatchId, {
      pickupDate: '2026-04-10',
      vehicles: [{ vehicleNumber: '沪D10001', lineUpdates: [{ fulfillmentLineId: batch1.lineIds[0]!, pickupBoxQty: 40 }] }],
    })

    const matrix40 = await buildPriceFreeAllocationMatrix(pool, { perspective: 'purchase' })
    const row40 = matrix40.rows.find((r) => r.contractId === pContract.id)!
    expect(row40.salesDeliveredQty).toBe(40) // strictly 40, NEVER 80!
    expect(row40.salesReservedPendingQty).toBe(60) // strictly 10 + 50 = 60, NEVER 20!
    expect(row40.salesAllocatedQty).toBe(100)
    const linkChildren40 = row40.children.filter((c) => c.rowKey.startsWith('link:'))
    expect(linkChildren40).toHaveLength(2)
    expect(linkChildren40[0]!.deliveredQty).toBe(40)
    expect(linkChildren40[0]!.reservedPendingQty).toBe(10)
    expect(linkChildren40[1]!.deliveredQty).toBe(0)
    expect(linkChildren40[1]!.reservedPendingQty).toBe(50)

    // Ship another 80 (total actual delivered = 120 > 50 + 50 = 100): excess 20 must go to direct excess edge!
    const batch2 = await createPactaOrderBatch(pool, {
      actorAuthUserId: 'u-1',
      businessType: 'normal_trade',
      lines: [
        {
          productId: 'prod-1',
          orderedBoxQty: 80,
          allocations: [
            { contractDirection: 'purchase', folioContractId: pContract.id, allocatedOrderedBoxQty: 80 },
            { contractDirection: 'sale', folioContractId: sContract.id, allocatedOrderedBoxQty: 80 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batch2.dispatchBatchId, {
      pickupDate: '2026-04-11',
      vehicles: [{ vehicleNumber: '沪D10002', lineUpdates: [{ fulfillmentLineId: batch2.lineIds[0]!, pickupBoxQty: 80 }] }],
    })

    const matrix120 = await buildPriceFreeAllocationMatrix(pool, { perspective: 'purchase' })
    const row120 = matrix120.rows.find((r) => r.contractId === pContract.id)!
    expect(row120.salesDeliveredQty).toBe(120)
    expect(row120.salesReservedPendingQty).toBe(0)
    expect(row120.children.reduce((acc, c) => acc + c.deliveredQty, 0)).toBe(120)
    expect(row120.children.some((c) => c.rowKey.startsWith('delivered-excess:') && c.deliveredQty === 20)).toBe(true)

    // Null plannedQuantity MUST stay null (never silently coerced to 0!)
    const pNull = await createFolioContract(pool, {
      title: '未知预占采购合同',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 200, agreedUnit: '箱' }],
    })
    const sNull = await createFolioContract(pool, {
      title: '未知预占销售合同',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-1',
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 200, agreedUnit: '箱' }],
    })
    await createFolioContractSupplyLink(pool, {
      purchaseContractId: pNull.id,
      salesContractId: sNull.id,
      productId: 'prod-1',
      deliveryMode: 'direct_ship',
      costSourceMode: 'contract_tier',
      plannedQuantity: null,
    })
    const matrixNull = await buildPriceFreeAllocationMatrix(pool, { perspective: 'purchase' })
    const rowNull = matrixNull.rows.find((r) => r.contractId === pNull.id)!
    const childNull = rowNull.children.find((c) => c.rowKey.startsWith('link:'))!
    expect(childNull.reservedPendingQty).toBeNull()
    expect(childNull.matchedTotalQty).toBeNull()
    expect(rowNull.salesReservedPendingQty).toBeNull()
    expect(rowNull.salesAllocatedQty).toBeNull()
    expect(rowNull.unallocatedBalanceQty).toBeNull()
    // [Redline Blocker 2] Summary MUST NOT silently coerce null row metrics to 0!
    const singleNullMatrix = await buildPriceFreeAllocationMatrix(pool, {
      perspective: 'purchase',
      allowedContractIds: new Set([pNull.id, sNull.id]),
    })
    expect(singleNullMatrix.rows).toHaveLength(1)
    expect(singleNullMatrix.summary.totalAgreedQty).toBe(200)
    expect(singleNullMatrix.summary.totalSalesAllocatedQty).toBeNull()
    expect(singleNullMatrix.summary.totalUnallocatedBalanceQty).toBeNull()
    expect(matrixNull.summary.totalSalesAllocatedQty).toBeNull()
    expect(matrixNull.summary.totalUnallocatedBalanceQty).toBeNull()

    // Read path MUST execute ZERO DDL (no CREATE/ALTER/UPDATE during listFolioContractSupplyLinks / buildPriceFreeAllocationMatrix)
    const executedSql: string[] = []
    const spyClient = {
      query: async (sql: string, params?: unknown[]) => {
        executedSql.push(sql)
        return pool.query(sql, params)
      },
    }
    await buildPriceFreeAllocationMatrix(spyClient, { perspective: 'purchase' })
    expect(executedSql.some((s) => /\b(CREATE|ALTER|UPDATE|INSERT|DELETE)\b/i.test(s))).toBe(false)

    // Non-42P01/3F000 DB errors MUST throw loudly instead of silently returning empty rows!
    const permDeniedClient = {
      query: async (sql: string, params?: unknown[]) => {
        if (sql.includes('pacta.contract_allocations') && !sql.includes('information_schema')) {
          throw Object.assign(new Error('permission denied for table contract_allocations'), { code: '42501' })
        }
        return pool.query(sql, params)
      },
    }
    await expect(buildPriceFreeAllocationMatrix(permDeniedClient, { perspective: 'purchase' })).rejects.toThrow(/permission denied/)

    const supplyLinksTimeoutClient = {
      query: async (sql: string, params?: unknown[]) => {
        if (sql.includes('folio.contract_supply_links')) {
          throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' })
        }
        return pool.query(sql, params)
      },
    }
    await expect(buildPriceFreeAllocationMatrix(supplyLinksTimeoutClient, { perspective: 'purchase' })).rejects.toThrow(/timeout/)
  })

  it('[V2 Wave 1B] never fabricates 1:1 pairDelivered edges for ambiguous 2x2 (60/40 x 50/50) lines without paired_allocation_id', async () => {
    const pool = createTestPool()
    await seedMaster(pool)

    const p1 = await createFolioContract(pool, {
      title: '多采 P1',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 100, agreedUnit: '箱' }],
    })
    const p2 = await createFolioContract(pool, {
      title: '多采 P2',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 100, agreedUnit: '箱' }],
    })
    const s1 = await createFolioContract(pool, {
      title: '多销 S1',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-1',
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 100, agreedUnit: '箱' }],
    })
    const s2 = await createFolioContract(pool, {
      title: '多销 S2',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-1',
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 100, agreedUnit: '箱' }],
    })

    const batch = await createPactaOrderBatch(pool, {
      actorAuthUserId: 'u-1',
      businessType: 'normal_trade',
      lines: [
        {
          productId: 'prod-1',
          orderedBoxQty: 100,
          allocations: [
            { contractDirection: 'purchase', folioContractId: p1.id, allocatedOrderedBoxQty: 60 },
            { contractDirection: 'purchase', folioContractId: p2.id, allocatedOrderedBoxQty: 40 },
            { contractDirection: 'sale', folioContractId: s1.id, allocatedOrderedBoxQty: 50 },
            { contractDirection: 'sale', folioContractId: s2.id, allocatedOrderedBoxQty: 50 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batch.dispatchBatchId, {
      pickupDate: '2026-04-12',
      vehicles: [{ vehicleNumber: '沪E10001', lineUpdates: [{ fulfillmentLineId: batch.lineIds[0]!, pickupBoxQty: 100 }] }],
    })

    // Purchase perspective: each purchase keeps its true used qty (60 / 40), ZERO fabricated 30/30 or 20/20 pair edges!
    const pMatrix = await buildPriceFreeAllocationMatrix(pool, { perspective: 'purchase' })
    const p1Row = pMatrix.rows.find((r) => r.contractId === p1.id)!
    const p2Row = pMatrix.rows.find((r) => r.contractId === p2.id)!
    expect(p1Row.purchaseUsedQty).toBe(60)
    expect(p2Row.purchaseUsedQty).toBe(40)
    expect(p1Row.children.filter((c) => c.rowType === 'contract_link')).toHaveLength(0)
    expect(p2Row.children.filter((c) => c.rowType === 'contract_link')).toHaveLength(0)

    // Sales perspective (even when permission-scoped to only s1!): s1 keeps its real delivered=50, ZERO fabricated 1:1 edges!
    const sMatrixScoped = await buildPriceFreeAllocationMatrix(pool, {
      perspective: 'sales',
      allowedContractIds: new Set([s1.id]),
    })
    expect(sMatrixScoped.rows).toHaveLength(1)
    expect(sMatrixScoped.rows[0]!.salesDeliveredQty).toBe(50)
    expect(sMatrixScoped.rows[0]!.children.filter((c) => c.rowType === 'contract_link')).toHaveLength(0)
  })

  it('[V2 Redline Blocker 3A] shared purchase matrix preserves full conservation math while hiding out-of-scope counterpart contracts, customer names, and volumes', async () => {
    const pool = createTestPool()
    await seedMaster(pool)
    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('grp-b', 'groups', 'FG-000002', '{"集团名称":"B机密集团"}'::jsonb),
        ('cust-b', 'entities', 'FE-000004', '{"全名":"B机密客户有限公司","简称":"B机密客户","主体角色":["客户"],"所属集团":["grp-b"]}'::jsonb)
    `)

    const sharedPurchase = await createFolioContract(pool, {
      title: '共享采购合同 100吨',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      customerGroupId: null,
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 100, agreedUnit: '吨' }],
    })
    const saleA = await createFolioContract(pool, {
      title: 'A集团销售合同',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-1',
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 60, agreedUnit: '吨' }],
    })
    const saleB = await createFolioContract(pool, {
      title: 'B机密销售合同',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['cust-b'],
      customerGroupId: 'grp-b',
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 60, agreedUnit: '吨' }],
    })

    const batchA = await createPactaOrderBatch(pool, {
      actorAuthUserId: 'u-a',
      customerGroupId: 'grp-1',
      businessType: 'normal_trade',
      lines: [
        {
          productId: 'prod-1',
          orderedBoxQty: 30,
          allocations: [
            { contractDirection: 'purchase', folioContractId: sharedPurchase.id, allocatedOrderedBoxQty: 30 },
            { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 30 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batchA.dispatchBatchId, {
      pickupDate: '2026-04-15',
      vehicles: [{ vehicleNumber: '沪A30001', lineUpdates: [{ fulfillmentLineId: batchA.lineIds[0]!, pickupBoxQty: 30 }] }],
    })

    const batchB = await createPactaOrderBatch(pool, {
      actorAuthUserId: 'u-b',
      customerGroupId: 'grp-b',
      businessType: 'normal_trade',
      lines: [
        {
          productId: 'prod-1',
          orderedBoxQty: 40,
          allocations: [
            { contractDirection: 'purchase', folioContractId: sharedPurchase.id, allocatedOrderedBoxQty: 40 },
            { contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 40 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batchB.dispatchBatchId, {
      pickupDate: '2026-04-16',
      vehicles: [{ vehicleNumber: '沪B40001', lineUpdates: [{ fulfillmentLineId: batchB.lineIds[0]!, pickupBoxQty: 40 }] }],
    })

    // Group A actor sees sharedPurchase + saleA, MUST NOT see Group B's sale contract, customer name, or 40t child row
    const scopedMatrix = await buildPriceFreeAllocationMatrix(pool, {
      perspective: 'purchase',
      allowedContractIds: new Set([sharedPurchase.id, saleA.id]),
    })
    expect(scopedMatrix.rows).toHaveLength(1)
    const pRow = scopedMatrix.rows[0]!
    expect(pRow.salesDeliveredQty).toBe(70)
    expect(pRow.unallocatedBalanceQty).toBe(30)
    expect(pRow.children).toHaveLength(1)
    expect(pRow.children[0]!.counterpartContractId).toBe(saleA.id)
    expect(pRow.children[0]!.deliveredQty).toBe(30)

    const serialized = JSON.stringify(scopedMatrix)
    expect(serialized).not.toContain(saleB.id)
    expect(serialized).not.toContain(saleB.code)
    expect(serialized).not.toContain('B机密销售合同')
    expect(serialized).not.toContain('B机密客户')
    expect(pRow.children.some((c) => c.deliveredQty === 40)).toBe(false)
  })
})
