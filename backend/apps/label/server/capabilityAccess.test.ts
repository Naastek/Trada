import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import request from 'supertest'
import { afterEach, it } from 'vitest'
import { createRepository } from './repository.js'
import { createApp } from './createApp.js'
const servers = createTestServerRegistry()
const repositories: ReturnType<typeof createRepository>[] = []
afterEach(async () => { await servers.closeAll(); for (const repository of repositories.splice(0)) repository.close() })
it('rechecks print and template permissions on every direct request', async () => {
  const repository = createRepository(':memory:'); repositories.push(repository)
  const actor = { authUserId: 'member', username: 'member', displayName: '测试', isPlatformAdmin: false }
  const api = request(await servers.listen(createApp(repository, { authOverride: actor })))
  await api.post('/api/print-authorizations').expect(200)
  const key = repository.permissions.get(actor.authUserId).catalog.find(item => item.key.includes('print'))!.key
  repository.permissions.set(actor.authUserId, { version: 0, deniedKeys: [key], targetIsPlatformAdmin: false, actorAuthUserId: 'admin' })
  await api.post('/api/print-authorizations').expect(403)
  await api.get('/api/template').expect(200)
  await api.get('/internal/platform/users/member/capabilities?targetIsPlatformAdmin=false').expect(401)
})
