import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from './createApp.js'
import { createRepository, type Repository } from './repository.js'
import { createTestServerRegistry } from './testServer.js'

describe('Expenses rule backup API', () => {
  const testServers = createTestServerRegistry()
  let directory = ''
  let repository: Repository

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-backup-api-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
  })

  afterEach(async () => {
    await testServers.closeAll()
    repository.close()
    await rm(directory, { force: true, recursive: true })
  })

  it('creates and downloads a backup after a successful rule write', async () => {
    const api = request(await testServers.listen(createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'operator-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: true },
      ocrPage: async () => '',
    })))

    await api.put('/api/rules/item-types').send({ key: '出租车', original_key: '出租车', default_category: '交通费', keywords: ['出租车', '网约车', '客运'] }).expect(200)
    const listed = await api.get('/api/rules/backups').expect(200)
    expect(listed.body.backups).toEqual([expect.objectContaining({ reason: '保存开票项目：出租车', actorDisplayName: 'Operator' })])

    const downloaded = await api.get(`/api/rules/backups/${listed.body.backups[0].id}/download`).expect(200)
    const payload = JSON.parse(downloaded.text)
    expect(payload.item_types).toContainEqual(expect.objectContaining({ key: '出租车', keywords: ['出租车', '网约车', '客运'] }))
    expect(payload.effective_rules.categories.length).toBeGreaterThan(0)

    await api.post('/api/rules/import').send(payload).expect(200)
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key: '出租车', keywords: ['出租车', '网约车', '客运'] }))
    expect((await api.get('/api/rules/backups').expect(200)).body.backups).toHaveLength(2)
  })
})
