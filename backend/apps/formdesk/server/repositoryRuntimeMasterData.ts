import type { AssignableUserAccount,ContractRecord,CreateRecordInputMap,CustomerRecord,CustomerSettingsInput,FolioAvailability,FolioManagedMasterDataResource,MasterDataResourceName,MasterDataSet,ProductRecord,ProductSettingsInput,ServiceCompanyRecord,SigningPresetRecord,UpstreamCompanyRecord,UserRecord,WarehouseRecord,WarehouseSettingsInput } from '../shared/types.js'
import { activateFolioSourceBinding,readFolioBindingMetadata,stageExistingFolioBinding,type FolioBindingMetadata } from './folioSourceBindingStorage.js'
import { HttpError } from './httpError.js'
import type { PermissionAuditActor } from './repository.js'
import { createId,nowIso } from './repository.js'
import { masterDataPreferenceResources } from './repositoryPreferenceModel.js'

import type { FormDeskRuntimeRepository } from './repositoryRuntime.js'
import { insertProduct,sameFolioFieldRecords,tableForResource,validateName,validateSigningPresetKind } from './repositoryRuntimeHelpers.js'
import { refreshAutomaticPending, warehouseTable } from './automaticFolioStorage.js'

export class RepositoryRuntimeMasterData {
listLegacyFolioAliases(this: FormDeskRuntimeRepository): Array<{
    resourceType: FolioManagedMasterDataResource
    legacySourceId: string
    folioRecordId: string
  }> {
    return this.db
      .prepare(
        `select resource_type as resourceType, legacy_source_id as legacySourceId, folio_record_id as folioRecordId
         from legacy_folio_id_aliases
         order by resource_type asc, legacy_source_id asc`,
      )
      .all() as Array<{
      resourceType: FolioManagedMasterDataResource
      legacySourceId: string
      folioRecordId: string
    }>
  }

resolveLegacyFolioAlias(
    this: FormDeskRuntimeRepository,
    resource: FolioManagedMasterDataResource,
    legacySourceId: string,
  ): string | null {
    const trimmed = legacySourceId.trim()
    if (!trimmed) return null
    const row = this.db
      .prepare(
        `select folio_record_id as folioRecordId
         from legacy_folio_id_aliases
         where resource_type = ? and legacy_source_id = ?`,
      )
      .get(resource, trimmed) as { folioRecordId: string } | undefined
    return row?.folioRecordId ?? null
  }

archiveLegacyFolioAlias(
    this: FormDeskRuntimeRepository,
    resource: FolioManagedMasterDataResource,
    legacySourceId: string,
    folioRecordId: string,
  ): void {
    const source = legacySourceId.trim()
    const target = folioRecordId.trim()
    if (!source || !target || source === target) return
    this.db
      .prepare(
        `insert or ignore into legacy_folio_id_aliases (resource_type, legacy_source_id, folio_record_id, archived_at)
         values (?, ?, ?, ?)`,
      )
      .run(resource, source, target, nowIso())
  }

setUsersMasterDataPreferenceVisibility(this: FormDeskRuntimeRepository,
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

updateCustomerSettings(this: FormDeskRuntimeRepository, id: string, input: CustomerSettingsInput, user?: UserRecord): CustomerRecord {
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

updateProductSettings(this: FormDeskRuntimeRepository, id: string, input: ProductSettingsInput, user?: UserRecord): ProductRecord {
    this.assertExistingRecordAccess('products', id, user)
    if (typeof input.aliasName !== 'string' || typeof input.unit !== 'string' || typeof input.requiresContract !== 'boolean') {
      throw new HttpError(400, '制单产品设置无效')
    }

    const aliasName = input.aliasName.trim()
    const unit = input.unit.trim()
    const requiresContract = input.requiresContract ? 1 : 0
    this.db.prepare(
      `update products
       set alias_name = ?, unit = ?, requires_contract = ?
       where id = ?`,
    ).run(aliasName, unit, requiresContract, id)
    this.upsertProductSettings(id, { aliasName, unit, requiresContract: input.requiresContract })

    const updated = this.listProducts().find((product) => product.id === id)
    if (!updated) {
      throw new HttpError(404, '产品不存在')
    }

    return updated
  }

listProductSettings(this: FormDeskRuntimeRepository): Record<string, ProductSettingsInput> {
    const rows = this.db
      .prepare(`select product_id as productId, alias_name as aliasName, unit, requires_contract as requiresContract from formdesk_product_settings`)
      .all() as Array<{ productId: string; aliasName: string; unit: string; requiresContract: number }>
    return Object.fromEntries(
      rows.map((row) => [
        row.productId,
        { aliasName: row.aliasName, unit: row.unit, requiresContract: Boolean(row.requiresContract) },
      ]),
    )
  }

upsertProductSettings(this: FormDeskRuntimeRepository, productId: string, input: ProductSettingsInput): void {
    if (typeof input.aliasName !== 'string' || typeof input.unit !== 'string' || typeof input.requiresContract !== 'boolean') {
      throw new HttpError(400, '制单产品设置无效')
    }
    this.db.prepare(
      `insert into formdesk_product_settings(product_id, alias_name, unit, requires_contract, updated_at)
       values(?, ?, ?, ?, ?)
       on conflict(product_id) do update set
         alias_name = excluded.alias_name,
         unit = excluded.unit,
         requires_contract = excluded.requires_contract,
         updated_at = excluded.updated_at`,
    ).run(productId, input.aliasName.trim(), input.unit.trim(), input.requiresContract ? 1 : 0, nowIso())
    this.bumpDataVersion()
  }

listWarehouseCustomerLinks(this: FormDeskRuntimeRepository): Record<string, string> {
    const rows = this.db
      .prepare(`select warehouse_id as warehouseId, customer_id as customerId from formdesk_warehouse_customers`)
      .all() as Array<{ warehouseId: string; customerId: string }>
    return Object.fromEntries(rows.map((row) => [row.warehouseId, row.customerId]))
  }

listContractCustomerLinks(this: FormDeskRuntimeRepository): Record<string, string> {
    const rows = this.db
      .prepare(`select contract_id as contractId, customer_id as customerId from formdesk_contract_customers`)
      .all() as Array<{ contractId: string; customerId: string }>
    return Object.fromEntries(rows.map((row) => [row.contractId, row.customerId]))
  }

upsertWarehouseCustomerLink(this: FormDeskRuntimeRepository, warehouseId: string, customerId: string): void {
    const normalizedCustomerId = validateName(customerId, '绑定客户不能为空')
    this.db.prepare(
      `insert into formdesk_warehouse_customers(warehouse_id, customer_id, updated_at)
       values(?, ?, ?)
       on conflict(warehouse_id) do update set
         customer_id = excluded.customer_id,
         updated_at = excluded.updated_at`,
    ).run(warehouseId, normalizedCustomerId, nowIso())
    this.bumpDataVersion()
  }

updateWarehouseSettings(this: FormDeskRuntimeRepository, id: string, input: WarehouseSettingsInput, user?: UserRecord): WarehouseRecord {
    this.assertExistingRecordAccess('warehouses', id, user)
    if (typeof input.customerId !== 'string') {
      throw new HttpError(400, '仓库自定义无效')
    }
    const customerId = validateName(input.customerId, '绑定客户不能为空')
    this.assertCustomerAccess(user, customerId)
    this.db.prepare(`update ${warehouseTable(this.db, id)} set customer_id = ? where id = ?`).run(customerId, id)
    this.upsertWarehouseCustomerLink(id, customerId)
    const updated = this.listWarehouses().find((warehouse) => warehouse.id === id)
    if (!updated) throw new HttpError(404, '仓库不存在')
    return updated
  }

assertFolioManagedResource(this: FormDeskRuntimeRepository, resource: MasterDataResourceName): asserts resource is FolioManagedMasterDataResource {
    if (resource === 'contracts') {
      throw new HttpError(400, '合同不属于共同资料')
    }
  }

normalizeFolioFieldRecords(this: FormDeskRuntimeRepository, value: Record<string, string>): Record<string, string> {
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

pendingFolioSourceIds(this: FormDeskRuntimeRepository, resource: FolioManagedMasterDataResource): Set<string> {
    return new Set((this.db.prepare(
      `select source_id as sourceId
       from folio_source_bindings
       where resource_type = ? and status = 'pending' and binding_origin = 'new'`,
    ).all(resource) as Array<{ sourceId: string }>).map((row) => row.sourceId))
  }

filterPendingFolioRecords(this: FormDeskRuntimeRepository, masterData: MasterDataSet): MasterDataSet {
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

filterArchivedFolioRecords(this: FormDeskRuntimeRepository, masterData: MasterDataSet): MasterDataSet {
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

rawMasterDataRecord<K extends FolioManagedMasterDataResource>(this: FormDeskRuntimeRepository,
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

getFolioSourceRecord<K extends FolioManagedMasterDataResource>(this: FormDeskRuntimeRepository,
    resource: K,
    sourceId: string,
  ): MasterDataSet[K][number] | null {
    return this.rawMasterDataRecord(resource, sourceId)
  }

provisionExistingFolioRecord<K extends FolioManagedMasterDataResource>(this: FormDeskRuntimeRepository, resource: K, sourceId: string, folioRecordId: string, fields: Record<string, string>, expectedSource: Record<string, unknown>, fieldRecords: Record<string, string>, user: UserRecord, legacyGroupId?: string) {
    this.assertExistingRecordAccess(resource, sourceId, user)
    if (!this.getUserModulePermissions(user.id).effectivePermissionKeys.includes('formdesk.masterData.reconcileLegacy')) {
      throw new HttpError(403, '旧资料需由管理员核对关联')
    }
    const changed = stageExistingFolioBinding(this.db, { resource, sourceId, folioRecordId, fields, expectedSource, fieldRecords: this.normalizeFolioFieldRecords(fieldRecords), actorId: user.id, timestamp: nowIso(), legacyGroupId })
    if (changed) this.bumpDataVersion()
    const record = this.rawMasterDataRecord(resource, sourceId)
    if (!record) throw new HttpError(404, '旧资料不存在')
    return { record, created: false as const }
  }

provisionFolioRecord<K extends FolioManagedMasterDataResource>(this: FormDeskRuntimeRepository,
    resource: K,
    folioRecordId: string,
    payload: CreateRecordInputMap[K],
    fieldRecords: Record<string, string>,
    user?: UserRecord,
    automatic = false,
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
      if (automatic) refreshAutomaticPending(this.db, resource, existing.sourceId, payload as unknown as Record<string, unknown>)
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
        const customerId = automatic ? null : validateName(body.customerId, '绑定客户不能为空')
        if (customerId) this.assertCustomerAccess(user, customerId)
        const destinationName = validateName(body.destinationName, '目的地仓库不能为空')
        this.db.prepare(
          `insert into ${automatic ? 'folio_shared_warehouses' : 'warehouses'}(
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
      ).run(createId('FSBA'), resource, id, normalizedFolioRecordId, automatic ? 'folio:service' : user?.id ?? '', JSON.stringify(normalizedFieldRecords), timestamp)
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

findFolioBindingSource(this: FormDeskRuntimeRepository, resource: FolioManagedMasterDataResource, folioRecordId: string): string | undefined {
    const normalizedFolioRecordId = validateName(folioRecordId, 'Folio 资料 ID 不能为空')
    const row = this.db.prepare(
      `select source_id as sourceId
       from folio_source_bindings
       where resource_type = ? and folio_record_id = ?`,
    ).get(resource, normalizedFolioRecordId) as { sourceId: string } | undefined
    return row?.sourceId
  }

getFolioBindings(this: FormDeskRuntimeRepository, resource: FolioManagedMasterDataResource, sourceId: string): Record<string, string> | undefined {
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

getFolioBindingMetadata(this: FormDeskRuntimeRepository, resource: FolioManagedMasterDataResource, sourceId: string): FolioBindingMetadata | undefined {
    return readFolioBindingMetadata(this.db, resource, sourceId)
}

activateFolioRecord(this: FormDeskRuntimeRepository, resource: FolioManagedMasterDataResource, sourceId: string, actor?: UserRecord, expectedValues?: Record<string, string>, serviceActor?: 'folio:service'): void {
    const activated = activateFolioSourceBinding(this.db, {
      resource,
      sourceId,
      actorUserId: serviceActor ?? actor?.id ?? '',
      timestamp: nowIso(),
      duplicateCustomerMessage: this.duplicateCustomerMessage(),
      expectedValues,
    })
    if (activated) this.bumpDataVersion()
  }

setFolioAvailability(this: FormDeskRuntimeRepository,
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

  isFolioSourceArchived(this: FormDeskRuntimeRepository, resource: FolioManagedMasterDataResource, sourceId: string): boolean {
    return Boolean(this.db.prepare(
      `select 1
       from folio_source_availability
       where resource_type = ? and source_id = ? and availability = 'archived'`,
    ).get(resource, sourceId))
  }

listServiceCompanies(this: FormDeskRuntimeRepository): ServiceCompanyRecord[] {
    return this.db
      .prepare('select id, name, short_name as shortName from service_companies order by name asc')
      .all() as unknown as ServiceCompanyRecord[]
  }

listUpstreamCompanies(this: FormDeskRuntimeRepository): UpstreamCompanyRecord[] {
    return this.db
      .prepare('select id, name, short_name as shortName from upstream_companies order by name asc')
      .all() as unknown as UpstreamCompanyRecord[]
  }

listProducts(this: FormDeskRuntimeRepository): ProductRecord[] {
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

listContracts(this: FormDeskRuntimeRepository): ContractRecord[] {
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

listWarehouses(this: FormDeskRuntimeRepository): WarehouseRecord[] {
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
         from (select id,customer_id,destination_name,warehouse_name,receiver_name,receiver_phone,receiver_address from warehouses
           union all select id,coalesce(customer_id, ''),destination_name,warehouse_name,receiver_name,receiver_phone,receiver_address from folio_shared_warehouses)
         order by destination_name asc, warehouse_name asc`,
      )
      .all() as unknown as WarehouseRecord[]
  }

mapSigningPreset(this: FormDeskRuntimeRepository, row: {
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

listSigningPresets(this: FormDeskRuntimeRepository, user?: UserRecord, options: { sharedOnly?: boolean } = {}): SigningPresetRecord[] {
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
           ${options.sharedOnly ? "where kind <> 'signature'" : isScopedUser ? "where kind <> 'signature' or user_id = ?" : ''}
           order by kind asc, user_id asc, is_default desc, service_company_id desc, name asc`

    return (
      this.db
        .prepare(query)
        .all(...(isScopedUser && !options.sharedOnly ? [user?.id ?? ''] : [])) as Array<{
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

getSigningPreset(this: FormDeskRuntimeRepository, id: string): SigningPresetRecord | null {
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
}
