import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newDb } from 'pg-mem'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ensureCoreSchema,
  getContractFulfillmentProgress,
  upsertFolioContractFromRicher,
} from '@trada/core-db'
import { resolveDocument } from '../../shared/documentResolver'
import type { DraftFormValues } from '../../shared/types'
import { createRepository } from '../repository'
import { runPactaExportBackfill } from './pactaExportBackfill'

let tempDir = ''

afterEach(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true })
    tempDir = ''
  }
})

function createCoreTestPool() {
  const db = newDb()
  const { Pool } = db.adapters.createPg()
  return new Pool()
}

async function seedCore(pool: ReturnType<typeof createCoreTestPool>) {
  await ensureCoreSchema(pool)
  await pool.query(`
    INSERT INTO folio.records (id, kind, code, fields) VALUES
      ('grp-zx', 'groups', 'FG-000001', '{"集团名称":"正新集团","往来角色":["客户"]}'::jsonb),
      ('grp-xsy', 'groups', 'FG-000002', '{"集团名称":"星双耀"}'::jsonb),
      ('own-hw', 'entities', 'FE-000001', '{"全名":"恒伟实创（上海）食品科技有限公司","简称":"恒伟实创","主体用途":["我方主体"]}'::jsonb),
      ('sup-1', 'entities', 'FE-000002', '{"全名":"南侨食品","简称":"南侨","主体用途":["往来主体"],"往来角色":["供应商"]}'::jsonb),
      ('cust-1', 'entities', 'FE-000003', '{"全名":"上海正新食品有限公司","简称":"上海正新","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-zx"]}'::jsonb),
      ('prod-16', 'products', 'FP-000001', '{"产品名称":"紫维艺起酥油","产品全名":"紫维艺起酥油 16KG/箱","规格名称":"16 kg/箱","包装单位":"箱","每包装净含量":16,"计量单位":"kg","每包装净重":16,"净重单位":"kg"}'::jsonb),
      ('wh-xsy-sh', 'locations', 'FL-000001', '{"仓库名称":"星双耀上海大仓","所在地区":"上海","所属集团":["grp-xsy"]}'::jsonb),
      ('wh-cust-dc', 'locations', 'FL-000002', '{"仓库名称":"正新昆山DC仓","所在地区":"江苏昆山","所属集团":["grp-zx"]}'::jsonb)
  `)
}

function makeEvidencePayload(contractNumber: string, boxes: string) {
  const draft: DraftFormValues = {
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
    receiverAddress: '昆山市陆家镇',
    vehicleNumber: '沪A55555',
    vehicleType: '冷藏车',
    driverName: '周五',
    driverPhone: '13800000005',
    driverIdCard: '310101199001010005',
    pickupDate: '2026-06-01',
    shippingDate: '2026-06-01',
    arrivalDate: '2026-06-02',
    fillDate: '2026-06-01',
    pickupTonnage: '1.6吨',
    deliveryTonnage: '1.6吨',
    pickupQuantity: boxes,
    deliveryQuantity: boxes,
    shipmentQuantity: boxes,
    batch: '20260601',
    upstreamContractNumber: '',
    downstreamContractNumber: contractNumber,
    customerReceivingTime: '上午',
    pickupNotes: '',
    deliveryNotes: '',
    lineItems: [
      {
        productId: 'prod-16',
        vehicleNumber: '沪A55555',
        vehicleType: '冷藏车',
        driverName: '周五',
        driverPhone: '13800000005',
        driverIdCard: '310101199001010005',
        pickupTonnage: '1.6吨',
        deliveryTonnage: '1.6吨',
        pickupQuantity: boxes,
        deliveryQuantity: boxes,
        shipmentQuantity: boxes,
        batch: '20260601',
        pickupNotes: '',
        deliveryNotes: '',
        receiverWarehouseId: 'wh-cust-dc',
        destinationName: '昆山',
        receiverWarehouseName: '正新昆山DC仓',
        receiverName: '张师傅',
        receiverPhone: '13900000001',
        receiverAddress: '昆山市陆家镇',
      },
    ],
  }
  const resolved = resolveDocument(
    {
      currentUser: { id: 'user-admin', username: 'junyu', name: '管理员', signatureImage: '' },
      masterData: {
        customers: [{ id: 'cust-1', name: '上海正新食品有限公司', shortName: '上海正新' }],
        serviceCompanies: [{ id: 'own-hw', name: '恒伟实创（上海）食品科技有限公司', shortName: '恒伟实创' }],
        upstreamCompanies: [{ id: 'sup-1', name: '南侨食品', shortName: '南侨' }],
        products: [
          { id: 'prod-16', officialName: '紫维艺起酥油 16KG/箱', aliasName: '紫维艺', specification: '16 kg/箱', unit: '箱', requiresContract: true },
        ],
        contracts: [],
        warehouses: [],
      },
      documentDefaults: { operatorName: '管理员', operatorPhone: '13800000000' },
      signingPresets: [],
    },
    draft,
    { pickup: [], delivery: [] },
  )
  return { draft, resolved }
}

describe('Pacta recent FormDesk export backfill tool', () => {
  it('supports non-mutating dry-run, recent cutoff filtering, apply, and idempotent re-run', async () => {
    tempDir = await realpath(await mkdtemp(join(tmpdir(), 'formdesk-pacta-backfill-')))
    const dbPath = join(tempDir, 'formdesk.sqlite')
    const corePool = createCoreTestPool()
    await seedCore(corePool)

    const saleContract = await upsertFolioContractFromRicher(corePool, {
      direction: 'sale',
      contractStructure: 'complete',
      title: '正新回填测试合同',
      originalContractNumber: 'XS-BACKFILL-01',
      ownEntityId: 'own-hw',
      counterpartyEntityId: 'cust-1',
      customerGroupId: 'grp-zx',
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 500, agreedUnit: '箱' }],
      effectiveDate: '2026-01-01',
      expiryDate: '2026-12-31',
      actorAuthUserId: 'auth-admin',
    })

    const repo = createRepository({ sqlitePath: dbPath })
    const admin = repo.getUserByUsername('junyu')!

    const now = Date.now()
    const recentIso = new Date(now - 2 * 86_400_000).toISOString()
    const staleIso = new Date(now - 120 * 86_400_000).toISOString()

    // Recent valid export (pickup + delivery sharing one legacy exportId -> merged into 1 batch!)
    const recentPayload = makeEvidencePayload('XS-BACKFILL-01', '120箱')
    repo.createDocumentExportEvidence(
      {
        exportId: 'recent-exp-1',
        actorUserId: admin.id,
        requestFingerprint: 'fp-recent-1',
        draft: recentPayload.draft,
        signatureLayers: { pickup: [], delivery: [] },
        resolved: recentPayload.resolved,
        folioSnapshots: [],
        serviceCompanyLabels: { 'own-hw': '恒伟实创' },
        createdAt: recentIso,
      },
      () => {},
    )
    repo.recordDocumentExportFile({
      exportId: 'recent-exp-1',
      side: 'pickup',
      deliveryIndex: null,
      filename: 'recent-pickup.pdf',
      byteLength: 100,
      sha256: 'sha-recent-pickup',
      createdAt: recentIso,
    })
    repo.recordDocumentExportFile({
      exportId: 'recent-exp-1',
      side: 'delivery',
      deliveryIndex: null,
      filename: 'recent-delivery.pdf',
      byteLength: 100,
      sha256: 'sha-recent-delivery',
      createdAt: recentIso,
    })

    // Stale (>90d) export should be excluded by default 30-day/90-day cutoff
    const stalePayload = makeEvidencePayload('XS-BACKFILL-01', '50箱')
    repo.createDocumentExportEvidence(
      {
        exportId: 'stale-exp-1',
        actorUserId: admin.id,
        requestFingerprint: 'fp-stale-1',
        draft: stalePayload.draft,
        signatureLayers: { pickup: [], delivery: [] },
        resolved: stalePayload.resolved,
        folioSnapshots: [],
        serviceCompanyLabels: { 'own-hw': '恒伟实创' },
        createdAt: staleIso,
      },
      () => {},
    )
    repo.recordDocumentExportFile({
      exportId: 'stale-exp-1',
      side: 'pickup',
      deliveryIndex: null,
      filename: 'stale-pickup.pdf',
      byteLength: 100,
      sha256: 'sha-stale-pickup',
      createdAt: staleIso,
    })
    repo.close()

    // 1. Dry-run with 30 days window sees only recent-exp-1 (2 file records), leaves PG untouched
    const dryRun = await runPactaExportBackfill({
      databasePath: dbPath,
      corePool,
      days: 30,
      apply: false,
    })
    expect(dryRun).toMatchObject({
      mode: 'dry-run',
      totalFileRecords: 2,
      wouldSync: 2,
      wouldMatchContracts: 2,
      synced: 0,
    })
    const batchesBeforeApply = await corePool
      .query(`SELECT 1 FROM pacta.dispatch_batches`)
      .then((r: { rows: unknown[] }) => r.rows.length)
      .catch(() => 0)
    expect(batchesBeforeApply).toBe(0)

    // 2. Apply creates 1 merged dispatch batch + deducts 120 boxes (NOT 240, NOT stale 50)
    const firstApply = await runPactaExportBackfill({
      databasePath: dbPath,
      corePool,
      days: 30,
      apply: true,
    })
    expect(firstApply).toMatchObject({
      mode: 'apply',
      totalFileRecords: 2,
      synced: 2,
      matchedContracts: 2,
      failed: 0,
    })

    const progress = await getContractFulfillmentProgress(corePool, saleContract.id)
    expect(progress?.productProgress[0]?.actualPickedUpBoxQty).toBe(120)
    expect(progress?.productProgress[0]?.remainingAvailableQty).toBe(380)

    // 3. Re-running apply is completely idempotent
    const secondApply = await runPactaExportBackfill({
      databasePath: dbPath,
      corePool,
      days: 30,
      apply: true,
    })
    expect(secondApply).toMatchObject({
      mode: 'apply',
      totalFileRecords: 2,
      alreadySynced: 2,
      synced: 0,
      failed: 0,
    })
  })
})
