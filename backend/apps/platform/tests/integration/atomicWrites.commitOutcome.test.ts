import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hashPassword } from '../../server/auth/password'
import { createApp } from '../../server/createApp'
import { createTestServerRegistry } from '../fixtures/testServer'
import { createRepository, PlatformCommitOutcomeUnknownError, PlatformRepositoryUnavailableError, type PlatformRepository } from '../../server/db/repository'
import { ModuleAdminHttpError, type ModuleProfileProvisionInput, type StokaProfileProvisionInput } from '../../server/moduleAdminClient'
import { createAtomicWritesFixture } from './atomicWritesFixture'

let tempDir = ''
let sqlitePath = ''
let repository: PlatformRepository
const testServerRegistry = createTestServerRegistry()
const { installAuditFailure, createAccount, login } = createAtomicWritesFixture(() => ({ sqlitePath, repository }))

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

  it('maps a concurrent duplicate username insertion to a stable conflict response', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const app = createApp(repository)
    const admin = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')

    const payload = { username: 'duplicate-user', accountType: 'standard' }
    const responses = await Promise.all([
      admin.post('/api/passauth/accounts').send(payload),
      admin.post('/api/passauth/accounts').send(payload),
    ])

    expect(responses.map((response) => response.status).sort()).toEqual([201, 409])
    expect(responses.find((response) => response.status === 409)?.body).toEqual({ message: '账号用户名已存在' })
    expect(repository.listAccounts().filter((account) => account.username === 'duplicate-user')).toHaveLength(1)
  })

  it('returns a non-retryable commit-outcome-unknown response and poisons the repository', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    const app = createApp(repository)
    const admin = request.agent(await testServerRegistry.listen(app))
    await login(admin, 'admin')
    const faultDatabase = new DatabaseSync(sqlitePath)
    faultDatabase.exec(`
      create table commit_fault_parent(id text primary key);
      create table commit_fault_child(
        parent_id text references commit_fault_parent(id) deferrable initially deferred
      );
      create trigger fail_role_label_commit
      after insert on platform_audit_logs
      when new.action = 'update_platform_role_label'
      begin
        insert into commit_fault_child(parent_id) values('missing-parent');
      end;
    `)
    faultDatabase.close()

    const response = await admin
      .put(`/api/passauth/accounts/${target.id}/platform-role-label`)
      .send({ roleLabel: '值班管理员' })
      .expect(500)

    expect(response.body).toEqual({
      message: '操作提交结果状态不确定，请勿重复操作，请刷新页面确认',
      code: 'PASSAUTH_COMMIT_OUTCOME_UNKNOWN',
      retryable: false,
    })
    await admin.get('/api/passauth/accounts').expect(503, {
      message: 'PassAuth 数据服务暂不可用，请联系管理员检查服务状态',
      code: 'PASSAUTH_REPOSITORY_POISONED',
      retryable: false,
    })
    expect(() => repository.listAccounts()).toThrow()
  })

  it('does not read or repair after a module-grant commit outcome becomes unknown', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    let commitOutcomeUnknown = false
    let postUnknownReads = 0
    const trackedRepository = new Proxy(repository, {
      get(source, property) {
        if (property === 'setModuleGrantWithAudit') {
          return (...args: Parameters<PlatformRepository['setModuleGrantWithAudit']>) => {
            try {
              return source.setModuleGrantWithAudit(...args)
            } catch (error) {
              if (error instanceof PlatformCommitOutcomeUnknownError) commitOutcomeUnknown = true
              throw error
            }
          }
        }
        if (property === 'getAccountById' || property === 'getProfileSyncTarget') {
          const method = Reflect.get(source, property) as (...args: unknown[]) => unknown
          return (...args: unknown[]) => {
            if (commitOutcomeUnknown) postUnknownReads += 1
            return Reflect.apply(method, source, args)
          }
        }
        const value = Reflect.get(source, property)
        return typeof value === 'function' ? value.bind(source) : value
      },
    })
    const remoteCalls: string[] = []
    const app = createApp(trackedRepository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          remoteCalls.push(input.displayName)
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
    const faultDatabase = new DatabaseSync(sqlitePath)
    faultDatabase.exec(`
      create table grant_commit_parent(id text primary key);
      create table grant_commit_child(
        parent_id text references grant_commit_parent(id) deferrable initially deferred
      );
      create trigger grant_commit_unknown
      after insert on platform_audit_logs
      when new.action = 'update_module_grant'
      begin
        insert into grant_commit_child(parent_id) values('missing-parent');
      end;
    `)
    faultDatabase.close()

    const response = await admin
      .put(`/api/passauth/accounts/${target.id}/module-grants/formdesk`)
      .send({ enabled: true })
      .expect(500)

    expect(response.body).toEqual({
      message: '操作提交结果状态不确定，请勿重复操作，请刷新页面确认',
      code: 'PASSAUTH_COMMIT_OUTCOME_UNKNOWN',
      retryable: false,
    })
    expect(commitOutcomeUnknown).toBe(true)
    expect(postUnknownReads).toBe(0)
    expect(remoteCalls).toEqual(['operator'])
  })

  it('tombstones every repository entry before an injected poison-close failure', () => {
    const poisonPath = join(tempDir, 'poison-close.sqlite')
    const closeSentinel = new Error('credential=close-secret injected close failure')
    let closeAttempts = 0
    const poisonedRepository = createRepository({
      sqlitePath: poisonPath,
      closeDatabase(database) {
        closeAttempts += 1
        if (closeAttempts === 1) throw closeSentinel
        database.close()
      },
    })
    const actor = poisonedRepository.createAccount({
      username: 'poison-admin',
      passwordHash: hashPassword('poison-password'),
      status: 'active',
      isPlatformAdmin: true,
    })
    const target = poisonedRepository.createAccount({
      username: 'poison-target',
      passwordHash: hashPassword('target-password'),
      status: 'active',
      isPlatformAdmin: false,
    })
    const faultDatabase = new DatabaseSync(poisonPath)
    faultDatabase.exec(`
      create table poison_commit_parent(id text primary key);
      create table poison_commit_child(
        parent_id text references poison_commit_parent(id) deferrable initially deferred
      );
      create trigger poison_role_label_commit
      after insert on platform_audit_logs
      when new.action = 'update_platform_role_label'
      begin
        insert into poison_commit_child(parent_id) values('missing-parent');
      end;
    `)
    faultDatabase.close()

    let commitError: unknown
    try {
      poisonedRepository.setPlatformRoleLabelWithAudit(target.id, '值班管理员', {
        actorAccountId: actor.id,
        targetAccountId: target.id,
        action: 'update_platform_role_label',
      })
    } catch (error) {
      commitError = error
    }

    expect(commitError).toBeInstanceOf(PlatformCommitOutcomeUnknownError)
    expect(commitError).toMatchObject({
      code: 'PASSAUTH_COMMIT_OUTCOME_UNKNOWN',
      retryable: false,
      poisonCloseError: closeSentinel,
    })
    expect(JSON.stringify(commitError)).not.toContain('close-secret')
    expect(closeAttempts).toBe(1)

    const unavailableOperations = [
      () => poisonedRepository.listAccounts(),
      () => poisonedRepository.getAccountById(target.id),
      () => poisonedRepository.countActivePlatformAdmins(),
      () => poisonedRepository.createAccount({
        username: 'ghost-write',
        passwordHash: 'hash',
      }),
      () => poisonedRepository.refreshSessionToken('ghost-session'),
      () => poisonedRepository.revokeSessionToken('ghost-session'),
      () => poisonedRepository.revokeSessionsForAccount(target.id),
      () => poisonedRepository.setAccountStatus(target.id, 'disabled'),
    ]
    for (const operation of unavailableOperations) {
      expect(operation).toThrow(PlatformRepositoryUnavailableError)
      try {
        operation()
      } catch (error) {
        expect(error).toMatchObject({ code: 'PASSAUTH_REPOSITORY_POISONED', retryable: false })
      }
    }
    const publicMethodNames = Object.keys(poisonedRepository).filter((name) => name !== 'close')
    expect(publicMethodNames.length).toBeGreaterThan(20)
    for (const methodName of publicMethodNames) {
      const method = Reflect.get(poisonedRepository, methodName) as (...args: unknown[]) => unknown
      expect(() => Reflect.apply(method, poisonedRepository, [])).toThrow(PlatformRepositoryUnavailableError)
    }

    poisonedRepository.close()
    expect(closeAttempts).toBe(2)
    const verificationDatabase = new DatabaseSync(poisonPath)
    expect((verificationDatabase.prepare(
      'select platform_display_label from shared_accounts where id = ?',
    ).get(target.id) as { platform_display_label: string }).platform_display_label).toBe('')
    verificationDatabase.close()
  })

  it('preserves the module status and emits sanitized evidence when compensated sync audit persistence fails', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    installAuditFailure('sync_shared_account_profile_failed')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          if (input.displayName === 'sensitive-new-display') {
            throw new ModuleAdminHttpError(502, 'credential=forward-secret')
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
    const admin = request.agent(await testServerRegistry.listen(app))

    try {
      await login(admin, 'admin')
      const response = await admin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'sensitive-new-display' })
        .expect(502)

      expect(response.body).toEqual({ message: '模块服务请求失败' })
      expect(repository.getAccountById(target.id)?.displayName).toBe('operator')
      expect(consoleError).toHaveBeenCalledOnce()
      const serializedEvent = String(consoleError.mock.calls[0]?.[0] ?? '')
      expect(JSON.parse(serializedEvent)).toEqual({
        event: 'passauth.profile_sync_failure_audit_unavailable',
        actorAccountId: expect.any(String),
        targetAccountId: target.id,
        moduleKeys: ['formdesk'],
        stage: 'module_sync',
        category: 'audit_unavailable',
        status: 502,
      })
      expect(serializedEvent).not.toContain('forward-secret')
      expect(serializedEvent).not.toContain('sensitive-new-display')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('emits sanitized evidence when a compensated platform rejection audit cannot be persisted', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    installAuditFailure('update_shared_account_profile')
    installAuditFailure('sync_shared_account_profile_failed')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => ({
          authUserId,
          id: `formdesk-${authUserId}`,
          username: input.username,
          displayName: input.displayName,
          customerIds: [],
          updatedAt: '2026-07-10T00:00:00.000Z',
        }),
      } as never,
    })
    const admin = request.agent(await testServerRegistry.listen(app))

    try {
      await login(admin, 'admin')
      await admin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'sensitive-new-display' })
        .expect(500)

      expect(repository.getAccountById(target.id)?.displayName).toBe('operator')
      expect(consoleError).toHaveBeenCalledOnce()
      const serializedEvent = String(consoleError.mock.calls[0]?.[0] ?? '')
      expect(JSON.parse(serializedEvent)).toEqual({
        event: 'passauth.profile_sync_failure_audit_unavailable',
        actorAccountId: expect.any(String),
        targetAccountId: target.id,
        moduleKeys: ['formdesk'],
        stage: 'platform_transaction',
        category: 'audit_unavailable',
        status: 500,
      })
      expect(serializedEvent).not.toContain('secret')
      expect(serializedEvent).not.toContain('sensitive-new-display')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('externally logs sanitized evidence when final-rejection compensation and reconciliation audit both fail', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    installAuditFailure('update_shared_account_profile')
    installAuditFailure('sync_shared_account_profile_reconciliation_required')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          if (input.displayName === 'operator') {
            throw new ModuleAdminHttpError(502, 'credential=compensation-secret')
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
    const admin = request.agent(await testServerRegistry.listen(app))

    try {
      await login(admin, 'admin')
      await admin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'sensitive-new-display' })
        .expect(503)

      expect(consoleError).toHaveBeenCalledOnce()
      const serializedEvent = String(consoleError.mock.calls[0]?.[0] ?? '')
      expect(JSON.parse(serializedEvent)).toEqual({
        event: 'passauth.profile_reconciliation_required',
        actorAccountId: expect.any(String),
        targetAccountId: target.id,
        moduleKeys: ['formdesk'],
        stage: 'platform_transaction',
        category: 'reconciliation_required',
        status: 503,
      })
      expect(serializedEvent).not.toContain('compensation-secret')
      expect(serializedEvent).not.toContain('sensitive-new-display')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('externally logs sanitized evidence when module-sync compensation and reconciliation audit both fail', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    repository.setModuleGrant(target.id, 'stoka', true)
    installAuditFailure('sync_shared_account_profile_reconciliation_required')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          if (input.displayName === 'operator') {
            throw new ModuleAdminHttpError(502, 'credential=formdesk-compensation-secret')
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
        provisionStokaProfile: async (authUserId: string, input: StokaProfileProvisionInput) => {
          if (input.displayName === 'sensitive-new-display') {
            throw new ModuleAdminHttpError(502, 'credential=stoka-forward-secret')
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
    const admin = request.agent(await testServerRegistry.listen(app))

    try {
      await login(admin, 'admin')
      await admin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'sensitive-new-display' })
        .expect(503)

      expect(consoleError).toHaveBeenCalledOnce()
      const serializedEvent = String(consoleError.mock.calls[0]?.[0] ?? '')
      expect(JSON.parse(serializedEvent)).toEqual({
        event: 'passauth.profile_reconciliation_required',
        actorAccountId: expect.any(String),
        targetAccountId: target.id,
        moduleKeys: ['formdesk', 'stoka'],
        stage: 'module_sync',
        category: 'reconciliation_required',
        status: 503,
      })
      expect(serializedEvent).not.toContain('compensation-secret')
      expect(serializedEvent).not.toContain('forward-secret')
      expect(serializedEvent).not.toContain('sensitive-new-display')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('logs reconciliation evidence without compensation after a profile commit outcome becomes unknown', async () => {
    createAccount('admin', { isPlatformAdmin: true })
    const target = createAccount('operator')
    repository.setModuleGrant(target.id, 'formdesk', true)
    const remoteDisplayNames: string[] = []
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const app = createApp(repository, {
      moduleAdminClient: {
        provisionFormDeskProfile: async (authUserId: string, input: ModuleProfileProvisionInput) => {
          remoteDisplayNames.push(input.displayName)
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

    try {
      await login(admin, 'admin')
      const faultDatabase = new DatabaseSync(sqlitePath)
      faultDatabase.exec(`
        create table profile_commit_parent(id text primary key);
        create table profile_commit_child(
          parent_id text references profile_commit_parent(id) deferrable initially deferred
        );
        create trigger profile_commit_unknown
        after insert on platform_audit_logs
        when new.action = 'update_shared_account_profile'
        begin
          insert into profile_commit_child(parent_id) values('missing-parent');
        end;
      `)
      faultDatabase.close()

      const response = await admin
        .patch(`/api/passauth/accounts/${target.id}/profile`)
        .send({ displayName: 'sensitive-new-display' })
        .expect(500)

      expect(response.body).toEqual({
        message: '操作提交结果状态不确定，请勿重复操作，请刷新页面确认',
        code: 'PASSAUTH_COMMIT_OUTCOME_UNKNOWN',
        retryable: false,
      })
      expect(remoteDisplayNames).toEqual(['sensitive-new-display'])
      expect(consoleError).toHaveBeenCalledOnce()
      const serializedEvent = String(consoleError.mock.calls[0]?.[0] ?? '')
      expect(JSON.parse(serializedEvent)).toEqual({
        event: 'passauth.profile_reconciliation_required',
        actorAccountId: expect.any(String),
        targetAccountId: target.id,
        moduleKeys: ['formdesk'],
        stage: 'platform_commit_outcome_unknown',
        category: 'reconciliation_required',
        status: 500,
        code: 'PASSAUTH_COMMIT_OUTCOME_UNKNOWN',
      })
      expect(serializedEvent).not.toContain('sensitive-new-display')
      expect(serializedEvent).not.toContain('credential=')
    } finally {
      consoleError.mockRestore()
    }
  })
})
