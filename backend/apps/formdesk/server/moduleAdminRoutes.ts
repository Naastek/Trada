import { Router, type RequestHandler } from 'express'
import { createInternalPlatformTokenGuard } from '@trada/backend-kit/internalToken'

import type { FormDeskModulePermissions, FormDeskPermissionOverrides, UserRecord, UserRole } from '../shared/types.js'
import { listCoreFolioCustomerOptions, type CoreQueryable } from './coreFolioReader.js'
import {
  computeFormDeskOverridesForEffectiveKeys,
  FORMDESK_PERMISSION_CATALOG,
  FORMDESK_ROLE_DEFAULT_PERMISSION_KEYS,
  isFormDeskPermissionKey,
} from './formdeskPermissions.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

function requireInternalToken(expectedToken: string): RequestHandler {
  return createInternalPlatformTokenGuard({
    expectedToken,
    createUnauthorizedError: () => new HttpError(401, '内部接口令牌无效'),
  })
}

function customerIdsValue(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new HttpError(400, 'customerIds 必须是字符串数组')
  }

  return value.map((item) => {
    if (typeof item !== 'string') {
      throw new HttpError(400, 'customerIds 必须是字符串数组')
    }

    return item.trim()
  })
}

function optionalStringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function actorValue(payload: Record<string, unknown>) {
  const actorAuthUserId = optionalStringValue(payload.actorAuthUserId)

  if (!actorAuthUserId) {
    throw new HttpError(400, 'actorAuthUserId 必须是非空字符串')
  }

  return {
    actorAuthUserId,
    actorUsername: optionalStringValue(payload.actorUsername),
    actorDisplayName: optionalStringValue(payload.actorDisplayName),
  }
}

function profileProvisionValue(payload: Record<string, unknown>) {
  const username = optionalStringValue(payload.username)

  if (!username) {
    throw new HttpError(400, 'username 必须是非空字符串')
  }

  const displayName = optionalStringValue(payload.displayName) || username

  return {
    username,
    displayName,
  }
}

function roleValue(value: unknown): UserRole {
  if (value === 'admin' || value === 'user') {
    return value
  }

  throw new HttpError(400, 'FormDesk 角色不支持')
}

function roleLabel(role: UserRole): string {
  if (role === 'admin') {
    return '管理员'
  }

  return '普通用户'
}

function targetIsPlatformAdminFromQuery(value: unknown): boolean {
  return value === 'true'
}

function targetIsPlatformAdminFromPayload(payload: Record<string, unknown>): boolean {
  return payload.targetIsPlatformAdmin === true
}

function permissionArrayValue(value: unknown, fieldName: string): string[] {
  if (value === undefined) {
    return []
  }

  if (!Array.isArray(value)) {
    throw new HttpError(400, `${fieldName} 必须是权限 key 数组`)
  }

  return value.map((item) => {
    if (typeof item !== 'string') {
      throw new HttpError(400, `${fieldName} 必须是权限 key 数组`)
    }

    return item.trim()
  })
}

function permissionOverridesValue(payload: Record<string, unknown>): FormDeskPermissionOverrides {
  const source = isPlainObject(payload.overrides) ? payload.overrides : payload

  return {
    allow: permissionArrayValue(source.allow, 'allow'),
    deny: permissionArrayValue(source.deny, 'deny'),
  }
}

type CustomerPermissionOption = {
  id: string
  name: string
  shortName: string
  status: 'active'
}

export interface ModuleAdminRoutesOptions {
  corePool?: CoreQueryable
}

async function listCustomerPermissionOptions(
  repository: Repository,
  corePool?: CoreQueryable,
): Promise<CustomerPermissionOption[]> {
  if (corePool) {
    return listCoreFolioCustomerOptions(corePool)
  }
  return repository.listRecords('customers').map(toCustomerPermissionOption)
}

function toProfile(
  repository: Repository,
  authUserId: string,
  user: UserRecord,
  locked = false,
  allCustomerIds?: string[],
) {
  const effectiveRole: UserRole = locked ? 'admin' : user.role
  return {
    authUserId,
    id: user.id,
    username: user.username,
    displayName: user.name || user.username,
    phone: user.phone ?? '',
    role: effectiveRole,
    customerIds: locked
      ? (allCustomerIds ?? repository.listRecords('customers').map((customer) => customer.id))
      : user.customerIds ?? [],
    modulePermissions: {
      ...repository.getUserModulePermissions(user.id, { locked }),
      role: effectiveRole,
    },
    updatedAt: user.updatedAt,
  }
}

function permissionsResponse(
  repository: Repository,
  authUserId: string,
  user: UserRecord,
  locked = false,
  allCustomerIds?: string[],
) {
  const profile = toProfile(repository, authUserId, user, locked, allCustomerIds)
  const modulePermissions = profile.modulePermissions as FormDeskModulePermissions

  return {
    profile,
    permissionCatalog: FORMDESK_PERMISSION_CATALOG,
    rolePermissionDefaults: (['admin', 'user'] as const).map((role) => ({
      role,
      label: roleLabel(role),
      defaultPermissionKeys: [...FORMDESK_ROLE_DEFAULT_PERMISSION_KEYS[role]],
    })),
    pagePermissions: {
      catalog: FORMDESK_PERMISSION_CATALOG,
      role: modulePermissions.role,
      roleLabel: roleLabel(modulePermissions.role),
      roleDefaultPermissionKeys: modulePermissions.defaultPermissionKeys,
      overrides: modulePermissions.overrides,
      effectivePermissionKeys: modulePermissions.effectivePermissionKeys,
      locked: modulePermissions.locked,
    },
  }
}

function businessPermissionsResponse(
  repository: Repository,
  authUserId: string,
  user: UserRecord,
  customers: CustomerPermissionOption[],
  locked = false,
) {
  return {
    ...permissionsResponse(repository, authUserId, user, locked, customers.map((customer) => customer.id)),
    customers,
  }
}

function toCustomerPermissionOption(customer: { id: string; name: string; shortName: string }): CustomerPermissionOption {
  return {
    id: customer.id,
    name: customer.name,
    shortName: customer.shortName,
    status: 'active',
  }
}

function findUser(repository: Repository, authUserId: string): UserRecord {
  const user = repository.getUserByAuthUserId(authUserId)

  if (!user) {
    throw new HttpError(404, 'FormDesk 本地账号不存在')
  }

  return user
}

export function createModuleAdminRoutes(
  repository: Repository,
  internalPlatformToken: string,
  options: ModuleAdminRoutesOptions = {},
) {
  const { corePool } = options
  const router = Router()

  router.use(requireInternalToken(internalPlatformToken))

  router.get('/platform/health', (_request, response) => {
    repository.checkHealth()
    response.json({ ok: true, moduleKey: 'formdesk' })
  })

  router.get('/platform/permission-catalog', (_request, response) => {
    response.json({
      moduleKey: 'formdesk',
      catalog: FORMDESK_PERMISSION_CATALOG,
      defaultPermissionKeys: [...FORMDESK_ROLE_DEFAULT_PERMISSION_KEYS.user],
    })
  })

  router.get('/platform/users/:authUserId/profile', async (request, response, next) => {
    try {
      const authUserId = request.params.authUserId
      const user = findUser(repository, authUserId)
      const locked = targetIsPlatformAdminFromQuery(request.query.targetIsPlatformAdmin)
      const allCustomerIds = locked
        ? (await listCustomerPermissionOptions(repository, corePool)).map((customer) => customer.id)
        : undefined

      response.json({
        ...permissionsResponse(repository, authUserId, user, locked, allCustomerIds),
      })
    } catch (error) {
      next(error)
    }
  })

  router.put('/platform/users/:authUserId/profile', (request, response) => {
    const authUserId = request.params.authUserId
    const payload = request.body as Record<string, unknown>
    const user = repository.provisionPlatformUserProfile(authUserId, profileProvisionValue(payload))

    response.json({
      ...permissionsResponse(repository, authUserId, user),
    })
  })

  router.put('/platform/users/:authUserId/phone', (request, response) => {
    const authUserId = request.params.authUserId
    const payload = isPlainObject(request.body) ? request.body : {}
    actorValue(payload)

    if (typeof payload.phone !== 'string') {
      throw new HttpError(400, '负责人联系电话必须是字符串')
    }

    const phone = payload.phone.trim()
    if (phone.length > 40) {
      throw new HttpError(400, '负责人联系电话不能超过 40 个字符')
    }

    const user = findUser(repository, authUserId)
    const updatedUser = repository.updateUser(user.id, {
      username: user.username,
      role: user.role,
      name: user.name,
      phone,
      signatureImage: user.signatureImage,
      customerIds: user.customerIds ?? [],
    })

    response.json(permissionsResponse(
      repository,
      authUserId,
      updatedUser,
      targetIsPlatformAdminFromPayload(payload),
    ))
  })

  router.get('/platform/users/:authUserId/permissions', async (request, response, next) => {
    try {
      const authUserId = request.params.authUserId
      const user = findUser(repository, authUserId)
      const locked = targetIsPlatformAdminFromQuery(request.query.targetIsPlatformAdmin)
      const allCustomerIds = locked
        ? (await listCustomerPermissionOptions(repository, corePool)).map((customer) => customer.id)
        : undefined

      response.json(permissionsResponse(
        repository,
        authUserId,
        user,
        locked,
        allCustomerIds,
      ))
    } catch (error) {
      next(error)
    }
  })

  router.get('/platform/users/:authUserId/business-permissions', async (request, response, next) => {
    try {
      const authUserId = request.params.authUserId
      const user = findUser(repository, authUserId)
      const customers = await listCustomerPermissionOptions(repository, corePool)

      response.json(businessPermissionsResponse(
        repository,
        authUserId,
        user,
        customers,
        targetIsPlatformAdminFromQuery(request.query.targetIsPlatformAdmin),
      ))
    } catch (error) {
      next(error)
    }
  })

  router.put('/platform/users/:authUserId/role', (request, response) => {
    const authUserId = request.params.authUserId
    const payload = request.body as Record<string, unknown>
    if (targetIsPlatformAdminFromPayload(payload)) {
      throw new HttpError(409, '平台管理员在 FormDesk 中始终是管理员')
    }

    const user = repository.setUserRoleByAuthUserId(authUserId, roleValue(payload.role), actorValue(payload))

    response.json(permissionsResponse(repository, authUserId, user))
  })

  router.put('/platform/users/:authUserId/permission-overrides', (request, response) => {
    const authUserId = request.params.authUserId
    const payload = request.body as Record<string, unknown>
    if (targetIsPlatformAdminFromPayload(payload)) {
      throw new HttpError(409, '平台管理员始终拥有 FormDesk 全部权限')
    }

    const user = repository.setUserPermissionOverridesByAuthUserId(
      authUserId,
      permissionOverridesValue(payload),
      actorValue(payload),
    )

    response.json(permissionsResponse(repository, authUserId, user))
  })

  router.put('/platform/users/:authUserId/permissions', (request, response) => {
    const authUserId = request.params.authUserId
    const payload = request.body as Record<string, unknown>
    if (targetIsPlatformAdminFromPayload(payload)) {
      throw new HttpError(409, '平台管理员始终拥有 FormDesk 全部权限')
    }

    const existing = findUser(repository, authUserId)
    const desiredKeys = permissionArrayValue(payload.permissionKeys, 'permissionKeys')
    const invalidKey = desiredKeys.find((key) => !isFormDeskPermissionKey(key))
    if (invalidKey) {
      throw new HttpError(400, `不支持的 FormDesk 权限：${invalidKey}`)
    }
    const overrides = computeFormDeskOverridesForEffectiveKeys(existing.role, desiredKeys)
    const user = repository.setUserPermissionOverridesByAuthUserId(
      authUserId,
      overrides,
      actorValue(payload),
    )

    response.json(permissionsResponse(repository, authUserId, user))
  })

  router.get('/platform/customers', async (_request, response, next) => {
    try {
      response.json({
        customers: await listCustomerPermissionOptions(repository, corePool),
      })
    } catch (error) {
      next(error)
    }
  })

  router.put('/platform/users/:authUserId/customer-permissions', async (request, response, next) => {
    try {
      const authUserId = request.params.authUserId
      const payload = request.body as Record<string, unknown>
      if (targetIsPlatformAdminFromPayload(payload)) {
        throw new HttpError(409, '平台管理员始终可以访问 FormDesk 全部客户')
      }

      const allowedCustomerIds = corePool
        ? new Set((await listCoreFolioCustomerOptions(corePool)).map((customer) => customer.id))
        : undefined
      const updatedUser = repository.setUserCustomerPermissionsByAuthUserId(
        authUserId,
        customerIdsValue(payload.customerIds),
        actorValue(payload),
        allowedCustomerIds,
      )

      response.json(permissionsResponse(repository, authUserId, updatedUser))
    } catch (error) {
      next(error)
    }
  })

  return router
}
