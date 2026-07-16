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

describe('PassAuth shared-tool session identity', () => {
  let directory = ''; let databasePath = ''; let repository: PlatformRepository
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'platform-session-identity-')); databasePath = join(directory, 'platform.sqlite'); repository = createRepository({ sqlitePath: databasePath }) })
  afterEach(async () => { repository.close(); await rm(directory, { force: true, recursive: true }) })
  async function account(status: 'active' | 'disabled' = 'active') { return repository.createAccount({ username: 'operator', passwordHash: hashPassword('correct-password'), status, displayName: 'Operator' }) }
  function app() { return createApp(repository, { internalToken: 'shared-tool-test-token' }) }

  it('returns minimal identity for a valid active session without a module grant', async () => {
    const user = await account()
    const agent = request.agent(app())
    await agent.post('/api/auth/login').send({ username: 'operator', password: 'correct-password' }).expect(200)
    const response = await agent.get('/internal/passauth/session-identity').set('x-trada-internal-token', 'shared-tool-test-token').expect(200)
    expect(response.body.identity).toEqual({ authUserId: user.id, username: 'operator', displayName: 'Operator', isPlatformAdmin: false, status: 'active' })
  })

  it('denies missing/invalid sessions, disabled accounts, and missing/wrong tokens', async () => {
    await account()
    const unauthenticated = request(app())
    await unauthenticated.get('/internal/passauth/session-identity').set('x-trada-internal-token', 'shared-tool-test-token').expect(401)
    await unauthenticated.get('/internal/passauth/session-identity').expect(401)
    await unauthenticated
      .get('/internal/passauth/session-identity')
      .set('x-trada-internal-token', 'wrong')
      .expect(PLATFORM_INTERNAL_AUTH_REJECTED_HEADER, '1')
      .expect(401)
    const agent = request.agent(app())
    await agent.post('/api/auth/login').send({ username: 'operator', password: 'correct-password' }).expect(200)
    const db = new DatabaseSync(databasePath)
    db.prepare("update shared_sessions set expires_at = '2000-01-01T00:00:00.000Z'").run()
    db.close()
    await agent.get('/internal/passauth/session-identity').set('x-trada-internal-token', 'shared-tool-test-token').expect(401)

    const freshAgent = request.agent(app())
    await freshAgent.post('/api/auth/login').send({ username: 'operator', password: 'correct-password' }).expect(200)
    const disabledDb = new DatabaseSync(databasePath)
    disabledDb.prepare("update shared_accounts set status = 'disabled' where username = 'operator'").run()
    disabledDb.close()
    await freshAgent.get('/internal/passauth/session-identity').set('x-trada-internal-token', 'shared-tool-test-token').expect(401)
  })

  it('returns identity when password change is only a reminder', async () => {
    await account()
    const agent = request.agent(app())
    await agent.post('/api/auth/login').send({ username: 'operator', password: 'correct-password' }).expect(200)
    const db = new DatabaseSync(databasePath)
    db.prepare("update shared_accounts set must_change_password = 1 where username = 'operator'").run()
    db.close()

    const response = await agent
      .get('/internal/passauth/session-identity')
      .set('x-trada-internal-token', 'shared-tool-test-token')
      .expect(200)
    expect(response.body.identity).toEqual({
      authUserId: expect.any(String),
      username: 'operator',
      displayName: 'Operator',
      isPlatformAdmin: false,
      status: 'active',
    })
  })
})
