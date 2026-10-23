import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hashPassword } from '../../server/auth/password'
import { createApp } from '../../server/createApp'
import { createTestServerRegistry } from '../fixtures/testServer'
import { createRepository, type PlatformRepository } from '../../server/db/repository'
import { ModuleAdminHttpError, type ModuleProfileProvisionInput, type StokaProfileProvisionInput } from '../../server/moduleAdminClient'
import { createAtomicWritesFixture } from './atomicWritesFixture'

let tempDir = ''
let sqlitePath = ''
let repository: PlatformRepository
const testServerRegistry = createTestServerRegistry()
const { deferred, createAccount, createUnserializedRepository, login } = createAtomicWritesFixture(() => ({ sqlitePath, repository }))

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'platform-atomic-writes-'))
  sqlitePath = join(tempDir, 'platform.sqlite')
  repository = createRepository({ sqlitePath })
})

afterEach(async () => {
  await testServerRegistry.closeAll()
  repository.close()
  await rm(tempDir, { recursive: true, force: true })
})

describe('PassAuth atomic writes', () => {

  it('serializes profile and status mutations for the same account', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    const profileStarted = deferred()
    const release = deferred()
    let forward = true
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          if (forward) {
            forward = false
            profileStarted.resolve()
            await release.promise
            throw new ModuleAdminHttpError(502, 'credential=secret remote failure')
          }
          return {
            authUserId,
            id: `profile-${authUserId}`,
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
      } as never,
    })
    const admin = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')

    const profileRequest = admin
      .patch(`/api/passauth/accounts/${target.id}/profile`)
      .send({ displayName: 'new-name' })
      .then((response) => response)
    await profileStarted.promise
    let statusSettled = false
    const statusRequest = admin
      .patch(`/api/passauth/accounts/${target.id}/status`)
      .send({ status: 'disabled', confirmation: 'operator' })
      .then((response) => {
        statusSettled = true
        return response
      })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(statusSettled).toBe(false)
    release.resolve()

    const [profileResponse, statusResponse] = await Promise.all([profileRequest, statusRequest])
    expect(profileResponse.status).toBe(502)
    expect(statusResponse.status).toBe(200)
    expect(repository.getAccountById(target.id)?.status).toBe('disabled')
  })

  it('queues module grants behind profile changes and re-reads the target account', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'stoka', true)
    const profileStarted = deferred()
    const releaseProfile = deferred()
    const calls: Array<{ moduleKey: string; displayName: string }> = []
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionStokaProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          calls.push({ moduleKey: 'stoka', displayName: input.displayName })
          profileStarted.resolve()
          await releaseProfile.promise
          return {
            profile: {
              authUserId,
              id: `stoka-${authUserId}`,
              username: input.username,
              displayName: input.displayName,
              role: 'dashboard_viewer',
              status: 'active',
              modulePermissions: { mode: 'role-only', role: 'dashboard_viewer', permissions: [] },
              updatedAt: '2026-07-10T00:00:00.000Z',
            },
            rolePermissions: [],
          }
        },
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          calls.push({ moduleKey: 'formdesk', displayName: input.displayName })
          return {
            authUserId,
            id: `formdesk-${authUserId}`,
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
      } as never,
    })
    const admin = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')

    const profileRequest = admin
      .patch(`/api/passauth/accounts/${target.id}/profile`)
      .send({ displayName: '新显示名' })
      .then((response) => response)
    await profileStarted.promise
    let grantSettled = false
    const grantRequest = admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`)
      .send({ enabled: true })
      .then((response) => {
        grantSettled = true
        return response
      })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(grantSettled).toBe(false)
    releaseProfile.resolve()

    const [profileResponse, grantResponse] = await Promise.all([profileRequest, grantRequest])
    expect(profileResponse.status).toBe(200)
    expect(grantResponse.status).toBe(200)
    expect(calls).toEqual([
      { moduleKey: 'stoka', displayName: '新显示名' },
      { moduleKey: 'stoka', displayName: '新显示名' },
      { moduleKey: 'formdesk', displayName: '新显示名' },
      { moduleKey: 'formdesk', displayName: '新显示名' },
    ])
  })

  it('serializes a display-label update behind a cross-app grant revoke and preserves the revoke', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true, '旧备注')
    const independentRepository = createRepository({ sqlitePath })
    const revokeStarted = deferred()
    const releaseRevoke = deferred()
    const delayedRepository = new Proxy(repository, {
      get(source, property) {
        if (property === 'setModuleGrantWithAudit') {
          return async (...args: Parameters<PlatformRepository['setModuleGrantWithAudit']>) => {
            const [, moduleKey, enabled] = args
            if (moduleKey === 'formdesk' && !enabled) {
              revokeStarted.resolve()
              await releaseRevoke.promise
            }
            return source.setModuleGrantWithAudit(...args)
          }
        }
        const value = Reflect.get(source, property)
        return typeof value === 'function' ? value.bind(source) : value
      },
    })
    const revokeApp = createApp(delayedRepository)
    const labelApp = createApp(independentRepository)
    const revokeAdmin = request.agent(await testServerRegistry.listen(revokeApp))
    const labelAdmin = request.agent(await testServerRegistry.listen(labelApp))
    await login(revokeAdmin, 'admin')
    await login(labelAdmin, 'admin')

    try {
      const revokeRequest = revokeAdmin
        .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`)
        .send({ enabled: false, confirmation: 'operator' })
        .then((response) => response)
      await revokeStarted.promise

      let labelSettled = false
      const labelRequest = labelAdmin
        .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk/role-label`)
        .send({ roleLabel: '新显示备注' })
        .then((response) => {
          labelSettled = true
          return response
        })
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(labelSettled).toBe(false)

      releaseRevoke.resolve()
      const [revokeResponse, labelResponse] = await Promise.all([revokeRequest, labelRequest])
      expect(revokeResponse.status).toBe(200)
      expect(labelResponse.status).toBe(200)
      expect(labelResponse.body.grant).toEqual({
        accountId: target.id,
        moduleKey: 'formdesk',
        enabled: false,
        roleLabel: '新显示备注',
      })
      expect(repository.getModuleGrant(target.id, 'formdesk')).toEqual(labelResponse.body.grant)
      expect(repository.listAuditLogs().filter((log) =>
        log.targetAccountId === target.id &&
        (log.action === 'update_module_grant' || log.action === 'update_module_role_label')
      ).map((log) => log.action)).toEqual([
        'update_module_grant',
        'update_module_role_label',
      ])
    } finally {
      releaseRevoke.resolve()
      independentRepository.close()
    }
  })

  it('rejects a profile commit when an independent app changes the enabled-grant snapshot', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = repository.createAccount({
      username: 'operator',
      displayName: 'old-display',
      passwordHash: hashPassword('correct-password'),
    })
    repository.setModuleGrant(target.id, 'stoka', true)
    const independentRepository = createUnserializedRepository()
    const profileForwardStarted = deferred()
    const releaseProfileForward = deferred()
    const remoteProfiles = new Map<string, string>([
      ['stoka', 'old-display'],
      ['formdesk', 'old-display'],
    ])
    const profileApp = createApp(repository, {
      moduleAdminClient: {
        provisionStokaProfile: async (authUserId: string, input: StokaProfileProvisionInput) => {
          remoteProfiles.set('stoka', input.displayName)
          if (input.displayName === 'profile-new') {
            profileForwardStarted.resolve()
            await releaseProfileForward.promise
          }
          return {
            profile: {
              authUserId,
              id: `stoka-${authUserId}`,
              username: input.username,
              displayName: input.displayName,
              role: input.defaultRole,
              status: 'active',
              modulePermissions: { mode: 'role-only', role: input.defaultRole, permissions: [] },
              updatedAt: '2026-07-10T00:00:00.000Z',
            },
            rolePermissions: [],
          }
        },
      } as never,
    })
    const grantApp = createApp(independentRepository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          remoteProfiles.set('formdesk', input.displayName)
          return {
            authUserId,
            id: `formdesk-${authUserId}`,
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
      } as never,
    })
    const profileAdmin = request.agent(await testServerRegistry.listen(profileApp))
    const grantAdmin = request.agent(await testServerRegistry.listen(grantApp))
    await login(profileAdmin, 'admin')
    await login(grantAdmin, 'admin')

    try {
      const profileRequest = profileAdmin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'profile-new' })
        .then((response) => response)
      await profileForwardStarted.promise

      await grantAdmin
        .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`)
        .send({ enabled: true })
        .expect(200)
      releaseProfileForward.resolve()

      const profileResponse = await profileRequest
      expect(profileResponse.status).toBe(409)
      expect(profileResponse.body).toEqual({ message: '账号凭据或状态已发生变化，请刷新后重试' })
      expect(repository.getAccountById(target.id)?.displayName).toBe('old-display')
      expect(repository.getModuleGrant(target.id, 'formdesk').enabled).toBe(true)
      expect(remoteProfiles).toEqual(new Map([
        ['stoka', 'old-display'],
        ['formdesk', 'old-display'],
      ]))
    } finally {
      releaseProfileForward.resolve()
      independentRepository.close()
    }
  })

  it('rejects a profile commit when an independent app changes an enabled grant role label', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = repository.createAccount({
      username: 'operator',
      displayName: 'old-display',
      passwordHash: hashPassword('correct-password'),
    })
    repository.setModuleGrant(target.id, 'stoka', true, 'old-role')
    const independentRepository = createUnserializedRepository()
    const profileForwardStarted = deferred()
    const releaseProfileForward = deferred()
    let remoteDisplayName = 'old-display'
    const stokaResult = (authUserId: string, input: StokaProfileProvisionInput) => ({
      profile: {
        authUserId,
        id: `stoka-${authUserId}`,
        username: input.username,
        displayName: input.displayName,
        role: input.defaultRole,
        status: 'active',
        modulePermissions: { mode: 'role-only' as const, role: input.defaultRole, permissions: [] },
        updatedAt: '2026-07-10T00:00:00.000Z',
      },
      rolePermissions: [],
    })
    const profileApp = createApp(repository, {
      moduleAdminClient: {
        provisionStokaProfile: async (authUserId: string, input: StokaProfileProvisionInput) => {
          remoteDisplayName = input.displayName
          if (input.displayName === 'profile-new') {
            profileForwardStarted.resolve()
            await releaseProfileForward.promise
          }
          return stokaResult(authUserId, input)
        },
      } as never,
    })
    const grantApp = createApp(independentRepository, {
      moduleAdminClient: {
        provisionStokaProfile: async (authUserId: string, input: StokaProfileProvisionInput) => {
          remoteDisplayName = input.displayName
          return stokaResult(authUserId, input)
        },
      } as never,
    })
    const profileAdmin = request.agent(await testServerRegistry.listen(profileApp))
    const grantAdmin = request.agent(await testServerRegistry.listen(grantApp))
    await login(profileAdmin, 'admin')
    await login(grantAdmin, 'admin')

    try {
      const profileRequest = profileAdmin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'profile-new' })
        .then((response) => response)
      await profileForwardStarted.promise

      await grantAdmin
        .put(`/api/passauth/accounts/${target.id}/module-grants/stoka`)
        .send({ enabled: true, roleLabel: 'new-role' })
        .expect(200)
      releaseProfileForward.resolve()

      const profileResponse = await profileRequest
      expect(profileResponse.status).toBe(409)
      expect(repository.getAccountById(target.id)?.displayName).toBe('old-display')
      expect(repository.getModuleGrant(target.id, 'stoka').roleLabel).toBe('new-role')
      expect(remoteDisplayName).toBe('old-display')
    } finally {
      releaseProfileForward.resolve()
      independentRepository.close()
    }
  })

  it('rejects a grant commit when an independent app changes the target profile', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = repository.createAccount({
      username: 'operator',
      displayName: 'old-display',
      passwordHash: hashPassword('correct-password'),
    })
    const independentRepository = createUnserializedRepository()
    const grantForwardStarted = deferred()
    const releaseGrantForward = deferred()
    let remoteDisplayName = 'old-display'
    const grantApp = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          remoteDisplayName = input.displayName
          if (input.displayName === 'old-display') {
            grantForwardStarted.resolve()
            await releaseGrantForward.promise
          }
          return {
            authUserId,
            id: `formdesk-${authUserId}`,
            username: input.username,
            displayName: input.displayName,
            customerIds: [],
            updatedAt: '2026-07-10T00:00:00.000Z',
          }
        },
      } as never,
    })
    const profileApp = createApp(independentRepository)
    const grantAdmin = request.agent(await testServerRegistry.listen(grantApp))
    const profileAdmin = request.agent(await testServerRegistry.listen(profileApp))
    await login(grantAdmin, 'admin')
    await login(profileAdmin, 'admin')

    try {
      const grantRequest = grantAdmin
        .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`)
        .send({ enabled: true })
        .then((response) => response)
      await grantForwardStarted.promise

      await profileAdmin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'profile-new' })
        .expect(200)
      releaseGrantForward.resolve()

      const grantResponse = await grantRequest
      expect(grantResponse.status).toBe(409)
      expect(grantResponse.body).toEqual({ message: '账号凭据或状态已发生变化，请刷新后重试' })
      expect(repository.getAccountById(target.id)?.displayName).toBe('profile-new')
      expect(repository.getModuleGrant(target.id, 'formdesk').enabled).toBe(false)
      expect(remoteDisplayName).toBe('profile-new')
    } finally {
      releaseGrantForward.resolve()
      independentRepository.close()
    }
  })
})
