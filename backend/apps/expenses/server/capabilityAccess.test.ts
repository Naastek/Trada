import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { expect, it, vi } from 'vitest'
import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import { createApp } from './createApp.js'
import { createRepository } from './repository.js'

it('rejects revoked invoice recognition before parsing an upload and preserves separate batch creation', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'expenses-capability-'))
  const repository = createRepository({ sqlitePath: join(directory, 'test.sqlite') })
  const servers = createTestServerRegistry()
  const actor = { authUserId: 'member', username: 'member', displayName: 'Member', isPlatformAdmin: false }
  const recognize = vi.fn()
  try {
    const api = request(await servers.listen(createApp(repository, { storageDir: join(directory, 'uploads'), authOverride: actor, ocrPage: recognize })))
    repository.permissions.set(actor.authUserId, { deniedKeys: ['invoices.recognize'], version: 0, actorAuthUserId: 'admin', targetIsPlatformAdmin: false })
    await api.post('/api/batches/missing/items').set('Content-Type', 'multipart/form-data; boundary=invalid').send('invalid multipart').expect(403)
    expect(recognize).not.toHaveBeenCalled()
    await api.post('/api/batches').send({ title: '本地权限验收' }).expect(201)
    repository.permissions.set(actor.authUserId, { deniedKeys: ['batches.view'], version: 1, actorAuthUserId: 'admin', targetIsPlatformAdmin: false })
    await api.get('/api/batches').expect(403)
    await api.head('/api/batches').expect(403)
  } finally { await servers.closeAll(); repository.close(); rmSync(directory, { recursive: true, force: true }) }
})
