import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MODULE_KEYS } from '@trada/shared/moduleAccess'
import { createApp } from '../../server/createApp'
import { hashSessionToken } from '../../server/auth/session'
import { createRepository, type PlatformRepository } from '../../server/db/repository'
import { createTestServerRegistry } from '../fixtures/testServer'

const servers = createTestServerRegistry()
let directory: string
let repository: PlatformRepository
let server: Awaited<ReturnType<typeof servers.listen>>
let admin: string
let target: string
let login: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'preview-api-fixture-'))
  repository = createRepository({ sqlitePath: join(directory, 'platform.sqlite') })
  admin = repository.createAccount({ username: 'preview-admin', passwordHash: 'unused-fixture', isPlatformAdmin: true }).id
  target = repository.createAccount({ username: 'preview-target', displayName: '示例用户', passwordHash: 'unused-fixture' }).id
  for (const key of MODULE_KEYS) repository.setModuleGrant(target, key, true)
  login = repository.createSession(admin)
  server = await servers.listen(createApp(repository))
})
afterEach(async () => { await servers.closeAll(); repository.close(); await rm(directory, { recursive: true, force: true }) })
async function launch() {
  const response = await request(server).post('/api/passauth/readonly-preview').set('Cookie', `passauth_session=${login}`).send({ targetAccountId: target }).expect(200)
  const cookies = response.headers['set-cookie'] as unknown as string[]
  const preview = cookies.find((cookie) => cookie.startsWith('passauth_readonly_preview='))!
  expect(preview).toMatch(/HttpOnly/)
  expect(preview).toMatch(/SameSite=Lax/)
  return `passauth_session=${login}; ${preview.split(';')[0]}`
}
describe('read-only preview HTTP lifecycle', () => {
  it('distinguishes anonymous login from residual preview cookies and permits cleanup without a live login', async () => {
    const anonymous = await request(server).get('/api/passauth/readonly-preview').expect(200)
    expect(anonymous.body).toMatchObject({ context: null, invalid: false, canStart: false, accounts: [], modules: [] })
    const cookie = (await launch()).split('; ').filter(part => part.startsWith('passauth_readonly_preview=')).join('; ')
    const residual = await request(server).get('/api/passauth/readonly-preview').set('Cookie', cookie).expect(200)
    expect(residual.body).toMatchObject({ context: null, invalid: true, canStart: false, accounts: [] })
    await request(server).post('/api/auth/login').set('Cookie', cookie).send({ username: 'synthetic', password: 'synthetic' }).expect(403)
    const exited = await request(server).delete('/api/passauth/readonly-preview').set('Cookie', cookie).expect(200)
    expect((exited.headers['set-cookie'] as unknown as string[]).some(value => value.startsWith('passauth_readonly_preview=;'))).toBe(true)
  })
  it('rejects delayed platform mutations carrying a preview ID after the preview cookie is cleared', async () => {
    await request(server).put(`/api/passauth/accounts/${target}/module-grants/seal`).set('Cookie', `passauth_session=${login}`).set('x-trada-preview-id', 'old-preview').send({ enabled: false }).expect(403)
    expect(repository.getModuleGrant(target, 'seal').enabled).toBe(true)
  })
  it('binds keepalive and real logout to the current preview and clears both cookies on logout', async () => {
    const cookie = await launch()
    const status = await request(server).get('/api/passauth/readonly-preview').set('Cookie', cookie).expect(200)
    await request(server).get('/api/auth/me').set('Cookie', cookie).set('x-trada-preview-id', 'old-preview').expect(403)
    await request(server).post('/api/auth/logout').set('Cookie', cookie).set('x-trada-preview-id', 'old-preview').expect(403)
    expect(repository.getAccountBySessionToken(login)?.id).toBe(admin)
    await request(server).get('/api/auth/me').set('Cookie', cookie).set('x-trada-preview-id', status.body.context.id).expect(200)
    const exited = await request(server).post('/api/auth/logout').set('Cookie', cookie).set('x-trada-preview-id', status.body.context.id).expect(200)
    const cookies = exited.headers['set-cookie'] as unknown as string[]
    expect(cookies.some(value => value.startsWith('passauth_readonly_preview=;'))).toBe(true)
    expect(cookies.some(value => value.startsWith('passauth_session=;'))).toBe(true)
    expect(repository.getAccountBySessionToken(login)).toBeNull()
    expect(repository.listAuditLogs().some(entry => entry.action === 'end_readonly_preview')).toBe(true)
  })
  it('keeps real actor separate and verifies target grants across every business app', async () => {
    const cookie = await launch()
    const status = await request(server).get('/api/passauth/readonly-preview').set('Cookie', cookie).expect(200)
    expect(status.body.context).toMatchObject({ actor: { accountId: admin }, target: { accountId: target }, readOnly: true })
    expect(status.headers['cache-control']).toBe('no-store')
    for (const key of MODULE_KEYS) {
      const result = await request(server).get(`/internal/passauth/module-access/${key}`).set('Cookie', cookie).expect(200)
      expect(result.body.access).toMatchObject({ accountId: target, isPlatformAdmin: false, readonlyPreview: { id: status.body.context.id, actor: { accountId: admin } } })
      repository.setModuleGrant(target, key, false)
      await request(server).get(`/internal/passauth/module-access/${key}`).set('Cookie', cookie).expect(403)
    }
  })
  it('rejects ordinary users, cross-session token reuse and legacy impersonation', async () => {
    await request(server).post('/api/passauth/readonly-preview').set('Cookie', `passauth_session=${repository.createSession(target)}`).send({ targetAccountId: admin }).expect(403)
    const cookie = await launch()
    await request(server).get('/internal/passauth/module-access/seal').set('Cookie', cookie.replace(login, repository.createSession(admin))).expect(403)
    const legacyToken = 'legacy-debug-token-fixture'
    const legacyDb = new DatabaseSync(join(directory, 'platform.sqlite'))
    legacyDb.prepare(
      `insert into permission_debug_sessions (id, actor_account_id, target_account_id, module_key, token_hash, created_at, expires_at, revoked_at)
       values ('legacy-dbg-1', ?, ?, 'seal', ?, '2026-01-01T00:00:00Z', '2099-01-01T00:00:00Z', null)`,
    ).run(admin, target, hashSessionToken(legacyToken))
    legacyDb.close()
    await request(server).get('/internal/passauth/module-access/seal').set('Cookie', `passauth_session=${login}; passauth_debug_seal=${legacyToken}`).expect(403)
  })
  it('denies platform mutations and credential endpoints, allows target-scoped PassAuth reads, then restores real identity', async () => {
    const cookie = await launch()
    const status = await request(server).get('/api/passauth/readonly-preview').set('Cookie', cookie).expect(200)
    const previewId = status.body.context.id as string
    await request(server).put(`/api/passauth/accounts/${target}/module-grants/seal`).set('Cookie', cookie).set('x-trada-preview-id', previewId).send({ enabled: false }).expect(403)
    await request(server).get('/api/passauth/accounts').set('Cookie', cookie).set('x-trada-preview-id', previewId).expect(403)
    await request(server).get('/api/auth/trusted-devices').set('Cookie', cookie).set('x-trada-preview-id', previewId).expect(403)
    await request(server).get(`/api/passauth/accounts/${target}/trusted-devices`).set('Cookie', cookie).set('x-trada-preview-id', previewId).expect(403)
    await request(server).get('/api/passauth/feishu-identities').set('Cookie', cookie).set('x-trada-preview-id', previewId).expect(200)
    expect(repository.getModuleGrant(target, 'seal').enabled).toBe(true)
    await request(server).delete('/api/passauth/readonly-preview').set('Cookie', cookie).expect(200)
    await request(server).get('/internal/passauth/module-access/seal').set('Cookie', cookie).expect(403)
    const actual = await request(server).get('/internal/passauth/module-access/label').set('Cookie', `passauth_session=${login}`).expect(200)
    expect(actual.body.access.accountId).toBe(admin)
    expect(repository.listAuditLogs().filter((entry) => entry.action === 'end_readonly_preview')).toHaveLength(1)
  })
  it('fails closed on expiration while preserving the exit operation', async () => {
    const cookie = await launch()
    const db = new DatabaseSync(join(directory, 'platform.sqlite'))
    db.prepare("update readonly_preview_sessions set expires_at='2000-01-01T00:00:00Z'").run(); db.close()
    const status = await request(server).get('/api/passauth/readonly-preview').set('Cookie', cookie).expect(200)
    expect(status.body.invalid).toBe(true)
    await request(server).get('/internal/passauth/module-access/seal').set('Cookie', cookie).expect(403)
    await request(server).delete('/api/passauth/readonly-preview').set('Cookie', cookie).expect(200)
  })
  it('keeps CSRF origin enforcement on preview state changes', async () => {
    await request(server).post('/api/passauth/readonly-preview').set('Cookie', `passauth_session=${login}`).set('Origin', 'https://untrusted.invalid').send({ targetAccountId: target }).expect(403)
    expect(repository.listAuditLogs().filter((entry) => entry.action === 'start_readonly_preview')).toHaveLength(0)
  })
})
