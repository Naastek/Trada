import { randomBytes, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { CreateRecordInputMap, CreateUserInput, AssignableUserAccount, ContractRecord, ContractType, CustomerAssignmentsPayload, CustomerRecord, CustomerSettingsInput, FolioAvailability, FolioManagedMasterDataResource, FormDeskModulePermissions, FormDeskPermissionOverrides, MasterDataResourceName, MasterDataSet, MasterDataVisibilityPayload, MasterDataVisibilityResource, ProductRecord, ProductSettingsInput, ProvisionPlatformUserProfileInput, ServiceCompanyRecord, ServiceCompanyStampInput, SigningDocumentSide, SigningPresetInput, SigningPresetDefaultLayers, SigningPresetKind, SigningPresetRecord, UpdateUserInput, UpdateRecordInputMap, UpstreamCompanyRecord, UserRole, UserRecord, WarehouseRecord, WarehouseSettingsInput } from '../shared/types.js'
import { allFormDeskPermissionKeys, isFormDeskPermissionKey, resolveFormDeskModulePermissions, type FormDeskPermissionKey } from './formdeskPermissions.js'
import { HttpError } from './httpError.js'
import { todayInputValue } from '../shared/draftModel.js'
import type { Repository, InitialPasswordProvider, CustomerPermissionAuditActor, CustomerPermissionAuditLog, DocumentExportEvidence, DocumentExportFileEvidence, PermissionAuditActor, FormDeskPermissionAuditLog } from './repository.js'
import { nowIso, createId, hashToken, hashPassword, verifyPassword, usesLegacyWeakInitialPassword, DATA_VERSION_METADATA_KEY, BOOTSTRAP_FINGERPRINT_METADATA_KEY, createBootstrapDataFingerprint } from './repository.js'

function mapUser(row: {
  id: string
  username: string
  role?: string
  name: string
  phone: string
  signatureImage?: string
  createdAt: string
  updatedAt: string
}, customerIds: string[] = [], favoriteProductIds: string[] = []): UserRecord {
  return {
    id: row.id,
    username: row.username,
    role: row.role === 'admin' ? 'admin' : 'user',
    name: row.name,
    phone: row.phone,
    signatureImage: row.signatureImage ?? '',
    customerIds,
    favoriteProductIds,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function assertResource(resource: string): MasterDataResourceName {
  if (
    resource === 'customers' ||
    resource === 'upstreamCompanies' ||
    resource === 'serviceCompanies' ||
    resource === 'products' ||
    resource === 'contracts' ||
    resource === 'warehouses'
  ) {
    return resource
  }

  throw new HttpError(400, '不支持的资料类型')
}

const masterDataPreferenceResources = [
  'customers',
  'serviceCompanies',
  'upstreamCompanies',
  'products',
  'contracts',
  'warehouses',
] as const satisfies readonly MasterDataResourceName[]

function emptyMasterDataPreferenceHiddenKeys(): Record<MasterDataResourceName, string[]> {
  return {
    customers: [],
    serviceCompanies: [],
    upstreamCompanies: [],
    products: [],
    contracts: [],
    warehouses: [],
  }
}

function tableForResource(resource: MasterDataResourceName): string {
  switch (resource) {
    case 'customers':
      return 'customers'
    case 'upstreamCompanies':
      return 'upstream_companies'
    case 'serviceCompanies':
      return 'service_companies'
    case 'products':
      return 'products'
    case 'contracts':
      return 'contracts'
    case 'warehouses':
      return 'warehouses'
  }
}

function validateName(value: string, message: string): string {
  const normalized = value.trim()

  if (!normalized) {
    throw new HttpError(400, message)
  }

  return normalized
}

function sameFolioFieldRecords(left: Record<string, string>, right: Record<string, string>): boolean {
  const leftEntries = Object.entries(left).sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
  const rightEntries = Object.entries(right).sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
  return leftEntries.length === rightEntries.length && leftEntries.every(
    ([key, value], index) => rightEntries[index]?.[0] === key && rightEntries[index]?.[1] === value,
  )
}

function normalizeRequiresContract(value: unknown, preserveWhenMissing = false): number | null {
  if (value === undefined) {
    return preserveWhenMissing ? null : 1
  }

  if (typeof value !== 'boolean') {
    throw new HttpError(400, '产品合同要求必须为布尔值')
  }

  return value ? 1 : 0
}

function insertProduct(db: DatabaseSync, id: string, body: CreateRecordInputMap['products']) {
  db.prepare(
    `insert into products(id, official_name, alias_name, specification, unit, requires_contract)
     values(?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    validateName(body.officialName, '产品正式名称不能为空'),
    body.aliasName?.trim() ?? '',
    body.specification?.trim() ?? '',
    body.unit?.trim() ?? '',
    normalizeRequiresContract(body.requiresContract),
  )
}

function updateProduct(db: DatabaseSync, id: string, body: UpdateRecordInputMap['products']) {
  db.prepare(
    `update products
     set official_name = ?, alias_name = ?, specification = ?, unit = ?,
         requires_contract = coalesce(?, requires_contract)
     where id = ?`,
  ).run(
    validateName(body.officialName, '产品正式名称不能为空'),
    body.aliasName?.trim() ?? '',
    body.specification?.trim() ?? '',
    body.unit?.trim() ?? '',
    normalizeRequiresContract(body.requiresContract, true),
    id,
  )
}

function validateUsername(value: string): string {
  const username = validateName(value, '用户名不能为空')

  if (username.toLowerCase() === 'admin') {
    throw new HttpError(400, 'admin 仅作为管理员角色保留，不能作为用户名')
  }

  return username
}

function validateContractType(value: string): ContractType {
  if (value === 'upstream' || value === 'downstream' || value === 'general') {
    return value
  }

  throw new HttpError(400, '合同类型不支持')
}

function normalizeContractAddedDate(value: string | undefined): string {
  const normalized = value?.trim() ?? ''

  if (!normalized) {
    return todayInputValue()
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    throw new HttpError(400, '合同添加日期格式不支持')
  }

  return normalized
}

function validateSigningPresetKind(value: string): SigningPresetKind {
  if (value === 'signature' || value === 'stamp') {
    return value
  }

  throw new HttpError(400, '签章素材类型不支持')
}

function validateUserRole(value: string | undefined): UserRole {
  if (!value || value === 'user') {
    return 'user'
  }

  if (value === 'admin') {
    return 'admin'
  }

  throw new HttpError(400, '账号角色不支持')
}

interface ServiceCompanyAccess {
  linkedServiceCompanyIds: Set<string>
  allowedServiceCompanyIds: Set<string>
}

function addCustomerServiceCompanyIds(customer: CustomerRecord, target: Set<string>) {
  if (customer.pickupServiceCompanyId) {
    target.add(customer.pickupServiceCompanyId)
  }

  if (customer.deliveryServiceCompanyId) {
    target.add(customer.deliveryServiceCompanyId)
  }
}

function createServiceCompanyAccess(
  customers: CustomerRecord[],
  allowedCustomerIds: Set<string>,
): ServiceCompanyAccess {
  const linkedServiceCompanyIds = new Set<string>()
  const allowedServiceCompanyIds = new Set<string>()

  customers.forEach((customer) => {
    addCustomerServiceCompanyIds(customer, linkedServiceCompanyIds)

    if (allowedCustomerIds.has(customer.id)) {
      addCustomerServiceCompanyIds(customer, allowedServiceCompanyIds)
    }
  })

  return { linkedServiceCompanyIds, allowedServiceCompanyIds }
}

function isServiceCompanyVisibleForAccess(
  serviceCompanyId: string,
  access: ServiceCompanyAccess | null,
): boolean {
  return !access ||
    !access.linkedServiceCompanyIds.has(serviceCompanyId) ||
    access.allowedServiceCompanyIds.has(serviceCompanyId)
}


export class FormDeskRuntimeRepository implements Repository {
private dataVersion: number
private bootstrapFingerprint: string | null
constructor(private readonly db: DatabaseSync, private readonly initialPasswordForUsername: InitialPasswordProvider) {
  this.dataVersion = this.readDataVersion()
  this.bootstrapFingerprint = this.readMetadata(BOOTSTRAP_FINGERPRINT_METADATA_KEY)
  this.refreshBootstrapFingerprint()
}

readDataVersion(): number {
    const version = Number(this.readMetadata(DATA_VERSION_METADATA_KEY) ?? 0)

    return Number.isFinite(version) ? version : 0
  }

readMetadata(key: string): string | null {
    const row = this.db
      .prepare('select value from repository_metadata where key = ?')
      .get(key) as { value: string } | undefined

    return row?.value ?? null
  }

writeMetadata(key: string, value: string) {
    this.db.prepare(
      `insert into repository_metadata(key, value)
       values(?, ?)
       on conflict(key) do update set value = excluded.value`,
    ).run(key, value)
  }

refreshBootstrapFingerprint() {
    const currentFingerprint = createBootstrapDataFingerprint(this.db)

    if (this.bootstrapFingerprint !== currentFingerprint) {
      this.bumpDataVersion(currentFingerprint)
    }
  }

bumpDataVersion(nextBootstrapFingerprint = createBootstrapDataFingerprint(this.db)) {
    this.dataVersion += 1
    this.bootstrapFingerprint = nextBootstrapFingerprint
    this.writeMetadata(DATA_VERSION_METADATA_KEY, String(this.dataVersion))
    this.writeMetadata(BOOTSTRAP_FINGERPRINT_METADATA_KEY, this.bootstrapFingerprint)
  }

listCustomerIdsForUser(userId: string): string[] {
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

listFavoriteProductIdsForUser(userId: string): string[] {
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

parseCustomerIdSnapshot(value: string): string[] {
    try {
      const parsed = JSON.parse(value) as unknown

      return Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')
        ? parsed
        : []
    } catch {
      return []
    }
  }

parseJsonSnapshot(value: string): unknown {
    try {
      return JSON.parse(value) as unknown
    } catch {
      return null
    }
  }

readUserPermissionOverrides(userId: string): FormDeskPermissionOverrides {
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

normalizePermissionKeyList(value: string[], fieldName: string): FormDeskPermissionKey[] {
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

normalizePermissionOverrides(overrides: FormDeskPermissionOverrides): FormDeskPermissionOverrides {
    const allow = this.normalizePermissionKeyList(overrides.allow ?? [], 'allow')
    const deny = this.normalizePermissionKeyList(overrides.deny ?? [], 'deny')
    const allowSet = new Set(allow)
    const overlapped = deny.find((key) => allowSet.has(key))

    if (overlapped) {
      throw new HttpError(400, `权限不能同时允许和拒绝：${overlapped}`)
    }

    return { allow, deny }
  }

normalizedPermissionActor(actor: PermissionAuditActor): Required<PermissionAuditActor> {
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

writePermissionAuditLog(input: {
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

customerFilterForUser(user?: UserRecord): Set<string> | null {
    if (!user || this.isAdminUserRecord(user)) {
      return null
    }

    return new Set(user.customerIds ?? [])
  }

assertCustomerAccess(user: UserRecord | undefined, customerId: string) {
    const allowedCustomerIds = this.customerFilterForUser(user)

    if (allowedCustomerIds && !allowedCustomerIds.has(customerId)) {
      throw new HttpError(403, '无权访问该客户资料')
    }
  }

assertExistingRecordAccess(resource: MasterDataResourceName, id: string, user?: UserRecord) {
    if (!this.customerFilterForUser(user)) {
      return
    }

    if (resource === 'customers') {
      this.assertCustomerAccess(user, id)
      return
    }

    if (resource === 'warehouses') {
      const row = this.db
        .prepare('select customer_id as customerId from warehouses where id = ?')
        .get(id) as { customerId: string } | undefined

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

filterMasterDataForUser(masterData: MasterDataSet, user?: UserRecord): MasterDataSet {
    const allowedCustomerIds = this.customerFilterForUser(user)

    if (!allowedCustomerIds) {
      return masterData
    }

    const customers = masterData.customers.filter((customer) => allowedCustomerIds.has(customer.id))
    const serviceCompanyAccess = createServiceCompanyAccess(masterData.customers, allowedCustomerIds)

    return {
      ...masterData,
      customers,
      serviceCompanies: masterData.serviceCompanies.filter((company) =>
        this.hasConfiguredMasterDataVisibility('serviceCompanies', company.id)
          ? this.hasExplicitMasterDataAccess('serviceCompanies', company.id, user!.id)
          : isServiceCompanyVisibleForAccess(company.id, serviceCompanyAccess),
      ),
      products: masterData.products.filter((product) => this.canUserSeeMasterDataRecord('products', product.id, user!)),
      contracts: masterData.contracts.filter((contract) => allowedCustomerIds.has(contract.customerId)),
      warehouses: masterData.warehouses.filter((warehouse) => allowedCustomerIds.has(warehouse.customerId)),
    }
  }

serviceCompanyAccessForUser(user?: UserRecord): ServiceCompanyAccess | null {
    const allowedCustomerIds = this.customerFilterForUser(user)

    return allowedCustomerIds ? createServiceCompanyAccess(this.listCustomers(), allowedCustomerIds) : null
  }

getUserById(id: string): UserRecord | null {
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

getUserByUsername(username: string): UserRecord | null {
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

getUserByAuthUserId(authUserId: string): UserRecord | null {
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

getUserModulePermissions(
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

hasUserPermission(userId: string, key: string, options: { locked?: boolean } = {}): boolean {
    if (!isFormDeskPermissionKey(key)) {
      return false
    }

    return this.getUserModulePermissions(userId, options).effectivePermissionKeys.includes(key)
  }

getUserPasswordState(id: string): { passwordHash: string; initialPasswordHash: string | null } | null {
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

setUserRoleByAuthUserId(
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

setUserPermissionOverridesByAuthUserId(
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

replaceUserCustomerPermissions(
    userId: string,
    customerIds: string[] | undefined,
    audit?: CustomerPermissionAuditActor & { targetAuthUserId: string },
  ) {
    const normalizedCustomerIds = [...new Set(customerIds ?? [])]
    const oldCustomerIds = audit ? this.listCustomerIdsForUser(userId) : []

    normalizedCustomerIds.forEach((customerId) => {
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

setUserCustomerPermissionsByAuthUserId(
    authUserId: string,
    customerIds: string[],
    actor?: CustomerPermissionAuditActor,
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

    this.replaceUserCustomerPermissions(user.id, customerIds, normalizedActor)
    this.bumpDataVersion()

    const updatedUser = this.getUserByAuthUserId(authUserId)

    if (!updatedUser) {
      throw new HttpError(404, '账号不存在')
    }

    return updatedUser
  }

provisionPlatformUserProfile(
    authUserId: string,
    input: ProvisionPlatformUserProfileInput,
  ): UserRecord {
    const normalizedAuthUserId = authUserId.trim()
    const username = validateUsername(input.username)
    const name = validateName(input.displayName || username, '显示名不能为空')

    if (!normalizedAuthUserId) {
      throw new HttpError(400, 'authUserId 必须是非空字符串')
    }

    const retiredProfile = this.db
      .prepare(
        `select id
         from users
         where (auth_user_id = ? or username = ?)
           and role not in ('admin', 'user')
         limit 1`,
      )
      .get(normalizedAuthUserId, username)

    if (retiredProfile) {
      throw new HttpError(409, 'FormDesk 游客角色已停用，请先删除旧 profile')
    }

    const existingByAuthUserId = this.getUserByAuthUserId(normalizedAuthUserId)
    const timestamp = nowIso()

    if (existingByAuthUserId) {
      try {
        this.db.prepare(
          `update users
           set username = ?,
               name = ?,
               updated_at = ?
           where id = ?`,
        ).run(username, name, timestamp, existingByAuthUserId.id)
      } catch (error) {
        if (error instanceof Error && error.message.includes('UNIQUE')) {
          throw new HttpError(409, '用户名已存在')
        }
        throw error
      }

      this.bumpDataVersion()
      return this.getUserByAuthUserId(normalizedAuthUserId) ?? existingByAuthUserId
    }

    const existingUsernameRow = this.db
      .prepare('select id, auth_user_id as authUserId from users where username = ?')
      .get(username) as { id: string; authUserId: string | null } | undefined

    if (existingUsernameRow) {
      if (existingUsernameRow.authUserId && existingUsernameRow.authUserId !== normalizedAuthUserId) {
        throw new HttpError(409, '用户名已关联其他共享账号')
      }

      this.db.prepare(
        `update users
         set auth_user_id = ?,
             name = ?,
             updated_at = ?
         where id = ?`,
      ).run(normalizedAuthUserId, name, timestamp, existingUsernameRow.id)

      const linkedUser = this.getUserByAuthUserId(normalizedAuthUserId)

      if (!linkedUser) {
        throw new HttpError(500, 'FormDesk profile 初始化失败')
      }

      this.bumpDataVersion()
      return linkedUser
    }

    const id = createId('user')
    const passwordHash = hashPassword(randomUUID())

    this.db.prepare(
      `insert into users(
         id,
         username,
         auth_user_id,
         role,
         name,
         phone,
         signature_image,
         password_hash,
         initial_password_hash,
         created_at,
         updated_at
       ) values(?, ?, ?, 'user', ?, '', '', ?, null, ?, ?)`,
    ).run(id, username, normalizedAuthUserId, name, passwordHash, timestamp, timestamp)

    const user = this.getUserByAuthUserId(normalizedAuthUserId)

    if (!user) {
      throw new HttpError(500, 'FormDesk profile 初始化失败')
    }

    this.bumpDataVersion()
    return user
  }

listCustomerPermissionAuditLogs(): CustomerPermissionAuditLog[] {
    const rows = this.db
      .prepare(
        `select
           id,
           actor_auth_user_id as actorAuthUserId,
           actor_username as actorUsername,
           actor_display_name as actorDisplayName,
           target_auth_user_id as targetAuthUserId,
           target_user_id as targetUserId,
           old_customer_ids as oldCustomerIds,
           new_customer_ids as newCustomerIds,
           created_at as createdAt
         from customer_permission_audit_logs
         order by created_at asc, id asc`,
      )
      .all() as Array<Omit<CustomerPermissionAuditLog, 'oldCustomerIds' | 'newCustomerIds'> & {
        oldCustomerIds: string
        newCustomerIds: string
      }>

    return rows.map((row) => ({
      ...row,
      oldCustomerIds: this.parseCustomerIdSnapshot(row.oldCustomerIds),
      newCustomerIds: this.parseCustomerIdSnapshot(row.newCustomerIds),
    }))
  }

listPermissionAuditLogs(): FormDeskPermissionAuditLog[] {
    const rows = this.db
      .prepare(
        `select
           id,
           action_type as actionType,
           actor_auth_user_id as actorAuthUserId,
           actor_username as actorUsername,
           actor_display_name as actorDisplayName,
           target_auth_user_id as targetAuthUserId,
           target_user_id as targetUserId,
           old_value as oldValue,
           new_value as newValue,
           created_at as createdAt
         from formdesk_permission_audit_logs
         order by created_at asc, id asc`,
      )
      .all() as Array<Omit<FormDeskPermissionAuditLog, 'oldValue' | 'newValue'> & {
        oldValue: string
        newValue: string
      }>

    return rows.map((row) => ({
      ...row,
      oldValue: this.parseJsonSnapshot(row.oldValue),
      newValue: this.parseJsonSnapshot(row.newValue),
    }))
  }

listCustomers(): CustomerRecord[] {
    return this.db
      .prepare(
        `select
           id,
           name,
           short_name as shortName,
           pickup_service_company_id as pickupServiceCompanyId,
           delivery_service_company_id as deliveryServiceCompanyId
         from customers
         order by name asc`,
      )
      .all() as unknown as CustomerRecord[]
  }

duplicateCustomerMessage(): string {
    return '客户已存在，请联系管理员开通该客户权限'
  }

assertCustomerNameAvailable(name: string, excludeId = '') {
    const existing = this.db
      .prepare(
        `select id
         from customers
         where name = ?
           and (? = '' or id <> ?)
         limit 1`,
      )
      .get(name, excludeId, excludeId)

    if (existing) {
      throw new HttpError(409, this.duplicateCustomerMessage())
    }
  }

listAssignableUsers(eligibleAccounts?: AssignableUserAccount[]) {
    const localUsers = this.db
      .prepare(
        `select id, auth_user_id as authUserId, username, name
         from users
         where role = 'user'
         order by name asc, username asc`,
      )
      .all() as Array<{ id: string; authUserId: string | null; username: string; name: string }>

    if (!eligibleAccounts) {
      return localUsers.map(({ id, username, name }) => ({ id, username, name }))
    }

    const accountByAuthUserId = new Map(eligibleAccounts.map((account) => [account.authUserId, account]))

    return localUsers
      .flatMap((user) => {
        const account = user.authUserId ? accountByAuthUserId.get(user.authUserId) : undefined
        return account ? [{ id: user.id, username: account.username, name: account.name }] : []
      })
      .sort((left, right) => (left.name || left.username).localeCompare(right.name || right.username, 'zh-CN'))
  }

listCustomerAssignments(eligibleAccounts?: AssignableUserAccount[]): CustomerAssignmentsPayload {
    const users = this.listAssignableUsers(eligibleAccounts)
    const assignableUserIds = new Set(users.map((user) => user.id))
    const assignments: Record<string, string[]> = Object.fromEntries(
      this.listCustomers().map((customer) => [customer.id, [] as string[]]),
    )
    const rows = this.db
      .prepare(
        `select user_id as userId, customer_id as customerId
         from user_customer_permissions
         order by user_id asc, customer_id asc`,
      )
      .all() as Array<{ userId: string; customerId: string }>

    rows.forEach((row) => {
      if (assignableUserIds.has(row.userId) && assignments[row.customerId]) {
        assignments[row.customerId].push(row.userId)
      }
    })

    return { users, assignments }
  }

setCustomerAssignedUsers(
    customerId: string,
    userIds: string[],
    eligibleAccounts?: AssignableUserAccount[],
  ): CustomerAssignmentsPayload {
    const existingCustomer = this.db.prepare('select id from customers where id = ?').get(customerId)

    if (!existingCustomer) {
      throw new HttpError(404, '客户不存在')
    }

    const assignableUserIds = new Set(this.listAssignableUsers(eligibleAccounts).map((user) => user.id))
    const normalizedUserIds = [...new Set(userIds.map((userId) => userId.trim()).filter(Boolean))]

    normalizedUserIds.forEach((userId) => {
      if (!assignableUserIds.has(userId)) {
        throw new HttpError(400, '只能调配普通用户的客户权限')
      }
    })

    this.db.exec('begin immediate')
    try {
      this.db.prepare(
        `delete from user_customer_permissions
         where customer_id = ?
           and user_id in (select id from users where role = 'user')`,
      ).run(customerId)

      const insertPermission = this.db.prepare(
        `insert or ignore into user_customer_permissions(user_id, customer_id)
         values(?, ?)`,
      )
      normalizedUserIds.forEach((userId) => {
        insertPermission.run(userId, customerId)
      })
      this.db.exec('commit')
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }

    this.bumpDataVersion()

    return this.listCustomerAssignments(eligibleAccounts)
  }

masterDataVisibilityTable(resource: MasterDataVisibilityResource): string {
    return resource === 'serviceCompanies' ? 'service_companies' : 'products'
  }

deleteMasterDataVisibilityConfiguration(resource: MasterDataVisibilityResource, recordId: string) {
    this.db.prepare(
      'delete from master_data_visibility_configurations where resource_type = ? and record_id = ?',
    ).run(resource, recordId)
  }

masterDataVisibilityRecordIds(resource: MasterDataVisibilityResource): string[] {
    return (this.db
      .prepare(`select id from ${this.masterDataVisibilityTable(resource)} order by id asc`)
      .all() as Array<{ id: string }>).map((row) => row.id)
  }

hasConfiguredMasterDataVisibility(resource: MasterDataVisibilityResource, recordId: string): boolean {
    return Boolean(this.db
      .prepare(
        `select 1
         from master_data_visibility_configurations
         where resource_type = ? and record_id = ?`,
      )
      .get(resource, recordId))
  }

hasExplicitMasterDataAccess(
    resource: MasterDataVisibilityResource,
    recordId: string,
    userId: string,
  ): boolean {
    const row = this.db
      .prepare(
        `select user_ids as userIds
         from master_data_visibility_configurations
         where resource_type = ? and record_id = ?`,
      )
      .get(resource, recordId) as { userIds: string } | undefined
    if (!row) return false
    try {
      const parsed = JSON.parse(row.userIds) as unknown
      return Array.isArray(parsed) && parsed.includes(userId)
    } catch {
      return false
    }
  }

legacyMasterDataAccess(
    resource: MasterDataVisibilityResource,
    recordId: string,
    user: UserRecord,
  ): boolean {
    if (resource === 'products') {
      return true
    }

    const access = createServiceCompanyAccess(this.listCustomers(), new Set(user.customerIds ?? []))
    return isServiceCompanyVisibleForAccess(recordId, access)
  }

canUserSeeMasterDataRecord(
    resource: MasterDataVisibilityResource,
    recordId: string,
    user: UserRecord,
  ): boolean {
    // Products are shared master data. Historic administrator white-lists are
    // deliberately no longer an access boundary; each user now keeps their own
    // favourites solely to make document selection faster.
    if (resource === 'products') {
      return true
    }

    if (this.isAdminUserRecord(user)) {
      return true
    }

    return this.hasConfiguredMasterDataVisibility(resource, recordId)
      ? this.hasExplicitMasterDataAccess(resource, recordId, user.id)
      : this.legacyMasterDataAccess(resource, recordId, user)
  }

listMasterDataVisibility(
    resource: MasterDataVisibilityResource,
    eligibleAccounts?: AssignableUserAccount[],
  ): MasterDataVisibilityPayload {
    const users = this.listAssignableUsers(eligibleAccounts)
    const assignments = Object.fromEntries(this.masterDataVisibilityRecordIds(resource).map((recordId) => {
      const userIds = users.flatMap((user) => {
        const fullUser = this.getUserById(user.id)
        return fullUser && this.canUserSeeMasterDataRecord(resource, recordId, fullUser) ? [user.id] : []
      })
      return [recordId, userIds]
    }))

    return { resource, users, assignments }
  }

  setMasterDataVisibleUsers(
    resource: MasterDataVisibilityResource,
    recordId: string,
    userIds: string[],
    actor: PermissionAuditActor,
    eligibleAccounts?: AssignableUserAccount[],
  ): MasterDataVisibilityPayload {
    const existingRecord = this.db.prepare(`select id from ${this.masterDataVisibilityTable(resource)} where id = ?`).get(recordId)
    if (!existingRecord) {
      throw new HttpError(404, resource === 'serviceCompanies' ? '主体不存在' : '产品不存在')
    }

    const assignableUserIds = new Set(this.listAssignableUsers(eligibleAccounts).map((user) => user.id))
    const normalizedUserIds = [...new Set(userIds.map((userId) => userId.trim()).filter(Boolean))]
    const normalizedActor = this.normalizedPermissionActor(actor)
    normalizedUserIds.forEach((userId) => {
      if (!assignableUserIds.has(userId)) {
        throw new HttpError(400, '只能选择当前已开通 FormDesk 的普通用户')
      }
    })

    this.db.exec('begin immediate')
    try {
      const oldUserIds = [...(this.listMasterDataVisibility(resource, eligibleAccounts).assignments[recordId] ?? [])].sort()
      this.db.prepare(
        `insert into master_data_visibility_configurations(resource_type, record_id, user_ids)
         values(?, ?, ?)
         on conflict(resource_type, record_id) do update set user_ids = excluded.user_ids`,
      ).run(resource, recordId, JSON.stringify([...normalizedUserIds].sort()))
      this.db.prepare(
        `insert into master_data_visibility_audit_logs(
           id, actor_auth_user_id, actor_username, actor_display_name,
           resource_type, record_id, old_user_ids, new_user_ids, created_at
         ) values(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        createId('MDVA'),
        normalizedActor.actorAuthUserId,
        normalizedActor.actorUsername,
        normalizedActor.actorDisplayName,
        resource,
        recordId,
        JSON.stringify(oldUserIds),
        JSON.stringify([...normalizedUserIds].sort()),
        nowIso(),
      )
      this.db.exec('commit')
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }

    this.bumpDataVersion()
    return this.listMasterDataVisibility(resource, eligibleAccounts)
  }

setUserFavoriteProduct(userId: string, productId: string, favorite: boolean): string[] {
    const user = this.getUserById(userId)
    if (!user) {
      throw new HttpError(404, '账号不存在')
    }

    const product = this.db.prepare('select id from products where id = ?').get(productId)
    if (!product) {
      throw new HttpError(404, '产品不存在')
    }

    this.db.exec('begin immediate')
    try {
      if (favorite) {
        this.db.prepare(
          `insert into user_product_preferences(user_id, product_id, is_favorite, updated_at)
           values(?, ?, 1, ?)
           on conflict(user_id, product_id) do update set is_favorite = 1, updated_at = excluded.updated_at`,
        ).run(user.id, productId, nowIso())
      } else {
        this.db.prepare(
          'delete from user_product_preferences where user_id = ? and product_id = ?',
        ).run(user.id, productId)
      }
      this.db.exec('commit')
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }

    this.bumpDataVersion()
    return this.listFavoriteProductIdsForUser(user.id)
  }

listUserMasterDataPreferenceHiddenKeys(userId: string): Record<MasterDataResourceName, string[]> {
    if (!this.getUserById(userId)) {
      throw new HttpError(404, '账号不存在')
    }

    const hidden = emptyMasterDataPreferenceHiddenKeys()
    const rows = this.db.prepare(
      `select resource_type as resource, record_key as key
       from user_master_data_preferences
       where user_id = ?
       order by resource_type asc, updated_at asc, record_key asc`,
    ).all(userId) as Array<{ resource: string; key: string }>

    rows.forEach((row) => {
      if (masterDataPreferenceResources.includes(row.resource as MasterDataResourceName)) {
        hidden[row.resource as MasterDataResourceName].push(row.key)
      }
    })
    return hidden
  }

setUserMasterDataPreferenceVisibility(
    userId: string,
    resource: MasterDataResourceName,
    key: string,
    visible: boolean,
  ): Record<MasterDataResourceName, string[]> {
    if (!this.getUserById(userId)) {
      throw new HttpError(404, '账号不存在')
    }
    if (!masterDataPreferenceResources.includes(resource)) {
      throw new HttpError(400, '不支持的资料类型')
    }

    this.db.exec('begin immediate')
    try {
      if (visible) {
        this.db.prepare(
          `delete from user_master_data_preferences
           where user_id = ? and resource_type = ? and record_key = ?`,
        ).run(userId, resource, key)
      } else {
        const timestamp = nowIso()
        this.db.prepare(
          `insert into user_master_data_preferences(user_id, resource_type, record_key, created_at, updated_at)
           values(?, ?, ?, ?, ?)
           on conflict(user_id, resource_type, record_key) do update set updated_at = excluded.updated_at`,
        ).run(userId, resource, key, timestamp, timestamp)
      }
      this.db.exec('commit')
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }

    this.bumpDataVersion()
    return this.listUserMasterDataPreferenceHiddenKeys(userId)
  }

masterDataPreferenceLabel(resource: MasterDataResourceName, record: MasterDataSet[MasterDataResourceName][number]): string {
    if (resource === 'contracts' && 'contractNumber' in record) {
      return record.contractNumber || '未命名资料'
    }
    if (resource === 'products' && 'officialName' in record) {
      return [record.aliasName || record.officialName, record.specification].filter(Boolean).join(' · ') || '未命名资料'
    }
    if (resource === 'warehouses' && 'warehouseName' in record) {
      return record.warehouseName || record.destinationName || '未命名资料'
    }
    if ('name' in record) {
      return record.name || '未命名资料'
    }
    return '未命名资料'
  }

listUserMasterDataPreferenceOptions(
    userId: string,
  ): Record<MasterDataResourceName, Array<{ keys: string[]; label: string }>> {
    const user = this.getUserById(userId)
    if (!user) {
      throw new HttpError(404, '账号不存在')
    }

    return Object.fromEntries(masterDataPreferenceResources.map((resource) => {
      const options = this.listRecords(resource, user).map((record) => {
        const binding = resource === 'contracts'
          ? undefined
          : this.getFolioBindingMetadata(resource, record.id)
        return {
          keys: [
            `local:${record.id}`,
            ...(binding?.status === 'active' ? [`folio:${binding.folioRecordId}`] : []),
          ],
          label: this.masterDataPreferenceLabel(resource, record),
        }
      })
      return [resource, options]
    })) as Record<MasterDataResourceName, Array<{ keys: string[]; label: string }>>
  }

setUsersMasterDataPreferenceVisibility(
    userIds: string[],
    resource: MasterDataResourceName,
    keys: string[],
    visible: boolean,
    actor: PermissionAuditActor,
    eligibleAccounts?: AssignableUserAccount[],
    allowedPreferenceKeysByUser?: Record<string, string[]>,
  ): string[] {
    if (!masterDataPreferenceResources.includes(resource)) {
      throw new HttpError(400, '不支持的资料类型')
    }

    const normalizedUserIds = [...new Set(userIds.map((userId) => userId.trim()).filter(Boolean))]
    const normalizedKeys = [...new Set(keys.map((key) => key.trim()).filter(Boolean))]
    if (normalizedUserIds.length === 0 || normalizedUserIds.length > 100) {
      throw new HttpError(400, '请选择 1 至 100 个用户')
    }
    if (normalizedKeys.length === 0 || normalizedKeys.length > 500) {
      throw new HttpError(400, '请选择 1 至 500 个资料项')
    }

    const normalizedActor = this.normalizedPermissionActor(actor)
    this.db.exec('begin immediate')
    try {
      const assignableUserIds = new Set(this.listAssignableUsers(eligibleAccounts).map((user) => user.id))
      normalizedUserIds.forEach((userId) => {
        if (!assignableUserIds.has(userId)) {
          throw new HttpError(400, '只能修改当前已开通 FormDesk 的普通用户')
        }
        const allowedKeys = new Set(
          allowedPreferenceKeysByUser?.[userId] ??
          this.listUserMasterDataPreferenceOptions(userId)[resource].flatMap((option) => option.keys),
        )
        if (normalizedKeys.some((key) => !allowedKeys.has(key))) {
          throw new HttpError(403, '所选资料不在某个目标用户的可用范围内')
        }
      })
      const insertHidden = this.db.prepare(
        `insert into user_master_data_preferences(user_id, resource_type, record_key, created_at, updated_at)
         values(?, ?, ?, ?, ?)
         on conflict(user_id, resource_type, record_key) do update set updated_at = excluded.updated_at`,
      )
      const deleteHidden = this.db.prepare(
        `delete from user_master_data_preferences
         where user_id = ? and resource_type = ? and record_key = ?`,
      )
      const insertAudit = this.db.prepare(
        `insert into master_data_preference_audit_logs(
           id, actor_auth_user_id, actor_username, actor_display_name,
           target_user_id, target_auth_user_id, resource_type, preference_keys, visible,
           old_hidden_keys, new_hidden_keys, created_at
         ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      normalizedUserIds.forEach((userId) => {
        const target = this.db.prepare('select auth_user_id as authUserId from users where id = ?')
          .get(userId) as { authUserId: string | null } | undefined
        const oldHiddenKeys = this.listUserMasterDataPreferenceHiddenKeys(userId)[resource]
        const timestamp = nowIso()
        normalizedKeys.forEach((key) => {
          if (visible) deleteHidden.run(userId, resource, key)
          else insertHidden.run(userId, resource, key, timestamp, timestamp)
        })
        const newHiddenKeys = this.listUserMasterDataPreferenceHiddenKeys(userId)[resource]
        insertAudit.run(
          createId('MDPA'),
          normalizedActor.actorAuthUserId,
          normalizedActor.actorUsername,
          normalizedActor.actorDisplayName,
          userId,
          target?.authUserId ?? '',
          resource,
          JSON.stringify(normalizedKeys),
          visible ? 1 : 0,
          JSON.stringify(oldHiddenKeys),
          JSON.stringify(newHiddenKeys),
          timestamp,
        )
      })
      this.db.exec('commit')
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }

    this.bumpDataVersion()
    return normalizedUserIds
  }

updateCustomerSettings(id: string, input: CustomerSettingsInput, user?: UserRecord): CustomerRecord {
    this.assertExistingRecordAccess('customers', id, user)
    if (typeof input.pickupServiceCompanyId !== 'string' || typeof input.deliveryServiceCompanyId !== 'string') {
      throw new HttpError(400, '客户自定义无效')
    }

    const pickupServiceCompanyId = this.normalizeServiceCompanyId(input.pickupServiceCompanyId)
    const deliveryServiceCompanyId = this.normalizeServiceCompanyId(input.deliveryServiceCompanyId)
    const visibleServiceCompanyIds = new Set(this.listRecords('serviceCompanies', user).map((company) => company.id))
    if ((pickupServiceCompanyId && !visibleServiceCompanyIds.has(pickupServiceCompanyId)) ||
      (deliveryServiceCompanyId && !visibleServiceCompanyIds.has(deliveryServiceCompanyId))) {
      throw new HttpError(403, '无权使用该制单主体')
    }

    this.db.prepare(
      `update customers
       set pickup_service_company_id = ?, delivery_service_company_id = ?
       where id = ?`,
    ).run(
      pickupServiceCompanyId,
      deliveryServiceCompanyId,
      id,
    )
    const updated = this.listCustomers().find((customer) => customer.id === id)
    if (!updated) throw new HttpError(404, '客户不存在')
    this.bumpDataVersion()
    return updated
  }

updateProductSettings(id: string, input: ProductSettingsInput, user?: UserRecord): ProductRecord {
    this.assertExistingRecordAccess('products', id, user)
    if (typeof input.aliasName !== 'string' || typeof input.unit !== 'string' || typeof input.requiresContract !== 'boolean') {
      throw new HttpError(400, '制单产品设置无效')
    }

    this.db.prepare(
      `update products
       set alias_name = ?, unit = ?, requires_contract = ?
       where id = ?`,
    ).run(input.aliasName.trim(), input.unit.trim(), input.requiresContract ? 1 : 0, id)

    const updated = this.listProducts().find((product) => product.id === id)
    if (!updated) {
      throw new HttpError(404, '产品不存在')
    }

    this.bumpDataVersion()
    return updated
  }

updateWarehouseSettings(id: string, input: WarehouseSettingsInput, user?: UserRecord): WarehouseRecord {
    this.assertExistingRecordAccess('warehouses', id, user)
    if (typeof input.customerId !== 'string') {
      throw new HttpError(400, '仓库自定义无效')
    }
    const customerId = validateName(input.customerId, '绑定客户不能为空')
    this.assertCustomerAccess(user, customerId)
    this.db.prepare('update warehouses set customer_id = ? where id = ?').run(customerId, id)
    const updated = this.listWarehouses().find((warehouse) => warehouse.id === id)
    if (!updated) throw new HttpError(404, '仓库不存在')
    this.bumpDataVersion()
    return updated
  }

assertFolioManagedResource(resource: MasterDataResourceName): asserts resource is FolioManagedMasterDataResource {
    if (resource === 'contracts') {
      throw new HttpError(400, '合同不属于共同资料')
    }
  }

normalizeFolioFieldRecords(value: Record<string, string>): Record<string, string> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new HttpError(400, 'Folio 字段绑定无效')
    }

    const entries = Object.entries(value).map(([field, recordId]) => {
      if (!field.trim() || typeof recordId !== 'string' || !recordId.trim()) {
        throw new HttpError(400, 'Folio 字段绑定无效')
      }
      return [field, recordId.trim()] as const
    })

    return Object.fromEntries(entries)
  }

pendingFolioSourceIds(resource: FolioManagedMasterDataResource): Set<string> {
    return new Set((this.db.prepare(
      `select source_id as sourceId
       from folio_source_bindings
       where resource_type = ? and status = 'pending'`,
    ).all(resource) as Array<{ sourceId: string }>).map((row) => row.sourceId))
  }

filterPendingFolioRecords(masterData: MasterDataSet): MasterDataSet {
    const withoutPending = <K extends FolioManagedMasterDataResource>(resource: K, records: MasterDataSet[K]) => {
      const pendingIds = this.pendingFolioSourceIds(resource)
      return records.filter((record) => !pendingIds.has(record.id)) as MasterDataSet[K]
    }

    return {
      ...masterData,
      customers: withoutPending('customers', masterData.customers),
      upstreamCompanies: withoutPending('upstreamCompanies', masterData.upstreamCompanies),
      serviceCompanies: withoutPending('serviceCompanies', masterData.serviceCompanies),
      products: withoutPending('products', masterData.products),
      warehouses: withoutPending('warehouses', masterData.warehouses),
    }
  }

filterArchivedFolioRecords(masterData: MasterDataSet): MasterDataSet {
    const archivedByResource = new Map<FolioManagedMasterDataResource, Set<string>>()
    const rows = this.db.prepare(
      `select resource_type as resource, source_id as sourceId
       from folio_source_availability
       where availability = 'archived'`,
    ).all() as Array<{ resource: FolioManagedMasterDataResource; sourceId: string }>
    for (const row of rows) {
      const ids = archivedByResource.get(row.resource) ?? new Set<string>()
      ids.add(row.sourceId)
      archivedByResource.set(row.resource, ids)
    }
    const withoutArchived = <K extends FolioManagedMasterDataResource>(resource: K, records: MasterDataSet[K]) => {
      const archivedIds = archivedByResource.get(resource) ?? new Set<string>()
      return records.filter((record) => !archivedIds.has(record.id)) as MasterDataSet[K]
    }

    return {
      ...masterData,
      customers: withoutArchived('customers', masterData.customers),
      upstreamCompanies: withoutArchived('upstreamCompanies', masterData.upstreamCompanies),
      serviceCompanies: withoutArchived('serviceCompanies', masterData.serviceCompanies),
      products: withoutArchived('products', masterData.products),
      warehouses: withoutArchived('warehouses', masterData.warehouses),
    }
  }

rawMasterDataRecord<K extends FolioManagedMasterDataResource>(
    resource: K,
    id: string,
  ): MasterDataSet[K][number] | null {
    const records: MasterDataSet[K] = resource === 'customers'
      ? this.listCustomers() as MasterDataSet[K]
      : resource === 'upstreamCompanies'
        ? this.listUpstreamCompanies() as MasterDataSet[K]
        : resource === 'serviceCompanies'
          ? this.listServiceCompanies() as MasterDataSet[K]
          : resource === 'products'
            ? this.listProducts() as MasterDataSet[K]
            : this.listWarehouses() as MasterDataSet[K]

    return records.find((record) => record.id === id) ?? null
  }

getFolioSourceRecord<K extends FolioManagedMasterDataResource>(
    resource: K,
    sourceId: string,
  ): MasterDataSet[K][number] | null {
    return this.rawMasterDataRecord(resource, sourceId)
  }

provisionFolioRecord<K extends FolioManagedMasterDataResource>(
    resource: K,
    folioRecordId: string,
    payload: CreateRecordInputMap[K],
    fieldRecords: Record<string, string>,
    user?: UserRecord,
  ): { record: MasterDataSet[K][number]; created: boolean } {
    this.assertFolioManagedResource(resource)
    const normalizedFolioRecordId = validateName(folioRecordId, 'Folio 资料 ID 不能为空')
    const normalizedFieldRecords = this.normalizeFolioFieldRecords(fieldRecords)
    const existing = this.db.prepare(
      `select source_id as sourceId, creator_user_id as creatorUserId,
              field_records_json as fieldRecords, status
       from folio_source_bindings
       where resource_type = ? and folio_record_id = ?`,
    ).get(resource, normalizedFolioRecordId) as {
      sourceId: string
      creatorUserId: string
      fieldRecords: string
      status: 'pending' | 'active'
    } | undefined

    if (existing) {
      if (existing.status === 'pending' && existing.creatorUserId && user && existing.creatorUserId !== user.id) {
        throw new HttpError(403, '该 Folio 资料正在由其他用户接入')
      }
      let existingFieldRecords: Record<string, string>
      try {
        existingFieldRecords = this.normalizeFolioFieldRecords(JSON.parse(existing.fieldRecords) as Record<string, string>)
      } catch {
        throw new HttpError(409, 'Folio 资料绑定不完整，请重新绑定')
      }
      if (!sameFolioFieldRecords(existingFieldRecords, normalizedFieldRecords)) {
        throw new HttpError(409, 'Folio 资料已选择不同字段绑定，请刷新后重试')
      }
      const record = this.rawMasterDataRecord(resource, existing.sourceId)
      if (!record) {
        throw new HttpError(409, 'Folio 资料绑定不完整，请重新绑定')
      }
      if (existing.status === 'active' && user && !this.listRecords(resource, user).some((item) => item.id === existing.sourceId)) {
        throw new HttpError(403, '无权使用该 Folio 资料')
      }
      return { record, created: false }
    }

    const id = createId(tableForResource(resource).replace('_', '-'))
    const timestamp = nowIso()
    this.db.exec('begin immediate')
    try {
      if (resource === 'customers') {
        const body = payload as CreateRecordInputMap['customers']
        const customerName = validateName(body.name, '客户名称不能为空')
        this.assertCustomerNameAvailable(customerName)
        this.db.prepare(
          `insert into customers(
             id, name, short_name, created_by_user_id,
             pickup_service_company_id, delivery_service_company_id
           ) values(?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          customerName,
          body.shortName?.trim() ?? '',
          user?.id ?? '',
          this.normalizeServiceCompanyId(body.pickupServiceCompanyId),
          this.normalizeServiceCompanyId(body.deliveryServiceCompanyId),
        )
      } else if (resource === 'upstreamCompanies') {
        const body = payload as CreateRecordInputMap['upstreamCompanies']
        this.db.prepare('insert into upstream_companies(id, name, short_name) values(?, ?, ?)').run(
          id,
          validateName(body.name, '上游公司不能为空'),
          body.shortName?.trim() ?? '',
        )
      } else if (resource === 'serviceCompanies') {
        const body = payload as CreateRecordInputMap['serviceCompanies']
        this.db.prepare('insert into service_companies(id, name, short_name) values(?, ?, ?)').run(
          id,
          validateName(body.name, '我方抬头不能为空'),
          body.shortName?.trim() ?? '',
        )
      } else if (resource === 'products') {
        insertProduct(this.db, id, payload as CreateRecordInputMap['products'])
      } else {
        const body = payload as CreateRecordInputMap['warehouses']
        const customerId = validateName(body.customerId, '绑定客户不能为空')
        this.assertCustomerAccess(user, customerId)
        const destinationName = validateName(body.destinationName, '目的地仓库不能为空')
        this.db.prepare(
          `insert into warehouses(
             id, customer_id, destination_name, warehouse_name,
             receiver_name, receiver_phone, receiver_address
           ) values(?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          customerId,
          destinationName,
          body.warehouseName?.trim() || destinationName,
          body.receiverName?.trim() ?? '',
          body.receiverPhone?.trim() ?? '',
          body.receiverAddress?.trim() ?? '',
        )
      }
      this.db.prepare(
        `insert into folio_source_bindings(
           resource_type, source_id, folio_record_id, creator_user_id, field_records_json,
           status, created_at, activated_at, updated_at
         ) values(?, ?, ?, ?, ?, 'pending', ?, null, ?)`,
      ).run(resource, id, normalizedFolioRecordId, user?.id ?? '', JSON.stringify(normalizedFieldRecords), timestamp, timestamp)
      this.db.prepare(
        `insert into folio_source_binding_audit_logs(
           id, resource_type, source_id, folio_record_id, actor_user_id,
           action_type, field_records_json, created_at
         ) values(?, ?, ?, ?, ?, 'provisioned', ?, ?)`,
      ).run(createId('FSBA'), resource, id, normalizedFolioRecordId, user?.id ?? '', JSON.stringify(normalizedFieldRecords), timestamp)
      this.db.exec('commit')
    } catch (error) {
      this.db.exec('rollback')
      if (error instanceof Error && error.message.includes('UNIQUE')) {
        throw new HttpError(409, '同名资料已存在，Folio 身份待核对')
      }
      throw error
    }

    const record = this.rawMasterDataRecord(resource, id)
    if (!record) {
      throw new HttpError(500, '共同资料绑定创建失败')
    }
    this.bumpDataVersion()
    return { record, created: true }
  }

findFolioBindingSource(resource: FolioManagedMasterDataResource, folioRecordId: string): string | undefined {
    const normalizedFolioRecordId = validateName(folioRecordId, 'Folio 资料 ID 不能为空')
    const row = this.db.prepare(
      `select source_id as sourceId
       from folio_source_bindings
       where resource_type = ? and folio_record_id = ?`,
    ).get(resource, normalizedFolioRecordId) as { sourceId: string } | undefined
    return row?.sourceId
  }

getFolioBindings(resource: FolioManagedMasterDataResource, sourceId: string): Record<string, string> | undefined {
    const row = this.db.prepare(
      `select field_records_json as fieldRecords
       from folio_source_bindings
       where resource_type = ? and source_id = ? and status = 'active'`,
    ).get(resource, sourceId) as { fieldRecords: string } | undefined
    if (!row) return undefined

    try {
      return this.normalizeFolioFieldRecords(JSON.parse(row.fieldRecords) as Record<string, string>)
    } catch {
      return undefined
    }
  }

getFolioBindingMetadata(resource: FolioManagedMasterDataResource, sourceId: string): { status: 'pending' | 'active'; folioRecordId: string; fieldRecords: Record<string, string> } | undefined {
    const row = this.db.prepare(
      `select status, folio_record_id as folioRecordId, field_records_json as fieldRecords
       from folio_source_bindings where resource_type = ? and source_id = ?`,
    ).get(resource, sourceId) as { status: 'pending' | 'active'; folioRecordId: string; fieldRecords: string } | undefined
    if (!row) return undefined
    return { status: row.status, folioRecordId: row.folioRecordId, fieldRecords: this.normalizeFolioFieldRecords(JSON.parse(row.fieldRecords) as Record<string, string>) }
}

activateFolioRecord(resource: FolioManagedMasterDataResource, sourceId: string, actor?: UserRecord): void {
    const timestamp = nowIso()
    const existing = this.db.prepare(
      `select status
       from folio_source_bindings
       where resource_type = ? and source_id = ?`,
    ).get(resource, sourceId) as { status: 'pending' | 'active' } | undefined
    if (!existing) {
      throw new HttpError(404, 'Folio 资料绑定不存在')
    }
    if (existing.status === 'active') {
      return
    }
    this.db.exec('begin immediate')
    try {
      const result = this.db.prepare(
        `update folio_source_bindings
         set status = 'active', activated_at = coalesce(activated_at, ?), updated_at = ?
         where resource_type = ? and source_id = ? and status = 'pending'`,
      ).run(timestamp, timestamp, resource, sourceId)
      if (Number(result.changes) === 0) {
        throw new HttpError(404, 'Folio 资料绑定不存在')
      }

      const binding = this.db.prepare(
        `select folio_record_id as folioRecordId, field_records_json as fieldRecords,
                creator_user_id as creatorUserId
         from folio_source_bindings where resource_type = ? and source_id = ?`,
      ).get(resource, sourceId) as { folioRecordId: string; fieldRecords: string; creatorUserId: string }
      if (resource === 'customers' && binding.creatorUserId) {
        this.db.prepare(
          `insert or ignore into user_customer_permissions(user_id, customer_id)
           values(?, ?)`,
        ).run(binding.creatorUserId, sourceId)
      }
      this.db.prepare(
        `insert into folio_source_binding_audit_logs(
           id, resource_type, source_id, folio_record_id, actor_user_id,
           action_type, field_records_json, created_at
         ) values(?, ?, ?, ?, ?, 'activated', ?, ?)`,
      ).run(createId('FSBA'), resource, sourceId, binding.folioRecordId, actor?.id ?? binding.creatorUserId, binding.fieldRecords, timestamp)
      this.db.exec('commit')
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }
    this.bumpDataVersion()
  }

setFolioAvailability(
    resource: FolioManagedMasterDataResource,
    sourceId: string,
    availability: FolioAvailability,
    fieldRecords: Record<string, string>,
  ): void {
    if (availability !== 'active' && availability !== 'archived') {
      throw new HttpError(400, 'Folio 资料状态无效')
    }
    if (!this.rawMasterDataRecord(resource, sourceId)) {
      throw new HttpError(404, 'Folio 来源资料不存在')
    }
    const normalizedFieldRecords = this.normalizeFolioFieldRecords(fieldRecords)
    if (Object.keys(normalizedFieldRecords).length === 0) {
      throw new HttpError(400, 'Folio 来源身份未验证')
    }
    this.db.prepare(
      `insert into folio_source_availability(
         resource_type, source_id, availability, field_records_json, updated_at
       ) values(?, ?, ?, ?, ?)
       on conflict(resource_type, source_id) do update set
         availability = excluded.availability,
         field_records_json = excluded.field_records_json,
         updated_at = excluded.updated_at`,
    ).run(resource, sourceId, availability, JSON.stringify(normalizedFieldRecords), nowIso())
    this.bumpDataVersion()
  }

listServiceCompanies(): ServiceCompanyRecord[] {
    return this.db
      .prepare('select id, name, short_name as shortName from service_companies order by name asc')
      .all() as unknown as ServiceCompanyRecord[]
  }

listUpstreamCompanies(): UpstreamCompanyRecord[] {
    return this.db
      .prepare('select id, name, short_name as shortName from upstream_companies order by name asc')
      .all() as unknown as UpstreamCompanyRecord[]
  }

listProducts(): ProductRecord[] {
    const rows = this.db
      .prepare(
        `select
           id,
           official_name as officialName,
           alias_name as aliasName,
           specification,
           unit,
           requires_contract as requiresContract
         from products
         order by official_name asc, alias_name asc`,
      )
      .all() as Array<Omit<ProductRecord, 'requiresContract'> & { requiresContract: number }>

    return rows.map((row) => ({
      ...row,
      requiresContract: Boolean(row.requiresContract),
    }))
  }

listContracts(): ContractRecord[] {
    return this.db
      .prepare(
         `select
           id,
           customer_id as customerId,
           contract_number as contractNumber,
           contract_type as contractType,
           added_date as addedDate,
           description
         from contracts
         order by added_date desc, contract_number asc`,
      )
      .all() as unknown as ContractRecord[]
  }

listWarehouses(): WarehouseRecord[] {
    return this.db
      .prepare(
        `select
           id,
           customer_id as customerId,
           destination_name as destinationName,
           warehouse_name as warehouseName,
           receiver_name as receiverName,
           receiver_phone as receiverPhone,
           receiver_address as receiverAddress
         from warehouses
         order by destination_name asc, warehouse_name asc`,
      )
      .all() as unknown as WarehouseRecord[]
  }

mapSigningPreset(row: {
    id: string
    kind: string
    name: string
    imageData: string
    userId: string
    serviceCompanyId: string
    documentSides: string
    defaultLayers: string
    isDefault: number
  }): SigningPresetRecord {
    const defaultLayers = this.parseSigningPresetDefaultLayers(row.defaultLayers)

    return {
      id: row.id,
      kind: validateSigningPresetKind(row.kind),
      name: row.name,
      imageData: row.imageData,
      userId: row.userId,
      serviceCompanyId: row.serviceCompanyId,
      documentSides: this.parseSigningDocumentSides(row.documentSides),
      isDefault: Boolean(row.isDefault),
      ...(defaultLayers ? { defaultLayers } : {}),
    }
  }

listSigningPresets(user?: UserRecord): SigningPresetRecord[] {
    const isScopedUser = Boolean(user)
    const query = `select
             id,
             kind,
             name,
             image_data as imageData,
             user_id as userId,
             service_company_id as serviceCompanyId,
             document_sides as documentSides,
             default_layers as defaultLayers,
             is_default as isDefault
           from signing_presets
           ${isScopedUser ? "where kind <> 'signature' or user_id = ?" : ''}
           order by kind asc, user_id asc, is_default desc, service_company_id desc, name asc`

    return (
      this.db
        .prepare(query)
        .all(...(isScopedUser ? [user?.id ?? ''] : [])) as Array<{
        id: string
        kind: string
        name: string
        imageData: string
        userId: string
        serviceCompanyId: string
        documentSides: string
        defaultLayers: string
        isDefault: number
      }>
    )
      .map((row) => this.mapSigningPreset(row))
      .filter((preset) =>
        preset.kind !== 'stamp' ||
        !preset.serviceCompanyId ||
        !user ||
        this.canUserSeeMasterDataRecord('serviceCompanies', preset.serviceCompanyId, user),
      )
  }

getSigningPreset(id: string): SigningPresetRecord | null {
    const row = this.db
      .prepare(
        `select
           id,
           kind,
           name,
           image_data as imageData,
           user_id as userId,
           service_company_id as serviceCompanyId,
           document_sides as documentSides,
           default_layers as defaultLayers,
           is_default as isDefault
         from signing_presets
         where id = ?`,
      )
      .get(id) as
      | {
          id: string
          kind: string
          name: string
          imageData: string
          userId: string
          serviceCompanyId: string
          documentSides: string
          defaultLayers: string
          isDefault: number
        }
      | undefined

    return row ? this.mapSigningPreset(row) : null
  }

normalizeSigningServiceCompanyId(value: string | undefined): string {
    const serviceCompanyId = value?.trim() ?? ''

    if (!serviceCompanyId) {
      return ''
    }

    const existing = this.db.prepare('select id from service_companies where id = ?').get(serviceCompanyId)

    if (!existing) {
      throw new HttpError(400, '关联抬头不存在')
    }

    return serviceCompanyId
  }

assertServiceCompanyStampAvailable(serviceCompanyId: string, excludedPresetId = '') {
    if (!serviceCompanyId) {
      return
    }

    const existing = this.db.prepare(
      `select id
       from signing_presets
       where kind = 'stamp' and service_company_id = ? and id <> ?
       limit 1`,
    ).get(serviceCompanyId, excludedPresetId)

    if (existing) {
      throw new HttpError(409, '该主体已绑定用章，请在主体编辑中维护')
    }
  }

isAdminUserRecord(user?: UserRecord): boolean {
    return !user || user.role === 'admin'
  }

normalizeSigningPresetUserId(
    kind: SigningPresetKind,
    value: string | undefined,
    user?: UserRecord,
  ): string {
    if (kind !== 'signature') {
      return ''
    }

    if (user) {
      return user.id
    }

    const userId = value?.trim() ?? ''

    if (!userId) {
      return ''
    }

    if (!this.getUserById(userId)) {
      throw new HttpError(400, '关联用户不存在')
    }

    return userId
  }

assertSigningPresetMutationAccess(
    existing: SigningPresetRecord | null,
    kind: SigningPresetKind,
    user?: UserRecord,
  ) {
    if (!user) {
      return
    }

    if (kind !== 'signature') {
      if (user.role !== 'admin') {
        throw new HttpError(403, '仅管理员可管理公共签章')
      }
      return
    }

    if (existing && existing.userId !== user.id) {
      throw new HttpError(403, '无权调整其他用户的签名')
    }
  }

normalizeServiceCompanyId(value: string | undefined): string {
    return this.normalizeSigningServiceCompanyId(value)
  }

normalizeGeometryNumber(value: unknown, fallback: number): number {
    const numericValue = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''))
    return Number.isFinite(numericValue) ? Math.round(numericValue) : fallback
  }

normalizeSigningPresetDefaultLayers(value: SigningPresetInput['defaultLayers']): string {
    if (!value) {
      return ''
    }

    const normalizeSide = (side: keyof SigningPresetDefaultLayers) => ({
      x: this.normalizeGeometryNumber(value[side]?.x, 0),
      y: this.normalizeGeometryNumber(value[side]?.y, 0),
      width: Math.max(1, this.normalizeGeometryNumber(value[side]?.width, 1)),
      height: Math.max(1, this.normalizeGeometryNumber(value[side]?.height, 1)),
      rotation: this.normalizeGeometryNumber(value[side]?.rotation, 0),
    })

    return JSON.stringify({
      pickup: normalizeSide('pickup'),
      delivery: normalizeSide('delivery'),
    })
  }

normalizeSigningDocumentSides(value: SigningPresetInput['documentSides']): SigningDocumentSide[] {
    if (value === undefined) {
      return ['pickup', 'delivery']
    }

    if (!Array.isArray(value) || value.some((side) => side !== 'pickup' && side !== 'delivery')) {
      throw new HttpError(400, '用章单据范围不正确')
    }

    return (['pickup', 'delivery'] as SigningDocumentSide[]).filter((side) => value.includes(side))
  }

upsertServiceCompanyStamp(
    serviceCompanyId: string,
    companyName: string,
    input: ServiceCompanyStampInput | undefined,
  ) {
    if (!input) {
      return
    }

    const name = validateName(input.name || `${companyName}业务章`, '用章名称不能为空')
    const imageData = validateName(input.imageData, '请上传主体用章图片')
    const documentSides = this.normalizeSigningDocumentSides(input.documentSides)
    const existing = this.db.prepare(
      `select id
       from signing_presets
       where kind = 'stamp' and service_company_id = ?
       order by is_default desc, name asc
       limit 1`,
    ).get(serviceCompanyId) as { id: string } | undefined
    const timestamp = nowIso()

    if (existing) {
      this.db.prepare(
        `update signing_presets
         set name = ?, image_data = ?, document_sides = ?, updated_at = ?
         where id = ?`,
      ).run(name, imageData, JSON.stringify(documentSides), timestamp, existing.id)
      return
    }

    this.db.prepare(
      `insert into signing_presets(
         id, kind, name, image_data, user_id, service_company_id,
         document_sides, default_layers, is_default, created_at, updated_at
       ) values(?, 'stamp', ?, ?, '', ?, ?, '', 0, ?, ?)`,
    ).run(
      createId('signing-preset'),
      name,
      imageData,
      serviceCompanyId,
      JSON.stringify(documentSides),
      timestamp,
      timestamp,
    )
  }

parseSigningDocumentSides(value: string): SigningDocumentSide[] {
    try {
      return this.normalizeSigningDocumentSides(JSON.parse(value) as SigningPresetInput['documentSides'])
    } catch {
      return ['pickup', 'delivery']
    }
  }

parseSigningPresetDefaultLayers(value: string): SigningPresetDefaultLayers | undefined {
    if (!value.trim()) {
      return undefined
    }

    try {
      const parsed = JSON.parse(value) as Partial<SigningPresetDefaultLayers>
      const serialized = this.normalizeSigningPresetDefaultLayers(parsed as SigningPresetInput['defaultLayers'])
      return serialized ? JSON.parse(serialized) as SigningPresetDefaultLayers : undefined
    } catch {
      return undefined
    }
  }

ensureDefaultSigningPreset(kind: SigningPresetKind, userId: string) {
    const current = this.db
      .prepare('select id from signing_presets where kind = ? and user_id = ? and is_default = 1 limit 1')
      .get(kind, userId) as { id: string } | undefined

    if (current) {
      return
    }

    const nextDefault = this.db
      .prepare('select id from signing_presets where kind = ? and user_id = ? order by name asc limit 1')
      .get(kind, userId) as { id: string } | undefined

    if (nextDefault) {
      this.db.prepare('update signing_presets set is_default = 1, updated_at = ? where id = ?').run(
        nowIso(),
        nextDefault.id,
      )
    }
  }

syncUserSignaturePreset(user: Pick<UserRecord, 'id' | 'username' | 'name' | 'signatureImage'>) {
    const imageData = user.signatureImage?.trim() ?? ''

    if (!imageData) {
      return
    }

    const existing = this.db
      .prepare(
        `select id
         from signing_presets
         where kind = 'signature' and user_id = ?
         order by is_default desc, name asc
         limit 1`,
      )
      .get(user.id) as { id: string } | undefined
    const timestamp = nowIso()

    if (existing) {
      this.db.prepare(
        `update signing_presets
         set image_data = ?,
             updated_at = ?
         where id = ?`,
      ).run(imageData, timestamp, existing.id)
      this.ensureDefaultSigningPreset('signature', user.id)
      return
    }

    this.db.prepare(
      `insert into signing_presets(
         id,
         kind,
         name,
         image_data,
         user_id,
         service_company_id,
         default_layers,
         is_default,
         created_at,
         updated_at
       ) values(?, 'signature', ?, ?, ?, '', '', 1, ?, ?)`,
    ).run(
      createId('signing-preset'),
      `${user.name || user.username}签名`,
      imageData,
      user.id,
      timestamp,
      timestamp,
    )
    this.ensureDefaultSigningPreset('signature', user.id)
  }

projectFolioRecord<K extends MasterDataResourceName>(
    resource: K,
    id: string,
    expected: Record<string, unknown>,
    fields: Record<string, unknown>,
    fieldRecords: Record<string, string>,
  ): MasterDataSet[K][number] {
    this.db.exec('begin immediate')
    try {
      const current = this.listRecords(resource).find((record) => record.id === id)
      if (!current) throw new HttpError(404, 'Folio 来源记录不存在')
      const values = current as unknown as Record<string, unknown>
      if (Object.keys(fields).some((field) => values[field] !== expected[field])) throw new HttpError(409, '来源资料已变化，请重新核对')
      let updated: MasterDataSet[K][number]
      if (resource === 'serviceCompanies') {
        const next = { ...current, ...fields } as ServiceCompanyRecord
        this.db.prepare('update service_companies set name = ?, short_name = ? where id = ?').run(
          validateName(next.name, '我方抬头不能为空'), next.shortName?.trim() ?? '', id,
        )
        updated = this.listRecords(resource).find((record) => record.id === id)!
      } else {
        const updateFields = resource === 'warehouses' && Object.hasOwn(fields, 'warehouseName')
          ? { ...fields, destinationName: fields.warehouseName }
          : fields
        updated = this.updateRecord(resource, id, { ...current, ...updateFields } as never)
      }
      this.db.prepare(`insert into folio_projection_audit_logs
        (id, service_identity, source_collection, source_id, field_records_json, created_at)
        values (?, ?, ?, ?, ?, ?)`).run(
        randomUUID(), 'folio:service', resource, id, JSON.stringify(fieldRecords), new Date().toISOString(),
      )
      this.db.exec('commit')
      if (resource === 'serviceCompanies') this.bumpDataVersion()
      return updated
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }
  }

close(): void {
      this.db.close()
    }

checkHealth(): void {
      this.db.prepare('select 1').get()
    }

getDataVersion(): number {
      return this.dataVersion
    }

authenticateUser(username: string, password: string): UserRecord | null {
      const normalizedUsername = username.trim()

      if (normalizedUsername.toLowerCase() === 'admin') {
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
             password_hash as passwordHash,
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
            passwordHash: string
            createdAt: string
            updatedAt: string
          }
        | undefined

      if (!row || !verifyPassword(password, row.passwordHash)) {
        return null
      }

      return mapUser(row, this.listCustomerIdsForUser(row.id), this.listFavoriteProductIdsForUser(row.id))
    }

createSession(userId: string): string {
      const user = this.getUserById(userId)

      if (!user) {
        throw new HttpError(404, '账号不存在')
      }

      const token = randomBytes(32).toString('base64url')
      const createdAt = nowIso()
      const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString()

      this.db.prepare(
        `update user_sessions
         set revoked_at = ?
         where user_id = ?
           and revoked_at is null
           and expires_at > ?`,
      ).run(createdAt, userId, createdAt)

      this.db.prepare(
        `insert into user_sessions(id, user_id, session_token_hash, created_at, expires_at)
         values(?, ?, ?, ?, ?)`,
      ).run(createId('session'), userId, hashToken(token), createdAt, expiresAt)

      return token
    }

revokeSession(token: string): void {
      this.db.prepare('update user_sessions set revoked_at = ? where session_token_hash = ?').run(
        nowIso(),
        hashToken(token),
      )
    }

getUserBySessionToken(token: string): UserRecord | null {
      if (!token) {
        return null
      }

      const row = this.db
        .prepare(
          `select
             users.id,
             users.username,
             users.role,
             users.name,
             users.phone,
             users.signature_image as signatureImage,
             users.created_at as createdAt,
             users.updated_at as updatedAt
           from user_sessions
           join users on users.id = user_sessions.user_id
           where user_sessions.session_token_hash = ?
             and user_sessions.revoked_at is null
             and user_sessions.expires_at > ?
             and users.role in ('admin', 'user')`,
        )
        .get(hashToken(token), nowIso()) as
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

listUsers(): UserRecord[] {
      return (
        this.db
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
             where role in ('admin', 'user')
             order by username asc`,
          )
          .all() as Array<{
          id: string
          username: string
          role: string
          name: string
          phone: string
          signatureImage: string
          createdAt: string
          updatedAt: string
        }>
      ).map((row) => mapUser(row, this.listCustomerIdsForUser(row.id), this.listFavoriteProductIdsForUser(row.id)))
    }

createUser(input: CreateUserInput): UserRecord {
      const username = validateUsername(input.username)
      const role = validateUserRole(input.role)
      const name = validateName(input.name, '姓名不能为空')
      const id = createId('user')
      const createdAt = nowIso()
      const initialPasswordHash = hashPassword(this.initialPasswordForUsername(username))

      try {
        this.db.prepare(
          `insert into users(
             id,
             username,
             role,
             name,
             phone,
             signature_image,
             password_hash,
             initial_password_hash,
             created_at,
             updated_at
           ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          username,
          role,
          name,
          input.phone?.trim() ?? '',
          input.signatureImage?.trim() ?? '',
          initialPasswordHash,
          initialPasswordHash,
          createdAt,
          createdAt,
        )
      } catch (error) {
        if (error instanceof Error && error.message.includes('UNIQUE')) {
          throw new HttpError(409, '用户名已存在')
        }
        throw error
      }

      const user = this.getUserById(id)

      if (!user) {
        throw new HttpError(500, '账号创建失败')
      }

      this.replaceUserCustomerPermissions(user.id, input.customerIds)

      const savedUser = this.getUserById(id) ?? user
      this.syncUserSignaturePreset(savedUser)
      this.bumpDataVersion()

      return savedUser
    }

updateUser(id: string, input: UpdateUserInput): UserRecord {
      const username = validateUsername(input.username)
      const role = validateUserRole(input.role)
      const name = validateName(input.name, '姓名不能为空')

      const existing = this.getUserById(id)

      if (!existing) {
        throw new HttpError(404, '账号不存在')
      }

      const passwordState = this.getUserPasswordState(id)
      const nextInitialPasswordHash = hashPassword(this.initialPasswordForUsername(username))
      const currentPasswordUsesInitialPassword = passwordState
        ? Boolean(
            (passwordState.initialPasswordHash && passwordState.passwordHash === passwordState.initialPasswordHash) ||
            usesLegacyWeakInitialPassword(passwordState.passwordHash, [existing.username]),
          )
        : false
      const signatureImage =
        input.signatureImage === undefined ? existing.signatureImage ?? '' : input.signatureImage.trim()
      const updatedAt = nowIso()

      try {
        if (currentPasswordUsesInitialPassword) {
          this.db.prepare(
            `update users
             set username = ?,
                 role = ?,
                 name = ?,
                 phone = ?,
                 signature_image = ?,
                 password_hash = ?,
                 initial_password_hash = ?,
                 updated_at = ?
             where id = ?`,
          ).run(
            username,
            role,
            name,
            input.phone?.trim() ?? '',
            signatureImage,
            nextInitialPasswordHash,
            nextInitialPasswordHash,
            updatedAt,
            id,
          )
        } else {
          this.db.prepare(
            `update users
             set username = ?,
                 role = ?,
                 name = ?,
                 phone = ?,
                 signature_image = ?,
                 initial_password_hash = ?,
                 updated_at = ?
             where id = ?`,
          ).run(
            username,
            role,
            name,
            input.phone?.trim() ?? '',
            signatureImage,
            nextInitialPasswordHash,
            updatedAt,
            id,
          )
        }
      } catch (error) {
        if (error instanceof Error && error.message.includes('UNIQUE')) {
          throw new HttpError(409, '用户名已存在')
        }
        throw error
      }

      this.replaceUserCustomerPermissions(id, input.customerIds)

      const user = this.getUserById(id)

      if (!user) {
        throw new HttpError(404, '账号不存在')
      }

      this.syncUserSignaturePreset(user)
      this.bumpDataVersion()

      return user
    }

setUserPassword(id: string, password: string): UserRecord {
      const user = this.getUserById(id)

      if (!user) {
        throw new HttpError(404, '账号不存在')
      }

      const nextPassword = validateName(password, '密码不能为空')

      this.db.prepare('update users set password_hash = ?, updated_at = ? where id = ?').run(
        hashPassword(nextPassword),
        nowIso(),
        id,
      )

      const updatedUser = this.getUserById(id)

      if (!updatedUser) {
        throw new HttpError(404, '账号不存在')
      }

      this.bumpDataVersion()

      return updatedUser
    }

resetUserToInitialPassword(id: string): UserRecord {
      const user = this.getUserById(id)

      if (!user) {
        throw new HttpError(404, '账号不存在')
      }

      const initialPasswordHash = hashPassword(this.initialPasswordForUsername(user.username))

      this.db.prepare(
        `update users
         set password_hash = ?,
             initial_password_hash = ?,
             updated_at = ?
         where id = ?`,
      ).run(initialPasswordHash, initialPasswordHash, nowIso(), id)

      const updatedUser = this.getUserById(id)

      if (!updatedUser) {
        throw new HttpError(404, '账号不存在')
      }

      this.bumpDataVersion()

      return updatedUser
    }

listMasterData(user?: UserRecord): MasterDataSet {
      return this.filterMasterDataForUser(this.filterArchivedFolioRecords(this.filterPendingFolioRecords({
        customers: this.listCustomers(),
        upstreamCompanies: this.listUpstreamCompanies(),
        serviceCompanies: this.listServiceCompanies(),
        products: this.listProducts(),
        contracts: this.listContracts(),
        warehouses: this.listWarehouses(),
      })), user)
    }

listRecords<K extends MasterDataResourceName>(resource: K, user?: UserRecord): MasterDataSet[K] {
      const masterData = this.listMasterData(user)

      switch (resource) {
        case 'customers':
          return masterData.customers as MasterDataSet[typeof resource]
        case 'upstreamCompanies':
          return masterData.upstreamCompanies as MasterDataSet[typeof resource]
        case 'serviceCompanies':
          return masterData.serviceCompanies as MasterDataSet[typeof resource]
        case 'products':
          return masterData.products as MasterDataSet[typeof resource]
        case 'contracts':
          return masterData.contracts as MasterDataSet[typeof resource]
        case 'warehouses':
          return masterData.warehouses as MasterDataSet[typeof resource]
      }
    }

createRecord<K extends MasterDataResourceName>(
    resource: K,
    payload: CreateRecordInputMap[K],
    user?: UserRecord,
  ): MasterDataSet[K][number] {
      assertResource(resource)
      const id = createId(tableForResource(resource).replace('_', '-'))

      if (resource === 'customers') {
        const body = payload as CreateRecordInputMap['customers']
        const customerName = validateName(body.name, '客户名称不能为空')
        this.assertCustomerNameAvailable(customerName)
        const pickupServiceCompanyId = this.normalizeServiceCompanyId(body.pickupServiceCompanyId)
        const deliveryServiceCompanyId = this.normalizeServiceCompanyId(body.deliveryServiceCompanyId)
        try {
          this.db.prepare(
            `insert into customers(
               id,
               name,
               short_name,
               created_by_user_id,
               pickup_service_company_id,
               delivery_service_company_id
             ) values(?, ?, ?, ?, ?, ?)`,
          ).run(
            id,
            customerName,
            body.shortName?.trim() ?? '',
            '',
            pickupServiceCompanyId,
            deliveryServiceCompanyId,
          )
        } catch (error) {
          if (error instanceof Error && error.message.includes('UNIQUE')) {
            throw new HttpError(409, this.duplicateCustomerMessage())
          }
          throw error
        }
        if (this.customerFilterForUser(user) && user) {
          this.db.prepare(
            `insert or ignore into user_customer_permissions(user_id, customer_id)
             values(?, ?)`,
          ).run(user.id, id)
        }
      } else if (resource === 'upstreamCompanies') {
        const body = payload as CreateRecordInputMap['upstreamCompanies']
        this.db.prepare('insert into upstream_companies(id, name, short_name) values(?, ?, ?)').run(
          id,
          validateName(body.name, '上游公司不能为空'),
          body.shortName?.trim() ?? '',
        )
      } else if (resource === 'serviceCompanies') {
        const body = payload as CreateRecordInputMap['serviceCompanies']
        const companyName = validateName(body.name, '我方抬头不能为空')
        this.db.exec('begin immediate')
        try {
          this.db.prepare('insert into service_companies(id, name, short_name) values(?, ?, ?)').run(
            id,
            companyName,
            body.shortName?.trim() ?? '',
          )
          this.upsertServiceCompanyStamp(id, companyName, body.stamp)
          this.db.exec('commit')
        } catch (error) {
          this.db.exec('rollback')
          throw error
        }
      } else if (resource === 'products') {
        const body = payload as CreateRecordInputMap['products']
        insertProduct(this.db, id, body)
      } else if (resource === 'contracts') {
        const body = payload as CreateRecordInputMap['contracts']
        const customerId = validateName(body.customerId, '绑定客户不能为空')
        this.assertCustomerAccess(user, customerId)
        this.db.prepare(
          `insert into contracts(id, customer_id, contract_number, contract_type, added_date, description)
           values(?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          customerId,
          validateName(body.contractNumber, '合同编号不能为空'),
          validateContractType(body.contractType),
          normalizeContractAddedDate(body.addedDate),
          body.description?.trim() ?? '',
        )
      } else if (resource === 'warehouses') {
        const body = payload as CreateRecordInputMap['warehouses']
        const destinationName = validateName(body.destinationName, '目的地仓库不能为空')
        const customerId = validateName(body.customerId, '绑定客户不能为空')
        this.assertCustomerAccess(user, customerId)
        this.db.prepare(
          `insert into warehouses(
             id,
             customer_id,
             destination_name,
             warehouse_name,
             receiver_name,
             receiver_phone,
             receiver_address
           ) values(?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          customerId,
          destinationName,
          body.warehouseName?.trim() || destinationName,
          body.receiverName?.trim() ?? '',
          body.receiverPhone?.trim() ?? '',
          body.receiverAddress?.trim() ?? '',
        )
      }

      const createdUser = resource === 'customers' && user ? this.getUserById(user.id) ?? user : user
      const created = this.listRecords(resource, createdUser).find((record) => record.id === id)

      if (!created) {
        throw new HttpError(500, '资料创建失败')
      }

      this.bumpDataVersion()

      return created
    }

updateRecord<K extends MasterDataResourceName>(
    resource: K,
    id: string,
    payload: UpdateRecordInputMap[K],
    user?: UserRecord,
  ): MasterDataSet[K][number] {
      assertResource(resource)
      this.assertExistingRecordAccess(resource, id, user)

      if (resource === 'customers') {
        const body = payload as UpdateRecordInputMap['customers']
        const customerName = validateName(body.name, '客户名称不能为空')
        this.assertCustomerNameAvailable(customerName, id)
        const pickupServiceCompanyId = this.normalizeServiceCompanyId(body.pickupServiceCompanyId)
        const deliveryServiceCompanyId = this.normalizeServiceCompanyId(body.deliveryServiceCompanyId)
        try {
          this.db.prepare(
            `update customers
             set name = ?,
                 short_name = ?,
                 pickup_service_company_id = ?,
                 delivery_service_company_id = ?
             where id = ?`,
          ).run(
            customerName,
            body.shortName?.trim() ?? '',
            pickupServiceCompanyId,
            deliveryServiceCompanyId,
            id,
          )
        } catch (error) {
          if (error instanceof Error && error.message.includes('UNIQUE')) {
            throw new HttpError(409, this.duplicateCustomerMessage())
          }
          throw error
        }
      } else if (resource === 'upstreamCompanies') {
        const body = payload as UpdateRecordInputMap['upstreamCompanies']
        this.db.prepare('update upstream_companies set name = ?, short_name = ? where id = ?').run(
          validateName(body.name, '上游公司不能为空'),
          body.shortName?.trim() ?? '',
          id,
        )
      } else if (resource === 'serviceCompanies') {
        const body = payload as UpdateRecordInputMap['serviceCompanies']
        const companyName = validateName(body.name, '我方抬头不能为空')
        this.db.exec('begin immediate')
        try {
          this.db.prepare('update service_companies set name = ?, short_name = ? where id = ?').run(
            companyName,
            body.shortName?.trim() ?? '',
            id,
          )
          this.upsertServiceCompanyStamp(id, companyName, body.stamp)
          this.db.exec('commit')
        } catch (error) {
          this.db.exec('rollback')
          throw error
        }
      } else if (resource === 'products') {
        const body = payload as UpdateRecordInputMap['products']
        updateProduct(this.db, id, body)
      } else if (resource === 'contracts') {
        const body = payload as UpdateRecordInputMap['contracts']
        const customerId = validateName(body.customerId, '绑定客户不能为空')
        this.assertCustomerAccess(user, customerId)
        this.db.prepare(
          `update contracts
           set customer_id = ?, contract_number = ?, contract_type = ?, added_date = ?, description = ?
           where id = ?`,
        ).run(
          customerId,
          validateName(body.contractNumber, '合同编号不能为空'),
          validateContractType(body.contractType),
          normalizeContractAddedDate(body.addedDate),
          body.description?.trim() ?? '',
          id,
        )
      } else if (resource === 'warehouses') {
        const body = payload as UpdateRecordInputMap['warehouses']
        const destinationName = validateName(body.destinationName, '目的地仓库不能为空')
        const customerId = validateName(body.customerId, '绑定客户不能为空')
        this.assertCustomerAccess(user, customerId)
        this.db.prepare(
          `update warehouses
           set customer_id = ?,
               destination_name = ?,
               warehouse_name = ?,
               receiver_name = ?,
               receiver_phone = ?,
               receiver_address = ?
           where id = ?`,
        ).run(
          customerId,
          destinationName,
          body.warehouseName?.trim() || destinationName,
          body.receiverName?.trim() ?? '',
          body.receiverPhone?.trim() ?? '',
          body.receiverAddress?.trim() ?? '',
          id,
        )
      }

      const updated = this.listRecords(resource, user).find((record) => record.id === id)

      if (!updated) {
        throw new HttpError(404, '资料不存在')
      }

      this.bumpDataVersion()

      return updated
    }

deleteRecord(resource: MasterDataResourceName, id: string, user?: UserRecord): void {
      assertResource(resource)
      this.assertExistingRecordAccess(resource, id, user)
      this.db.exec('begin immediate')
      let deleted: { changes: number | bigint }
      try {
        if (resource === 'serviceCompanies' || resource === 'products') {
          this.deleteMasterDataVisibilityConfiguration(resource, id)
        }
        if (resource === 'serviceCompanies') {
          this.db.prepare("delete from signing_presets where kind = 'stamp' and service_company_id = ?").run(id)
        }
        deleted = this.db.prepare(`delete from ${tableForResource(resource)} where id = ?`).run(id)
        this.db.exec('commit')
      } catch (error) {
        this.db.exec('rollback')
        throw error
      }

      if (Number(deleted.changes) > 0) {
        this.bumpDataVersion()
      }
    }

createSigningPreset(input: SigningPresetInput, user?: UserRecord): SigningPresetRecord {
      const kind = validateSigningPresetKind(input.kind)
      this.assertSigningPresetMutationAccess(null, kind, user)
      const name = validateName(input.name, '签章素材名称不能为空')
      const imageData = validateName(input.imageData, '签章图片不能为空')
      const userId = this.normalizeSigningPresetUserId(kind, input.userId, user)
      const serviceCompanyId = kind === 'stamp' ? this.normalizeSigningServiceCompanyId(input.serviceCompanyId) : ''
      if (kind === 'stamp') {
        this.assertServiceCompanyStampAvailable(serviceCompanyId)
      }
      const documentSides = this.normalizeSigningDocumentSides(input.documentSides)
      const defaultLayers = this.normalizeSigningPresetDefaultLayers(input.defaultLayers)
      const id = createId('signing-preset')
      const timestamp = nowIso()

      if (input.isDefault) {
        this.db.prepare('update signing_presets set is_default = 0 where kind = ? and user_id = ?').run(kind, userId)
      }

      this.db.prepare(
        `insert into signing_presets(
           id,
           kind,
           name,
           image_data,
           user_id,
           service_company_id,
           document_sides,
           default_layers,
           is_default,
           created_at,
           updated_at
         ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, kind, name, imageData, userId, serviceCompanyId, JSON.stringify(documentSides), defaultLayers, input.isDefault ? 1 : 0, timestamp, timestamp)
      this.ensureDefaultSigningPreset(kind, userId)

      const created = this.getSigningPreset(id)

      if (!created) {
        throw new HttpError(500, '签章素材创建失败')
      }

      this.bumpDataVersion()

      return created
    }

updateSigningPreset(id: string, input: SigningPresetInput, user?: UserRecord): SigningPresetRecord {
      const existing = this.getSigningPreset(id)

      if (!existing) {
        throw new HttpError(404, '签章素材不存在')
      }

      const kind = validateSigningPresetKind(input.kind)
      this.assertSigningPresetMutationAccess(existing, kind, user)
      const name = validateName(input.name, '签章素材名称不能为空')
      const imageData = validateName(input.imageData, '签章图片不能为空')
      const userId = this.normalizeSigningPresetUserId(kind, input.userId ?? existing.userId, user)
      const serviceCompanyId = kind === 'stamp' ? this.normalizeSigningServiceCompanyId(input.serviceCompanyId) : ''
      if (kind === 'stamp') {
        this.assertServiceCompanyStampAvailable(serviceCompanyId, id)
      }
      const documentSides = this.normalizeSigningDocumentSides(input.documentSides)
      const defaultLayers = this.normalizeSigningPresetDefaultLayers(input.defaultLayers)

      if (input.isDefault) {
        this.db.prepare('update signing_presets set is_default = 0 where kind = ? and user_id = ?').run(kind, userId)
      }

      this.db.prepare(
        `update signing_presets
         set kind = ?,
             name = ?,
             image_data = ?,
             user_id = ?,
             service_company_id = ?,
             document_sides = ?,
             default_layers = ?,
             is_default = ?,
             updated_at = ?
         where id = ?`,
      ).run(kind, name, imageData, userId, serviceCompanyId, JSON.stringify(documentSides), defaultLayers, input.isDefault ? 1 : 0, nowIso(), id)
      this.ensureDefaultSigningPreset(existing.kind, existing.userId ?? '')
      this.ensureDefaultSigningPreset(kind, userId)

      const updated = this.getSigningPreset(id)

      if (!updated) {
        throw new HttpError(404, '签章素材不存在')
      }

      this.bumpDataVersion()

      return updated
    }

deleteSigningPreset(id: string, user?: UserRecord): void {
      const existing = this.getSigningPreset(id)

      if (!existing) {
        return
      }

      this.assertSigningPresetMutationAccess(existing, existing.kind, user)
      this.db.prepare('delete from signing_presets where id = ?').run(id)
      this.ensureDefaultSigningPreset(existing.kind, existing.userId ?? '')
      this.bumpDataVersion()
    }

getDocumentExportEvidence(exportId: string): DocumentExportEvidence | undefined {
      const row = this.db.prepare(
        `select export_id as exportId, actor_user_id as actorUserId,
                request_fingerprint as requestFingerprint, draft_json as draft,
                signature_layers_json as signatureLayers, resolved_json as resolved,
                folio_snapshots_json as folioSnapshots,
                service_company_labels_json as serviceCompanyLabels, created_at as createdAt
         from document_export_evidence where export_id = ?`,
      ).get(exportId) as {
        exportId: string
        actorUserId: string
        requestFingerprint: string
        draft: string
        signatureLayers: string
        resolved: string
        folioSnapshots: string
        serviceCompanyLabels: string
        createdAt: string
      } | undefined
      if (!row) return undefined
      try {
        return {
          ...row,
          draft: JSON.parse(row.draft),
          signatureLayers: JSON.parse(row.signatureLayers),
          resolved: JSON.parse(row.resolved),
          folioSnapshots: JSON.parse(row.folioSnapshots),
          serviceCompanyLabels: JSON.parse(row.serviceCompanyLabels),
        } as DocumentExportEvidence
      } catch {
        throw new HttpError(409, '导出证据不完整，请重新导出')
      }
    }

createDocumentExportEvidence(input: DocumentExportEvidence): { evidence: DocumentExportEvidence; created: boolean } {
      this.db.exec('begin immediate')
      try {
        const existing = this.getDocumentExportEvidence(input.exportId)
        if (existing) {
          this.db.exec('commit')
          return { evidence: existing, created: false }
        }
        this.db.prepare(
          `insert into document_export_evidence(
             export_id, actor_user_id, request_fingerprint, draft_json,
             signature_layers_json, resolved_json, folio_snapshots_json, service_company_labels_json, created_at
           ) values(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          input.exportId,
          input.actorUserId,
          input.requestFingerprint,
          JSON.stringify(input.draft),
          JSON.stringify(input.signatureLayers),
          JSON.stringify(input.resolved),
          JSON.stringify(input.folioSnapshots),
          JSON.stringify(input.serviceCompanyLabels),
          input.createdAt,
        )
        this.db.exec('commit')
        return { evidence: input, created: true }
      } catch (error) {
        this.db.exec('rollback')
        throw error
      }
    }

recordDocumentExportFile(input: DocumentExportFileEvidence): void {
      this.db.exec('begin immediate')
      try {
        const existing = this.db.prepare(
          `select filename, byte_length as byteLength, sha256
           from document_export_file_evidence
           where export_id = ? and side = ? and delivery_index is ?`,
        ).get(input.exportId, input.side, input.deliveryIndex) as { filename: string; byteLength: number; sha256: string } | undefined
        if (existing) {
          if (existing.filename !== input.filename || existing.byteLength !== input.byteLength || existing.sha256 !== input.sha256) {
            throw new HttpError(409, '同一导出批次的 PDF 证据不一致')
          }
          this.db.exec('commit')
          return
        }
        this.db.prepare(
          `insert into document_export_file_evidence(
             export_id, side, delivery_index, filename, byte_length, sha256, created_at
           ) values(?, ?, ?, ?, ?, ?, ?)`,
        ).run(input.exportId, input.side, input.deliveryIndex, input.filename, input.byteLength, input.sha256, input.createdAt)
        this.db.exec('commit')
      } catch (error) {
        this.db.exec('rollback')
        throw error
      }
    }
}
