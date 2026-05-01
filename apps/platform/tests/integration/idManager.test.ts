import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { hashPassword } from '../../server/auth/password'
import { createApp } from '../../server/createApp'
import { createRepository, type PlatformRepository } from '../../server/db/repository'

let tempDir = ''
let repository: PlatformRepository

async function createTestRepository() {
  tempDir = await mkdtemp(join(tmpdir(), 'platform-id-manager-'))
  repository = createRepository({ sqlitePath: join(tempDir, 'platform.sqlite') })
}

async function createAccount(
  username: string,
  options: { password?: string; status?: 'active' | 'disabled'; isPlatformAdmin?: boolean } = {},
) {
  return repository.createAccount({
    username,
    passwordHash: hashPassword(options.password ?? 'correct-password'),
    status: options.status ?? 'active',
    isPlatformAdmin: options.isPlatformAdmin ?? false,
  })
}

async function login(agent: request.Agent, username: string, password = 'correct-password') {
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
}

beforeEach(async () => {
  await createTestRepository()
})

afterEach(async () => {
  repository.close()
  await rm(tempDir, { recursive: true, force: true })
})

describe('PassAuth account administration API', () => {
  it('allows a platform admin to list shared accounts with module grants', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    await repository.setModuleGrant(operator.id, 'formdesk', true)
    const app = createApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin')
    const response = await admin.get('/api/passauth/accounts').expect(200)

    expect(response.body.accounts).toEqual([
      expect.objectContaining({
        id: operator.id,
        username: 'operator',
        status: 'active',
        isPlatformAdmin: false,
        grants: [
          { accountId: operator.id, moduleKey: 'formdesk', enabled: true },
          { accountId: operator.id, moduleKey: 'stoka', enabled: false },
        ],
      }),
      expect.objectContaining({
        username: 'admin',
        isPlatformAdmin: true,
      }),
    ])
    expect(response.body.accounts[0]).not.toHaveProperty('passwordHash')
    expect(response.body.accounts[0]).not.toHaveProperty('password_hash')
  })

  it('rejects non-admin account listing', async () => {
    await createAccount('operator')
    const app = createApp(repository)
    const operator = request.agent(app)

    await login(operator, 'operator')

    await operator.get('/api/passauth/accounts').expect(403)
  })

  it('requires exact username confirmation before an admin password reset', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator', { password: 'old-password' })
    const app = createApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin')

    await admin
      .post(`/api/passauth/accounts/${operator.id}/password-reset`)
      .send({ newPassword: 'new-password', confirmation: 'wrong-name' })
      .expect(400)

    await request(app).post('/api/auth/login').send({ username: 'operator', password: 'old-password' }).expect(200)

    await admin
      .post(`/api/passauth/accounts/${operator.id}/password-reset`)
      .send({ newPassword: 'new-password', confirmation: 'operator' })
      .expect(200)

    await request(app).post('/api/auth/login').send({ username: 'operator', password: 'old-password' }).expect(401)
    await request(app).post('/api/auth/login').send({ username: 'operator', password: 'new-password' }).expect(200)
  })

  it('rejects an admin password reset targeting the current admin account', async () => {
    const currentAdmin = await createAccount('admin', { isPlatformAdmin: true, password: 'old-password' })
    const app = createApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin', 'old-password')

    await admin
      .post(`/api/passauth/accounts/${currentAdmin.id}/password-reset`)
      .send({ newPassword: 'new-password', confirmation: 'admin' })
      .expect(400)

    await request(app).post('/api/auth/login').send({ username: 'admin', password: 'old-password' }).expect(200)
    await request(app).post('/api/auth/login').send({ username: 'admin', password: 'new-password' }).expect(401)
  })

  it('allows a platform admin to disable a shared account and revoke sessions', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const app = createApp(repository)
    const admin = request.agent(app)
    const operatorAgent = request.agent(app)

    await login(admin, 'admin')
    await login(operatorAgent, 'operator')

    const response = await admin
      .patch(`/api/passauth/accounts/${operator.id}/status`)
      .send({ status: 'disabled', confirmation: 'operator' })
      .expect(200)

    expect(response.body.account).toMatchObject({
      id: operator.id,
      username: 'operator',
      status: 'disabled',
    })
    await operatorAgent.get('/api/auth/me').expect(200, { account: null })
  })

  it('rejects self-disable for the current platform admin', async () => {
    const currentAdmin = await createAccount('admin', { isPlatformAdmin: true })
    await createAccount('backup-admin', { isPlatformAdmin: true })
    const app = createApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin')

    await admin
      .patch(`/api/passauth/accounts/${currentAdmin.id}/status`)
      .send({ status: 'disabled', confirmation: 'admin' })
      .expect(400)

    expect(repository.getAccountById(currentAdmin.id)?.status).toBe('active')
    await admin.get('/api/auth/me').expect(200)
  })

  it('rejects disabling the last active platform admin', async () => {
    const currentAdmin = await createAccount('admin', { isPlatformAdmin: true })
    await createAccount('disabled-admin', { isPlatformAdmin: true, status: 'disabled' })
    const app = createApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin')

    await admin
      .patch(`/api/passauth/accounts/${currentAdmin.id}/status`)
      .send({ status: 'disabled', confirmation: 'admin' })
      .expect(400)

    expect(repository.getAccountById(currentAdmin.id)?.status).toBe('active')
  })

  it('does not expose PassAuth APIs for module-owned business permission updates', async () => {
    await createAccount('admin', { isPlatformAdmin: true })
    const operator = await createAccount('operator')
    const app = createApp(repository)
    const admin = request.agent(app)

    await login(admin, 'admin')
    await admin.get(`/api/passauth/accounts/${operator.id}/module-permissions`).expect(404)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/module-permissions/formdesk/profile`)
      .send({ displayName: 'bad', phone: '13900000000', signatureImage: 'data:image/png;base64,bad' })
      .expect(404)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/module-permissions/formdesk/customer-permissions`)
      .send({ customerIds: ['customer-a', 'customer-b'], confirmation: 'operator' })
      .expect(404)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/module-permissions/stoka/role`)
      .send({ role: 'admin', confirmation: 'operator' })
      .expect(404)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/module-permissions/stoka/module-permissions`)
      .send({ role: 'admin', confirmation: 'operator' })
      .expect(404)

    expect(repository.listModuleGrants(operator.id)).toEqual([
      { accountId: operator.id, moduleKey: 'formdesk', enabled: false },
      { accountId: operator.id, moduleKey: 'stoka', enabled: false },
    ])
    expect(repository.listAuditLogs()).toEqual([])
  })
})
