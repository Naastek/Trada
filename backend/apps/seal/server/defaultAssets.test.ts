import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ensureDefaultSealAssets } from './defaultAssets.js'
import { createRepository, type Repository, type SealActor } from './repository.js'

const admin: SealActor = {
  authUserId: 'auth-user-admin',
  username: 'admin',
  displayName: 'Admin',
  effectivePermissionKeys: ['asset.read', 'asset.stamp.manage'],
  role: 'admin',
}

const pngBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAHUlEQVQ4jWM4IiLynxLMMGrA/9EwEBkNA5FhEQYAPfvrEFFuGbUAAAAASUVORK5CYII=',
  'base64',
)

describe('default Seal assets', () => {
  let runtimeDir = ''
  let repository: Repository

  beforeEach(async () => {
    runtimeDir = await mkdtemp(join(tmpdir(), 'seal-default-assets-'))
    repository = createRepository({
      sqlitePath: join(runtimeDir, 'seal.sqlite'),
      storageDir: join(runtimeDir, 'files'),
    })
  })

  afterEach(async () => {
    repository.close()
    await rm(runtimeDir, { force: true, recursive: true })
  })

  it('does not seed demo stamps unless explicitly enabled', async () => {
    await ensureDefaultSealAssets(repository)

    expect(repository.listAssets(admin)).toEqual([])
  })

  it('seeds reference stamps idempotently when explicitly enabled', async () => {
    await ensureDefaultSealAssets(repository, true)
    await ensureDefaultSealAssets(repository, true)

    const stamps = repository.listAssets(admin).filter((asset) => asset.kind === 'stamp')

    expect(stamps.map((asset) => asset.name).sort()).toEqual([
      '合同专用章（测试）',
      '财务专用章（测试）',
      '骑缝测试章',
    ])
    expect(stamps.every((asset) => asset.widthPx > 0 && asset.heightPx > 0)).toBe(true)
  })

  it('keeps an intentionally emptied stamp library empty on later disabled startups', async () => {
    await ensureDefaultSealAssets(repository, true)
    for (const asset of repository.listAssets(admin)) {
      repository.deleteAsset(asset.id, admin)
    }

    await ensureDefaultSealAssets(repository, false)
    await ensureDefaultSealAssets(repository)

    expect(repository.listAssets(admin)).toEqual([])
  })

  it('preserves existing user stamps when demo seeding is disabled', async () => {
    const created = await repository.createAsset({
      buffer: pngBytes,
      kind: 'stamp',
      mimeType: 'image/png',
      name: '用户维护印章',
      originalName: 'user-stamp.png',
    }, admin)
    const existing = repository.setAssetEnabled(created.id, false, admin)
    const beforeStartup = repository.listAssets(admin)

    expect(beforeStartup).toEqual([existing])

    await ensureDefaultSealAssets(repository, false)
    expect(repository.listAssets(admin)).toEqual(beforeStartup)

    await ensureDefaultSealAssets(repository)
    expect(repository.listAssets(admin)).toEqual(beforeStartup)
  })

  it('does not overwrite an existing stamp when demo seeding is explicitly enabled', async () => {
    const existing = await repository.createAsset({
      buffer: pngBytes,
      kind: 'stamp',
      mimeType: 'image/png',
      name: '用户维护印章',
      originalName: 'user-stamp.png',
    }, admin)

    await ensureDefaultSealAssets(repository, true)

    expect(repository.listAssets(admin)).toEqual([existing])
  })
})
