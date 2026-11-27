import express from 'express'
import { MODULE_KEYS, parseModuleKey, type ModuleKey } from '@trada/shared/moduleAccess'
import { isPlainObject, stringField } from './accountFieldParsers.js'
import { accountDisplayName } from './accountPresentation.js'
import type { AppContext } from './appContext.js'
import { isCapabilityApp } from './capabilityAdminClient.js'
import type { AuthenticatedRequest } from './createAppTypes.js'
import {
  toPublicAccount,
  type PlatformRoleTemplate,
  type RoleTemplateModulePermissionsMap,
  type RoleTemplateModuleRoleMap,
} from './db/repository.js'
import type { ProfilePermissionModuleKey } from './moduleAdminClient.js'
import {
  ensureModuleProfile,
  finalizeCommittedModuleProfiles,
  moduleErrorMessage,
  moduleMutationActorInput,
} from './profileSupport.js'
import { HttpError, requirePlatformAdmin } from './routeSupport.js'

const VALID_FORMDESK_ROLES = new Set(['admin', 'user'])
const VALID_STOKA_ROLES = new Set([
  'admin',
  'planner',
  'sales_assistant',
  'key_account',
  'upstream_china',
  'upstream_singapore',
  'dashboard_viewer',
])
const VALID_SEAL_ROLES = new Set(['admin', 'operator'])
const VALID_RICHER_ROLES = new Set(['admin', 'finance', 'sales'])
const VALID_PACTA_ROLES = new Set(['admin', 'dispatcher'])

export interface RoleTemplateSyncResult {
  applied: boolean
  skippedForPlatformAdmin: boolean
  enabledModules: ModuleKey[]
  revokedModules: ModuleKey[]
  syncedRoles: Array<{ moduleKey: ModuleKey; role: string }>
  syncedPermissions: Array<{ moduleKey: ModuleKey; permissionKeys: string[] }>
  warnings: Array<{ moduleKey: ModuleKey; message: string }>
}

function parseRoleTemplatePayload(body: unknown): {
  name: string
  description: string
  moduleKeys: ModuleKey[]
  moduleRoles: RoleTemplateModuleRoleMap
  modulePermissions: RoleTemplateModulePermissionsMap
} {
  const payload = isPlainObject(body) ? body : {}
  const name = stringField(payload, 'name').trim()
  if (!name) {
    throw new HttpError(400, '岗位名称不能为空')
  }
  if (name.length > 60) {
    throw new HttpError(400, '岗位名称最多 60 个字符')
  }

  const rawDescription = payload.description
  if (rawDescription !== undefined && rawDescription !== null && typeof rawDescription !== 'string') {
    throw new HttpError(400, '岗位说明必须是文本')
  }
  const description = typeof rawDescription === 'string' ? rawDescription.trim() : ''
  if (description.length > 200) {
    throw new HttpError(400, '岗位说明最多 200 个字符')
  }

  if (!Array.isArray(payload.moduleKeys)) {
    throw new HttpError(400, 'moduleKeys 必须是软件键数组')
  }
  const moduleKeys: ModuleKey[] = []
  const seen = new Set<ModuleKey>()
  for (const item of payload.moduleKeys) {
    if (typeof item !== 'string') {
      throw new HttpError(400, '软件键必须是文本')
    }
    const parsed = parseModuleKey(item)
    if (!parsed) {
      throw new HttpError(400, `不支持的软件键：${item}`)
    }
    if (!seen.has(parsed)) {
      seen.add(parsed)
      moduleKeys.push(parsed)
    }
  }
  const orderedModuleKeys = MODULE_KEYS.filter((key) => seen.has(key))

  const rawRoles = payload.moduleRoles
  if (rawRoles !== undefined && !isPlainObject(rawRoles)) {
    throw new HttpError(400, 'moduleRoles 必须是对象')
  }
  const rolesObj = isPlainObject(rawRoles) ? rawRoles : {}
  const moduleRoles: RoleTemplateModuleRoleMap = {}

  if (seen.has('formdesk') && rolesObj.formdesk !== undefined && rolesObj.formdesk !== '') {
    if (typeof rolesObj.formdesk !== 'string' || !VALID_FORMDESK_ROLES.has(rolesObj.formdesk)) {
      throw new HttpError(400, 'FormDesk 角色无效')
    }
    moduleRoles.formdesk = rolesObj.formdesk as RoleTemplateModuleRoleMap['formdesk']
  }

  if (seen.has('stoka') && rolesObj.stoka !== undefined && rolesObj.stoka !== '') {
    if (typeof rolesObj.stoka !== 'string' || !VALID_STOKA_ROLES.has(rolesObj.stoka)) {
      throw new HttpError(400, 'Stoka 角色无效')
    }
    moduleRoles.stoka = rolesObj.stoka as RoleTemplateModuleRoleMap['stoka']
  }

  if (seen.has('seal') && rolesObj.seal !== undefined && rolesObj.seal !== '') {
    if (typeof rolesObj.seal !== 'string' || !VALID_SEAL_ROLES.has(rolesObj.seal)) {
      throw new HttpError(400, 'Seal 角色无效')
    }
    moduleRoles.seal = rolesObj.seal as RoleTemplateModuleRoleMap['seal']
  }

  if (seen.has('richer') && rolesObj.richer !== undefined && rolesObj.richer !== '') {
    if (typeof rolesObj.richer !== 'string' || !VALID_RICHER_ROLES.has(rolesObj.richer)) {
      throw new HttpError(400, 'Richer 角色无效')
    }
    moduleRoles.richer = rolesObj.richer as RoleTemplateModuleRoleMap['richer']
  }

  if (seen.has('pacta') && rolesObj.pacta !== undefined && rolesObj.pacta !== '') {
    if (typeof rolesObj.pacta !== 'string' || !VALID_PACTA_ROLES.has(rolesObj.pacta)) {
      throw new HttpError(400, 'Pacta 角色无效')
    }
    moduleRoles.pacta = rolesObj.pacta as RoleTemplateModuleRoleMap['pacta']
  }

  const rawPermissions = payload.modulePermissions
  if (rawPermissions !== undefined && !isPlainObject(rawPermissions)) {
    throw new HttpError(400, 'modulePermissions 必须是对象')
  }
  const permissionsObj = isPlainObject(rawPermissions) ? rawPermissions : {}
  const modulePermissions: RoleTemplateModulePermissionsMap = {}
  for (const [rawKey, rawValue] of Object.entries(permissionsObj)) {
    const parsedKey = parseModuleKey(rawKey)
    if (!parsedKey) {
      throw new HttpError(400, `modulePermissions 包含不支持的软件键：${rawKey}`)
    }
    if (!seen.has(parsedKey)) continue
    if (!Array.isArray(rawValue) || rawValue.some((item) => typeof item !== 'string')) {
      throw new HttpError(400, `${parsedKey} 的细分权限必须是字符串数组`)
    }
    const deduped: string[] = []
    const seenPerm = new Set<string>()
    for (const item of rawValue) {
      const trimmed = item.trim()
      if (!trimmed || seenPerm.has(trimmed)) continue
      seenPerm.add(trimmed)
      deduped.push(trimmed)
    }
    modulePermissions[parsedKey] = deduped
  }

  return {
    name,
    description,
    moduleKeys: orderedModuleKeys,
    moduleRoles,
    modulePermissions,
  }
}

function templateWithCount(
  template: PlatformRoleTemplate,
  accounts: ReadonlyArray<{ roleTemplateId: string | null }>,
) {
  return {
    ...template,
    assignedAccountCount: accounts.filter((account) => account.roleTemplateId === template.id).length,
  }
}

export function registerOrgRoleRoutes(app: express.Express, ctx: AppContext) {
  const {
    repository,
    options,
    onlinePresence,
    moduleAdminClient,
    serializePlatformAdminOperation,
    serializeExistingAdminAccountMutation,
  } = ctx

  app.get('/api/passauth/role-templates', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const templates = await serializePlatformAdminOperation(requestActor.id, [], async () => {
      const accounts = repository.listAccounts().filter((account) => !(account.username === 'admin' && account.status === 'disabled'))
      return repository.listRoleTemplates().map((template) => templateWithCount(template, accounts))
    })
    response.json({ templates })
  })

  app.post('/api/passauth/role-templates', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const parsed = parseRoleTemplatePayload(request.body)
    const template = await serializePlatformAdminOperation(requestActor.id, [], async (actor) =>
      repository.createRoleTemplateWithAudit(parsed, {
        actorAccountId: actor.id,
        action: 'create_role_template',
        detail: {},
      }),
    )
    response.status(201).json({
      template: {
        ...template,
        assignedAccountCount: 0,
      },
    })
  })

  app.put('/api/passauth/role-templates/:id', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const parsed = parseRoleTemplatePayload(request.body)
    const template = await serializePlatformAdminOperation(requestActor.id, [], async (actor) => {
      const updated = repository.updateRoleTemplateWithAudit(request.params.id, parsed, {
        actorAccountId: actor.id,
        action: 'update_role_template',
        detail: {},
      })
      const accounts = repository.listAccounts().filter((account) => !(account.username === 'admin' && account.status === 'disabled'))
      return templateWithCount(updated, accounts)
    })
    response.json({ template })
  })

  app.delete('/api/passauth/role-templates/:id', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    await serializePlatformAdminOperation(requestActor.id, [], async (actor) => {
      repository.deleteRoleTemplateWithAudit(request.params.id, {
        actorAccountId: actor.id,
        action: 'delete_role_template',
        detail: {},
      })
    })
    response.json({ ok: true })
  })

  app.get('/api/passauth/org-tree', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = await serializePlatformAdminOperation(requestActor.id, [], async () => {
      const rawAccounts = repository
        .listAccounts()
        .filter((account) => !(account.username === 'admin' && account.status === 'disabled'))
      const templates = repository.listRoleTemplates().map((template) => templateWithCount(template, rawAccounts))
      const directChildrenCount = new Map<string, number>()
      for (const account of rawAccounts) {
        if (account.managerAccountId) {
          directChildrenCount.set(
            account.managerAccountId,
            (directChildrenCount.get(account.managerAccountId) ?? 0) + 1,
          )
        }
      }

      const onlineAccountIds = new Set(
        onlinePresence.listOnlineUsers((accountId) => repository.getAccountById(accountId)).users.map((user) => user.id),
      )

      const accounts = await Promise.all(
        rawAccounts.map(async (account) => {
          const subordinateIds = repository.listSubordinateAccountIds(account.id)
          const directSubordinateCount = directChildrenCount.get(account.id) ?? 0
          const feishuBound = options.feishuIdentity
            ? options.feishuIdentity.list(account.id).some((item) => item.status === 'active')
            : false
          return {
            ...toPublicAccount(account),
            isOnline: account.status === 'active' && onlineAccountIds.has(account.id),
            feishuBound,
            inOrgTree: account.inOrgTree || Boolean(account.managerAccountId) || directSubordinateCount > 0,
            displayName: await accountDisplayName(moduleAdminClient, account),
            grants: repository.listModuleGrants(account.id),
            directSubordinateCount,
            totalSubordinateCount: subordinateIds.length,
          }
        }),
      )

      return { accounts, templates }
    })

    response.json(payload)
  })

  app.put('/api/passauth/accounts/:id/manager', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const rawManagerId = payload.managerAccountId
    if (rawManagerId !== null && rawManagerId !== undefined && typeof rawManagerId !== 'string') {
      throw new HttpError(400, 'managerAccountId 必须是字符串或 null')
    }
    const managerAccountId = typeof rawManagerId === 'string' && rawManagerId.trim() ? rawManagerId.trim() : null
    if (payload.inOrgTree !== undefined && typeof payload.inOrgTree !== 'boolean') {
      throw new HttpError(400, 'inOrgTree 必须是布尔值')
    }
    const inOrgTree = payload.inOrgTree as boolean | undefined

    const updatedAccount = await serializeExistingAdminAccountMutation(
      requestActor.id,
      request.params.id,
      async (account, actor) =>
        repository.setAccountManagerWithAudit(
          account.id,
          managerAccountId,
          {
            actorAccountId: actor.id,
            targetAccountId: account.id,
            action: 'update_account_manager',
            detail: {
              username: account.username,
              previousManagerAccountId: account.managerAccountId,
              managerAccountId,
              previousInOrgTree: account.inOrgTree,
              inOrgTree: managerAccountId ? true : inOrgTree !== false,
            },
          },
          { inOrgTree },
        ),
    )

    response.json({
      account: {
        ...toPublicAccount(updatedAccount),
        displayName: await accountDisplayName(moduleAdminClient, updatedAccount),
        grants: repository.listModuleGrants(updatedAccount.id),
      },
    })
  })

  app.put('/api/passauth/accounts/:id/role-template', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const rawTemplateId = payload.roleTemplateId
    if (rawTemplateId !== null && rawTemplateId !== undefined && typeof rawTemplateId !== 'string') {
      throw new HttpError(400, 'roleTemplateId 必须是字符串或 null')
    }
    const roleTemplateId = typeof rawTemplateId === 'string' && rawTemplateId.trim() ? rawTemplateId.trim() : null
    if (payload.applyPermissions !== undefined && typeof payload.applyPermissions !== 'boolean') {
      throw new HttpError(400, 'applyPermissions 必须是布尔值')
    }
    const applyPermissions = payload.applyPermissions !== false
    if (payload.revokeUnlistedModules !== undefined && typeof payload.revokeUnlistedModules !== 'boolean') {
      throw new HttpError(400, 'revokeUnlistedModules 必须是布尔值')
    }
    const revokeUnlistedModules = payload.revokeUnlistedModules === true

    const result = await serializeExistingAdminAccountMutation(
      requestActor.id,
      request.params.id,
      async (lockedAccount, actor) => {
        const template = roleTemplateId ? repository.getRoleTemplateById(roleTemplateId) : null
        if (roleTemplateId && !template) {
          throw new HttpError(404, '岗位模板不存在')
        }

        const updatedAccount = repository.setAccountRoleTemplateWithAudit(
          lockedAccount.id,
          roleTemplateId,
          {
            actorAccountId: actor.id,
            targetAccountId: lockedAccount.id,
            action: 'assign_account_role_template',
            detail: {
              username: lockedAccount.username,
              roleTemplateId,
              roleTemplateName: template?.name ?? null,
              applyPermissions,
            },
          },
        )

        const syncResult: RoleTemplateSyncResult = {
          applied: Boolean(template && applyPermissions),
          skippedForPlatformAdmin: Boolean(template && applyPermissions && updatedAccount.isPlatformAdmin),
          enabledModules: [],
          revokedModules: [],
          syncedRoles: [],
          syncedPermissions: [],
          warnings: [],
        }

        if (template && applyPermissions && !updatedAccount.isPlatformAdmin) {
          const actorInput = moduleMutationActorInput(actor, updatedAccount)
          const templateModuleSet = new Set<ModuleKey>(template.moduleKeys)

          if (revokeUnlistedModules) {
            for (const moduleKey of MODULE_KEYS) {
              if (templateModuleSet.has(moduleKey)) continue
              try {
                const profileSyncTarget = repository.getProfileSyncTarget(updatedAccount.id)
                if (!profileSyncTarget) throw new HttpError(404, '共享账号不存在')
                const currentGrant = repository.getModuleGrant(updatedAccount.id, moduleKey)
                if (currentGrant.enabled) {
                  repository.setModuleGrantWithAudit(
                    updatedAccount.id,
                    moduleKey,
                    false,
                    undefined,
                    { profile: profileSyncTarget.snapshot, previousGrant: currentGrant },
                    {
                      actorAccountId: actor.id,
                      targetAccountId: updatedAccount.id,
                      action: 'revoke_role_template_module_grant',
                      moduleKey,
                      detail: {
                        username: updatedAccount.username,
                        roleTemplateId: template.id,
                        roleTemplateName: template.name,
                        enabled: false,
                      },
                    },
                  )
                  syncResult.revokedModules.push(moduleKey)
                }
              } catch (error) {
                const message = error instanceof HttpError ? error.message : moduleErrorMessage(error)
                syncResult.warnings.push({ moduleKey, message })
              }
            }
          }

          for (const moduleKey of template.moduleKeys) {
            try {
              const profileSyncTarget = repository.getProfileSyncTarget(updatedAccount.id)
              if (!profileSyncTarget) {
                throw new HttpError(404, '共享账号不存在')
              }
              const currentGrant = repository.getModuleGrant(updatedAccount.id, moduleKey)
              if (!currentGrant.enabled) {
                await ensureModuleProfile(moduleKey, moduleAdminClient, profileSyncTarget.account, actor)
                repository.setModuleGrantWithAudit(
                  updatedAccount.id,
                  moduleKey,
                  true,
                  undefined,
                  { profile: profileSyncTarget.snapshot, previousGrant: currentGrant },
                  {
                    actorAccountId: actor.id,
                    targetAccountId: updatedAccount.id,
                    action: 'apply_role_template_module_grant',
                    moduleKey,
                    detail: {
                      username: updatedAccount.username,
                      roleTemplateId: template.id,
                      roleTemplateName: template.name,
                      enabled: true,
                    },
                  },
                )
                await finalizeCommittedModuleProfiles(
                  repository,
                  moduleAdminClient,
                  updatedAccount.id,
                  [moduleKey],
                  actor,
                )
                syncResult.enabledModules.push(moduleKey)
              }

              const templatePermissions = template.modulePermissions?.[moduleKey]
              if (templatePermissions !== undefined) {
                if (isCapabilityApp(moduleKey)) {
                  if (!options.capabilityAdminClient) {
                    throw new HttpError(503, `${moduleKey} 权限接口未配置`)
                  }
                  const current = await options.capabilityAdminClient.get(moduleKey, updatedAccount.id, false)
                  const desiredSet = new Set(templatePermissions)
                  const deniedKeys = current.catalog
                    .filter((item) => !item.adminOnly && !desiredSet.has(item.key))
                    .map((item) => item.key)
                  const updated = await options.capabilityAdminClient.set(moduleKey, updatedAccount.id, {
                    deniedKeys,
                    version: current.version,
                    actorAuthUserId: actor.id,
                    targetIsPlatformAdmin: false,
                  })
                  syncResult.syncedPermissions.push({
                    moduleKey,
                    permissionKeys: updated.effectivePermissionKeys,
                  })
                } else {
                  if (!moduleAdminClient?.setModuleEffectivePermissions) {
                    throw new HttpError(503, `${moduleKey} 细分权限接口未配置`)
                  }
                  await ensureModuleProfile(moduleKey, moduleAdminClient, profileSyncTarget.account, actor)
                  const updated = await moduleAdminClient.setModuleEffectivePermissions(
                    moduleKey as ProfilePermissionModuleKey,
                    updatedAccount.id,
                    {
                      ...actorInput,
                      permissionKeys: templatePermissions,
                    },
                  )
                  syncResult.syncedPermissions.push({
                    moduleKey,
                    permissionKeys: updated.pagePermissions?.effectivePermissionKeys ?? templatePermissions,
                  })
                }
              } else if (moduleKey === 'formdesk' && template.moduleRoles.formdesk) {
                if (!moduleAdminClient?.setFormDeskRole) {
                  throw new HttpError(503, 'FormDesk 角色权限接口未配置')
                }
                await moduleAdminClient.setFormDeskRole(updatedAccount.id, {
                  ...actorInput,
                  role: template.moduleRoles.formdesk,
                })
                syncResult.syncedRoles.push({ moduleKey, role: template.moduleRoles.formdesk })
              } else if (moduleKey === 'stoka' && template.moduleRoles.stoka) {
                if (!moduleAdminClient?.setStokaRole) {
                  throw new HttpError(503, 'Stoka 角色权限接口未配置')
                }
                await moduleAdminClient.setStokaRole(updatedAccount.id, {
                  ...actorInput,
                  role: template.moduleRoles.stoka,
                  status: 'active',
                })
                syncResult.syncedRoles.push({ moduleKey, role: template.moduleRoles.stoka })
              } else if (moduleKey === 'seal' && template.moduleRoles.seal) {
                if (!moduleAdminClient?.setSealRole) {
                  throw new HttpError(503, 'Seal 角色权限接口未配置')
                }
                await moduleAdminClient.setSealRole(updatedAccount.id, {
                  ...actorInput,
                  role: template.moduleRoles.seal,
                })
                syncResult.syncedRoles.push({ moduleKey, role: template.moduleRoles.seal })
              } else if (moduleKey === 'richer' && template.moduleRoles.richer) {
                if (!moduleAdminClient?.setRicherRole) {
                  throw new HttpError(503, 'Richer 角色权限接口未配置')
                }
                await moduleAdminClient.setRicherRole(updatedAccount.id, {
                  ...actorInput,
                  role: template.moduleRoles.richer,
                  status: 'active',
                  reason: `PassAuth 岗位模板「${template.name}」同步管理会计角色`,
                })
                syncResult.syncedRoles.push({ moduleKey, role: template.moduleRoles.richer })
              } else if (moduleKey === 'pacta' && template.moduleRoles.pacta) {
                if (!moduleAdminClient?.setPactaRole) {
                  throw new HttpError(503, 'Pacta 角色权限接口未配置')
                }
                await moduleAdminClient.setPactaRole(updatedAccount.id, {
                  ...actorInput,
                  role: template.moduleRoles.pacta,
                })
                syncResult.syncedRoles.push({ moduleKey, role: template.moduleRoles.pacta })
              }
            } catch (error) {
              const message = error instanceof HttpError ? error.message : moduleErrorMessage(error)
              syncResult.warnings.push({ moduleKey, message })
            }
          }
        }

        const refreshed = repository.getAccountById(updatedAccount.id) ?? updatedAccount
        return {
          account: {
            ...toPublicAccount(refreshed),
            displayName: await accountDisplayName(moduleAdminClient, refreshed),
            grants: repository.listModuleGrants(refreshed.id),
          },
          syncResult,
        }
      },
    )

    response.json(result)
  })
}
