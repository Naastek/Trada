import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import {
  assignPactaDispatchAndPickup,
  createPactaOrderBatch,
  recordPactaReceipt,
} from '@trada/core-db/pacta-fulfillment'
import { createCoreFolioApp } from './createCoreApp.js'
import { PostgresFolioRepository } from './postgresRepository.js'

const authOptions = {
  authOverride: {
    authUserId: 'user-1',
    username: 'tester',
    displayName: '测试同事',
    isPlatformAdmin: false,
    canEdit: true,
  },
}

describe('Core PG Folio backend', () => {
  it('generates native FG/FE/FP/FL/FC codes immediately, manages contracts and allows all users to download PDFs', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'folio-pg-test-'))
    try {
      const db = newDb()
      const { Pool } = db.adapters.createPg()
      const pool = new Pool()
      const repo = new PostgresFolioRepository(pool, { storageDir: dir })
      await repo.init()
      const app = createCoreFolioApp(repo, { ...authOptions, labelToken: 'label-secret' })

      const gRes = await request(app)
        .post('/api/records/groups')
        .set('Cookie', 'passauth_session=ok')
        .send({ fields: { 集团名称: '正新集团', 往来角色: ['客户'] } })
      expect(gRes.status).toBe(201)
      expect(gRes.body.record.code).toBe('FG-000001')

      const ownRes = await request(app)
        .post('/api/records/entities')
        .set('Cookie', 'passauth_session=ok')
        .send({ fields: { 全名: '恒伟实创（上海）', 简称: '恒伟实创', 主体用途: ['我方主体'] } })
      expect(ownRes.status).toBe(201)
      expect(ownRes.body.record.code).toBe('FE-000001')

      const cpRes = await request(app)
        .post('/api/records/entities')
        .set('Cookie', 'passauth_session=ok')
        .send({ fields: { 全名: '爱味客（上海）', 简称: '爱味客', 主体用途: ['往来主体'], 往来角色: ['供应商'] } })
      expect(cpRes.status).toBe(201)
      expect(cpRes.body.record.code).toBe('FE-000002')

      const uploadRes = await request(app)
        .post('/api/attachments')
        .set('Cookie', 'passauth_session=ok')
        .set('Content-Type', 'application/pdf')
        .set('x-file-name', encodeURIComponent('爱味客年度框架2026.pdf'))
        .send(Buffer.from('%PDF-1.4 sample contract'))
      expect(uploadRes.status).toBe(201)
      const attachment = uploadRes.body.attachment

      const contractRes = await request(app)
        .post('/api/records/contracts')
        .set('Cookie', 'passauth_session=ok')
        .send({
          fields: {
            合同名称: '恒伟实创-爱味客 2026年度采购框架合同',
            合同类型: '采购合同',
            合同种类: '框架合同',
            我方主体: [ownRes.body.record.id],
            签约相对方: [cpRes.body.record.id],
            客户集团: [gRes.body.record.id],
            约定生效日: '2026-09-01',
            合同到期日: '2027-03-31',
            合同原件: [attachment],
          },
        })
      expect(contractRes.status).toBe(201)
      expect(contractRes.body.record.code).toBe('FC-000001')
      expect(contractRes.body.record.fields['合同原件']).toHaveLength(1)

      // Bootstrap includes contracts catalog and created contract
      const bootRes = await request(app).get('/api/bootstrap').set('Cookie', 'passauth_session=ok')
      expect(bootRes.status).toBe(200)
      expect(bootRes.body.masterDataMode).toBe('core-pg')
      expect(bootRes.body.catalogs.some((c: { key: string }) => c.key === 'contracts')).toBe(true)
      expect(bootRes.body.records.some((r: { code: string }) => r.code === 'FC-000001')).toBe(true)

      // Non-admin user can directly download contract original PDF
      const dlRes = await request(app)
        .get(`/api/attachments/${attachment.fileToken}`)
        .set('Cookie', 'passauth_session=ok')
      expect(dlRes.status).toBe(200)
      expect(dlRes.body.toString()).toContain('%PDF-1.4')

      // Narrow Label catalog endpoint works directly on Core PG
      const labelRes = await request(app)
        .get('/internal/label/catalog')
        .set('x-folio-service-token', 'label-secret')
      expect(labelRes.status).toBe(200)
      expect(labelRes.body.entities).toHaveLength(2)

      // Capability overrides & audit log persistence
      const capState = await repo.setCapabilityState('user-1', {
        actorAuthUserId: 'admin-1',
        targetIsPlatformAdmin: false,
        deniedKeys: ['records.edit'],
      })
      expect(capState.deniedKeys).toEqual(['records.edit'])
      expect(capState.effectivePermissionKeys).not.toContain('records.edit')

      const auditRows = (await pool.query<{ action: string; target_type: string; target_id: string }>(
        'SELECT action, target_type, target_id FROM folio.audit_logs ORDER BY created_at ASC',
      )).rows
      expect(auditRows.some((row) => row.action === 'record.created' && row.target_type === 'groups')).toBe(true)
      expect(auditRows.some((row) => row.action === 'record.created' && row.target_type === 'contracts')).toBe(true)
      expect(auditRows.some((row) => row.action === 'update_capabilities' && row.target_id === 'user-1')).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('serves price-free contract fulfillment progress (agreed totals, unpicked orders, actual pickups, and receipts)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'folio-fulfillment-test-'))
    try {
      const db = newDb()
      const { Pool } = db.adapters.createPg()
      const pool = new Pool()
      const repo = new PostgresFolioRepository(pool, { storageDir: dir })
      await repo.init()
      const app = createCoreFolioApp(repo, { ...authOptions, labelToken: 'label-secret' })

      const gRes = await request(app)
        .post('/api/records/groups')
        .set('Cookie', 'passauth_session=ok')
        .send({ fields: { 集团名称: '正新集团', 往来角色: ['客户'] } })
      const ownRes = await request(app)
        .post('/api/records/entities')
        .set('Cookie', 'passauth_session=ok')
        .send({ fields: { 全名: '恒伟实创（上海）', 简称: '恒伟实创', 主体用途: ['我方主体'] } })
      const custRes = await request(app)
        .post('/api/records/entities')
        .set('Cookie', 'passauth_session=ok')
        .send({ fields: { 全名: '上海正新食品', 简称: '上海正新', 主体用途: ['往来主体'], 往来角色: ['客户'], 所属集团: [gRes.body.record.id] } })
      const prodRes = await request(app)
        .post('/api/records/products')
        .set('Cookie', 'passauth_session=ok')
        .send({ fields: { 产品名称: '紫维艺起酥油', 包装单位: '箱', 每包装净含量: 16, 计量单位: 'kg' } })
      const whRes = await request(app)
        .post('/api/records/locations')
        .set('Cookie', 'passauth_session=ok')
        .send({ fields: { 仓库名称: '星双耀上海大仓', 所在地区: '上海' } })

      const contractRes = await request(app)
        .post('/api/records/contracts')
        .set('Cookie', 'passauth_session=ok')
        .send({
          fields: {
            合同名称: '正新起酥油销售合同 HT-ZX-2026-01',
            合同类型: '销售合同',
            合同种类: '正式合同',
            我方主体: [ownRes.body.record.id],
            签约相对方: [custRes.body.record.id],
            客户集团: [gRes.body.record.id],
            涉及产品: [prodRes.body.record.id],
            币种: 'CNY',
            合同约定金额: 320000,
          },
        })
      expect(contractRes.status).toBe(201)
      const contractId = contractRes.body.record.id as string

      // Set agreed physical product quota via Folio endpoint
      const quotaRes = await request(app)
        .put(`/api/contracts/${contractId}/quotas`)
        .set('Cookie', 'passauth_session=ok')
        .send({
          quotas: [{ productId: prodRes.body.record.id, agreedQuantity: 1000, agreedUnit: '箱' }],
        })
      expect(quotaRes.status).toBe(200)
      expect(quotaRes.body.fulfillment.productProgress[0]).toMatchObject({
        agreedQuantity: 1000,
        agreedUnit: '箱',
        agreedQtyTon: 16,
        remainingAvailableQty: 1000,
      })

      // Order 1: ordered & not yet picked up (200 boxes)
      await createPactaOrderBatch(pool, {
        customerGroupId: gRes.body.record.id,
        customerEntityId: custRes.body.record.id,
        shipFromWarehouseId: whRes.body.record.id,
        shipFromWarehouseKind: 'xsy_port_warehouse',
        receiverPhone: '13800009999',
        orderDate: '2026-06-01',
        lines: [
          {
            productId: prodRes.body.record.id,
            orderedBoxQty: 200,
            allocations: [{ contractDirection: 'sale', folioContractId: contractId, allocatedOrderedBoxQty: 200 }],
          },
        ],
      })

      // Order 2: picked up & received (300 boxes ordered/picked up, 298 received)
      const order2 = await createPactaOrderBatch(pool, {
        customerGroupId: gRes.body.record.id,
        customerEntityId: custRes.body.record.id,
        shipFromWarehouseId: whRes.body.record.id,
        shipFromWarehouseKind: 'xsy_port_warehouse',
        orderDate: '2026-06-02',
        lines: [
          {
            productId: prodRes.body.record.id,
            orderedBoxQty: 300,
            allocations: [{ contractDirection: 'sale', folioContractId: contractId, allocatedOrderedBoxQty: 300 }],
          },
        ],
      })
      await assignPactaDispatchAndPickup(pool, order2.dispatchBatchId, {
        pickupDate: '2026-06-03',
        vehicles: [{ vehicleNumber: '沪A12345', driverIdCard: '310101199001019999', lineUpdates: [{ fulfillmentLineId: order2.lineIds[0]! }] }],
      })
      await recordPactaReceipt(pool, order2.lineIds[0]!, { receivedBoxQty: 298, actualReceivedDate: '2026-06-05' })

      const res = await request(app)
        .get(`/api/contracts/${contractId}/fulfillment`)
        .set('Cookie', 'passauth_session=ok')
      expect(res.status).toBe(200)
      const fulfillment = res.body.fulfillment
      expect(fulfillment.productProgress[0]).toMatchObject({
        agreedQuantity: 1000,
        orderedPendingPickupBoxQty: 200,
        pickedUpInTransitBoxQty: 0,
        actualPickedUpBoxQty: 300,
        receivedBoxQty: 298,
        remainingAvailableQty: 502,
      })
      expect(fulfillment.orders).toHaveLength(2)
      // Strict isolation of prices, amounts, tax rates, profit, receiver phone, and driver ID card
      const serialized = JSON.stringify(fulfillment)
      expect(serialized).not.toContain('320000')
      expect(serialized).not.toContain('totalAmount')
      expect(serialized).not.toContain('unitPrice')
      expect(serialized).not.toContain('taxRate')
      expect(serialized).not.toContain('13800009999')
      expect(serialized).not.toContain('310101199001019999')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('serves shared /api/contract-editor/* CRUD, attachments, duplicate SHA-256 detection, drafts, and graceful recognition fallback', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'folio-contract-editor-'))
    try {
      const db = newDb()
      const { Pool } = db.adapters.createPg()
      const pool = new Pool()
      const repo = new PostgresFolioRepository(pool, { storageDir: dir })
      await repo.init()
      const app = createCoreFolioApp(repo, authOptions)

      const ownRes = await request(app).post('/api/records/entities').set('Cookie', 'passauth_session=ok')
        .send({ fields: { 全名: '恒伟实创（上海）', 简称: '恒伟实创', 主体用途: ['我方主体'], 资料状态: '正常' } }).expect(201)
      const supRes = await request(app).post('/api/records/entities').set('Cookie', 'passauth_session=ok')
        .send({ fields: { 全名: '爱味客食品', 简称: '爱味客', 主体用途: ['往来主体'], 往来角色: ['供应商'], 资料状态: '正常' } }).expect(201)
      const prodRes = await request(app).post('/api/records/products').set('Cookie', 'passauth_session=ok')
        .send({ fields: { 产品名称: '1/4细薯', 包装单位: '箱', 每包装净含量: 10, 计量单位: 'kg', 资料状态: '正常' } }).expect(201)

      const bootRes = await request(app).get('/api/contract-editor/bootstrap').set('Cookie', 'passauth_session=ok').expect(200)
      expect(bootRes.body.nextCode).toBe('FC-000001')
      expect(bootRes.body.recognition.available).toBe(false)
      expect(bootRes.body.permissions).toMatchObject({ canCreate: true, canEdit: true, canUpload: true })

      // Upload attachment via shared contract-editor endpoint (raw binary + x-file-name)
      const pdfBytes = Buffer.from('%PDF-1.4\nshared-folio-contract\n%%EOF', 'utf8')
      const uploadRes = await request(app)
        .post('/api/contract-editor/attachments')
        .set('Cookie', 'passauth_session=ok')
        .set('Content-Type', 'application/pdf')
        .set('x-file-name', encodeURIComponent('爱味客采购合同.pdf'))
        .send(pdfBytes)
        .expect(201)
      expect(uploadRes.body.duplicateContract).toBeNull()
      const uploadedFileId: string = uploadRes.body.file.id

      // Save draft and verify listing
      const draftRes = await request(app)
        .post('/api/contract-editor/drafts')
        .set('Cookie', 'passauth_session=ok')
        .send({ title: '爱味客草稿', contractKind: 'purchase', payload: { title: '爱味客采购合同' } })
        .expect(200)
      const draftId: string = draftRes.body.draft.id

      // Create contract with commercial terms and uploaded attachment
      const createRes = await request(app)
        .post('/api/contract-editor/contracts')
        .set('Cookie', 'passauth_session=ok')
        .send({
          title: '爱味客采购合同 2026 CG-AW-2026',
          contractKind: 'purchase',
          documentNature: 'formal',
          ownEntityIds: [ownRes.body.record.id],
          counterpartyEntityIds: [supRes.body.record.id],
          signedDate: '2026-08-01',
          effectiveDate: '2026-08-01',
          expiryDate: '2026-12-31',
          currency: 'CNY',
          commercialTermsScope: 'unified',
          taxBasis: 'tax_inclusive',
          tradeTerm: 'DDP',
          paymentDays: 30,
          productQuotas: [
            { productId: prodRes.body.record.id, agreedQuantity: 500, agreedUnit: '箱', pricingMode: 'unit_price', unitPrice: 150, taxRate: 13 },
          ],
          fileIds: [uploadedFileId],
          draftId,
        })
        .expect(201)

      expect(createRes.body.contract.code).toBe('FC-000001')
      expect(createRes.body.contract.totalAmount).toBe(75000)
      expect(createRes.body.contract.files).toHaveLength(1)

      // Uploading identical PDF detects the existing contract by SHA-256
      const dupUpload = await request(app)
        .post('/api/contract-editor/attachments')
        .set('Cookie', 'passauth_session=ok')
        .set('Content-Type', 'application/pdf')
        .set('x-file-name', encodeURIComponent('爱味客采购合同-副本.pdf'))
        .send(pdfBytes)
        .expect(201)
      expect(dupUpload.body.duplicateContract).toMatchObject({ id: createRes.body.contract.id, code: 'FC-000001' })

      // Recognition without configured Richer relay returns graceful 503 message (no secrets)
      const recRes = await request(app)
        .post('/api/contract-editor/recognize')
        .set('Cookie', 'passauth_session=ok')
        .send({ fileId: uploadedFileId })
        .expect(503)
      expect(String(recRes.body.message ?? recRes.body.error ?? '')).toContain('识别')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('supports conditional ETag / 304 Not Modified on /api/bootstrap and invalidates on data mutation', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'folio-etag-test-'))
    try {
      const db = newDb()
      const { Pool } = db.adapters.createPg()
      const pool = new Pool()
      const repo = new PostgresFolioRepository(pool, { storageDir: dir })
      await repo.init()
      const app = createCoreFolioApp(repo, { ...authOptions })

      const first = await request(app).get('/api/bootstrap').set('Cookie', 'passauth_session=ok').expect(200)
      const etag1 = first.headers.etag
      expect(etag1).toBeTruthy()
      expect(first.headers['cache-control']).toBe('private, no-cache')

      // Unchanged data returns 304 with matching ETag
      const cached = await request(app)
        .get('/api/bootstrap')
        .set('Cookie', 'passauth_session=ok')
        .set('If-None-Match', etag1)
        .expect(304)
      expect(cached.headers.etag).toBe(etag1)

      // Creating a record invalidates the ETag
      await request(app)
        .post('/api/records/groups')
        .set('Cookie', 'passauth_session=ok')
        .send({ fields: { 集团名称: '测试集团', 往来角色: ['客户'] } })
        .expect(201)

      const updated = await request(app)
        .get('/api/bootstrap')
        .set('Cookie', 'passauth_session=ok')
        .set('If-None-Match', etag1)
        .expect(200)
      expect(updated.headers.etag).toBeTruthy()
      expect(updated.headers.etag).not.toBe(etag1)
      expect(updated.body.records).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('allows business users with records.create/edit to add custom supplier subtypes, deduplicates, refreshes bootstrap ETag, and blocks denied users', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'folio-subtypes-'))
    try {
      const db = newDb()
      const adapter = db.adapters.createPg()
      const pool = new adapter.Pool() as unknown as Pool
      const repo = new PostgresFolioRepository(pool, { storageDir: dir })
      await repo.init()

      const businessApp = createCoreFolioApp(repo, {
        authOverride: {
          authUserId: 'biz-lizizhao',
          username: 'lizizhao',
          displayName: '李子钊',
          isPlatformAdmin: false,
          canEdit: true,
        },
      })

      const boot1 = await request(businessApp).get('/api/bootstrap').expect(200)
      const etag1 = boot1.headers.etag
      const entityCatalog1 = boot1.body.catalogs.find((c: { key: string }) => c.key === 'entities')
      const subtypeField1 = entityCatalog1.fields.find((f: { name: string }) => f.name === '供应商细分')
      expect(subtypeField1.options).toEqual(['货品', '物流', '仓储'])

      // Non-admin business user adds a custom supplier subtype
      const addRes = await request(businessApp).post('/api/supplier-subtypes').send({ value: '  报关  ' }).expect(201)
      expect(addRes.body).toEqual({
        option: '报关',
        options: ['货品', '物流', '仓储', '报关'],
        created: true,
      })

      // Duplicate add returns 200 with created: false
      const dupRes = await request(businessApp).post('/api/supplier-subtypes').send({ value: '报关' }).expect(200)
      expect(dupRes.body.created).toBe(false)
      expect(dupRes.body.options).toEqual(['货品', '物流', '仓储', '报关'])

      // Concurrent case-variant (OEM vs oem) and identical requests deduplicate at DB level with exactly one 201 and one audit log
      const [r1, r2] = await Promise.all([
        request(businessApp).post('/api/supplier-subtypes').send({ value: 'OEM' }),
        request(businessApp).post('/api/supplier-subtypes').send({ value: 'oem' }),
      ])
      const statuses = [r1.status, r2.status].sort((a, b) => a - b)
      expect(statuses).toEqual([200, 201])
      expect(r1.body.option).toBe(r2.body.option)
      const oemRows = (
        await pool.query<{ option_value: string }>(
          `SELECT option_value FROM folio.field_options WHERE kind = 'entities' AND field_name = '供应商细分' AND normalized_value = 'oem'`,
        )
      ).rows
      expect(oemRows).toHaveLength(1)
      const oemAudits = (
        await pool.query<{ id: string }>(
          `SELECT id FROM folio.audit_logs WHERE action = 'field_option.created' AND lower(target_id) = 'oem'`,
        )
      ).rows
      expect(oemAudits).toHaveLength(1)

      // Bootstrap ETag is invalidated and returns the new option
      const boot2 = await request(businessApp).get('/api/bootstrap').set('If-None-Match', etag1).expect(200)
      expect(boot2.headers.etag).not.toBe(etag1)
      const subtypeField2 = boot2.body.catalogs
        .find((c: { key: string }) => c.key === 'entities')
        .fields.find((f: { name: string }) => f.name === '供应商细分')
      expect(subtypeField2.options).toEqual(['货品', '物流', '仓储', '报关', r1.body.option])

      // Creating an entity with the custom subtype succeeds
      const createRes = await request(businessApp)
        .post('/api/records/entities')
        .send({ fields: { 全名: '上海报关行', 角色: ['供应商'], 供应商细分: ['报关'] } })
        .expect(201)
      expect(createRes.body.record.fields['角色']).toEqual(['供应商'])
      expect(createRes.body.record.fields['供应商细分']).toEqual(['报关'])

      // A user explicitly denied records.create and records.edit gets 403
      await repo.setCapabilityState('readonly-biz', { deniedKeys: ['records.create', 'records.edit'] })
      const readonlyApp = createCoreFolioApp(repo, {
        authOverride: {
          authUserId: 'readonly-biz',
          username: 'viewer',
          displayName: '只读用户',
          isPlatformAdmin: false,
          canEdit: true,
        },
      })
      await request(readonlyApp).post('/api/supplier-subtypes').send({ value: '检测' }).expect(403)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('returns only { record } without deprecated projection payload on PUT /api/records/:kind/:id', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'folio-put-test-'))
    try {
      const db = newDb()
      const { Pool } = db.adapters.createPg()
      const pool = new Pool()
      const repo = new PostgresFolioRepository(pool, { storageDir: dir })
      await repo.init()
      const app = createCoreFolioApp(repo, { ...authOptions })

      const created = await request(app)
        .post('/api/records/groups')
        .set('Cookie', 'passauth_session=ok')
        .send({ fields: { 集团名称: '初始集团', 往来角色: ['客户'] } })
        .expect(201)
      expect(created.body).not.toHaveProperty('projection')

      const updated = await request(app)
        .put(`/api/records/groups/${created.body.record.id}`)
        .set('Cookie', 'passauth_session=ok')
        .send({ version: created.body.record.version, fields: { 集团名称: '更新后集团', 往来角色: ['客户'], 资料状态: '正常' } })
        .expect(200)
      expect(updated.body.record.fields['集团名称']).toBe('更新后集团')
      expect(updated.body.record.version).toBe(2)
      expect(updated.body).not.toHaveProperty('projection')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exposes contract createdAt and createdByDisplayName from record_changes with actorDirectory fallback', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'folio-contract-creator-test-'))
    try {
      const db = newDb()
      const { Pool } = db.adapters.createPg()
      const pool = new Pool()
      const repo = new PostgresFolioRepository(pool, { storageDir: dir })
      await repo.init()

      const app = createCoreFolioApp(repo, {
        ...authOptions,
        actorDirectory: async () => [
          { id: 'legacy-user-1', displayName: '历史经办人', isPlatformAdmin: false },
        ],
      })

      const own = await request(app)
        .post('/api/records/entities')
        .set('Cookie', 'passauth_session=ok')
        .send({ fields: { 全名: '恒伟实创（上海）', 简称: '恒伟实创', 主体用途: ['我方主体'] } })
        .expect(201)
      const sup = await request(app)
        .post('/api/records/entities')
        .set('Cookie', 'passauth_session=ok')
        .send({ fields: { 全名: '爱味客（上海）', 简称: '爱味客', 主体用途: ['往来主体'], 往来角色: ['供应商'] } })
        .expect(201)

      const created = await request(app)
        .post('/api/contract-editor/contracts')
        .set('Cookie', 'passauth_session=ok')
        .send({
          title: '测试添加人合同',
          contractKind: 'purchase',
          documentNature: 'formal',
          ownEntityIds: [own.body.record.id],
          counterpartyEntityIds: [sup.body.record.id],
        })
        .expect(201)

      expect(created.body.contract.createdAt).toBeTruthy()
      expect(created.body.contract.createdByDisplayName).toBe('测试同事')

      const detail = await request(app)
        .get(`/api/contract-editor/contracts/${created.body.contract.id}`)
        .set('Cookie', 'passauth_session=ok')
        .expect(200)
      expect(detail.body.contract.createdByDisplayName).toBe('测试同事')

      // Simulate an older record_changes row that has actor_auth_user_id but null actor_display_name
      await pool.query(
        `UPDATE folio.record_changes
         SET actor_auth_user_id = 'legacy-user-1', actor_display_name = NULL
         WHERE record_id = $1 AND kind = 'contracts' AND action = 'created'`,
        [created.body.contract.id],
      )

      const boot = await request(app)
        .get('/api/bootstrap')
        .set('Cookie', 'passauth_session=ok')
        .expect(200)
      const contractRecord = (boot.body.records as Array<{ id: string; createdAt?: string; createdByDisplayName?: string | null }>)
        .find((r) => r.id === created.body.contract.id)
      expect(contractRecord?.createdAt).toBeTruthy()
      expect(contractRecord?.createdByDisplayName).toBe('历史经办人')

      const singleRecord = await request(app)
        .get(`/api/records/contracts/${created.body.contract.id}`)
        .set('Cookie', 'passauth_session=ok')
        .expect(200)
      expect(singleRecord.body.record.createdByDisplayName).toBe('历史经办人')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
