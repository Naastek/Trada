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
} from '@trada/core-db'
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
            合同原编号: null,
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
            合同名称: '正新起酥油销售合同',
            合同原编号: 'HT-ZX-2026-01',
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
})
