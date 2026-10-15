import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import { createApp } from './createApp.js'
import { MemoryProfileRepository } from './profileRepository.js'
import { MemoryRicherBusinessRepository } from './businessRepository.js'
import { MemoryDocumentStorage } from './documentStorage.js'

const servers = createTestServerRegistry()
afterEach(() => servers.closeAll())
describe('Richer preview HTTP boundary', () => {
  it('requires both existing profiles, retains the target role and blocks private or mutating endpoints', async () => {
    const profiles = new MemoryProfileRepository()
    const actor = { authUserId: 'admin', displayName: '管理员' }
    await profiles.provision({ authUserId: 'target', displayName: '目标业务员', defaultRole: 'sales', targetIsPlatformAdmin: false, actor })
    const provision = vi.spyOn(profiles, 'provision')
    const app = await servers.listen(createApp({ profileRepository: profiles, businessRepository: new MemoryRicherBusinessRepository(), documentStorage: new MemoryDocumentStorage(), auth: { platformAuthMode: 'required', verifyPlatformAccess: async () => ({ moduleKey: 'richer', accountId: 'target', username: 'target', isPlatformAdmin: false, readonlyPreview: { id: 'preview', readOnly: true, expiresAt: new Date(Date.now() + 900000).toISOString(), actor: { accountId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true }, target: { accountId: 'target', username: 'target', displayName: '目标业务员' } } }) } }))
    const headers = { Cookie: 'passauth_session=synthetic; passauth_readonly_preview=synthetic', 'x-trada-preview-id': 'preview' }
    await request(app).get('/api/bootstrap').set(headers).expect(403)
    expect(provision).not.toHaveBeenCalled()
    await profiles.provision({ authUserId: 'admin', displayName: '管理员', defaultRole: 'admin', targetIsPlatformAdmin: true, actor })
    provision.mockClear()
    const boot = await request(app).get('/api/bootstrap').set(headers).expect(200)
    expect(boot.body.actor).toMatchObject({ authUserId: 'target', role: 'sales', isPlatformAdmin: false })
    for (const path of ['/api/input-drafts', '/api/api-settings', '/api/unknown-read']) await request(app).get(path).set(headers).expect(403)
    await request(app).post('/api/trade-deals').set(headers).send({}).expect(403)
    expect(provision).not.toHaveBeenCalled()
  })
})
