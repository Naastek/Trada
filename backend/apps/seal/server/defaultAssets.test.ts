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
  isPlatformAdmin: true,
}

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

  it('seeds reference stamps once when the public stamp library is empty', async () => {
    await ensureDefaultSealAssets(repository)
    await ensureDefaultSealAssets(repository)

    const stamps = repository.listAssets(admin).filter((asset) => asset.kind === 'stamp')

    expect(stamps.map((asset) => asset.name).sort()).toEqual([
      '合同专用章（测试）',
      '财务专用章（测试）',
      '骑缝测试章',
    ])
    expect(stamps.every((asset) => asset.widthPx > 0 && asset.heightPx > 0)).toBe(true)
  })
})
