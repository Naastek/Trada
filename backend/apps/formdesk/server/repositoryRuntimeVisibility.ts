import { randomUUID } from 'node:crypto'
import type { AssignableUserAccount,CustomerAssignmentsPayload,CustomerRecord,MasterDataResourceName,MasterDataSet,MasterDataVisibilityPayload,MasterDataVisibilityResource,ProvisionPlatformUserProfileInput,UserRecord } from '../shared/types.js'
import { HttpError } from './httpError.js'
import type { CustomerPermissionAuditLog,FormDeskPermissionAuditLog,PermissionAuditActor } from './repository.js'
import { createId,hashPassword,nowIso } from './repository.js'
import { emptyMasterDataPreferenceHiddenKeys,masterDataPreferenceResources } from './repositoryPreferenceModel.js'

import type { FormDeskRuntimeRepository } from './repositoryRuntime.js'
import { type ServiceCompanyAccess,isServiceCompanyVisibleForAccess,validateName,validateUsername } from './repositoryRuntimeHelpers.js'

export class RepositoryRuntimeVisibility {
listUserCustomerHeaderPreferences(this: FormDeskRuntimeRepository, userId: string): Record<string, { pickupServiceCompanyId: string; deliveryServiceCompanyId: string }> {
    const rows = this.db.prepare(`select customer_id as customerId,
      pickup_service_company_id as pickupServiceCompanyId,
      delivery_service_company_id as deliveryServiceCompanyId
      from user_customer_header_preferences where user_id = ?`).all(userId) as Array<{
        customerId: string; pickupServiceCompanyId: string; deliveryServiceCompanyId: string
      }>
    return Object.fromEntries(rows.map(({ customerId, ...headers }) => [customerId, headers]))
  }

setUserCustomerHeaderPreference(this: FormDeskRuntimeRepository, userId: string, customerId: string,
    input: { pickupServiceCompanyId: string; deliveryServiceCompanyId: string },
    allowedIds?: { customerIds?: Set<string>; serviceCompanyIds?: Set<string> }) {
    if (!this.getUserById(userId)) throw new HttpError(404, '用户不存在')
    const validCustomers = allowedIds?.customerIds ?? new Set(this.listRecords('customers').map(item => item.id))
    if (!validCustomers.has(customerId)) throw new HttpError(404, '客户不存在或已归档')
    const companies = allowedIds?.serviceCompanyIds ?? new Set(this.listRecords('serviceCompanies').map(item => item.id))
    for (const id of [input.pickupServiceCompanyId, input.deliveryServiceCompanyId]) {
      if (typeof id !== 'string' || (id !== '' && !companies.has(id))) throw new HttpError(400, '抬头不存在或已归档')
    }
    this.db.prepare(`insert into user_customer_header_preferences
      (user_id, customer_id, pickup_service_company_id, delivery_service_company_id, updated_at)
      values (?, ?, ?, ?, ?) on conflict(user_id, customer_id) do update set
      pickup_service_company_id = excluded.pickup_service_company_id,
      delivery_service_company_id = excluded.delivery_service_company_id,
      updated_at = excluded.updated_at`).run(userId, customerId, input.pickupServiceCompanyId, input.deliveryServiceCompanyId, nowIso())
    this.bumpDataVersion()
  }

provisionPlatformUserProfile(this: FormDeskRuntimeRepository,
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

listCustomerPermissionAuditLogs(this: FormDeskRuntimeRepository): CustomerPermissionAuditLog[] {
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

listPermissionAuditLogs(this: FormDeskRuntimeRepository): FormDeskPermissionAuditLog[] {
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

listCustomers(this: FormDeskRuntimeRepository): CustomerRecord[] {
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

duplicateCustomerMessage(this: FormDeskRuntimeRepository): string {
    return '客户已存在，请联系管理员开通该客户权限'
  }

assertCustomerNameAvailable(this: FormDeskRuntimeRepository, name: string, excludeId = '') {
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

listAssignableUsers(this: FormDeskRuntimeRepository, eligibleAccounts?: AssignableUserAccount[]) {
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

listCustomerAssignments(this: FormDeskRuntimeRepository, eligibleAccounts?: AssignableUserAccount[], extraCustomerIds?: string[]): CustomerAssignmentsPayload {
    const users = this.listAssignableUsers(eligibleAccounts)
    const assignableUserIds = new Set(users.map((user) => user.id))
    const allCustomerIds = new Set([
      ...this.listCustomers().map((customer) => customer.id),
      ...(extraCustomerIds ?? []),
    ])
    const assignments: Record<string, string[]> = Object.fromEntries(
      [...allCustomerIds].map((id) => [id, [] as string[]]),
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

setCustomerAssignedUsers(this: FormDeskRuntimeRepository,
    customerId: string,
    userIds: string[],
    eligibleAccounts?: AssignableUserAccount[],
    extraCustomerIds?: string[],
  ): CustomerAssignmentsPayload {
    const existingCustomer =
      this.db.prepare('select id from customers where id = ?').get(customerId) ||
      extraCustomerIds?.includes(customerId)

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

    return this.listCustomerAssignments(eligibleAccounts, extraCustomerIds)
  }

masterDataVisibilityTable(this: FormDeskRuntimeRepository, resource: MasterDataVisibilityResource): string {
    return resource === 'serviceCompanies' ? 'service_companies' : 'products'
  }

deleteMasterDataVisibilityConfiguration(this: FormDeskRuntimeRepository, resource: MasterDataVisibilityResource, recordId: string) {
    this.db.prepare(
      'delete from master_data_visibility_configurations where resource_type = ? and record_id = ?',
    ).run(resource, recordId)
  }

masterDataVisibilityRecordIds(this: FormDeskRuntimeRepository, resource: MasterDataVisibilityResource): string[] {
    return (this.db
      .prepare(`select id from ${this.masterDataVisibilityTable(resource)} order by id asc`)
      .all() as Array<{ id: string }>).map((row) => row.id)
  }

folioBindingAliasIds(this: FormDeskRuntimeRepository, resource: 'customers' | 'serviceCompanies' | 'products', recordId: string): string[] {
    const rows = this.db
      .prepare(
        `select source_id as sourceId, folio_record_id as folioRecordId
         from folio_source_bindings
         where resource_type = ? and (source_id = ? or folio_record_id = ?)`,
      )
      .all(resource, recordId, recordId) as Array<{ sourceId: string; folioRecordId: string }>
    const aliases = new Set<string>()
    for (const row of rows) {
      if (row.sourceId && row.sourceId !== recordId) aliases.add(row.sourceId)
      if (row.folioRecordId && row.folioRecordId !== recordId) aliases.add(row.folioRecordId)
    }
    return [...aliases]
  }

expandServiceCompanyAccessWithBindings(this: FormDeskRuntimeRepository,
    customers: CustomerRecord[],
    allowedCustomerIds: Set<string>,
  ): ServiceCompanyAccess {
    const bindingRows = this.db
      .prepare(
        `select resource_type as resource, source_id as sourceId, folio_record_id as folioRecordId
         from folio_source_bindings
         where resource_type in ('customers', 'serviceCompanies')`,
      )
      .all() as Array<{ resource: 'customers' | 'serviceCompanies'; sourceId: string; folioRecordId: string }>

    const customerAliases = new Map<string, Set<string>>()
    const serviceAliases = new Map<string, Set<string>>()
    const linkAlias = (map: Map<string, Set<string>>, left: string, right: string) => {
      if (!left || !right) return
      let leftSet = map.get(left)
      if (!leftSet) { leftSet = new Set([left]); map.set(left, leftSet) }
      leftSet.add(right)
      let rightSet = map.get(right)
      if (!rightSet) { rightSet = new Set([right]); map.set(right, rightSet) }
      rightSet.add(left)
    }

    for (const row of bindingRows) {
      linkAlias(row.resource === 'customers' ? customerAliases : serviceAliases, row.sourceId, row.folioRecordId)
    }

    const expandedAllowedCustomerIds = new Set<string>(allowedCustomerIds)
    for (const customerId of allowedCustomerIds) {
      for (const alias of customerAliases.get(customerId) ?? []) {
        expandedAllowedCustomerIds.add(alias)
      }
    }

    const linkedServiceCompanyIds = new Set<string>()
    const allowedServiceCompanyIds = new Set<string>()
    const addServiceId = (serviceCompanyId: string, target: Set<string>) => {
      if (!serviceCompanyId) return
      target.add(serviceCompanyId)
      for (const alias of serviceAliases.get(serviceCompanyId) ?? []) {
        target.add(alias)
      }
    }

    for (const customer of customers) {
      const customerAllowed = expandedAllowedCustomerIds.has(customer.id)
      if (customer.pickupServiceCompanyId) {
        addServiceId(customer.pickupServiceCompanyId, linkedServiceCompanyIds)
        if (customerAllowed) addServiceId(customer.pickupServiceCompanyId, allowedServiceCompanyIds)
      }
      if (customer.deliveryServiceCompanyId) {
        addServiceId(customer.deliveryServiceCompanyId, linkedServiceCompanyIds)
        if (customerAllowed) addServiceId(customer.deliveryServiceCompanyId, allowedServiceCompanyIds)
      }
    }

    return { linkedServiceCompanyIds, allowedServiceCompanyIds }
  }

readConfiguredMasterDataVisibilityRow(this: FormDeskRuntimeRepository, resource: MasterDataVisibilityResource, recordId: string): string[] | null {
    const row = this.db
      .prepare(
        `select user_ids as userIds
         from master_data_visibility_configurations
         where resource_type = ? and record_id = ?`,
      )
      .get(resource, recordId) as { userIds: string } | undefined
    if (!row) return null
    try {
      const parsed = JSON.parse(row.userIds) as unknown
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
    } catch {
      return []
    }
  }

getConfiguredMasterDataVisibility(this: FormDeskRuntimeRepository, resource: MasterDataVisibilityResource, recordId: string): string[] | null {
    const direct = this.readConfiguredMasterDataVisibilityRow(resource, recordId)
    if (direct !== null) return direct
    for (const aliasId of this.folioBindingAliasIds(resource, recordId)) {
      const aliased = this.readConfiguredMasterDataVisibilityRow(resource, aliasId)
      if (aliased !== null) return aliased
    }
    return null
  }

hasConfiguredMasterDataVisibility(this: FormDeskRuntimeRepository, resource: MasterDataVisibilityResource, recordId: string): boolean {
    return this.getConfiguredMasterDataVisibility(resource, recordId) !== null
  }

hasExplicitMasterDataAccess(this: FormDeskRuntimeRepository,
    resource: MasterDataVisibilityResource,
    recordId: string,
    userId: string,
  ): boolean {
    const configured = this.getConfiguredMasterDataVisibility(resource, recordId)
    return configured !== null && configured.includes(userId)
  }

legacyMasterDataAccess(this: FormDeskRuntimeRepository,
    resource: MasterDataVisibilityResource,
    recordId: string,
    user: UserRecord,
  ): boolean {
    if (resource === 'products') {
      return true
    }

    const access = this.expandServiceCompanyAccessWithBindings(this.listCustomers(), new Set(user.customerIds ?? []))
    return isServiceCompanyVisibleForAccess(recordId, access)
  }

canUserSeeMasterDataRecord(this: FormDeskRuntimeRepository,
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

    const configured = this.getConfiguredMasterDataVisibility(resource, recordId)
    return configured !== null
      ? configured.includes(user.id)
      : this.legacyMasterDataAccess(resource, recordId, user)
  }

listMasterDataVisibility(this: FormDeskRuntimeRepository,
    resource: MasterDataVisibilityResource,
    eligibleAccounts?: AssignableUserAccount[],
    extraRecordIds?: string[],
  ): MasterDataVisibilityPayload {
    const users = this.listAssignableUsers(eligibleAccounts)
    const allRecordIds = [...new Set([
      ...this.masterDataVisibilityRecordIds(resource),
      ...(extraRecordIds ?? []),
    ])]
    const assignments = Object.fromEntries(allRecordIds.map((recordId) => {
      const userIds = users.flatMap((user) => {
        const fullUser = this.getUserById(user.id)
        return fullUser && this.canUserSeeMasterDataRecord(resource, recordId, fullUser) ? [user.id] : []
      })
      return [recordId, userIds]
    }))

    return { resource, users, assignments }
  }

setMasterDataVisibleUsers(this: FormDeskRuntimeRepository,
    resource: MasterDataVisibilityResource,
    recordId: string,
    userIds: string[],
    actor: PermissionAuditActor,
    eligibleAccounts?: AssignableUserAccount[],
    extraRecordIds?: string[],
  ): MasterDataVisibilityPayload {
    const existingRecord =
      this.db.prepare(`select id from ${this.masterDataVisibilityTable(resource)} where id = ?`).get(recordId) ||
      extraRecordIds?.includes(recordId)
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
      const oldUserIds = [...(this.listMasterDataVisibility(resource, eligibleAccounts, extraRecordIds).assignments[recordId] ?? [])].sort()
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
    return this.listMasterDataVisibility(resource, eligibleAccounts, extraRecordIds)
  }

setUserFavoriteProduct(this: FormDeskRuntimeRepository, userId: string, productId: string, favorite: boolean, allowExternalProductId = false): string[] {
    const user = this.getUserById(userId)
    if (!user) {
      throw new HttpError(404, '账号不存在')
    }

    const product = allowExternalProductId ? { id: productId } : this.db.prepare('select id from products where id = ?').get(productId)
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

listUserMasterDataPreferenceHiddenKeys(this: FormDeskRuntimeRepository, userId: string): Record<MasterDataResourceName, string[]> {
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

setUserMasterDataPreferenceVisibility(this: FormDeskRuntimeRepository,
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

masterDataPreferenceLabel(this: FormDeskRuntimeRepository, resource: MasterDataResourceName, record: MasterDataSet[MasterDataResourceName][number]): string {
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

listUserMasterDataPreferenceOptions(this: FormDeskRuntimeRepository,
    userId: string,
  ): Record<MasterDataResourceName, Array<{ keys: string[]; label: string }>> {
    const user = this.getUserById(userId)
    if (!user) {
      throw new HttpError(404, '账号不存在')
    }

    return Object.fromEntries(masterDataPreferenceResources.map((resource) => {
      const records = resource === 'contracts' && (!this.hasUserPermission(userId, 'formdesk.page.contracts') || !this.hasUserPermission(userId, 'formdesk.masterData.contracts.read')) ? [] : this.listSharedCatalog(user)[resource]
      const options = records.map((record) => {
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
}
