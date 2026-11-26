import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { newDb } from 'pg-mem'
import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'
import { createFolioSigningAsset, ensureCoreSchema } from '@trada/core-db'
import { createApp } from './createApp.js'
import { createRepository } from './repository.js'

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('FormDesk Core PG signing assets integration', () => {
  it('loads personal signatures by auth_user_id and public stamps from folio.signing_assets', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'formdesk-core-signing-'))
    tempDirs.push(dir)
    const mem = newDb()
    const { Pool } = mem.adapters.createPg()
    const rawPool = new Pool()
    await ensureCoreSchema(rawPool)
    const corePool = {
      query: (sql: string, params?: unknown[]) => {
        if (sql.toLowerCase().includes('from folio.contracts c')) {
          return Promise.resolve({ rows: [] })
        }
        return rawPool.query(sql, params)
      },
    }

    await corePool.query(
      `INSERT INTO folio.records (id, kind, code, fields) VALUES ('ent-own-1', 'entities', 'FE-000001', $1::jsonb)`,
      [JSON.stringify({ 全名: '吉维尼贸易', 简称: '吉维尼', 主体用途: ['我方主体'], 资料状态: '正常' })],
    )

    const stamp = await createFolioSigningAsset(corePool, {
      kind: 'stamp',
      stampType: 'shipping',
      name: '吉维尼发货专用章',
      entityId: 'ent-own-1',
      imageData: TINY_PNG,
      isDefault: true,
    })
    const officialStamp = await createFolioSigningAsset(corePool, {
      kind: 'stamp',
      stampType: 'official',
      name: '吉维尼公章',
      entityId: 'ent-own-1',
      imageData: TINY_PNG,
    })
    const unboundStamp = await createFolioSigningAsset(corePool, {
      kind: 'stamp',
      stampType: 'shipping',
      name: '未绑定发货专用章',
      entityId: '',
      imageData: TINY_PNG,
    })
    const mySig = await createFolioSigningAsset(corePool, {
      kind: 'signature',
      name: '管理员签名',
      ownerAuthUserId: 'auth-admin-1',
      imageData: TINY_PNG,
      isDefault: true,
    })
    await createFolioSigningAsset(corePool, {
      kind: 'signature',
      name: '他人签名',
      ownerAuthUserId: 'auth-other-2',
      imageData: TINY_PNG,
    })

    const sqlitePath = path.join(dir, 'formdesk.sqlite')
    const repository = createRepository({ sqlitePath })
    const admin = repository.listUsers().find((u) => u.role === 'admin')!
    const rawDb = new DatabaseSync(sqlitePath)
    rawDb.prepare('update users set auth_user_id = ? where id = ?').run('auth-admin-1', admin.id)
    rawDb.close()

    const app = createApp(repository, {
      corePool,
      platformAuthMode: 'required',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-admin-1',
        username: admin.username,
        displayName: admin.name,
        isPlatformAdmin: true,
      }),
    })

    const boot = await request(app).get('/api/bootstrap').set('Cookie', 'passauth_session=ok')
    expect(boot.status).toBe(200)
    const ids = boot.body.signingPresets.map((p: { id: string }) => p.id)
    expect(ids).toContain(stamp.id)
    expect(ids).toContain(mySig.id)
    expect(ids).not.toContain(officialStamp.id)
    expect(ids).not.toContain(unboundStamp.id)
    expect(ids).toHaveLength(2)

    const sigPreset = boot.body.signingPresets.find((p: { id: string }) => p.id === mySig.id)
    expect(sigPreset.userId).toBe(admin.id)
    // Bootstrap returns lightweight cached image URLs instead of inline Base64 blobs
    expect(sigPreset.imageData).toMatch(new RegExp(`^/trada/formdesk/api/signing-presets/${mySig.id}/image\\?v=`))
    expect(sigPreset.imageData).not.toContain('data:image/')
    expect(boot.headers.etag).toMatch(/^"bootstrap-[a-f0-9]{64}"$/)
    expect(boot.headers['cache-control']).toBe('private, no-cache')

    // Repeat bootstrap with matching ETag returns 304 Not Modified
    const boot304 = await request(app)
      .get('/api/bootstrap')
      .set('Cookie', 'passauth_session=ok')
      .set('If-None-Match', boot.headers.etag)
    expect(boot304.status).toBe(304)

    // Image endpoint serves raw PNG bytes with immutable cache header and supports 304
    const imagePath = sigPreset.imageData.replace('/trada/formdesk', '')
    const imgRes = await request(app).get(imagePath).set('Cookie', 'passauth_session=ok')
    expect(imgRes.status).toBe(200)
    expect(imgRes.headers['content-type']).toContain('image/png')
    expect(imgRes.headers['cache-control']).toBe('private, max-age=31536000, immutable')
    expect(imgRes.headers.etag).toBeTruthy()
    expect(Buffer.isBuffer(imgRes.body)).toBe(true)
    expect(imgRes.body.length).toBeGreaterThan(0)

    const img304 = await request(app)
      .get(imagePath)
      .set('Cookie', 'passauth_session=ok')
      .set('If-None-Match', imgRes.headers.etag)
    expect(img304.status).toBe(304)

    // Updating defaultLayers via PUT /api/signing-presets/:id persists into Core PG and returns URL imageData
    const updated = await request(app)
      .put(`/api/signing-presets/${stamp.id}`)
      .set('Cookie', 'passauth_session=ok')
      .send({
        kind: 'stamp',
        name: '吉维尼公章',
        imageData: stamp.imageData,
        serviceCompanyId: 'ent-own-1',
        documentSides: ['pickup'],
        defaultLayers: { pickup: { x: 111, y: 222, width: 130 } },
        isDefault: true,
      })
    expect(updated.status).toBe(200)
    expect(updated.body.defaultLayers).toEqual({ pickup: { x: 111, y: 222, width: 130 } })
    expect(updated.body.imageData).toMatch(new RegExp(`^/trada/formdesk/api/signing-presets/${stamp.id}/image\\?v=`))

    repository.close()
  })

  it('hydrates lightweight signing URLs to lossless data URLs on PDF export and enforces signature isolation', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'formdesk-core-signing-pdf-'))
    tempDirs.push(dir)
    const mem = newDb()
    const { Pool } = mem.adapters.createPg()
    const rawPool = new Pool()
    await ensureCoreSchema(rawPool)
    const corePool = {
      query: (sql: string, params?: unknown[]) => {
        if (sql.toLowerCase().includes('from folio.contracts c')) {
          return Promise.resolve({ rows: [] })
        }
        return rawPool.query(sql, params)
      },
    }

    await corePool.query(
      `INSERT INTO folio.records (id, kind, code, fields) VALUES ('ent-own-1', 'entities', 'FE-000001', $1::jsonb)`,
      [JSON.stringify({ 全名: '吉维尼贸易', 简称: '吉维尼', 主体用途: ['我方主体'], 资料状态: '正常' })],
    )
    await corePool.query(
      `INSERT INTO folio.records (id, kind, code, fields) VALUES ('ent-cust-1', 'entities', 'FE-000002', $1::jsonb)`,
      [JSON.stringify({ 全名: '测试客户', 简称: '测客', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '正常' })],
    )
    await corePool.query(
      `INSERT INTO folio.records (id, kind, code, fields) VALUES ('prod-1', 'products', 'FP-000001', $1::jsonb)`,
      [JSON.stringify({ 产品全名: '测试产品', 包装单位: '箱', 资料状态: '正常' })],
    )

    const stamp = await createFolioSigningAsset(corePool, {
      kind: 'stamp',
      stampType: 'shipping',
      name: '吉维尼发货专用章',
      entityId: 'ent-own-1',
      imageData: TINY_PNG,
      isDefault: true,
    })
    const mySig = await createFolioSigningAsset(corePool, {
      kind: 'signature',
      name: '用户签名',
      ownerAuthUserId: 'auth-user-1',
      imageData: TINY_PNG,
      isDefault: true,
    })
    const otherSig = await createFolioSigningAsset(corePool, {
      kind: 'signature',
      name: '他人签名',
      ownerAuthUserId: 'auth-other-2',
      imageData: TINY_PNG,
    })

    const sqlitePath = path.join(dir, 'formdesk.sqlite')
    const repository = createRepository({ sqlitePath })
    const user = repository.createUser({
      username: 'operator1',
      role: 'user',
      name: '制单员',
      phone: '13800000001',
      customerIds: [],
    })
    const admin = repository.listUsers().find((u) => u.role === 'admin')!
    const rawDb = new DatabaseSync(sqlitePath)
    rawDb.prepare('update users set auth_user_id = ? where id = ?').run('auth-user-1', user.id)
    rawDb.prepare('update users set auth_user_id = ? where id = ?').run('auth-admin-1', admin.id)
    rawDb.close()

    const adminSig = await createFolioSigningAsset(corePool, {
      kind: 'signature',
      name: '管理员签名',
      ownerAuthUserId: 'auth-admin-1',
      imageData: TINY_PNG,
      isDefault: true,
    })

    let capturedPickupLayers: Array<{ imageUrl: string }> = []
    const userApp = createApp(repository, {
      corePool,
      platformAuthMode: 'required',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-1',
        username: user.username,
        displayName: user.name,
        isPlatformAdmin: false,
      }),
    })
    const adminApp = createApp(repository, {
      corePool,
      platformAuthMode: 'required',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-admin-1',
        username: admin.username,
        displayName: admin.name,
        isPlatformAdmin: true,
      }),
      renderPdf: async (resolved) => {
        capturedPickupLayers = resolved.pickupDocument.signatureLayers.pickup
        return Buffer.from('%PDF-1.4 mock')
      },
    })

    // Non-admin user cannot fetch another user's personal signature image
    const forbidden = await request(userApp)
      .get(`/api/signing-presets/${otherSig.id}/image`)
      .set('Cookie', 'passauth_session=ok')
    expect(forbidden.status).toBe(403)

    // Non-admin user can fetch their own signature image
    const ownSigRes = await request(userApp)
      .get(`/api/signing-presets/${mySig.id}/image`)
      .set('Cookie', 'passauth_session=ok')
    expect(ownSigRes.status).toBe(200)

    // PDF export hydrates lightweight image URLs back to lossless data URLs
    const exportRes = await request(adminApp)
      .post('/api/document-export/pdf/pickup')
      .set('Cookie', 'passauth_session=ok')
      .send({
        draft: {
          serviceCompanyId: 'ent-own-1',
          customerId: 'ent-cust-1',
          productId: 'prod-1',
          upstreamCompanyName: '上游厂',
          pickupWarehouseName: '提货仓',
          originName: '上海',
          destinationName: '北京',
          receiverWarehouseName: '收货仓',
          receiverName: '张三',
          receiverPhone: '13800000002',
          receiverAddress: '地址',
          vehicleNumber: '沪A12345',
          vehicleType: '9.6米',
          driverName: '李四',
          driverPhone: '13800000003',
          driverIdCard: '110101199001011234',
          pickupDate: '2026-11-26',
          shippingDate: '2026-11-26',
          arrivalDate: '2026-11-27',
          fillDate: '2026-11-26',
          pickupTonnage: '10',
          deliveryTonnage: '10',
          pickupQuantity: '100',
          deliveryQuantity: '100',
          shipmentQuantity: '100',
          batch: 'B01',
          upstreamContractNumber: '',
          downstreamContractNumber: '',
          customerReceivingTime: '',
          pickupNotes: '',
          deliveryNotes: '',
          lineItems: [],
        },
        signatureLayers: {
          pickup: [
            {
              id: `auto-user-signature-pickup-${admin.id}`,
              presetId: adminSig.id,
              kind: 'signature',
              name: adminSig.name,
              imageUrl: `/trada/formdesk/api/signing-presets/${adminSig.id}/image?v=${adminSig.imageHash}`,
              x: 636,
              y: 37,
              width: 232,
              height: 84,
              rotation: -3,
            },
            {
              id: `auto-service-stamp-pickup-${stamp.id}`,
              presetId: stamp.id,
              kind: 'stamp',
              name: stamp.name,
              imageUrl: `/trada/formdesk/api/signing-presets/${stamp.id}/image?v=${stamp.imageHash}`,
              x: 307,
              y: -21,
              width: 252,
              height: 156,
              rotation: -6,
            },
          ],
          delivery: [],
        },
      })
    expect(exportRes.status).toBe(200)
    expect(capturedPickupLayers).toHaveLength(2)
    for (const layer of capturedPickupLayers) {
      expect(layer.imageUrl).toBe(TINY_PNG)
    }

    repository.close()
  })
})
