import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import {
  assignPactaDispatchAndPickup,
  createFolioContract,
  createPactaOrderBatch,
  ensureCoreSchema,
  getContractFulfillmentProgress,
  listPriceFreeFolioContracts,
  listRicherFulfillmentFeed,
  listStokaCustomerOrdersProjection,
  nextPactaCode,
  previewCrossContractSplit,
  recordPactaReceipt,
  syncFormDeskExportToPacta,
  syncPactaSequencesToMax,
  upsertFolioContractFromRicher,
} from './index.js'

function createTestPool() {
  const db = newDb()
  const { Pool } = db.adapters.createPg()
  return new Pool()
}

async function seedBaseMasterData(pool: ReturnType<typeof createTestPool>) {
  await ensureCoreSchema(pool)
  await pool.query(`
    INSERT INTO folio.records (id, kind, code, fields) VALUES
      ('grp-zx', 'groups', 'FG-000001', '{"集团名称":"正新集团","往来角色":["客户"]}'::jsonb),
      ('own-hw', 'entities', 'FE-000001', '{"全名":"恒伟实创（上海）","简称":"恒伟实创","主体用途":["我方主体"]}'::jsonb),
      ('sup-1', 'entities', 'FE-000002', '{"全名":"南侨食品","简称":"南侨","主体用途":["往来主体"],"往来角色":["供应商"]}'::jsonb),
      ('cust-1', 'entities', 'FE-000003', '{"全名":"上海正新食品有限公司","简称":"上海正新","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-zx"]}'::jsonb),
      ('prod-16', 'products', 'FP-000001', '{"产品名称":"紫维艺起酥油","产品全名":"紫维艺起酥油 16KG/箱","规格名称":"16 kg/箱","包装单位":"箱","每包装净含量":16,"计量单位":"kg","每包装净重":16,"净重单位":"kg"}'::jsonb),
      ('prod-20', 'products', 'FP-000002', '{"产品名称":"红维郁起酥油","产品全名":"红维郁起酥油 20KG/箱","规格名称":"20 kg/箱","包装单位":"箱","每包装净含量":20,"计量单位":"kg","每包装净重":20,"净重单位":"kg"}'::jsonb),
      ('wh-sh', 'locations', 'FL-000001', '{"仓库名称":"星双耀上海大仓","所在地区":"上海"}'::jsonb),
      ('wh-dc', 'locations', 'FL-000002', '{"仓库名称":"正新昆山DC仓","所在地区":"江苏昆山"}'::jsonb)
  `)
}

describe('Pacta core-db contract-order-pickup-receipt foundation', () => {
  it('allocates PD/PV codes via native sequences and syncs past existing max', async () => {
    const pool = createTestPool()
    await ensureCoreSchema(pool)

    expect(await nextPactaCode(pool, 'batches')).toBe('PD-000001')
    expect(await nextPactaCode(pool, 'vehicles')).toBe('PV-000001')

    await pool.query(
      `INSERT INTO pacta.dispatch_batches (id, code) VALUES ('b-42', 'PD-000042')`,
    )
    const watermarks = await syncPactaSequencesToMax(pool)
    expect(watermarks.batches).toBe(42)
    expect(await nextPactaCode(pool, 'batches')).toBe('PD-000043')
  })

  it('tracks full 4-stage lifecycle: contract quota -> unpicked order -> pickup/dispatch -> receipt with strict price/PII isolation', async () => {
    const pool = createTestPool()
    await seedBaseMasterData(pool)

    // 1. Contract registered with agreed quantities & totalAmount (price/amount must stay stripped in price-free views)
    const saleContract = await upsertFolioContractFromRicher(pool, {
      direction: 'sale',
      contractStructure: 'complete',
      title: '正新起酥油销售合同 2026-05',
      originalContractNumber: '合同2026051805',
      ownEntityId: 'own-hw',
      counterpartyEntityId: 'cust-1',
      customerGroupId: 'grp-zx',
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 1000, agreedUnit: '箱' }],
      effectiveDate: '2026-05-01',
      expiryDate: '2026-08-31',
      currency: 'CNY',
      totalAmount: 192000,
      actorAuthUserId: 'u-1',
    })

    expect(saleContract.productQuotas).toHaveLength(1)
    expect(saleContract.productQuotas[0]!.agreedQuantity).toBe(1000)
    expect(saleContract.productQuotas[0]!.unitWeightKg).toBe(16)
    expect(saleContract.productQuotas[0]!.agreedQtyTon).toBe(16)

    // Price-free projection strips currency & totalAmount
    const priceFree = await listPriceFreeFolioContracts(pool, { id: saleContract.id })
    expect(priceFree).toHaveLength(1)
    expect('totalAmount' in priceFree[0]!).toBe(false)
    expect('currency' in priceFree[0]!).toBe(false)

    // 2. Stage 1: Order entry (unpicked, no vehicle yet)
    const orderRes = await createPactaOrderBatch(pool, {
      customerGroupId: 'grp-zx',
      customerEntityId: 'cust-1',
      receivingCompanyName: '正新昆山分公司',
      shipFromWarehouseId: 'wh-sh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'wh-dc',
      destinationCity: '江苏昆山',
      receiverName: '张收货',
      receiverPhone: '13800138000',
      receiverAddress: '昆山某路100号',
      orderDate: '2026-05-18',
      arrivalDate: '2026-05-22',
      actorAuthUserId: 'u-1',
      lines: [
        {
          productId: 'prod-16',
          orderedBoxQty: 400,
          allocations: [
            {
              contractDirection: 'sale',
              folioContractId: saleContract.id,
              allocatedOrderedBoxQty: 400,
            },
          ],
        },
      ],
    })

    let prog = await getContractFulfillmentProgress(pool, saleContract.id)
    expect(prog).not.toBeNull()
    expect(prog!.productProgress[0]!.orderedPendingPickupBoxQty).toBe(400)
    expect(prog!.productProgress[0]!.pickedUpInTransitBoxQty).toBe(0)
    expect(prog!.productProgress[0]!.actualPickedUpBoxQty).toBe(0)
    expect(prog!.productProgress[0]!.receivedBoxQty).toBe(0)
    expect(prog!.productProgress[0]!.remainingAvailableQty).toBe(600)
    expect(prog!.orders[0]!.pickupStatus).toBe('pending_pickup')
    expect(prog!.orders[0]!.fulfillmentStatus).toBe('ordered')
    // Strict isolation: no receiver phone/address or price fields on Folio fulfillment progress
    expect(JSON.stringify(prog)).not.toContain('13800138000')
    expect(JSON.stringify(prog)).not.toContain('昆山某路100号')
    expect(JSON.stringify(prog)).not.toContain('192000')

    // 3. Stage 2: Pickup/transport & PDF export
    const dispatchRes = await assignPactaDispatchAndPickup(pool, orderRes.dispatchBatchId, {
      fillDate: '2026-05-20',
      pickupDate: '2026-05-20',
      shippingDate: '2026-05-20',
      actorAuthUserId: 'u-1',
      vehicles: [
        {
          vehicleKey: 'v-1',
          vehicleNumber: '沪A88888',
          vehicleType: '9.6米冷藏车',
          driverName: '李司机',
          driverPhone: '13900139000',
          driverIdCard: '310101199001011234',
          externalSharedTonnage: 8,
          externalTonnageNote: '同车拼表外货8吨',
          lineUpdates: [{ fulfillmentLineId: orderRes.lineIds[0]!, pickupBoxQty: 400 }],
        },
      ],
      documents: [{ side: 'delivery', vehicleKey: 'v-1', fileName: '送货单-沪A88888.pdf', sha256: 'sha-1' }],
    })
    expect(dispatchRes.vehicleGroups[0]!.code).toBe('PV-000001')

    prog = await getContractFulfillmentProgress(pool, saleContract.id)
    expect(prog!.productProgress[0]!.orderedPendingPickupBoxQty).toBe(0)
    expect(prog!.productProgress[0]!.pickedUpInTransitBoxQty).toBe(400)
    expect(prog!.productProgress[0]!.actualPickedUpBoxQty).toBe(400)
    expect(prog!.productProgress[0]!.receivedBoxQty).toBe(0)
    expect(prog!.productProgress[0]!.remainingAvailableQty).toBe(600)
    expect(prog!.orders[0]!.vehicleNumber).toBe('沪A88888')
    expect(prog!.orders[0]!.documentCount).toBe(1)
    expect(JSON.stringify(prog)).not.toContain('310101199001011234')

    // 4. Stage 3: Customer receipt with 1 box transit damage (399 received, keep_open releases 1 box quota)
    const receiptRes = await recordPactaReceipt(pool, orderRes.lineIds[0]!, {
      receivedBoxQty: 399,
      actualReceivedDate: '2026-05-22',
      varianceReason: '途损破箱1箱',
      varianceDisposition: 'keep_open',
      actorAuthUserId: 'u-1',
    })
    expect(receiptRes.receiptStatus).toBe('received_with_variance')
    expect(receiptRes.varianceBoxQty).toBe(1)
    expect(receiptRes.batchFulfillmentStatus).toBe('received')

    prog = await getContractFulfillmentProgress(pool, saleContract.id)
    expect(prog!.productProgress[0]!.inTransitPendingBoxQty).toBe(0)
    expect(prog!.productProgress[0]!.actualPickedUpBoxQty).toBe(400)
    expect(prog!.productProgress[0]!.receivedBoxQty).toBe(399)
    expect(prog!.productProgress[0]!.remainingAvailableQty).toBe(601)

    // Verify Stoka projection uses physical outbound boxes (400) & warehouseDeductionDate (pickup_date 2026-05-20)
    const stokaOrders = await listStokaCustomerOrdersProjection(pool)
    expect(stokaOrders).toHaveLength(1)
    expect(stokaOrders[0]!.outboundBoxQty).toBe(400)
    expect(stokaOrders[0]!.receivedBoxQty).toBe(399)
    expect(stokaOrders[0]!.warehouseDeductionDate).toBe('2026-05-20')

    // Verify Richer feed exposes vehicle group + externalSharedTonnage + ordered/pickup/received
    const richerFeed = await listRicherFulfillmentFeed(pool)
    expect(richerFeed).toHaveLength(1)
    expect(richerFeed[0]!.vehicleGroup?.code).toBe('PV-000001')
    expect(richerFeed[0]!.vehicleGroup?.externalSharedTonnage).toBe(8)
    expect(richerFeed[0]!.pickupBoxQty).toBe(400)
    expect(richerFeed[0]!.receivedBoxQty).toBe(399)
  })

  it('supports cross-contract tail split with FIFO receipt settlement and unlimited framework contracts', async () => {
    const pool = createTestPool()
    await seedBaseMasterData(pool)

    const oldContract = await createFolioContract(pool, {
      title: '旧销售合同',
      originalContractNumber: 'XS-OLD-01',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-zx',
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 502, agreedUnit: '箱' }],
      effectiveDate: '2026-05-01',
      expiryDate: '2026-06-30',
      actorAuthUserId: 'u-1',
    })
    const newContract = await createFolioContract(pool, {
      title: '新销售合同',
      originalContractNumber: 'XS-NEW-02',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-zx',
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 1000, agreedUnit: '箱' }],
      effectiveDate: '2026-06-01',
      expiryDate: '2026-09-30',
      actorAuthUserId: 'u-1',
    })
    const frameworkContract = await createFolioContract(pool, {
      title: '年度框架合同（不限量）',
      contractKind: 'purchase',
      documentNature: 'framework',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['sup-1'],
      productIds: ['prod-16'],
      actorAuthUserId: 'u-1',
    })

    // Preview split for 1,000 boxes starting on oldContract (only 502 available)
    const preview = await previewCrossContractSplit(pool, {
      primaryContractId: oldContract.id,
      productId: 'prod-16',
      requestedBoxQty: 1000,
    })
    expect(preview.needsSplit).toBe(true)
    expect(preview.overflowPendingBoxQty).toBe(0)
    expect(preview.allocations).toHaveLength(2)
    expect(preview.allocations[0]!.folioContractId).toBe(oldContract.id)
    expect(preview.allocations[0]!.allocatedBoxQty).toBe(502)
    expect(preview.allocations[1]!.folioContractId).toBe(newContract.id)
    expect(preview.allocations[1]!.allocatedBoxQty).toBe(498)

    // Create 1 physical line with 2 split allocations + 1 unlimited purchase framework allocation
    const order = await createPactaOrderBatch(pool, {
      customerGroupId: 'grp-zx',
      customerEntityId: 'cust-1',
      shipFromWarehouseId: 'wh-sh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      lines: [
        {
          productId: 'prod-16',
          orderedBoxQty: 1000,
          allocations: [
            {
              contractDirection: 'sale',
              folioContractId: oldContract.id,
              allocatedOrderedBoxQty: 502,
              allocationMode: 'cross_contract_split',
              splitSequence: 0,
            },
            {
              contractDirection: 'sale',
              folioContractId: newContract.id,
              allocatedOrderedBoxQty: 498,
              allocationMode: 'cross_contract_split',
              splitSequence: 1,
            },
            {
              contractDirection: 'purchase',
              folioContractId: frameworkContract.id,
              allocatedOrderedBoxQty: 1000,
            },
          ],
        },
      ],
    })

    // Receipt 999 boxes -> FIFO clears oldContract 502, newContract gets 497
    await recordPactaReceipt(pool, order.lineIds[0]!, { receivedBoxQty: 999 })

    const oldProg = await getContractFulfillmentProgress(pool, oldContract.id)
    const newProg = await getContractFulfillmentProgress(pool, newContract.id)
    const fwProg = await getContractFulfillmentProgress(pool, frameworkContract.id)

    expect(oldProg!.productProgress[0]!.receivedBoxQty).toBe(502)
    expect(oldProg!.productProgress[0]!.remainingAvailableQty).toBe(0)
    expect(newProg!.productProgress[0]!.receivedBoxQty).toBe(497)
    expect(newProg!.productProgress[0]!.remainingAvailableQty).toBe(503)

    // Framework contract: agreedQuantity is null, remainingAvailableQty is null, purchase settled by pickup/outbound (1000)
    expect(fwProg!.productProgress[0]!.isFrameworkUnlimited).toBe(true)
    expect(fwProg!.productProgress[0]!.agreedQuantity).toBeNull()
    expect(fwProg!.productProgress[0]!.remainingAvailableQty).toBeNull()
    expect(fwProg!.productProgress[0]!.receivedBoxQty).toBe(1000)
  })

  it('idempotently upserts FormDesk PDF exports by sessionId without double deduction and protects received records', async () => {
    const pool = createTestPool()
    await seedBaseMasterData(pool)

    const saleContract = await createFolioContract(pool, {
      title: 'FormDesk同步测试合同',
      originalContractNumber: 'HT-2026-088',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-zx',
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 2000, agreedUnit: '箱' }],
      actorAuthUserId: 'u-1',
    })

    // Export 1: pickup slip for 1000 boxes
    const first = await syncFormDeskExportToPacta(pool, {
      sessionId: 'sess-1',
      exportId: 'exp-1',
      side: 'pickup',
      fileName: '提货单-1.pdf',
      customerGroupId: 'grp-zx',
      customerEntityId: 'cust-1',
      shipFromWarehouseId: 'wh-sh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      rawDownstreamContractNumber: '合同 HT-2026-088',
      pickupDate: '2026-05-20',
      lines: [{ productId: 'prod-16', orderedBoxQty: 1000, pickupBoxQty: 1000, vehicleNumber: '沪B11111' }],
    })
    expect(first.attributionStatus).toBe('matched')
    expect(first.exportRevision).toBe(1)

    // Export 2 (revision on same session): qty revised to 950 boxes -> must update in place, NOT create second batch!
    const second = await syncFormDeskExportToPacta(pool, {
      sessionId: 'sess-1',
      exportId: 'exp-2',
      side: 'delivery',
      fileName: '送货单-2.pdf',
      customerGroupId: 'grp-zx',
      customerEntityId: 'cust-1',
      shipFromWarehouseId: 'wh-sh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      rawDownstreamContractNumber: 'HT-2026-088',
      pickupDate: '2026-05-20',
      lines: [{ productId: 'prod-16', orderedBoxQty: 950, pickupBoxQty: 950, vehicleNumber: '沪B11111' }],
    })
    expect(second.dispatchBatchId).toBe(first.dispatchBatchId)
    expect(second.exportRevision).toBe(2)

    const prog = await getContractFulfillmentProgress(pool, saleContract.id)
    expect(prog!.orders).toHaveLength(1)
    expect(prog!.productProgress[0]!.pickedUpInTransitBoxQty).toBe(950)
    expect(prog!.productProgress[0]!.remainingAvailableQty).toBe(1050)
    expect(prog!.orders[0]!.documentCount).toBe(2)

    // Record receipt in Pacta, then re-export from FormDesk -> must preserve manual receipt & set revision alert
    await recordPactaReceipt(pool, prog!.orders[0]!.fulfillmentLineId, { receivedBoxQty: 950 })
    const third = await syncFormDeskExportToPacta(pool, {
      sessionId: 'sess-1',
      exportId: 'exp-3',
      side: 'delivery',
      fileName: '送货单-3.pdf',
      rawDownstreamContractNumber: 'HT-2026-088',
      lines: [{ productId: 'prod-16', orderedBoxQty: 900, pickupBoxQty: 900 }],
    })
    expect(third.preservedManualReceipt).toBe(true)
    const afterThird = await getContractFulfillmentProgress(pool, saleContract.id)
    expect(afterThird!.productProgress[0]!.receivedBoxQty).toBe(950)
  })
})
