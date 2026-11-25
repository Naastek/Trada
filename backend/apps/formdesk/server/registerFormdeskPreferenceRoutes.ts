import type { CreateAppOptions } from './createApp.js'

import express from 'express'
import type {
ProductSettingsInput,
WarehouseSettingsInput
} from '../shared/types.js'
import {
applyCoreMasterDataOverlay,
buildCoreMasterDataVisibility,
type FolioConsumerCatalog
} from './coreFolioReader.js'
import { completeUserMasterDataPreferenceOptions,extractResource,favoriteValue,isPlainObject,masterDataPermissionKeys,masterDataPreferenceKeysValue,masterDataPreferenceKeyValue,masterDataPreferenceVisibleValue,preferenceAuditActor,repositoryUserForRequest,requireMasterDataPreferenceAccess,requirePermissions,requirePreferenceAdministrator,userIdsValue,visibilityResourceValue,type AuthenticatedRequest } from './formdeskFields.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

export function registerFormdeskPreferenceRoutes(app: express.Express, ctx: {
  repository: Repository
  listAssignableUsers: CreateAppOptions["listAssignableUsers"]
  loadPreferenceFolioCatalog: (request: AuthenticatedRequest) => Promise<FolioConsumerCatalog | undefined>
}) {
  const { repository, listAssignableUsers, loadPreferenceFolioCatalog } = ctx
  app.get('/api/customer-assignments', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    requirePermissions(
      repository,
      authRequest,
      ['formdesk.page.customers', 'formdesk.customerAssignments.manage'],
      { mutable: true },
    )
    const catalog = await loadPreferenceFolioCatalog(authRequest)
    const extraCustomerIds = catalog
      ? applyCoreMasterDataOverlay(catalog, [], repository.listMasterData(), { repository }).customers.map((c) => c.id)
      : undefined
    response.json(repository.listCustomerAssignments(await listAssignableUsers?.(), extraCustomerIds))
  })

  app.put('/api/customer-assignments/:customerId', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    requirePermissions(
      repository,
      authRequest,
      ['formdesk.page.customers', 'formdesk.customerAssignments.manage'],
      { mutable: true },
    )
    const payload = isPlainObject(request.body) ? request.body : {}

    const eligibleAccounts = await listAssignableUsers?.()
    const catalog = await loadPreferenceFolioCatalog(authRequest)
    const extraCustomerIds = catalog
      ? applyCoreMasterDataOverlay(catalog, [], repository.listMasterData(), { repository }).customers.map((c) => c.id)
      : undefined
    response.json(repository.setCustomerAssignedUsers(request.params.customerId, userIdsValue(payload.userIds), eligibleAccounts, extraCustomerIds))
  })

  app.put('/api/product-preferences/:productId', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const user = requirePermissions(
      repository,
      authRequest,
      ['formdesk.page.products', 'formdesk.masterData.products.read'],
      { mutable: true },
    )
    const payload = isPlainObject(request.body) ? request.body : {}
    const productId = request.params.productId
    const accessUser = repositoryUserForRequest(user)
    const localProducts = repository.listRecords('products', accessUser)
    let visibleProducts = localProducts
    if (!localProducts.some((product) => product.id === productId)) {
      const catalog = await loadPreferenceFolioCatalog(authRequest)
      if (catalog) {
        visibleProducts = applyCoreMasterDataOverlay(catalog, [], repository.listMasterData(accessUser), {
          repository,
          user: accessUser,
        }).products
      }
    }
    if (!visibleProducts.some((product) => product.id === productId)) {
      throw new HttpError(404, '产品不存在')
    }
    response.json({ favoriteProductIds: repository.setUserFavoriteProduct(user.id, productId, favoriteValue(payload.favorite), true) })
  })

  app.get('/api/customer-header-preferences', (request, response) => {
    const user = requireMasterDataPreferenceAccess(repository, request as AuthenticatedRequest)
    response.json({ defaults: repository.listUserCustomerHeaderPreferences(user.id) })
  })

  app.put('/api/customer-header-preferences/:customerId', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const user = requireMasterDataPreferenceAccess(repository, authRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    if (Object.keys(payload).some(key => !['pickupServiceCompanyId', 'deliveryServiceCompanyId'].includes(key)) ||
        typeof payload.pickupServiceCompanyId !== 'string' || typeof payload.deliveryServiceCompanyId !== 'string') {
      throw new HttpError(400, '个人默认抬头格式无效')
    }
    const catalog = await loadPreferenceFolioCatalog(authRequest)
    const allowedIds = catalog
      ? (() => {
          const overlaid = applyCoreMasterDataOverlay(catalog, [], repository.listMasterData(), { repository })
          return {
            customerIds: new Set(overlaid.customers.map((c) => c.id)),
            serviceCompanyIds: new Set(overlaid.serviceCompanies.map((c) => c.id)),
          }
        })()
      : undefined
    repository.setUserCustomerHeaderPreference(user.id, request.params.customerId, {
      pickupServiceCompanyId: payload.pickupServiceCompanyId,
      deliveryServiceCompanyId: payload.deliveryServiceCompanyId,
    }, allowedIds)
    response.json({ defaults: repository.listUserCustomerHeaderPreferences(user.id) })
  })

  app.get('/api/master-data-preferences', (request, response) => {
    const user = requireMasterDataPreferenceAccess(repository, request as AuthenticatedRequest)
    response.json({ hiddenKeys: repository.listUserMasterDataPreferenceHiddenKeys(user.id), options: repository.listUserMasterDataPreferenceOptions(user.id) })
  })

  app.get('/api/master-data-preferences/users', async (request, response) => {
    requirePreferenceAdministrator(repository, request as AuthenticatedRequest)
    const eligibleAccounts = await listAssignableUsers?.()
    response.json({ users: repository.listAssignableUsers(eligibleAccounts) })
  })

  app.get('/api/master-data-preferences/users/:id', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    requirePreferenceAdministrator(repository, authRequest)
    const eligibleAccounts = await listAssignableUsers?.()
    const target = repository.listAssignableUsers(eligibleAccounts).find((user) => user.id === request.params.id)
    if (!target) {
      throw new HttpError(404, '用户不存在或已无 FormDesk 访问权限')
    }
    const targetUser = repository.listUsers().find((user) => user.id === target.id)
    if (!targetUser) {
      throw new HttpError(404, '用户不存在或已无 FormDesk 访问权限')
    }
    const catalog = await loadPreferenceFolioCatalog(authRequest)
    response.json({
      hiddenKeys: repository.listUserMasterDataPreferenceHiddenKeys(target.id),
      options: completeUserMasterDataPreferenceOptions(repository, targetUser, catalog),
    })
  })

  app.put('/api/master-data-preferences/batch', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const actor = requirePreferenceAdministrator(repository, authRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    if (Object.keys(payload).some((key) => !['userIds', 'resource', 'keys', 'visible'].includes(key))) {
      throw new HttpError(400, '批量显示偏好格式无效')
    }
    const resource = extractResource(typeof payload.resource === 'string' ? payload.resource : '')
    const eligibleAccounts = await listAssignableUsers?.()
    const requestedUserIds = userIdsValue(payload.userIds)
    const assignableUsers = repository.listAssignableUsers(eligibleAccounts)
    const targetUsers = [...new Set(requestedUserIds)].map((userId) => {
      if (!assignableUsers.some((user) => user.id === userId)) return undefined
      return repository.listUsers().find((user) => user.id === userId)
    })
    if (targetUsers.some((user) => !user)) {
      throw new HttpError(400, '只能修改当前已开通 FormDesk 的普通用户')
    }
    const catalog = await loadPreferenceFolioCatalog(authRequest)
    const allowedPreferenceKeysByUser = Object.fromEntries(targetUsers.map((user) => [
      user!.id,
      completeUserMasterDataPreferenceOptions(repository, user!, catalog)[resource].flatMap((option) => option.keys),
    ]))
    const updatedUserIds = repository.setUsersMasterDataPreferenceVisibility(
      requestedUserIds,
      resource,
      masterDataPreferenceKeysValue(payload.keys),
      masterDataPreferenceVisibleValue(payload.visible),
      preferenceAuditActor(authRequest, actor),
      eligibleAccounts,
      allowedPreferenceKeysByUser,
    )
    response.json({ updatedUserIds })
  })

  app.put('/api/master-data-preferences/:resource', async (request, response) => {
    const resource = extractResource(request.params.resource)
    const authRequest = request as AuthenticatedRequest
    const user = requireMasterDataPreferenceAccess(repository, authRequest, resource)
    const payload = isPlainObject(request.body) ? request.body : {}
    if (Object.keys(payload).some((key) => key !== 'key' && key !== 'visible')) {
      throw new HttpError(400, '资料显示偏好无效')
    }
    const preference = masterDataPreferenceKeyValue(payload.key)
    const visible = masterDataPreferenceVisibleValue(payload.visible)
    if (!visible && preference.kind === 'local') {
      const accessUser = repositoryUserForRequest(user)
      const localShared = repository.listSharedCatalog(accessUser)
      let visibleRecords = localShared[resource]
      if (!visibleRecords.some((record) => record.id === preference.recordId)) {
        const catalog = await loadPreferenceFolioCatalog(authRequest)
        if (catalog) {
          visibleRecords = applyCoreMasterDataOverlay(catalog, [], localShared, { repository, user: accessUser })[resource]
        }
      }
      if (!visibleRecords.some((record) => record.id === preference.recordId)) {
        throw new HttpError(404, '资料不存在或无权访问')
      }
    }
    response.json({ hiddenKeys: repository.setUserMasterDataPreferenceVisibility(user.id, resource, preference.key, visible) })
  })

  app.put('/api/customer-settings/:id', (request) => {
    requirePermissions(repository, request as AuthenticatedRequest,
      ['formdesk.page.customers', 'formdesk.customerSettings.write'], { mutable: true })
    throw new HttpError(410, '共享默认抬头已退役，请在个人偏好按客户设置本人的默认抬头')
  })

  app.put('/api/product-settings/:id', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const user = requirePermissions(
      repository,
      authRequest,
      ['formdesk.page.products', 'formdesk.productSettings.write'],
      { mutable: true },
    )
    const accessUser = repositoryUserForRequest(user)
    const body = request.body as ProductSettingsInput
    const localExists = repository.listRecords('products', accessUser).some((p) => p.id === request.params.id)
    if (localExists) {
      response.json(repository.updateProductSettings(request.params.id, body, accessUser))
      return
    }
    const catalog = await loadPreferenceFolioCatalog(authRequest)
    if (!catalog) {
      throw new HttpError(404, '产品不存在')
    }
    const overlaid = applyCoreMasterDataOverlay(catalog, [], repository.listMasterData(accessUser), {
      repository,
      user: accessUser,
    })
    const existing = overlaid.products.find((p) => p.id === request.params.id)
    if (!existing) {
      throw new HttpError(404, '产品不存在')
    }
    repository.upsertProductSettings(request.params.id, body)
    response.json({
      ...existing,
      aliasName: body.aliasName.trim(),
      unit: body.unit.trim() || existing.unit,
      requiresContract: body.requiresContract,
    })
  })

  app.put('/api/warehouse-settings/:id', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const user = requirePermissions(
      repository,
      authRequest,
      ['formdesk.page.warehouses', 'formdesk.warehouseSettings.write'],
      { mutable: true },
    )
    const accessUser = repositoryUserForRequest(user)
    const body = request.body as WarehouseSettingsInput
    const localExists = repository.listRecords('warehouses', accessUser).some((w) => w.id === request.params.id)
    if (localExists) {
      response.json(repository.updateWarehouseSettings(request.params.id, body, accessUser))
      return
    }
    const catalog = await loadPreferenceFolioCatalog(authRequest)
    if (!catalog) {
      throw new HttpError(404, '仓库不存在')
    }
    const overlaid = applyCoreMasterDataOverlay(catalog, [], repository.listMasterData(accessUser), {
      repository,
      user: accessUser,
    })
    const existing = overlaid.warehouses.find((w) => w.id === request.params.id)
    if (!existing) {
      throw new HttpError(404, '仓库不存在')
    }
    if (typeof body.customerId !== 'string' || !body.customerId.trim()) {
      throw new HttpError(400, '绑定客户不能为空')
    }
    const customerId = body.customerId.trim()
    if (!overlaid.customers.some((c) => c.id === customerId)) {
      throw new HttpError(403, '无权访问该客户资料')
    }
    repository.upsertWarehouseCustomerLink(request.params.id, customerId)
    response.json({ ...existing, customerId })
  })

  app.get('/api/master-data-visibility/:resource', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const resource = visibilityResourceValue(request.params.resource)
    requirePermissions(
      repository,
      authRequest,
      [masterDataPermissionKeys[resource].page, 'formdesk.customerAssignments.manage'],
      { mutable: true },
    )
    const eligibleAccounts = await listAssignableUsers?.()
    const catalog = await loadPreferenceFolioCatalog(authRequest)
    response.json(
      catalog
        ? buildCoreMasterDataVisibility(repository, resource, catalog, eligibleAccounts)
        : repository.listMasterDataVisibility(resource, eligibleAccounts),
    )
  })

  app.put('/api/master-data-visibility/:resource/:recordId', async (request, response) => {
    const resource = visibilityResourceValue(request.params.resource)
    const authRequest = request as AuthenticatedRequest
    const actor = requirePermissions(
      repository,
      authRequest,
      [masterDataPermissionKeys[resource].page, 'formdesk.customerAssignments.manage'],
      { mutable: true },
    )
    const payload = isPlainObject(request.body) ? request.body : {}
    const eligibleAccounts = await listAssignableUsers?.()
    const catalog = await loadPreferenceFolioCatalog(authRequest)
    const extraRecordIds = catalog
      ? applyCoreMasterDataOverlay(catalog, [], repository.listMasterData(), { repository })[resource].map((r) => r.id)
      : undefined
    const updated = repository.setMasterDataVisibleUsers(
      resource,
      request.params.recordId,
      userIdsValue(payload.userIds),
      {
        actorAuthUserId: authRequest.permissionDebug?.actor.accountId ?? authRequest.platformAccess?.accountId ?? actor.id,
        actorUsername: authRequest.permissionDebug?.actor.username ?? actor.username,
        actorDisplayName: authRequest.permissionDebug?.actor.displayName ?? actor.name,
      },
      eligibleAccounts,
      extraRecordIds,
    )
    response.json(
      catalog
        ? buildCoreMasterDataVisibility(repository, resource, catalog, eligibleAccounts)
        : updated,
    )
  })

}
