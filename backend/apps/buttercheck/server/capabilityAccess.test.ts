import request from 'supertest'
import { expect, it } from 'vitest'
import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import { createApp } from './createApp.js'
import { createRepository } from './repository.js'
import { EvidenceStore } from './evidenceStore.js'

it('enforces permission changes in the existing session before scheduling or exposing tasks', async () => {
  const repository = createRepository()
  const store = new EvidenceStore()
  const servers = createTestServerRegistry()
  const actor = { authUserId: 'member', username: 'member', displayName: 'Member', isPlatformAdmin: false, sessionId: 'local-session' }
  let scheduled = 0
  try {
    const api = request(await servers.listen(createApp(repository, { store, authOverride: actor, queue: { schedule: () => { scheduled++ } } })))
    repository.permissions.set(actor.authUserId, { deniedKeys: ['tasks.create'], version: 0, actorAuthUserId: 'admin', targetIsPlatformAdmin: false })
    await api.post('/api/tasks').send({}).expect(403)
    await api.post('/api/session/start').send({}).expect(403)
    expect(scheduled).toBe(0)
    repository.permissions.set(actor.authUserId, { deniedKeys: ['tasks.view'], version: 1, actorAuthUserId: 'admin', targetIsPlatformAdmin: false })
    await api.get('/api/tasks').expect(403)
    await api.head('/api/tasks').expect(403)
    const response = await api.get('/api/bootstrap').expect(200)
    expect(response.body.tasks).toEqual([])
  } finally { await servers.closeAll(); repository.close(); store.clear() }
})
