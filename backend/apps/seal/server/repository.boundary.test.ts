import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, it } from 'vitest'

import { createRepository } from './repository.js'

it('preserves a Seal profile across repeated initialization and keeps detached methods bound', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'seal-repository-boundary-'))
  const options = { sqlitePath: join(directory, 'seal.sqlite'), storageDir: join(directory, 'files') }
  let repository = createRepository(options)
  try {
    const { provisionPlatformUserProfile, getProfileByAuthUserId, listProfiles } = repository
    const created = provisionPlatformUserProfile('auth-user-boundary', {
      username: 'boundary-user',
      displayName: '用户维护的名称',
    })
    expect(getProfileByAuthUserId(created.authUserId)?.displayName).toBe('用户维护的名称')
    expect(listProfiles()).toEqual(expect.arrayContaining([
      expect.objectContaining({ authUserId: created.authUserId }),
    ]))

    repository.close()
    repository = createRepository(options)
    expect(repository.getProfileByAuthUserId(created.authUserId)?.displayName).toBe('用户维护的名称')
    repository.close()
    repository = createRepository(options)
    expect(repository.listProfiles().filter((profile) => profile.authUserId === created.authUserId)).toHaveLength(1)
  } finally {
    repository.close()
    await rm(directory, { recursive: true, force: true })
  }
})
