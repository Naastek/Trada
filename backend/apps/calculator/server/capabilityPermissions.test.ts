import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import request from 'supertest'
import { afterEach, expect, it } from 'vitest'
import { createApp } from './createApp.js'
import { createRepository } from './repository.js'

const servers = createTestServerRegistry()
const repositories: ReturnType<typeof createRepository>[] = []
const actor = { authUserId: 'capability-user', username: 'capability-user', displayName: '权限测试', isPlatformAdmin: false }
const token = 'isolated-capability-management-token'
const input = { currency: 'CNY', unit: 'ton', quantity: '1', purchasePrice: '10', purchaseTerms: { prepaymentDays: 0, annualRate: '0' }, salePrice: '12', saleTerms: { days: 0, annualRate: '0' }, costs: [] }
afterEach(async () => { await servers.closeAll(); for (const repository of repositories.splice(0)) repository.close() })

it('preserves default access and enforces a saved denial on the next request without changing another user', async () => {
  const repository = createRepository(':memory:'); repositories.push(repository)
  const options = { authOverride: actor, internalToken: token }
  const api = request(await servers.listen(createApp(repository, options)))
  await api.post('/api/calculate').send(input).expect(200)
  const endpoint = `/internal/platform/users/${actor.authUserId}/capabilities`
  const initial = await api.get(endpoint).query({ targetIsPlatformAdmin: false }).set('x-trada-internal-token', token).expect(200)
  expect(initial.body.version).toBe(0)
  expect(initial.body.effectivePermissionKeys).toContain('calculate')
  await api.put(endpoint).set('x-trada-internal-token', token).send({ version: 0, deniedKeys: ['calculate'], targetIsPlatformAdmin: false, actorAuthUserId: 'admin-test' }).expect(200)
  await api.post('/api/calculate').send(input).expect(403)
  await api.post('/api/calculations').send({ name: '不可绕过', input }).expect(403)
  expect(repository.list(actor.authUserId)).toEqual([])
  const other = request(await servers.listen(createApp(repository, { ...options, authOverride: { ...actor, authUserId: 'other-user' } })))
  await other.post('/api/calculate').send(input).expect(200)
})
