import express from 'express'
import type { ModuleKey } from '@trada/shared/moduleAccess'
import { isPlainObject, moduleKeyFromParam, stringField } from './accountFieldParsers.js'
import { accountDisplayName } from './accountPresentation.js'
import type { AppContext } from './appContext.js'
import { isCapabilityApp } from './capabilityAdminClient.js'
import type { AuthenticatedRequest } from './createAppTypes.js'
import { toPublicAccount } from './db/repository.js'
import { ModuleAdminHttpError, type PactaRole, type RicherRole, type StokaRole } from './moduleAdminClient.js'
import {
  ensureModuleProfile,
  finalizeCommittedModuleProfiles,
  moduleErrorMessage,
  moduleMutationActorInput,
  modulePermissionContext,
  modulePermissionResult,
} from './profileSupport.js'
import { HttpError, requirePlatformAdmin } from './routeSupport.js'
import { syncModulePermissionsForAccount } from './rolePermissionSync.js'

const ROLE_BASED_MODULES = new Set<ModuleKey>(['formdesk', 'stoka', 'seal', 'richer', 'pacta'])

export function registerSoftwareAccessRoutes(app: express.Express, ctx: AppContext) {
  const {
    repository,
    options,
    onlinePresence,
    moduleAdminClient,
    serializePlatformAdminOperation,
  } = ctx

  app.get('/api/passauth/apps/:moduleKey/members', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const moduleKey = moduleKeyFromParam(request.params.moduleKey)
    const includeDisabled = request.query.includeDisabled === 'true'

    const payload = await serializePlatformAdminOperation(requestActor.id, [], async () => {
      const onlineAccountIds = new Set(
        onlinePresence.listOnlineUsers((accountId) => repository.getAccountById(accountId)).users.map((user) => user.id),
      )
      const templateById = new Map(
        repository.listRoleTemplates().map((template) => [template.id, template.name] as const),
      )
      const allAccounts = repository
        .listAccounts()
        .filter((account) => !(account.username === 'admin' && account.status === 'disabled'))
        .filter((account) => includeDisabled || account.status === 'active')

      const authorized = allAccounts.filter((account) =>
        account.isPlatformAdmin || repository.getModuleGrant(account.id, moduleKey).enabled,
      )

      const pactaBulk = moduleKey === 'pacta' && moduleAdminClient?.listPactaUsers && !moduleAdminClient?.getPactaPermissions
        ? await modulePermissionResult(() => moduleAdminClient.listPactaUsers!())
        : null
      const pactaUserMap = pactaBulk?.ok
        ? new Map(pactaBulk.data.users.map((user) => [user.authUserId, user] as const))
        : null

      const members = await Promise.all(
        authorized.map(async (account) => {
          const grant = repository.getModuleGrant(account.id, moduleKey)
          const feishuBound = options.feishuIdentity
            ? options.feishuIdentity.list(account.id).some((item) => item.status === 'active')
            : false

          const accountSummary = {
            ...toPublicAccount(account),
            displayName: await accountDisplayName(moduleAdminClient, account),
            isOnline: account.status === 'active' && onlineAccountIds.has(account.id),
            feishuBound,
            roleTemplateName: account.roleTemplateId ? templateById.get(account.roleTemplateId) ?? null : null,
          }

          if (isCapabilityApp(moduleKey)) {
            const capabilities = options.capabilityAdminClient
              ? await modulePermissionResult(() =>
                  options.capabilityAdminClient!.get(moduleKey, account.id, account.isPlatformAdmin),
                )
              : {
                  ok: false as const,
                  error: { status: 503, message: '模块权限管理未配置', category: 'unconfigured' },
                }
            return { account: accountSummary, grant, capabilities }
          }

          if (moduleKey === 'pacta' && pactaBulk) {
            if (!pactaBulk.ok) {
              return { account: accountSummary, grant, businessPermission: pactaBulk }
            }
            const profile = pactaUserMap?.get(account.id) ?? null
            const effectiveRole: PactaRole = account.isPlatformAdmin ? 'admin' : (profile?.role ?? 'dispatcher')
            return {
              account: accountSummary,
              grant,
              businessPermission: {
                ok: true as const,
                data: {
                  profile,
                  effectiveRole,
                  customerGroups: pactaBulk.data.customerGroups,
                  customerScope: {
                    customerGroupIds: account.isPlatformAdmin ? [] : (profile?.customerGroupIds ?? []),
                    locked: account.isPlatformAdmin,
                  },
                  roles: [
                    { role: 'admin' as const, label: '管理员' },
                    { role: 'dispatcher' as const, label: '履约制单员' },
                  ],
                },
              },
            }
          }

          const businessPermission = await modulePermissionResult(async () => {
            if (!moduleAdminClient) {
              throw new ModuleAdminHttpError(503, '模块权限管理未配置')
            }
            const context = modulePermissionContext(account)
            if (moduleKey === 'formdesk') return moduleAdminClient.getFormDeskPermissions(account.id, context)
            if (moduleKey === 'stoka') return moduleAdminClient.getStokaPermissions(account.id, context)
            if (moduleKey === 'seal') {
              if (!moduleAdminClient.getSealPermissions) throw new ModuleAdminHttpError(503, 'Seal 模块权限管理未配置')
              return moduleAdminClient.getSealPermissions(account.id, context)
            }
            if (moduleKey === 'richer') {
              if (!moduleAdminClient.getRicherPermissions) throw new ModuleAdminHttpError(503, '管理会计模块权限管理未配置')
              return moduleAdminClient.getRicherPermissions(account.id, context)
            }
            if (!moduleAdminClient.getPactaPermissions) throw new ModuleAdminHttpError(503, 'Pacta 模块权限管理未配置')
            return moduleAdminClient.getPactaPermissions(account.id, context)
          })

          return {
            account: accountSummary,
            grant,
            businessPermission,
            ...(moduleKey === 'richer' ? { subordinateAccountIds: repository.listSubordinateAccountIds(account.id) } : {}),
          }
        }),
      )

      return {
        moduleKey,
        paradigm: ROLE_BASED_MODULES.has(moduleKey) ? 'role_scope' : 'capability',
        members,
        ...(pactaBulk?.ok ? { customerGroups: pactaBulk.data.customerGroups } : {}),
      }
    })

    response.json(payload)
  })

  app.post('/api/passauth/apps/:moduleKey/grants', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const moduleKey = moduleKeyFromParam(request.params.moduleKey)
    const payload = isPlainObject(request.body) ? request.body : {}
    if (!Array.isArray(payload.accountIds) || payload.accountIds.length === 0) {
      throw new HttpError(400, '请选择至少一个目标账号')
    }
    const accountIds = [...new Set(
      payload.accountIds
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter(Boolean),
    )]
    if (accountIds.length === 0) {
      throw new HttpError(400, '请选择至少一个目标账号')
    }
    const requestedRole = stringField(payload, 'role').trim()

    const result = await serializePlatformAdminOperation(requestActor.id, accountIds, async (actor) => {
      const grantedAccountIds: string[] = []
      const skippedAccountIds: string[] = []
      const warnings: Array<{ accountId: string; message: string }> = []

      for (const accountId of accountIds) {
        const profileSyncTarget = repository.getProfileSyncTarget(accountId)
        if (!profileSyncTarget) {
          warnings.push({ accountId, message: '共享账号不存在' })
          continue
        }
        const account = profileSyncTarget.account
        if (account.status !== 'active' || account.isPlatformAdmin) {
          skippedAccountIds.push(accountId)
          continue
        }

        const currentGrant = repository.getModuleGrant(account.id, moduleKey)
        try {
          let newlyGranted = false
          if (!currentGrant.enabled) {
            await ensureModuleProfile(moduleKey, moduleAdminClient, account, actor)
            repository.setModuleGrantWithAudit(
              account.id,
              moduleKey,
              true,
              undefined,
              { profile: profileSyncTarget.snapshot, previousGrant: currentGrant },
              {
                actorAccountId: actor.id,
                targetAccountId: account.id,
                action: 'batch_grant_module_access',
                moduleKey,
                detail: {
                  username: account.username,
                  enabled: true,
                  ...(requestedRole ? { role: requestedRole } : {}),
                },
              },
            )
            const finalizedAccount = await finalizeCommittedModuleProfiles(
              repository,
              moduleAdminClient,
              account.id,
              [moduleKey],
              actor,
            )
            grantedAccountIds.push(accountId)
            newlyGranted = true

            if (!requestedRole) {
              const syncResult = await syncModulePermissionsForAccount({
                moduleKey,
                account: finalizedAccount,
                actor,
                repository,
                moduleAdminClient,
                capabilityAdminClient: options.capabilityAdminClient,
              })
              if (syncResult.warning) {
                warnings.push({ accountId, message: syncResult.warning })
              }
            }
          } else {
            skippedAccountIds.push(accountId)
          }

          if (requestedRole) {
            const actorInput = moduleMutationActorInput(actor, account)
            if (moduleKey === 'formdesk' && (requestedRole === 'admin' || requestedRole === 'user') && moduleAdminClient?.setFormDeskRole) {
              await moduleAdminClient.setFormDeskRole(account.id, { ...actorInput, role: requestedRole })
            } else if (moduleKey === 'stoka' && moduleAdminClient?.setStokaRole) {
              await moduleAdminClient.setStokaRole(account.id, { ...actorInput, role: requestedRole as StokaRole, status: 'active' })
            } else if (moduleKey === 'seal' && moduleAdminClient?.setSealRole) {
              await moduleAdminClient.setSealRole(account.id, { ...actorInput, role: requestedRole })
            } else if (moduleKey === 'richer' && (requestedRole === 'admin' || requestedRole === 'finance' || requestedRole === 'sales') && moduleAdminClient?.setRicherRole) {
              await moduleAdminClient.setRicherRole(account.id, {
                ...actorInput,
                role: requestedRole as RicherRole,
                status: 'active',
                reason: 'PassAuth 软件授权批量开通角色',
              })
            } else if (moduleKey === 'pacta' && (requestedRole === 'admin' || requestedRole === 'dispatcher') && moduleAdminClient?.setPactaRole) {
              await moduleAdminClient.setPactaRole(account.id, { ...actorInput, role: requestedRole as PactaRole })
            }
          } else if (!newlyGranted) {
            // Already enabled and no explicit role requested: keep existing permissions untouched.
          }
        } catch (error) {
          const message = error instanceof HttpError ? error.message : moduleErrorMessage(error)
          warnings.push({ accountId, message })
        }
      }

      return { moduleKey, grantedAccountIds, skippedAccountIds, warnings }
    })

    response.json(result)
  })
}
