import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import {
  CONTRACT_KIND_TO_LABEL,
  createFolioContract,
  DOCUMENT_NATURE_TO_LABEL,
  getFolioContract,
  isAutoNumberKind,
  LABEL_TO_CONTRACT_KIND,
  LABEL_TO_DOCUMENT_NATURE,
  listFolioContracts,
  nextFolioCode,
  saveAndUpsertFolioFile,
  syncSequencesToMax,
  updateFolioContract,
  upsertFolioContractProductQuotas,
  type DownstreamViewerScope,
  type FolioContract,
  type FolioContractProductQuotaInput,
  type FolioCurrency,
} from '@trada/core-db/folio-master'
import {
  ensureCoreSchema,
  FOLIO_CORE_SUPPLIER_SUBTYPES,
  FOLIO_SUPPLIER_SUBTYPE_FIELD,
} from '@trada/core-db/folio-read'
import { getContractFulfillmentProgress, type PactaContractFulfillmentProgress } from '@trada/core-db/pacta-fulfillment'
import {
  catalogFor,
  normalizeFields,
  type AttachmentValue,
  type CatalogFields,
  type RecordKind,
} from './catalog.js'
import {
  CAPABILITY_CATALOG,
  effectiveCapabilityKeys,
  type CapabilityActor,
  type CapabilityState,
} from './capabilityPermissions.js'
import { HttpError } from './httpError.js'
import type {
  ContactInput,
  ContactRevision,
  CreateRecordInput,
  FolioContact,
  FolioRecord,
  RecordChange,
  RecordChangePage,
  RecordChangeQuery,
  RecordRevision,
  UpdateRecordInput,
} from './types.js'

const EDITABLE_CAPABILITIES = CAPABILITY_CATALOG.filter((item) => !item.adminOnly).map((item) => item.key)

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') return value
  return new Date().toISOString()
}

function recordLabel(kind: RecordKind, fields: CatalogFields): string {
  const catalog = catalogFor(kind, true)
  const val = fields[catalog.nameField]
  return typeof val === 'string' && val.trim() ? val.trim() : '未命名资料'
}

export function contractToFolioRecord(contract: FolioContract): FolioRecord {
  const fields: CatalogFields = {
    合同名称: contract.title,
    合同类型: CONTRACT_KIND_TO_LABEL[contract.contractKind] ?? '采购合同',
    合同种类: DOCUMENT_NATURE_TO_LABEL[contract.documentNature] ?? '正式合同',
    我方主体: contract.ownEntityIds,
    签约相对方: contract.counterpartyEntityIds,
    签约角色摘要: contract.partyRolesSummary,
    客户集团: contract.customerGroupId ? [contract.customerGroupId] : [],
    涉及产品: contract.productIds,
    前序合同: contract.parentContractId ? [contract.parentContractId] : [],
    签署日期: contract.signedDate,
    约定生效日: contract.effectiveDate,
    合同到期日: contract.expiryDate,
    币种: contract.currency,
    合同约定金额: contract.totalAmount,
    合同原件: contract.files.map((f): AttachmentValue => ({
      fileToken: f.id,
      name: f.fileName,
      size: f.byteSize,
      type: f.mimeType,
    })),
    备注: contract.notes,
    资料状态: contract.status === 'deleted' ? '已删除' : contract.status === 'archived' ? '归档' : '正常',
  }

  return {
    id: contract.id,
    kind: 'contracts',
    code: contract.code,
    fields,
    version: contract.version,
    createdAt: contract.createdAt,
    updatedAt: contract.updatedAt,
    syncStatus: 'synced',
    availability: contract.status === 'deleted' ? 'deleted' : contract.status === 'archived' ? 'archived' : 'available',
    deletedAt: contract.deletedAt ?? null,
    purgeAt: contract.purgeAt ?? null,
    deletedByDisplayName: contract.deletedByDisplayName ?? null,
    preDeleteStatus: contract.preDeleteStatus ?? null,
    createdByAuthUserId: contract.createdByAuthUserId ?? null,
    createdByDisplayName: contract.createdByDisplayName ?? null,
    readonlyFields: [],
  }
}

export interface PostgresFolioOptions {
  storageDir: string
}

export class PostgresFolioRepository {
  readonly unifiedProducts = true
  private readonly storageDir: string

  constructor(
    readonly pool: Pool,
    options: PostgresFolioOptions,
  ) {
    this.storageDir = options.storageDir
    mkdirSync(this.storageDir, { recursive: true })
  }

  async init(): Promise<void> {
    await ensureCoreSchema(this.pool)
    await syncSequencesToMax(this.pool)
  }

  async close(): Promise<void> {
    await this.pool.end()
  }

  private async withTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const result = await fn(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }

  async getCapabilityState(authUserId: string, isPlatformAdmin = false): Promise<CapabilityState> {
    const row = (
      await this.pool.query<QueryResultRow & { deny: string[] }>(
        `SELECT deny FROM folio.capability_overrides WHERE auth_user_id = $1`,
        [authUserId],
      )
    ).rows[0]
    const denied = Array.isArray(row?.deny) ? row.deny.filter((k) => EDITABLE_CAPABILITIES.includes(k)) : []
    return {
      catalog: CAPABILITY_CATALOG,
      defaultPermissionKeys: isPlatformAdmin ? CAPABILITY_CATALOG.map((item) => item.key) : EDITABLE_CAPABILITIES,
      effectivePermissionKeys: effectiveCapabilityKeys(denied, isPlatformAdmin),
      deniedKeys: denied,
      version: row ? 1 : 0,
      locked: isPlatformAdmin,
    }
  }

  private async writeAuditLog(
    executor: Pick<Pool, 'query'>,
    input: {
      actorAuthUserId: string
      actorDisplayName?: string | null
      action: string
      targetType: string
      targetId: string
      details?: Record<string, unknown>
    },
  ): Promise<void> {
    await executor.query(
      `INSERT INTO folio.audit_logs (
        id, actor_auth_user_id, actor_display_name, action, target_type, target_id, details
      ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        randomUUID(),
        input.actorAuthUserId,
        input.actorDisplayName ?? null,
        input.action,
        input.targetType,
        input.targetId,
        JSON.stringify(input.details ?? {}),
      ],
    )
  }

  async setCapabilityState(authUserId: string, input: unknown): Promise<CapabilityState> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, '权限设置格式无效')
    const data = input as Record<string, unknown>
    if (data.targetIsPlatformAdmin === true) throw new HttpError(409, '平台管理员权限不能单独取消')
    const denied = Array.isArray(data.deniedKeys)
      ? data.deniedKeys.filter((k): k is string => typeof k === 'string' && EDITABLE_CAPABILITIES.includes(k))
      : []
    const actorAuthUserId = typeof data.actorAuthUserId === 'string' && data.actorAuthUserId.trim()
      ? data.actorAuthUserId.trim()
      : 'platform-admin'
    await this.withTx(async (client) => {
      await client.query(
        `INSERT INTO folio.capability_overrides (auth_user_id, allow, deny, updated_at)
         VALUES ($1, '[]'::jsonb, $2::jsonb, now())
         ON CONFLICT (auth_user_id) DO UPDATE SET deny = EXCLUDED.deny, updated_at = now()`,
        [authUserId, JSON.stringify(denied)],
      )
      await this.writeAuditLog(client, {
        actorAuthUserId,
        action: 'update_capabilities',
        targetType: 'capability_override',
        targetId: authUserId,
        details: { deniedKeys: denied },
      })
    })
    return this.getCapabilityState(authUserId, false)
  }

  async allowsCapability(actor: CapabilityActor, key: string): Promise<boolean> {
    const state = await this.getCapabilityState(actor.authUserId, actor.isPlatformAdmin)
    return state.effectivePermissionKeys.includes(key)
  }

  async assertCapability(actor: CapabilityActor, key: string): Promise<void> {
    if (!(await this.allowsCapability(actor, key))) {
      throw new HttpError(403, '当前账号没有此操作权限')
    }
  }

  async getCatalogGrouping(kind: string): Promise<string> {
    const row = (
      await this.pool.query<QueryResultRow & { field: string }>(
        `SELECT field FROM folio.catalog_groupings WHERE kind = $1`,
        [kind],
      )
    ).rows[0]
    return row?.field ?? ''
  }

  async setCatalogGrouping(kind: string, field: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO folio.catalog_groupings (kind, field, updated_at)
       VALUES ($1, $2, now())
       ON CONFLICT (kind) DO UPDATE SET field = EXCLUDED.field, updated_at = now()`,
      [kind, field],
    )
  }

  async listSupplierSubtypes(): Promise<string[]> {
    const rows = (
      await this.pool
        .query<QueryResultRow & { option_value: string }>(
          `SELECT option_value
           FROM folio.field_options
           WHERE kind = 'entities' AND field_name = $1
           ORDER BY is_core DESC, sort_order ASC, created_at ASC, option_value ASC`,
          [FOLIO_SUPPLIER_SUBTYPE_FIELD],
        )
        .catch(() => ({ rows: [] as Array<{ option_value: string }> }))
    ).rows
    const custom = rows
      .map((row) => row.option_value.trim())
      .filter((val) => val.length > 0 && !(FOLIO_CORE_SUPPLIER_SUBTYPES as readonly string[]).includes(val))
    return [...FOLIO_CORE_SUPPLIER_SUBTYPES, ...new Set(custom)]
  }

  async addSupplierSubtype(
    rawValue: unknown,
    actor: { actorAuthUserId: string; actorDisplayName?: string | null },
  ): Promise<{ option: string; options: string[]; created: boolean }> {
    const trimmed = typeof rawValue === 'string' ? rawValue.trim().replace(/\s+/g, ' ') : ''
    if (!trimmed) throw new HttpError(400, '供应商细分名称不能为空')
    if (trimmed.length > 24) throw new HttpError(400, '供应商细分名称不能超过 24 个字符')
    if (/[,，;；/\\\r\n\t]/.test(trimmed)) throw new HttpError(400, '供应商细分名称不能包含分隔符或换行')
    const normalized = trimmed.toLocaleLowerCase()

    let option = trimmed
    let created = false
    try {
      await this.pool.query(
        `INSERT INTO folio.field_options (
           kind, field_name, option_value, normalized_value, is_core, sort_order, created_by_auth_user_id, created_by_display_name
         )
         VALUES ('entities', $1, $2, $3, false, 100, $4, $5)`,
        [FOLIO_SUPPLIER_SUBTYPE_FIELD, trimmed, normalized, actor.actorAuthUserId, actor.actorDisplayName ?? null],
      )
      created = true
      await this.writeAuditLog(this.pool, {
        actorAuthUserId: actor.actorAuthUserId,
        actorDisplayName: actor.actorDisplayName ?? null,
        action: 'field_option.created',
        targetType: 'supplier_subtypes',
        targetId: trimmed,
        details: { kind: 'entities', fieldName: FOLIO_SUPPLIER_SUBTYPE_FIELD, optionValue: trimmed },
      })
    } catch (error: unknown) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code) : ''
      if (code !== '23505') throw error
      const existingRow = (
        await this.pool.query<QueryResultRow & { option_value: string }>(
          `SELECT option_value
           FROM folio.field_options
           WHERE kind = 'entities' AND field_name = $1 AND normalized_value = $2
           LIMIT 1`,
          [FOLIO_SUPPLIER_SUBTYPE_FIELD, normalized],
        )
      ).rows[0]
      option = existingRow?.option_value ?? trimmed
      created = false
    }
    const options = await this.listSupplierSubtypes()
    return { option, options, created }
  }

  async getBootstrapWatermark(): Promise<string> {
    const [recordsRes, contractsRes, filesRes, optionsRes] = await Promise.all([
      this.pool.query<QueryResultRow & {
        cnt: number | string
        version_sum: number | string
        max_updated: Date | string | null
      }>(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(version), 0) AS version_sum, MAX(updated_at) AS max_updated
         FROM folio.records
         WHERE kind <> 'contracts'`,
      ),
      this.pool.query<QueryResultRow & {
        cnt: number | string
        version_sum: number | string
        max_updated: Date | string | null
      }>(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(version), 0) AS version_sum, MAX(updated_at) AS max_updated
         FROM folio.contracts
         WHERE status <> 'deleted' OR deleted_at > now() - interval '30 days'`,
      ),
      this.pool.query<QueryResultRow & { cnt: number | string }>(
        `SELECT COUNT(*)::int AS cnt FROM folio.contract_files`,
      ),
      this.pool
        .query<QueryResultRow & { cnt: number | string; max_created: Date | string | null }>(
          `SELECT COUNT(*)::int AS cnt, MAX(created_at) AS max_created FROM folio.field_options`,
        )
        .catch(() => ({ rows: [{ cnt: 0, max_created: null }] })),
    ])

    const rec = recordsRes.rows[0]
    const con = contractsRes.rows[0]
    const fil = filesRes.rows[0]
    const opt = optionsRes.rows[0]

    return JSON.stringify([
      Number(rec?.cnt ?? 0),
      String(rec?.version_sum ?? '0'),
      rec?.max_updated ? toIso(rec.max_updated) : '',
      Number(con?.cnt ?? 0),
      String(con?.version_sum ?? '0'),
      con?.max_updated ? toIso(con.max_updated) : '',
      Number(fil?.cnt ?? 0),
      Number(opt?.cnt ?? 0),
      opt?.max_created ? toIso(opt.max_created) : '',
    ])
  }

  async listRecords(): Promise<FolioRecord[]> {
    const [recordRows, contracts] = await Promise.all([
      this.pool.query<QueryResultRow & {
        id: string
        kind: RecordKind
        code: string | null
        fields: CatalogFields
        version: number
        availability: 'available' | 'archived'
        created_at: Date | string
        updated_at: Date | string
      }>(
        `SELECT id, kind, code, fields, version, availability, created_at, updated_at
         FROM folio.records
         WHERE kind <> 'contracts'
         ORDER BY updated_at DESC, id ASC`,
      ),
      listFolioContracts(this.pool, { includeDeleted: true }),
    ])

    const records = recordRows.rows.map((row): FolioRecord => ({
      id: row.id,
      kind: row.kind,
      code: row.code,
      fields: row.fields ?? {},
      version: Number(row.version),
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
      syncStatus: 'synced',
      availability: row.availability === 'archived' ? 'archived' : 'available',
      readonlyFields: [],
    }))

    return [...records, ...contracts.map(contractToFolioRecord)]
  }

  async getRecord(kind: RecordKind, id: string): Promise<FolioRecord> {
    if (kind === 'contracts') {
      const contract = await getFolioContract(this.pool, id, { includeDeleted: true })
      if (!contract) throw new HttpError(404, '合同不存在')
      return contractToFolioRecord(contract)
    }

    const row = (
      await this.pool.query<QueryResultRow & {
        id: string
        kind: RecordKind
        code: string | null
        fields: CatalogFields
        version: number
        availability: 'available' | 'archived'
        created_at: Date | string
        updated_at: Date | string
      }>(`SELECT * FROM folio.records WHERE kind = $1 AND id = $2`, [kind, id])
    ).rows[0]

    if (!row) throw new HttpError(404, '资料不存在')
    return {
      id: row.id,
      kind: row.kind,
      code: row.code,
      fields: row.fields ?? {},
      version: Number(row.version),
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
      syncStatus: 'synced',
      availability: row.availability === 'archived' ? 'archived' : 'available',
      readonlyFields: [],
    }
  }

  async getContractFulfillment(contractId: string): Promise<PactaContractFulfillmentProgress> {
    const progress = await getContractFulfillmentProgress(this.pool, contractId)
    if (!progress) throw new HttpError(404, '合同不存在')
    return progress
  }

  async updateContractQuotas(
    contractId: string,
    quotas: FolioContractProductQuotaInput[],
    actor: { actorAuthUserId: string; actorDisplayName?: string | null },
  ): Promise<PactaContractFulfillmentProgress> {
    return this.withTx(async (client) => {
      try {
        await upsertFolioContractProductQuotas(client, contractId, quotas, { replace: false })
      } catch (error) {
        const msg = error instanceof Error ? error.message : '更新合同产品额度失败'
        if (msg.includes('不存在')) throw new HttpError(404, msg)
        throw new HttpError(400, msg)
      }
      await this.writeAuditLog(client, {
        actorAuthUserId: actor.actorAuthUserId,
        actorDisplayName: actor.actorDisplayName ?? null,
        action: 'contract.quotas_updated',
        targetType: 'contracts',
        targetId: contractId,
        details: { productCount: quotas.length },
      })
      const progress = await getContractFulfillmentProgress(client, contractId)
      if (!progress) throw new HttpError(404, '合同不存在')
      return progress
    })
  }

  async createRecord(input: CreateRecordInput): Promise<FolioRecord> {
    const supplierSubtypes = input.kind === 'entities' ? await this.listSupplierSubtypes() : undefined
    const normalized = normalizeFields(input.kind, input.fields, true, false, { supplierSubtypes })

    if (input.kind === 'contracts') {
      return this.withTx(async (client) => {
        const ownEntityIds = Array.isArray(normalized['我方主体']) ? (normalized['我方主体'] as string[]) : []
        const counterpartyEntityIds = Array.isArray(normalized['签约相对方']) ? (normalized['签约相对方'] as string[]) : []
        const groupIds = Array.isArray(normalized['客户集团']) ? (normalized['客户集团'] as string[]) : []
        const productIds = Array.isArray(normalized['涉及产品']) ? (normalized['涉及产品'] as string[]) : []
        const parentIds = Array.isArray(normalized['前序合同']) ? (normalized['前序合同'] as string[]) : []
        const files = Array.isArray(normalized['合同原件']) ? (normalized['合同原件'] as AttachmentValue[]) : []

        const contract = await createFolioContract(client, {
          code: input.code ?? null,
          title: String(normalized['合同名称'] ?? ''),
          contractKind: LABEL_TO_CONTRACT_KIND[String(normalized['合同类型'] ?? '采购合同')] ?? 'purchase',
          documentNature: LABEL_TO_DOCUMENT_NATURE[String(normalized['合同种类'] ?? '正式合同')] ?? 'formal',
          ownEntityIds,
          counterpartyEntityIds,
          partyRolesSummary: typeof normalized['签约角色摘要'] === 'string' ? normalized['签约角色摘要'] : null,
          customerGroupId: groupIds[0] ?? null,
          productIds,
          parentContractId: parentIds[0] ?? null,
          signedDate: typeof normalized['签署日期'] === 'string' ? normalized['签署日期'] : null,
          effectiveDate: typeof normalized['约定生效日'] === 'string' ? normalized['约定生效日'] : null,
          expiryDate: typeof normalized['合同到期日'] === 'string' ? normalized['合同到期日'] : null,
          currency: typeof normalized['币种'] === 'string' ? (normalized['币种'] as FolioCurrency) : null,
          totalAmount: typeof normalized['合同约定金额'] === 'number' ? normalized['合同约定金额'] : null,
          status: normalized['资料状态'] === '归档' ? 'archived' : 'active',
          notes: typeof normalized['备注'] === 'string' ? normalized['备注'] : null,
          fileIds: files.map((f) => f.fileToken),
          actorAuthUserId: input.actorAuthUserId,
          actorDisplayName: input.actorDisplayName ?? null,
        })
        await this.writeAuditLog(client, {
          actorAuthUserId: input.actorAuthUserId,
          actorDisplayName: input.actorDisplayName ?? null,
          action: 'record.created',
          targetType: 'contracts',
          targetId: contract.id,
          details: { code: contract.code, version: contract.version },
        })
        return contractToFolioRecord(contract)
      })
    }

    return this.withTx(async (client) => {
      const id = randomUUID()
      const code = input.code?.trim() || (isAutoNumberKind(input.kind) ? await nextFolioCode(client, input.kind) : null)
      const availability = normalized['资料状态'] === '归档' ? 'archived' : 'available'
      const inserted = (
        await client.query<QueryResultRow & { created_at: Date | string; updated_at: Date | string }>(
          `INSERT INTO folio.records (id, kind, code, fields, version, availability)
           VALUES ($1, $2, $3, $4::jsonb, 1, $5)
           RETURNING created_at, updated_at`,
          [id, input.kind, code, JSON.stringify(normalized), availability],
        )
      ).rows[0]!

      await client.query(
        `INSERT INTO folio.record_revisions (id, record_id, version, fields, code, availability, source, actor_auth_user_id)
         VALUES ($1, $2, 1, $3::jsonb, $4, $5, 'folio', $6)`,
        [randomUUID(), id, JSON.stringify(normalized), code, availability, input.actorAuthUserId],
      )

      await client.query(
        `INSERT INTO folio.record_changes (
          id, record_id, kind, code, label, version, action, origin_system,
          actor_auth_user_id, actor_display_name, field_changes, evidence
        ) VALUES ($1, $2, $3, $4, $5, 1, 'created', 'folio', $6, $7, '[]'::jsonb, '{"kind":"local","exactFieldEvidence":true}'::jsonb)`,
        [
          randomUUID(),
          id,
          input.kind,
          code,
          recordLabel(input.kind, normalized),
          input.actorAuthUserId,
          input.actorDisplayName ?? null,
        ],
      )

      await this.writeAuditLog(client, {
        actorAuthUserId: input.actorAuthUserId,
        actorDisplayName: input.actorDisplayName ?? null,
        action: 'record.created',
        targetType: input.kind,
        targetId: id,
        details: { code, version: 1 },
      })

      return {
        id,
        kind: input.kind,
        code,
        fields: normalized,
        version: 1,
        createdAt: toIso(inserted.created_at),
        updatedAt: toIso(inserted.updated_at),
        syncStatus: 'synced',
        availability,
        readonlyFields: [],
      }
    })
  }

  async updateRecord(input: UpdateRecordInput): Promise<FolioRecord> {
    const supplierSubtypes = input.kind === 'entities' ? await this.listSupplierSubtypes() : undefined
    const normalized = normalizeFields(input.kind, input.fields, true, true, { supplierSubtypes })

    if (input.kind === 'contracts') {
      return this.withTx(async (client) => {
        const ownEntityIds = Array.isArray(normalized['我方主体']) ? (normalized['我方主体'] as string[]) : []
        const counterpartyEntityIds = Array.isArray(normalized['签约相对方']) ? (normalized['签约相对方'] as string[]) : []
        const groupIds = Array.isArray(normalized['客户集团']) ? (normalized['客户集团'] as string[]) : []
        const productIds = Array.isArray(normalized['涉及产品']) ? (normalized['涉及产品'] as string[]) : []
        const parentIds = Array.isArray(normalized['前序合同']) ? (normalized['前序合同'] as string[]) : []
        const files = Array.isArray(normalized['合同原件']) ? (normalized['合同原件'] as AttachmentValue[]) : []

        try {
          const updated = await updateFolioContract(client, input.id, {
            expectedVersion: input.expectedVersion,
            title: String(normalized['合同名称'] ?? ''),
            contractKind: LABEL_TO_CONTRACT_KIND[String(normalized['合同类型'] ?? '采购合同')] ?? 'purchase',
            documentNature: LABEL_TO_DOCUMENT_NATURE[String(normalized['合同种类'] ?? '正式合同')] ?? 'formal',
            ownEntityIds,
            counterpartyEntityIds,
            partyRolesSummary: typeof normalized['签约角色摘要'] === 'string' ? normalized['签约角色摘要'] : null,
            customerGroupId: groupIds[0] ?? null,
            productIds,
            parentContractId: parentIds[0] ?? null,
            signedDate: typeof normalized['签署日期'] === 'string' ? normalized['签署日期'] : null,
            effectiveDate: typeof normalized['约定生效日'] === 'string' ? normalized['约定生效日'] : null,
            expiryDate: typeof normalized['合同到期日'] === 'string' ? normalized['合同到期日'] : null,
            currency: typeof normalized['币种'] === 'string' ? (normalized['币种'] as FolioCurrency) : null,
            totalAmount: typeof normalized['合同约定金额'] === 'number' ? normalized['合同约定金额'] : null,
            status: normalized['资料状态'] === '归档' ? 'archived' : 'active',
            notes: typeof normalized['备注'] === 'string' ? normalized['备注'] : null,
            fileIds: files.map((f) => f.fileToken),
            actorAuthUserId: input.actorAuthUserId,
            actorDisplayName: input.actorDisplayName ?? null,
          })
          await this.writeAuditLog(client, {
            actorAuthUserId: input.actorAuthUserId,
            actorDisplayName: input.actorDisplayName ?? null,
            action: 'record.updated',
            targetType: 'contracts',
            targetId: updated.id,
            details: { code: updated.code, version: updated.version },
          })
          return contractToFolioRecord(updated)
        } catch (error) {
          const msg = error instanceof Error ? error.message : '更新合同失败'
          if (msg.includes('不存在')) throw new HttpError(404, msg)
          if (msg.includes('修改')) throw new HttpError(409, msg)
          throw new HttpError(400, msg)
        }
      })
    }

    return this.withTx(async (client) => {
      const existing = (
        await client.query<QueryResultRow & {
          id: string
          code: string | null
          fields: CatalogFields
          version: number
          availability: 'available' | 'archived'
          created_at: Date | string
        }>(`SELECT * FROM folio.records WHERE kind = $1 AND id = $2 FOR UPDATE`, [input.kind, input.id])
      ).rows[0]

      if (!existing) throw new HttpError(404, '资料不存在')
      if (Number(existing.version) !== input.expectedVersion) {
        throw new HttpError(409, '资料已被其他人修改，请刷新后重试')
      }

      const nextVersion = Number(existing.version) + 1
      const availability = normalized['资料状态'] === '归档' ? 'archived' : 'available'
      const updated = (
        await client.query<QueryResultRow & { updated_at: Date | string }>(
          `UPDATE folio.records
           SET fields = $3::jsonb, version = $4, availability = $5, updated_at = now()
           WHERE kind = $1 AND id = $2
           RETURNING updated_at`,
          [input.kind, input.id, JSON.stringify(normalized), nextVersion, availability],
        )
      ).rows[0]!

      await client.query(
        `INSERT INTO folio.record_revisions (id, record_id, version, fields, code, availability, source, actor_auth_user_id)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6, 'folio', $7)`,
        [randomUUID(), input.id, nextVersion, JSON.stringify(normalized), existing.code, availability, input.actorAuthUserId],
      )

      await client.query(
        `INSERT INTO folio.record_changes (
          id, record_id, kind, code, label, version, action, origin_system,
          actor_auth_user_id, actor_display_name, field_changes, evidence
        ) VALUES ($1, $2, $3, $4, $5, $6, 'updated', 'folio', $7, $8, '[]'::jsonb, '{"kind":"local","exactFieldEvidence":true}'::jsonb)`,
        [
          randomUUID(),
          input.id,
          input.kind,
          existing.code,
          recordLabel(input.kind, normalized),
          nextVersion,
          input.actorAuthUserId,
          input.actorDisplayName ?? null,
        ],
      )

      await this.writeAuditLog(client, {
        actorAuthUserId: input.actorAuthUserId,
        actorDisplayName: input.actorDisplayName ?? null,
        action: 'record.updated',
        targetType: input.kind,
        targetId: input.id,
        details: { code: existing.code, version: nextVersion },
      })

      return {
        id: input.id,
        kind: input.kind,
        code: existing.code,
        fields: normalized,
        version: nextVersion,
        createdAt: toIso(existing.created_at),
        updatedAt: toIso(updated.updated_at),
        syncStatus: 'synced',
        availability,
        readonlyFields: [],
      }
    })
  }

  async listRecordRevisions(kind: RecordKind, id: string): Promise<RecordRevision[]> {
    await this.getRecord(kind, id)
    const rows = (
      await this.pool.query<QueryResultRow & {
        record_id: string
        version: number
        fields: CatalogFields
        code: string | null
        availability: 'available' | 'archived'
        source: string
        actor_auth_user_id: string
        created_at: Date | string
      }>(`SELECT * FROM folio.record_revisions WHERE record_id = $1 ORDER BY version DESC`, [id])
    ).rows
    return rows.map((row) => ({
      recordId: row.record_id,
      version: Number(row.version),
      fields: row.fields ?? {},
      externalId: null,
      code: row.code,
      availability: row.availability,
      source: row.source,
      actorAuthUserId: row.actor_auth_user_id,
      createdAt: toIso(row.created_at),
    }))
  }

  async listRecordChanges(kind: RecordKind, id: string): Promise<RecordChange[]> {
    const page = await this.listHistory({ kind, recordId: id, limit: 100 })
    return page.changes
  }

  async listHistory(query: RecordChangeQuery = {}): Promise<RecordChangePage> {
    const conditions: string[] = []
    const params: unknown[] = []
    let idx = 1
    if (query.kind) {
      conditions.push(`kind = $${idx++}`)
      params.push(query.kind)
    }
    if (query.recordId) {
      conditions.push(`record_id = $${idx++}`)
      params.push(query.recordId)
    }
    if (query.source) {
      conditions.push(`origin_system = $${idx++}`)
      params.push(query.source)
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 200)
    const rows = (
      await this.pool.query<QueryResultRow & {
        id: string
        record_id: string
        kind: RecordKind
        code: string | null
        label: string
        version: number | null
        action: RecordChange['action']
        origin_system: RecordChange['origin']['system']
        origin_app: string | null
        actor_auth_user_id: string | null
        actor_display_name: string | null
        occurred_at: Date | string | null
        detected_at: Date | string
        field_changes: RecordChange['fieldChanges']
        evidence: RecordChange['evidence']
      }>(`SELECT * FROM folio.record_changes ${where} ORDER BY detected_at DESC, id DESC LIMIT ${limit}`, params)
    ).rows

    const changes: RecordChange[] = rows.map((row) => ({
      id: row.id,
      recordId: row.record_id,
      kind: row.kind,
      record: { id: row.record_id, kind: row.kind, code: row.code, label: row.label },
      version: row.version == null ? undefined : Number(row.version),
      action: row.action,
      origin: { system: row.origin_system, ...(row.origin_app ? { app: row.origin_app } : {}) },
      actor: {
        ...(row.actor_auth_user_id ? { authUserId: row.actor_auth_user_id } : {}),
        displayName: row.actor_display_name,
      },
      occurredAt: row.occurred_at ? toIso(row.occurred_at) : null,
      detectedAt: toIso(row.detected_at),
      fieldChanges: Array.isArray(row.field_changes) ? row.field_changes : [],
      evidence: row.evidence ?? { kind: 'local', exactFieldEvidence: true },
    }))

    return { changes }
  }

  async listReferences(targetId: string): Promise<Array<{ id: string; kind: RecordKind; code: string | null; label: string }>> {
    const all = await this.listRecords()
    const refs: Array<{ id: string; kind: RecordKind; code: string | null; label: string }> = []
    for (const record of all) {
      if (record.id === targetId) continue
      const catalog = catalogFor(record.kind, true)
      const linked = catalog.fields.some((f) => {
        if (f.type !== 'link') return false
        const val = record.fields[f.name]
        return Array.isArray(val) && (val as unknown[]).includes(targetId)
      })
      if (linked) {
        refs.push({ id: record.id, kind: record.kind, code: record.code, label: recordLabel(record.kind, record.fields) })
      }
    }
    return refs
  }

  async listContacts(entityId?: string): Promise<FolioContact[]> {
    const rows = entityId
      ? (await this.pool.query<QueryResultRow & Record<string, unknown>>(`SELECT * FROM folio.contacts WHERE entity_id = $1 ORDER BY updated_at DESC`, [entityId])).rows
      : (await this.pool.query<QueryResultRow & Record<string, unknown>>(`SELECT * FROM folio.contacts ORDER BY updated_at DESC`)).rows
    return rows.map((row) => ({
      id: String(row.id),
      entityId: String(row.entity_id),
      name: String(row.name),
      phone: String(row.phone ?? ''),
      rolePhones: Array.isArray(row.role_phones) ? (row.role_phones as FolioContact['rolePhones']) : [],
      status: row.status === '归档' ? '归档' : '正常',
      version: Number(row.version ?? 1),
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
    }))
  }

  async listContactRevisions(contactId: string): Promise<ContactRevision[]> {
    const rows = (
      await this.pool.query<QueryResultRow & Record<string, unknown>>(
        `SELECT * FROM folio.contact_revisions WHERE contact_id = $1 ORDER BY recorded_at DESC`,
        [contactId],
      )
    ).rows
    return rows.map((row) => ({
      contact: row.snapshot as FolioContact,
      actorAuthUserId: String(row.actor_auth_user_id),
      actorDisplayName: row.actor_display_name ? String(row.actor_display_name) : null,
      recordedAt: toIso(row.recorded_at),
    }))
  }

  async createContact(input: ContactInput): Promise<FolioContact> {
    if (!input.entityId?.trim()) throw new HttpError(400, '所属主体为必填项')
    if (!input.name?.trim()) throw new HttpError(400, '联系人姓名为必填项')
    return this.withTx(async (client) => {
      const id = randomUUID()
      const rolePhones = Array.isArray(input.rolePhones) ? input.rolePhones : []
      const row = (
        await client.query<QueryResultRow & { created_at: Date | string; updated_at: Date | string }>(
          `INSERT INTO folio.contacts (id, entity_id, name, phone, role_phones, status, version)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6, 1)
           RETURNING created_at, updated_at`,
          [id, input.entityId.trim(), input.name.trim(), input.phone?.trim() ?? '', JSON.stringify(rolePhones), input.status === '归档' ? '归档' : '正常'],
        )
      ).rows[0]!
      const contact: FolioContact = {
        id,
        entityId: input.entityId.trim(),
        name: input.name.trim(),
        phone: input.phone?.trim() ?? '',
        rolePhones: rolePhones as FolioContact['rolePhones'],
        status: input.status === '归档' ? '归档' : '正常',
        version: 1,
        createdAt: toIso(row.created_at),
        updatedAt: toIso(row.updated_at),
      }
      await client.query(
        `INSERT INTO folio.contact_revisions (id, contact_id, snapshot, actor_auth_user_id, actor_display_name)
         VALUES ($1, $2, $3::jsonb, $4, $5)`,
        [randomUUID(), id, JSON.stringify(contact), input.actorAuthUserId, input.actorDisplayName ?? null],
      )
      await this.writeAuditLog(client, {
        actorAuthUserId: input.actorAuthUserId,
        actorDisplayName: input.actorDisplayName ?? null,
        action: 'contact.created',
        targetType: 'contacts',
        targetId: id,
        details: { entityId: contact.entityId, version: 1 },
      })
      return contact
    })
  }

  async updateContact(id: string, expectedVersion: number, input: ContactInput): Promise<FolioContact> {
    return this.withTx(async (client) => {
      const existing = (
        await client.query<QueryResultRow & { version: number; created_at: Date | string }>(
          `SELECT version, created_at FROM folio.contacts WHERE id = $1 FOR UPDATE`,
          [id],
        )
      ).rows[0]
      if (!existing) throw new HttpError(404, '联系人不存在')
      if (Number(existing.version) !== expectedVersion) throw new HttpError(409, '联系人已被其他人修改，请刷新后重试')
      const nextVersion = Number(existing.version) + 1
      const rolePhones = Array.isArray(input.rolePhones) ? input.rolePhones : []
      const updated = (
        await client.query<QueryResultRow & { updated_at: Date | string }>(
          `UPDATE folio.contacts
           SET entity_id = $2, name = $3, phone = $4, role_phones = $5::jsonb, status = $6, version = $7, updated_at = now()
           WHERE id = $1
           RETURNING updated_at`,
          [id, input.entityId.trim(), input.name.trim(), input.phone?.trim() ?? '', JSON.stringify(rolePhones), input.status === '归档' ? '归档' : '正常', nextVersion],
        )
      ).rows[0]!
      const contact: FolioContact = {
        id,
        entityId: input.entityId.trim(),
        name: input.name.trim(),
        phone: input.phone?.trim() ?? '',
        rolePhones: rolePhones as FolioContact['rolePhones'],
        status: input.status === '归档' ? '归档' : '正常',
        version: nextVersion,
        createdAt: toIso(existing.created_at),
        updatedAt: toIso(updated.updated_at),
      }
      await client.query(
        `INSERT INTO folio.contact_revisions (id, contact_id, snapshot, actor_auth_user_id, actor_display_name)
         VALUES ($1, $2, $3::jsonb, $4, $5)`,
        [randomUUID(), id, JSON.stringify(contact), input.actorAuthUserId, input.actorDisplayName ?? null],
      )
      await this.writeAuditLog(client, {
        actorAuthUserId: input.actorAuthUserId,
        actorDisplayName: input.actorDisplayName ?? null,
        action: 'contact.updated',
        targetType: 'contacts',
        targetId: id,
        details: { entityId: contact.entityId, version: nextVersion },
      })
      return contact
    })
  }

  async uploadAttachment(input: { data: Buffer; name: string; type: string; actorAuthUserId: string }): Promise<AttachmentValue> {
    const sha256 = createHash('sha256').update(input.data).digest('hex')
    const ext = path.extname(input.name).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 16)
    const storageKey = `${sha256}${ext}`

    const file = await saveAndUpsertFolioFile(this.pool, {
      bytes: input.data,
      storageDir: this.storageDir,
      fileName: input.name,
      mimeType: input.type,
      byteSize: input.data.length,
      sha256,
      storageKey,
      ownerAuthUserId: input.actorAuthUserId,
    })

    return {
      fileToken: file.id,
      name: file.fileName,
      size: file.byteSize,
      type: file.mimeType,
    }
  }

  async resolveDownstreamViewerScope(input: {
    authUserId: string
    isPlatformAdmin: boolean
    pactaModuleAllowed: boolean
    richerModuleAllowed: boolean
    richerSubordinateIds: string[]
  }): Promise<DownstreamViewerScope> {
    if (input.isPlatformAdmin) {
      return {
        isPlatformAdmin: true,
        pacta: { allowed: true, canReadFulfillment: true, allCustomerGroups: true, customerGroupIds: [] },
        richer: { allowed: true, globalScope: true, visibleOwnerAuthUserIds: [] },
      }
    }

    const pactaScope = {
      allowed: false,
      canReadFulfillment: false,
      allCustomerGroups: false,
      customerGroupIds: [] as string[],
    }

    if (input.pactaModuleAllowed) {
      try {
        const row = (
          await this.pool.query<
            QueryResultRow & {
              role: string | null
              customer_group_ids: unknown
              permission_overrides_json: unknown
            }
          >(
            `SELECT role, customer_group_ids, permission_overrides_json
             FROM pacta.user_profiles
             WHERE auth_user_id = $1
             LIMIT 1`,
            [input.authUserId],
          )
        ).rows[0]

        if (row) {
          const overrides = (row.permission_overrides_json ?? {}) as { allow?: unknown; deny?: unknown }
          const allow = Array.isArray(overrides.allow) ? overrides.allow.filter((v): v is string => typeof v === 'string') : []
          const deny = new Set(
            Array.isArray(overrides.deny) ? overrides.deny.filter((v): v is string => typeof v === 'string') : [],
          )
          // Pacta default grants fulfillment.read unless explicitly denied; customer_scope.all requires role=admin or explicit allow
          const canReadFulfillment = !deny.has('pacta.fulfillment.read')
          const allCustomerGroups =
            !deny.has('pacta.customer_scope.all') &&
            (row.role === 'admin' || allow.includes('pacta.customer_scope.all'))
          const customerGroupIds = Array.isArray(row.customer_group_ids)
            ? row.customer_group_ids.filter((v): v is string => typeof v === 'string')
            : []
          pactaScope.allowed = true
          pactaScope.canReadFulfillment = canReadFulfillment
          pactaScope.allCustomerGroups = allCustomerGroups
          pactaScope.customerGroupIds = customerGroupIds
        }
      } catch {
        // Fail-closed if pacta.user_profiles is absent or unreadable
      }
    }

    const richerScope = {
      allowed: false,
      globalScope: false,
      visibleOwnerAuthUserIds: [input.authUserId, ...input.richerSubordinateIds],
    }

    if (input.richerModuleAllowed) {
      try {
        const row = (
          await this.pool.query<
            QueryResultRow & {
              role: string | null
              status: string | null
              permission_overrides: unknown
            }
          >(
            `SELECT role, status, permission_overrides
             FROM public.richer_profiles
             WHERE auth_user_id = $1
             LIMIT 1`,
            [input.authUserId],
          )
        ).rows[0]

        if (row && row.status === 'active') {
          const overrides = (row.permission_overrides ?? {}) as { allow?: unknown; deny?: unknown }
          const allow = Array.isArray(overrides.allow) ? overrides.allow.filter((v): v is string => typeof v === 'string') : []
          const deny = new Set(
            Array.isArray(overrides.deny) ? overrides.deny.filter((v): v is string => typeof v === 'string') : [],
          )
          const globalScope =
            !deny.has('data.scope.global') &&
            (row.role === 'admin' || row.role === 'finance' || allow.includes('data.scope.global'))
          richerScope.allowed = true
          richerScope.globalScope = globalScope
        }
      } catch {
        // Fail-closed if public.richer_profiles is absent or unreadable
      }
    }

    return {
      isPlatformAdmin: false,
      pacta: pactaScope,
      richer: richerScope,
    }
  }

  async downloadAttachment(fileToken: string): Promise<{ data: Uint8Array; type: string; name: string }> {
    const row = (
      await this.pool
        .query<QueryResultRow & { id: string; file_name: string; mime_type: string; storage_key: string; asset_purpose?: string }>(
          `SELECT id, file_name, mime_type, storage_key, asset_purpose FROM folio.files WHERE id = $1`,
          [fileToken],
        )
        .catch(() =>
          this.pool.query<QueryResultRow & { id: string; file_name: string; mime_type: string; storage_key: string }>(
            `SELECT id, file_name, mime_type, storage_key FROM folio.files WHERE id = $1`,
            [fileToken],
          ),
        )
    ).rows[0]
    if (!row) throw new HttpError(404, '附件不存在')

    // P0-1: Refuse isolated financial invoice/payment originals via generic Folio attachment download.
    if (row.asset_purpose && row.asset_purpose !== 'general') {
      throw new HttpError(403, '该财务票据附件受权限隔离保护，请通过对应业务入口查看')
    }
    const checkIsolatedRef = async (sql: string) => {
      try {
        const res = await this.pool.query(sql, [row.id])
        return (res.rowCount ?? 0) > 0
      } catch {
        return false
      }
    }
    if (
      (await checkIsolatedRef(`SELECT 1 FROM pacta.invoice_submissions WHERE folio_file_id = $1 LIMIT 1`)) ||
      (await checkIsolatedRef(`SELECT 1 FROM public.ar_ap_invoices WHERE folio_file_id = $1 LIMIT 1`)) ||
      (await checkIsolatedRef(`SELECT 1 FROM public.ar_ap_payments WHERE folio_file_id = $1 LIMIT 1`))
    ) {
      throw new HttpError(403, '该财务票据附件受权限隔离保护，请通过对应业务入口查看')
    }

    const fullPath = path.join(this.storageDir, path.basename(row.storage_key))
    try {
      const data = readFileSync(fullPath)
      return { data, type: row.mime_type, name: row.file_name }
    } catch {
      throw new HttpError(404, '附件文件不存在')
    }
  }
}
