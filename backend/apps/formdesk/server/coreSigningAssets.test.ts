import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { newDb } from 'pg-mem'
import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'
import { createFolioSigningAsset } from '@trada/core-db/signing-assets'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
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

  it('aligns sibling duplicate-entity shipping stamp onto visible same-name service company without leaking hidden company stamps', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'formdesk-core-signing-dup-entity-'))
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
      `INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('fe-giverny-orig', 'entities', 'FE-000002', $1::jsonb),
        ('fe-giverny-dup', 'entities', 'FE-000023', $2::jsonb),
        ('fe-hidden-other', 'entities', 'FE-000099', $3::jsonb),
        ('ent-cust-1', 'entities', 'FE-000010', $4::jsonb),
        ('prod-ziweiyi', 'products', 'FP-000003', $5::jsonb)`,
      [
        JSON.stringify({ 全名: '吉维尼（上海）实业发展有限公司', 简称: '吉维尼', 主体用途: ['往来主体', '我方主体'], 往来角色: ['供应商'], 资料状态: '正常' }),
        JSON.stringify({ 全名: '吉维尼（上海）实业发展有限公司', 简称: '吉维尼', 主体用途: ['我方主体'], 资料状态: '正常' }),
        JSON.stringify({ 全名: '隐藏主体有限公司', 简称: '隐藏主体', 主体用途: ['我方主体'], 资料状态: '正常' }),
        JSON.stringify({ 全名: '测试客户有限公司', 简称: '测客', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '正常' }),
        JSON.stringify({ 产品全名: '紫维艺起酥油 16KG/箱', 产品名称: '紫维艺起酥油', 规格名称: '16 kg/箱', 包装单位: '箱', 资料状态: '正常' }),
      ],
    )

    const givernyStamp = await createFolioSigningAsset(corePool, {
      kind: 'stamp',
      stampType: 'shipping',
      name: '吉维尼业务章',
      entityId: 'fe-giverny-orig',
      imageData: TINY_PNG,
      isDefault: false,
    })
    const hiddenStamp = await createFolioSigningAsset(corePool, {
      kind: 'stamp',
      stampType: 'shipping',
      name: '隐藏主体发货章',
      entityId: 'fe-hidden-other',
      imageData: TINY_PNG,
      isDefault: false,
    })

    const sqlitePath = path.join(dir, 'formdesk.sqlite')
    const repository = createRepository({ sqlitePath })
    const admin = repository.listUsers().find((u) => u.role === 'admin')!
    const operator = repository.createUser({
      username: 'lizizhao-dup-test',
      role: 'user',
      name: '李子钊',
      phone: '',
      customerIds: [],
    })
    const rawDb = new DatabaseSync(sqlitePath)
    rawDb.prepare('update users set auth_user_id = ? where id = ?').run('auth-lizizhao-dup', operator.id)
    rawDb.prepare('insert into user_customer_permissions (user_id, customer_id) values (?, ?)').run(operator.id, 'ent-cust-1')
    // Restrict FE-000002 (stamp owner) and FE-000099 (other company) to admin only; FE-000023 remains visible to operator
    rawDb
      .prepare('insert into master_data_visibility_configurations (resource_type, record_id, user_ids) values (?, ?, ?), (?, ?, ?)')
      .run(
        'serviceCompanies',
        'fe-giverny-orig',
        JSON.stringify([admin.id]),
        'serviceCompanies',
        'fe-hidden-other',
        JSON.stringify([admin.id]),
      )
    rawDb.close()

    let capturedPickupLayers: Array<{ presetId?: string; imageUrl: string }> = []
    let capturedProductName = ''
    let capturedProductSpec = ''
    const app = createApp(repository, {
      corePool,
      platformAuthMode: 'required',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-lizizhao-dup',
        username: operator.username,
        displayName: operator.name,
        isPlatformAdmin: false,
      }),
      renderPdf: async (resolved) => {
        capturedPickupLayers = resolved.pickupDocument.signatureLayers.pickup
        capturedProductName = resolved.pickupDocument.lineItems[0]?.productName ?? ''
        capturedProductSpec = resolved.pickupDocument.lineItems[0]?.productSpecification ?? ''
        return Buffer.from('%PDF-1.4 dup-entity-ok')
      },
    })

    const boot = await request(app).get('/api/bootstrap').set('Cookie', 'passauth_session=ok')
    expect(boot.status).toBe(200)
    expect(boot.body.masterData.serviceCompanies.map((c: { id: string }) => c.id)).toEqual(['fe-giverny-dup'])

    const mappedGivernyStamp = boot.body.signingPresets.find((p: { id: string }) => p.id === givernyStamp.id)
    expect(mappedGivernyStamp).toBeTruthy()
    expect(mappedGivernyStamp.serviceCompanyId).toBe('fe-giverny-dup')
    expect(boot.body.signingPresets.some((p: { id: string }) => p.id === hiddenStamp.id)).toBe(false)

    const draft = {
      serviceCompanyId: 'fe-giverny-dup',
      pickupServiceCompanyId: 'fe-giverny-dup',
      deliveryServiceCompanyId: 'fe-giverny-dup',
      customerId: 'ent-cust-1',
      productId: 'prod-ziweiyi',
      upstreamCompanyName: '星双耀食品供应链有限公司',
      pickupWarehouseName: '天津仓',
      originName: '天津',
      destinationName: '上海',
      receiverWarehouseName: '上海仓',
      receiverName: '张三',
      receiverPhone: '13800000002',
      receiverAddress: '地址',
      vehicleNumber: '津C56831',
      vehicleType: '9.6米',
      driverName: '王志强',
      driverPhone: '13936560143',
      driverIdCard: '232325198301044010',
      pickupDate: '2026-11-29',
      shippingDate: '2026-11-29',
      arrivalDate: '2026-11-30',
      fillDate: '2026-11-28',
      pickupTonnage: '14.4吨',
      deliveryTonnage: '14.4吨',
      pickupQuantity: '900',
      deliveryQuantity: '900',
      shipmentQuantity: '900',
      batch: '',
      upstreamContractNumber: '2026112003',
      downstreamContractNumber: '',
      customerReceivingTime: '',
      pickupNotes: '随货coa',
      deliveryNotes: '',
      lineItems: [],
    }

    const resolveRes = await request(app)
      .post('/api/document/resolve')
      .set('Cookie', 'passauth_session=ok')
      .send({ draft, signatureLayers: { pickup: [], delivery: [] } })
    expect(resolveRes.status).toBe(200)
    expect(resolveRes.body.pickupDocument.lineItems[0].productName).toBe('紫维艺起酥油')
    expect(resolveRes.body.pickupDocument.lineItems[0].productSpecification).toBe('16 kg/箱')
    expect(resolveRes.body.pickupDocument.signatureLayers.pickup.some((l: { name: string }) => l.name === '吉维尼业务章')).toBe(true)

    const exportRes = await request(app)
      .post('/api/document-export/pdf/pickup')
      .set('Cookie', 'passauth_session=ok')
      .send({ draft, signatureLayers: { pickup: [], delivery: [] } })
    expect(exportRes.status).toBe(200)
    expect(capturedProductName).toBe('紫维艺起酥油')
    expect(capturedProductSpec).toBe('16 kg/箱')
    expect(capturedPickupLayers.some((l) => l.imageUrl === TINY_PNG)).toBe(true)

    repository.close()
  })
})
