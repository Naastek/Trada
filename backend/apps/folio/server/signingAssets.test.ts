import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { newDb } from 'pg-mem'
import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'
import { createCoreFolioApp } from './createCoreApp.js'
import { PostgresFolioRepository } from './postgresRepository.js'

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

async function createTestApp(actorOverride: { authUserId: string; displayName: string; isPlatformAdmin: boolean; canEdit: boolean }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'folio-signing-api-'))
  tempDirs.push(dir)
  const mem = newDb()
  const { Pool } = mem.adapters.createPg()
  const pool = new Pool()
  const repository = new PostgresFolioRepository(pool, { storageDir: dir })
  await repository.init()
  const app = createCoreFolioApp(repository, {
    authOverride: actorOverride,
    actorDirectory: async () => [
      { id: 'admin-1', displayName: '管理员', isPlatformAdmin: true },
      { id: 'user-a', displayName: '张三', isPlatformAdmin: false },
      { id: 'user-b', displayName: '李四', isPlatformAdmin: false },
    ],
  })
  return { app, repository }
}

describe('Folio signing assets API', () => {
  it('enforces RBAC: admins see all signatures and manage stamps; regular users only manage own signatures', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'folio-signing-shared-'))
    tempDirs.push(dir)
    const mem = newDb()
    const { Pool } = mem.adapters.createPg()
    const pool = new Pool()
    const repository = new PostgresFolioRepository(pool, { storageDir: dir })
    await repository.init()

    const directory = async () => [
      { id: 'admin-1', displayName: '管理员', isPlatformAdmin: true },
      { id: 'user-a', displayName: '张三', isPlatformAdmin: false },
      { id: 'user-b', displayName: '李四', isPlatformAdmin: false },
    ]
    const adminApp = createCoreFolioApp(repository, {
      authOverride: { authUserId: 'admin-1', displayName: '管理员', isPlatformAdmin: true, canEdit: true },
      actorDirectory: directory,
    })
    const userAApp = createCoreFolioApp(repository, {
      authOverride: { authUserId: 'user-a', displayName: '张三', isPlatformAdmin: false, canEdit: false },
      actorDirectory: directory,
    })
    const userBApp = createCoreFolioApp(repository, {
      authOverride: { authUserId: 'user-b', displayName: '李四', isPlatformAdmin: false, canEdit: false },
      actorDirectory: directory,
    })

    // Admin creates folder & public stamp
    const folderRes = await request(adminApp).post('/api/signing-asset-folders').send({ name: '总部' })
    expect(folderRes.status).toBe(201)
    const folderId = folderRes.body.folder.id

    const stampRes = await request(adminApp).post('/api/signing-assets').send({
      kind: 'stamp',
      name: '总部公章',
      folderId,
      imageData: TINY_PNG_DATA_URL,
      isDefault: true,
    })
    expect(stampRes.status).toBe(201)
    const stampId = stampRes.body.asset.id

    // Regular user cannot create stamp
    const forbiddenStamp = await request(userAApp).post('/api/signing-assets').send({
      kind: 'stamp',
      name: '越权印章',
      imageData: TINY_PNG_DATA_URL,
    })
    expect(forbiddenStamp.status).toBe(403)

    // User A and User B create their own signatures
    const sigA = await request(userAApp).post('/api/signing-assets').send({
      kind: 'signature',
      name: '张三签名',
      imageData: TINY_PNG_DATA_URL,
    })
    expect(sigA.status).toBe(201)
    expect(sigA.body.asset.ownerAuthUserId).toBe('user-a')

    const sigB = await request(userBApp).post('/api/signing-assets').send({
      kind: 'signature',
      name: '李四签名',
      imageData: TINY_PNG_DATA_URL,
    })
    expect(sigB.status).toBe(201)

    // User A sees public stamp + own signature, NOT User B's signature
    const listA = await request(userAApp).get('/api/signing-assets')
    expect(listA.status).toBe(200)
    expect(listA.body.assets.map((a: { id: string }) => a.id).sort()).toEqual([stampId, sigA.body.asset.id].sort())

    // User A cannot fetch User B's signature image
    const forbiddenImg = await request(userAApp).get(`/api/signing-assets/${sigB.body.asset.id}/image`)
    expect(forbiddenImg.status).toBe(403)

    // Admin sees public stamp + BOTH signatures and owner directory
    const listAdmin = await request(adminApp).get('/api/signing-assets')
    expect(listAdmin.status).toBe(200)
    expect(listAdmin.body.assets.map((a: { id: string }) => a.id).sort()).toEqual(
      [stampId, sigA.body.asset.id, sigB.body.asset.id].sort(),
    )
    expect(listAdmin.body.owners).toHaveLength(3)

    // Image endpoint returns PNG bytes
    const imgRes = await request(userAApp).get(`/api/signing-assets/${stampId}/image`)
    expect(imgRes.status).toBe(200)
    expect(imgRes.headers['content-type']).toContain('image/png')
  })

  it('supports replacing image version and deleting asset', async () => {
    const { app } = await createTestApp({ authUserId: 'admin-1', displayName: '管理员', isPlatformAdmin: true, canEdit: true })
    const created = await request(app).post('/api/signing-assets').send({
      kind: 'stamp',
      name: '合同章',
      imageData: TINY_PNG_DATA_URL,
    })
    expect(created.status).toBe(201)

    const replaced = await request(app)
      .post(`/api/signing-assets/${created.body.asset.id}/replacement`)
      .send({ imageData: TINY_PNG_DATA_URL, defaultRotation: 90 })
    expect(replaced.status).toBe(200)
    expect(replaced.body.asset.assetId).toBe(created.body.asset.assetId)
    expect(replaced.body.asset.defaultRotation).toBe(90)

    const del = await request(app).delete(`/api/signing-assets/${replaced.body.asset.id}`)
    expect(del.status).toBe(200)
    expect(del.body.deletedVersionIds).toHaveLength(2)
  })
})
