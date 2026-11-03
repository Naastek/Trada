import request from 'supertest'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createIdManagerFixture } from './idManagerFixture'
import type { CapabilityState } from '../../server/capabilityAdminClient'
let fixture: ReturnType<typeof createIdManagerFixture>
beforeEach(async () => { fixture = createIdManagerFixture(); await fixture.setup() })
afterEach(async () => { await fixture.cleanup() })
it('isolates Folio permissions from unconfigured profile Apps and only lets administrators forward validated writes', async () => {
  await fixture.createAccount('admin', { isPlatformAdmin: true })
  const member = await fixture.createAccount('member')
  fixture.repository.setModuleGrant(member.id, 'folio', true)
  const state: CapabilityState = { catalog: [{ key: 'records.create', label: '新增资料', group: '资料' }], defaultPermissionKeys: ['records.create'], effectivePermissionKeys: ['records.create'], deniedKeys: [], version: 0, locked: false }
  const client = { get: vi.fn(async () => state), set: vi.fn(async () => ({ ...state, version: 1, deniedKeys: ['records.create'], effectivePermissionKeys: [] })) }
  const server = await fixture.createTestApp(fixture.repository, { capabilityAdminClient: client, moduleAdminClient: null })
  const admin = request.agent(server), ordinary = request.agent(server)
  await fixture.login(admin, 'admin'); await fixture.login(ordinary, 'member')
  const endpoint = `/api/passauth/accounts/${member.id}/capabilities/folio`
  await ordinary.get(endpoint).expect(403)
  await admin.get(endpoint).expect(200)
  expect(client.get).toHaveBeenCalledWith('folio', member.id, false)
  await admin.put(endpoint).send({ deniedKeys: ['records.create'], version: 0, unexpected: true }).expect(400)
  expect(client.set).not.toHaveBeenCalled()
  await admin.put(endpoint).send({ deniedKeys: ['records.create'], version: 0 }).expect(200)
  expect(client.set).toHaveBeenCalledWith('folio', member.id, expect.objectContaining({ targetIsPlatformAdmin: false, deniedKeys: ['records.create'], version: 0 }))
  await admin.get(`/api/passauth/accounts/${member.id}/capabilities/unknown`).expect(400)
})
