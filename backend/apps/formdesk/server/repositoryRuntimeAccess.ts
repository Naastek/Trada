import type { FormDeskModulePermissions,FormDeskPermissionOverrides,MasterDataResourceName,MasterDataSet,UserRecord,UserRole } from '../shared/types.js'
import { allFormDeskPermissionKeys,isFormDeskPermissionKey,resolveFormDeskModulePermissions,type FormDeskPermissionKey } from './formdeskPermissions.js'
import { HttpError } from './httpError.js'
import type { CustomerPermissionAuditActor,PermissionAuditActor } from './repository.js'
import { BOOTSTRAP_FINGERPRINT_METADATA_KEY,DATA_VERSION_METADATA_KEY,createBootstrapDataFingerprint,createId,nowIso } from './repository.js'

import type { FormDeskRuntimeRepository } from './repositoryRuntime.js'
import { ServiceCompanyAccess,isServiceCompanyVisibleForAccess,mapUser,validateUserRole } from './repositoryRuntimeHelpers.js'

export class RepositoryRuntimeAccess {
readDataVersion(this: FormDeskRuntimeRepository): number {
    const version = Number(this.readMetadata(DATA_VERSION_METADATA_KEY) ?? 0)

    return Number.isFinite(version) ? version : 0
  }

readMetadata(this: FormDeskRuntimeRepository, key: string): string | null {
    const row = this.db
      .prepare('select value from repository_metadata where key = ?')
      .get(key) as { value: string } | undefined

    return row?.value ?? null
  }

writeMetadata(this: FormDeskRuntimeRepository, key: string, value: string) {
    this.db.prepare(
      `insert into repository_metadata(key, value)
       values(?, ?)
       on conflict(key) do update set value = excluded.value`,
    ).run(key, value)
  }

refreshBootstrapFingerprint(this: FormDeskRuntimeRepository) {
    const currentFingerprint = createBootstrapDataFingerprint(this.db)

    if (this.bootstrapFingerprint !== currentFingerprint) {
      this.bumpDataVersion(currentFingerprint)
    }
  }

bumpDataVersion(this: FormDeskRuntimeRepository, nextBootstrapFingerprint = createBootstrapDataFingerprint(this.db)) {
    this.dataVersion += 1
    this.bootstrapFingerprint = nextBootstrapFingerprint
    this.writeMetadata(DATA_VERSION_METADATA_KEY, String(this.dataVersion))
    this.writeMetadata(BOOTSTRAP_FINGERPRINT_METADATA_KEY, this.bootstrapFingerprint)
  }

listCustomerIdsForUser(this: FormDeskRuntimeRepository, userId: string): string[] {
    const rows = this.db
      .prepare(
        `select customer_id as customerId
         from user_customer_permissions
         where user_id = ?
         order by customer_id asc`,
      )
      .all(userId) as Array<{ customerId: string }>

    return rows.map((row) => row.customerId)
  }

listFavoriteProductIdsForUser(this: FormDeskRuntimeRepository, userId: string): string[] {
    const rows = this.db
      .prepare(
        `select product_id as productId
         from user_product_preferences
         where user_id = ? and is_favorite = 1
         order by updated_at desc, product_id asc`,
      )
      .all(userId) as Array<{ productId: string }>

    return rows.map((row) => row.productId)
  }

parseCustomerIdSnapshot(this: FormDeskRuntimeRepository, value: string): string[] {
    try {
      const parsed = JSON.parse(value) as unknown

      return Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')
        ? parsed
        : []
    } catch {
      return []
    }
  }

parseJsonSnapshot(this: FormDeskRuntimeRepository, value: string): unknown {
    try {
      return JSON.parse(value) as unknown
    } catch {
      return null
    }
  }

readUserPermissionOverrides(this: FormDeskRuntimeRepository, userId: string): FormDeskPermissionOverrides {
    const rows = this.db
      .prepare(
        `select permission_key as permissionKey, effect
         from user_permission_overrides
         where user_id = ?
         order by permission_key asc`,
      )
      .all(userId) as Array<{ permissionKey: string; effect: string }>

    return {
      allow: rows.filter((row) => row.effect === 'allow').map((row) => row.permissionKey),
      deny: rows.filter((row) => row.effect === 'deny').map((row) => row.permissionKey),
    }
  }

normalizePermissionKeyList(this: FormDeskRuntimeRepository, value: string[], fieldName: string): FormDeskPermissionKey[] {
    if (!Array.isArray(value)) {
      throw new HttpError(400, `${fieldName} 必须是权限 key 数组`)
    }

    const normalized = value.map((item) => {
      if (typeof item !== 'string') {
        throw new HttpError(400, `${fieldName} 必须是权限 key 数组`)
      }

      return item.trim()
    })

    normalized.forEach((key) => {
      if (!isFormDeskPermissionKey(key)) {
        throw new HttpError(400, `未知 FormDesk 权限：${key}`)
      }
    })

    const ordered = allFormDeskPermissionKeys().filter((key) => normalized.includes(key))

    return [...new Set(ordered)]
  }

normalizePermissionOverrides(this: FormDeskRuntimeRepository, overrides: FormDeskPermissionOverrides): FormDeskPermissionOverrides {
    const allow = this.normalizePermissionKeyList(overrides.allow ?? [], 'allow')
    const deny = this.normalizePermissionKeyList(overrides.deny ?? [], 'deny')
    const allowSet = new Set(allow)
    const overlapped = deny.find((key) => allowSet.has(key))

    if (overlapped) {
      throw new HttpError(400, `权限不能同时允许和拒绝：${overlapped}`)
    }

    return { allow, deny }
  }

normalizedPermissionActor(this: FormDeskRuntimeRepository, actor: PermissionAuditActor): Required<PermissionAuditActor> {
    const actorAuthUserId = actor.actorAuthUserId.trim()

    if (!actorAuthUserId) {
      throw new HttpError(400, 'actorAuthUserId 必须是非空字符串')
    }

    return {
      actorAuthUserId,
      actorUsername: actor.actorUsername?.trim() ?? '',
      actorDisplayName: actor.actorDisplayName?.trim() ?? '',
    }
  }

writePermissionAuditLog(this: FormDeskRuntimeRepository, input: {
    actionType: string
    actor: Required<PermissionAuditActor>
    targetAuthUserId: string
    targetUserId: string
    oldValue: unknown
    newValue: unknown
  }) {
    this.db.prepare(
      `insert into formdesk_permission_audit_logs(
         id,
         action_type,
         actor_auth_user_id,
         actor_username,
         actor_display_name,
         target_auth_user_id,
         target_user_id,
         old_value,
         new_value,
         created_at
       )
       values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      createId('FPA'),
      input.actionType,
      input.actor.actorAuthUserId,
      input.actor.actorUsername,
      input.actor.actorDisplayName,
      input.targetAuthUserId,
      input.targetUserId,
      JSON.stringify(input.oldValue),
      JSON.stringify(input.newValue),
      nowIso(),
    )
  }

customerFilterForUser(this: FormDeskRuntimeRepository, user?: UserRecord): Set<string> | null {
    if (!user || this.isAdminUserRecord(user)) {
      return null
    }

    return new Set(user.customerIds ?? [])
  }

assertCustomerAccess(this: FormDeskRuntimeRepository, user: UserRecord | undefined, customerId: string) {
    const allowedCustomerIds = this.customerFilterForUser(user)

    if (allowedCustomerIds && !allowedCustomerIds.has(customerId)) {
      throw new HttpError(403, '无权访问该客户资料')
    }
  }

assertExistingRecordAccess(this: FormDeskRuntimeRepository, resource: MasterDataResourceName, id: string, user?: UserRecord) {
    if (!this.customerFilterForUser(user)) {
      return
    }

    if (resource === 'customers') {
      this.assertCustomerAccess(user, id)
      return
    }

    if (resource === 'warehouses') {
      const row = this.db
        .prepare("select customer_id as customerId from warehouses where id = ? union all select coalesce(customer_id, '') as customerId from folio_shared_warehouses where id = ?")
        .get(id, id) as { customerId: string } | undefined

      if (row) {
        this.assertCustomerAccess(user, row.customerId)
      }
    }

    if (resource === 'contracts') {
      const row = this.db
        .prepare('select customer_id as customerId from contracts where id = ?')
        .get(id) as { customerId: string } | undefined

      if (row) {
        this.assertCustomerAccess(user, row.customerId)
      }
    }

    if (resource === 'serviceCompanies') {
      if (this.hasConfiguredMasterDataVisibility('serviceCompanies', id)) {
        if (!this.hasExplicitMasterDataAccess('serviceCompanies', id, user!.id)) {
          throw new HttpError(403, '无权访问该主体资料')
        }
        return
      }

      const access = this.serviceCompanyAccessForUser(user)

      if (access && !isServiceCompanyVisibleForAccess(id, access)) {
        throw new HttpError(403, '无权访问该主体资料')
      }
    }

    if (resource === 'products' && !this.canUserSeeMasterDataRecord('products', id, user!)) {
      throw new HttpError(403, '无权访问该产品资料')
    }
  }

filterMasterDataForUser(this: FormDeskRuntimeRepository, masterData: MasterDataSet, user?: UserRecord): MasterDataSet {
    const allowedCustomerIds = this.customerFilterForUser(user)

    if (!allowedCustomerIds) {
      return masterData
    }

    const customers = masterData.customers.filter((customer) => allowedCustomerIds.has(customer.id))
    const serviceCompanyAccess = this.expandServiceCompanyAccessWithBindings(masterData.customers, allowedCustomerIds)

    return {
      ...masterData,
      customers,
      serviceCompanies: masterData.serviceCompanies.filter((company) => {
        const configured = this.getConfiguredMasterDataVisibility('serviceCompanies', company.id)
        return configured !== null
          ? configured.includes(user!.id)
          : isServiceCompanyVisibleForAccess(company.id, serviceCompanyAccess)
      }),
      products: masterData.products.filter((product) => this.canUserSeeMasterDataRecord('products', product.id, user!)),
      contracts: masterData.contracts.filter((contract) => allowedCustomerIds.has(contract.customerId)),
      warehouses: masterData.warehouses.filter((warehouse) => allowedCustomerIds.has(warehouse.customerId)),
    }
  }

serviceCompanyAccessForUser(this: FormDeskRuntimeRepository, user?: UserRecord): ServiceCompanyAccess | null {
    const allowedCustomerIds = this.customerFilterForUser(user)

    return allowedCustomerIds ? this.expandServiceCompanyAccessWithBindings(this.listCustomers(), allowedCustomerIds) : null
  }

getUserById(this: FormDeskRuntimeRepository, id: string): UserRecord | null {
    const row = this.db
      .prepare(
        `select
           id,
           username,
           role,
           name,
           phone,
           signature_image as signatureImage,
           created_at as createdAt,
           updated_at as updatedAt
         from users
         where id = ? and role in ('admin', 'user')`,
      )
      .get(id) as
      | {
          id: string
          username: string
          role: string
          name: string
          phone: string
          signatureImage: string
          createdAt: string
          updatedAt: string
        }
      | undefined

    return row ? mapUser(row, this.listCustomerIdsForUser(row.id), this.listFavoriteProductIdsForUser(row.id)) : null
  }

getUserByUsername(this: FormDeskRuntimeRepository, username: string): UserRecord | null {
    const normalizedUsername = username.trim()
    const row = this.db
      .prepare(
        `select
           id,
           username,
           role,
           name,
           phone,
           signature_image as signatureImage,
           created_at as createdAt,
           updated_at as updatedAt
         from users
         where username = ? and role in ('admin', 'user')`,
      )
      .get(normalizedUsername) as
      | {
          id: string
          username: string
          role: string
          name: string
          phone: string
          signatureImage: string
          createdAt: string
          updatedAt: string
        }
      | undefined

    return row ? mapUser(row, this.listCustomerIdsForUser(row.id), this.listFavoriteProductIdsForUser(row.id)) : null
  }

getUserByAuthUserId(this: FormDeskRuntimeRepository, authUserId: string): UserRecord | null {
    const normalizedAuthUserId = authUserId.trim()

    if (!normalizedAuthUserId) {
      return null
    }

    const row = this.db
      .prepare(
        `select
           id,
           username,
           role,
           name,
           phone,
           signature_image as signatureImage,
           created_at as createdAt,
           updated_at as updatedAt
         from users
         where auth_user_id = ? and role in ('admin', 'user')`,
      )
      .get(normalizedAuthUserId) as
      | {
          id: string
          username: string
          role: string
          name: string
          phone: string
          signatureImage: string
          createdAt: string
          updatedAt: string
        }
      | undefined

    return row ? mapUser(row, this.listCustomerIdsForUser(row.id), this.listFavoriteProductIdsForUser(row.id)) : null
  }

getUserModulePermissions(this: FormDeskRuntimeRepository,
    userId: string,
    options: { locked?: boolean } = {},
  ): FormDeskModulePermissions {
    const user = this.getUserById(userId)

    if (!user) {
      throw new HttpError(404, '账号不存在')
    }

    return resolveFormDeskModulePermissions(
      user.role,
      this.readUserPermissionOverrides(user.id),
      { locked: options.locked === true },
    )
  }

hasUserPermission(this: FormDeskRuntimeRepository, userId: string, key: string, options: { locked?: boolean } = {}): boolean {
    if (!isFormDeskPermissionKey(key)) {
      return false
    }

    if (/^formdesk\.(?:page\.(?:settings|accounts|customers|serviceCompanies|upstreamCompanies|products|warehouses)|masterData\.(?:customers|serviceCompanies|upstreamCompanies|products|warehouses)\.read)$/.test(key)) return Boolean(this.getUserById(userId))
    return this.getUserModulePermissions(userId, options).effectivePermissionKeys.includes(key)
  }

getUserPasswordState(this: FormDeskRuntimeRepository, id: string): { passwordHash: string; initialPasswordHash: string | null } | null {
    const row = this.db
      .prepare(
        `select
           password_hash as passwordHash,
           initial_password_hash as initialPasswordHash
         from users
         where id = ?`,
      )
      .get(id) as { passwordHash: string; initialPasswordHash: string | null } | undefined

    return row ?? null
  }

setUserRoleByAuthUserId(this: FormDeskRuntimeRepository,
    authUserId: string,
    role: UserRole,
    actor: PermissionAuditActor,
  ): UserRecord {
    const normalizedRole = validateUserRole(role)
    const normalizedActor = this.normalizedPermissionActor(actor)
    const user = this.getUserByAuthUserId(authUserId)

    if (!user) {
      throw new HttpError(404, '账号不存在')
    }

    const timestamp = nowIso()

    this.db.exec('begin immediate')

    try {
      this.db.prepare('update users set role = ?, updated_at = ? where id = ?').run(normalizedRole, timestamp, user.id)
      this.writePermissionAuditLog({
        actionType: 'platform_role_update',
        actor: normalizedActor,
        targetAuthUserId: authUserId,
        targetUserId: user.id,
        oldValue: { role: user.role },
        newValue: { role: normalizedRole },
      })
      this.db.exec('commit')
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }

    this.bumpDataVersion()

    const updatedUser = this.getUserByAuthUserId(authUserId)

    if (!updatedUser) {
      throw new HttpError(404, '账号不存在')
    }

    return updatedUser
  }

setUserPermissionOverridesByAuthUserId(this: FormDeskRuntimeRepository,
    authUserId: string,
    overrides: FormDeskPermissionOverrides,
    actor: PermissionAuditActor,
  ): UserRecord {
    const normalizedActor = this.normalizedPermissionActor(actor)
    const normalizedOverrides = this.normalizePermissionOverrides(overrides)
    const user = this.getUserByAuthUserId(authUserId)

    if (!user) {
      throw new HttpError(404, '账号不存在')
    }

    const oldValue = this.readUserPermissionOverrides(user.id)
    const timestamp = nowIso()

    this.db.exec('begin immediate')

    try {
      this.db.prepare('delete from user_permission_overrides where user_id = ?').run(user.id)

      const insertOverride = this.db.prepare(
        `insert into user_permission_overrides(user_id, permission_key, effect, created_at, updated_at)
         values(?, ?, ?, ?, ?)`,
      )

      normalizedOverrides.allow.forEach((key) => {
        insertOverride.run(user.id, key, 'allow', timestamp, timestamp)
      })
      normalizedOverrides.deny.forEach((key) => {
        insertOverride.run(user.id, key, 'deny', timestamp, timestamp)
      })

      this.writePermissionAuditLog({
        actionType: 'platform_permission_override_update',
        actor: normalizedActor,
        targetAuthUserId: authUserId,
        targetUserId: user.id,
        oldValue,
        newValue: normalizedOverrides,
      })
      this.db.exec('commit')
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }

    this.bumpDataVersion()

    const updatedUser = this.getUserByAuthUserId(authUserId)

    if (!updatedUser) {
      throw new HttpError(404, '账号不存在')
    }

    return updatedUser
  }

replaceUserCustomerPermissions(this: FormDeskRuntimeRepository,
    userId: string,
    customerIds: string[] | undefined,
    audit?: CustomerPermissionAuditActor & { targetAuthUserId: string },
    allowedCustomerIds?: ReadonlySet<string>,
  ) {
    const normalizedCustomerIds = [...new Set(customerIds ?? [])]
    const oldCustomerIds = audit ? this.listCustomerIdsForUser(userId) : []

    normalizedCustomerIds.forEach((customerId) => {
      if (allowedCustomerIds?.has(customerId)) return
      const existing = this.db.prepare('select id from customers where id = ?').get(customerId)

      if (!existing) {
        throw new HttpError(400, '客户不存在')
      }
    })

    this.db.exec('begin immediate')

    try {
      this.db.prepare('delete from user_customer_permissions where user_id = ?').run(userId)

      if (normalizedCustomerIds.length) {
        const insertPermission = this.db.prepare(
          `insert or ignore into user_customer_permissions(user_id, customer_id)
           values(?, ?)`,
        )

        normalizedCustomerIds.forEach((customerId) => {
          insertPermission.run(userId, customerId)
        })
      }

      if (audit) {
        this.db.prepare(
          `insert into customer_permission_audit_logs(
             id,
             actor_auth_user_id,
             actor_username,
             actor_display_name,
             target_auth_user_id,
             target_user_id,
             old_customer_ids,
             new_customer_ids,
             created_at
           )
           values(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          createId('CPA'),
          audit.actorAuthUserId,
          audit.actorUsername ?? '',
          audit.actorDisplayName ?? '',
          audit.targetAuthUserId,
          userId,
          JSON.stringify(oldCustomerIds),
          JSON.stringify(normalizedCustomerIds),
          nowIso(),
        )
      }

      this.db.exec('commit')
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }
  }

setUserCustomerPermissionsByAuthUserId(this: FormDeskRuntimeRepository,
    authUserId: string,
    customerIds: string[],
    actor?: CustomerPermissionAuditActor,
    allowedCustomerIds?: ReadonlySet<string>,
  ): UserRecord {
    const user = this.getUserByAuthUserId(authUserId)

    if (!user) {
      throw new HttpError(404, '账号不存在')
    }

    const normalizedActor = actor
      ? {
          actorAuthUserId: actor.actorAuthUserId.trim(),
          actorUsername: actor.actorUsername?.trim() ?? '',
          actorDisplayName: actor.actorDisplayName?.trim() ?? '',
          targetAuthUserId: authUserId,
        }
      : undefined

    if (actor && !normalizedActor?.actorAuthUserId) {
      throw new HttpError(400, 'actorAuthUserId 必须是非空字符串')
    }

    this.replaceUserCustomerPermissions(user.id, customerIds, normalizedActor, allowedCustomerIds)
    this.bumpDataVersion()

    const updatedUser = this.getUserByAuthUserId(authUserId)

    if (!updatedUser) {
      throw new HttpError(404, '账号不存在')
    }

    return updatedUser
  }
}
