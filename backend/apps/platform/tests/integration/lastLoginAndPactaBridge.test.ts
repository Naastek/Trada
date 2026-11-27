import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { hashPassword } from '../../server/auth/password'
import { createApp } from '../../server/createApp'
import { createRepository, type PlatformRepository } from '../../server/db/repository'
import { createHttpModuleAdminClient } from '../../server/moduleAdminClient'
import { createTestServerRegistry } from '../fixtures/testServer'

let tempDir = ''
let repository: PlatformRepository
const servers = createTestServerRegistry()

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'platform-last-login-pacta-'))
  repository = createRepository({ sqlitePath: join(tempDir, 'platform.sqlite') })
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await servers.closeAll()
  repository.close()
  await rm(tempDir, { recursive: true, force: true })
})

function createAccount(username: string, options: { displayName?: string; isPlatformAdmin?: boolean; status?: 'active' | 'disabled' } = {}) {
  return repository.createAccount({
    username,
    displayName: options.displayName ?? username,
    passwordHash: hashPassword('StrongPass123!'),
    status: options.status ?? 'active',
    isPlatformAdmin: options.isPlatformAdmin ?? false,
  })
}

async function loginAgent(
  agent: ReturnType<typeof request.agent>,
  username: string,
  options: { trustDevice?: boolean; userAgent?: string } = {},
) {
  const req = agent.post('/api/auth/login')
  if (options.userAgent) req.set('User-Agent', options.userAgent)
  await req.send({
    username,
    password: 'StrongPass123!',
    ...(options.trustDevice ? { trustDevice: true } : {}),
  }).expect(200)
}

describe('PassAuth last login/active tracking, readonly preview isolation, and Pacta unified permissions', () => {
  it('tracks lastLoginAt, lastActiveAt, lastLoginDevice, isOnline, and isolates readonlyPreview targets', async () => {
    let now = 1_780_000_000_000
    const app = await servers.listen(createApp(repository, {
      sessionCookieName: 'passauth_test',
      onlinePresenceTtlMs: 90_000,
      onlinePresenceNow: () => now,
    }))

    const adminAccount = createAccount('admin', { displayName: '管理员', isPlatformAdmin: true })
    const alice = createAccount('alice', { displayName: '张三' })
    const neverLogged = createAccount('bob', { displayName: '李四' })
    repository.setModuleGrant(alice.id, 'pacta', true)

    const admin = request.agent(app)
    const aliceAgent = request.agent(app)

    await loginAgent(admin, 'admin', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/125.0.0.0' })

    // Before alice logs in, both alice and bob have null lastLoginAt/lastActiveAt
    const beforeRes = await admin.get('/api/passauth/accounts').expect(200)
    const aliceBefore = beforeRes.body.accounts.find((a: { id: string }) => a.id === alice.id)
    const bobBefore = beforeRes.body.accounts.find((a: { id: string }) => a.id === neverLogged.id)
    const adminRow = beforeRes.body.accounts.find((a: { id: string }) => a.id === adminAccount.id)

    expect(aliceBefore.lastLoginAt).toBeNull()
    expect(aliceBefore.lastActiveAt).toBeNull()
    expect(aliceBefore.lastLoginDevice).toBeNull()
    expect(aliceBefore.isOnline).toBe(false)
    expect(aliceBefore.feishuBound).toBe(false)
    expect(bobBefore.lastLoginAt).toBeNull()
    expect(adminRow.lastLoginAt).toEqual(expect.any(String))
    expect(adminRow.lastLoginDevice).toBe('Mac · Chrome')

    // Start readonlyPreview targeting alice — MUST NOT pollute alice's lastLoginAt / lastActiveAt / isOnline
    await admin
      .post('/api/passauth/readonly-preview')
      .send({ targetAccountId: alice.id })
      .expect(200)
    const previewState = await admin.get('/api/passauth/readonly-preview').expect(200)
    const previewId = previewState.body.context.id as string
    await admin
      .get('/api/auth/me')
      .set('x-trada-preview-id', previewId)
      .expect(200)
    await admin
      .post('/api/auth/presence/heartbeat')
      .send({ clientId: 'admin-tab-1' })
      .expect(200)
    await admin.delete('/api/passauth/readonly-preview').expect(200)

    const afterPreview = await admin.get('/api/passauth/accounts').expect(200)
    const aliceAfterPreview = afterPreview.body.accounts.find((a: { id: string }) => a.id === alice.id)
    expect(aliceAfterPreview.lastLoginAt).toBeNull()
    expect(aliceAfterPreview.lastActiveAt).toBeNull()
    expect(aliceAfterPreview.isOnline).toBe(false)

    // Alice logs in with trustDevice enabled
    await loginAgent(aliceAgent, 'alice', {
      trustDevice: true,
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/126.0.0.0',
    })
    const aliceAfterLogin = repository.getAccountById(alice.id)!
    expect(aliceAfterLogin.lastLoginAt).toEqual(expect.any(String))
    expect(aliceAfterLogin.lastActiveAt).toBe(aliceAfterLogin.lastLoginAt)
    expect(aliceAfterLogin.lastLoginDevice).toBe('Windows · Edge')

    // Trusted device renewal advances lastActiveAt while keeping lastLoginAt unchanged
    await new Promise((resolve) => setTimeout(resolve, 15))
    await aliceAgent.post('/api/auth/session').expect(200)
    const aliceAfterRenewal = repository.getAccountById(alice.id)!
    expect(aliceAfterRenewal.lastLoginAt).toBe(aliceAfterLogin.lastLoginAt)
    expect(Date.parse(aliceAfterRenewal.lastActiveAt!)).toBeGreaterThanOrEqual(Date.parse(aliceAfterLogin.lastLoginAt!))

    // Online presence heartbeat marks alice isOnline=true in accounts list without leaking sub-app
    now += 30_000
    await aliceAgent.post('/api/auth/presence/heartbeat').send({ clientId: 'alice-tab-1', appKey: 'pacta' }).expect(200)
    const directoryRes = await admin.get('/api/passauth/accounts').expect(200)
    const aliceDir = directoryRes.body.accounts.find((a: { id: string }) => a.id === alice.id)
    expect(aliceDir.isOnline).toBe(true)
    expect(aliceDir).not.toHaveProperty('appKey')
    expect(aliceDir).not.toHaveProperty('currentApp')

    // Admin can inspect alice's trusted devices and filtered login records
    const devicesRes = await admin.get(`/api/passauth/accounts/${alice.id}/trusted-devices`).expect(200)
    expect(devicesRes.body.devices).toHaveLength(1)
    expect(devicesRes.body.devices[0].name).toBe('Windows · Edge')

    const recordsRes = await admin.get(`/api/passauth/login-records?accountId=${alice.id}&limit=10`).expect(200)
    expect(recordsRes.body.total).toBe(1)
    expect(recordsRes.body.records).toHaveLength(1)
    expect(recordsRes.body.records[0].username).toBe('alice')
  })

  it('idempotently backfills last_login_at, last_active_at, and last_login_device from legacy data', async () => {
    const legacyDbPath = join(tempDir, 'legacy.sqlite')
    const legacyDb = new DatabaseSync(legacyDbPath)
    legacyDb.exec(`
      create table shared_accounts (
        id text primary key,
        username text not null unique,
        display_name text not null default '',
        platform_display_label text not null default '',
        password_hash text not null,
        status text not null check (status in ('active', 'disabled')),
        is_platform_admin integer not null default 0,
        must_change_password integer not null default 0,
        created_at text not null,
        updated_at text not null
      );
      create table shared_sessions (
        id text primary key,
        account_id text not null,
        token_hash text not null unique,
        created_at text not null,
        last_activity_at text not null,
        expires_at text not null,
        revoked_at text,
        trusted_device_name text
      );
      create table platform_audit_logs (
        id text primary key,
        actor_account_id text not null,
        target_account_id text,
        action text not null,
        module_key text,
        detail_json text not null default '{}',
        created_at text not null
      );
    `)
    legacyDb.prepare(
      `insert into shared_accounts (id, username, display_name, password_hash, status, is_platform_admin, created_at, updated_at)
       values (?, ?, ?, ?, 'active', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    ).run('acc-used', 'used', '已登录', hashPassword('StrongPass123!'))
    legacyDb.prepare(
      `insert into shared_accounts (id, username, display_name, password_hash, status, is_platform_admin, created_at, updated_at)
       values (?, ?, ?, ?, 'active', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    ).run('acc-never', 'never', '从未登录', hashPassword('StrongPass123!'))
    legacyDb.prepare(
      `insert into platform_audit_logs (id, actor_account_id, action, detail_json, created_at)
       values ('a1', 'acc-used', 'login_success', '{"username":"used","userAgent":"Mozilla/5.0 (Macintosh) Chrome/124.0"}', '2026-05-01T10:00:00.000Z')`,
    ).run()
    legacyDb.prepare(
      `insert into shared_sessions (id, account_id, token_hash, created_at, last_activity_at, expires_at, trusted_device_name)
       values ('s1', 'acc-used', 'hash-1', '2026-05-01T10:00:00.000Z', '2026-05-10T12:00:00.000Z', '2026-06-01T00:00:00.000Z', 'Mac · Chrome')`,
    ).run()
    legacyDb.close()

    const migratedRepo = createRepository({ sqlitePath: legacyDbPath })
    try {
      const used = migratedRepo.getAccountById('acc-used')!
      const never = migratedRepo.getAccountById('acc-never')!
      expect(used.lastLoginAt).toBe('2026-05-01T10:00:00.000Z')
      expect(used.lastActiveAt).toBe('2026-05-10T12:00:00.000Z')
      expect(used.lastLoginDevice).toBe('Mac · Chrome')
      expect(never.lastLoginAt).toBeNull()
      expect(never.lastActiveAt).toBeNull()
      expect(never.lastLoginDevice).toBeNull()
    } finally {
      migratedRepo.close()
    }
  })

  it('integrates Pacta permissions, role templates, software-centric API, and confirmation boundaries', async () => {
    const pactaCalls: Array<{ op: string; authUserId: string; payload?: unknown }> = []
    const app = await servers.listen(createApp(repository, {
      sessionCookieName: 'passauth_test',
      moduleAdminClient: {
        getFormDeskPermissions: async () => ({ profile: null, customers: [] }),
        setFormDeskCustomerPermissions: async () => ({ authUserId: '', id: '', username: '', displayName: '', customerIds: [], updatedAt: '' }),
        setFormDeskRole: async (authUserId, input) => ({
          profile: { authUserId, id: 'fd-1', username: 'op', displayName: 'op', role: input.role, customerIds: [], updatedAt: '' },
        }),
        getStokaPermissions: async () => ({ profile: null, rolePermissions: [], customers: [] }),
        setStokaRole: async () => ({ profile: {} as never, rolePermissions: [] }),
        provisionPactaProfile: async (authUserId, input) => {
          pactaCalls.push({ op: 'provision', authUserId, payload: input })
          return {
            authUserId,
            username: input.username,
            displayName: input.displayName,
            role: input.defaultRole,
            customerGroupIds: [],
            updatedAt: '2026-11-27T00:00:00.000Z',
          }
        },
        getPactaPermissions: async (authUserId, context) => ({
          profile: {
            authUserId,
            username: 'op',
            displayName: '业务员',
            role: 'dispatcher',
            customerGroupIds: ['grp-zx'],
            updatedAt: '2026-11-27T00:00:00.000Z',
          },
          effectiveRole: context?.targetIsPlatformAdmin ? 'admin' : 'dispatcher',
          customerGroups: [{ id: 'grp-zx', code: 'FG-01', name: '正新集团' }],
          customerScope: { customerGroupIds: context?.targetIsPlatformAdmin ? [] : ['grp-zx'], locked: context?.targetIsPlatformAdmin === true },
          roles: [
            { role: 'admin', label: '管理员' },
            { role: 'dispatcher', label: '履约制单员' },
          ],
        }),
        setPactaRole: async (authUserId, input) => {
          pactaCalls.push({ op: 'setRole', authUserId, payload: input })
          return {
            profile: {
              authUserId,
              username: 'op',
              displayName: '业务员',
              role: input.role,
              customerGroupIds: ['grp-zx'],
              updatedAt: '2026-11-27T00:00:00.000Z',
            },
            effectiveRole: input.role,
            customerGroups: [{ id: 'grp-zx', code: 'FG-01', name: '正新集团' }],
            customerScope: { customerGroupIds: ['grp-zx'], locked: false },
          }
        },
        setPactaCustomerGroups: async (authUserId, input) => {
          pactaCalls.push({ op: 'setCustomerGroups', authUserId, payload: input })
          return {
            profile: {
              authUserId,
              username: 'op',
              displayName: '业务员',
              role: 'dispatcher',
              customerGroupIds: input.customerGroupIds,
              updatedAt: '2026-11-27T00:00:00.000Z',
            },
            effectiveRole: 'dispatcher',
            customerGroups: [{ id: 'grp-zx', code: 'FG-01', name: '正新集团' }],
            customerScope: { customerGroupIds: input.customerGroupIds, locked: false },
          }
        },
        listPactaUsers: async () => ({
          users: [{
            authUserId: operator.id,
            username: 'op',
            displayName: '业务员',
            role: 'dispatcher',
            customerGroupIds: ['grp-zx'],
            updatedAt: '2026-11-27T00:00:00.000Z',
          }],
          customerGroups: [{ id: 'grp-zx', code: 'FG-01', name: '正新集团' }],
        }),
      },
    }))

    createAccount('admin', { displayName: '管理员', isPlatformAdmin: true })
    const operator = createAccount('op', { displayName: '业务员' })
    const otherAdmin = createAccount('admin2', { displayName: '管理员二', isPlatformAdmin: true })

    const admin = request.agent(app)
    await loginAgent(admin, 'admin')

    // 1. Role template supports Pacta role and syncs it on assignment
    const tplRes = await admin
      .post('/api/passauth/role-templates')
      .send({
        name: '履约制单岗',
        moduleKeys: ['pacta'],
        moduleRoles: { pacta: 'dispatcher' },
      })
      .expect(201)
    const templateId = tplRes.body.template.id as string
    expect(tplRes.body.template.moduleRoles).toEqual({ pacta: 'dispatcher' })

    const assignRes = await admin
      .put(`/api/passauth/accounts/${operator.id}/role-template`)
      .send({ roleTemplateId: templateId, applyPermissions: true })
      .expect(200)
    expect(assignRes.body.syncResult.enabledModules).toEqual(['pacta'])
    expect(assignRes.body.syncResult.syncedRoles).toEqual([{ moduleKey: 'pacta', role: 'dispatcher' }])

    // 2. Routine business-permission updates succeed WITHOUT confirmation
    const pactaRoleRes = await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/pacta/role`)
      .send({ role: 'admin' })
      .expect(200)
    expect(pactaRoleRes.body.effectiveRole).toBe('admin')

    const pactaGroupsRes = await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/pacta/customer-groups`)
      .send({ customerGroupIds: ['grp-zx'] })
      .expect(200)
    expect(pactaGroupsRes.body.customerScope.customerGroupIds).toEqual(['grp-zx'])

    // Platform admin target is rejected with 409
    await admin
      .put(`/api/passauth/accounts/${otherAdmin.id}/business-permissions/pacta/role`)
      .send({ role: 'dispatcher' })
      .expect(409)

    // FormDesk routine role update also works without confirmation
    await admin
      .put(`/api/passauth/accounts/${operator.id}/business-permissions/formdesk/role`)
      .send({ role: 'admin' })
      .expect(200)

    // 3. High-risk operations STILL require confirmation === account.username
    await admin
      .patch(`/api/passauth/accounts/${operator.id}/status`)
      .send({ status: 'disabled' })
      .expect(400)
    await admin
      .patch(`/api/passauth/accounts/${operator.id}/profile`)
      .send({ accountType: 'platform_admin' })
      .expect(400)
    await admin
      .put(`/api/passauth/accounts/${operator.id}/module-grants/pacta`)
      .send({ enabled: false })
      .expect(400)

    // 4. Software-centric view returns authorized members for Pacta
    const membersRes = await admin.get('/api/passauth/apps/pacta/members').expect(200)
    expect(membersRes.body.moduleKey).toBe('pacta')
    expect(membersRes.body.paradigm).toBe('role_scope')
    expect(membersRes.body.members.map((m: { account: { username: string } }) => m.account.username).sort()).toEqual([
      'admin',
      'admin2',
      'op',
    ])

    // 5. Batch grant endpoint enables Pacta for a new user with initial role
    const newcomer = createAccount('newcomer', { displayName: '新同事' })
    const batchRes = await admin
      .post('/api/passauth/apps/pacta/grants')
      .send({ accountIds: [newcomer.id, operator.id], role: 'dispatcher' })
      .expect(200)
    expect(batchRes.body.grantedAccountIds).toEqual([newcomer.id])
    expect(batchRes.body.skippedAccountIds).toEqual([operator.id])
    expect(repository.getModuleGrant(newcomer.id, 'pacta').enabled).toBe(true)

    // 6. Accounts list computes templateGrantOverrides when extra grant is added
    repository.setModuleGrant(operator.id, 'folio', true)
    const accountsRes = await admin.get('/api/passauth/accounts').expect(200)
    const opAccount = accountsRes.body.accounts.find((a: { id: string }) => a.id === operator.id)
    expect(opAccount.roleTemplateName).toBe('履约制单岗')
    expect(opAccount.templateGrantOverrides).toEqual({
      extraModules: ['folio'],
      missingModules: [],
    })
  })

  it('forwards HTTP calls for Pacta through createHttpModuleAdminClient', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      profile: {
        authUserId: 'u1',
        username: 'op',
        displayName: '业务员',
        role: 'dispatcher',
        customerGroupIds: ['grp-zx'],
        updatedAt: '2026-11-27T00:00:00.000Z',
      },
      effectiveRole: 'dispatcher',
      customerGroups: [{ id: 'grp-zx', code: 'FG-01', name: '正新集团' }],
      customerScope: { customerGroupIds: ['grp-zx'], locked: false },
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const client = createHttpModuleAdminClient({
      pactaBaseUrl: 'http://127.0.0.1:8800/internal/platform',
      internalToken: 'internal-secret',
    })

    await client?.provisionPactaProfile?.('u1', {
      username: 'op',
      displayName: '业务员',
      defaultRole: 'dispatcher',
      targetIsPlatformAdmin: false,
      actorAuthUserId: 'admin-1',
    })
    await client?.getPactaPermissions?.('u1', { targetIsPlatformAdmin: false })
    await client?.setPactaRole?.('u1', { role: 'admin', actorAuthUserId: 'admin-1', targetIsPlatformAdmin: false })
    await client?.setPactaCustomerGroups?.('u1', { customerGroupIds: ['grp-zx'], actorAuthUserId: 'admin-1', targetIsPlatformAdmin: false })

    expect(fetchMock.mock.calls.map(([url, opts]) => [url, opts?.method ?? 'GET'])).toEqual([
      ['http://127.0.0.1:8800/internal/platform/users/u1/profile', 'PUT'],
      ['http://127.0.0.1:8800/internal/platform/users/u1/business-permissions?targetIsPlatformAdmin=false', 'GET'],
      ['http://127.0.0.1:8800/internal/platform/users/u1/role', 'PUT'],
      ['http://127.0.0.1:8800/internal/platform/users/u1/customer-groups', 'PUT'],
    ])
  })
})
