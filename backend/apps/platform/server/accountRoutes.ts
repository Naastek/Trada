import express from 'express'
import type { ModuleGrant, ModuleKey } from '@trada/shared/moduleAccess'

import {
  accountStatusField,
  accountTypeField,
  accountTypeFromPayload,
  accountTypeToIsPlatformAdmin,
  displayNameField,
  hasOwnField,
  isPlainObject,
  roleLabelField,
  stringField,
} from './accountFieldParsers.js'
import { accountDisplayName } from './accountPresentation.js'
import type { AppContext } from './appContext.js'
import { hashPasswordAsync } from './auth/password.js'
import type { AuthenticatedRequest } from './createAppTypes.js'
import {
  AccountMutationConflictError,
  LastActivePlatformAdminError,
  PlatformCommitOutcomeUnknownError,
  toPublicAccount,
  type PlatformRepository,
} from './db/repository.js'
import {
  finalizeCommittedModuleProfiles,
  generateTemporaryPassword,
  repairModuleProfilesToVerifiedCurrent,
  requireStrongPassword,
  synchronizeEnabledModuleProfiles,
} from './profileSupport.js'
import {
  emitProfileReconciliationEvent,
  HttpError,
  persistProfileFailureEvidence,
  ProfileReconciliationRequiredError,
  requirePlatformAdmin,
} from './routeSupport.js'

export function registerAccountRoutes(app: express.Express, ctx: AppContext) {
  const { repository, options, onlinePresence, moduleAdminClient, moduleConnectionDiagnostics, serializePlatformAdminOperation, serializeExistingAdminAccountMutation } = ctx

  function computeTemplateGrantOverrides(
    account: { isPlatformAdmin: boolean; status: string; roleTemplateId: string | null },
    grants: readonly ModuleGrant[],
    templateById: ReadonlyMap<string, { name: string; moduleKeys: readonly ModuleKey[] }>,
  ): { extraModules: ModuleKey[]; missingModules: ModuleKey[] } {
    if (account.isPlatformAdmin || account.status === 'disabled' || !account.roleTemplateId) {
      return { extraModules: [], missingModules: [] }
    }
    const template = templateById.get(account.roleTemplateId)
    if (!template) {
      return { extraModules: [], missingModules: [] }
    }
    const templateSet = new Set<ModuleKey>(template.moduleKeys)
    const enabledSet = new Set<ModuleKey>(grants.filter((grant) => grant.enabled).map((grant) => grant.moduleKey))
    const extraModules = grants
      .filter((grant) => grant.enabled && !templateSet.has(grant.moduleKey))
      .map((grant) => grant.moduleKey)
    const missingModules = template.moduleKeys.filter((moduleKey) => !enabledSet.has(moduleKey))
    return { extraModules, missingModules }
  }

  app.get('/api/passauth/accounts', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const accounts = await serializePlatformAdminOperation(requestActor.id, [], async () => {
      const onlineAccountIds = new Set(
        onlinePresence.listOnlineUsers((accountId) => repository.getAccountById(accountId)).users.map((user) => user.id),
      )
      const templateById = new Map(
        repository.listRoleTemplates().map((template) => [template.id, template] as const),
      )
      return Promise.all(
        repository
          .listAccounts()
          .filter((account) => !(account.username === 'admin' && account.status === 'disabled'))
          .map(async (account) => {
            const grants = repository.listModuleGrants(account.id)
            const template = account.roleTemplateId ? templateById.get(account.roleTemplateId) ?? null : null
            const feishuBound = options.feishuIdentity
              ? options.feishuIdentity.list(account.id).some((item) => item.status === 'active')
              : false
            return {
              ...toPublicAccount(account),
              isOnline: account.status === 'active' && onlineAccountIds.has(account.id),
              feishuBound,
              roleTemplateName: template?.name ?? null,
              templateGrantOverrides: computeTemplateGrantOverrides(account, grants, templateById),
              displayName: await accountDisplayName(moduleAdminClient, account),
              grants,
            }
          }),
      )
    })

    response.json({
      accounts,
    })
  })

  app.get('/api/passauth/login-records', (request, response) => {
    requirePlatformAdmin(request as AuthenticatedRequest)
    const accountId = typeof request.query.accountId === 'string' && request.query.accountId.trim()
      ? request.query.accountId.trim()
      : undefined
    const rawActions = typeof request.query.actions === 'string'
      ? request.query.actions.split(',').map((item) => item.trim()).filter(Boolean)
      : typeof request.query.action === 'string' && request.query.action.trim()
        ? [request.query.action.trim()]
        : undefined
    const query = typeof request.query.q === 'string' && request.query.q.trim()
      ? request.query.q.trim()
      : undefined
    const parsedLimit = typeof request.query.limit === 'string' ? Number.parseInt(request.query.limit, 10) : Number.NaN
    const parsedOffset = typeof request.query.offset === 'string' ? Number.parseInt(request.query.offset, 10) : Number.NaN
    const filterOptions = {
      ...(accountId ? { accountId } : {}),
      ...(rawActions && rawActions.length > 0 ? { actions: rawActions } : {}),
      ...(query ? { query } : {}),
    }
    const records = repository.listLoginRecords({
      ...filterOptions,
      ...(Number.isFinite(parsedLimit) ? { limit: parsedLimit } : {}),
      ...(Number.isFinite(parsedOffset) ? { offset: parsedOffset } : {}),
    })
    const total = repository.countLoginRecords(filterOptions)
    response.json({ records, total })
  })

  app.get('/api/passauth/accounts/:id/trusted-devices', (request, response) => {
    requirePlatformAdmin(request as AuthenticatedRequest)
    const account = repository.getAccountById(request.params.id)
    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }
    response.set('Cache-Control', 'no-store').json({
      devices: repository.listTrustedDevices(account.id, ''),
    })
  })

  app.get('/api/passauth/system/connections', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)

    response.json({
      connections: await serializePlatformAdminOperation(requestActor.id, [], () => moduleConnectionDiagnostics()),
    })
  })

  app.post('/api/passauth/accounts', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const username = stringField(payload, 'username').trim()
    const displayName = displayNameField(payload, 'displayName')
    const accountType = accountTypeFromPayload(payload)
    const isPlatformAdmin = accountTypeToIsPlatformAdmin(accountType)

    if (username.length < 2) {
      throw new HttpError(400, '用户名至少需要 2 个字符')
    }

    if (Object.hasOwn(payload, 'password')) {
      throw new HttpError(400, '初始密码由系统随机生成，请使用创建响应中的临时密码')
    }

    const temporaryPassword = generateTemporaryPassword()
    const account = await serializePlatformAdminOperation(requestActor.id, [], async (actor) => {
      if (repository.getAccountByUsername(username)) {
        throw new HttpError(409, '账号用户名已存在')
      }

      const passwordHash = await hashPasswordAsync(temporaryPassword)
      return repository.createAccountWithAudit({
        username,
        displayName,
        passwordHash,
        status: 'active',
        isPlatformAdmin,
        mustChangePassword: true,
      }, {
        actorAccountId: actor.id,
        action: 'create_shared_account',
        detail: {
          username,
          displayName: displayName || username,
          isPlatformAdmin,
        },
      })
    })

    response.status(201).json({
      account: {
        ...toPublicAccount(account),
        displayName: await accountDisplayName(moduleAdminClient, account),
        grants: repository.listModuleGrants(account.id),
      },
      credential: {
        username: account.username,
        password: temporaryPassword,
      },
    })
  })

  app.patch('/api/passauth/accounts/:id/profile', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const publicAccount = await serializePlatformAdminOperation(requestActor.id, [request.params.id], async (actor) => {
      const profileSyncTarget = repository.getProfileSyncTarget(request.params.id)

      if (!profileSyncTarget) {
        throw new HttpError(404, '账号不存在')
      }

      const { account, snapshot: expectedProfileSyncSnapshot } = profileSyncTarget

      const accountType = accountTypeField(payload, 'accountType')
      const displayName = displayNameField(payload, 'displayName', account.displayName)
      const isPlatformAdmin = accountType ? accountTypeToIsPlatformAdmin(accountType) : account.isPlatformAdmin
      const accountTypeChanged = isPlatformAdmin !== account.isPlatformAdmin

      if (!hasOwnField(payload, 'displayName') && !accountType) {
        throw new HttpError(400, '没有可更新的账号资料')
      }

      if (accountTypeChanged && stringField(payload, 'confirmation') !== account.username) {
        throw new HttpError(400, '请确认目标账号用户名')
      }

      if (accountTypeChanged && account.id === actor.id && !isPlatformAdmin) {
        throw new HttpError(400, '当前管理员不能取消自己的平台管理员权限')
      }

      const stagedAccount = {
        ...account,
        displayName,
        isPlatformAdmin,
      }
      const synchronizedModuleKeys = await synchronizeEnabledModuleProfiles(
        repository,
        moduleAdminClient,
        stagedAccount,
        expectedProfileSyncSnapshot.enabledGrants.map((grant) => grant.moduleKey),
        actor,
      )
      let updatedAccount: ReturnType<PlatformRepository['setAccountProfileWithAudit']>

      try {
        updatedAccount = repository.setAccountProfileWithAudit(
          account.id,
          { displayName, isPlatformAdmin },
          expectedProfileSyncSnapshot,
          {
            actorAccountId: actor.id,
            targetAccountId: account.id,
            action: 'update_shared_account_profile',
            detail: {
              username: account.username,
              displayName,
              isPlatformAdmin,
            },
          },
        )
      } catch (error) {
        if (error instanceof PlatformCommitOutcomeUnknownError) {
          emitProfileReconciliationEvent({
            actorAccountId: actor.id,
            targetAccountId: account.id,
            moduleKeys: synchronizedModuleKeys,
            stage: 'platform_commit_outcome_unknown',
            status: 500,
            code: error.code,
          })
          throw error
        }

        const { ok: repairVerified, ...compensation } = await repairModuleProfilesToVerifiedCurrent(
          repository,
          moduleAdminClient,
          account.id,
          [...synchronizedModuleKeys].reverse(),
          actor,
        )
        const reconciliationRequired = !repairVerified
        const lastActiveAdminRejected = error instanceof LastActivePlatformAdminError
        const failureAudit = {
          actorAccountId: actor.id,
          targetAccountId: account.id,
          action: reconciliationRequired
            ? 'sync_shared_account_profile_reconciliation_required'
            : 'sync_shared_account_profile_failed',
          detail: {
            attemptedModuleKeys: synchronizedModuleKeys,
            ...compensation,
            failedModuleKey: null,
            failureStage: 'platform_transaction',
            errorCategory: reconciliationRequired
              ? 'reconciliation_required'
              : lastActiveAdminRejected
                ? 'last_active_admin'
                : error instanceof AccountMutationConflictError
                  ? 'concurrent_account_change'
                  : 'platform_transaction',
            status: reconciliationRequired
              ? 503
              : lastActiveAdminRejected
                ? 400
                : error instanceof AccountMutationConflictError
                  ? 409
                  : 500,
          },
        }
        if (reconciliationRequired) {
          try {
            repository.recordAuditLog(failureAudit)
          } catch {
            emitProfileReconciliationEvent({
              actorAccountId: actor.id,
              targetAccountId: account.id,
              moduleKeys: synchronizedModuleKeys,
              stage: 'platform_transaction',
              status: 503,
            })
          }
          throw new ProfileReconciliationRequiredError()
        }
        persistProfileFailureEvidence(repository, failureAudit, {
          actorAccountId: actor.id,
          targetAccountId: account.id,
          moduleKeys: synchronizedModuleKeys,
          stage: 'platform_transaction',
          status: lastActiveAdminRejected
            ? 400
            : error instanceof AccountMutationConflictError
              ? 409
              : 500,
        })
        throw error
      }

      const responseAccount = synchronizedModuleKeys.length > 0
        ? await finalizeCommittedModuleProfiles(
            repository,
            moduleAdminClient,
            updatedAccount.id,
            synchronizedModuleKeys,
            actor,
          )
        : updatedAccount

      return {
        ...toPublicAccount(responseAccount),
        displayName: await accountDisplayName(moduleAdminClient, responseAccount),
        grants: repository.listModuleGrants(responseAccount.id),
      }
    })

    response.json({
      account: publicAccount,
    })
  })

  app.put('/api/passauth/accounts/:id/platform-role-label', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const platformRoleLabel = roleLabelField(payload, 'roleLabel') ?? ''
    const updatedAccount = await serializeExistingAdminAccountMutation(
      requestActor.id,
      request.params.id,
      async (account, actor) => repository.setPlatformRoleLabelWithAudit(account.id, platformRoleLabel, {
        actorAccountId: actor.id,
        targetAccountId: account.id,
        action: 'update_platform_role_label',
        detail: {
          username: account.username,
          platformRoleLabel,
        },
      }),
    )

    response.json({
      account: {
        ...toPublicAccount(updatedAccount),
        displayName: await accountDisplayName(moduleAdminClient, updatedAccount),
        grants: repository.listModuleGrants(updatedAccount.id),
      },
    })
  })

  app.patch('/api/passauth/accounts/:id/status', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const updatedAccount = await serializeExistingAdminAccountMutation(
      requestActor.id,
      request.params.id,
      async (account, actor) => {
        if (stringField(payload, 'confirmation') !== account.username) {
          throw new HttpError(400, '请确认目标账号用户名')
        }

        const status = accountStatusField(payload, 'status')

        if (status === 'disabled' && account.id === actor.id) {
          throw new HttpError(400, '当前管理员不能禁用自己的共享账号')
        }

        return repository.setAccountStatusWithAudit(account.id, status, {
          actorAccountId: actor.id,
          targetAccountId: account.id,
          action: 'update_shared_account_status',
          detail: {
            username: account.username,
            status,
          },
        })
      },
    )
    response.json({
      account: {
        ...toPublicAccount(updatedAccount),
        displayName: await accountDisplayName(moduleAdminClient, updatedAccount),
      },
    })
  })

  app.post('/api/passauth/accounts/:id/password-reset', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const newPassword = stringField(payload, 'newPassword')
    if ('mustChangePassword' in payload && typeof payload.mustChangePassword !== 'boolean') {
      throw new HttpError(400, '密码修改要求必须是布尔值')
    }
    const mustChangePassword = typeof payload.mustChangePassword === 'boolean'
      ? payload.mustChangePassword
      : true

    requireStrongPassword(newPassword)

    const updatedAccount = await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (account.id === actor.id) throw new HttpError(400, '当前管理员不能重置自己的共享密码')
      if (stringField(payload, 'confirmation') !== account.username) {
        throw new HttpError(400, '请确认目标账号用户名')
      }

      return repository.setAccountPasswordWithAudit(account.id, newPassword, {
        mustChangePassword,
        expectedPasswordHash: account.passwordHash,
        expectedStatus: account.status,
      }, {
        actorAccountId: actor.id,
        targetAccountId: account.id,
        action: 'reset_shared_account_password',
        detail: {
          username: account.username,
          mustChangePassword,
        },
      })
    })
    response.json({
      ok: true,
      account: {
        ...toPublicAccount(updatedAccount),
        displayName: await accountDisplayName(moduleAdminClient, updatedAccount),
        grants: repository.listModuleGrants(updatedAccount.id),
      },
    })
  })

  app.post('/api/passauth/accounts/:id/temporary-password', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const temporaryPassword = generateTemporaryPassword()
    const updatedAccount = await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (account.id === actor.id) throw new HttpError(400, '当前管理员不能重置自己的共享密码')

      return repository.setAccountPasswordWithAudit(
        account.id,
        temporaryPassword,
        {
          mustChangePassword: true,
          expectedPasswordHash: account.passwordHash,
          expectedStatus: account.status,
        },
        {
          actorAccountId: actor.id,
          targetAccountId: account.id,
          action: 'generate_shared_account_temporary_password',
          detail: {
            username: account.username,
            mustChangePassword: true,
          },
        },
      )
    })

    response.json({
      account: {
        ...toPublicAccount(updatedAccount),
        displayName: await accountDisplayName(moduleAdminClient, updatedAccount),
        grants: repository.listModuleGrants(updatedAccount.id),
      },
      credential: {
        username: updatedAccount.username,
        password: temporaryPassword,
      },
    })
  })

  app.get('/api/passauth/accounts/:id/module-grants', (request, response) => {
    requirePlatformAdmin(request as AuthenticatedRequest)

    const account = repository.getAccountById(request.params.id)

    if (!account) {
      throw new HttpError(404, '共享账号不存在')
    }

    response.json({ grants: repository.listModuleGrants(account.id) })
  })

}
