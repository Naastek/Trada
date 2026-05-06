import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'

import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from './createApp'
import { createRepository, type Repository } from './repository'

let tempDir = ''
let repository: Repository

function databasePath() {
  return join(tempDir, 'test.sqlite')
}

function linkAuthUser(username: string, authUserId: string) {
  const db = new DatabaseSync(databasePath())
  db.prepare('update users set auth_user_id = ? where username = ?').run(authUserId, username)
  db.close()
}

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'formdesk-module-admin-'))
  repository = createRepository({ sqlitePath: databasePath() })
})

afterEach(async () => {
  repository.close()
  await rm(tempDir, { recursive: true, force: true })
})

describe('FormDesk internal platform admin routes', () => {
  it('rejects missing and wrong internal tokens', async () => {
    linkAuthUser('junyu', 'auth-user-junyu')
    const app = createApp(repository, { internalPlatformToken: 'internal-secret' })

    await request(app).get('/internal/platform/users/auth-user-junyu/profile').expect(401)
    await request(app)
      .get('/internal/platform/users/auth-user-junyu/profile')
      .set('X-Trada-Internal-Token', 'wrong-secret')
      .expect(401)
  })

  it('returns the FormDesk-owned display name in platform profiles', async () => {
    linkAuthUser('junyu', 'auth-user-junyu')
    const app = createApp(repository, { internalPlatformToken: 'internal-secret' })

    const response = await request(app)
      .get('/internal/platform/users/auth-user-junyu/profile')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)

    expect(response.body.profile).toMatchObject({
      authUserId: 'auth-user-junyu',
      username: 'junyu',
      displayName: '管理员',
    })
    expect(response.body.profile).not.toHaveProperty('phone')
    expect(response.body.profile).not.toHaveProperty('signatureImage')
  })

  it('exposes token-protected health for PassAuth connection diagnostics', async () => {
    const app = createApp(repository, { internalPlatformToken: 'internal-secret' })

    await request(app).get('/internal/platform/health').expect(401)

    const response = await request(app)
      .get('/internal/platform/health')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)

    expect(response.body).toEqual({ ok: true, moduleKey: 'formdesk' })
  })

  it('allows PassAuth to provision a minimal FormDesk profile without owning FormDesk-only fields', async () => {
    const app = createApp(repository, { internalPlatformToken: 'internal-secret' })

    const response = await request(app)
      .put('/internal/platform/users/auth-user-junyu/profile')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        username: 'johnson',
        password: 'bad-password',
        status: 'disabled',
        role: 'guest',
        name: '不应写入姓名',
        displayName: 'Johnson',
        phone: '13900000001',
        signatureImage: 'data:image/png;base64,updated',
        actorAuthUserId: 'auth-user-admin',
        actorUsername: 'admin',
        actorDisplayName: '平台管理员',
      })
      .expect(200)

    expect(repository.getUserByAuthUserId('auth-user-junyu')).toMatchObject({
      username: 'johnson',
      role: 'user',
      name: 'Johnson',
      phone: '',
      signatureImage: '',
    })
    expect(repository.authenticateUser('johnson', 'bad-password')).toBeNull()
    expect(response.body.profile).toMatchObject({
      authUserId: 'auth-user-junyu',
      username: 'johnson',
      displayName: 'Johnson',
      customerIds: [],
    })
    expect(response.body.profile).not.toHaveProperty('phone')
    expect(response.body.profile).not.toHaveProperty('signatureImage')
  })

  it('binds a matching legacy FormDesk user when PassAuth provisions a profile', async () => {
    const legacyUser = repository.getUserByUsername('junyu')
    expect(legacyUser).not.toBeNull()
    expect(repository.getUserByAuthUserId('auth-user-junyu')).toBeNull()
    const app = createApp(repository, { internalPlatformToken: 'internal-secret' })

    await request(app)
      .put('/internal/platform/users/auth-user-junyu/profile')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        username: 'junyu',
        displayName: '管理员 Johnson',
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(200)

    expect(repository.getUserByAuthUserId('auth-user-junyu')).toMatchObject({
      id: legacyUser?.id,
      username: 'junyu',
      role: 'admin',
      name: '管理员 Johnson',
    })
  })

  it('allows platform to update FormDesk customer permissions as module-owned fields', async () => {
    linkAuthUser('jessie', 'auth-user-jessie')
    const existingCustomerIds = repository.getUserByAuthUserId('auth-user-jessie')?.customerIds ?? []
    const customerIds = repository.listRecords('customers').slice(0, 2).map((customer) => customer.id)
    const app = createApp(repository, { internalPlatformToken: 'internal-secret' })

    const response = await request(app)
      .put('/internal/platform/users/auth-user-jessie/customer-permissions')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        customerIds,
        actorAuthUserId: 'auth-user-admin',
        actorUsername: 'admin',
        actorDisplayName: '平台管理员',
        role: 'admin',
        username: 'not-owned-by-formdesk-adapter',
      })
      .expect(200)

    expect(response.body.profile).toMatchObject({
      authUserId: 'auth-user-jessie',
      username: 'jessie',
      customerIds,
    })
    expect(repository.getUserByAuthUserId('auth-user-jessie')?.customerIds).toEqual(customerIds)
    expect(repository.getUserByAuthUserId('auth-user-jessie')?.username).toBe('jessie')
    expect(repository.listCustomerPermissionAuditLogs()).toEqual([
      expect.objectContaining({
        actorAuthUserId: 'auth-user-admin',
        actorUsername: 'admin',
        actorDisplayName: '平台管理员',
        targetAuthUserId: 'auth-user-jessie',
        targetUserId: 'user-jessie',
        oldCustomerIds: existingCustomerIds,
        newCustomerIds: customerIds,
      }),
    ])
  })

  it('lists customers for the PassAuth customer permission editor', async () => {
    const app = createApp(repository, { internalPlatformToken: 'internal-secret' })

    const response = await request(app)
      .get('/internal/platform/customers')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .expect(200)

    expect(response.body.customers.length).toBeGreaterThan(0)
    expect(response.body.customers[0]).toEqual(
      expect.objectContaining({
        id: expect.any(String),
        name: expect.any(String),
        shortName: expect.any(String),
        status: expect.any(String),
      }),
    )
    expect(response.body.customers[0]).not.toHaveProperty('phone')
    expect(response.body.customers[0]).not.toHaveProperty('customerIds')
  })

  it('keeps existing customer permissions unchanged when an invalid customer ID is submitted', async () => {
    linkAuthUser('jessie', 'auth-user-jessie')
    const existingCustomerIds = repository.listRecords('customers').slice(0, 1).map((customer) => customer.id)
    repository.setUserCustomerPermissionsByAuthUserId('auth-user-jessie', existingCustomerIds)
    const app = createApp(repository, { internalPlatformToken: 'internal-secret' })

    await request(app)
      .put('/internal/platform/users/auth-user-jessie/customer-permissions')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        customerIds: [...existingCustomerIds, 'customer-does-not-exist'],
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(400)

    expect(repository.getUserByAuthUserId('auth-user-jessie')?.customerIds).toEqual(existingCustomerIds)
  })

  it('rejects malformed customerIds without changing existing customer permissions', async () => {
    linkAuthUser('jessie', 'auth-user-jessie')
    const existingCustomerIds = repository.listRecords('customers').slice(0, 1).map((customer) => customer.id)
    const malformedPayloads = [
      {},
      { customerIds: 'customer-tastient' },
      { customerIds: [...existingCustomerIds, 123] },
    ]
    const app = createApp(repository, { internalPlatformToken: 'internal-secret' })

    for (const payload of malformedPayloads) {
      repository.setUserCustomerPermissionsByAuthUserId('auth-user-jessie', existingCustomerIds)

      await request(app)
        .put('/internal/platform/users/auth-user-jessie/customer-permissions')
        .set('X-Trada-Internal-Token', 'internal-secret')
        .send({
          ...payload,
          actorAuthUserId: 'auth-user-admin',
        })
        .expect(400)

      expect(repository.getUserByAuthUserId('auth-user-jessie')?.customerIds).toEqual(existingCustomerIds)
    }
  })

  it('requires an actor when PassAuth updates FormDesk customer permissions', async () => {
    linkAuthUser('jessie', 'auth-user-jessie')
    const existingCustomerIds = repository.getUserByAuthUserId('auth-user-jessie')?.customerIds ?? []
    const customerIds = repository.listRecords('customers').slice(0, 1).map((customer) => customer.id)
    const app = createApp(repository, { internalPlatformToken: 'internal-secret' })

    await request(app)
      .put('/internal/platform/users/auth-user-jessie/customer-permissions')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({ customerIds })
      .expect(400)

    expect(repository.getUserByAuthUserId('auth-user-jessie')?.customerIds).toEqual(existingCustomerIds)
    expect(repository.listCustomerPermissionAuditLogs()).toEqual([])
  })
})
