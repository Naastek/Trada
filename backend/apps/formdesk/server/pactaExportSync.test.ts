import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
import { getContractFulfillmentProgress } from '@trada/core-db/pacta-fulfillment'
import { listRicherFulfillmentFeed, upsertFolioContractFromRicher } from '@trada/core-db/richer-finance'
import { listStokaCustomerOrdersProjection } from '@trada/core-db/stoka-projection'
import type { DraftFormValues } from '../shared/types'
import { listCoreShipFromWarehouses, fetchCoreFolioCatalog } from './coreFolioReader'
import type { Repository } from './repository'
import {
  adminUsername,
  initialPasswordFor,
  registerCreateAppTestFixture,
} from '../tests/fixtures/createAppTestFixture'

let repository: Repository
const { createTestApp, setFormDeskAuthUserId } = registerCreateAppTestFixture({
  onSetup: (state) => {
    repository = state.repository
  },
  currentRepository: () => repository,
})

function createCoreTestPool() {
  const db = newDb()
  const { Pool } = db.adapters.createPg()
  return new Pool()
}

async function seedCoreMasterData(pool: ReturnType<typeof createCoreTestPool>) {
  await ensureCoreSchema(pool)
  await pool.query(`
    INSERT INTO folio.records (id, kind, code, fields) VALUES
      ('grp-zx', 'groups', 'FG-000001', '{"集团名称":"正新集团","往来角色":["客户"]}'::jsonb),
      ('grp-xsy', 'groups', 'FG-000002', '{"集团名称":"星双耀"}'::jsonb),
      ('grp-sup', 'groups', 'FG-000003', '{"集团名称":"南侨集团","往来角色":["供应商"]}'::jsonb),
      ('own-hw', 'entities', 'FE-000001', '{"全名":"恒伟实创（上海）食品科技有限公司","简称":"恒伟实创","主体用途":["我方主体"]}'::jsonb),
      ('sup-1', 'entities', 'FE-000002', '{"全名":"南侨食品","简称":"南侨","主体用途":["往来主体"],"往来角色":["供应商"]}'::jsonb),
      ('cust-1', 'entities', 'FE-000003', '{"全名":"上海正新食品有限公司","简称":"上海正新","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-zx"]}'::jsonb),
      ('prod-16', 'products', 'FP-000001', '{"产品名称":"紫维艺起酥油","产品全名":"紫维艺起酥油 16KG/箱","规格名称":"16 kg/箱","包装单位":"箱","每包装净含量":16,"计量单位":"kg","每包装净重":16,"净重单位":"kg"}'::jsonb),
      ('wh-xsy-sh', 'locations', 'FL-000001', '{"仓库名称":"星双耀上海大仓","所在地区":"上海","所属集团":["grp-xsy"]}'::jsonb),
      ('wh-factory-nj', 'locations', 'FL-000002', '{"仓库名称":"南侨嘉定工厂","所在地区":"上海嘉定","所属集团":["grp-sup"]}'::jsonb),
      ('wh-cust-dc', 'locations', 'FL-000003', '{"仓库名称":"正新昆山DC仓","所在地区":"江苏昆山","所属集团":["grp-zx"]}'::jsonb)
  `)
}

function buildCoreAlignedDraft(overrides: Partial<DraftFormValues> = {}): DraftFormValues {
  return {
    dispatchSessionId: 'session-order-001',
    serviceCompanyId: 'own-hw',
    pickupServiceCompanyId: 'own-hw',
    deliveryServiceCompanyId: 'own-hw',
    customerId: 'cust-1',
    productId: 'prod-16',
    upstreamCompanyName: '南侨食品',
    pickupWarehouseName: '星双耀上海大仓',
    originName: '上海',
    destinationName: '昆山',
    receiverWarehouseId: 'wh-cust-dc',
    receiverWarehouseName: '正新昆山DC仓',
    receiverName: '张师傅',
    receiverPhone: '13900000001',
    receiverAddress: '昆山市陆家镇物流园',
    vehicleNumber: '沪A11111',
    vehicleType: '冷藏车',
    driverName: '赵一',
    driverPhone: '13800000001',
    driverIdCard: '310101199001010001',
    pickupDate: '2026-05-18',
    shippingDate: '2026-05-18',
    arrivalDate: '2026-05-19',
    fillDate: '2026-05-18',
    pickupTonnage: '1.6吨',
    deliveryTonnage: '1.6吨',
    pickupQuantity: '100箱',
    deliveryQuantity: '100箱',
    shipmentQuantity: '100箱',
    batch: '20260501 100箱',
    upstreamContractNumber: '',
    downstreamContractNumber: 'XS-2026-001',
    customerReceivingTime: '上午 09:00',
    pickupNotes: '',
    deliveryNotes: '',
    lineItems: [
      {
        vehicleKey: 'veh-1',
        productId: 'prod-16',
        vehicleNumber: '沪A11111',
        vehicleType: '冷藏车',
        driverName: '赵一',
        driverPhone: '13800000001',
        driverIdCard: '310101199001010001',
        pickupTonnage: '1.6吨',
        deliveryTonnage: '1.6吨',
        pickupQuantity: '100箱',
        deliveryQuantity: '100箱',
        shipmentQuantity: '100箱',
        batch: '20260501 100箱',
        pickupNotes: '',
        deliveryNotes: '',
        receiverWarehouseId: 'wh-cust-dc',
        destinationName: '昆山',
        receiverWarehouseName: '正新昆山DC仓',
        receiverName: '张师傅',
        receiverPhone: '13900000001',
        receiverAddress: '昆山市陆家镇物流园',
      },
      {
        vehicleKey: 'veh-2',
        productId: 'prod-16',
        vehicleNumber: '沪B22222',
        vehicleType: '9.6米厢车',
        driverName: '钱二',
        driverPhone: '13800000002',
        driverIdCard: '310101199001010002',
        pickupTonnage: '3.2吨',
        deliveryTonnage: '3.2吨',
        pickupQuantity: '200箱',
        deliveryQuantity: '200箱',
        shipmentQuantity: '200箱',
        batch: '20260502 200箱',
        pickupNotes: '',
        deliveryNotes: '',
        receiverWarehouseId: 'wh-cust-dc',
        destinationName: '昆山',
        receiverWarehouseName: '正新昆山DC仓',
        receiverName: '张师傅',
        receiverPhone: '13900000001',
        receiverAddress: '昆山市陆家镇物流园',
      },
    ],
    ...overrides,
  }
}

describe('FormDesk -> Pacta idempotent export sync and ship-from warehouse isolation', () => {
  it('isolates shipFromWarehouses from customer warehouses in bootstrap and core catalog reader', async () => {
    const corePool = createCoreTestPool()
    await seedCoreMasterData(corePool)
    repository.upsertWarehouseCustomerLink('wh-cust-dc', 'cust-1')

    const catalog = await fetchCoreFolioCatalog(corePool, repository)
    const shipFromList = listCoreShipFromWarehouses(catalog, repository)

    expect(shipFromList.map((w) => ({ id: w.id, warehouseKind: w.warehouseKind }))).toEqual([
      { id: 'wh-xsy-sh', warehouseKind: 'xsy_port_warehouse' },
      { id: 'wh-factory-nj', warehouseKind: 'supplier_factory' },
    ])
    expect(shipFromList.some((w) => w.id === 'wh-cust-dc')).toBe(false)

    const app = await createTestApp(repository, {
      corePool,
      renderPdf: vi.fn(async () => Buffer.from('%PDF-1.4 mock')),
      sessionCookieName: 'test_session',
    })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({
      username: adminUsername,
      password: initialPasswordFor(adminUsername),
    })

    const bootstrapRes = await agent.get('/api/bootstrap')
    expect(bootstrapRes.status).toBe(200)
    expect(bootstrapRes.body.shipFromWarehouses).toEqual([
      expect.objectContaining({ id: 'wh-xsy-sh', warehouseKind: 'xsy_port_warehouse' }),
      expect.objectContaining({ id: 'wh-factory-nj', warehouseKind: 'supplier_factory' }),
    ])
  })

  it('merges pickup + multi-vehicle delivery PDFs and updates in place on edit re-export without double deduction', async () => {
    const corePool = createCoreTestPool()
    await seedCoreMasterData(corePool)
    setFormDeskAuthUserId(adminUsername, 'auth-user-1')

    const saleContract = await upsertFolioContractFromRicher(corePool, {
      direction: 'sale',
      contractStructure: 'complete',
      title: '正新 2026-05 销售合同 XS-2026-001',
      ownEntityId: 'own-hw',
      counterpartyEntityId: 'cust-1',
      customerGroupId: 'grp-zx',
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 1000, agreedUnit: '箱' }],
      effectiveDate: '2026-05-01',
      expiryDate: '2026-08-31',
      actorAuthUserId: 'auth-admin',
    })

    const app = await createTestApp(repository, {
      corePool,
      renderPdf: vi.fn(async () => Buffer.from('%PDF-1.4 fake-pdf')),
      sessionCookieName: 'test_session',
    })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({
      username: adminUsername,
      password: initialPasswordFor(adminUsername),
    })

    const exportId1 = 'export-batch-001'
    const draft = buildCoreAlignedDraft()
    const signatureLayers = { pickup: [], delivery: [] }

    // 1. Export pickup + delivery 0 + delivery 1 under same dispatchSessionId
    const resPickup = await agent.post('/api/document-export/pdf/pickup').send({
      exportId: exportId1,
      draft,
      signatureLayers,
    })
    expect(resPickup.status).toBe(200)
    expect(resPickup.headers['x-formdesk-pacta-sync']).toBe('synced')

    const resDel0 = await agent.post('/api/document-export/pdf/delivery').send({
      exportId: exportId1,
      deliveryIndex: 0,
      draft,
      signatureLayers,
    })
    expect(resDel0.status).toBe(200)
    expect(resDel0.headers['x-formdesk-pacta-sync']).toBe('synced')

    const resDel1 = await agent.post('/api/document-export/pdf/delivery').send({
      exportId: exportId1,
      deliveryIndex: 1,
      draft,
      signatureLayers,
    })
    expect(resDel1.status).toBe(200)
    expect(resDel1.headers['x-formdesk-pacta-sync']).toBe('synced')

    // All 3 PDFs share one dispatch_batch row and preserve all 2 vehicle lines (100 + 200 = 300)
    const batchesAfterFirst = await corePool.query(
      `SELECT id, export_revision, attribution_status, ship_from_warehouse_id, ship_from_warehouse_kind, ship_to_location_id
       FROM pacta.dispatch_batches WHERE source_export_key = $1`,
      ['formdesk:session-order-001'],
    )
    expect(batchesAfterFirst.rows).toHaveLength(1)
    expect(batchesAfterFirst.rows[0]).toMatchObject({
      export_revision: 3,
      attribution_status: 'matched',
      ship_from_warehouse_id: 'wh-xsy-sh',
      ship_from_warehouse_kind: 'xsy_port_warehouse',
      ship_to_location_id: 'wh-cust-dc',
    })

    const docsAfterFirst = await corePool.query(
      `SELECT side, file_name FROM pacta.dispatch_documents WHERE dispatch_batch_id = $1 ORDER BY document_revision`,
      [batchesAfterFirst.rows[0].id],
    )
    expect(docsAfterFirst.rows.map((r: { side: string }) => r.side)).toEqual(['pickup', 'delivery', 'delivery'])

    let progress = await getContractFulfillmentProgress(corePool, saleContract.id)
    expect(progress?.productProgress[0]?.actualPickedUpBoxQty).toBe(300)
    expect(progress?.productProgress[0]?.remainingAvailableQty).toBe(700)

    // Verify Stoka & Richer read projections reflect both vehicle lines accurately
    const stokaRows = await listStokaCustomerOrdersProjection(corePool, {})
    expect(stokaRows.map((r) => r.orderedBoxQty).sort((a, b) => a - b)).toEqual([100, 200])
    const richerRows = await listRicherFulfillmentFeed(corePool, {})
    expect(richerRows).toHaveLength(2)

    // 2. Revise box count (100 -> 150) & vehicle plate on vehicle 1, re-export with new exportId & same dispatchSessionId
    const revisedDraft = buildCoreAlignedDraft({
      vehicleNumber: '沪C99999',
      pickupQuantity: '150箱',
      deliveryQuantity: '150箱',
      shipmentQuantity: '150箱',
      lineItems: [
        {
          ...draft.lineItems[0]!,
          vehicleNumber: '沪C99999',
          pickupQuantity: '150箱',
          deliveryQuantity: '150箱',
          shipmentQuantity: '150箱',
        },
        draft.lineItems[1]!,
      ],
    })

    const resRevisedPickup = await agent.post('/api/document-export/pdf/pickup').send({
      exportId: 'export-batch-002',
      draft: revisedDraft,
      signatureLayers,
    })
    expect(resRevisedPickup.status).toBe(200)
    expect(resRevisedPickup.headers['x-formdesk-pacta-sync']).toBe('synced')

    // Still ONLY 1 batch row, updated in place, no double deduction (150 + 200 = 350, remaining = 650)
    const batchesAfterRev = await corePool.query(
      `SELECT id, export_revision FROM pacta.dispatch_batches WHERE source_export_key = $1`,
      ['formdesk:session-order-001'],
    )
    expect(batchesAfterRev.rows).toHaveLength(1)
    expect(batchesAfterRev.rows[0].export_revision).toBe(4)

    const vehiclesAfterRev = await corePool.query(
      `SELECT vehicle_number FROM pacta.vehicle_groups WHERE dispatch_batch_id = $1 ORDER BY vehicle_key`,
      [batchesAfterRev.rows[0].id],
    )
    expect(vehiclesAfterRev.rows.map((r: { vehicle_number: string }) => r.vehicle_number)).toEqual([
      '沪C99999',
      '沪B22222',
    ])

    progress = await getContractFulfillmentProgress(corePool, saleContract.id)
    expect(progress?.productProgress[0]?.actualPickedUpBoxQty).toBe(350)
    expect(progress?.productProgress[0]?.remainingAvailableQty).toBe(650)

    // 3. Unmatched contract number lands in Pacta pending_attribution without failing PDF export
    const unmatchedDraft = buildCoreAlignedDraft({
      dispatchSessionId: 'session-order-unmatched',
      downstreamContractNumber: 'NO-SUCH-CONTRACT-999',
      lineItems: [draft.lineItems[0]!],
    })
    const resUnmatched = await agent.post('/api/document-export/pdf/pickup').send({
      exportId: 'export-batch-unmatched',
      draft: unmatchedDraft,
      signatureLayers,
    })
    expect(resUnmatched.status).toBe(200)
    const unmatchedBatch = await corePool.query(
      `SELECT attribution_status, attribution_reason FROM pacta.dispatch_batches WHERE source_export_key = $1`,
      ['formdesk:session-order-unmatched'],
    )
    expect(unmatchedBatch.rows[0]?.attribution_status).toBe('pending_attribution')
    expect(unmatchedBatch.rows[0]?.attribution_reason).toContain('NO-SUCH-CONTRACT-999')
  })

  it('never blocks PDF export when Core PG fails transiently and compensates cleanly via retry endpoint', async () => {
    const corePool = createCoreTestPool()
    await seedCoreMasterData(corePool)

    let simulateOutage = true
    const flakyCorePool = {
      async query(...args: Parameters<typeof corePool.query>) {
        if (simulateOutage && String(args[0]).includes('pacta.')) {
          throw new Error('ECONNRESET transient pg outage')
        }
        return corePool.query(...args)
      },
      async connect() {
        const client = await corePool.connect()
        return {
          async query(...args: Parameters<typeof client.query>) {
            if (simulateOutage && String(args[0]).includes('pacta.')) {
              throw new Error('ECONNRESET transient pg outage')
            }
            return client.query(...args)
          },
          release() {
            client.release()
          },
        }
      },
    }

    const app = await createTestApp(repository, {
      corePool: flakyCorePool as unknown as typeof corePool,
      renderPdf: vi.fn(async () => Buffer.from('%PDF-1.4 outage-resilient')),
      sessionCookieName: 'test_session',
    })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({
      username: adminUsername,
      password: initialPasswordFor(adminUsername),
    })

    const draft = buildCoreAlignedDraft({
      dispatchSessionId: 'session-outage-recovery',
      downstreamContractNumber: '',
      lineItems: [buildCoreAlignedDraft().lineItems[0]!],
    })

    // During outage, PDF export still succeeds with HTTP 200 and queues pending sync locally
    const exportRes = await agent.post('/api/document-export/pdf/pickup').send({
      exportId: 'export-outage-001',
      draft,
      signatureLayers: { pickup: [], delivery: [] },
    })
    expect(exportRes.status).toBe(200)
    expect(exportRes.headers['content-type']).toBe('application/pdf')
    expect(exportRes.headers['x-formdesk-pacta-sync']).toBe('pending')

    const statusBefore = await agent.get('/api/pacta-sync/status')
    expect(statusBefore.status).toBe(200)
    expect(statusBefore.body.pendingCount).toBe(1)

    // Restore Core PG and trigger compensation retry
    simulateOutage = false
    const retryRes = await agent.post('/api/pacta-sync/retry').send({})
    expect(retryRes.status).toBe(200)
    expect(retryRes.body).toMatchObject({
      attempted: 1,
      synced: 1,
      pending: 0,
    })

    const syncedBatches = await corePool.query(
      `SELECT id FROM pacta.dispatch_batches WHERE source_export_key = $1`,
      ['formdesk:session-outage-recovery'],
    )
    expect(syncedBatches.rows).toHaveLength(1)

    const statusAfter = await agent.get('/api/pacta-sync/status')
    expect(statusAfter.body.pendingCount).toBe(0)
    expect(statusAfter.body.syncedCount).toBe(1)
  })
})
