import type { CreateRecordInputMap,ExportDocumentSide,MasterDataResourceName,MasterDataSet,SigningPresetInput,SigningPresetRecord,UpdateRecordInputMap,UserRecord } from '../shared/types.js'
import type { PactaAttributionStatus } from '@trada/core-db/pacta-fulfillment'
import { insertDocumentEvidence,readDocumentEvidence } from './documentEvidenceStorage.js'
import { HttpError } from './httpError.js'
import type { DocumentEvidenceAccess,DocumentExportEvidence,DocumentExportFileEvidence,PactaExportSyncRecord,PactaExportSyncStatus,PactaExportSyncSummary,PactaExportSyncUpsertInput } from './repository.js'
import { createId,hashPassword,nowIso } from './repository.js'

import type { FormDeskRuntimeRepository } from './repositoryRuntime.js'
import { assertResource,insertProduct,normalizeContractAddedDate,tableForResource,updateProduct,validateContractType,validateName,validateSigningPresetKind } from './repositoryRuntimeHelpers.js'

export class RepositoryRuntimeRecords {
setUserPassword(this: FormDeskRuntimeRepository, id: string, password: string): UserRecord {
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

resetUserToInitialPassword(this: FormDeskRuntimeRepository, id: string): UserRecord {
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

listMasterData(this: FormDeskRuntimeRepository, user?: UserRecord): MasterDataSet {
      return this.filterMasterDataForUser(this.filterArchivedFolioRecords(this.filterPendingFolioRecords({
        customers: this.listCustomers(),
        upstreamCompanies: this.listUpstreamCompanies(),
        serviceCompanies: this.listServiceCompanies(),
        products: this.listProducts(),
        contracts: this.listContracts(),
        warehouses: this.listWarehouses(),
      })), user)
    }

// Directory reads never redefine the business scope used by listRecords/resolve/export.
listSharedCatalog(this: FormDeskRuntimeRepository, user?: UserRecord): MasterDataSet {
      const shared = this.listMasterData()
      const business = this.listMasterData(user)
      const allowed = this.customerFilterForUser(user)
      return {
        ...shared,
        customers: shared.customers.map(({ id, name, shortName }) => ({ id, name, shortName })),
        contracts: business.contracts,
        warehouses: shared.warehouses.map(record => allowed && !allowed.has(record.customerId)
          ? { ...record, customerId: '' } : record),
      }
    }

listRecords<K extends MasterDataResourceName>(this: FormDeskRuntimeRepository, resource: K, user?: UserRecord): MasterDataSet[K] {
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

createRecord<K extends MasterDataResourceName>(this: FormDeskRuntimeRepository,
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

updateRecord<K extends MasterDataResourceName>(this: FormDeskRuntimeRepository,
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

deleteRecord(this: FormDeskRuntimeRepository, resource: MasterDataResourceName, id: string, user?: UserRecord): void {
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

createSigningPreset(this: FormDeskRuntimeRepository, input: SigningPresetInput, user?: UserRecord): SigningPresetRecord {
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

updateSigningPreset(this: FormDeskRuntimeRepository, id: string, input: SigningPresetInput, user?: UserRecord): SigningPresetRecord {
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

deleteSigningPreset(this: FormDeskRuntimeRepository, id: string, user?: UserRecord): void {
      const existing = this.getSigningPreset(id)

      if (!existing) {
        return
      }

      this.assertSigningPresetMutationAccess(existing, existing.kind, user)
      this.db.prepare('delete from signing_presets where id = ?').run(id)
      this.ensureDefaultSigningPreset(existing.kind, existing.userId ?? '')
      this.bumpDataVersion()
    }

getDocumentExportEvidence(this: FormDeskRuntimeRepository, exportId: string, access: DocumentEvidenceAccess): DocumentExportEvidence | undefined {
      return readDocumentEvidence(this.db, exportId, access)
    }

getDocumentExportEvidenceForSync(this: FormDeskRuntimeRepository, exportId: string): DocumentExportEvidence | undefined {
      const header = this.db
        .prepare('select actor_user_id as actorUserId, request_fingerprint as requestFingerprint from document_export_evidence where export_id = ?')
        .get(exportId) as { actorUserId: string; requestFingerprint: string } | undefined
      if (!header) return undefined
      try {
        return readDocumentEvidence(this.db, exportId, {
          actorUserId: header.actorUserId,
          requestFingerprint: header.requestFingerprint,
          assertCurrentAccess: () => {},
        })
      } catch {
        return undefined
      }
    }

createDocumentExportEvidence(this: FormDeskRuntimeRepository, input: DocumentExportEvidence, assertCurrentAccess: DocumentEvidenceAccess['assertCurrentAccess']): { evidence: DocumentExportEvidence; created: boolean } {
      this.db.exec('begin immediate')
      try {
        const existing = this.getDocumentExportEvidence(input.exportId, {
          actorUserId: input.actorUserId,
          requestFingerprint: input.requestFingerprint,
          assertCurrentAccess,
        })
        if (existing) {
          this.db.exec('commit')
          return { evidence: existing, created: false }
        }
        // Rendering is asynchronous. Recheck access within the write transaction
        // so a permission revoked during rendering cannot create frozen evidence.
        assertCurrentAccess(input.draft)
        insertDocumentEvidence(this.db, input, this.evidenceDeduplicationEnabled)
        this.db.exec('commit')
        return { evidence: input, created: true }
      } catch (error) {
        this.db.exec('rollback')
        throw error
      }
    }

recordDocumentExportFile(this: FormDeskRuntimeRepository, input: DocumentExportFileEvidence): void {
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

getPactaExportSyncRecord(
      this: FormDeskRuntimeRepository,
      exportId: string,
      side: ExportDocumentSide,
      deliveryIndex: number | null,
    ): PactaExportSyncRecord | undefined {
      const normalizedIndex = deliveryIndex ?? -1
      const row = this.db.prepare(
        `select
           export_id as exportId,
           side,
           delivery_index as rawDeliveryIndex,
           session_id as sessionId,
           file_name as fileName,
           sha256,
           actor_user_id as actorUserId,
           actor_auth_user_id as actorAuthUserId,
           status,
           attempt_count as attemptCount,
           last_attempt_at as lastAttemptAt,
           synced_at as syncedAt,
           last_error as lastError,
           dispatch_batch_id as dispatchBatchId,
           batch_code as batchCode,
           export_revision as exportRevision,
           attribution_status as attributionStatus,
           attribution_reason as attributionReason,
           created_at as createdAt,
           updated_at as updatedAt
         from pacta_export_sync_records
         where export_id = ? and side = ? and delivery_index = ?`,
      ).get(exportId, side, normalizedIndex) as
        | (Omit<PactaExportSyncRecord, 'deliveryIndex' | 'status' | 'attributionStatus'> & {
            rawDeliveryIndex: number
            status: string
            attributionStatus: string | null
          })
        | undefined
      if (!row) return undefined
      return {
        exportId: row.exportId,
        side: row.side,
        deliveryIndex: row.rawDeliveryIndex < 0 ? null : row.rawDeliveryIndex,
        sessionId: row.sessionId,
        fileName: row.fileName,
        sha256: row.sha256,
        actorUserId: row.actorUserId,
        actorAuthUserId: row.actorAuthUserId,
        status: row.status as PactaExportSyncStatus,
        attemptCount: row.attemptCount,
        lastAttemptAt: row.lastAttemptAt,
        syncedAt: row.syncedAt,
        lastError: row.lastError,
        dispatchBatchId: row.dispatchBatchId,
        batchCode: row.batchCode,
        exportRevision: row.exportRevision,
        attributionStatus: (row.attributionStatus as PactaAttributionStatus | null) ?? null,
        attributionReason: row.attributionReason,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }
    }

upsertPactaExportSyncRecord(
      this: FormDeskRuntimeRepository,
      input: PactaExportSyncUpsertInput,
    ): PactaExportSyncRecord {
      const normalizedIndex = input.deliveryIndex ?? -1
      const now = nowIso()
      const increment = input.attemptIncrement ?? 0
      this.db.prepare(
        `insert into pacta_export_sync_records (
           export_id, side, delivery_index, session_id, file_name, sha256,
           actor_user_id, actor_auth_user_id, status, attempt_count,
           last_attempt_at, synced_at, last_error, dispatch_batch_id, batch_code,
           export_revision, attribution_status, attribution_reason, created_at, updated_at
         ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict(export_id, side, delivery_index) do update set
           session_id = excluded.session_id,
           file_name = excluded.file_name,
           sha256 = coalesce(excluded.sha256, pacta_export_sync_records.sha256),
           actor_auth_user_id = coalesce(excluded.actor_auth_user_id, pacta_export_sync_records.actor_auth_user_id),
           status = excluded.status,
           attempt_count = pacta_export_sync_records.attempt_count + ?,
           last_attempt_at = excluded.last_attempt_at,
           synced_at = coalesce(excluded.synced_at, pacta_export_sync_records.synced_at),
           last_error = excluded.last_error,
           dispatch_batch_id = coalesce(excluded.dispatch_batch_id, pacta_export_sync_records.dispatch_batch_id),
           batch_code = coalesce(excluded.batch_code, pacta_export_sync_records.batch_code),
           export_revision = coalesce(excluded.export_revision, pacta_export_sync_records.export_revision),
           attribution_status = coalesce(excluded.attribution_status, pacta_export_sync_records.attribution_status),
           attribution_reason = excluded.attribution_reason,
           updated_at = excluded.updated_at`,
      ).run(
        input.exportId,
        input.side,
        normalizedIndex,
        input.sessionId,
        input.fileName,
        input.sha256,
        input.actorUserId,
        input.actorAuthUserId,
        input.status,
        increment,
        input.lastAttemptAt,
        input.syncedAt,
        input.lastError,
        input.dispatchBatchId ?? null,
        input.batchCode ?? null,
        input.exportRevision ?? null,
        input.attributionStatus ?? null,
        input.attributionReason ?? null,
        now,
        now,
        increment,
      )
      return this.getPactaExportSyncRecord(input.exportId, input.side, input.deliveryIndex)!
    }

listPendingPactaExportSyncRecords(
      this: FormDeskRuntimeRepository,
      limit = 50,
    ): PactaExportSyncRecord[] {
      const rows = this.db.prepare(
        `select
           export_id as exportId,
           side,
           delivery_index as rawDeliveryIndex,
           session_id as sessionId,
           file_name as fileName,
           sha256,
           actor_user_id as actorUserId,
           actor_auth_user_id as actorAuthUserId,
           status,
           attempt_count as attemptCount,
           last_attempt_at as lastAttemptAt,
           synced_at as syncedAt,
           last_error as lastError,
           dispatch_batch_id as dispatchBatchId,
           batch_code as batchCode,
           export_revision as exportRevision,
           attribution_status as attributionStatus,
           attribution_reason as attributionReason,
           created_at as createdAt,
           updated_at as updatedAt
         from pacta_export_sync_records
         where status = 'pending'
         order by created_at asc, export_id asc, case when side = 'pickup' then 0 else 1 end asc, delivery_index asc
         limit ?`,
      ).all(limit) as Array<
        Omit<PactaExportSyncRecord, 'deliveryIndex' | 'status' | 'attributionStatus'> & {
          rawDeliveryIndex: number
          status: string
          attributionStatus: string | null
        }
      >
      return rows.map((row) => ({
        exportId: row.exportId,
        side: row.side,
        deliveryIndex: row.rawDeliveryIndex < 0 ? null : row.rawDeliveryIndex,
        sessionId: row.sessionId,
        fileName: row.fileName,
        sha256: row.sha256,
        actorUserId: row.actorUserId,
        actorAuthUserId: row.actorAuthUserId,
        status: row.status as PactaExportSyncStatus,
        attemptCount: row.attemptCount,
        lastAttemptAt: row.lastAttemptAt,
        syncedAt: row.syncedAt,
        lastError: row.lastError,
        dispatchBatchId: row.dispatchBatchId,
        batchCode: row.batchCode,
        exportRevision: row.exportRevision,
        attributionStatus: (row.attributionStatus as PactaAttributionStatus | null) ?? null,
        attributionReason: row.attributionReason,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }))
    }

listPactaExportSyncSummary(this: FormDeskRuntimeRepository): PactaExportSyncSummary {
      const counts = this.db.prepare(
        `select status, count(*) as count from pacta_export_sync_records group by status`,
      ).all() as Array<{ status: string; count: number }>
      const countByStatus = new Map(counts.map((c) => [c.status, Number(c.count)]))
      const recentPending = this.listPendingPactaExportSyncRecords(20).map((row) => ({
        exportId: row.exportId,
        side: row.side,
        deliveryIndex: row.deliveryIndex,
        sessionId: row.sessionId,
        fileName: row.fileName,
        status: row.status,
        attemptCount: row.attemptCount,
        lastAttemptAt: row.lastAttemptAt,
        lastError: row.lastError,
      }))
      return {
        pendingCount: countByStatus.get('pending') ?? 0,
        syncedCount: countByStatus.get('synced') ?? 0,
        skippedCount: countByStatus.get('skipped') ?? 0,
        recentPending,
      }
    }
}
