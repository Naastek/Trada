import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createFolioContract, ensureUnifiedBusinessCostSchema } from '@trada/core-db/folio-master'
import { getContractFulfillmentProgress, syncFormDeskExportToPacta } from '@trada/core-db/pacta-fulfillment'
import { listStokaCustomerOrdersProjection } from '@trada/core-db/stoka-projection'
import type { Pool } from 'pg'
import { createPactaApp } from './createApp.js'
import { PactaStore } from './pactaStore.js'

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0s0AAAAASUVORK5CYII='

async function createTestFixture() {
  const db = newDb()
  const { Pool: MemPool } = db.adapters.createPg()
  const pool = new MemPool() as unknown as Pool
  const store = new PactaStore(pool)
  await store.init()

  await pool.query(`
    INSERT INTO folio.records (id, kind, code, fields) VALUES
      ('grp-zx', 'groups', 'FG-000001', '{"集团名称":"正新集团","往来角色":["客户"]}'::jsonb),
      ('grp-other', 'groups', 'FG-000002', '{"集团名称":"其他集团","往来角色":["客户"]}'::jsonb),
      ('own-hw', 'entities', 'FE-000001', '{"全名":"恒伟实创（上海）有限公司","简称":"恒伟实创","主体用途":["我方主体"]}'::jsonb),
      ('sup-1', 'entities', 'FE-000002', '{"全名":"南侨食品集团股份有限公司","简称":"南侨食品","主体用途":["往来主体"],"往来角色":["供应商"]}'::jsonb),
      ('cust-1', 'entities', 'FE-000003', '{"全名":"上海正新食品有限公司","简称":"上海正新","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-zx"]}'::jsonb),
      ('cust-2', 'entities', 'FE-000004', '{"全名":"其他食品有限公司","简称":"其他食品","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-other"]}'::jsonb),
      ('prod-16', 'products', 'FP-000001', '{"产品名称":"紫维艺起酥油","产品全名":"紫维艺起酥油 16KG/箱","规格名称":"16 kg/箱","包装单位":"箱","每包装净含量":16,"计量单位":"kg","每包装净重":16,"净重单位":"kg"}'::jsonb),
      ('prod-20', 'products', 'FP-000002', '{"产品名称":"红维郁起酥油","产品全名":"红维郁起酥油 20KG/箱","规格名称":"20 kg/箱","包装单位":"箱","每包装净含量":20,"计量单位":"kg","每包装净重":20,"净重单位":"kg"}'::jsonb),
      ('wh-sh', 'locations', 'FL-000001', '{"仓库名称":"星双耀上海大仓","所在地区":"上海"}'::jsonb),
      ('wh-dc', 'locations', 'FL-000002', '{"仓库名称":"正新昆山DC仓","所在地区":"江苏昆山","收货人":"张收货","收货电话":"13800138000","详细地址":"昆山开发区100号"}'::jsonb)
  `)

  const saleOld = await createFolioContract(pool, {
    title: '正新旧销售合同 XS-2026-01',
    contractKind: 'sale',
    documentNature: 'formal',
    ownEntityIds: ['own-hw'],
    counterpartyEntityIds: ['cust-1'],
    customerGroupId: 'grp-zx',
    productIds: ['prod-16'],
    productQuotas: [{ productId: 'prod-16', agreedQuantity: 500, agreedUnit: '箱' }],
    effectiveDate: '2026-05-01',
    expiryDate: '2026-07-31',
    currency: 'CNY',
    totalAmount: 96000,
    actorAuthUserId: 'admin-1',
  })

  const saleNew = await createFolioContract(pool, {
    title: '正新续签销售合同 XS-2026-02',
    contractKind: 'sale',
    documentNature: 'formal',
    ownEntityIds: ['own-hw'],
    counterpartyEntityIds: ['cust-1'],
    customerGroupId: 'grp-zx',
    productIds: ['prod-16'],
    productQuotas: [{ productId: 'prod-16', agreedQuantity: 1000, agreedUnit: '箱' }],
    effectiveDate: '2026-06-01',
    expiryDate: '2026-09-30',
    currency: 'CNY',
    totalAmount: 192000,
    actorAuthUserId: 'admin-1',
  })

  const otherGroupSale = await createFolioContract(pool, {
    title: '其他集团销售合同 XS-OTHER-01',
    contractKind: 'sale',
    documentNature: 'formal',
    ownEntityIds: ['own-hw'],
    counterpartyEntityIds: ['cust-2'],
    customerGroupId: 'grp-other',
    productIds: ['prod-20'],
    productQuotas: [{ productId: 'prod-20', agreedQuantity: 300, agreedUnit: '箱' }],
    effectiveDate: '2026-05-01',
    currency: 'CNY',
    totalAmount: 88888,
    actorAuthUserId: 'admin-1',
  })

  const purchaseContract = await createFolioContract(pool, {
    title: '南侨上游采购合同 CG-2026-01',
    contractKind: 'purchase',
    documentNature: 'formal',
    ownEntityIds: ['own-hw'],
    counterpartyEntityIds: ['sup-1'],
    customerGroupId: 'grp-zx',
    productIds: ['prod-16'],
    productQuotas: [{ productId: 'prod-16', agreedQuantity: 2000, agreedUnit: '箱' }],
    effectiveDate: '2026-05-01',
    currency: 'CNY',
    totalAmount: 300000,
    actorAuthUserId: 'admin-1',
  })

  const renderedCalls: Array<{
    side: string
    customerName: string
    contractNumber: string
    pickupFillDate: string
    deliveryFillDate?: string
    htmlOptions?: { fillDateLabel?: string; showDeliveryIssueDate?: boolean }
  }> = []
  const fakeRenderPdf = async (
    resolved: Parameters<NonNullable<Parameters<typeof createPactaApp>[1]>['renderPdf'] & ((...args: never[]) => unknown)>[0],
    side: 'pickup' | 'delivery',
    htmlOptions?: { fillDateLabel?: string; showDeliveryIssueDate?: boolean },
  ) => {
    renderedCalls.push({
      side,
      customerName: resolved.deliveryDocument.customerName,
      contractNumber: resolved.pickupDocument.contractNumber,
      pickupFillDate: resolved.pickupDocument.fillDate,
      deliveryFillDate: resolved.deliveryDocument.fillDate,
      htmlOptions,
    })
    return Buffer.from(`%PDF-1.4\n%fake-${side}\n%%EOF`, 'utf8')
  }

  const adminApp = createPactaApp(store, {
    authOverride: {
      authUserId: 'admin-1',
      username: 'admin',
      displayName: '系统管理员',
      isPlatformAdmin: true,
      role: 'admin',
    },
    renderPdf: fakeRenderPdf,
  })

  const unauthApp = createPactaApp(store, {
    platformAuthMode: 'required',
    verifySessionIdentity: async () => {
      throw Object.assign(new Error('unauthorized'), { status: 401 })
    },
    renderPdf: fakeRenderPdf,
  })

  return {
    pool,
    store,
    adminApp,
    unauthApp,
    renderedCalls,
    saleOld,
    saleNew,
    otherGroupSale,
    purchaseContract,
  }
}

describe('Pacta API end-to-end contract fulfillment lifecycle', () => {
  it('enforces PassAuth session auth, admin RBAC, customer-group scoping, and zero price leakage', async () => {
    const { store, adminApp, unauthApp, otherGroupSale } = await createTestFixture()

    // Health endpoint stays public
    const health = await request(unauthApp).get('/api/health').expect(200)
    expect(health.body.app).toBe('pacta')
    expect(health.body.chineseName).toBe('合同履约')

    // Unauthenticated API access returns 401
    await request(unauthApp).get('/api/contracts').expect(401)

    // Assign dispatcher role scoped only to grp-zx
    await request(adminApp)
      .put('/api/admin/users/disp-1')
      .send({
        username: 'zhangsan',
        displayName: '张三',
        role: 'dispatcher',
        customerGroupIds: ['grp-zx'],
      })
      .expect(200)

    const dispatcherApp = createPactaApp(store, {
      authOverride: {
        authUserId: 'disp-1',
        username: 'zhangsan',
        displayName: '张三',
        isPlatformAdmin: false,
      },
    })

    // Dispatcher cannot access admin endpoints
    await request(dispatcherApp).get('/api/admin/users').expect(403)
    await request(dispatcherApp).put('/api/admin/rules').send({}).expect(403)

    // Dispatcher only sees grp-zx contracts, NOT grp-other
    const contractsRes = await request(dispatcherApp).get('/api/contracts?kind=sale').expect(200)
    const ids = contractsRes.body.contracts.map((c: { contractId: string }) => c.contractId)
    expect(ids).not.toContain(otherGroupSale.id)
    expect(ids).toHaveLength(2)

    // Direct IDOR attempt on other group's contract returns 403
    await request(dispatcherApp).get(`/api/contracts/${otherGroupSale.id}`).expect(403)

    // Zero price/amount/currency/profit leakage anywhere in response
    const serialized = JSON.stringify(contractsRes.body)
    expect(serialized).not.toContain('totalAmount')
    expect(serialized).not.toContain('unitPrice')
    expect(serialized).not.toContain('96000')
    expect(serialized).not.toContain('192000')
    expect(serialized).not.toContain('CNY')
  })

  it('completes Contract -> Cross-Contract Split Order -> Multi-Vehicle Dispatch -> PDF Export -> Receipt FIFO synced to Folio', async () => {
    const { pool, adminApp, renderedCalls, saleOld, saleNew, purchaseContract } = await createTestFixture()

    // 1. Preview cross-contract tail split: 700 boxes > 500 remaining on saleOld -> 500 (saleOld) + 200 (saleNew)
    const splitRes = await request(adminApp)
      .post('/api/contracts/split-preview')
      .send({
        primaryContractId: saleOld.id,
        productId: 'prod-16',
        requestedBoxQty: 700,
      })
      .expect(200)

    expect(splitRes.body.preview.needsSplit).toBe(true)
    expect(splitRes.body.preview.allocations).toHaveLength(2)
    expect(splitRes.body.preview.allocations[0]).toMatchObject({
      folioContractId: saleOld.id,
      allocatedBoxQty: 500,
      allocationMode: 'cross_contract_split',
      splitSequence: 0,
    })
    expect(splitRes.body.preview.allocations[1]).toMatchObject({
      folioContractId: saleNew.id,
      allocatedBoxQty: 200,
      allocationMode: 'cross_contract_split',
      splitSequence: 1,
    })

    // 2. Create order with the cross-contract split + paired purchase contract
    const createOrderRes = await request(adminApp)
      .post('/api/orders')
      .send({
        businessType: 'normal_trade',
        customerGroupId: 'grp-zx',
        customerEntityId: 'cust-1',
        receivingCompanyName: '正新昆山分公司',
        upstreamEntityId: 'sup-1',
        pickupServiceEntityId: 'own-hw',
        deliveryServiceEntityId: 'own-hw',
        shipFromWarehouseId: 'wh-sh',
        shipToLocationId: 'wh-dc',
        destinationCity: '江苏昆山',
        receiverName: '张收货',
        receiverPhone: '13800138000',
        receiverAddress: '昆山开发区100号',
        orderDate: '2026-06-10',
        arrivalDate: '2026-06-13',
        rawUpstreamContractNumber: 'CG-2026-01',
        rawDownstreamContractNumber: 'XS-2026-01 / XS-2026-02',
        lines: [
          {
            productId: 'prod-16',
            orderedBoxQty: 700,
            allocations: [
              {
                contractDirection: 'sale',
                folioContractId: saleOld.id,
                allocatedOrderedBoxQty: 500,
                allocationMode: 'cross_contract_split',
                splitSequence: 0,
              },
              {
                contractDirection: 'sale',
                folioContractId: saleNew.id,
                allocatedOrderedBoxQty: 200,
                allocationMode: 'cross_contract_split',
                splitSequence: 1,
              },
              {
                contractDirection: 'purchase',
                folioContractId: purchaseContract.id,
                allocatedOrderedBoxQty: 700,
                allocationMode: 'single',
                splitSequence: 0,
              },
            ],
          },
        ],
      })
      .expect(201)

    const batchId: string = createOrderRes.body.dispatchBatchId
    const lineId: string = createOrderRes.body.lineIds[0]

    // Immediately reflected in Folio's contract fulfillment progress!
    const oldProgAfterOrder = await getContractFulfillmentProgress(pool, saleOld.id)
    expect(oldProgAfterOrder!.productProgress[0]!.orderedPendingPickupBoxQty).toBe(500)
    expect(oldProgAfterOrder!.productProgress[0]!.remainingAvailableQty).toBe(0)

    const newProgAfterOrder = await getContractFulfillmentProgress(pool, saleNew.id)
    expect(newProgAfterOrder!.productProgress[0]!.orderedPendingPickupBoxQty).toBe(200)
    expect(newProgAfterOrder!.productProgress[0]!.remainingAvailableQty).toBe(800)

    // 3. Stage 2: Assign dispatch & vehicle (一单拆两车: 400 + 300)
    const assignRes = await request(adminApp)
      .post(`/api/dispatches/${batchId}/assign`)
      .send({
        fillDate: '2026-06-11',
        pickupDate: '2026-06-11',
        shippingDate: '2026-06-11',
        arrivalDate: '2026-06-13',
        shipFromWarehouseId: 'wh-sh',
        shipToLocationId: 'wh-dc',
        vehicles: [
          {
            vehicleKey: 'vehicle-1',
            vehicleNumber: '沪A88888',
            vehicleType: '9.6米冷藏',
            driverName: '李师傅',
            driverPhone: '13900001111',
            driverIdCard: '310101199001011234',
            lineUpdates: [],
          },
          {
            vehicleKey: 'vehicle-2',
            vehicleNumber: '沪B66666',
            vehicleType: '6.8米冷藏',
            driverName: '王师傅',
            driverPhone: '13900002222',
            driverIdCard: '310101199202025678',
            externalSharedTonnage: 4.5,
            externalTonnageNote: '拼表外客户4.5吨',
            lineUpdates: [],
          },
        ],
        lineSplits: [
          {
            sourceLineId: lineId,
            splits: [
              { vehicleIndex: 0, boxQty: 400, batchText: '20260601' },
              { vehicleIndex: 1, boxQty: 300, batchText: '20260602' },
            ],
          },
        ],
      })
      .expect(200)

    expect(assignRes.body.batch.fulfillmentStatus).toBe('dispatched')
    expect(assignRes.body.batch.vehicles).toHaveLength(2)
    expect(assignRes.body.batch.lines).toHaveLength(2)
    expect(assignRes.body.batch.shipFromWarehouseKind).toBe('xsy_port_warehouse')

    // 4. Upload company shipping stamp & personal signature, resolve document & export real PDF
    await request(adminApp)
      .post('/api/admin/stamps')
      .send({
        name: '恒伟实创发运章',
        entityId: 'own-hw',
        imageData: TINY_PNG_DATA_URL,
        documentSides: ['pickup', 'delivery'],
        isDefault: true,
      })
      .expect(201)

    await request(adminApp)
      .post('/api/preferences/signature')
      .send({
        name: '管理员签名',
        imageData: TINY_PNG_DATA_URL,
      })
      .expect(201)

    const draft = {
      serviceCompanyId: 'own-hw',
      pickupServiceCompanyId: 'own-hw',
      deliveryServiceCompanyId: 'own-hw',
      pickupStampEnabled: true,
      deliveryStampEnabled: true,
      customerId: 'cust-1',
      productId: 'prod-16',
      upstreamCompanyName: '南侨食品',
      pickupWarehouseName: '星双耀上海大仓',
      originName: '上海',
      destinationName: '江苏昆山',
      receiverWarehouseName: '正新昆山DC仓',
      receiverName: '张收货',
      receiverPhone: '13800138000',
      receiverAddress: '昆山开发区100号',
      vehicleNumber: '沪A88888',
      vehicleType: '9.6米冷藏',
      driverName: '李师傅',
      driverPhone: '13900001111',
      driverIdCard: '310101199001011234',
      pickupDate: '2026-06-11',
      shippingDate: '2026-06-11',
      arrivalDate: '2026-06-13',
      fillDate: '2026-06-11',
      pickupTonnage: '6.4',
      deliveryTonnage: '6.4',
      pickupQuantity: '400',
      deliveryQuantity: '400',
      shipmentQuantity: '400',
      batch: '20260601',
      upstreamContractNumber: 'CG-2026-01',
      downstreamContractNumber: 'XS-2026-01 / XS-2026-02',
      customerReceivingTime: '2026-06-13 09:00',
      pickupNotes: '',
      deliveryNotes: '',
      lineItems: [
        {
          vehicleKey: 'vehicle-1',
          productId: 'prod-16',
          vehicleNumber: '沪A88888',
          vehicleType: '9.6米冷藏',
          driverName: '李师傅',
          driverPhone: '13900001111',
          driverIdCard: '310101199001011234',
          pickupTonnage: '6.4',
          deliveryTonnage: '6.4',
          pickupQuantity: '400',
          deliveryQuantity: '400',
          shipmentQuantity: '400',
          batch: '20260601',
          pickupNotes: '',
          deliveryNotes: '',
        },
      ],
    }

    const resolveRes = await request(adminApp)
      .post('/api/dispatches/document/resolve')
      .send({ draft })
      .expect(200)
    // Auto-mounted shipping stamp + personal signature on pickup sheet
    expect(resolveRes.body.pickupDocument.signatureLayers.pickup.length).toBeGreaterThanOrEqual(2)
    // Driver ID redacted on delivery sheet
    expect(resolveRes.body.deliveryDocument.driverIdCard).toBe('/')

    const exportRes = await request(adminApp)
      .post('/api/dispatches/document/export-pdf/pickup')
      .send({ dispatchBatchId: batchId, draft })
      .expect(200)
    expect(exportRes.headers['content-type']).toContain('application/pdf')
    expect(renderedCalls).toHaveLength(1)
    expect(renderedCalls[0]).toMatchObject({
      side: 'pickup',
      pickupFillDate: '2026/06/11',
      deliveryFillDate: '2026/06/11',
      htmlOptions: {
        fillDateLabel: '出单日期',
        showDeliveryIssueDate: true,
      },
    })

    const batchAfterExport = await request(adminApp).get(`/api/dispatches/${batchId}`).expect(200)
    expect(batchAfterExport.body.batch.documents).toHaveLength(1)
    expect(batchAfterExport.body.batch.documents[0].side).toBe('pickup')

    // 5. Stage 3: Record receipt on both lines (first full 400, second 299 with 1 box variance)
    const [lineA, lineB] = assignRes.body.batch.lines as Array<{ id: string }>
    await request(adminApp)
      .post(`/api/fulfillment-lines/${lineA!.id}/receipt`)
      .send({ receivedBoxQty: 400, actualReceivedDate: '2026-06-13' })
      .expect(200)

    const receiptB = await request(adminApp)
      .post(`/api/fulfillment-lines/${lineB!.id}/receipt`)
      .send({
        receivedBoxQty: 299,
        actualReceivedDate: '2026-06-13',
        varianceReason: '运输途损1箱',
        varianceDisposition: 'keep_open',
      })
      .expect(200)

    expect(receiptB.body.result.receiptStatus).toBe('partial_return')
    expect(receiptB.body.result.batchFulfillmentStatus).toBe('received')

    // Verify Folio contract progress reflects FIFO settlement (saleOld fully settled 500, saleNew settled 199, remaining 801)
    const finalOld = await getContractFulfillmentProgress(pool, saleOld.id)
    expect(finalOld!.productProgress[0]!.receivedBoxQty).toBe(500)
    expect(finalOld!.productProgress[0]!.remainingAvailableQty).toBe(0)

    const finalNew = await getContractFulfillmentProgress(pool, saleNew.id)
    expect(finalNew!.productProgress[0]!.receivedBoxQty).toBe(199)
    expect(finalNew!.productProgress[0]!.remainingAvailableQty).toBe(801)
  })

  it('handles Pending Attribution queue for synced FormDesk exports with recommendations & confirmation', async () => {
    const { pool, adminApp, saleNew } = await createTestFixture()

    // Simulate a FormDesk export synced with missing contract number
    const syncRes = await syncFormDeskExportToPacta(pool, {
      sessionId: 'fd-sess-1',
      exportId: 'fd-exp-1',
      side: 'delivery',
      fileName: '送货单_正新.pdf',
      customerGroupId: 'grp-zx',
      customerEntityId: 'cust-1',
      shipFromWarehouseId: 'wh-sh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      pickupDate: '2026-06-15',
      arrivalDate: '2026-06-16',
      lines: [
        {
          productId: 'prod-16',
          orderedBoxQty: 150,
          vehicleNumber: '苏E12345',
        },
      ],
    })
    expect(syncRes.attributionStatus).toBe('pending_attribution')

    // List pending queue with smart recommendations
    const queueRes = await request(adminApp).get('/api/pending-attributions').expect(200)
    expect(queueRes.body.items).toHaveLength(1)
    expect(queueRes.body.items[0].batch.id).toBe(syncRes.dispatchBatchId)
    expect(queueRes.body.items[0].recommendations.sale.length).toBeGreaterThan(0)

    const pendingLineId: string = queueRes.body.items[0].batch.lines[0].id

    // Confirm attribution onto saleNew
    const confirmRes = await request(adminApp)
      .post(`/api/pending-attributions/${syncRes.dispatchBatchId}/confirm`)
      .send({
        mode: 'assign_contracts',
        lineAllocations: [
          {
            fulfillmentLineId: pendingLineId,
            direction: 'sale',
            allocations: [
              {
                folioContractId: saleNew.id,
                allocatedOrderedBoxQty: 150,
              },
            ],
          },
        ],
      })
      .expect(200)

    expect(confirmRes.body.batch.attributionStatus).toBe('matched')

    // Queue is now empty and Folio progress reflects the 150 boxes in transit
    const afterQueue = await request(adminApp).get('/api/pending-attributions').expect(200)
    expect(afterQueue.body.items).toHaveLength(0)

    const saleNewProg = await getContractFulfillmentProgress(pool, saleNew.id)
    expect(saleNewProg!.productProgress[0]!.pickedUpInTransitBoxQty).toBe(150)
    expect(saleNewProg!.productProgress[0]!.remainingAvailableQty).toBe(850)
  })

  it('creates and edits contracts in Folio core DB via /api/contract-editor/* while keeping /api/contracts strictly price-free', async () => {
    const { pool, store } = await createTestFixture()
    const mockedRecognitionApp = createPactaApp(store, {
      authOverride: {
        authUserId: 'admin-1',
        username: 'admin',
        displayName: '系统管理员',
        isPlatformAdmin: true,
        role: 'admin',
      },
      contractRecognitionClient: {
        getStatus: async () => ({ available: true, visionReady: true, provider: 'qwen', model: 'qwen-vl-max' }),
        recognize: async () => {
          const empty = { value: null, sourceText: null, confidence: 'low' as const }
          return {
            documentType: 'contract',
            provider: 'qwen',
            model: 'qwen-vl-max',
            warnings: [],
            fields: {
              contractNumber: { value: 'XS-2026-99', sourceText: 'XS-2026-99', confidence: 'high' },
              orderReference: empty,
              ownEntityName: { value: '恒伟实创（上海）有限公司', sourceText: '恒伟实创', confidence: 'high' },
              ownEntityTaxId: empty,
              counterpartyName: { value: '上海正新食品有限公司', sourceText: '上海正新', confidence: 'high' },
              counterpartyTaxId: empty,
              signedDate: empty,
              effectiveDate: empty,
              expiryDate: empty,
              currency: { value: 'CNY', sourceText: '人民币', confidence: 'high' },
              quantity: empty,
              quantityUnit: empty,
              unitPrice: empty,
              totalAmount: empty,
              taxBasis: { value: 'tax_inclusive', sourceText: '含税', confidence: 'high' },
              taxRate: { value: '13', sourceText: '13%', confidence: 'high' },
              priceBasis: { value: 'delivered', sourceText: '到货价', confidence: 'high' },
              paymentDays: { value: '30', sourceText: '30天', confidence: 'high' },
              executionStartDate: empty,
              executionEndDate: empty,
            },
          }
        },
      },
    })

    // 1. Bootstrap reports next FC preview & Qwen recognition availability without any API key
    const bootRes = await request(mockedRecognitionApp).get('/api/contract-editor/bootstrap').expect(200)
    expect(bootRes.body.nextCode).toBe('FC-000005')
    expect(bootRes.body.recognition).toEqual({ available: true, visionReady: true, provider: 'qwen', model: 'qwen-vl-max' })
    expect(JSON.stringify(bootRes.body)).not.toContain('apiKey')

    // 2. Upload attachment & run relayed Qwen recognition with entity auto-matching
    const pdf = Buffer.from('%PDF-1.4\npacta-shared-contract\n%%EOF', 'utf8')
    const uploadRes = await request(mockedRecognitionApp)
      .post('/api/contract-editor/attachments')
      .set('Content-Type', 'application/pdf')
      .set('x-file-name', encodeURIComponent('正新新合同.pdf'))
      .send(pdf)
      .expect(201)
    const fileId: string = uploadRes.body.file.id

    const recRes = await request(mockedRecognitionApp)
      .post('/api/contract-editor/recognize')
      .send({ fileId, contractKind: 'sale' })
      .expect(200)
    expect(recRes.body.matches.ownEntityId).toBe('own-hw')
    expect(recRes.body.matches.counterpartyEntityId).toBe('cust-1')
    expect(recRes.body.matches.customerGroupId).toBe('grp-zx')

    // 3. Create contract via Pacta's shared editor API -> lands directly in folio.contracts
    const createRes = await request(mockedRecognitionApp)
      .post('/api/contract-editor/contracts')
      .send({
        title: '正新联合录入销售合同 XS-2026-99',
        contractKind: 'sale',
        documentNature: 'formal',
        ownEntityIds: ['own-hw'],
        counterpartyEntityIds: ['cust-1'],
        customerGroupId: 'grp-zx',
        effectiveDate: '2026-07-01',
        expiryDate: '2026-12-31',
        currency: 'CNY',
        commercialTermsScope: 'per_product',
        productQuotas: [
          {
            productId: 'prod-16',
            agreedQuantity: 600,
            agreedUnit: '箱',
            pricingMode: 'unit_price',
            unitPrice: 215,
            taxRate: 13,
            taxBasis: 'tax_inclusive',
            tradeTerm: 'DDP',
            paymentDays: 30,
          },
        ],
        fileIds: [fileId],
      })
      .expect(201)

    expect(createRes.body.contract.code).toBe('FC-000005')
    expect(createRes.body.contract.totalAmount).toBe(129000)

    // 4. Update contract commercial terms and verify persisted in folio core DB
    const updateRes = await request(mockedRecognitionApp)
      .put(`/api/contract-editor/contracts/${createRes.body.contract.id}`)
      .send({
        expectedVersion: createRes.body.contract.version,
        title: '正新联合录入销售合同（修订） XS-2026-99',
        contractKind: 'sale',
        documentNature: 'formal',
        ownEntityIds: ['own-hw'],
        counterpartyEntityIds: ['cust-1'],
        customerGroupId: 'grp-zx',
        currency: 'CNY',
        commercialTermsScope: 'unified',
        taxBasis: 'tax_inclusive',
        tradeTerm: 'DDP',
        paymentDays: 45,
        productQuotas: [
          { productId: 'prod-16', agreedQuantity: 700, agreedUnit: '箱', pricingMode: 'unit_price', unitPrice: 210, taxRate: 13 },
        ],
      })
      .expect(200)
    expect(updateRes.body.contract.totalAmount).toBe(147000)
    expect(updateRes.body.contract.paymentDays).toBe(45)

    // 5. Verify Pacta fulfillment listing (/api/contracts) still strips ALL price/commercial terms
    const listRes = await request(mockedRecognitionApp).get('/api/contracts?kind=sale').expect(200)
    const found = listRes.body.contracts.find((c: { contractId: string }) => c.contractId === createRes.body.contract.id)
    expect(found).toBeDefined()
    expect(found.productProgress[0].agreedQuantity).toBe(700)
    const serialized = JSON.stringify(listRes.body)
    expect(serialized).not.toContain('147000')
    expect(serialized).not.toContain('unitPrice')
    expect(serialized).not.toContain('totalAmount')
    expect(serialized).not.toContain('paymentDays')

    // Verify stored directly in folio.contracts
    const dbRow = (await pool.query('SELECT code, payment_days, total_amount FROM folio.contracts WHERE id = $1', [createRes.body.contract.id])).rows[0]
    expect(dbRow).toMatchObject({ code: 'FC-000005', payment_days: 45 })
  })

  it('manages contract grouping with zero margin/cash exposure and writes vehicle freight, other costs, and variances to shared Core PG tables', async () => {
    const { pool, store, saleOld, purchaseContract } = await createTestFixture()
    const app = createPactaApp(store, {
      platformAuthMode: 'off',
      authOverride: {
        authUserId: 'admin-1',
        username: 'admin',
        displayName: '系统管理员',
        isPlatformAdmin: true,
        role: 'admin',
      },
    })

    // Create shared Core PG tables that Richer owns in production
    await pool.query(`
      CREATE TABLE IF NOT EXISTS customer_groups (id text PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'active', created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS parties (id text PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'active', customer_group_id text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS party_roles (id text PRIMARY KEY, party_id text NOT NULL, role text NOT NULL, UNIQUE (party_id, role));
      CREATE TABLE IF NOT EXISTS own_entities (id text PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'active');
      CREATE TABLE IF NOT EXISTS trade_deals (id text PRIMARY KEY, code text NOT NULL UNIQUE, name text, trade_type text, customer_group_id text, owner_auth_user_id text NOT NULL, status text NOT NULL DEFAULT 'active', created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS legal_contracts (id text PRIMARY KEY, deal_id text, direction text NOT NULL, folio_contract_kind text, document_nature text, contract_structure text NOT NULL DEFAULT 'complete', own_entity_id text, party_id text, contract_number text NOT NULL, title text, currency text, signed_date date, effective_date date, expiry_date date, status text NOT NULL DEFAULT 'effective', current_revision int NOT NULL DEFAULT 1, owner_auth_user_id text NOT NULL DEFAULT 'system', folio_contract_id text, folio_code text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS other_cost_items (id text PRIMARY KEY, deal_id text, contract_id text, cost_type text NOT NULL, label text NOT NULL, currency text NOT NULL, period_start date, period_end date, expected_payment_date date, notes text NOT NULL DEFAULT '', created_by_auth_user_id text NOT NULL, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS other_cost_entries (id text PRIMARY KEY, cost_item_id text NOT NULL, entry_type text NOT NULL, amount numeric(18,2) NOT NULL, occurred_on date NOT NULL, notes text NOT NULL DEFAULT '', created_by_auth_user_id text NOT NULL, idempotency_key text NOT NULL, created_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS freight_orders (id text PRIMARY KEY, carrier_party_id text NOT NULL, reference text NOT NULL, amount numeric(18,2) NOT NULL, currency text NOT NULL DEFAULT 'CNY', borne_by text NOT NULL DEFAULT 'company', expected_payment_date date, allocation_basis text NOT NULL DEFAULT 'quantity', pacta_vehicle_group_id text, pacta_vehicle_group_code text, gross_vehicle_amount numeric(18,2), external_shared_tonnage numeric(12,3), external_shared_amount numeric(18,2), external_tonnage_note text, status text NOT NULL DEFAULT 'allocated', idempotency_key text NOT NULL UNIQUE, created_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS freight_allocations (id text PRIMARY KEY, freight_order_id text NOT NULL, execution_id text NOT NULL, amount numeric(18,2) NOT NULL, basis text NOT NULL DEFAULT 'quantity', weight_value numeric(18,4), created_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS contract_amount_items (id text PRIMARY KEY, contract_id text NOT NULL, execution_id text, amount_type text NOT NULL, financial_effect text NOT NULL, amount numeric(18,2) NOT NULL, currency text NOT NULL, occurred_on date NOT NULL, expected_payment_date date, status text NOT NULL DEFAULT 'expected', reason text NOT NULL, notes text NOT NULL DEFAULT '', created_by_auth_user_id text NOT NULL, created_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS executions (id text PRIMARY KEY, deal_id text, pacta_vehicle_group_id text, pacta_fulfillment_line_id text, quantity numeric(18,3), unit_weight_kg numeric(18,4), received_quantity numeric(18,3), variance_resolved_amount_item_id text);
      CREATE TABLE IF NOT EXISTS settlement_periods (id text PRIMARY KEY, deal_id text);
      CREATE TABLE IF NOT EXISTS richer_profiles (auth_user_id text PRIMARY KEY, display_name text NOT NULL);
    `)

    // 1. Create a deal in Pacta with initial contracts and verify zero margin/cash leakage
    const createDealRes = await request(app)
      .post('/api/deals')
      .send({
        name: '正新集团 · 紫维艺起酥油',
        tradeType: '内贸',
        customerGroupId: 'grp-zx',
        initialContractIds: [saleOld.id, purchaseContract.id],
      })
      .expect(201)
    const dealId = createDealRes.body.deal.id
    expect(createDealRes.body.deal.purchaseCount).toBe(1)
    expect(createDealRes.body.deal.saleCount).toBe(1)

    const dealsRes = await request(app).get('/api/deals').expect(200)
    const dealsSerialized = JSON.stringify(dealsRes.body)
    expect(dealsSerialized).not.toContain('contributionMargin')
    expect(dealsSerialized).not.toContain('peakCashOccupation')
    expect(dealsSerialized).not.toContain('marginRate')
    expect(dealsSerialized).not.toContain('unitPrice')

    // Contracts list exposes dealId/dealCode/dealName for same-deal recommendation without leaking pricing
    const groupedContractsRes = await request(app).get('/api/contracts?kind=all').expect(200)
    const groupedSale = groupedContractsRes.body.contracts.find(
      (c: { contractId: string }) => c.contractId === saleOld.id,
    )
    const groupedPurchase = groupedContractsRes.body.contracts.find(
      (c: { contractId: string }) => c.contractId === purchaseContract.id,
    )
    expect(groupedSale.dealId).toBe(dealId)
    expect(groupedSale.dealName).toBe('正新集团 · 紫维艺起酥油')
    expect(groupedPurchase.dealId).toBe(dealId)
    expect(groupedPurchase.dealName).toBe('正新集团 · 紫维艺起酥油')
    const groupedSerialized = JSON.stringify(groupedContractsRes.body)
    expect(groupedSerialized).not.toContain('unitPrice')
    expect(groupedSerialized).not.toContain('totalAmount')
    expect(groupedSerialized).not.toContain('contributionMargin')

    // 2. Record other cost + reconcile actual bill
    const costRes = await request(app)
      .post('/api/costs/other')
      .send({
        dealId,
        costType: 'warehousing',
        label: '5月上海冷库仓储费',
        currency: 'CNY',
        entryType: 'estimate',
        amount: '1200.00',
        occurredOn: '2026-05-15',
        expectedPaymentDate: '2026-05-30',
      })
      .expect(201)
    expect(costRes.body.item.effectiveAmount).toBe('1200.00')
    expect(costRes.body.item.status).toBe('estimated')

    const reconciledRes = await request(app)
      .post(`/api/costs/other/${costRes.body.item.id}/reconcile`)
      .send({ actualAmount: '1350.00', occurredOn: '2026-05-28', expectedPaymentDate: '2026-06-05' })
      .expect(200)
    expect(reconciledRes.body.item.effectiveAmount).toBe('1350.00')
    expect(reconciledRes.body.item.status).toBe('reconciled')

    // 3. Record variance / contract amount item and update its status
    const varRes = await request(app)
      .post('/api/costs/variances')
      .send({
        contractId: saleOld.id,
        amountType: 'compensation',
        financialEffect: 'decrease_receivable',
        amount: '320.00',
        currency: 'CNY',
        occurredOn: '2026-05-20',
        expectedPaymentDate: '2026-06-10',
        status: 'expected',
        reason: '途损破损 2 箱客户扣款',
      })
      .expect(201)
    expect(varRes.body.item.amount).toBe('320.00')

    const statusRes = await request(app)
      .patch(`/api/costs/variances/${varRes.body.item.id}/status`)
      .send({ status: 'confirmed' })
      .expect(200)
    expect(statusRes.body.item.status).toBe('confirmed')
  })

  it('maps Folio customer groups and carrier entities via public.folio_source_bindings without aborting transactions and echoes Folio group IDs for permissions and dropdowns', async () => {
    const { pool, store, saleOld } = await createTestFixture()

    // Create shared Core PG tables including public.folio_source_bindings with mismatched Folio vs Richer IDs
    await pool.query(`
      CREATE TABLE IF NOT EXISTS customer_groups (id text PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'active', created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS parties (id text PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'active', customer_group_id text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS party_roles (id text PRIMARY KEY, party_id text NOT NULL, role text NOT NULL, UNIQUE (party_id, role));
      CREATE TABLE IF NOT EXISTS own_entities (id text PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'active');
      CREATE TABLE IF NOT EXISTS folio_source_bindings (
        id text PRIMARY KEY,
        source_table text NOT NULL,
        source_id text NOT NULL,
        folio_record_id text NOT NULL,
        field_bindings jsonb NOT NULL DEFAULT '{}'::jsonb,
        record_versions jsonb NOT NULL DEFAULT '{}'::jsonb,
        status text NOT NULL DEFAULT 'active',
        created_at timestamptz DEFAULT now(),
        updated_at timestamptz DEFAULT now(),
        UNIQUE (source_table, source_id),
        UNIQUE (source_table, folio_record_id)
      );
      CREATE TABLE IF NOT EXISTS trade_deals (id text PRIMARY KEY, code text NOT NULL UNIQUE, name text, trade_type text, customer_group_id text, owner_auth_user_id text NOT NULL, status text NOT NULL DEFAULT 'active', created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS legal_contracts (id text PRIMARY KEY, deal_id text, direction text NOT NULL, folio_contract_kind text, document_nature text, contract_structure text NOT NULL DEFAULT 'complete', own_entity_id text, party_id text, contract_number text NOT NULL, title text, currency text, signed_date date, effective_date date, expiry_date date, status text NOT NULL DEFAULT 'effective', current_revision int NOT NULL DEFAULT 1, owner_auth_user_id text NOT NULL DEFAULT 'system', folio_contract_id text, folio_code text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS other_cost_items (id text PRIMARY KEY, deal_id text, contract_id text, cost_type text NOT NULL, label text NOT NULL, currency text NOT NULL, period_start date, period_end date, expected_payment_date date, notes text NOT NULL DEFAULT '', created_by_auth_user_id text NOT NULL, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS other_cost_entries (id text PRIMARY KEY, cost_item_id text NOT NULL, entry_type text NOT NULL, amount numeric(18,2) NOT NULL, occurred_on date NOT NULL, notes text NOT NULL DEFAULT '', created_by_auth_user_id text NOT NULL, idempotency_key text NOT NULL, created_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS freight_orders (id text PRIMARY KEY, carrier_party_id text NOT NULL, reference text NOT NULL, amount numeric(18,2) NOT NULL, currency text NOT NULL DEFAULT 'CNY', borne_by text NOT NULL DEFAULT 'company', expected_payment_date date, allocation_basis text NOT NULL DEFAULT 'quantity', pacta_vehicle_group_id text, pacta_vehicle_group_code text, gross_vehicle_amount numeric(18,2), external_shared_tonnage numeric(12,3), external_shared_amount numeric(18,2), external_tonnage_note text, status text NOT NULL DEFAULT 'allocated', idempotency_key text NOT NULL UNIQUE, created_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS freight_allocations (id text PRIMARY KEY, freight_order_id text NOT NULL, execution_id text NOT NULL, amount numeric(18,2) NOT NULL, basis text NOT NULL DEFAULT 'quantity', weight_value numeric(18,4), created_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS contract_amount_items (id text PRIMARY KEY, contract_id text NOT NULL, execution_id text, amount_type text NOT NULL, financial_effect text NOT NULL, amount numeric(18,2) NOT NULL, currency text NOT NULL, occurred_on date NOT NULL, expected_payment_date date, status text NOT NULL DEFAULT 'expected', reason text NOT NULL, notes text NOT NULL DEFAULT '', created_by_auth_user_id text NOT NULL, created_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS executions (id text PRIMARY KEY, deal_id text, pacta_vehicle_group_id text, pacta_fulfillment_line_id text, quantity numeric(18,3), unit_weight_kg numeric(18,4), received_quantity numeric(18,3), variance_resolved_amount_item_id text);
      CREATE TABLE IF NOT EXISTS settlement_periods (id text PRIMARY KEY, deal_id text);
      CREATE TABLE IF NOT EXISTS richer_profiles (auth_user_id text PRIMARY KEY, display_name text NOT NULL);

      INSERT INTO customer_groups (id, name, status) VALUES ('richer-cg-zx', '正新集团', 'active');
      INSERT INTO folio_source_bindings (id, source_table, source_id, folio_record_id, status)
      VALUES ('bind-cg-zx', 'customer_groups', 'richer-cg-zx', 'grp-zx', 'active');

      INSERT INTO parties (id, name, status, customer_group_id) VALUES ('richer-party-cust1', '正新食品有限公司', 'active', 'richer-cg-zx');
      INSERT INTO folio_source_bindings (id, source_table, source_id, folio_record_id, status)
      VALUES ('bind-party-cust1', 'parties', 'richer-party-cust1', 'cust-1', 'active');
    `)

    // Enforce PostgreSQL 25P02 behavior: any failing query inside withTransaction permanently aborts the tx
    const origWithTx = store.withTransaction.bind(store)
    store.withTransaction = async <T>(fn: Parameters<typeof store.withTransaction<T>>[0]): Promise<T> => {
      return origWithTx(async (client) => {
        let aborted = false
        const origQuery = client.query.bind(client)
        const strictClient = {
          query: async (...args: Parameters<typeof client.query>) => {
            if (aborted) {
              throw new Error('25P02: current transaction is aborted, commands ignored until end of transaction block')
            }
            try {
              return await origQuery(...args)
            } catch (err) {
              aborted = true
              throw err
            }
          },
        }
        return fn(strictClient as typeof client)
      })
    }

    const adminApp = createPactaApp(store, {
      platformAuthMode: 'off',
      authOverride: {
        authUserId: 'admin-1',
        username: 'admin',
        displayName: '系统管理员',
        isPlatformAdmin: true,
        role: 'admin',
      },
    })

    // 1. Create deal with Folio group ID 'grp-zx' -> maps to 'richer-cg-zx' in DB, echoes 'grp-zx' in API
    const createRes = await request(adminApp)
      .post('/api/deals')
      .send({
        name: '正新集团 · 跨库编号映射回归测试',
        tradeType: '内贸',
        customerGroupId: 'grp-zx',
        initialContractIds: [saleOld.id],
      })
      .expect(201)

    const dealId = createRes.body.deal.id
    expect(createRes.body.deal.customerGroupId).toBe('grp-zx')
    expect(createRes.body.deal.customerGroupName).toBe('正新集团')

    const dbDeal = (await pool.query<{ customer_group_id: string }>('SELECT customer_group_id FROM trade_deals WHERE id = $1', [dealId])).rows[0]
    expect(dbDeal?.customer_group_id).toBe('richer-cg-zx')

    // 2. Group-scoped non-admin user (allowed 'grp-zx') can read & update the deal; other group user gets 403
    await pool.query(
      `INSERT INTO pacta.user_profiles (auth_user_id, username, display_name, role, customer_group_ids)
       VALUES ('u-zx', 'u_zx', '正新业务员', 'dispatcher', '["grp-zx"]'::jsonb),
              ('u-other', 'u_other', '其他业务员', 'dispatcher', '["grp-other"]'::jsonb)
       ON CONFLICT (auth_user_id) DO UPDATE SET customer_group_ids = EXCLUDED.customer_group_ids`,
    )
    const zxUserApp = createPactaApp(store, {
      platformAuthMode: 'off',
      authOverride: {
        authUserId: 'u-zx',
        username: 'u_zx',
        displayName: '正新业务员',
        isPlatformAdmin: false,
        role: 'dispatcher',
      },
    })
    const otherUserApp = createPactaApp(store, {
      platformAuthMode: 'off',
      authOverride: {
        authUserId: 'u-other',
        username: 'u_other',
        displayName: '其他业务员',
        isPlatformAdmin: false,
        role: 'dispatcher',
      },
    })

    const zxDealsRes = await request(zxUserApp).get('/api/deals').expect(200)
    expect(zxDealsRes.body.deals.map((d: { id: string }) => d.id)).toContain(dealId)
    expect(zxDealsRes.body.deals.find((d: { id: string }) => d.id === dealId).customerGroupId).toBe('grp-zx')

    const zxEditRes = await request(zxUserApp)
      .patch(`/api/deals/${dealId}`)
      .send({ name: '正新集团 · 业务员编辑成功', customerGroupId: 'grp-zx' })
      .expect(200)
    expect(zxEditRes.body.deal.customerGroupId).toBe('grp-zx')

    const otherDealsRes = await request(otherUserApp).get('/api/deals').expect(200)
    expect(otherDealsRes.body.deals.map((d: { id: string }) => d.id)).not.toContain(dealId)
    await request(otherUserApp).patch(`/api/deals/${dealId}`).send({ name: '越权编辑' }).expect(403)

    // 3. Vehicle freight with Folio entity ID 'cust-1' when party_roles(carrier) = 0 -> resolves to 'richer-party-cust1'
    const vehicleGroupId = 'vg-freight-regression-1'
    await pool.query(
      `INSERT INTO pacta.dispatch_batches (id, code, customer_group_id, customer_entity_id, fulfillment_status)
       VALUES ('db-freight-1', 'PD-900001', 'grp-zx', 'cust-1', 'dispatched');
       INSERT INTO pacta.vehicle_groups (id, dispatch_batch_id, code, vehicle_number)
       VALUES ($1, 'db-freight-1', 'PV-900001', '沪A88888');
       INSERT INTO pacta.fulfillment_lines (id, dispatch_batch_id, vehicle_group_id, product_id, ordered_box_qty, ordered_qty_ton, pickup_qty_ton, receipt_status)
       VALUES ('fl-freight-1', 'db-freight-1', $1, 'prod-16', 100, 1.6, 1.6, 'pending_receipt');`,
      [vehicleGroupId],
    )

    const freightBeforeRes = await request(adminApp).get('/api/costs/freight').expect(200)
    expect(freightBeforeRes.body.carriers.some((c: { id: string }) => c.id === 'cust-1')).toBe(true)

    const saveFreightRes = await request(adminApp)
      .post(`/api/costs/freight/vehicle-groups/${vehicleGroupId}`)
      .send({
        carrierPartyId: 'cust-1',
        grossVehicleAmount: '2800.00',
        currency: 'CNY',
        borneBy: 'company',
        allocationBasis: 'dispatched_tonnage',
      })
      .expect(200)
    const savedFreightOrderId = saveFreightRes.body.vehicleGroup?.existingFreightOrder?.id
    expect(savedFreightOrderId).toBeTruthy()

    const foRow = (
      await pool.query<{ carrier_party_id: string }>('SELECT carrier_party_id FROM freight_orders WHERE id = $1', [
        savedFreightOrderId,
      ])
    ).rows[0]
    expect(foRow?.carrier_party_id).toBe('richer-party-cust1')

    const carrierRole = (
      await pool.query<{ role: string }>(
        `SELECT role FROM party_roles WHERE party_id = 'richer-party-cust1' AND role = 'carrier'`,
      )
    ).rows[0]
    expect(carrierRole?.role).toBe('carrier')

    // Subsequent listing deduplicates the bound Folio entity so the carrier appears once under Richer party_id
    const freightAfterRes = await request(adminApp).get('/api/costs/freight').expect(200)
    const matchingCarriers = freightAfterRes.body.carriers.filter(
      (c: { id: string; name: string }) => c.id === 'richer-party-cust1' || c.id === 'cust-1',
    )
    expect(matchingCarriers).toHaveLength(1)
    expect(matchingCarriers[0].id).toBe('richer-party-cust1')
  })

  it('updates a pending-dispatch order via PUT /api/orders/:id when switching contracts and completes quickDispatch', async () => {
    const { pool, store, saleOld: saleA, saleNew: saleB, purchaseContract } = await createTestFixture()
    const adminApp = createPactaApp(store, {
      platformAuthMode: 'off',
      authOverride: {
        authUserId: 'admin-1',
        username: 'admin',
        displayName: '管理员',
        isPlatformAdmin: true,
        role: 'admin',
      },
    })

    // Rejects order without upstream purchase contract
    await request(adminApp)
      .post('/api/orders')
      .send({
        businessType: 'normal_trade',
        customerGroupId: 'grp-zx',
        customerEntityId: 'cust-1',
        lines: [
          {
            productId: 'prod-16',
            orderedBoxQty: 100,
            allocations: [{ contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 100 }],
          },
        ],
      })
      .expect(400)

    // 1. Save pending-dispatch order without vehicles on purchaseContract + saleA (100 boxes; saleA agreed=500, saleB agreed=1000)
    const createdRes = await request(adminApp)
      .post('/api/orders')
      .send({
        businessType: 'normal_trade',
        customerGroupId: 'grp-zx',
        customerEntityId: 'cust-1',
        rawDownstreamContractNumber: 'XS-2026-01',
        lines: [
          {
            productId: 'prod-16',
            orderedBoxQty: 100,
            allocations: [
              { contractDirection: 'purchase', folioContractId: purchaseContract.id, allocatedOrderedBoxQty: 100 },
              { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 100 },
            ],
          },
        ],
      })
      .expect(201)
    const batchId: string = createdRes.body.dispatchBatchId
    expect(createdRes.body.batch.fulfillmentStatus).toBe('ordered')

    expect((await getContractFulfillmentProgress(pool, saleA.id))!.productProgress[0]!.remainingAvailableQty).toBe(400)
    expect((await getContractFulfillmentProgress(pool, saleB.id))!.productProgress[0]!.remainingAvailableQty).toBe(1000)

    // 2. Reopen in DraftWorkbench, switch contract to saleB and add vehicle via quickDispatch
    const updatedRes = await request(adminApp)
      .put(`/api/orders/${batchId}`)
      .send({
        businessType: 'normal_trade',
        customerGroupId: 'grp-zx',
        customerEntityId: 'cust-1',
        rawDownstreamContractNumber: 'XS-2026-02',
        lines: [
          {
            productId: 'prod-16',
            orderedBoxQty: 150,
            allocations: [
              { contractDirection: 'purchase', folioContractId: purchaseContract.id, allocatedOrderedBoxQty: 150 },
              { contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 150 },
            ],
          },
        ],
        quickDispatch: {
          fillDate: '2026-06-12',
          pickupDate: '2026-06-12',
          shippingDate: '2026-06-12',
          arrivalDate: '2026-06-14',
          vehicles: [
            {
              vehicleKey: 'vehicle-1',
              vehicleNumber: '苏E12345',
              driverName: '赵师傅',
              driverPhone: '13900003333',
              lineUpdates: [],
              lineIndexes: [0],
            },
          ],
        },
      })
      .expect(200)

    expect(updatedRes.body.batch.fulfillmentStatus).toBe('dispatched')
    expect(updatedRes.body.batch.vehicles).toHaveLength(1)
    expect(updatedRes.body.batch.vehicles[0].vehicleNumber).toBe('苏E12345')

    // Old contract saleA quota is fully released (500), new contract saleB deducted by 150 (850)!
    expect((await getContractFulfillmentProgress(pool, saleA.id))!.productProgress[0]!.remainingAvailableQty).toBe(500)
    expect((await getContractFulfillmentProgress(pool, saleB.id))!.productProgress[0]!.remainingAvailableQty).toBe(850)
  })

  it('computes customer-group-scoped pendingAttributionCount in /api/bootstrap via lightweight count query', async () => {
    const { pool, store, adminApp } = await createTestFixture()

    await syncFormDeskExportToPacta(pool, {
      sessionId: 'fd-pending-zx',
      side: 'delivery',
      fileName: 'zx-delivery.pdf',
      customerGroupId: 'grp-zx',
      customerEntityId: 'cust-1',
      orderDate: '2026-06-20',
      lines: [{ productId: 'prod-16', orderedBoxQty: 50 }],
    })
    await syncFormDeskExportToPacta(pool, {
      sessionId: 'fd-pending-other',
      side: 'delivery',
      fileName: 'other-delivery.pdf',
      customerGroupId: 'grp-other',
      customerEntityId: 'cust-2',
      orderDate: '2026-06-21',
      lines: [{ productId: 'prod-20', orderedBoxQty: 30 }],
    })

    const adminBoot = await request(adminApp).get('/api/bootstrap').expect(200)
    expect(adminBoot.body.pendingAttributionCount).toBe(2)
    expect(adminBoot.body.catalog.groups.length).toBeGreaterThanOrEqual(2)

    await request(adminApp)
      .put('/api/admin/users/disp-scope')
      .send({
        username: 'scoped',
        displayName: '正新调度',
        role: 'dispatcher',
        customerGroupIds: ['grp-zx'],
      })
      .expect(200)

    const dispatcherApp = createPactaApp(store, {
      authOverride: {
        authUserId: 'disp-scope',
        username: 'scoped',
        displayName: '正新调度',
        isPlatformAdmin: false,
      },
    })

    const dispBoot = await request(dispatcherApp).get('/api/bootstrap').expect(200)
    expect(dispBoot.body.pendingAttributionCount).toBe(1)
  })

  it('POST /api/orders/batch creates pending_pickup orders atomically, updates contract quota, projects to Stoka, enforces pacta.fulfillment.write, and blocks cross-group contract allocations', async () => {
    const { pool, store, adminApp, saleOld, otherGroupSale, purchaseContract } = await createTestFixture()

    const batchRes = await request(adminApp)
      .post('/api/orders/batch')
      .send({
        orders: [
          {
            businessType: 'normal_trade',
            customerGroupId: 'grp-zx',
            customerEntityId: 'cust-1',
            receivingCompanyName: '上海正新食品有限公司',
            shipFromWarehouseId: 'wh-sh',
            shipToLocationId: 'wh-dc',
            orderDate: '2026-06-15',
            arrivalDate: '2026-06-18',
            rawDownstreamContractNumber: 'XS-2026-01',
            notes: '第一批排期',
            lines: [
              {
                productId: 'prod-16',
                packageUnit: '箱',
                unitWeightKg: 16,
                orderedBoxQty: 120,
                allocations: [
                  {
                    contractDirection: 'purchase',
                    folioContractId: purchaseContract.id,
                    allocatedOrderedBoxQty: 120,
                    allocationMode: 'single',
                    splitSequence: 0,
                    allocationStatus: 'confirmed',
                  },
                  {
                    contractDirection: 'sale',
                    folioContractId: saleOld.id,
                    allocatedOrderedBoxQty: 120,
                    allocationMode: 'single',
                    splitSequence: 0,
                    allocationStatus: 'confirmed',
                  },
                ],
              },
            ],
          },
          {
            businessType: 'normal_trade',
            customerGroupId: 'grp-zx',
            customerEntityId: 'cust-1',
            receivingCompanyName: '上海正新食品有限公司',
            shipFromWarehouseId: 'wh-sh',
            shipToLocationId: 'wh-dc',
            orderDate: '2026-06-15',
            arrivalDate: '2026-06-20',
            notes: '仅绑上游采购合同先排期',
            lines: [
              {
                productId: 'prod-16',
                packageUnit: '箱',
                unitWeightKg: 16,
                orderedBoxQty: 80,
                allocations: [
                  {
                    contractDirection: 'purchase',
                    folioContractId: purchaseContract.id,
                    allocatedOrderedBoxQty: 80,
                    allocationMode: 'single',
                    splitSequence: 0,
                    allocationStatus: 'confirmed',
                  },
                ],
              },
            ],
          },
        ],
      })
      .expect(201)

    expect(batchRes.body.createdCount).toBe(2)
    expect(batchRes.body.pendingAttributionCount).toBe(0)
    expect(batchRes.body.items).toHaveLength(2)
    expect(batchRes.body.items[0].attributionStatus).toBe('matched')
    expect(batchRes.body.items[1].attributionStatus).toBe('matched')
    expect(JSON.stringify(batchRes.body)).not.toMatch(/unitPrice|totalAmount|grossProfit|margin/i)

    // Rejects batch order missing upstream purchase contract
    await request(adminApp)
      .post('/api/orders/batch')
      .send({
        orders: [
          {
            businessType: 'normal_trade',
            customerGroupId: 'grp-zx',
            shipFromWarehouseId: 'wh-sh',
            lines: [{ productId: 'prod-16', orderedBoxQty: 20, allocations: [] }],
          },
        ],
      })
      .expect(400)

    // Contract quota deducted by 120 (500 -> 380)
    const prog = await getContractFulfillmentProgress(pool, saleOld.id)
    expect(prog?.productProgress[0]?.orderedPendingPickupBoxQty).toBe(120)
    expect(prog?.productProgress[0]?.remainingAvailableQty).toBe(380)

    // Stoka projection reads both pending_pickup batches (matched + uncontracted pending_attribution)
    const stokaProjection = await listStokaCustomerOrdersProjection(pool, {
      customerGroupId: 'grp-zx',
      shipFromWarehouseId: 'wh-sh',
    })
    expect(stokaProjection).toHaveLength(2)
    expect(stokaProjection.map((p) => p.orderedBoxQty).sort((a, b) => a - b)).toEqual([80, 120])
    expect(stokaProjection.every((p) => p.pickupStatus === 'pending_pickup' && p.customerGroupId === 'grp-zx')).toBe(true)

    // Rejects xsy_port_warehouse order missing customerGroupId (would be invisible to Stoka)
    const purchaseNoGroup = await createFolioContract(pool, {
      title: '无集团采购合同 CG-NOGROUP',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['sup-1'],
      customerGroupId: null,
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 500, agreedUnit: '箱' }],
      effectiveDate: '2026-05-01',
      currency: 'CNY',
      totalAmount: 50000,
      actorAuthUserId: 'admin-1',
    })
    const missingGroupRes = await request(adminApp)
      .post('/api/orders/batch')
      .send({
        orders: [
          {
            businessType: 'normal_trade',
            shipFromWarehouseId: 'wh-sh',
            lines: [
              {
                productId: 'prod-16',
                orderedBoxQty: 20,
                allocations: [
                  {
                    contractDirection: 'purchase',
                    folioContractId: purchaseNoGroup.id,
                    allocatedOrderedBoxQty: 20,
                  },
                ],
              },
            ],
          },
        ],
      })
      .expect(400)
    expect(missingGroupRes.body.error).toContain('客户集团')

    // Rejects direction mismatch on allocation (purchase contract allocated as sale)
    const wrongDirRes = await request(adminApp)
      .post('/api/orders/batch')
      .send({
        orders: [
          {
            customerGroupId: 'grp-zx',
            lines: [
              {
                productId: 'prod-16',
                orderedBoxQty: 10,
                allocations: [
                  {
                    contractDirection: 'sale',
                    folioContractId: purchaseContract.id,
                    allocatedOrderedBoxQty: 10,
                  },
                ],
              },
            ],
          },
        ],
      })
      .expect(400)
    expect(wrongDirRes.body.error).toContain('合同方向')

    // Atomicity check: invalid 2nd row rolls back 1st row completely
    const failRes = await request(adminApp)
      .post('/api/orders/batch')
      .send({
        orders: [
          {
            customerGroupId: 'grp-zx',
            lines: [
              {
                productId: 'prod-16',
                orderedBoxQty: 50,
                allocations: [
                  {
                    contractDirection: 'purchase',
                    folioContractId: purchaseContract.id,
                    allocatedOrderedBoxQty: 50,
                  },
                ],
              },
            ],
          },
          {
            customerGroupId: 'grp-zx',
            lines: [{ productId: 'prod-16', orderedBoxQty: 0, allocations: [] }],
          },
        ],
      })
      .expect(400)
    expect(failRes.body.error).toContain('第 2 行')
    const afterFailDispatches = await request(adminApp).get('/api/dispatches?stage=pending_pickup').expect(200)
    expect(afterFailDispatches.body.batches).toHaveLength(2)

    // Customer-group scope & cross-group contract allocation enforcement
    await request(adminApp)
      .put('/api/admin/users/disp-batch')
      .send({
        username: 'disp-batch',
        displayName: '正新调度',
        role: 'dispatcher',
        customerGroupIds: ['grp-zx'],
      })
      .expect(200)

    const scopedApp = createPactaApp(store, {
      authOverride: {
        authUserId: 'disp-batch',
        username: 'disp-batch',
        displayName: '正新调度',
        isPlatformAdmin: false,
      },
    })

    // Cannot bypass group isolation by declaring own group on order while referencing another group's contract
    const crossContractRes = await request(scopedApp)
      .post('/api/orders/batch')
      .send({
        orders: [
          {
            customerGroupId: 'grp-zx',
            lines: [
              {
                productId: 'prod-20',
                orderedBoxQty: 25,
                allocations: [
                  {
                    contractDirection: 'sale',
                    folioContractId: otherGroupSale.id,
                    allocatedOrderedBoxQty: 25,
                  },
                ],
              },
            ],
          },
        ],
      })
      .expect(403)
    expect(crossContractRes.body.error).toContain('第 1 行')
    const otherProg = await getContractFulfillmentProgress(pool, otherGroupSale.id)
    expect(otherProg?.productProgress[0]?.remainingAvailableQty).toBe(300)

    // Read-only member with revoked pacta.fulfillment.write receives 403 and writes nothing
    await pool.query(
      `INSERT INTO pacta.user_profiles (auth_user_id, username, display_name, role, customer_group_ids, permission_overrides_json)
       VALUES ($1, $2, $3, 'dispatcher', $4::jsonb, $5::jsonb)`,
      [
        'disp-readonly',
        'disp-readonly',
        '只读调度',
        JSON.stringify(['grp-zx']),
        JSON.stringify({ allow: [], deny: ['pacta.fulfillment.write'] }),
      ],
    )
    const readOnlyApp = createPactaApp(store, {
      authOverride: {
        authUserId: 'disp-readonly',
        username: 'disp-readonly',
        displayName: '只读调度',
        isPlatformAdmin: false,
      },
    })

    await request(readOnlyApp)
      .post('/api/orders/batch')
      .send({
        orders: [
          {
            customerGroupId: 'grp-zx',
            lines: [{ productId: 'prod-16', orderedBoxQty: 10, allocations: [] }],
          },
        ],
      })
      .expect(403)

    const finalDispatches = await request(adminApp).get('/api/dispatches?stage=pending_pickup').expect(200)
    expect(finalDispatches.body.batches).toHaveLength(2)
  })

  it('supports uploading, previewing, downloading, and deleting receipt attachments with write permission and customer-group isolation', async () => {
    const { pool, store, saleOld: saleContract, purchaseContract } = await createTestFixture()
    const storageDir = mkdtempSync(path.join(os.tmpdir(), 'pacta-receipt-test-'))
    const adminApp = createPactaApp(store, {
      storageDir,
      authOverride: {
        authUserId: 'admin-1',
        username: 'admin',
        displayName: '系统管理员',
        isPlatformAdmin: true,
      },
    })

    // Create an order linked to saleContract (grp-zx)
    const orderRes = await request(adminApp)
      .post('/api/orders')
      .send({
        customerGroupId: 'grp-zx',
        customerEntityId: 'cust-1',
        shipFromWarehouseId: 'wh-sh',
        shipToLocationId: 'wh-dc',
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
              },
              {
                contractDirection: 'sale',
                folioContractId: saleContract.id,
                allocatedOrderedBoxQty: 100,
              },
            ],
          },
        ],
      })
      .expect(201)
    const lineId = orderRes.body.lineIds[0] as string

    // Reject unsupported file MIME type
    await request(adminApp)
      .post(`/api/fulfillment-lines/${lineId}/receipt-files`)
      .set('x-file-name', encodeURIComponent('note.txt'))
      .set('content-type', 'text/plain')
      .send(Buffer.from('plain text'))
      .expect(400)

    // Upload a PNG photo and a PDF scan
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01])
    const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF')

    const uploadPng = await request(adminApp)
      .post(`/api/fulfillment-lines/${lineId}/receipt-files`)
      .set('x-file-name', encodeURIComponent('签收照片1.png'))
      .set('content-type', 'image/png')
      .send(pngBytes)
      .expect(201)
    expect(uploadPng.body.receiptFile.fileName).toBe('签收照片1.png')
    expect(uploadPng.body.batch.lines[0].receiptFiles).toHaveLength(1)

    const uploadPdf = await request(adminApp)
      .post(`/api/fulfillment-lines/${lineId}/receipt-files`)
      .set('x-file-name', encodeURIComponent('签收单扫描件.pdf'))
      .set('content-type', 'application/pdf')
      .send(pdfBytes)
      .expect(201)
    expect(uploadPdf.body.batch.lines[0].receiptFiles).toHaveLength(2)

    const pngFileId = uploadPng.body.receiptFile.fileId as string
    const pdfReceiptFileId = uploadPdf.body.receiptFile.id as string

    // Preview (inline=1) and download return exact bytes and content-disposition
    const previewRes = await request(adminApp)
      .get(`/api/fulfillment-lines/${lineId}/receipt-files/${pngFileId}?inline=1`)
      .expect(200)
    expect(previewRes.headers['content-type']).toContain('image/png')
    expect(previewRes.headers['content-disposition']).toContain('inline;')
    expect(Buffer.compare(Buffer.from(previewRes.body), pngBytes)).toBe(0)

    const downloadRes = await request(adminApp)
      .get(`/api/fulfillment-lines/${lineId}/receipt-files/${pngFileId}`)
      .expect(200)
    expect(downloadRes.headers['content-disposition']).toContain('attachment;')

    // Confirm receipt with slight variance (98/100) and verify contract ledger + orders reflect it
    const receiptRes = await request(adminApp)
      .post(`/api/fulfillment-lines/${lineId}/receipt`)
      .send({
        receivedBoxQty: 98,
        actualReceivedDate: '2026-06-12',
        varianceReason: '破损 2 箱',
        varianceDisposition: 'keep_open',
      })
      .expect(200)
    expect(receiptRes.body.result.receiptStatus).toBe('partial_return')
    expect(receiptRes.body.result.varianceBoxQty).toBe(2)

    const contractsRes = await request(adminApp).get('/api/contracts?kind=sale&status=active').expect(200)
    const saleView = contractsRes.body.contracts.find((c: { contractId: string }) => c.contractId === saleContract.id)
    expect(saleView.productProgress[0].receivedBoxQty).toBe(98)
    expect(saleView.productProgress[0].remainingAvailableQty).toBe(402)
    expect(saleView.orders[0].receiptFileCount).toBe(2)
    expect(saleView.orders[0].receiptFiles).toHaveLength(2)

    // Enforce pacta.fulfillment.write permission (read-only user gets 403 on write, 200 on preview within scope)
    await pool.query(
      `INSERT INTO pacta.user_profiles (auth_user_id, username, display_name, role, customer_group_ids, permission_overrides_json)
       VALUES ($1, $2, $3, 'dispatcher', $4::jsonb, $5::jsonb)`,
      [
        'disp-ro-receipt',
        'disp-ro-receipt',
        '只读成员',
        JSON.stringify(['grp-zx']),
        JSON.stringify({ allow: [], deny: ['pacta.fulfillment.write'] }),
      ],
    )
    const readOnlyApp = createPactaApp(store, {
      storageDir,
      authOverride: {
        authUserId: 'disp-ro-receipt',
        username: 'disp-ro-receipt',
        displayName: '只读成员',
        isPlatformAdmin: false,
      },
    })
    await request(readOnlyApp)
      .post(`/api/fulfillment-lines/${lineId}/receipt`)
      .send({ receivedBoxQty: 100 })
      .expect(403)
    await request(readOnlyApp)
      .post(`/api/fulfillment-lines/${lineId}/receipt-files`)
      .set('x-file-name', encodeURIComponent('extra.png'))
      .set('content-type', 'image/png')
      .send(pngBytes)
      .expect(403)
    await request(readOnlyApp)
      .delete(`/api/fulfillment-lines/${lineId}/receipt-files/${pdfReceiptFileId}`)
      .expect(403)
    // Within customer group scope, read-only user can still view the receipt attachment
    await request(readOnlyApp)
      .get(`/api/fulfillment-lines/${lineId}/receipt-files/${pngFileId}?inline=1`)
      .expect(200)

    // Enforce customer-group scope isolation (other group user gets 403 on read, upload, receipt, delete)
    await request(adminApp)
      .put('/api/admin/users/disp-other-grp')
      .send({
        username: 'disp-other-grp',
        displayName: '其他集团业务员',
        role: 'dispatcher',
        customerGroupIds: ['grp-other'],
      })
      .expect(200)
    const otherGroupApp = createPactaApp(store, {
      storageDir,
      authOverride: {
        authUserId: 'disp-other-grp',
        username: 'disp-other-grp',
        displayName: '其他集团业务员',
        isPlatformAdmin: false,
      },
    })
    await request(otherGroupApp)
      .get(`/api/fulfillment-lines/${lineId}/receipt-files/${pngFileId}?inline=1`)
      .expect(403)
    await request(otherGroupApp)
      .post(`/api/fulfillment-lines/${lineId}/receipt`)
      .send({ receivedBoxQty: 90 })
      .expect(403)
    await request(otherGroupApp)
      .post(`/api/fulfillment-lines/${lineId}/receipt-files`)
      .set('x-file-name', encodeURIComponent('cross.png'))
      .set('content-type', 'image/png')
      .send(pngBytes)
      .expect(403)
    await request(otherGroupApp)
      .delete(`/api/fulfillment-lines/${lineId}/receipt-files/${pdfReceiptFileId}`)
      .expect(403)

    // Delete one receipt file as admin
    const deleteRes = await request(adminApp)
      .delete(`/api/fulfillment-lines/${lineId}/receipt-files/${pdfReceiptFileId}`)
      .expect(200)
    expect(deleteRes.body.batch.lines[0].receiptFiles).toHaveLength(1)
    rmSync(storageDir, { recursive: true, force: true })
  })

  it('exposes order createdAt and createdByDisplayName from user_profiles with actorDirectory fallback', async () => {
    const db = newDb()
    const { Pool: MemPool } = db.adapters.createPg()
    const pool = new MemPool() as unknown as Pool
    const store = new PactaStore(pool, {
      actorDirectory: async () => [{ id: 'dir-user-1', displayName: '目录发起人' }],
    })
    await store.init()

    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('grp-zx', 'groups', 'FG-000001', '{"集团名称":"正新集团","往来角色":["客户"]}'::jsonb),
        ('own-hw', 'entities', 'FE-000001', '{"全名":"恒伟实创（上海）有限公司","简称":"恒伟实创","主体用途":["我方主体"]}'::jsonb),
        ('cust-1', 'entities', 'FE-000003', '{"全名":"上海正新食品有限公司","简称":"上海正新","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-zx"]}'::jsonb),
        ('prod-16', 'products', 'FP-000001', '{"产品名称":"紫维艺起酥油","规格名称":"16 kg/箱","包装单位":"箱","每包装净含量":16,"计量单位":"kg","每包装净重":16,"净重单位":"kg"}'::jsonb)
    `)

    const saleContract = await createFolioContract(pool, {
      title: '发起人测试销售合同',
      contractKind: 'sale',
      documentNature: 'formal',
      customerGroupId: 'grp-zx',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['cust-1'],
      productIds: ['prod-16'],
      productQuotas: [
        {
          productId: 'prod-16',
          agreedQuantity: 500,
          agreedUnit: '箱',
        },
      ],
      effectiveDate: '2026-12-01',
      currency: 'CNY',
      totalAmount: 96000,
      actorAuthUserId: 'admin-1',
    })

    const app = createPactaApp(store, {
      platformAuthMode: 'off',
      authOverride: {
        authUserId: 'pacta-creator-1',
        username: 'creator1',
        displayName: '订单发起人',
        isPlatformAdmin: true,
      },
    })

    // Populate pacta.user_profiles for the logged-in user
    await pool.query(
      `INSERT INTO pacta.user_profiles (auth_user_id, username, display_name, role, customer_group_ids)
       VALUES ('pacta-creator-1', 'creator1', '订单发起人', 'admin', '[]'::jsonb)`,
    )

    const createdRes = await request(app)
      .post('/api/orders')
      .send({
        businessType: 'sample',
        customerGroupId: 'grp-zx',
        customerEntityId: 'cust-1',
        orderDate: '2026-12-03',
        lines: [
          {
            productId: 'prod-16',
            orderedBoxQty: 20,
            allocations: [
              {
                contractDirection: 'sale',
                folioContractId: saleContract.id,
                allocatedOrderedBoxQty: 20,
                allocationMode: 'single',
                splitSequence: 0,
              },
            ],
          },
        ],
      })
      .expect(201)

    const batchId: string = createdRes.body.dispatchBatchId

    // Insert a second batch created by a user only present in actorDirectory, plus a batch with unknown user
    await pool.query(
      `INSERT INTO pacta.dispatch_batches (id, code, customer_group_id, fulfillment_status, attribution_status, created_by_auth_user_id)
       VALUES
         ('batch-dir-user', 'PD-DIR-001', 'grp-zx', 'ordered', 'matched', 'dir-user-1'),
         ('batch-unknown-user', 'PD-UNK-001', 'grp-zx', 'ordered', 'matched', 'unknown-user-id')`,
    )

    const contractsRes = await request(app).get('/api/contracts?kind=all&status=active').expect(200)
    const orderItem = contractsRes.body.contracts[0]?.orders?.find(
      (o: { dispatchBatchId: string }) => o.dispatchBatchId === batchId,
    )
    expect(orderItem?.createdByAuthUserId).toBe('pacta-creator-1')
    expect(orderItem?.createdByDisplayName).toBe('订单发起人')
    expect(typeof orderItem?.createdAt).toBe('string')
    expect(orderItem?.createdAt).not.toBe('')

    const batchesRes = await request(app).get('/api/batches').expect(200)
    const batches = batchesRes.body.batches as Array<{
      id: string
      createdByAuthUserId: string | null
      createdByDisplayName: string | null
      createdAt: string
    }>
    expect(batches.find((b) => b.id === batchId)?.createdByDisplayName).toBe('订单发起人')
    expect(batches.find((b) => b.id === 'batch-dir-user')?.createdByDisplayName).toBe('目录发起人')
    expect(batches.find((b) => b.id === 'batch-unknown-user')?.createdByDisplayName).toBeNull()
  })

  it('enforces Richer settlement_periods and payment_reminder_settlements locks on recordReceipt while allowing receipt-file uploads, and filters variances by returnDisposition', async () => {
    const db = newDb()
    const { Pool: MemPool } = db.adapters.createPg()
    const pool = new MemPool() as unknown as Pool
    const storageDir = mkdtempSync(path.join(os.tmpdir(), 'pacta-lock-test-'))
    const store = new PactaStore(pool, { receiptFilesDir: storageDir })
    await store.init()

    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('grp-zx', 'groups', 'FG-000001', '{"集团名称":"正新集团","往来角色":["客户"]}'::jsonb),
        ('own-hw', 'entities', 'FE-000001', '{"全名":"恒伟实创（上海）有限公司","简称":"恒伟实创","主体用途":["我方主体"]}'::jsonb),
        ('cust-1', 'entities', 'FE-000003', '{"全名":"上海正新食品有限公司","简称":"上海正新","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-zx"]}'::jsonb),
        ('prod-16', 'products', 'FP-000001', '{"产品名称":"紫维艺起酥油","规格名称":"16 kg/箱","包装单位":"箱","每包装净含量":16,"计量单位":"kg","每包装净重":16,"净重单位":"kg"}'::jsonb)
    `)

    const saleContract = await createFolioContract(pool, {
      title: '锁账与退货口径测试合同',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-zx',
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 500, agreedUnit: '箱' }],
      effectiveDate: '2026-06-01',
      actorAuthUserId: 'admin-1',
    })

    const app = createPactaApp(store, {
      platformAuthMode: 'off',
      authOverride: {
        authUserId: 'admin-1',
        username: 'admin',
        displayName: '系统管理员',
        isPlatformAdmin: true,
      },
    })

    // Create two dispatched orders
    const createOne = async () => {
      const res = await request(app)
        .post('/api/orders')
        .send({
          businessType: 'sample',
          customerGroupId: 'grp-zx',
          customerEntityId: 'cust-1',
          orderDate: '2026-06-10',
          lines: [
            {
              productId: 'prod-16',
              orderedBoxQty: 100,
              allocations: [
                {
                  contractDirection: 'sale',
                  folioContractId: saleContract.id,
                  allocatedOrderedBoxQty: 100,
                  allocationMode: 'single',
                  splitSequence: 0,
                },
              ],
            },
          ],
        })
        .expect(201)
      return { batchId: res.body.dispatchBatchId as string, lineId: (res.body.lineIds as string[])[0]! }
    }

    const orderA = await createOne()
    const orderB = await createOne()

    // Order A: partial return with reusable -> should NOT appear in variances workspace
    await request(app)
      .post(`/api/fulfillment-lines/${orderA.lineId}/receipt`)
      .send({
        receivedBoxQty: 80,
        actualReceivedDate: '2026-06-12',
        varianceReason: '退回仓库待重发',
        varianceDisposition: 'keep_open',
        returnDisposition: 'reusable',
      })
      .expect(200)

    // Order B: partial return with damaged_loss -> SHOULD appear in variances workspace
    await request(app)
      .post(`/api/fulfillment-lines/${orderB.lineId}/receipt`)
      .send({
        receivedBoxQty: 90,
        actualReceivedDate: '2026-06-12',
        varianceReason: '外箱破损报废',
        varianceDisposition: 'keep_open',
        returnDisposition: 'damaged_loss',
      })
      .expect(200)

    const variancesRes = await request(app).get('/api/costs/variances').expect(200)
    const candidateLineIds = (variancesRes.body.candidates as Array<{ fulfillmentLineId: string }>).map(
      (c) => c.fulfillmentLineId,
    )
    expect(candidateLineIds).not.toContain(orderA.lineId)
    expect(candidateLineIds).toContain(orderB.lineId)

    // Simulate Richer financial tables with confirmed settlement_periods lock on orderA
    await pool.query(`
      CREATE TABLE IF NOT EXISTS executions (
        id text PRIMARY KEY,
        pacta_fulfillment_line_id text,
        purchase_contract_id text,
        sale_contract_id text,
        execution_date date,
        deleted_at timestamptz
      );
      CREATE TABLE IF NOT EXISTS settlement_periods (
        id text PRIMARY KEY,
        legal_contract_id text,
        period_start date,
        period_end date,
        status text
      );
      CREATE TABLE IF NOT EXISTS settlement_revisions (
        id text PRIMARY KEY,
        period_id text
      );
      CREATE TABLE IF NOT EXISTS settlement_lines (
        id text PRIMARY KEY,
        revision_id text,
        execution_id text
      );
      CREATE TABLE IF NOT EXISTS payment_reminder_settlements (
        reminder_key text PRIMARY KEY,
        direction text
      );
    `)
    await pool.query(
      `INSERT INTO executions (id, pacta_fulfillment_line_id, sale_contract_id, execution_date)
       VALUES ('exec-a', $1, 'lc-sale-1', '2026-06-10'),
              ('exec-b', $2, 'lc-sale-2', '2026-06-10')`,
      [orderA.lineId, orderB.lineId],
    )
    await pool.query(
      `INSERT INTO settlement_periods (id, legal_contract_id, period_start, period_end, status)
       VALUES ('sp-1', 'lc-sale-1', '2026-06-01', '2026-06-30', 'confirmed')`,
    )
    await pool.query(`INSERT INTO settlement_revisions (id, period_id) VALUES ('sr-1', 'sp-1')`)
    await pool.query(`INSERT INTO settlement_lines (id, revision_id, execution_id) VALUES ('sl-1', 'sr-1', 'exec-a')`)
    await pool.query(
      `INSERT INTO payment_reminder_settlements (reminder_key, direction) VALUES ('exec-rec:exec-b', 'receivable')`,
    )

    // Order A blocked by confirmed settlement_periods
    const lockResA = await request(app)
      .post(`/api/fulfillment-lines/${orderA.lineId}/receipt`)
      .send({ receivedBoxQty: 75, actualReceivedDate: '2026-06-13' })
      .expect(409)
    expect(lockResA.body.error).toContain('对账锁账')

    // Order B blocked by payment_reminder_settlements
    const lockResB = await request(app)
      .post(`/api/fulfillment-lines/${orderB.lineId}/receipt`)
      .send({ receivedBoxQty: 85, actualReceivedDate: '2026-06-13' })
      .expect(409)
    expect(lockResB.body.error).toContain('人工结清')

    // Receipt attachment upload MUST STILL SUCCEED on financially locked order A
    const pngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ])
    await request(app)
      .post(`/api/fulfillment-lines/${orderA.lineId}/receipt-files`)
      .set('content-type', 'image/png')
      .set('x-file-name', encodeURIComponent('locked-supplement.png'))
      .send(pngBytes)
      .expect(201)

    rmSync(storageDir, { recursive: true, force: true })
  })

  it('[Blocker 4 & 6] rejects impossible positive ratio splits with 400, strips all prices from hierarchy-preview, and enforces customer-group & actor RBAC on hierarchy/override/supply-links', async () => {
    const { pool, store, adminApp, saleOld, otherGroupSale, purchaseContract } = await createTestFixture()

    // Seed an explicit unit price onto saleOld so we prove hierarchy-preview strips it physically!
    await pool.query(
      `UPDATE folio.contract_products SET unit_price = 192.5, line_total_amount = 96250, tax_rate = 13 WHERE contract_id = $1`,
      [saleOld.id],
    )

    // Create two scoped users:
    // 1) dispatcher scoped ONLY to grp-zx (has pacta.fulfillment.write)
    // 2) readonly viewer scoped to grp-zx (NO pacta.fulfillment.write)
    await request(adminApp)
      .put('/api/admin/users/disp-zx')
      .send({
        username: 'disp_zx',
        displayName: '正新调度',
        role: 'dispatcher',
        customerGroupIds: ['grp-zx'],
      })
      .expect(200)
    await request(adminApp)
      .put('/api/admin/users/viewer-zx')
      .send({
        username: 'viewer_zx',
        displayName: '正新只读',
        role: 'dispatcher',
        customerGroupIds: ['grp-zx'],
      })
      .expect(200)
    await pool.query(
      `UPDATE pacta.user_profiles SET permission_overrides_json = $2::jsonb WHERE auth_user_id = $1`,
      ['viewer-zx', JSON.stringify({ allow: [], deny: ['pacta.fulfillment.write'] })],
    )

    const dispApp = createPactaApp(store, {
      authOverride: {
        authUserId: 'disp-zx',
        username: 'disp_zx',
        displayName: '正新调度',
        isPlatformAdmin: false,
      },
    })
    const viewerApp = createPactaApp(store, {
      authOverride: {
        authUserId: 'viewer-zx',
        username: 'viewer_zx',
        displayName: '正新只读',
        isPlatformAdmin: false,
      },
    })

    // [Blocker 4] 2 boxes split into 4 x 25% -> MUST return HTTP 400 (never 1, 1, 1, -1!)
    const badRatioRes = await request(dispApp)
      .post('/api/orders/preview-ratio-split')
      .send({
        totalQuantity: 2,
        step: 1,
        targets: [
          { key: 'a', ratioPercent: 25 },
          { key: 'b', ratioPercent: 25 },
          { key: 'c', ratioPercent: 25 },
          { key: 'd', ratioPercent: 25 },
        ],
      })
      .expect(400)
    expect(String(badRatioRes.body.error ?? badRatioRes.body.message ?? '')).toMatch(/不足|拆分/)

    // [Blocker 6A] Authorized hierarchy-preview returns 200 and contains ZERO price/amount/tax/currency keys!
    const previewRes = await request(dispApp)
      .get(`/api/contract-editor/contracts/new/hierarchy-preview?candidateParentId=${saleOld.id}&contractKind=sale`)
      .expect(200)
    expect(previewRes.body.preview.canAttach).toBe(true)
    const serializedPreview = JSON.stringify(previewRes.body)
    for (const forbidden of [
      '"unitPrice"',
      '"lineTotalAmount"',
      '"totalAmount"',
      '"taxRate"',
      '"taxBasis"',
      '"currency"',
      '"pricingMode"',
      '192.5',
      '96250',
      '96000',
    ]) {
      expect(serializedPreview).not.toContain(forbidden)
    }

    // [Blocker 6B] Cross-customer-group access to hierarchy-preview & override-impact MUST return 403!
    await request(dispApp)
      .get(`/api/contract-editor/contracts/${otherGroupSale.id}/hierarchy-preview`)
      .expect(403)
    await request(dispApp)
      .get(`/api/contract-editor/contracts/new/hierarchy-preview?candidateParentId=${otherGroupSale.id}&contractKind=sale`)
      .expect(403)
    await request(dispApp)
      .get(`/api/contract-editor/contracts/${otherGroupSale.id}/override-impact`)
      .expect(403)

    // [V2 Wave 1B] Manual supply-link write endpoints are retired (410 Gone); read-only GET remains scoped!
    await request(adminApp)
      .post('/api/supply-links')
      .send({
        purchaseContractId: purchaseContract.id,
        salesContractId: otherGroupSale.id,
        productId: 'prod-20',
        deliveryMode: 'direct_ship',
        costSourceMode: 'contract_tier',
        plannedQuantity: 50,
      })
      .expect(410)
    await request(adminApp)
      .patch('/api/supply-links/any-link-id')
      .send({ plannedQuantity: 80 })
      .expect(410)
    await request(adminApp)
      .delete('/api/supply-links/any-link-id')
      .expect(410)
    await request(dispApp)
      .post('/api/supply-links')
      .send({
        purchaseContractId: purchaseContract.id,
        salesContractId: saleOld.id,
        productId: 'prod-16',
        deliveryMode: 'direct_ship',
        costSourceMode: 'contract_tier',
        plannedQuantity: 20,
      })
      .expect(410)
    await request(viewerApp)
      .patch('/api/supply-links/any-link-id')
      .send({ plannedQuantity: 120 })
      .expect(410)
    await request(viewerApp)
      .delete('/api/supply-links/any-link-id')
      .expect(410)

    // Historical read-only GET /api/supply-links continues to work and enforces customer-group scope
    const listRes = await request(dispApp).get('/api/supply-links').expect(200)
    expect(Array.isArray(listRes.body.links)).toBe(true)

    // [V2 Redline Blocker 3B] Non-admin user with EMPTY customerGroupIds: [] MUST get empty scope (NEVER full global access!)
    await request(adminApp)
      .put('/api/admin/users/empty-scope-user')
      .send({
        username: 'empty_scope',
        displayName: '无集团受限账号',
        role: 'dispatcher',
        customerGroupIds: [],
      })
      .expect(200)
    await pool.query(
      `INSERT INTO folio.contract_supply_links (id, purchase_contract_id, sales_contract_id, product_id, delivery_mode, cost_source_mode, planned_quantity, status)
       VALUES ('sl-legacy-1', $1, $2, 'prod-16', 'direct_ship', 'contract_tier', 50, 'active'),
              ('sl-legacy-2', $1, $3, 'prod-20', 'direct_ship', 'contract_tier', 40, 'active')`,
      [purchaseContract.id, saleOld.id, otherGroupSale.id],
    )
    const emptyScopeApp = createPactaApp(store, {
      authOverride: {
        authUserId: 'empty-scope-user',
        username: 'empty_scope',
        displayName: '无集团受限账号',
        isPlatformAdmin: false,
      },
    })
    const emptyLinksRes = await request(emptyScopeApp).get('/api/supply-links').expect(200)
    expect(emptyLinksRes.body.links).toEqual([])
    const emptyMatrixPurchase = await request(emptyScopeApp)
      .get('/api/allocation-matrix?perspective=purchase')
      .expect(200)
    expect(emptyMatrixPurchase.body.rows).toEqual([])
    const emptyMatrixSales = await request(emptyScopeApp)
      .get('/api/allocation-matrix?perspective=sales')
      .expect(200)
    expect(emptyMatrixSales.body.rows).toEqual([])
    const emptyStockpile = await request(emptyScopeApp)
      .get('/api/stockpile-sources?productId=prod-16')
      .expect(200)
    expect(emptyStockpile.body.sources).toEqual([])

    // [V2 Redline Blocker 3A] Scoped grp-zx dispatcher viewing shared purchase allocation-matrix MUST NOT see grp-other's sale contract!
    const scopedMatrixRes = await request(dispApp)
      .get('/api/allocation-matrix?perspective=purchase')
      .expect(200)
    const serializedScopedMatrix = JSON.stringify(scopedMatrixRes.body)
    expect(serializedScopedMatrix).not.toContain(otherGroupSale.id)
    expect(serializedScopedMatrix).not.toContain(otherGroupSale.code)
    expect(serializedScopedMatrix).not.toContain('sl-legacy-2')
  })

  it('supports partial_receipt mode, Channel A freight damage claim deduction validation, and Channel B standalone carrier claim + PG-aligned enum validation', async () => {
    const { pool, store, adminApp } = await createTestFixture()

    await pool.query(`
      CREATE TABLE IF NOT EXISTS public.customer_groups (id text PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'active', created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS public.parties (id text PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'active', customer_group_id text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS public.party_roles (id text PRIMARY KEY, party_id text NOT NULL, role text NOT NULL, UNIQUE (party_id, role));
      CREATE TABLE IF NOT EXISTS public.own_entities (id text PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'active');
      CREATE TABLE IF NOT EXISTS public.trade_deals (id text PRIMARY KEY, code text NOT NULL UNIQUE, name text, trade_type text, customer_group_id text, owner_auth_user_id text NOT NULL, status text NOT NULL DEFAULT 'active', created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS public.legal_contracts (id text PRIMARY KEY, deal_id text, direction text NOT NULL, folio_contract_kind text, document_nature text, contract_structure text NOT NULL DEFAULT 'complete', own_entity_id text, party_id text, contract_number text NOT NULL, title text, currency text, signed_date date, effective_date date, expiry_date date, status text NOT NULL DEFAULT 'effective', current_revision int NOT NULL DEFAULT 1, owner_auth_user_id text NOT NULL DEFAULT 'system', folio_contract_id text, folio_code text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS public.other_cost_items (id text PRIMARY KEY, deal_id text, contract_id text, cost_type text NOT NULL, label text NOT NULL, currency text NOT NULL, period_start date, period_end date, expected_payment_date date, notes text NOT NULL DEFAULT '', created_by_auth_user_id text NOT NULL, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS public.other_cost_entries (id text PRIMARY KEY, cost_item_id text NOT NULL, entry_type text NOT NULL, amount numeric(18,2) NOT NULL, occurred_on date NOT NULL, notes text NOT NULL DEFAULT '', created_by_auth_user_id text NOT NULL, idempotency_key text NOT NULL, created_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS public.contract_amount_items (id text PRIMARY KEY, contract_id text NOT NULL, legal_event_id text, execution_id text, settlement_period_id text, amount_type text NOT NULL CHECK (amount_type IN ('compensation', 'penalty', 'price_difference', 'discount_refund', 'termination_compensation', 'rescission_compensation', 'other')), financial_effect text NOT NULL, amount numeric(18,2) NOT NULL CHECK (amount > 0), currency text NOT NULL, occurred_on date NOT NULL, expected_payment_date date, status text NOT NULL DEFAULT 'expected', reason text NOT NULL, notes text NOT NULL DEFAULT '', evidence_document_id text, created_by_auth_user_id text NOT NULL, created_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS public.executions (id text PRIMARY KEY, deal_id text, pacta_vehicle_group_id text, pacta_fulfillment_line_id text, quantity numeric(18,3), unit_weight_kg numeric(18,4), received_quantity numeric(18,3), variance_resolved_amount_item_id text);
      CREATE TABLE IF NOT EXISTS public.settlement_periods (id text PRIMARY KEY, deal_id text, status text NOT NULL DEFAULT 'open');
      CREATE TABLE IF NOT EXISTS public.richer_profiles (auth_user_id text PRIMARY KEY, display_name text NOT NULL);
      INSERT INTO public.parties (id, name, status) VALUES ('carrier-sf', '顺丰冷运有限公司', 'active') ON CONFLICT DO NOTHING;
      INSERT INTO public.own_entities (id, name) VALUES ('own-hw-richer', '恒伟实创（上海）') ON CONFLICT DO NOTHING;
    `)
    await ensureUnifiedBusinessCostSchema(pool)

    // Create order batch and confirm partial_receipt
    const purchaseContract = await createFolioContract(pool, {
      title: '采-部分签收测试',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['sup-1'],
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 200, agreedUnit: '箱' }],
      actorAuthUserId: 'admin-1',
    })
    const saleContract = await createFolioContract(pool, {
      title: '销-部分签收测试',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-zx',
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 200, agreedUnit: '箱' }],
      actorAuthUserId: 'admin-1',
    })

    const createOrderRes = await request(adminApp)
      .post('/api/orders')
      .send({
        customerGroupId: 'grp-zx',
        customerEntityId: 'cust-1',
        upstreamEntityId: 'sup-1',
        shipFromWarehouseId: 'wh-sh',
        shipFromWarehouseKind: 'xsy_port_warehouse',
        orderDate: '2026-07-01',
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
      .expect(201)
    const batchId = (createOrderRes.body.dispatchBatchId ?? createOrderRes.body.batch?.id) as string
    const lineId = (createOrderRes.body.lineIds?.[0] ?? createOrderRes.body.batch?.lines?.[0]?.id) as string

    await request(adminApp)
      .post(`/api/dispatches/${batchId}/assign`)
      .send({
        pickupDate: '2026-07-02',
        vehicles: [{ vehicleNumber: '沪D99001', lineUpdates: [{ fulfillmentLineId: lineId, pickupBoxQty: 100 }] }],
      })
      .expect(200)

    const receiptRes = await request(adminApp)
      .post(`/api/fulfillment-lines/${lineId}/receipt`)
      .send({
        receivedBoxQty: 80,
        actualReceivedDate: '2026-07-03',
        varianceReason: '途中短少破损 20 箱',
        varianceDisposition: 'keep_open',
        receiptMode: 'partial_receipt',
      })
      .expect(200)
    expect(receiptRes.body.result.receiptStatus).toBe('partial_receipt')
    expect(receiptRes.body.batch.lines[0].receiptStatus).toBe('partial_receipt')
    expect(receiptRes.body.batch.lines[0].returnDisposition).toBe('damaged_loss')

    // Channel A: Create company-borne freight expense (3000.00 CNY) linked to this order, then apply claim deduction
    const expRes = await request(adminApp)
      .post('/api/costs/expenses')
      .send({
        costType: 'freight',
        label: '冷链专车运费',
        allocationScope: 'order_allocated',
        allocationBasis: 'auto_tonnage',
        borneBy: 'company',
        currency: 'CNY',
        entryType: 'actual',
        grossAmount: '3000.00',
        occurredOn: '2026-07-03',
        payeePartyId: 'carrier-sf',
        ownEntityId: 'own-hw-richer',
        orderAllocations: [{ dispatchBatchId: batchId, fulfillmentLineId: lineId }],
      })
      .expect(201)
    const costItemId = expRes.body.item.id as string
    expect(expRes.body.item.effectiveAmount).toBe('3000.00')

    // Exceeding net payable (> 3000) MUST fail with 400
    const overDeductRes = await request(adminApp)
      .post(`/api/costs/expenses/${costItemId}/claim-deduction`)
      .send({
        deductionAmount: '3500.00',
        occurredOn: '2026-07-04',
        reason: '超额扣减测试',
      })
      .expect(400)
    expect(overDeductRes.body.error).toContain('不能超过')

    // Valid deduction (1200.00) succeeds -> net payable drops to 1800.00, claimDeductionAmount = 1200.00
    const deductRes = await request(adminApp)
      .post(`/api/costs/expenses/${costItemId}/claim-deduction`)
      .send({
        deductionAmount: '1200.00',
        occurredOn: '2026-07-04',
        reason: '途中短少20箱运费扣减',
        fulfillmentLineId: lineId,
      })
      .expect(200)
    expect(deductRes.body.item.effectiveAmount).toBe('1800.00')
    expect(deductRes.body.item.claimDeductionAmount).toBe('1200.00')
    expect(deductRes.body.item.orderAllocations[0].allocatedAmount).toBe('1800.00')

    // Channel B: Reject legacy invalid enum 'liquidated_damages' (400), accept PG-aligned 'penalty' & independent carrier claim
    await request(adminApp)
      .post('/api/costs/variances')
      .send({
        claimTargetKind: 'carrier',
        partyId: 'carrier-sf',
        ownEntityId: 'own-hw-richer',
        fulfillmentLineId: lineId,
        amountType: 'liquidated_damages',
        financialEffect: 'increase_receivable',
        amount: '800.00',
        currency: 'CNY',
        occurredOn: '2026-07-04',
        reason: '旧枚举应被拒绝',
      })
      .expect(400)

    const carrierClaimRes = await request(adminApp)
      .post('/api/costs/variances')
      .send({
        claimTargetKind: 'carrier',
        partyId: 'carrier-sf',
        ownEntityId: 'own-hw-richer',
        fulfillmentLineId: lineId,
        amountType: 'penalty',
        financialEffect: 'increase_receivable',
        amount: '800.00',
        currency: 'CNY',
        occurredOn: '2026-07-04',
        expectedPaymentDate: '2026-07-20',
        status: 'confirmed',
        reason: '运费抵扣后余款向顺丰冷运独立索赔',
      })
      .expect(201)
    expect(carrierClaimRes.body.item.claimTargetKind).toBe('carrier')
    expect(carrierClaimRes.body.item.contractId).toBeNull()
    expect(carrierClaimRes.body.item.partyId).toBe('carrier-sf')
    expect(carrierClaimRes.body.item.partyName).toBe('顺丰冷运有限公司')
    expect(carrierClaimRes.body.item.amountType).toBe('penalty')
    expect(carrierClaimRes.body.item.amount).toBe('800.00')

    // Verify variances workspace exposes candidate with linked freight & marks resolved via fulfillment_line_id
    const wsRes = await request(adminApp).get('/api/costs/variances').expect(200)
    const cand = wsRes.body.candidates.find((c: { fulfillmentLineId: string }) => c.fulfillmentLineId === lineId)
    expect(cand).toBeTruthy()
    expect(cand.receiptStatus).toBe('partial_receipt')
    expect(cand.resolvedAmountItemId).toBe(carrierClaimRes.body.item.id)
    expect(cand.linkedFreightExpenses).toHaveLength(1)
    expect(cand.linkedFreightExpenses[0].effectiveAmount).toBe('1800.00')
    expect(store).toBeTruthy()
  })

  it('[P0 #1/#2/#3/#4/#8] enforces write RBAC, cross-group IDOR, finance locks, carrier direction & currency validation, non-clobber of variance_resolved_amount_item_id, freight-only/line-scoped deductions, and evidenceDocumentId persistence', async () => {
    const { pool, store, adminApp } = await createTestFixture()

    await pool.query(`
      CREATE TABLE IF NOT EXISTS public.customer_groups (id text PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'active', created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS public.parties (id text PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'active', customer_group_id text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS public.party_roles (id text PRIMARY KEY, party_id text NOT NULL, role text NOT NULL, UNIQUE (party_id, role));
      CREATE TABLE IF NOT EXISTS public.own_entities (id text PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'active');
      CREATE TABLE IF NOT EXISTS public.trade_deals (id text PRIMARY KEY, code text NOT NULL UNIQUE, name text, trade_type text, customer_group_id text, owner_auth_user_id text NOT NULL, status text NOT NULL DEFAULT 'active', created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS public.legal_contracts (id text PRIMARY KEY, deal_id text, direction text NOT NULL, folio_contract_kind text, document_nature text, contract_structure text NOT NULL DEFAULT 'complete', own_entity_id text, party_id text, contract_number text NOT NULL, title text, currency text, signed_date date, effective_date date, expiry_date date, status text NOT NULL DEFAULT 'effective', current_revision int NOT NULL DEFAULT 1, owner_auth_user_id text NOT NULL DEFAULT 'system', folio_contract_id text, folio_code text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS public.other_cost_items (id text PRIMARY KEY, deal_id text, contract_id text, cost_type text NOT NULL, label text NOT NULL, currency text NOT NULL, period_start date, period_end date, expected_payment_date date, notes text NOT NULL DEFAULT '', created_by_auth_user_id text NOT NULL, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS public.other_cost_entries (id text PRIMARY KEY, cost_item_id text NOT NULL, entry_type text NOT NULL, amount numeric(18,2) NOT NULL, occurred_on date NOT NULL, notes text NOT NULL DEFAULT '', created_by_auth_user_id text NOT NULL, idempotency_key text NOT NULL, created_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS public.contract_amount_items (id text PRIMARY KEY, contract_id text NOT NULL, legal_event_id text, execution_id text, settlement_period_id text, amount_type text NOT NULL CHECK (amount_type IN ('compensation', 'penalty', 'price_difference', 'discount_refund', 'termination_compensation', 'rescission_compensation', 'other')), financial_effect text NOT NULL, amount numeric(18,2) NOT NULL CHECK (amount > 0), currency text NOT NULL, occurred_on date NOT NULL, expected_payment_date date, status text NOT NULL DEFAULT 'expected', reason text NOT NULL, notes text NOT NULL DEFAULT '', evidence_document_id text, created_by_auth_user_id text NOT NULL, created_at timestamptz DEFAULT now());
      CREATE TABLE IF NOT EXISTS public.executions (id text PRIMARY KEY, deal_id text, purchase_contract_id text, sale_contract_id text, pacta_vehicle_group_id text, pacta_fulfillment_line_id text, execution_date date DEFAULT '2026-07-03', quantity numeric(18,3), unit_weight_kg numeric(18,4), received_quantity numeric(18,3), variance_resolved_amount_item_id text);
      CREATE TABLE IF NOT EXISTS public.settlement_periods (id text PRIMARY KEY, deal_id text, legal_contract_id text, direction text, period_start date, period_end date, status text NOT NULL DEFAULT 'open');
      CREATE TABLE IF NOT EXISTS public.settlement_revisions (id text PRIMARY KEY, period_id text NOT NULL, revision_number int NOT NULL DEFAULT 1, status text NOT NULL DEFAULT 'confirmed');
      CREATE TABLE IF NOT EXISTS public.settlement_lines (id text PRIMARY KEY, revision_id text NOT NULL, execution_id text NOT NULL, estimated_amount numeric(18,2) DEFAULT 0, confirmed_amount numeric(18,2) DEFAULT 0, adjustment_amount numeric(18,2) DEFAULT 0);
      CREATE TABLE IF NOT EXISTS public.documents (id text PRIMARY KEY, file_name text NOT NULL);
      CREATE TABLE IF NOT EXISTS public.richer_profiles (auth_user_id text PRIMARY KEY, display_name text NOT NULL);
      INSERT INTO public.parties (id, name, status) VALUES ('carrier-sf', '顺丰冷运有限公司', 'active') ON CONFLICT DO NOTHING;
      INSERT INTO public.own_entities (id, name) VALUES ('own-hw-richer', '恒伟实创（上海）') ON CONFLICT DO NOTHING;
      INSERT INTO public.documents (id, file_name) VALUES ('doc-claim-proof-1', '顺丰货损定损单.pdf'), ('doc-claim-proof-2', '顺丰赔付回执.pdf') ON CONFLICT DO NOTHING;
    `)
    await ensureUnifiedBusinessCostSchema(pool)

    const purchaseContract = await createFolioContract(pool, {
      title: '采-P0红线回归',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['sup-1'],
      customerGroupId: 'grp-zx',
      productIds: ['prod-16', 'prod-20'],
      productQuotas: [
        { productId: 'prod-16', agreedQuantity: 200, agreedUnit: '箱' },
        { productId: 'prod-20', agreedQuantity: 200, agreedUnit: '箱' },
      ],
      actorAuthUserId: 'admin-1',
    })
    const saleContract = await createFolioContract(pool, {
      title: '销-P0红线回归',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-zx',
      productIds: ['prod-16', 'prod-20'],
      productQuotas: [
        { productId: 'prod-16', agreedQuantity: 200, agreedUnit: '箱' },
        { productId: 'prod-20', agreedQuantity: 200, agreedUnit: '箱' },
      ],
      actorAuthUserId: 'admin-1',
    })

    // Create a 2-line batch (Line A: prod-16, Line B: prod-20) to verify cross-line isolation
    const batchRes = await request(adminApp)
      .post('/api/orders')
      .send({
        customerGroupId: 'grp-zx',
        customerEntityId: 'cust-1',
        upstreamEntityId: 'sup-1',
        shipFromWarehouseId: 'wh-sh',
        shipFromWarehouseKind: 'xsy_port_warehouse',
        orderDate: '2026-07-01',
        lines: [
          {
            productId: 'prod-16',
            orderedBoxQty: 100,
            allocations: [
              { contractDirection: 'purchase', folioContractId: purchaseContract.id, allocatedOrderedBoxQty: 100 },
              { contractDirection: 'sale', folioContractId: saleContract.id, allocatedOrderedBoxQty: 100 },
            ],
          },
          {
            productId: 'prod-20',
            orderedBoxQty: 100,
            allocations: [
              { contractDirection: 'purchase', folioContractId: purchaseContract.id, allocatedOrderedBoxQty: 100 },
              { contractDirection: 'sale', folioContractId: saleContract.id, allocatedOrderedBoxQty: 100 },
            ],
          },
        ],
      })
      .expect(201)
    const batchId = batchRes.body.dispatchBatchId as string
    const lineA = batchRes.body.lineIds[0] as string
    const lineB = batchRes.body.lineIds[1] as string

    await request(adminApp)
      .post(`/api/dispatches/${batchId}/assign`)
      .send({
        pickupDate: '2026-07-02',
        vehicles: [
          {
            vehicleNumber: '沪F88001',
            lineUpdates: [
              { fulfillmentLineId: lineA, pickupBoxQty: 100 },
              { fulfillmentLineId: lineB, pickupBoxQty: 100 },
            ],
          },
        ],
      })
      .expect(200)
    await request(adminApp)
      .post(`/api/fulfillment-lines/${lineA}/receipt`)
      .send({ receivedBoxQty: 80, actualReceivedDate: '2026-07-03', varianceReason: 'A行途损20箱', receiptMode: 'partial_receipt' })
      .expect(200)
    await request(adminApp)
      .post(`/api/fulfillment-lines/${lineB}/receipt`)
      .send({ receivedBoxQty: 100, actualReceivedDate: '2026-07-03' })
      .expect(200)

    // P0 #1: Read-only (no pacta.contracts.write) & cross-group IDOR users MUST be rejected with 403 BEFORE writing
    const readOnlyApp = createPactaApp(store, {
      platformAuthMode: 'off',
      authOverride: {
        authUserId: 'ro-user-1',
        username: 'ro_user',
        displayName: '只读观察员',
        isPlatformAdmin: false,
        role: 'dispatcher',
        customerGroupIds: ['grp-zx'],
        permissionKeys: ['pacta.fulfillment.read', 'pacta.contracts.read'],
      },
    })
    const otherGroupApp = createPactaApp(store, {
      platformAuthMode: 'off',
      authOverride: {
        authUserId: 'other-grp-user',
        username: 'other_grp',
        displayName: '他组调度',
        isPlatformAdmin: false,
        role: 'dispatcher',
        customerGroupIds: ['grp-other'],
      },
    })

    await request(readOnlyApp)
      .post('/api/costs/variances')
      .send({
        claimTargetKind: 'carrier',
        partyId: 'carrier-sf',
        ownEntityId: 'own-hw-richer',
        fulfillmentLineId: lineA,
        amountType: 'compensation',
        financialEffect: 'increase_receivable',
        amount: '500.00',
        currency: 'CNY',
        occurredOn: '2026-07-04',
        reason: '无权写入拦截测试',
      })
      .expect(403)

    await request(otherGroupApp)
      .post('/api/costs/variances')
      .send({
        claimTargetKind: 'carrier',
        partyId: 'carrier-sf',
        ownEntityId: 'own-hw-richer',
        fulfillmentLineId: lineA,
        amountType: 'compensation',
        financialEffect: 'increase_receivable',
        amount: '500.00',
        currency: 'CNY',
        occurredOn: '2026-07-04',
        reason: '跨集团 IDOR 拦截测试',
      })
      .expect(403)

    // P0 #1: Carrier claim reverse payable direction -> 400; invalid currency -> 400 (NEVER silent CNY)
    await request(adminApp)
      .post('/api/costs/variances')
      .send({
        claimTargetKind: 'carrier',
        partyId: 'carrier-sf',
        ownEntityId: 'own-hw-richer',
        fulfillmentLineId: lineA,
        amountType: 'compensation',
        financialEffect: 'increase_payable',
        amount: '500.00',
        currency: 'CNY',
        occurredOn: '2026-07-04',
        reason: '承运商反向应付应被拒绝',
      })
      .expect(400)

    await request(adminApp)
      .post('/api/costs/variances')
      .send({
        claimTargetKind: 'carrier',
        partyId: 'carrier-sf',
        ownEntityId: 'own-hw-richer',
        fulfillmentLineId: lineA,
        amountType: 'compensation',
        financialEffect: 'increase_receivable',
        amount: '500.00',
        currency: 'BTC',
        occurredOn: '2026-07-04',
        reason: '无效币种不得静默转CNY',
      })
      .expect(400)

    // Final #1: Blank / whitespace / omitted currency on standalone carrier claim -> 400 (NEVER silent CNY!)
    for (const badCurrency of ['', '   ', undefined]) {
      await request(adminApp)
        .post('/api/costs/variances')
        .send({
          claimTargetKind: 'carrier',
          partyId: 'carrier-sf',
          ownEntityId: 'own-hw-richer',
          fulfillmentLineId: lineA,
          amountType: 'compensation',
          financialEffect: 'increase_receivable',
          amount: '500.00',
          ...(badCurrency !== undefined ? { currency: badCurrency } : {}),
          occurredOn: '2026-07-04',
          reason: '空白币种不得静默转CNY',
        })
        .expect(400)
    }

    // Verify ZERO junk rows were written by the rejected requests above
    const countAfterRejects = Number((await pool.query('SELECT count(*)::int AS c FROM contract_amount_items')).rows[0].c)
    expect(countAfterRejects).toBe(0)

    // P0 #2 & #8: Seed execution with existing sale decrease_receivable link; adding standalone carrier claim
    // MUST preserve original variance_resolved_amount_item_id AND persist evidenceDocumentId!
    await pool.query(
      `INSERT INTO public.executions (id, pacta_fulfillment_line_id, execution_date, quantity, variance_resolved_amount_item_id)
       VALUES ('exec-line-a', $1, '2026-07-03', 80, 'orig-sale-dec-item-1')`,
      [lineA],
    )
    const claimCreateRes = await request(adminApp)
      .post('/api/costs/variances')
      .send({
        claimTargetKind: 'carrier',
        partyId: 'carrier-sf',
        ownEntityId: 'own-hw-richer',
        fulfillmentLineId: lineA,
        executionId: 'exec-line-a',
        amountType: 'compensation',
        financialEffect: 'increase_receivable',
        amount: '900.00',
        currency: 'CNY',
        occurredOn: '2026-07-04',
        status: 'expected',
        reason: 'A行货损承运商独立索赔',
        evidenceDocumentId: 'doc-claim-proof-1',
      })
      .expect(201)
    expect(claimCreateRes.body.item.evidenceDocumentId).toBe('doc-claim-proof-1')

    // Original variance_resolved_amount_item_id MUST stay untouched!
    const execRowAfterClaim = (
      await pool.query('SELECT variance_resolved_amount_item_id FROM public.executions WHERE id = $1', ['exec-line-a'])
    ).rows[0]
    expect(execRowAfterClaim.variance_resolved_amount_item_id).toBe('orig-sale-dec-item-1')

    // P0 #1 & #8: PATCH status blocks read-only & cross-group IDOR (403), allows authorized update of status + evidenceDocumentId
    const claimId = claimCreateRes.body.item.id as string
    await request(readOnlyApp).patch(`/api/costs/variances/${claimId}/status`).send({ status: 'confirmed' }).expect(403)
    await request(otherGroupApp).patch(`/api/costs/variances/${claimId}/status`).send({ status: 'confirmed' }).expect(403)
    const patchedRes = await request(adminApp)
      .patch(`/api/costs/variances/${claimId}/status`)
      .send({ status: 'confirmed', evidenceDocumentId: 'doc-claim-proof-2' })
      .expect(200)
    expect(patchedRes.body.item.status).toBe('confirmed')
    expect(patchedRes.body.item.evidenceDocumentId).toBe('doc-claim-proof-2')

    // P0 #4: Create non-freight warehousing expense on Line A, freight expense ONLY on Line B, and shared freight (1500/1500) on A+B
    const whExpRes = await request(adminApp)
      .post('/api/costs/expenses')
      .send({
        costType: 'warehousing',
        label: 'A行冷库仓储费',
        allocationScope: 'order_allocated',
        allocationBasis: 'auto_tonnage',
        borneBy: 'company',
        currency: 'CNY',
        entryType: 'actual',
        grossAmount: '1000.00',
        occurredOn: '2026-07-03',
        payeePartyId: 'carrier-sf',
        ownEntityId: 'own-hw-richer',
        orderAllocations: [{ dispatchBatchId: batchId, fulfillmentLineId: lineA }],
      })
      .expect(201)
    const whExpId = whExpRes.body.item.id as string

    const freightBRes = await request(adminApp)
      .post('/api/costs/expenses')
      .send({
        costType: 'freight',
        label: 'B行专车运费',
        allocationScope: 'order_allocated',
        allocationBasis: 'auto_tonnage',
        borneBy: 'company',
        currency: 'CNY',
        entryType: 'actual',
        grossAmount: '2000.00',
        occurredOn: '2026-07-03',
        payeePartyId: 'carrier-sf',
        ownEntityId: 'own-hw-richer',
        orderAllocations: [{ dispatchBatchId: batchId, fulfillmentLineId: lineB }],
      })
      .expect(201)
    const freightBId = freightBRes.body.item.id as string

    const sharedFreightRes = await request(adminApp)
      .post('/api/costs/expenses')
      .send({
        costType: 'freight',
        label: 'A+B合车运费',
        allocationScope: 'order_allocated',
        allocationBasis: 'manual_override',
        borneBy: 'company',
        currency: 'CNY',
        entryType: 'actual',
        grossAmount: '3000.00',
        occurredOn: '2026-07-03',
        payeePartyId: 'carrier-sf',
        ownEntityId: 'own-hw-richer',
        orderAllocations: [
          { dispatchBatchId: batchId, fulfillmentLineId: lineA, manualAllocatedAmount: '1500.00' },
          { dispatchBatchId: batchId, fulfillmentLineId: lineB, manualAllocatedAmount: '1500.00' },
        ],
      })
      .expect(201)
    const sharedFreightId = sharedFreightRes.body.item.id as string

    // Line A's linkedFreightExpenses MUST exclude warehousing (whExpId) AND exclude Line B's freight (freightBId)!
    const wsAfter = await request(adminApp).get('/api/costs/variances').expect(200)
    const candA = wsAfter.body.candidates.find((c: { fulfillmentLineId: string }) => c.fulfillmentLineId === lineA)
    expect(candA.linkedFreightExpenses.map((e: { costItemId: string }) => e.costItemId)).toEqual([sharedFreightId])

    // Deducting non-freight warehousing expense -> 400
    await request(adminApp)
      .post(`/api/costs/expenses/${whExpId}/claim-deduction`)
      .send({ deductionAmount: '200.00', occurredOn: '2026-07-04', reason: '非运费拦截', fulfillmentLineId: lineA })
      .expect(400)

    // Cross-line deduction (Line A trying to deduct Line B's freight) -> 400
    await request(adminApp)
      .post(`/api/costs/expenses/${freightBId}/claim-deduction`)
      .send({ deductionAmount: '200.00', occurredOn: '2026-07-04', reason: '跨行拦截', fulfillmentLineId: lineA })
      .expect(400)

    // Final #2: Omitting fulfillmentLineId on multi-line allocated freight (1500 + 1500) -> 400, both lines stay strictly 1500.00!
    await request(adminApp)
      .post(`/api/costs/expenses/${sharedFreightId}/claim-deduction`)
      .send({ deductionAmount: '2000.00', occurredOn: '2026-07-04', reason: '漏传行号不得跨行分摊成各剩500' })
      .expect(400)
    const expAfterOmitLine = await request(adminApp).get(`/api/costs/expenses/${sharedFreightId}`).expect(200)
    expect(expAfterOmitLine.body.item.effectiveAmount).toBe('3000.00')
    expect(
      expAfterOmitLine.body.item.orderAllocations.find((a: { fulfillmentLineId: string }) => a.fulfillmentLineId === lineA)
        .allocatedAmount,
    ).toBe('1500.00')
    expect(
      expAfterOmitLine.body.item.orderAllocations.find((a: { fulfillmentLineId: string }) => a.fulfillmentLineId === lineB)
        .allocatedAmount,
    ).toBe('1500.00')

    // Exceeding Line A's 1500 share (trying 2000 on 3000 shared freight) -> 400 (NEVER spill onto Line B!)
    await request(adminApp)
      .post(`/api/costs/expenses/${sharedFreightId}/claim-deduction`)
      .send({ deductionAmount: '2000.00', occurredOn: '2026-07-04', reason: '超出行分摊拦截', fulfillmentLineId: lineA })
      .expect(400)

    // Valid deduction 1000 on Line A -> Line A drops 1500->500, Line B stays strictly 1500.00!
    const okDeduct = await request(adminApp)
      .post(`/api/costs/expenses/${sharedFreightId}/claim-deduction`)
      .send({ deductionAmount: '1000.00', occurredOn: '2026-07-04', reason: 'A行货损合理扣减', fulfillmentLineId: lineA })
      .expect(200)
    const allocA = okDeduct.body.item.orderAllocations.find((a: { fulfillmentLineId: string }) => a.fulfillmentLineId === lineA)
    const allocB = okDeduct.body.item.orderAllocations.find((a: { fulfillmentLineId: string }) => a.fulfillmentLineId === lineB)
    expect(allocA.allocatedAmount).toBe('500.00')
    expect(allocB.allocatedAmount).toBe('1500.00')

    // P0 #1 & #3: Lock exec-line-a via confirmed settlement_period/settlement_line -> BOTH claim-deduction AND create/update variance MUST return 409!
    await pool.query(`
      INSERT INTO public.settlement_periods (id, status) VALUES ('sp-lock-1', 'confirmed');
      INSERT INTO public.settlement_revisions (id, period_id, revision_number, status) VALUES ('sr-lock-1', 'sp-lock-1', 1, 'confirmed');
      INSERT INTO public.settlement_lines (id, revision_id, execution_id, confirmed_amount) VALUES ('sl-lock-1', 'sr-lock-1', 'exec-line-a', 12000.00);
    `)
    await request(adminApp)
      .post(`/api/costs/expenses/${sharedFreightId}/claim-deduction`)
      .send({ deductionAmount: '100.00', occurredOn: '2026-07-05', reason: '已结算执行扣减应409', fulfillmentLineId: lineA })
      .expect(409)
    // Verify sharedFreight effectiveAmount remained strictly 2000.00 (no AP/margin divergence!)
    const expAfterLock = await request(adminApp).get(`/api/costs/expenses/${sharedFreightId}`).expect(200)
    expect(expAfterLock.body.item.effectiveAmount).toBe('2000.00')

    await request(adminApp)
      .post('/api/costs/variances')
      .send({
        claimTargetKind: 'carrier',
        partyId: 'carrier-sf',
        ownEntityId: 'own-hw-richer',
        fulfillmentLineId: lineA,
        executionId: 'exec-line-a',
        amountType: 'compensation',
        financialEffect: 'increase_receivable',
        amount: '100.00',
        currency: 'CNY',
        occurredOn: '2026-07-05',
        reason: '已锁账执行新增索赔应409',
      })
      .expect(409)
    await request(adminApp)
      .patch(`/api/costs/variances/${claimId}/status`)
      .send({ status: 'received' })
      .expect(409)
  })
})
