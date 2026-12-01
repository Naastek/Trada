import express from 'express'
import { registerCapabilityAdminRoutes } from './capabilityAdminRoutes.js'
import { isCapabilityApp } from './capabilityAdminClient.js'
import { registerModuleAccessStatusRoute, settleAllBeforeThrowing } from './moduleAccessRoutes.js'

import { MODULE_KEYS, parseModuleKey, READ_ONLY_PREVIEW_COOKIE } from '@trada/shared/moduleAccess'
import {
  appRoleField,
  booleanField,
  formDeskRoleField,
  hasOwnField,
  isPlainObject,
  moduleKeyFromParam,
  moduleRoleLabelPayload,
  pactaRoleField,
  permissionKeyArrayField,
  roleLabelField,
  sealStatusField,
  stokaRoleField,
  stokaStatusField,
  stringArrayField,
  stringField,
} from './accountFieldParsers.js'
import type { AppContext } from './appContext.js'
import type { AuthenticatedRequest } from './createAppTypes.js'
import { READ_ONLY_PREVIEW_TTL_MS } from './db/readOnlyPreview.js'
import { AccountMutationConflictError, PlatformCommitOutcomeUnknownError, type PlatformRepository } from './db/repository.js'
import { ModuleAdminHttpError, type ProfilePermissionModuleKey, type RicherLocalStatus, type RicherRole } from './moduleAdminClient.js'
import {
  assertModulePermissionsEditable,
  ensureModuleProfile,
  finalizeCommittedModuleProfiles,
  moduleLaunchUrl,
  moduleMutationActorInput,
  modulePermissionContext,
  modulePermissionResult,
  provisionModuleProfileForRead,
  repairModuleProfilesToVerifiedCurrent,
} from './profileSupport.js'
import {
  emitProfileReconciliationEvent,
  HttpError,
  persistProfileFailureEvidence,
  ProfileReconciliationRequiredError,
  requirePlatformAdmin,
} from './routeSupport.js'
import { syncModulePermissionsForAccount, type ModuleGrantPermissionSyncResult } from './rolePermissionSync.js'

function assertOptionalConfirmation(payload: Record<string, unknown>, username: string) {
  if (hasOwnField(payload, 'confirmation') && stringField(payload, 'confirmation') !== username) {
    throw new HttpError(400, '请确认目标账号用户名')
  }
}

export function registerAccountPermissionRoutes(app: express.Express, ctx: AppContext) {
  const { repository, options, sessionCookiePath, secureSessionCookie, moduleAdminClient, resolveModuleAccessStatus, serializeExistingAdminAccountMutation } = ctx
  registerCapabilityAdminRoutes(app, {
    client: options.capabilityAdminClient,
    withAccount: (request, operation) => serializeExistingAdminAccountMutation(requirePlatformAdmin(request as AuthenticatedRequest).id, String(request.params.id), operation),
    access: resolveModuleAccessStatus,
  })

  app.get('/api/passauth/accounts/:id/business-permissions', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const requestActor = requirePlatformAdmin(authRequest)
    const isReadOnlyPreview = Boolean(authRequest.readonlyPreview)
    const selectedModule = request.query.moduleKey === undefined ? null : parseModuleKey(typeof request.query.moduleKey === 'string' ? request.query.moduleKey : '')
    if (request.query.moduleKey !== undefined && !selectedModule) throw new HttpError(400, 'App 无效')
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      const [formdesk, stoka, seal, richer, pacta] = await settleAllBeforeThrowing([
        selectedModule && selectedModule !== 'formdesk'
          ? Promise.resolve({ ok: false as const, error: { status: 404, message: '', category: 'not_requested' } })
          : moduleAdminClient
          ? modulePermissionResult(async () => {
              let currentAccount = account
              if (
                !isReadOnlyPreview &&
                (account.isPlatformAdmin || repository.getModuleGrant(account.id, 'formdesk').enabled) &&
                moduleAdminClient.provisionFormDeskProfile
              ) {
                currentAccount = await provisionModuleProfileForRead(
                  repository,
                  moduleAdminClient,
                  'formdesk',
                  account.id,
                  actor,
                )
              }
              return moduleAdminClient.getFormDeskPermissions(account.id, modulePermissionContext(currentAccount))
            })
          : Promise.resolve({
              ok: false as const,
              error: { status: 503, message: 'FormDesk 模块权限管理未配置', category: 'unconfigured' },
            }),
        selectedModule && selectedModule !== 'stoka'
          ? Promise.resolve({ ok: false as const, error: { status: 404, message: '', category: 'not_requested' } })
          : moduleAdminClient
          ? modulePermissionResult(async () => {
              let currentAccount = account
              if (
                !isReadOnlyPreview &&
                (account.isPlatformAdmin || repository.getModuleGrant(account.id, 'stoka').enabled) &&
                moduleAdminClient.provisionStokaProfile
              ) {
                currentAccount = await provisionModuleProfileForRead(
                  repository,
                  moduleAdminClient,
                  'stoka',
                  account.id,
                  actor,
                )
              }
              return moduleAdminClient.getStokaPermissions(account.id, modulePermissionContext(currentAccount))
            })
          : Promise.resolve({
              ok: false as const,
              error: { status: 503, message: 'Stoka 模块权限管理未配置', category: 'unconfigured' },
            }),
        selectedModule && selectedModule !== 'seal'
          ? Promise.resolve({ ok: false as const, error: { status: 404, message: '', category: 'not_requested' } })
          : moduleAdminClient?.getSealPermissions
          ? modulePermissionResult(async () => {
              let currentAccount = account
              if (
                !isReadOnlyPreview &&
                (account.isPlatformAdmin || repository.getModuleGrant(account.id, 'seal').enabled) &&
                moduleAdminClient.provisionSealProfile
              ) {
                currentAccount = await provisionModuleProfileForRead(
                  repository,
                  moduleAdminClient,
                  'seal',
                  account.id,
                  actor,
                )
              }
              return moduleAdminClient.getSealPermissions?.(account.id, modulePermissionContext(currentAccount)) ?? Promise.reject(new ModuleAdminHttpError(503, 'Seal 权限接口未配置'))
            })
          : Promise.resolve({
              ok: false as const,
              error: { status: 503, message: 'Seal 模块权限管理未配置', category: 'unconfigured' },
            }),
        selectedModule && selectedModule !== 'richer'
          ? Promise.resolve({ ok: false as const, error: { status: 404, message: '', category: 'not_requested' } })
          : moduleAdminClient?.getRicherPermissions
          ? modulePermissionResult(async () => {
              let currentAccount = account
              if (
                !isReadOnlyPreview &&
                (account.isPlatformAdmin || repository.getModuleGrant(account.id, 'richer').enabled) &&
                moduleAdminClient.provisionRicherProfile
              ) {
                currentAccount = await provisionModuleProfileForRead(
                  repository,
                  moduleAdminClient,
                  'richer',
                  account.id,
                  actor,
                )
              }
              return moduleAdminClient.getRicherPermissions?.(account.id, modulePermissionContext(currentAccount)) ?? Promise.reject(new ModuleAdminHttpError(503, '管理会计权限接口未配置'))
            })
          : Promise.resolve({
              ok: false as const,
              error: { status: 503, message: '管理会计模块权限管理未配置', category: 'unconfigured' },
            }),
        selectedModule && selectedModule !== 'pacta'
          ? Promise.resolve({ ok: false as const, error: { status: 404, message: '', category: 'not_requested' } })
          : moduleAdminClient?.getPactaPermissions
          ? modulePermissionResult(async () => {
              let currentAccount = account
              if (
                !isReadOnlyPreview &&
                (account.isPlatformAdmin || repository.getModuleGrant(account.id, 'pacta').enabled) &&
                moduleAdminClient.provisionPactaProfile
              ) {
                currentAccount = await provisionModuleProfileForRead(
                  repository,
                  moduleAdminClient,
                  'pacta',
                  account.id,
                  actor,
                )
              }
              return moduleAdminClient.getPactaPermissions?.(account.id, modulePermissionContext(currentAccount)) ?? Promise.reject(new ModuleAdminHttpError(503, 'Pacta 权限接口未配置'))
            })
          : Promise.resolve({
              ok: false as const,
              error: { status: 503, message: 'Pacta 模块权限管理未配置', category: 'unconfigured' },
            }),
      ])
      return { formdesk, stoka, seal, richer, pacta }
    }))
  })

  registerModuleAccessStatusRoute(app, {
    withAccount: (request, operation) => serializeExistingAdminAccountMutation(requirePlatformAdmin(request as AuthenticatedRequest).id, String(request.params.id), operation),
    access: resolveModuleAccessStatus,
  })

  app.put('/api/passauth/accounts/:id/business-permissions/formdesk/phone', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    if (typeof payload.phone !== 'string') {
      throw new HttpError(400, '负责人联系电话必须是字符串')
    }
    const phone = payload.phone.trim()
    if (phone.length > 40) {
      throw new HttpError(400, '负责人联系电话不能超过 40 个字符')
    }
    const profile = await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setFormDeskPhone) {
        throw new HttpError(503, 'FormDesk 负责人联系电话接口未配置')
      }
      if (!account.isPlatformAdmin && !repository.getModuleGrant(account.id, 'formdesk').enabled) {
        throw new HttpError(409, '该账号尚未开通 FormDesk')
      }
      if (moduleAdminClient.provisionFormDeskProfile) {
        await provisionModuleProfileForRead(repository, moduleAdminClient, 'formdesk', account.id, actor)
      }
      return moduleAdminClient.setFormDeskPhone(account.id, {
        phone,
        ...moduleMutationActorInput(actor, account),
      })
    })

    response.json({ profile })
  })

  app.put('/api/passauth/accounts/:id/business-permissions/formdesk/customer-permissions', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const profile = await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient) throw new HttpError(503, '模块权限管理未配置')
      assertModulePermissionsEditable(account, 'FormDesk')
      assertOptionalConfirmation(payload, account.username)
      return moduleAdminClient.setFormDeskCustomerPermissions(account.id, {
        customerIds: stringArrayField(payload, 'customerIds'),
        ...moduleMutationActorInput(actor, account),
      })
    })

    response.json({ profile })
  })

  app.put('/api/passauth/accounts/:id/business-permissions/formdesk/role', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setFormDeskRole) throw new HttpError(503, 'FormDesk 角色权限接口未配置')
      assertModulePermissionsEditable(account, 'FormDesk')
      assertOptionalConfirmation(payload, account.username)
      return moduleAdminClient.setFormDeskRole(account.id, {
        ...moduleMutationActorInput(actor, account),
        role: formDeskRoleField(payload, 'role'),
      })
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/formdesk/page-permissions', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setFormDeskPagePermissions) {
        throw new HttpError(503, 'FormDesk 页面权限接口未配置')
      }
      assertModulePermissionsEditable(account, 'FormDesk')
      assertOptionalConfirmation(payload, account.username)
      return moduleAdminClient.setFormDeskPagePermissions(account.id, {
        ...moduleMutationActorInput(actor, account),
        allowKeys: permissionKeyArrayField(payload, 'allowKeys'),
        denyKeys: permissionKeyArrayField(payload, 'denyKeys'),
      })
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/stoka/role', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const stoka = await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient) throw new HttpError(503, '模块权限管理未配置')
      assertModulePermissionsEditable(account, 'Stoka')
      assertOptionalConfirmation(payload, account.username)
      return moduleAdminClient.setStokaRole(account.id, {
        ...moduleMutationActorInput(actor, account),
        role: stokaRoleField(payload, 'role'),
        status: stokaStatusField(payload, 'status'),
      })
    })

    response.json(stoka)
  })

  app.put('/api/passauth/accounts/:id/business-permissions/stoka/customer-scope', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setStokaCustomerScope) throw new HttpError(503, 'Stoka 客户范围接口未配置')
      assertModulePermissionsEditable(account, 'Stoka')
      assertOptionalConfirmation(payload, account.username)
      return moduleAdminClient.setStokaCustomerScope(account.id, {
        ...moduleMutationActorInput(actor, account),
        customerIds: stringArrayField(payload, 'customerIds'),
      })
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/stoka/page-permissions', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setStokaPagePermissions) throw new HttpError(503, 'Stoka 页面权限接口未配置')
      assertModulePermissionsEditable(account, 'Stoka')
      assertOptionalConfirmation(payload, account.username)
      return moduleAdminClient.setStokaPagePermissions(account.id, {
        ...moduleMutationActorInput(actor, account),
        allowKeys: permissionKeyArrayField(payload, 'allowKeys'),
        denyKeys: permissionKeyArrayField(payload, 'denyKeys'),
      })
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/stoka/default-managed-customers', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const profile = await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setStokaDefaultManagedCustomers) {
        throw new HttpError(503, 'Stoka 默认管理客户接口未配置')
      }
      assertModulePermissionsEditable(account, 'Stoka')
      assertOptionalConfirmation(payload, account.username)
      return moduleAdminClient.setStokaDefaultManagedCustomers(account.id, {
        customerIds: stringArrayField(payload, 'customerIds'),
        ...moduleMutationActorInput(actor, account),
      })
    })

    response.json({ profile })
  })

  app.put('/api/passauth/accounts/:id/business-permissions/seal/role', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setSealRole) throw new HttpError(503, 'Seal 角色权限接口未配置')
      assertModulePermissionsEditable(account, 'Seal')
      assertOptionalConfirmation(payload, account.username)
      return moduleAdminClient.setSealRole(account.id, {
        ...moduleMutationActorInput(actor, account),
        role: appRoleField(payload, 'role', 'Seal'),
      })
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/seal/status', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setSealStatus) throw new HttpError(503, 'Seal 账号状态接口未配置')
      assertModulePermissionsEditable(account, 'Seal')
      assertOptionalConfirmation(payload, account.username)
      return moduleAdminClient.setSealStatus(account.id, {
        ...moduleMutationActorInput(actor, account),
        status: sealStatusField(payload, 'status'),
      })
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/seal/page-permissions', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setSealPagePermissions) throw new HttpError(503, 'Seal 页面权限接口未配置')
      assertModulePermissionsEditable(account, 'Seal')
      assertOptionalConfirmation(payload, account.username)
      return moduleAdminClient.setSealPagePermissions(account.id, {
        ...moduleMutationActorInput(actor, account),
        allowKeys: permissionKeyArrayField(payload, 'allowKeys'),
        denyKeys: permissionKeyArrayField(payload, 'denyKeys'),
      })
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/richer/role', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    const result = await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      assertModulePermissionsEditable(account, '管理会计')
      if (!moduleAdminClient?.setRicherRole) throw new HttpError(503, '管理会计角色权限接口未配置')
      assertOptionalConfirmation(payload, account.username)
      const role = stringField(payload, 'role') as RicherRole
      const status = stringField(payload, 'status') as RicherLocalStatus
      if (!(['admin', 'finance', 'sales'] as const).includes(role)) throw new HttpError(400, '管理会计角色无效')
      if (!(['active', 'inactive'] as const).includes(status)) throw new HttpError(400, '管理会计本地状态无效')
      return moduleAdminClient.setRicherRole(account.id, {
        ...moduleMutationActorInput(actor, account),
        role,
        status,
        reason: 'PassAuth 账号中心调整管理会计角色',
      })
    })
    response.json(result)
  })

  app.put('/api/passauth/accounts/:id/business-permissions/richer/page-permissions', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setRicherPagePermissions) throw new HttpError(503, '管理会计功能权限接口未配置')
      assertModulePermissionsEditable(account, '管理会计')
      assertOptionalConfirmation(payload, account.username)
      return moduleAdminClient.setRicherPagePermissions(account.id, {
        ...moduleMutationActorInput(actor, account),
        allowKeys: permissionKeyArrayField(payload, 'allowKeys'),
        denyKeys: permissionKeyArrayField(payload, 'denyKeys'),
      })
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/pacta/role', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setPactaRole) throw new HttpError(503, 'Pacta 角色权限接口未配置')
      assertModulePermissionsEditable(account, 'Pacta')
      assertOptionalConfirmation(payload, account.username)
      return moduleAdminClient.setPactaRole(account.id, {
        ...moduleMutationActorInput(actor, account),
        role: pactaRoleField(payload, 'role'),
      })
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/pacta/customer-groups', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setPactaCustomerGroups) throw new HttpError(503, 'Pacta 客户集团范围接口未配置')
      assertModulePermissionsEditable(account, 'Pacta')
      assertOptionalConfirmation(payload, account.username)
      return moduleAdminClient.setPactaCustomerGroups(account.id, {
        ...moduleMutationActorInput(actor, account),
        customerGroupIds: stringArrayField(payload, 'customerGroupIds'),
      })
    }))
  })

  app.put('/api/passauth/accounts/:id/business-permissions/pacta/page-permissions', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      if (!moduleAdminClient?.setPactaPagePermissions) throw new HttpError(503, 'Pacta 细分权限接口未配置')
      assertModulePermissionsEditable(account, 'Pacta')
      assertOptionalConfirmation(payload, account.username)
      return moduleAdminClient.setPactaPagePermissions(account.id, {
        ...moduleMutationActorInput(actor, account),
        allowKeys: permissionKeyArrayField(payload, 'allowKeys'),
        denyKeys: permissionKeyArrayField(payload, 'denyKeys'),
      })
    }))
  })

  app.get('/api/passauth/permission-catalogs', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const catalogs = await Promise.all(
      MODULE_KEYS.map(async (moduleKey) => {
        if (isCapabilityApp(moduleKey)) {
          if (!options.capabilityAdminClient) {
            return {
              moduleKey,
              paradigm: 'capability' as const,
              catalog: [],
              defaultPermissionKeys: [],
              available: false,
              error: '模块权限管理未配置',
            }
          }
          try {
            const state = await options.capabilityAdminClient.get(moduleKey, requestActor.id, true)
            return {
              moduleKey,
              paradigm: 'capability' as const,
              catalog: state.catalog,
              defaultPermissionKeys: state.defaultPermissionKeys,
              available: true,
            }
          } catch (error) {
            return {
              moduleKey,
              paradigm: 'capability' as const,
              catalog: [],
              defaultPermissionKeys: [],
              available: false,
              error: error instanceof Error ? error.message : '读取模块权限目录失败',
            }
          }
        }

        const profileKey = moduleKey as ProfilePermissionModuleKey
        if (!moduleAdminClient?.getModulePermissionCatalog) {
          return {
            moduleKey,
            paradigm: 'profile_permissions' as const,
            catalog: [],
            defaultPermissionKeys: [],
            available: false,
            error: '模块权限目录接口未配置',
          }
        }
        try {
          const result = await moduleAdminClient.getModulePermissionCatalog(profileKey)
          return {
            moduleKey,
            paradigm: 'profile_permissions' as const,
            catalog: result.catalog,
            defaultPermissionKeys: result.defaultPermissionKeys,
            available: true,
          }
        } catch (error) {
          return {
            moduleKey,
            paradigm: 'profile_permissions' as const,
            catalog: [],
            defaultPermissionKeys: [],
            available: false,
            error: error instanceof Error ? error.message : '读取模块权限目录失败',
          }
        }
      }),
    )
    response.json({ catalogs })
  })

  app.put('/api/passauth/accounts/:id/permissions/:moduleKey', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const moduleKey = moduleKeyFromParam(request.params.moduleKey)
    const payload = isPlainObject(request.body) ? request.body : {}
    const permissionKeys = permissionKeyArrayField(payload, 'permissionKeys')
    response.json(await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (account, actor) => {
      assertModulePermissionsEditable(account, moduleKey)
      assertOptionalConfirmation(payload, account.username)

      if (isCapabilityApp(moduleKey)) {
        if (!options.capabilityAdminClient) {
          throw new HttpError(503, '模块权限管理未配置')
        }
        const current = await options.capabilityAdminClient.get(moduleKey, account.id, false)
        const desiredSet = new Set(permissionKeys)
        const deniedKeys = current.catalog
          .filter((item) => !item.adminOnly && !desiredSet.has(item.key))
          .map((item) => item.key)
        const permissions = await options.capabilityAdminClient.set(moduleKey, account.id, {
          deniedKeys,
          version: current.version,
          actorAuthUserId: actor.id,
          targetIsPlatformAdmin: false,
        })
        return { moduleKey, permissions }
      }

      if (!moduleAdminClient?.setModuleEffectivePermissions) {
        throw new HttpError(503, `${moduleKey} 细分权限接口未配置`)
      }
      const profileKey = moduleKey as ProfilePermissionModuleKey
      if (repository.getModuleGrant(account.id, moduleKey).enabled) {
        await provisionModuleProfileForRead(repository, moduleAdminClient, moduleKey, account.id, actor)
      }
      const updated = await moduleAdminClient.setModuleEffectivePermissions(profileKey, account.id, {
        ...moduleMutationActorInput(actor, account),
        permissionKeys,
      })
      return { moduleKey, ...updated }
    }))
  })

  // Keep existing launch links compatible; all newly issued sessions are read-only and login-bound.
  app.post('/api/passauth/accounts/:id/permission-debug/:moduleKey', async (request, response) => {
    const actor = requirePlatformAdmin(request as AuthenticatedRequest)
    const moduleKey = moduleKeyFromParam(request.params.moduleKey)
    const launch = await serializeExistingAdminAccountMutation(actor.id, request.params.id, async (account) => {
      const grant = repository.getModuleGrant(account.id, moduleKey)
      if (!account.isPlatformAdmin && !grant.enabled) throw new HttpError(403, '目标账号模块访问未启用')
      return { ...repository.readonlyPreview().start((request as AuthenticatedRequest).sessionToken ?? '', account.id), account }
    })
    response.cookie(READ_ONLY_PREVIEW_COOKIE, launch.token, { httpOnly: true, sameSite: 'lax', secure: secureSessionCookie,
      path: sessionCookiePath, maxAge: READ_ONLY_PREVIEW_TTL_MS })
    response.set('Cache-Control', 'no-store').json({ debug: { actorAccountId: actor.id, targetAccountId: launch.account.id,
      moduleKey, launchUrl: moduleLaunchUrl(moduleKey, launch.account.username), expiresAt: launch.session.expiresAt } })
  })

  app.put('/api/passauth/accounts/:id/module-grants/:moduleKey', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const moduleKey = moduleKeyFromParam(request.params.moduleKey)
    const payload = isPlainObject(request.body) ? request.body : {}
    const enabled = booleanField(payload, 'enabled')
    const roleLabel = roleLabelField(payload, 'roleLabel')
    const result = await serializeExistingAdminAccountMutation(requestActor.id, request.params.id, async (lockedAccount, actor) => {
      const profileSyncTarget = repository.getProfileSyncTarget(lockedAccount.id)
      if (!profileSyncTarget) throw new HttpError(404, '共享账号不存在')
      const account = profileSyncTarget.account
      const previousGrant = repository.getModuleGrant(account.id, moduleKey)

      if (previousGrant.enabled && !enabled && stringField(payload, 'confirmation') !== account.username) {
        throw new HttpError(400, '请确认目标账号用户名后撤销模块访问')
      }

      if (enabled) {
        await ensureModuleProfile(moduleKey, moduleAdminClient, account, actor)
      }

      const effectiveRoleLabel = roleLabel === undefined ? (previousGrant.roleLabel ?? '') : roleLabel
      let committedGrant: ReturnType<PlatformRepository['setModuleGrantWithAudit']>
      try {
        committedGrant = await repository.setModuleGrantWithAudit(
          account.id,
          moduleKey,
          enabled,
          roleLabel,
          { profile: profileSyncTarget.snapshot, previousGrant },
          {
            actorAccountId: actor.id,
            targetAccountId: account.id,
            action: 'update_module_grant',
            moduleKey,
            detail: {
              username: account.username,
              enabled,
              roleLabel: effectiveRoleLabel,
            },
          },
        )
      } catch (error) {
        if (error instanceof PlatformCommitOutcomeUnknownError || !enabled) throw error

        const { ok: repairVerified, ...compensation } = await repairModuleProfilesToVerifiedCurrent(
          repository,
          moduleAdminClient,
          account.id,
          [moduleKey],
          actor,
        )
        const reconciliationRequired = !repairVerified
        const failureStatus = error instanceof AccountMutationConflictError ? 409 : 500
        const failureAudit = {
          actorAccountId: actor.id,
          targetAccountId: account.id,
          action: reconciliationRequired
            ? 'sync_shared_account_profile_reconciliation_required'
            : 'sync_shared_account_profile_failed',
          moduleKey,
          detail: {
            attemptedModuleKeys: [moduleKey],
            ...compensation,
            failedModuleKey: null,
            failureStage: 'platform_transaction',
            errorCategory: reconciliationRequired
              ? 'reconciliation_required'
              : error instanceof AccountMutationConflictError
                ? 'concurrent_account_change'
                : 'platform_transaction',
            status: reconciliationRequired ? 503 : failureStatus,
          },
        }
        if (reconciliationRequired) {
          try {
            repository.recordAuditLog(failureAudit)
          } catch {
            emitProfileReconciliationEvent({
              actorAccountId: actor.id,
              targetAccountId: account.id,
              moduleKeys: [moduleKey],
              stage: 'platform_transaction',
              status: 503,
            })
          }
          throw new ProfileReconciliationRequiredError()
        }
        persistProfileFailureEvidence(repository, failureAudit, {
          actorAccountId: actor.id,
          targetAccountId: account.id,
          moduleKeys: [moduleKey],
          stage: 'platform_transaction',
          status: failureStatus,
        })
        throw error
      }

      let permissionSync: ModuleGrantPermissionSyncResult | undefined
      if (enabled) {
        const finalizedAccount = await finalizeCommittedModuleProfiles(
          repository,
          moduleAdminClient,
          account.id,
          [moduleKey],
          actor,
        )
        if (!previousGrant.enabled && !finalizedAccount.isPlatformAdmin) {
          permissionSync = await syncModulePermissionsForAccount({
            moduleKey,
            account: finalizedAccount,
            actor,
            repository,
            moduleAdminClient,
            capabilityAdminClient: options.capabilityAdminClient,
          })
        }
      }
      return {
        grant: committedGrant,
        ...(permissionSync && (permissionSync.source !== 'skipped' || permissionSync.warning)
          ? { permissionSync }
          : {}),
      }
    })
    response.json(result)
  })

  app.put('/api/passauth/accounts/:id/module-grants/:moduleKey/role-label', async (request, response) => {
    const requestActor = requirePlatformAdmin(request as AuthenticatedRequest)
    const moduleKey = moduleKeyFromParam(request.params.moduleKey)
    const roleLabel = moduleRoleLabelPayload(request.body)
    const grant = await serializeExistingAdminAccountMutation(
      requestActor.id,
      request.params.id,
      async (lockedAccount, actor) => {
        const profileSyncTarget = repository.getProfileSyncTarget(lockedAccount.id)
        if (!profileSyncTarget) throw new HttpError(404, '共享账号不存在')

        const account = profileSyncTarget.account
        const previousGrant = repository.getModuleGrant(account.id, moduleKey)
        return repository.setModuleGrantWithAudit(
          account.id,
          moduleKey,
          previousGrant.enabled,
          roleLabel,
          { profile: profileSyncTarget.snapshot, previousGrant },
          {
            actorAccountId: actor.id,
            targetAccountId: account.id,
            action: 'update_module_role_label',
            moduleKey,
            detail: {
              username: account.username,
              roleLabel,
            },
          },
        )
      },
    )

    response.json({ grant })
  })

}
