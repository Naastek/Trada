import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { newDb } from 'pg-mem'
import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createFolioSigningAsset,
  createFolioSigningAssetFolder,
  ensureCoreSchema,
} from '@trada/core-db/signing-assets'
import { createApp } from './createApp.js'
import { createRepository } from './repository.js'

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('Seal Core PG signing assets integration', () => {
  it('serves unified Folio folders, stamps, and personal signatures through Seal APIs', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'seal-core-signing-'))
    tempDirs.push(dir)
    const mem = newDb()
    const { Pool } = mem.adapters.createPg()
    const corePool = new Pool()
    await ensureCoreSchema(corePool)

    const folder = await createFolioSigningAssetFolder(corePool, { id: 'folder-feishu-99', name: '亚太公司' })
    const stamp = await createFolioSigningAsset(corePool, {
      id: 'ver-feishu-99',
      assetId: 'asset-feishu-99',
      kind: 'stamp',
      name: '亚太合同章',
      folderId: folder.id,
      imageData: TINY_PNG,
    })
    const sigAlice = await createFolioSigningAsset(corePool, {
      kind: 'signature',
      name: 'Alice签名',
      ownerAuthUserId: 'auth-alice',
      imageData: TINY_PNG,
    })
    await createFolioSigningAsset(corePool, {
      kind: 'signature',
      name: 'Bob签名',
      ownerAuthUserId: 'auth-bob',
      imageData: TINY_PNG,
    })

    const repository = createRepository({
      sqlitePath: path.join(dir, 'seal.sqlite'),
      storageDir: path.join(dir, 'files'),
    })
    repository.provisionPlatformUserProfile('auth-alice', {
      username: 'alice',
      displayName: 'Alice',
      role: 'operator',
      status: 'active',
    })

    const app = createApp(repository, {
      corePool,
      authOverride: {
        authUserId: 'auth-alice',
        username: 'alice',
        displayName: 'Alice',
        role: 'operator',
        isPlatformAdmin: false,
      },
    })

    const boot = await request(app).get('/api/bootstrap')
    expect(boot.status).toBe(200)
    expect(boot.body.assetFolders.map((f: { id: string }) => f.id)).toEqual(['folder-feishu-99'])
    expect(boot.body.assets.map((a: { id: string }) => a.id).sort()).toEqual([stamp.id, sigAlice.id].sort())

    const imgRes = await request(app).get(`/api/assets/${stamp.id}/image`)
    expect(imgRes.status).toBe(200)
    expect(imgRes.headers['content-type']).toContain('image/png')

    repository.close()
  })
})
