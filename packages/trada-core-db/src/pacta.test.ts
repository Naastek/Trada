import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import {
  assignPactaDispatchAndPickup,
  buildPriceFreeAllocationMatrix,
  createFolioContract,
  createPactaOrderBatch,
  ensureCoreSchema,
  ensurePactaReceiptAdjustmentSchema,
  getContractFulfillmentProgress,
  listPriceFreeFolioContracts,
  listStockpileFifoSources,
  listStokaCustomerOrdersProjection,
  nextPactaCode,
  normalizePactaReceiptStatus,
  previewCrossContractSplit,
  recordPactaReceipt,
  syncFormDeskExportToPacta,
  syncPactaSequencesToMax,
} from './index.js'
import {
  listRicherFulfillmentFeed,
  upsertFolioContractFromRicher,
} from './richerFinance.js'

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
      title: '正新起酥油销售合同 2026-05 合同2026051805',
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
    expect(receiptRes.receiptStatus).toBe('partial_return')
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

  it('blocks direct framework fulfillment, rolls up child progress, and supports cross-contract tail split with FIFO receipt settlement', async () => {
    const pool = createTestPool()
    await seedBaseMasterData(pool)

    const oldContract = await createFolioContract(pool, {
      title: '旧销售合同',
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
      title: '年度采购框架合同（上限 3000 箱）',
      contractKind: 'purchase',
      documentNature: 'framework',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['sup-1'],
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 3000, agreedUnit: '箱' }],
      actorAuthUserId: 'u-1',
    })
    const purchaseChildContract = await createFolioContract(pool, {
      title: '框架下第一批采购执行子单',
      contractKind: 'purchase',
      documentNature: 'formal',
      parentContractId: frameworkContract.id,
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['sup-1'],
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 1200, agreedUnit: '箱' }],
      actorAuthUserId: 'u-1',
    })

    // Direct fulfillment against framework contract is strictly forbidden
    await expect(
      createPactaOrderBatch(pool, {
        customerGroupId: 'grp-zx',
        customerEntityId: 'cust-1',
        shipFromWarehouseId: 'wh-sh',
        shipFromWarehouseKind: 'xsy_port_warehouse',
        lines: [
          {
            productId: 'prod-16',
            orderedBoxQty: 100,
            allocations: [{ contractDirection: 'purchase', folioContractId: frameworkContract.id, allocatedOrderedBoxQty: 100 }],
          },
        ],
      }),
    ).rejects.toThrow(/框架合同.*不可直接关联提货或出货履约/)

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

    // Create 1 physical line with 2 split sale allocations + 1 executable purchase child allocation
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
              folioContractId: purchaseChildContract.id,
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
    const childProg = await getContractFulfillmentProgress(pool, purchaseChildContract.id)
    const fwProg = await getContractFulfillmentProgress(pool, frameworkContract.id)

    expect(oldProg!.productProgress[0]!.receivedBoxQty).toBe(502)
    expect(oldProg!.productProgress[0]!.remainingAvailableQty).toBe(0)
    expect(newProg!.productProgress[0]!.receivedBoxQty).toBe(497)
    expect(newProg!.productProgress[0]!.remainingAvailableQty).toBe(503)
    expect(childProg!.productProgress[0]!.receivedBoxQty).toBe(999)

    // Framework contract 3-stage rollup: cap=3000, committedByChildren=1200, fulfilledViaChildren=999, remaining=1800
    expect(fwProg!.frameworkRollup).toBeTruthy()
    expect(fwProg!.frameworkRollup!.capQty).toBe(3000)
    expect(fwProg!.frameworkRollup!.committedByChildrenQty).toBe(1200)
    expect(fwProg!.frameworkRollup!.fulfilledViaChildrenQty).toBe(999)
    expect(fwProg!.frameworkRollup!.remainingUncommittedQty).toBe(1800)
    expect(fwProg!.frameworkRollup!.overcommitted).toBe(false)
    expect(fwProg!.frameworkRollup!.childContractCount).toBe(1)
  })

  it('distinguishes full receipt vs partial_return vs rejected and reusable vs damaged_loss on purchase/sale quotas', async () => {
    const pool = createTestPool()
    await seedBaseMasterData(pool)

    const purchaseContract = await createFolioContract(pool, {
      title: '采购合同 P-001',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['sup-1'],
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 300, agreedUnit: '箱' }],
      actorAuthUserId: 'u-1',
    })
    const saleContract = await createFolioContract(pool, {
      title: '销售合同 S-001',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-zx',
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 300, agreedUnit: '箱' }],
      actorAuthUserId: 'u-1',
    })

    // Case 1: Ordered 100, actual pickup 95, customer receives all 95 -> full receipt (variance 0)
    const b1 = await createPactaOrderBatch(pool, {
      customerGroupId: 'grp-zx',
      customerEntityId: 'cust-1',
      upstreamEntityId: 'sup-1',
      shipFromWarehouseId: 'wh-sh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      lines: [
        {
          productId: 'prod-16',
          orderedBoxQty: 100,
          allocations: [
            { contractDirection: 'purchase', folioContractId: purchaseContract.id, allocatedOrderedBoxQty: 100 },
            { contractDirection: 'sale', folioContractId: saleContract.id, allocatedOrderedBoxQty: 100 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, b1.dispatchBatchId, {
      pickupDate: '2026-06-01',
      vehicles: [{ vehicleNumber: '沪B10001', lineUpdates: [{ fulfillmentLineId: b1.lineIds[0]!, pickupBoxQty: 95 }] }],
    })
    const r1 = await recordPactaReceipt(pool, b1.lineIds[0]!, {
      receivedBoxQty: 95,
      actualReceivedDate: '2026-06-02',
    })
    expect(r1.receiptStatus).toBe('received')
    expect(r1.varianceBoxQty).toBe(0)
    expect(r1.batchFulfillmentStatus).toBe('received')

    // Case 2: Ordered & picked up 100, whole-order rejected (0 received) with reusable -> releases both purchase & sale 100
    const b2 = await createPactaOrderBatch(pool, {
      customerGroupId: 'grp-zx',
      customerEntityId: 'cust-1',
      upstreamEntityId: 'sup-1',
      shipFromWarehouseId: 'wh-sh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      lines: [
        {
          productId: 'prod-16',
          orderedBoxQty: 100,
          allocations: [
            { contractDirection: 'purchase', folioContractId: purchaseContract.id, allocatedOrderedBoxQty: 100 },
            { contractDirection: 'sale', folioContractId: saleContract.id, allocatedOrderedBoxQty: 100 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, b2.dispatchBatchId, {
      pickupDate: '2026-06-03',
      vehicles: [{ vehicleNumber: '沪B10002', lineUpdates: [{ fulfillmentLineId: b2.lineIds[0]!, pickupBoxQty: 100 }] }],
    })
    const r2 = await recordPactaReceipt(pool, b2.lineIds[0]!, {
      receivedBoxQty: 0,
      actualReceivedDate: '2026-06-04',
      varianceReason: '客户仓爆仓整单拒收',
      varianceDisposition: 'keep_open',
      returnDisposition: 'reusable',
    })
    expect(r2.receiptStatus).toBe('rejected')
    expect(r2.varianceBoxQty).toBe(100)
    expect(r2.batchFulfillmentStatus).toBe('rejected')

    let pProg = await getContractFulfillmentProgress(pool, purchaseContract.id)
    let sProg = await getContractFulfillmentProgress(pool, saleContract.id)
    // Only b1 (95) consumed on both purchase and sale; b2 (0) released completely
    expect(pProg!.productProgress[0]!.receivedBoxQty).toBe(95)
    expect(pProg!.productProgress[0]!.remainingAvailableQty).toBe(205)
    expect(sProg!.productProgress[0]!.receivedBoxQty).toBe(95)
    expect(sProg!.productProgress[0]!.remainingAvailableQty).toBe(205)
    expect(sProg!.summary.rejectedLines).toBe(1)

    // Case 3: Ordered & picked up 100, partial_return 80 with damaged_loss -> purchase retains 100, sale settles 80 (keep_open)
    const b3 = await createPactaOrderBatch(pool, {
      customerGroupId: 'grp-zx',
      customerEntityId: 'cust-1',
      upstreamEntityId: 'sup-1',
      shipFromWarehouseId: 'wh-sh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      lines: [
        {
          productId: 'prod-16',
          orderedBoxQty: 100,
          allocations: [
            { contractDirection: 'purchase', folioContractId: purchaseContract.id, allocatedOrderedBoxQty: 100 },
            { contractDirection: 'sale', folioContractId: saleContract.id, allocatedOrderedBoxQty: 100 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, b3.dispatchBatchId, {
      pickupDate: '2026-06-05',
      vehicles: [{ vehicleNumber: '沪B10003', lineUpdates: [{ fulfillmentLineId: b3.lineIds[0]!, pickupBoxQty: 100 }] }],
    })
    const r3 = await recordPactaReceipt(pool, b3.lineIds[0]!, {
      receivedBoxQty: 80,
      actualReceivedDate: '2026-06-06',
      varianceReason: '外箱破损报废 20 箱',
      varianceDisposition: 'keep_open',
      returnDisposition: 'damaged_loss',
    })
    expect(r3.receiptStatus).toBe('partial_receipt')
    expect(r3.varianceBoxQty).toBe(20)
    expect(r3.batchFulfillmentStatus).toBe('received')

    pProg = await getContractFulfillmentProgress(pool, purchaseContract.id)
    sProg = await getContractFulfillmentProgress(pool, saleContract.id)
    // Purchase: 95 + 0 + 100 = 195, remaining 105
    expect(pProg!.productProgress[0]!.receivedBoxQty).toBe(195)
    expect(pProg!.productProgress[0]!.remainingAvailableQty).toBe(105)
    // Sale: 95 + 0 + 80 = 175, remaining 125
    expect(sProg!.productProgress[0]!.receivedBoxQty).toBe(175)
    expect(sProg!.productProgress[0]!.remainingAvailableQty).toBe(125)
    expect(sProg!.summary.partialReceiptLines).toBe(1)
    expect(sProg!.summary.partialReturnLines).toBe(0)
  })

  it('supports first-class partial_receipt across direct-ship, stockpile inbound (no broken stock inflation), port outbound, edit switching, and legacy partial_return+damaged_loss compatibility', async () => {
    const pool = createTestPool()
    await seedBaseMasterData(pool)

    const purchaseContract = await createFolioContract(pool, {
      title: '采购合同 P-PARTIAL-RECEIPT',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['sup-1'],
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 500, agreedUnit: '箱', quotaDeductionBasis: 'received' }],
      actorAuthUserId: 'u-1',
    })
    const saleContract = await createFolioContract(pool, {
      title: '销售合同 S-PARTIAL-RECEIPT',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-zx',
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 500, agreedUnit: '箱', quotaDeductionBasis: 'outbound' }],
      actorAuthUserId: 'u-1',
    })

    // 1) Stockpile purchase inbound: picked up 100 boxes, only 80 boxes arrive intact -> partial_receipt
    const stockpileBatch = await createPactaOrderBatch(pool, {
      businessType: 'stockpile',
      upstreamEntityId: 'sup-1',
      shipFromWarehouseId: 'wh-sh',
      shipFromWarehouseKind: 'supplier_factory',
      orderDate: '2026-06-10',
      lines: [
        {
          productId: 'prod-16',
          orderedBoxQty: 100,
          allocations: [
            {
              contractDirection: 'purchase',
              folioContractId: purchaseContract.id,
              allocatedOrderedBoxQty: 100,
              targetWarehouseFolioId: 'wh-sh',
            },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, stockpileBatch.dispatchBatchId, {
      pickupDate: '2026-06-11',
      vehicles: [{ vehicleNumber: '沪C88801', lineUpdates: [{ fulfillmentLineId: stockpileBatch.lineIds[0]!, pickupBoxQty: 100 }] }],
    })
    const spReceipt = await recordPactaReceipt(pool, stockpileBatch.lineIds[0]!, {
      receivedBoxQty: 80,
      actualReceivedDate: '2026-06-12',
      varianceReason: '途损破损 20 箱',
      receiptMode: 'partial_receipt',
    })
    expect(spReceipt.receiptStatus).toBe('partial_receipt')
    expect(spReceipt.varianceBoxQty).toBe(20)

    // Verify purchase contract retains 100% pickup quota (100 boxes), while stockpile warehouse inbound is ONLY 80 boxes!
    const pAfterStockpile = await getContractFulfillmentProgress(pool, purchaseContract.id)
    expect(pAfterStockpile!.productProgress[0]!.receivedBoxQty).toBe(100)
    expect(pAfterStockpile!.productProgress[0]!.remainingAvailableQty).toBe(400)

    const matrixAfterStockpile = await buildPriceFreeAllocationMatrix(pool, { perspective: 'purchase' })
    const pRow = matrixAfterStockpile.rows.find((r) => r.contractId === purchaseContract.id)!
    // Purchase fulfilled qty retains full 100 boxes, NOT shrunk to 80
    expect(pRow.purchaseUsedQty).toBe(100)
    expect(pRow.purchasePickedUpQty).toBe(100)
    const fifoSources = await listStockpileFifoSources(pool, { productId: 'prod-16' })
    const spSource = fifoSources.find((s) => s.contractId === purchaseContract.id)!
    // Stockpile warehouse inbound is strictly 80 boxes (never inflates broken stock into available warehouse stock)
    expect(spSource.stockpileInboundQty).toBe(80)
    expect(spSource.remainingStockpileQty).toBe(80)

    // 2) Direct-ship / port-warehouse outbound partial_receipt (100 -> 85) + edit switching (partial_receipt -> partial_return -> partial_receipt)
    const directBatch = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      customerGroupId: 'grp-zx',
      customerEntityId: 'cust-1',
      upstreamEntityId: 'sup-1',
      shipFromWarehouseId: 'wh-sh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      orderDate: '2026-06-13',
      lines: [
        {
          productId: 'prod-16',
          orderedBoxQty: 100,
          allocations: [
            { contractDirection: 'purchase', folioContractId: purchaseContract.id, allocatedOrderedBoxQty: 100 },
            { contractDirection: 'sale', folioContractId: saleContract.id, allocatedOrderedBoxQty: 100 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, directBatch.dispatchBatchId, {
      pickupDate: '2026-06-14',
      vehicles: [{ vehicleNumber: '沪C88802', lineUpdates: [{ fulfillmentLineId: directBatch.lineIds[0]!, pickupBoxQty: 100 }] }],
    })
    const directPartial = await recordPactaReceipt(pool, directBatch.lineIds[0]!, {
      receivedBoxQty: 85,
      actualReceivedDate: '2026-06-15',
      varianceReason: '外箱挤压破损 15 箱',
      varianceDisposition: 'keep_open',
      receiptMode: 'partial_receipt',
    })
    expect(directPartial.receiptStatus).toBe('partial_receipt')

    // Switch via edit mode to partial_return (reusable) -> purchase shrinks to 85
    const switchedToReturn = await recordPactaReceipt(pool, directBatch.lineIds[0]!, {
      receivedBoxQty: 85,
      actualReceivedDate: '2026-06-15',
      varianceReason: '改判为好货退回仓库',
      varianceDisposition: 'keep_open',
      receiptMode: 'partial_return',
    })
    expect(switchedToReturn.receiptStatus).toBe('partial_return')
    const pAfterReturn = await getContractFulfillmentProgress(pool, purchaseContract.id)
    expect(pAfterReturn!.productProgress[0]!.receivedBoxQty).toBe(185) // 100 stockpile + 85 reusable return

    // Switch back to partial_receipt -> purchase restores to 200 (100 + 100), sale stays 85
    const switchedBack = await recordPactaReceipt(pool, directBatch.lineIds[0]!, {
      receivedBoxQty: 85,
      actualReceivedDate: '2026-06-15',
      varianceReason: '最终确认破损无法回库',
      varianceDisposition: 'keep_open',
      receiptMode: 'partial_receipt',
    })
    expect(switchedBack.receiptStatus).toBe('partial_receipt')
    const pAfterBack = await getContractFulfillmentProgress(pool, purchaseContract.id)
    const sAfterBack = await getContractFulfillmentProgress(pool, saleContract.id)
    expect(pAfterBack!.productProgress[0]!.receivedBoxQty).toBe(200)
    expect(sAfterBack!.productProgress[0]!.receivedBoxQty).toBe(85)

    // 3) Legacy compatibility: historical `partial_return` + `damaged_loss` normalizes to `partial_receipt`
    expect(normalizePactaReceiptStatus('partial_return', 85, 'damaged_loss')).toBe('partial_receipt')
    expect(normalizePactaReceiptStatus('partial_return', 85, 'reusable')).toBe('partial_return')
    expect(normalizePactaReceiptStatus('partial_receipt', 85, 'damaged_loss')).toBe('partial_receipt')
  })

  it('preserves legacy received_with_variance quota semantics across schema upgrade (nullable return_disposition)', async () => {
    const pool = createTestPool()
    await seedBaseMasterData(pool)

    const purchaseContract = await createFolioContract(pool, {
      title: '历史采购合同 P-OLD',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['sup-1'],
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 200, agreedUnit: '箱' }],
      actorAuthUserId: 'u-1',
    })
    const saleContract = await createFolioContract(pool, {
      title: '历史销售合同 S-OLD',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-zx',
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 200, agreedUnit: '箱' }],
      actorAuthUserId: 'u-1',
    })

    // Simulate a pre-upgrade schema without return_disposition column and a historical received_with_variance row
    await pool.query(`ALTER TABLE pacta.fulfillment_lines DROP COLUMN return_disposition`)
    const batch = await createPactaOrderBatch(pool, {
      customerGroupId: 'grp-zx',
      customerEntityId: 'cust-1',
      upstreamEntityId: 'sup-1',
      shipFromWarehouseId: 'wh-sh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      lines: [
        {
          productId: 'prod-16',
          orderedBoxQty: 100,
          allocations: [
            { contractDirection: 'purchase', folioContractId: purchaseContract.id, allocatedOrderedBoxQty: 100 },
            { contractDirection: 'sale', folioContractId: saleContract.id, allocatedOrderedBoxQty: 100 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batch.dispatchBatchId, {
      pickupDate: '2026-05-01',
      vehicles: [{ vehicleNumber: '沪A00001', lineUpdates: [{ fulfillmentLineId: batch.lineIds[0]!, pickupBoxQty: 100 }] }],
    })
    await pool.query(
      `UPDATE pacta.fulfillment_lines
       SET received_box_qty = 80, received_qty_ton = 1.280, variance_box_qty = 20,
           variance_reason = '历史途损20箱', receipt_status = 'received_with_variance'
       WHERE id = $1`,
      [batch.lineIds[0]],
    )
    await pool.query(
      `UPDATE pacta.contract_allocations
       SET allocated_received_box_qty = 80, allocated_received_qty_ton = 1.280, variance_disposition = 'keep_open'
       WHERE fulfillment_line_id = $1`,
      [batch.lineIds[0]],
    )
    await pool.query(`UPDATE pacta.dispatch_batches SET fulfillment_status = 'received' WHERE id = $1`, [batch.dispatchBatchId])

    // Run additive upgrade migration
    await ensurePactaReceiptAdjustmentSchema(pool)

    // Historical row MUST keep returnDisposition = null and preserve original purchase deduction (100, NOT reduced to 80)
    const feed = await listRicherFulfillmentFeed(pool)
    expect(feed[0]!.returnDisposition).toBeNull()

    const pProg = await getContractFulfillmentProgress(pool, purchaseContract.id)
    const sProg = await getContractFulfillmentProgress(pool, saleContract.id)
    expect(pProg!.productProgress[0]!.receivedBoxQty).toBe(100)
    expect(pProg!.productProgress[0]!.remainingAvailableQty).toBe(100)
    expect(pProg!.orders[0]!.returnDisposition).toBeNull()
    expect(sProg!.productProgress[0]!.receivedBoxQty).toBe(80)
    expect(sProg!.productProgress[0]!.remainingAvailableQty).toBe(120)
  })

  it('retains full purchase quota on damaged_loss even when purchase basis is received, and keeps sale keep_open independent of returnDisposition even when sale basis is outbound', async () => {
    const pool = createTestPool()
    await seedBaseMasterData(pool)

    const purchaseReceivedBasis = await createFolioContract(pool, {
      title: '按实收扣量采购合同',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['sup-1'],
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 300, agreedUnit: '箱', quotaDeductionBasis: 'received' }],
      actorAuthUserId: 'u-1',
    })
    const saleOutboundBasis = await createFolioContract(pool, {
      title: '按出库扣量销售合同',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-zx',
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 300, agreedUnit: '箱', quotaDeductionBasis: 'outbound' }],
      actorAuthUserId: 'u-1',
    })

    // Order 1: 100 picked, 80 received, damaged_loss + keep_open
    const o1 = await createPactaOrderBatch(pool, {
      customerGroupId: 'grp-zx',
      customerEntityId: 'cust-1',
      upstreamEntityId: 'sup-1',
      shipFromWarehouseId: 'wh-sh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      lines: [
        {
          productId: 'prod-16',
          orderedBoxQty: 100,
          allocations: [
            { contractDirection: 'purchase', folioContractId: purchaseReceivedBasis.id, allocatedOrderedBoxQty: 100 },
            { contractDirection: 'sale', folioContractId: saleOutboundBasis.id, allocatedOrderedBoxQty: 100 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, o1.dispatchBatchId, {
      pickupDate: '2026-07-01',
      vehicles: [{ vehicleNumber: '沪D10001', lineUpdates: [{ fulfillmentLineId: o1.lineIds[0]!, pickupBoxQty: 100 }] }],
    })
    await recordPactaReceipt(pool, o1.lineIds[0]!, {
      receivedBoxQty: 80,
      actualReceivedDate: '2026-07-02',
      varianceReason: '运输破损报废 20 箱',
      varianceDisposition: 'keep_open',
      returnDisposition: 'damaged_loss',
    })

    // Order 2: 100 picked, 0 received (whole-order damaged_loss) + close_as_fulfilled
    const o2 = await createPactaOrderBatch(pool, {
      customerGroupId: 'grp-zx',
      customerEntityId: 'cust-1',
      upstreamEntityId: 'sup-1',
      shipFromWarehouseId: 'wh-sh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      lines: [
        {
          productId: 'prod-16',
          orderedBoxQty: 100,
          allocations: [
            { contractDirection: 'purchase', folioContractId: purchaseReceivedBasis.id, allocatedOrderedBoxQty: 100 },
            { contractDirection: 'sale', folioContractId: saleOutboundBasis.id, allocatedOrderedBoxQty: 100 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, o2.dispatchBatchId, {
      pickupDate: '2026-07-03',
      vehicles: [{ vehicleNumber: '沪D10002', lineUpdates: [{ fulfillmentLineId: o2.lineIds[0]!, pickupBoxQty: 100 }] }],
    })
    await recordPactaReceipt(pool, o2.lineIds[0]!, {
      receivedBoxQty: 0,
      actualReceivedDate: '2026-07-04',
      varianceReason: '冷链故障整车报废',
      varianceDisposition: 'close_as_fulfilled',
      returnDisposition: 'damaged_loss',
    })

    const pProg = await getContractFulfillmentProgress(pool, purchaseReceivedBasis.id)
    // Purchase (basis='received') MUST still deduct full 100 + 100 = 200 boxes (3.2t) for explicit damaged_loss!
    expect(pProg!.productProgress[0]!.receivedBoxQty).toBe(200)
    expect(pProg!.productProgress[0]!.receivedTon).toBe(3.2)
    expect(pProg!.productProgress[0]!.remainingAvailableQty).toBe(100)

    const sProg = await getContractFulfillmentProgress(pool, saleOutboundBasis.id)
    // Sale (basis='outbound'): o1 (keep_open) deducts 80 (releases 20!); o2 (close_as_fulfilled) settles 0 + closes 100 -> total committed 180, remaining 120
    expect(sProg!.productProgress[0]!.receivedBoxQty).toBe(80)
    expect(sProg!.productProgress[0]!.closedVarianceBoxQty).toBe(100)
    expect(sProg!.productProgress[0]!.remainingAvailableQty).toBe(120)
  })

  it('rolls back and propagates real PostgreSQL DDL errors during ensurePactaReceiptAdjustmentSchema', async () => {
    const executedSql: string[] = []
    const fakeTxClient = {
      query: async (sql: string) => {
        executedSql.push(sql.trim())
        if (sql.includes('ADD CONSTRAINT chk_pacta_dispatch_batches_fulfillment')) {
          throw new Error('simulated pg constraint violation')
        }
        return { rows: [], rowCount: 0 }
      },
      release: () => {},
    }
    const fakePool = {
      connect: async () => fakeTxClient,
      query: async (sql: string) => {
        if (sql.includes('SELECT return_disposition')) return { rows: [], rowCount: 0 }
        if (sql.includes("r.relname = 'fulfillment_lines'")) {
          return {
            rows: [{ conname: 'old_fl_receipt_chk', condef: "CHECK ((receipt_status = ANY (ARRAY['pending_receipt'::text, 'received'::text, 'received_with_variance'::text])))" }],
            rowCount: 1,
          }
        }
        if (sql.includes("r.relname = 'dispatch_batches'")) {
          return {
            rows: [{ conname: 'old_db_status_chk', condef: "CHECK ((fulfillment_status = ANY (ARRAY['ordered'::text, 'received'::text])))" }],
            rowCount: 1,
          }
        }
        return { rows: [], rowCount: 0 }
      },
    }

    await expect(ensurePactaReceiptAdjustmentSchema(fakePool as never)).rejects.toThrow(
      'simulated pg constraint violation',
    )
    expect(executedSql[0]).toBe('BEGIN')
    expect(executedSql.some((s) => s.includes('DROP CONSTRAINT'))).toBe(true)
    expect(executedSql[executedSql.length - 1]).toBe('ROLLBACK')
  })

  it('idempotently upserts FormDesk PDF exports by sessionId without double deduction and protects received records', async () => {
    const pool = createTestPool()
    await seedBaseMasterData(pool)

    const saleContract = await createFolioContract(pool, {
      title: 'FormDesk同步测试合同 HT-2026-088',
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
