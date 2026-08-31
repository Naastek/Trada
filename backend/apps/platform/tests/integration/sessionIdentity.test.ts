import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PLATFORM_INTERNAL_AUTH_REJECTED_HEADER } from '@trada/shared/moduleAccess'
import { hashPassword } from '../../server/auth/password'
import { createApp } from '../../server/createApp'
import { createRepository, type PlatformRepository } from '../../server/db/repository'
import { createTestServerRegistry } from '../fixtures/testServer'

describe('PassAuth shared-tool session identity', () => {
  let directory = ''; let databasePath = ''; let repository: PlatformRepository
  const testServerRegistry = createTestServerRegistry()
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'platform-session-identity-')); databasePath = join(directory, 'platform.sqlite'); repository = createRepository({ sqlitePath: databasePath }) })
  afterEach(async () => { await testServerRegistry.closeAll(); repository.close(); await rm(directory, { force: true, recursive: true }) })
  async function account(status: 'active' | 'disabled' = 'active') { return repository.createAccount({ username: 'operator', passwordHash: hashPassword('correct-password'), status, displayName: 'Operator' }) }
  async function app() { return testServerRegistry.listen(createApp(repository, { internalToken: 'shared-tool-test-token' })) }

  it('returns minimal identity for a valid active session without a module grant', async () => {
    const user = await account()
    const agent = request.agent(await app())
    await agent.post('/api/auth/login').send({ username: 'operator', password: 'correct-password' }).expect(200)
    const response = await agent.get('/internal/passauth/session-identity').set('x-trada-internal-token', 'shared-tool-test-token').expect(200)
    expect(response.body.identity).toEqual({ authUserId: user.id, username: 'operator', displayName: 'Operator', isPlatformAdmin: false, status: 'active' })
  })

  it('denies missing/invalid sessions, disabled accounts, and missing/wrong tokens', async () => {
    await account()
    const unauthenticated = request(await app())
    await unauthenticated.get('/internal/passauth/session-identity').set('x-trada-internal-token', 'shared-tool-test-token').expect(401)
    await unauthenticated.get('/internal/passauth/session-identity').expect(401)
    await unauthenticated
      .get('/internal/passauth/session-identity')
      .set('x-trada-internal-token', 'wrong')
      .expect(PLATFORM_INTERNAL_AUTH_REJECTED_HEADER, '1')
      .expect(401)
    const agent = request.agent(await app())
    await agent.post('/api/auth/login').send({ username: 'operator', password: 'correct-password' }).expect(200)
    const db = new DatabaseSync(databasePath)
    db.prepare("update shared_sessions set expires_at = '2000-01-01T00:00:00.000Z'").run()
    db.close()
    await agent.get('/internal/passauth/session-identity').set('x-trada-internal-token', 'shared-tool-test-token').expect(401)

    const freshAgent = request.agent(await app())
    await freshAgent.post('/api/auth/login').send({ username: 'operator', password: 'correct-password' }).expect(200)
    const disabledDb = new DatabaseSync(databasePath)
    disabledDb.prepare("update shared_accounts set status = 'disabled' where username = 'operator'").run()
    disabledDb.close()
    await freshAgent.get('/internal/passauth/session-identity').set('x-trada-internal-token', 'shared-tool-test-token').expect(401)
  })

  it('denies shared-tool identity until a temporary password is changed', async () => {
    await account()
    const agent = request.agent(await app())
    await agent.post('/api/auth/login').send({ username: 'operator', password: 'correct-password' }).expect(200)
    const db = new DatabaseSync(databasePath)
    db.prepare("update shared_accounts set must_change_password = 1 where username = 'operator'").run()
    db.close()

    const response = await agent
      .get('/internal/passauth/session-identity')
      .set('x-trada-internal-token', 'shared-tool-test-token')
      .expect(401)
    expect(response.body).toEqual({ message: '请先在 PassAuth 修改临时密码' })
  })

  it('lists only active ordinary users with the requested module enabled for trusted services', async () => {
    const enabled = await account()
    repository.setModuleGrant(enabled.id, 'formdesk', true)
    const disabled = repository.createAccount({
      username: 'disabled-user',
      passwordHash: hashPassword('correct-password'),
      status: 'disabled',
      displayName: 'Disabled',
    })
    repository.setModuleGrant(disabled.id, 'formdesk', true)
    const ungranted = repository.createAccount({
      username: 'ungranted-user',
      passwordHash: hashPassword('correct-password'),
      status: 'active',
      displayName: 'Ungranted',
    })
    const admin = repository.createAccount({
      username: 'platform-admin',
      passwordHash: hashPassword('correct-password'),
      status: 'active',
      displayName: 'Admin',
      isPlatformAdmin: true,
    })
    repository.setModuleGrant(admin.id, 'formdesk', true)

    const response = await request(await app())
      .get('/internal/passauth/module-users/formdesk')
      .set('x-trada-internal-token', 'shared-tool-test-token')
      .expect(200)

    expect(response.body.accounts).toEqual([
      { id: enabled.id, username: 'operator', displayName: 'Operator' },
    ])
    expect(response.body.accounts).not.toContainEqual(expect.objectContaining({ id: ungranted.id }))
    const includingAdmins = await request(await app())
      .get('/internal/passauth/module-users/seal?includePlatformAdmins=true')
      .set('x-trada-internal-token', 'shared-tool-test-token')
      .expect(200)
    expect(includingAdmins.body.accounts).toEqual([
      { id: admin.id, username: 'platform-admin', displayName: 'Admin', isPlatformAdmin: true },
    ])
    await request(await app()).get('/internal/passauth/module-users/formdesk').expect(401)
  })
})
