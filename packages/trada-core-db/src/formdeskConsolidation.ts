import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import {
  CONTRACT_KIND_TO_LABEL,
  createFolioContract,
  type FolioContractKind,
} from './contracts.js'
import {
  ensureCoreSchema,
  extractSequenceNumber,
  FOLIO_SEQUENCE_MAP,
  formatFolioCode,
  nextFolioCode,
  syncSequencesToMax,
  type AutoNumberKind,
  type Queryable,
} from './sequences.js'

export type FormdeskConsolidationResource =
  | 'serviceCompanies'
  | 'upstreamCompanies'
  | 'customers'
  | 'products'
  | 'warehouses'
  | 'contracts'

export type ConsolidationAction =
  | 'inserted'
  | 'aligned'
  | 'backfilled'
  | 'aligned-group'
  | 'aligned-archived'
  | 'aligned-stoka-shared'
  | 'conflict'

export interface ConsolidationItemReport {
  resource: FormdeskConsolidationResource
  sourceId: string
  sourceLabel: string
  action: ConsolidationAction
  folioId: string | null
  folioCode: string | null
  folioKind: string | null
  backfilledFields: Record<string, unknown>
  reason?: string
}

export interface ResourceSummary {
  scanned: number
  inserted: number
  aligned: number
  backfilled: number
  skippedArchived: number
  conflicts: number
}

export interface SqliteAlignmentSummary {
  applied: boolean
  bindingsUpserted: number
  productSettingsSynced: number
  warehouseCustomerLinksSynced: number
  contractCustomerLinksSynced: number
  userCustomerPermissionsAligned: number
  signingPresetsAligned: number
  visibilityConfigsAligned: number
  headerPreferencesAligned: number
  productPreferencesAligned: number
  masterDataPreferencesAligned: number
}

export interface FormdeskConsolidationReport {
  dryRun: boolean
  abortedOnConflicts: boolean
  summary: Record<FormdeskConsolidationResource, ResourceSummary>
  conflicts: ConsolidationItemReport[]
  items: ConsolidationItemReport[]
  sqliteAlignment: SqliteAlignmentSummary
  sequenceWatermarks: Record<AutoNumberKind, number>
}

export interface ConsolidateFormdeskOptions {
  /** Path to FormDesk SQLite database (`formdesk.sqlite`). */
  formdeskSqlitePath: string
  /** Target unified Core PostgreSQL pool hosting `folio.*`. */
  pool: Pool
  /**
   * When true, runs strictly read-only (SELECT-only on PG, readOnly on SQLite):
   * never modifies any PG row, never advances PG sequences, never writes SQLite.
   */
  dryRun?: boolean
  /**
   * When true (default when !dryRun), aligns FormDesk SQLite bindings, product settings,
   * warehouse-customer links, contract-customer links, permissions, signing presets, and preferences
   * to Folio stable UUIDs.
   */
  alignSqlite?: boolean
  /** Actor authUserId recorded on Folio revisions/changes. */
  actorAuthUserId?: string
  /** Actor display name recorded on Folio changes. */
  actorDisplayName?: string
}

interface CoreRecordRow {
  id: string
  kind: string
  code: string | null
  version: number
  availability: string
  fields: Record<string, unknown>
}

interface CoreContractRow {
  id: string
  code: string
  title: string
  original_contract_number: string | null
  contract_kind: string
  customer_group_id: string | null
  signed_date: string | Date | null
  notes: string | null
  status: string
  version: number
}

interface SqliteCustomerRow {
  id: string
  name: string
  short_name: string
  pickup_service_company_id?: string | null
  delivery_service_company_id?: string | null
}

interface SqliteCompanyRow {
  id: string
  name: string
  short_name: string
}

interface SqliteProductRow {
  id: string
  official_name: string
  alias_name: string
  specification: string
  unit: string
  requires_contract: number
}

interface SqliteWarehouseRow {
  id: string
  customer_id: string | null
  destination_name: string
  warehouse_name: string
  receiver_name: string
  receiver_phone: string
  receiver_address: string
}

interface SqliteContractRow {
  id: string
  customer_id: string
  contract_number: string
  contract_type: string
  added_date: string
  description: string
}

interface SqliteBindingRow {
  resource_type: string
  source_id: string
  folio_record_id: string
}

const VALID_FOLIO_PACKAGE_UNITS = new Set(['箱', '桶', '瓶', '袋', '罐', '托盘', '车', '件'])
const VALID_CONTENT_UNITS = new Set(['kg', 'g', 'L', 'mL', '箱', '件', '袋', '瓶', '罐', '桶'])

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function strArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0) : []
}

function isBlankField(value: unknown): boolean {
  if (value === null || value === undefined) return true
  if (typeof value === 'string') return value.trim().length === 0
  if (Array.isArray(value)) return value.length === 0
  return false
}

function normalizeSpecKey(value: string): string {
  return value.replace(/\s+/g, '').toLowerCase()
}

function normalizeWarehouseMatchKey(value: string): string {
  return value
    .replace(/[（）()]/g, '')
    .replace(/\s+/g, '')
    .replace(/(?:仓库?|库)$/, '')
    .trim()
}

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value
}

function extractProductSpecification(fields: Record<string, unknown>): string {
  const derived = str(fields['规格名称'])
  if (derived && derived !== '待完善规格') return derived
  const pkgUnit = str(fields['包装单位'])
  const amt = typeof fields['每包装净含量'] === 'number' && fields['每包装净含量'] > 0 ? fields['每包装净含量'] : null
  const unit = str(fields['计量单位'])
  if (amt !== null && unit) return `${amt} ${unit}${pkgUnit ? `/${pkgUnit}` : ''}`
  return ''
}

function parseSimpleProductPackaging(specification: string, unit: string): {
  contentAmount: number | null
  contentUnit: string | null
  packageUnit: string | null
  netWeightAmount: number | null
  netWeightUnit: string | null
  specName: string
  fullNameSuffix: string
} {
  const trimmedSpec = specification.trim()
  const trimmedUnit = unit.trim()
  const validPkg = VALID_FOLIO_PACKAGE_UNITS.has(trimmedUnit) ? trimmedUnit : null

  const match = /^(\d+(?:\.\d+)?)\s*(kg|g|l|ml)(?:\s*\/\s*([^\s/]+))?$/i.exec(trimmedSpec)
  if (match) {
    const amount = Number(match[1])
    const rawUnit = match[2]!.toLowerCase()
    const contentUnit = rawUnit === 'l' ? 'L' : rawUnit === 'ml' ? 'mL' : rawUnit
    const parsedPkg = match[3] && VALID_FOLIO_PACKAGE_UNITS.has(match[3]) ? match[3] : validPkg
    const netWeightAmount = contentUnit === 'kg' || contentUnit === 'g' ? amount : null
    const netWeightUnit = contentUnit === 'kg' || contentUnit === 'g' ? contentUnit : null
    const specName = `${amount} ${contentUnit}${parsedPkg ? `/${parsedPkg}` : ''}`
    const fullNameSuffix = `${amount}${contentUnit === 'kg' ? 'KG' : contentUnit}${parsedPkg ? `/${parsedPkg}` : ''}`
    return {
      contentAmount: VALID_CONTENT_UNITS.has(contentUnit) ? amount : null,
      contentUnit: VALID_CONTENT_UNITS.has(contentUnit) ? contentUnit : null,
      packageUnit: parsedPkg,
      netWeightAmount,
      netWeightUnit,
      specName,
      fullNameSuffix,
    }
  }

  return {
    contentAmount: null,
    contentUnit: null,
    packageUnit: validPkg,
    netWeightAmount: null,
    netWeightUnit: null,
    specName: trimmedSpec || '待完善规格',
    fullNameSuffix: '',
  }
}

function createEmptySummary(): Record<FormdeskConsolidationResource, ResourceSummary> {
  const zero = (): ResourceSummary => ({
    scanned: 0,
    inserted: 0,
    aligned: 0,
    backfilled: 0,
    skippedArchived: 0,
    conflicts: 0,
  })
  return {
    serviceCompanies: zero(),
    upstreamCompanies: zero(),
    customers: zero(),
    products: zero(),
    warehouses: zero(),
    contracts: zero(),
  }
}

function readSqliteSnapshot(sqlitePath: string) {
  const db = new DatabaseSync(sqlitePath, { readOnly: true })
  try {
    const tables = new Set(
      (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map(
        (r) => r.name,
      ),
    )
    const allOrEmpty = <T>(table: string, sql: string): T[] =>
      tables.has(table) ? (db.prepare(sql).all() as T[]) : []

    const customerCols = tables.has('customers')
      ? new Set((db.prepare(`PRAGMA table_info(customers)`).all() as Array<{ name: string }>).map((c) => c.name))
      : new Set<string>()
    const hasCustomerServiceLinks =
      customerCols.has('pickup_service_company_id') && customerCols.has('delivery_service_company_id')
    const customers = allOrEmpty<SqliteCustomerRow>(
      'customers',
      hasCustomerServiceLinks
        ? `SELECT id, name, short_name, pickup_service_company_id, delivery_service_company_id FROM customers ORDER BY id ASC`
        : `SELECT id, name, short_name FROM customers ORDER BY id ASC`,
    )
    const serviceCompanies = allOrEmpty<SqliteCompanyRow>(
      'service_companies',
      `SELECT id, name, short_name FROM service_companies ORDER BY id ASC`,
    )
    const upstreamCompanies = allOrEmpty<SqliteCompanyRow>(
      'upstream_companies',
      `SELECT id, name, short_name FROM upstream_companies ORDER BY id ASC`,
    )
    const products = allOrEmpty<SqliteProductRow>(
      'products',
      `SELECT id, official_name, alias_name, specification, unit, requires_contract FROM products ORDER BY id ASC`,
    )
    const warehouses = allOrEmpty<SqliteWarehouseRow>(
      'warehouses',
      `SELECT id, customer_id, destination_name, warehouse_name, receiver_name, receiver_phone, receiver_address FROM warehouses ORDER BY customer_id ASC, id ASC`,
    )
    const sharedWarehouses = allOrEmpty<SqliteWarehouseRow>(
      'folio_shared_warehouses',
      `SELECT id, customer_id, destination_name, warehouse_name, receiver_name, receiver_phone, receiver_address FROM folio_shared_warehouses ORDER BY id ASC`,
    )
    const contracts = allOrEmpty<SqliteContractRow>(
      'contracts',
      `SELECT id, customer_id, contract_number, contract_type, added_date, description FROM contracts ORDER BY id ASC`,
    )
    const bindings = allOrEmpty<SqliteBindingRow>(
      'folio_source_bindings',
      `SELECT resource_type, source_id, folio_record_id FROM folio_source_bindings`,
    )
    const existingWarehouseCustomerLinks = allOrEmpty<{ warehouse_id: string; customer_id: string }>(
      'formdesk_warehouse_customers',
      `SELECT warehouse_id, customer_id FROM formdesk_warehouse_customers`,
    )
    const legacyProductBindings: Array<{ source_id: string; product_id: string }> = []
    if (tables.has('folio_legacy_product_bindings')) {
      const legacyCols = new Set(
        (db.prepare(`PRAGMA table_info(folio_legacy_product_bindings)`).all() as Array<{ name: string }>).map((c) => c.name),
      )
      if (legacyCols.has('legacy_field_records_json')) {
        const rows = db
          .prepare(`SELECT source_id, legacy_field_records_json FROM folio_legacy_product_bindings`)
          .all() as Array<{ source_id: string; legacy_field_records_json: string }>
        for (const row of rows) {
          try {
            const parsed = JSON.parse(row.legacy_field_records_json) as Record<string, unknown>
            const pid = typeof parsed.officialName === 'string' ? parsed.officialName.trim() : ''
            if (pid) legacyProductBindings.push({ source_id: row.source_id, product_id: pid })
          } catch {
            // ignore malformed JSON
          }
        }
      } else if (legacyCols.has('product_id')) {
        legacyProductBindings.push(
          ...(db.prepare(`SELECT source_id, product_id FROM folio_legacy_product_bindings`).all() as Array<{
            source_id: string
            product_id: string
          }>),
        )
      }
    }
    const userCustomerPermissions = allOrEmpty<{ user_id: string; customer_id: string }>(
      'user_customer_permissions',
      `SELECT user_id, customer_id FROM user_customer_permissions`,
    )
    const signingPresets = allOrEmpty<{ id: string; service_company_id: string }>(
      'signing_presets',
      `SELECT id, service_company_id FROM signing_presets`,
    )
    const visibilityConfigs = allOrEmpty<{ resource_type: string; record_id: string; user_ids: string }>(
      'master_data_visibility_configurations',
      `SELECT resource_type, record_id, user_ids FROM master_data_visibility_configurations`,
    )
    const headerPreferences = allOrEmpty<{
      user_id: string
      customer_id: string
      pickup_service_company_id: string
      delivery_service_company_id: string
    }>(
      'user_customer_header_preferences',
      `SELECT user_id, customer_id, pickup_service_company_id, delivery_service_company_id FROM user_customer_header_preferences`,
    )
    const productPreferences = allOrEmpty<{ user_id: string; product_id: string }>(
      'user_product_preferences',
      `SELECT user_id, product_id FROM user_product_preferences`,
    )
    const masterDataPreferences = allOrEmpty<{ user_id: string; resource_type: string; record_key: string }>(
      'user_master_data_preferences',
      `SELECT user_id, resource_type, record_key FROM user_master_data_preferences`,
    )

    return {
      customers,
      serviceCompanies,
      upstreamCompanies,
      products,
      warehouses,
      sharedWarehouses,
      contracts,
      bindings,
      existingWarehouseCustomerLinks,
      legacyProductBindings,
      userCustomerPermissions,
      signingPresets,
      visibilityConfigs,
      headerPreferences,
      productPreferences,
      masterDataPreferences,
    }
  } finally {
    db.close()
  }
}

async function computeWatermarksReadOnly(
  client: Queryable,
  records: CoreRecordRow[],
  contracts: CoreContractRow[],
): Promise<Record<AutoNumberKind, number>> {
  const watermarks: Record<AutoNumberKind, number> = {
    groups: 0,
    entities: 0,
    products: 0,
    locations: 0,
    contracts: 0,
  }

  for (const kind of Object.keys(watermarks) as AutoNumberKind[]) {
    const { prefix, sequenceName } = FOLIO_SEQUENCE_MAP[kind]
    let maxVal = 0
    for (const rec of records) {
      if (rec.kind !== kind) continue
      const n = extractSequenceNumber(prefix, rec.code)
      if (n !== null && n > maxVal) maxVal = n
    }
    if (kind === 'contracts') {
      for (const con of contracts) {
        const n = extractSequenceNumber(prefix, con.code)
        if (n !== null && n > maxVal) maxVal = n
      }
    }
    try {
      const seqRes = await client.query<QueryResultRow & { last_value: string | number | null }>(
        `SELECT last_value FROM pg_sequences WHERE schemaname = 'public' AND sequencename = $1`,
        [sequenceName],
      )
      const seqVal = Number(seqRes.rows[0]?.last_value ?? 0)
      if (Number.isSafeInteger(seqVal) && seqVal > maxVal) maxVal = seqVal
    } catch {
      // pg-mem does not expose pg_sequences; record/contract max suffices
    }
    watermarks[kind] = maxVal
  }
  return watermarks
}

/**
 * Strict backfill patch: ONLY fills keys that are currently missing/empty in `current`.
 * Never overwrites or mutates any populated Folio scalar or array field.
 */
function computeBackfillPatch(
  current: Record<string, unknown>,
  candidates: Record<string, unknown>,
): { nextFields: Record<string, unknown>; patch: Record<string, unknown> } {
  const nextFields: Record<string, unknown> = { ...current }
  const patch: Record<string, unknown> = {}

  for (const [key, candidate] of Object.entries(candidates)) {
    if (isBlankField(candidate)) continue
    if (isBlankField(current[key])) {
      nextFields[key] = candidate
      patch[key] = candidate
    }
  }

  return { nextFields, patch }
}

/**
 * Checks whether an existing Folio entity's populated `主体用途` / `往来角色` arrays are compatible
 * with FormDesk's expected role. Populated arrays are NEVER mutated; incompatible populated roles
 * return a conflict reason instead.
 */
function checkEntityRoleCompatibility(
  fields: Record<string, unknown>,
  requiredPurpose: string,
  requiredRole?: string,
): string | null {
  const purposes = strArray(fields['主体用途'])
  if (purposes.length > 0 && !purposes.includes(requiredPurpose)) {
    return `Folio 主体用途为 [${purposes.join('、')}]，不包含「${requiredPurpose}」，不自动覆盖`
  }
  if (requiredRole) {
    const roles = strArray(fields['往来角色'])
    if (roles.length > 0 && !roles.includes(requiredRole)) {
      return `Folio 往来角色为 [${roles.join('、')}]，不包含「${requiredRole}」，不自动覆盖`
    }
  }
  return null
}

async function insertFolioRecord(
  client: Queryable,
  input: {
    kind: AutoNumberKind
    code: string
    label: string
    fields: Record<string, unknown>
    actorAuthUserId: string
    actorDisplayName: string
  },
): Promise<CoreRecordRow> {
  const id = randomUUID()
  await client.query(
    `INSERT INTO folio.records (id, kind, code, fields, version, availability)
     VALUES ($1, $2, $3, $4::jsonb, 1, 'available')`,
    [id, input.kind, input.code, JSON.stringify(input.fields)],
  )
  await client.query(
    `INSERT INTO folio.record_revisions (id, record_id, version, fields, code, availability, source, actor_auth_user_id)
     VALUES ($1, $2, 1, $3::jsonb, $4, 'available', 'formdesk-consolidation', $5)`,
    [randomUUID(), id, JSON.stringify(input.fields), input.code, input.actorAuthUserId],
  )
  await client.query(
    `INSERT INTO folio.record_changes (
       id, record_id, kind, code, label, version, action, origin_system, origin_app,
       actor_auth_user_id, actor_display_name, field_changes, evidence
     ) VALUES ($1, $2, $3, $4, $5, 1, 'created', 'application', 'formdesk', $6, $7, '[]'::jsonb, '{"kind":"consolidation","exactFieldEvidence":true}'::jsonb)`,
    [randomUUID(), id, input.kind, input.code, input.label, input.actorAuthUserId, input.actorDisplayName],
  )
  return {
    id,
    kind: input.kind,
    code: input.code,
    version: 1,
    availability: 'available',
    fields: input.fields,
  }
}

async function backfillFolioRecord(
  client: Queryable,
  record: CoreRecordRow,
  nextFields: Record<string, unknown>,
  patch: Record<string, unknown>,
  label: string,
  actorAuthUserId: string,
  actorDisplayName: string,
): Promise<CoreRecordRow> {
  const nextVersion = record.version + 1
  const fieldChanges = Object.entries(patch).map(([field, after]) => ({
    field,
    before: record.fields[field] ?? null,
    after,
  }))
  const updateRes = await client.query(
    `UPDATE folio.records
     SET fields = $2::jsonb, version = $3, updated_at = now()
     WHERE id = $1 AND version = $4`,
    [record.id, JSON.stringify(nextFields), nextVersion, record.version],
  )
  if ((updateRes.rowCount ?? 0) !== 1) {
    throw new Error(
      `并发修改冲突：Folio 记录 ${record.code ?? record.id}（期望版本 ${record.version}）已被其他操作更新，请重新干跑核验`,
    )
  }
  await client.query(
    `INSERT INTO folio.record_revisions (id, record_id, version, fields, code, availability, source, actor_auth_user_id)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, 'formdesk-consolidation', $7)
     ON CONFLICT (record_id, version) DO NOTHING`,
    [randomUUID(), record.id, nextVersion, JSON.stringify(nextFields), record.code, record.availability, actorAuthUserId],
  )
  await client.query(
    `INSERT INTO folio.record_changes (
       id, record_id, kind, code, label, version, action, origin_system, origin_app,
       actor_auth_user_id, actor_display_name, field_changes, evidence
     ) VALUES ($1, $2, $3, $4, $5, $6, 'updated', 'application', 'formdesk', $7, $8, $9::jsonb, '{"kind":"consolidation-backfill","exactFieldEvidence":true}'::jsonb)`,
    [
      randomUUID(),
      record.id,
      record.kind,
      record.code,
      label,
      nextVersion,
      actorAuthUserId,
      actorDisplayName,
      JSON.stringify(fieldChanges),
    ],
  )
  return { ...record, version: nextVersion, fields: nextFields }
}

function relaxLegacySqliteForeignKeys(db: DatabaseSync) {
  const tableSql = (name: string): string => {
    const row = db
      .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`)
      .get(name) as { sql?: string } | undefined
    return row?.sql ?? ''
  }

  if (/references\s+customers\s*\(/i.test(tableSql('user_customer_permissions'))) {
    db.exec(`
      create table user_customer_permissions_new (
        user_id text not null references users(id) on delete cascade,
        customer_id text not null,
        primary key (user_id, customer_id)
      );
      insert into user_customer_permissions_new(user_id, customer_id)
      select user_id, customer_id from user_customer_permissions;
      drop table user_customer_permissions;
      alter table user_customer_permissions_new rename to user_customer_permissions;
    `)
  }

  if (/references\s+products\s*\(/i.test(tableSql('user_product_preferences'))) {
    db.exec(`
      create table user_product_preferences_new (
        user_id text not null references users(id) on delete cascade,
        product_id text not null,
        is_favorite integer not null check(is_favorite in (0, 1)),
        updated_at text not null,
        primary key (user_id, product_id)
      );
      insert into user_product_preferences_new(user_id, product_id, is_favorite, updated_at)
      select user_id, product_id, is_favorite, updated_at from user_product_preferences;
      drop table user_product_preferences;
      alter table user_product_preferences_new rename to user_product_preferences;
    `)
  }

  if (/references\s+customers\s*\(/i.test(tableSql('user_customer_header_preferences'))) {
    db.exec(`
      create table user_customer_header_preferences_new (
        user_id text not null references users(id) on delete cascade,
        customer_id text not null,
        pickup_service_company_id text not null default '',
        delivery_service_company_id text not null default '',
        updated_at text not null,
        primary key (user_id, customer_id)
      );
      insert into user_customer_header_preferences_new(user_id, customer_id, pickup_service_company_id, delivery_service_company_id, updated_at)
      select user_id, customer_id, pickup_service_company_id, delivery_service_company_id, updated_at from user_customer_header_preferences;
      drop table user_customer_header_preferences;
      alter table user_customer_header_preferences_new rename to user_customer_header_preferences;
    `)
  }
}

interface SqliteAlignmentPlan {
  summary: SqliteAlignmentSummary
  bindingConflicts: ConsolidationItemReport[]
  plannedBindings: Array<{ resourceType: string; sourceId: string; folioId: string }>
  plannedProductSettings: Array<{ productId: string; aliasName: string; unit: string; requiresContract: number }>
  plannedWarehouseLinks: Array<{ warehouseId: string; customerId: string }>
  plannedContractLinks: Array<{ contractId: string; customerId: string }>
  plannedCustomerPerms: Array<{ userId: string; oldCustomerId: string; newCustomerIds: string[] }>
  plannedSigningPresets: Array<{ id: string; nextServiceCompanyId: string }>
  plannedVisibility: Array<{ resourceType: string; oldRecordId: string; newRecordId: string; userIds: string }>
  plannedHeaders: Array<{
    userId: string
    oldCustomerId: string
    newCustomerId: string
    pickupId: string
    deliveryId: string
  }>
  plannedProductPrefs: Array<{ userId: string; oldProductId: string; newProductId: string }>
  plannedMasterPrefs: Array<{ userId: string; resourceType: string; oldKey: string; newKey: string }>
}

function buildSqliteAlignmentPlan(
  maps: {
    customers: Map<string, { folioId: string; kind: string }>
    serviceCompanies: Map<string, string>
    upstreamCompanies: Map<string, string>
    products: Map<string, string>
    warehouses: Map<string, string>
    stokaSharedLocationIds: Set<string>
    contractCustomers: Map<string, string>
    groupMemberEntityIds: Map<string, string[]>
  },
  snapshot: ReturnType<typeof readSqliteSnapshot>,
): SqliteAlignmentPlan {
  const existingBindingSet = new Set(snapshot.bindings.map((b) => `${b.resource_type}:${b.source_id}:${b.folio_record_id}`))
  // Enforce SQLite UNIQUE(resource_type, folio_record_id) before any PG commit!
  const targetOwnerByResource = new Map<string, string>()
  for (const b of snapshot.bindings) {
    targetOwnerByResource.set(`${b.resource_type}:${b.folio_record_id}`, b.source_id)
  }

  const bindingConflicts: ConsolidationItemReport[] = []
  const plannedBindings: Array<{ resourceType: string; sourceId: string; folioId: string }> = []
  const queueBinding = (resourceType: FormdeskConsolidationResource, sourceId: string, folioId: string) => {
    const ownerKey = `${resourceType}:${folioId}`
    const existingOwner = targetOwnerByResource.get(ownerKey)
    if (existingOwner && existingOwner !== sourceId) {
      bindingConflicts.push({
        resource: resourceType,
        sourceId,
        sourceLabel: sourceId,
        action: 'conflict',
        folioId,
        folioCode: null,
        folioKind: null,
        backfilledFields: {},
        reason: `SQLite 绑定唯一键冲突：${resourceType} 目标 ${folioId} 已被 ${existingOwner} 占用`,
      })
      return
    }
    targetOwnerByResource.set(ownerKey, sourceId)
    if (!existingBindingSet.has(`${resourceType}:${sourceId}:${folioId}`)) {
      plannedBindings.push({ resourceType, sourceId, folioId })
    }
  }

  for (const [sourceId, target] of maps.customers) {
    if (target.kind === 'entities') queueBinding('customers', sourceId, target.folioId)
  }
  for (const [sourceId, folioId] of maps.serviceCompanies) queueBinding('serviceCompanies', sourceId, folioId)
  for (const [sourceId, folioId] of maps.upstreamCompanies) queueBinding('upstreamCompanies', sourceId, folioId)
  for (const [sourceId, folioId] of maps.products) queueBinding('products', sourceId, folioId)
  for (const [sourceId, folioId] of maps.warehouses) queueBinding('warehouses', sourceId, folioId)

  const plannedProductSettings: SqliteAlignmentPlan['plannedProductSettings'] = []
  for (const product of snapshot.products) {
    const folioId = maps.products.get(product.id)
    if (!folioId) continue
    plannedProductSettings.push({
      productId: folioId,
      aliasName: product.alias_name.trim(),
      unit: product.unit.trim(),
      requiresContract: product.requires_contract ? 1 : 0,
    })
  }

  const plannedWarehouseLinks: SqliteAlignmentPlan['plannedWarehouseLinks'] = []
  for (const wh of snapshot.warehouses) {
    if (!wh.customer_id) continue
    const whFolioId = maps.warehouses.get(wh.id)
    if (!whFolioId || maps.stokaSharedLocationIds.has(whFolioId)) continue
    const custTarget = maps.customers.get(wh.customer_id)
    if (custTarget && custTarget.kind === 'entities') {
      plannedWarehouseLinks.push({ warehouseId: whFolioId, customerId: custTarget.folioId })
    }
  }

  const plannedContractLinks: SqliteAlignmentPlan['plannedContractLinks'] = []
  for (const [contractId, customerId] of maps.contractCustomers) {
    plannedContractLinks.push({ contractId, customerId })
  }

  const plannedCustomerPerms: SqliteAlignmentPlan['plannedCustomerPerms'] = []
  for (const perm of snapshot.userCustomerPermissions) {
    const target = maps.customers.get(perm.customer_id)
    if (!target) continue
    if (target.kind === 'entities' && target.folioId !== perm.customer_id) {
      plannedCustomerPerms.push({ userId: perm.user_id, oldCustomerId: perm.customer_id, newCustomerIds: [target.folioId] })
    } else if (target.kind === 'groups') {
      const members = maps.groupMemberEntityIds.get(target.folioId) ?? []
      if (members.length > 0) {
        plannedCustomerPerms.push({ userId: perm.user_id, oldCustomerId: perm.customer_id, newCustomerIds: members })
      }
    }
  }

  const plannedSigningPresets: SqliteAlignmentPlan['plannedSigningPresets'] = []
  for (const preset of snapshot.signingPresets) {
    if (!preset.service_company_id) continue
    const mapped = maps.serviceCompanies.get(preset.service_company_id)
    if (mapped && mapped !== preset.service_company_id) {
      plannedSigningPresets.push({ id: preset.id, nextServiceCompanyId: mapped })
    }
  }

  const plannedVisibility: SqliteAlignmentPlan['plannedVisibility'] = []
  const configuredServiceCompanyFolioIds = new Set<string>()
  for (const cfg of snapshot.visibilityConfigs) {
    const mapped =
      cfg.resource_type === 'serviceCompanies'
        ? maps.serviceCompanies.get(cfg.record_id)
        : cfg.resource_type === 'products'
          ? maps.products.get(cfg.record_id)
          : undefined
    if (cfg.resource_type === 'serviceCompanies') {
      configuredServiceCompanyFolioIds.add(mapped ?? cfg.record_id)
    }
    if (mapped && mapped !== cfg.record_id) {
      plannedVisibility.push({
        resourceType: cfg.resource_type,
        oldRecordId: cfg.record_id,
        newRecordId: mapped,
        userIds: cfg.user_ids,
      })
    }
  }

  // Materialize legacy customer-linked serviceCompany restrictions onto Folio UUID visibility configs
  // so retiring local customers.pickup_service_company_id / delivery_service_company_id never widens access.
  const linkedServiceCompanyUsers = new Map<string, Set<string>>()
  for (const customer of snapshot.customers) {
    const linkedRawIds = [customer.pickup_service_company_id, customer.delivery_service_company_id]
      .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    if (linkedRawIds.length === 0) continue

    const custTarget = maps.customers.get(customer.id)
    const matchingCustomerKeys = new Set<string>([customer.id])
    if (custTarget) {
      matchingCustomerKeys.add(custTarget.folioId)
      if (custTarget.kind === 'groups') {
        for (const memberId of maps.groupMemberEntityIds.get(custTarget.folioId) ?? []) {
          matchingCustomerKeys.add(memberId)
        }
      }
    }
    const authorizedUsers = snapshot.userCustomerPermissions
      .filter((perm) => matchingCustomerKeys.has(perm.customer_id))
      .map((perm) => perm.user_id)

    for (const rawServiceId of linkedRawIds) {
      const serviceFolioId = maps.serviceCompanies.get(rawServiceId) ?? rawServiceId
      if (configuredServiceCompanyFolioIds.has(serviceFolioId)) continue
      const bucket = linkedServiceCompanyUsers.get(serviceFolioId) ?? new Set<string>()
      for (const uid of authorizedUsers) bucket.add(uid)
      linkedServiceCompanyUsers.set(serviceFolioId, bucket)
    }
  }
  for (const [serviceFolioId, userSet] of linkedServiceCompanyUsers) {
    plannedVisibility.push({
      resourceType: 'serviceCompanies',
      oldRecordId: '',
      newRecordId: serviceFolioId,
      userIds: JSON.stringify([...userSet].sort()),
    })
  }

  const plannedHeaders: SqliteAlignmentPlan['plannedHeaders'] = []
  for (const pref of snapshot.headerPreferences) {
    const custTarget = maps.customers.get(pref.customer_id)
    const nextCustId = custTarget?.kind === 'entities' ? custTarget.folioId : pref.customer_id
    const nextPickup = maps.serviceCompanies.get(pref.pickup_service_company_id) ?? pref.pickup_service_company_id
    const nextDelivery = maps.serviceCompanies.get(pref.delivery_service_company_id) ?? pref.delivery_service_company_id
    if (
      nextCustId !== pref.customer_id ||
      nextPickup !== pref.pickup_service_company_id ||
      nextDelivery !== pref.delivery_service_company_id
    ) {
      plannedHeaders.push({
        userId: pref.user_id,
        oldCustomerId: pref.customer_id,
        newCustomerId: nextCustId,
        pickupId: nextPickup,
        deliveryId: nextDelivery,
      })
    }
  }

  const plannedProductPrefs: SqliteAlignmentPlan['plannedProductPrefs'] = []
  for (const pref of snapshot.productPreferences) {
    const nextId = maps.products.get(pref.product_id)
    if (nextId && nextId !== pref.product_id) {
      plannedProductPrefs.push({ userId: pref.user_id, oldProductId: pref.product_id, newProductId: nextId })
    }
  }

  const plannedMasterPrefs: SqliteAlignmentPlan['plannedMasterPrefs'] = []
  for (const pref of snapshot.masterDataPreferences) {
    if (!pref.record_key.startsWith('local:')) continue
    const rawId = pref.record_key.slice('local:'.length)
    let mapped: string | undefined
    if (pref.resource_type === 'customers') {
      const t = maps.customers.get(rawId)
      if (t?.kind === 'entities') mapped = t.folioId
    } else if (pref.resource_type === 'serviceCompanies') mapped = maps.serviceCompanies.get(rawId)
    else if (pref.resource_type === 'upstreamCompanies') mapped = maps.upstreamCompanies.get(rawId)
    else if (pref.resource_type === 'products') mapped = maps.products.get(rawId)
    else if (pref.resource_type === 'warehouses') mapped = maps.warehouses.get(rawId)
    if (mapped && mapped !== rawId) {
      plannedMasterPrefs.push({
        userId: pref.user_id,
        resourceType: pref.resource_type,
        oldKey: pref.record_key,
        newKey: `local:${mapped}`,
      })
    }
  }

  return {
    summary: {
      applied: false,
      bindingsUpserted: plannedBindings.length,
      productSettingsSynced: plannedProductSettings.length,
      warehouseCustomerLinksSynced: plannedWarehouseLinks.length,
      contractCustomerLinksSynced: plannedContractLinks.length,
      userCustomerPermissionsAligned: plannedCustomerPerms.length,
      signingPresetsAligned: plannedSigningPresets.length,
      visibilityConfigsAligned: plannedVisibility.length,
      headerPreferencesAligned: plannedHeaders.length,
      productPreferencesAligned: plannedProductPrefs.length,
      masterDataPreferencesAligned: plannedMasterPrefs.length,
    },
    bindingConflicts,
    plannedBindings,
    plannedProductSettings,
    plannedWarehouseLinks,
    plannedContractLinks,
    plannedCustomerPerms,
    plannedSigningPresets,
    plannedVisibility,
    plannedHeaders,
    plannedProductPrefs,
    plannedMasterPrefs,
  }
}

function applySqliteAlignmentPlan(sqlitePath: string, plan: SqliteAlignmentPlan): SqliteAlignmentSummary {
  const db = new DatabaseSync(sqlitePath)
  try {
    db.exec('pragma foreign_keys = off;')
    db.exec('begin immediate')
    try {
      relaxLegacySqliteForeignKeys(db)
      db.exec(`
        create table if not exists formdesk_product_settings (
          product_id text primary key,
          alias_name text not null default '',
          unit text not null default '',
          requires_contract integer not null default 0 check(requires_contract in (0, 1)),
          updated_at text not null
        );
        create table if not exists formdesk_warehouse_customers (
          warehouse_id text primary key,
          customer_id text not null,
          updated_at text not null
        );
        create table if not exists formdesk_contract_customers (
          contract_id text primary key,
          customer_id text not null,
          updated_at text not null
        );
        create table if not exists legacy_folio_id_aliases (
          resource_type text not null,
          legacy_source_id text not null,
          folio_record_id text not null,
          archived_at text not null,
          primary key (resource_type, legacy_source_id)
        );
      `)

      const now = new Date().toISOString()

      if (plan.plannedBindings.length > 0) {
        const upsertAlias = db.prepare(`
          insert into legacy_folio_id_aliases(resource_type, legacy_source_id, folio_record_id, archived_at)
          values(?, ?, ?, ?)
          on conflict(resource_type, legacy_source_id) do update set
            folio_record_id = excluded.folio_record_id,
            archived_at = excluded.archived_at
        `)
        const upsertBinding = db.prepare(`
          insert into folio_source_bindings(
            resource_type, source_id, folio_record_id, creator_user_id, field_records_json,
            status, created_at, activated_at, updated_at, binding_origin, pending_values_json
          ) values(?, ?, ?, 'system:consolidation', '{}', 'active', ?, ?, ?, 'existing', '{}')
          on conflict(resource_type, source_id) do update set
            folio_record_id = excluded.folio_record_id,
            status = 'active',
            activated_at = coalesce(folio_source_bindings.activated_at, excluded.activated_at),
            updated_at = excluded.updated_at
        `)
        for (const b of plan.plannedBindings) {
          upsertBinding.run(b.resourceType, b.sourceId, b.folioId, now, now, now)
          if (b.sourceId !== b.folioId) {
            upsertAlias.run(b.resourceType, b.sourceId, b.folioId, now)
          }
        }
      }

      const hasBindingsTable = Boolean(
        db.prepare("select 1 from sqlite_master where type = 'table' and name = 'folio_source_bindings'").get(),
      )
      if (hasBindingsTable) {
        db.prepare(`
          insert or ignore into legacy_folio_id_aliases (resource_type, legacy_source_id, folio_record_id, archived_at)
          select resource_type, source_id, folio_record_id, coalesce(updated_at, created_at, ?)
          from folio_source_bindings
          where source_id is not null and folio_record_id is not null and source_id <> folio_record_id
        `).run(now)
      }

      // Seed missing settings rows only — NEVER overwrite existing user-saved settings (including 0 / '')!
      if (plan.plannedProductSettings.length > 0) {
        const seedProdSetting = db.prepare(`
          insert into formdesk_product_settings(product_id, alias_name, unit, requires_contract, updated_at)
          values(?, ?, ?, ?, ?)
          on conflict(product_id) do nothing
        `)
        for (const ps of plan.plannedProductSettings) {
          seedProdSetting.run(ps.productId, ps.aliasName, ps.unit, ps.requiresContract, now)
        }
      }

      if (plan.plannedWarehouseLinks.length > 0) {
        const upsertWhLink = db.prepare(`
          insert into formdesk_warehouse_customers(warehouse_id, customer_id, updated_at)
          values(?, ?, ?)
          on conflict(warehouse_id) do nothing
        `)
        for (const wl of plan.plannedWarehouseLinks) {
          upsertWhLink.run(wl.warehouseId, wl.customerId, now)
        }
      }

      if (plan.plannedContractLinks.length > 0) {
        const upsertContractLink = db.prepare(`
          insert into formdesk_contract_customers(contract_id, customer_id, updated_at)
          values(?, ?, ?)
          on conflict(contract_id) do nothing
        `)
        for (const cl of plan.plannedContractLinks) {
          upsertContractLink.run(cl.contractId, cl.customerId, now)
        }
      }

      if (plan.plannedCustomerPerms.length > 0) {
        const insertPerm = db.prepare(
          `insert or ignore into user_customer_permissions(user_id, customer_id) values(?, ?)`,
        )
        const deletePerm = db.prepare(
          `delete from user_customer_permissions where user_id = ? and customer_id = ?`,
        )
        for (const perm of plan.plannedCustomerPerms) {
          for (const nextId of perm.newCustomerIds) {
            insertPerm.run(perm.userId, nextId)
          }
          deletePerm.run(perm.userId, perm.oldCustomerId)
        }
      }

      if (plan.plannedSigningPresets.length > 0) {
        const updatePreset = db.prepare(`update signing_presets set service_company_id = ? where id = ?`)
        for (const preset of plan.plannedSigningPresets) {
          updatePreset.run(preset.nextServiceCompanyId, preset.id)
        }
      }

      if (plan.plannedVisibility.length > 0) {
        const upsertVis = db.prepare(`
          insert into master_data_visibility_configurations(resource_type, record_id, user_ids)
          values(?, ?, ?)
          on conflict(resource_type, record_id) do nothing
        `)
        const deleteVis = db.prepare(
          `delete from master_data_visibility_configurations where resource_type = ? and record_id = ?`,
        )
        for (const vis of plan.plannedVisibility) {
          upsertVis.run(vis.resourceType, vis.newRecordId, vis.userIds)
          if (vis.oldRecordId) {
            deleteVis.run(vis.resourceType, vis.oldRecordId)
          }
        }
      }

      if (plan.plannedHeaders.length > 0) {
        const upsertHeader = db.prepare(`
          insert into user_customer_header_preferences(user_id, customer_id, pickup_service_company_id, delivery_service_company_id, updated_at)
          values(?, ?, ?, ?, ?)
          on conflict(user_id, customer_id) do update set
            pickup_service_company_id = case when user_customer_header_preferences.pickup_service_company_id = '' then excluded.pickup_service_company_id else user_customer_header_preferences.pickup_service_company_id end,
            delivery_service_company_id = case when user_customer_header_preferences.delivery_service_company_id = '' then excluded.delivery_service_company_id else user_customer_header_preferences.delivery_service_company_id end,
            updated_at = excluded.updated_at
        `)
        const deleteHeader = db.prepare(
          `delete from user_customer_header_preferences where user_id = ? and customer_id = ?`,
        )
        for (const h of plan.plannedHeaders) {
          upsertHeader.run(h.userId, h.newCustomerId, h.pickupId, h.deliveryId, now)
          if (h.newCustomerId !== h.oldCustomerId) {
            deleteHeader.run(h.userId, h.oldCustomerId)
          }
        }
      }

      if (plan.plannedProductPrefs.length > 0) {
        const insertProdPref = db.prepare(`
          insert or ignore into user_product_preferences(user_id, product_id, is_favorite, updated_at)
          select user_id, ?, is_favorite, updated_at from user_product_preferences where user_id = ? and product_id = ?
        `)
        const deleteProdPref = db.prepare(
          `delete from user_product_preferences where user_id = ? and product_id = ?`,
        )
        for (const pp of plan.plannedProductPrefs) {
          insertProdPref.run(pp.newProductId, pp.userId, pp.oldProductId)
          deleteProdPref.run(pp.userId, pp.oldProductId)
        }
      }

      if (plan.plannedMasterPrefs.length > 0) {
        const insertMasterPref = db.prepare(`
          insert or ignore into user_master_data_preferences(user_id, resource_type, record_key, created_at, updated_at)
          select user_id, resource_type, ?, created_at, updated_at from user_master_data_preferences
          where user_id = ? and resource_type = ? and record_key = ?
        `)
        const deleteMasterPref = db.prepare(
          `delete from user_master_data_preferences where user_id = ? and resource_type = ? and record_key = ?`,
        )
        for (const mp of plan.plannedMasterPrefs) {
          insertMasterPref.run(mp.newKey, mp.userId, mp.resourceType, mp.oldKey)
          deleteMasterPref.run(mp.userId, mp.resourceType, mp.oldKey)
        }
      }

      db.exec('commit')
      return { ...plan.summary, applied: true }
    } catch (error) {
      db.exec('rollback')
      throw error
    } finally {
      db.exec('pragma foreign_keys = on;')
    }
  } finally {
    db.close()
  }
}

/**
 * Idempotently consolidates FormDesk SQLite master data & contracts into Folio Core PostgreSQL
 * following the 3 principles:
 * 1. Missing in Folio -> insert into Folio (allocating native `folio_seq_*` codes).
 * 2. Already exists in Folio -> use Folio's record directly (never duplicate, never unarchive).
 * 3. Exists in Folio with missing fields -> backfill ONLY empty fields (never overwrite Folio non-empty values or populated arrays).
 *
 * Strictly enforces:
 * - Stoka inventory warehouse boundary (supplier-only group warehouses are never mutated or mixed with customer locations).
 * - Customer warehouse ownership isolation (ungrouped customers never merge by name alone without address/contact/link evidence).
 * - Zero committed PG or SQLite mutations whenever any conflict is detected (including SQLite binding uniqueness).
 */
export async function consolidateFormdeskToFolio(
  options: ConsolidateFormdeskOptions,
): Promise<FormdeskConsolidationReport> {
  // Phase 1: Always run a strictly read-only preflight plan first (ZERO PG writes, ZERO sequence increments, ZERO SQLite writes).
  // If dryRun is requested OR any conflict (including SQLite binding uniqueness) is detected, abort before mutating anything!
  if (!options.dryRun) {
    const preflight = await consolidateFormdeskToFolio({ ...options, dryRun: true, alignSqlite: false })
    if (preflight.conflicts.length > 0) {
      return {
        ...preflight,
        dryRun: false,
        abortedOnConflicts: true,
      }
    }
  }

  const dryRun = options.dryRun === true
  const shouldAlignSqlite = options.alignSqlite ?? !dryRun
  const actorAuthUserId = options.actorAuthUserId ?? 'system:formdesk-consolidation'
  const actorDisplayName = options.actorDisplayName ?? 'FormDesk Consolidation'

  const snapshot = readSqliteSnapshot(options.formdeskSqlitePath)
  const bindingMap = new Map(snapshot.bindings.map((b) => [`${b.resource_type}:${b.source_id}`, b.folio_record_id]))
  const legacyProductBindingMap = new Map(snapshot.legacyProductBindings.map((b) => [b.source_id, b.product_id]))
  const existingWhCustomerMap = new Map(snapshot.existingWarehouseCustomerLinks.map((l) => [l.warehouse_id, l.customer_id]))

  const client: PoolClient = await options.pool.connect()
  const summary = createEmptySummary()
  const items: ConsolidationItemReport[] = []

  const resolvedServiceCompanies = new Map<string, string>()
  const resolvedUpstreamCompanies = new Map<string, string>()
  const resolvedCustomers = new Map<string, { folioId: string; kind: string }>()
  const resolvedProducts = new Map<string, string>()
  const resolvedWarehouses = new Map<string, string>()
  const stokaSharedLocationIds = new Set<string>()
  const resolvedContractCustomers = new Map<string, string>()

  try {
    if (!dryRun) {
      await ensureCoreSchema(client)
      await client.query('BEGIN')
      await syncSequencesToMax(client)
    }

    const coreRecordsRes = await client.query<QueryResultRow & CoreRecordRow>(
      `SELECT id, kind, code, version, availability, fields FROM folio.records ORDER BY kind ASC, code ASC NULLS LAST, id ASC`,
    )
    const coreRecords: CoreRecordRow[] = coreRecordsRes.rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      code: r.code,
      version: Number(r.version ?? 1),
      availability: r.availability,
      fields: r.fields ?? {},
    }))
    const coreById = new Map(coreRecords.map((r) => [r.id, r]))

    const coreContractsRes = await client.query<QueryResultRow & CoreContractRow>(
      `SELECT id, code, title, original_contract_number, contract_kind, customer_group_id, signed_date, notes, status, version
       FROM folio.contracts ORDER BY code ASC`,
    )
    const coreContracts: CoreContractRow[] = coreContractsRes.rows.map((r) => ({
      ...r,
      version: Number(r.version ?? 1),
    }))

    const simulatedWatermarks = await computeWatermarksReadOnly(client, coreRecords, coreContracts)
    const allocateCode = async (kind: AutoNumberKind): Promise<string> => {
      if (dryRun) {
        simulatedWatermarks[kind] += 1
        return formatFolioCode(kind, simulatedWatermarks[kind])
      }
      return nextFolioCode(client, kind)
    }

    const recordUpdate = (updated: CoreRecordRow) => {
      coreById.set(updated.id, updated)
      const idx = coreRecords.findIndex((r) => r.id === updated.id)
      if (idx >= 0) coreRecords[idx] = updated
      else coreRecords.push(updated)
    }

    const recordItem = (item: ConsolidationItemReport) => {
      items.push(item)
      const bucket = summary[item.resource]
      bucket.scanned += 1
      if (item.action === 'inserted') bucket.inserted += 1
      else if (item.action === 'backfilled') bucket.backfilled += 1
      else if (item.action === 'aligned-archived') bucket.skippedArchived += 1
      else if (item.action === 'conflict') bucket.conflicts += 1
      else bucket.aligned += 1
    }

    // 1. Service companies -> folio.records (entities, 主体用途 includes 我方主体)
    for (const company of snapshot.serviceCompanies) {
      const name = company.name.trim()
      const boundId = bindingMap.get(`serviceCompanies:${company.id}`)
      let target = boundId ? coreById.get(boundId) : undefined
      if (!target) {
        const matches = coreRecords.filter((r) => r.kind === 'entities' && str(r.fields['全名']) === name)
        if (matches.length === 1) target = matches[0]
        else if (matches.length > 1) {
          recordItem({
            resource: 'serviceCompanies',
            sourceId: company.id,
            sourceLabel: name,
            action: 'conflict',
            folioId: null,
            folioCode: null,
            folioKind: 'entities',
            backfilledFields: {},
            reason: `Folio 中存在 ${matches.length} 条同名主体`,
          })
          continue
        }
      }

      if (!target) {
        const code = await allocateCode('entities')
        const fields: Record<string, unknown> = {
          全名: name,
          简称: company.short_name.trim() || null,
          主体用途: ['我方主体'],
          往来角色: [],
          所属集团: [],
          税号: null,
          登记地址: null,
          营业执照: [],
          其他资质: [],
          资料状态: '正常',
        }
        const created = dryRun
          ? { id: `dryrun:entities:${code}`, kind: 'entities', code, version: 1, availability: 'available', fields }
          : await insertFolioRecord(client, { kind: 'entities', code, label: name, fields, actorAuthUserId, actorDisplayName })
        recordUpdate(created)
        resolvedServiceCompanies.set(company.id, created.id)
        recordItem({
          resource: 'serviceCompanies',
          sourceId: company.id,
          sourceLabel: name,
          action: 'inserted',
          folioId: created.id,
          folioCode: created.code,
          folioKind: 'entities',
          backfilledFields: {},
        })
        continue
      }

      if (target.availability === 'archived') {
        resolvedServiceCompanies.set(company.id, target.id)
        recordItem({
          resource: 'serviceCompanies',
          sourceId: company.id,
          sourceLabel: name,
          action: 'aligned-archived',
          folioId: target.id,
          folioCode: target.code,
          folioKind: target.kind,
          backfilledFields: {},
        })
        continue
      }

      const roleConflict = checkEntityRoleCompatibility(target.fields, '我方主体')
      if (roleConflict) {
        recordItem({
          resource: 'serviceCompanies',
          sourceId: company.id,
          sourceLabel: name,
          action: 'conflict',
          folioId: target.id,
          folioCode: target.code,
          folioKind: target.kind,
          backfilledFields: {},
          reason: roleConflict,
        })
        continue
      }

      resolvedServiceCompanies.set(company.id, target.id)
      const { nextFields, patch } = computeBackfillPatch(target.fields, {
        简称: company.short_name.trim() || null,
        主体用途: ['我方主体'],
      })
      if (Object.keys(patch).length > 0) {
        const updated = dryRun
          ? { ...target, version: target.version + 1, fields: nextFields }
          : await backfillFolioRecord(client, target, nextFields, patch, name, actorAuthUserId, actorDisplayName)
        recordUpdate(updated)
        recordItem({
          resource: 'serviceCompanies',
          sourceId: company.id,
          sourceLabel: name,
          action: 'backfilled',
          folioId: updated.id,
          folioCode: updated.code,
          folioKind: updated.kind,
          backfilledFields: patch,
        })
      } else {
        recordItem({
          resource: 'serviceCompanies',
          sourceId: company.id,
          sourceLabel: name,
          action: 'aligned',
          folioId: target.id,
          folioCode: target.code,
          folioKind: target.kind,
          backfilledFields: {},
        })
      }
    }

    // 2. Upstream companies -> folio.records (entities, 往来角色 includes 供应商)
    for (const company of snapshot.upstreamCompanies) {
      const name = company.name.trim()
      const boundId = bindingMap.get(`upstreamCompanies:${company.id}`)
      let target = boundId ? coreById.get(boundId) : undefined
      if (!target) {
        const matches = coreRecords.filter((r) => r.kind === 'entities' && str(r.fields['全名']) === name)
        if (matches.length === 1) target = matches[0]
        else if (matches.length > 1) {
          recordItem({
            resource: 'upstreamCompanies',
            sourceId: company.id,
            sourceLabel: name,
            action: 'conflict',
            folioId: null,
            folioCode: null,
            folioKind: 'entities',
            backfilledFields: {},
            reason: `Folio 中存在 ${matches.length} 条同名上游主体`,
          })
          continue
        }
      }

      if (!target) {
        const code = await allocateCode('entities')
        const fields: Record<string, unknown> = {
          全名: name,
          简称: company.short_name.trim() || null,
          主体用途: ['往来主体'],
          往来角色: ['供应商'],
          所属集团: [],
          税号: null,
          登记地址: null,
          营业执照: [],
          其他资质: [],
          资料状态: '正常',
        }
        const created = dryRun
          ? { id: `dryrun:entities:${code}`, kind: 'entities', code, version: 1, availability: 'available', fields }
          : await insertFolioRecord(client, { kind: 'entities', code, label: name, fields, actorAuthUserId, actorDisplayName })
        recordUpdate(created)
        resolvedUpstreamCompanies.set(company.id, created.id)
        recordItem({
          resource: 'upstreamCompanies',
          sourceId: company.id,
          sourceLabel: name,
          action: 'inserted',
          folioId: created.id,
          folioCode: created.code,
          folioKind: 'entities',
          backfilledFields: {},
        })
        continue
      }

      if (target.availability === 'archived') {
        resolvedUpstreamCompanies.set(company.id, target.id)
        recordItem({
          resource: 'upstreamCompanies',
          sourceId: company.id,
          sourceLabel: name,
          action: 'aligned-archived',
          folioId: target.id,
          folioCode: target.code,
          folioKind: target.kind,
          backfilledFields: {},
        })
        continue
      }

      const roleConflict = checkEntityRoleCompatibility(target.fields, '往来主体', '供应商')
      if (roleConflict) {
        recordItem({
          resource: 'upstreamCompanies',
          sourceId: company.id,
          sourceLabel: name,
          action: 'conflict',
          folioId: target.id,
          folioCode: target.code,
          folioKind: target.kind,
          backfilledFields: {},
          reason: roleConflict,
        })
        continue
      }

      resolvedUpstreamCompanies.set(company.id, target.id)
      const { nextFields, patch } = computeBackfillPatch(target.fields, {
        简称: company.short_name.trim() || null,
        主体用途: ['往来主体'],
        往来角色: ['供应商'],
      })
      if (Object.keys(patch).length > 0) {
        const updated = dryRun
          ? { ...target, version: target.version + 1, fields: nextFields }
          : await backfillFolioRecord(client, target, nextFields, patch, name, actorAuthUserId, actorDisplayName)
        recordUpdate(updated)
        recordItem({
          resource: 'upstreamCompanies',
          sourceId: company.id,
          sourceLabel: name,
          action: 'backfilled',
          folioId: updated.id,
          folioCode: updated.code,
          folioKind: updated.kind,
          backfilledFields: patch,
        })
      } else {
        recordItem({
          resource: 'upstreamCompanies',
          sourceId: company.id,
          sourceLabel: name,
          action: 'aligned',
          folioId: target.id,
          folioCode: target.code,
          folioKind: target.kind,
          backfilledFields: {},
        })
      }
    }

    // 3. Customers -> folio.records (entities or legacy groups)
    for (const customer of snapshot.customers) {
      const name = customer.name.trim()
      const boundId = bindingMap.get(`customers:${customer.id}`)
      let target = boundId ? coreById.get(boundId) : undefined
      if (!target) {
        const entityMatches = coreRecords.filter((r) => r.kind === 'entities' && str(r.fields['全名']) === name)
        if (entityMatches.length === 1) {
          target = entityMatches[0]
        } else if (entityMatches.length > 1) {
          recordItem({
            resource: 'customers',
            sourceId: customer.id,
            sourceLabel: name,
            action: 'conflict',
            folioId: null,
            folioCode: null,
            folioKind: 'entities',
            backfilledFields: {},
            reason: `Folio 中存在 ${entityMatches.length} 条同名客户主体`,
          })
          continue
        } else {
          const groupMatches = coreRecords.filter((r) => r.kind === 'groups' && str(r.fields['集团名称']) === name)
          if (groupMatches.length === 1) target = groupMatches[0]
        }
      }

      if (!target) {
        const code = await allocateCode('entities')
        const fields: Record<string, unknown> = {
          全名: name,
          简称: customer.short_name.trim() || null,
          主体用途: ['往来主体'],
          往来角色: ['客户'],
          所属集团: [],
          税号: null,
          登记地址: null,
          营业执照: [],
          其他资质: [],
          资料状态: '正常',
        }
        const created = dryRun
          ? { id: `dryrun:entities:${code}`, kind: 'entities', code, version: 1, availability: 'available', fields }
          : await insertFolioRecord(client, { kind: 'entities', code, label: name, fields, actorAuthUserId, actorDisplayName })
        recordUpdate(created)
        resolvedCustomers.set(customer.id, { folioId: created.id, kind: 'entities' })
        recordItem({
          resource: 'customers',
          sourceId: customer.id,
          sourceLabel: name,
          action: 'inserted',
          folioId: created.id,
          folioCode: created.code,
          folioKind: 'entities',
          backfilledFields: {},
        })
        continue
      }

      if (target.kind === 'groups') {
        resolvedCustomers.set(customer.id, { folioId: target.id, kind: 'groups' })
        const { nextFields, patch } = computeBackfillPatch(target.fields, { 简称: customer.short_name.trim() || null })
        if (Object.keys(patch).length > 0 && target.availability === 'available') {
          const updated = dryRun
            ? { ...target, version: target.version + 1, fields: nextFields }
            : await backfillFolioRecord(client, target, nextFields, patch, name, actorAuthUserId, actorDisplayName)
          recordUpdate(updated)
          recordItem({
            resource: 'customers',
            sourceId: customer.id,
            sourceLabel: name,
            action: 'backfilled',
            folioId: updated.id,
            folioCode: updated.code,
            folioKind: 'groups',
            backfilledFields: patch,
          })
        } else {
          recordItem({
            resource: 'customers',
            sourceId: customer.id,
            sourceLabel: name,
            action: 'aligned-group',
            folioId: target.id,
            folioCode: target.code,
            folioKind: 'groups',
            backfilledFields: {},
            reason: '历史集团记录，直接对齐 Folio 集团，不重复建主体',
          })
        }
        continue
      }

      if (target.availability === 'archived') {
        resolvedCustomers.set(customer.id, { folioId: target.id, kind: target.kind })
        recordItem({
          resource: 'customers',
          sourceId: customer.id,
          sourceLabel: name,
          action: 'aligned-archived',
          folioId: target.id,
          folioCode: target.code,
          folioKind: target.kind,
          backfilledFields: {},
        })
        continue
      }

      const roleConflict = checkEntityRoleCompatibility(target.fields, '往来主体', '客户')
      if (roleConflict) {
        recordItem({
          resource: 'customers',
          sourceId: customer.id,
          sourceLabel: name,
          action: 'conflict',
          folioId: target.id,
          folioCode: target.code,
          folioKind: target.kind,
          backfilledFields: {},
          reason: roleConflict,
        })
        continue
      }

      resolvedCustomers.set(customer.id, { folioId: target.id, kind: target.kind })
      const { nextFields, patch } = computeBackfillPatch(target.fields, {
        简称: customer.short_name.trim() || null,
        主体用途: ['往来主体'],
        往来角色: ['客户'],
      })
      if (Object.keys(patch).length > 0) {
        const updated = dryRun
          ? { ...target, version: target.version + 1, fields: nextFields }
          : await backfillFolioRecord(client, target, nextFields, patch, name, actorAuthUserId, actorDisplayName)
        recordUpdate(updated)
        recordItem({
          resource: 'customers',
          sourceId: customer.id,
          sourceLabel: name,
          action: 'backfilled',
          folioId: updated.id,
          folioCode: updated.code,
          folioKind: updated.kind,
          backfilledFields: patch,
        })
      } else {
        recordItem({
          resource: 'customers',
          sourceId: customer.id,
          sourceLabel: name,
          action: 'aligned',
          folioId: target.id,
          folioCode: target.code,
          folioKind: target.kind,
          backfilledFields: {},
        })
      }
    }

    // 4. Products -> folio.records (products)
    for (const product of snapshot.products) {
      const officialName = product.official_name.trim()
      const boundId = bindingMap.get(`products:${product.id}`) ?? legacyProductBindingMap.get(product.id)
      let target = boundId ? coreById.get(boundId) : undefined
      if (target && target.kind === 'skus') {
        const parentId = strArray(target.fields['所属产品'])[0]
        if (parentId && coreById.has(parentId)) target = coreById.get(parentId)
      }
      if (!target) {
        const nameMatches = coreRecords.filter(
          (r) =>
            r.kind === 'products' &&
            (str(r.fields['产品名称']) === officialName || str(r.fields['产品全名']) === officialName),
        )
        if (nameMatches.length === 1) {
          target = nameMatches[0]
        } else if (nameMatches.length > 1) {
          const specKey = normalizeSpecKey(product.specification)
          const refined = specKey
            ? nameMatches.filter((r) => normalizeSpecKey(extractProductSpecification(r.fields)) === specKey)
            : []
          if (refined.length === 1) target = refined[0]
          else {
            recordItem({
              resource: 'products',
              sourceId: product.id,
              sourceLabel: officialName,
              action: 'conflict',
              folioId: null,
              folioCode: null,
              folioKind: 'products',
              backfilledFields: {},
              reason: `Folio 中存在 ${nameMatches.length} 条同名产品且规格无法唯一区分`,
            })
            continue
          }
        }
      }

      if (!target) {
        const code = await allocateCode('products')
        const pkg = parseSimpleProductPackaging(product.specification, product.unit)
        const fullName = [officialName, pkg.fullNameSuffix].filter(Boolean).join(' ')
        const fields: Record<string, unknown> = {
          产品全名: fullName,
          产品名称: officialName,
          品牌: null,
          规格名称: pkg.specName,
          每包装净含量: pkg.contentAmount,
          计量单位: pkg.contentUnit,
          包装单位: pkg.packageUnit,
          每包装净重: pkg.netWeightAmount,
          净重单位: pkg.netWeightUnit,
          资料状态: '正常',
        }
        const created = dryRun
          ? { id: `dryrun:products:${code}`, kind: 'products', code, version: 1, availability: 'available', fields }
          : await insertFolioRecord(client, { kind: 'products', code, label: fullName, fields, actorAuthUserId, actorDisplayName })
        recordUpdate(created)
        resolvedProducts.set(product.id, created.id)
        recordItem({
          resource: 'products',
          sourceId: product.id,
          sourceLabel: officialName,
          action: 'inserted',
          folioId: created.id,
          folioCode: created.code,
          folioKind: 'products',
          backfilledFields: {},
        })
        continue
      }

      resolvedProducts.set(product.id, target.id)
      if (target.availability === 'archived') {
        recordItem({
          resource: 'products',
          sourceId: product.id,
          sourceLabel: officialName,
          action: 'aligned-archived',
          folioId: target.id,
          folioCode: target.code,
          folioKind: 'products',
          backfilledFields: {},
          reason: 'Folio 已归档该产品，保持归档不重复建档',
        })
        continue
      }

      const pkg = parseSimpleProductPackaging(product.specification, product.unit)
      const candidates: Record<string, unknown> = {}
      if (pkg.packageUnit) candidates['包装单位'] = pkg.packageUnit
      if ((!str(target.fields['规格名称']) || str(target.fields['规格名称']) === '待完善规格') && pkg.specName !== '待完善规格') {
        candidates['规格名称'] = pkg.specName
        if (pkg.contentAmount !== null) candidates['每包装净含量'] = pkg.contentAmount
        if (pkg.contentUnit) candidates['计量单位'] = pkg.contentUnit
        if (pkg.netWeightAmount !== null) candidates['每包装净重'] = pkg.netWeightAmount
        if (pkg.netWeightUnit) candidates['净重单位'] = pkg.netWeightUnit
      }
      const effectiveCurrent = {
        ...target.fields,
        规格名称: str(target.fields['规格名称']) === '待完善规格' ? null : target.fields['规格名称'],
      }
      const { patch } = computeBackfillPatch(effectiveCurrent, candidates)
      if (Object.keys(patch).length > 0) {
        const finalFields = { ...target.fields, ...patch }
        const updated = dryRun
          ? { ...target, version: target.version + 1, fields: finalFields }
          : await backfillFolioRecord(client, target, finalFields, patch, officialName, actorAuthUserId, actorDisplayName)
        recordUpdate(updated)
        recordItem({
          resource: 'products',
          sourceId: product.id,
          sourceLabel: officialName,
          action: 'backfilled',
          folioId: updated.id,
          folioCode: updated.code,
          folioKind: 'products',
          backfilledFields: patch,
        })
      } else {
        recordItem({
          resource: 'products',
          sourceId: product.id,
          sourceLabel: officialName,
          action: 'aligned',
          folioId: target.id,
          folioCode: target.code,
          folioKind: 'products',
          backfilledFields: {},
        })
      }
    }

    // 5a. Shared Stoka warehouses (`folio_shared_warehouses`, customer_id IS NULL) -> align-only, NEVER mutate
    const supplierGroupIds = new Set(
      coreRecords
        .filter((r) => r.kind === 'groups' && strArray(r.fields['往来角色']).includes('供应商') && !strArray(r.fields['往来角色']).includes('客户'))
        .map((r) => r.id),
    )

    for (const wh of snapshot.sharedWarehouses) {
      const label = wh.warehouse_name.trim() || wh.destination_name.trim()
      const boundId = bindingMap.get(`warehouses:${wh.id}`)
      let target = boundId ? coreById.get(boundId) : undefined
      if (!target) {
        const key = normalizeWarehouseMatchKey(label)
        const matches = coreRecords.filter(
          (r) =>
            r.kind === 'locations' &&
            strArray(r.fields['所属集团']).some((gid) => supplierGroupIds.has(gid)) &&
            normalizeWarehouseMatchKey(str(r.fields['仓库名称'])) === key,
        )
        if (matches.length === 1) target = matches[0]
      }
      if (target) {
        resolvedWarehouses.set(wh.id, target.id)
        stokaSharedLocationIds.add(target.id)
        recordItem({
          resource: 'warehouses',
          sourceId: wh.id,
          sourceLabel: label,
          action: 'aligned-stoka-shared',
          folioId: target.id,
          folioCode: target.code,
          folioKind: 'locations',
          backfilledFields: {},
          reason: 'Stoka/上游共享仓，仅对齐引用不改写',
        })
      } else {
        recordItem({
          resource: 'warehouses',
          sourceId: wh.id,
          sourceLabel: label,
          action: 'conflict',
          folioId: null,
          folioCode: null,
          folioKind: 'locations',
          backfilledFields: {},
          reason: '未在 Folio 供应商仓库中找到对应共享仓',
        })
      }
    }

    // 5b. Customer receiving warehouses (`warehouses`) -> strictly enforce ownership & Stoka boundary
    // Track owner key per location so two unrelated ungrouped customers can never merge onto the same location.
    const claimedLocationOwner = new Map<string, string>()

    for (const wh of snapshot.warehouses) {
      const label = wh.warehouse_name.trim() || wh.destination_name.trim()
      const custTarget = wh.customer_id ? resolvedCustomers.get(wh.customer_id) : undefined
      const custRecord = custTarget ? coreById.get(custTarget.folioId) : undefined
      const customerGroupIds =
        custRecord?.kind === 'groups'
          ? [custRecord.id]
          : strArray(custRecord?.fields['所属集团'])
      const ownerKey =
        customerGroupIds.length > 0
          ? `group:${[...customerGroupIds].sort().join(',')}`
          : `customer:${custTarget?.folioId ?? wh.customer_id ?? wh.id}`

      const boundId = bindingMap.get(`warehouses:${wh.id}`)
      let target = boundId ? coreById.get(boundId) : undefined

      // Validate explicit binding against Stoka boundary & group ownership
      if (target) {
        const locGroups = strArray(target.fields['所属集团'])
        if (target.kind !== 'locations') {
          recordItem({
            resource: 'warehouses',
            sourceId: wh.id,
            sourceLabel: label,
            action: 'conflict',
            folioId: target.id,
            folioCode: target.code,
            folioKind: target.kind,
            backfilledFields: {},
            reason: `现有绑定指向非仓库记录（kind=${target.kind}）`,
          })
          continue
        }
        if (locGroups.some((gid) => supplierGroupIds.has(gid))) {
          const hasReceivingInfo = Boolean(
            wh.receiver_name.trim() || wh.receiver_phone.trim() || wh.receiver_address.trim(),
          )
          if (!hasReceivingInfo) {
            // Empty legacy mirror of a Stoka/supplier warehouse (imported before folio_shared_warehouses existed):
            // align-only, never mutate the Stoka location, and never link it as a customer receiving warehouse.
            resolvedWarehouses.set(wh.id, target.id)
            stokaSharedLocationIds.add(target.id)
            recordItem({
              resource: 'warehouses',
              sourceId: wh.id,
              sourceLabel: label,
              action: 'aligned-stoka-shared',
              folioId: target.id,
              folioCode: target.code,
              folioKind: 'locations',
              backfilledFields: {},
              reason: '历史导入的空信息 Stoka/上游共享仓镜像，仅对齐引用不改写也不绑定客户',
            })
            continue
          }
          recordItem({
            resource: 'warehouses',
            sourceId: wh.id,
            sourceLabel: label,
            action: 'conflict',
            folioId: target.id,
            folioCode: target.code,
            folioKind: target.kind,
            backfilledFields: {},
            reason: '现有绑定指向星双耀/供应商库存仓且含客户收货信息，违反客户收货仓与 Stoka 仓隔离边界',
          })
          continue
        }
        if (customerGroupIds.length > 0 && locGroups.length > 0 && !locGroups.some((gid) => customerGroupIds.includes(gid))) {
          recordItem({
            resource: 'warehouses',
            sourceId: wh.id,
            sourceLabel: label,
            action: 'conflict',
            folioId: target.id,
            folioCode: target.code,
            folioKind: target.kind,
            backfilledFields: {},
            reason: '现有绑定仓库所属集团与客户所属集团不一致',
          })
          continue
        }
        const existingOwner = claimedLocationOwner.get(target.id)
        if (existingOwner && existingOwner !== ownerKey) {
          recordItem({
            resource: 'warehouses',
            sourceId: wh.id,
            sourceLabel: label,
            action: 'conflict',
            folioId: target.id,
            folioCode: target.code,
            folioKind: target.kind,
            backfilledFields: {},
            reason: '多个无共同集团归属的客户仓库绑定到同一 Folio 仓库',
          })
          continue
        }
      }

      if (!target) {
        const key = normalizeWarehouseMatchKey(label)
        if (customerGroupIds.length > 0) {
          // Grouped customer: match strictly within the same customer group
          const groupMatches = coreRecords.filter((r) => {
            if (r.kind !== 'locations') return false
            const locGroups = strArray(r.fields['所属集团'])
            if (locGroups.some((gid) => supplierGroupIds.has(gid))) return false
            return locGroups.some((gid) => customerGroupIds.includes(gid)) && normalizeWarehouseMatchKey(str(r.fields['仓库名称'])) === key
          })
          if (groupMatches.length === 1) {
            target = groupMatches[0]
          } else if (groupMatches.length > 1) {
            const addr = wh.receiver_address.trim()
            const recv = wh.receiver_name.trim()
            const refined = groupMatches.filter(
              (r) =>
                (addr && str(r.fields['详细地址']) === addr) ||
                (recv && str(r.fields['联系人']) === recv),
            )
            if (refined.length === 1) target = refined[0]
            else {
              recordItem({
                resource: 'warehouses',
                sourceId: wh.id,
                sourceLabel: label,
                action: 'conflict',
                folioId: null,
                folioCode: null,
                folioKind: 'locations',
                backfilledFields: {},
                reason: `同集团内存在 ${groupMatches.length} 条同名仓库且地址/联系人无法唯一区分`,
              })
              continue
            }
          }
        } else {
          // Ungrouped customer: NEVER match by name alone — require ownership evidence (existing customer link, exact address, or exact contact+phone)
          const addr = wh.receiver_address.trim()
          const recv = wh.receiver_name.trim()
          const phone = wh.receiver_phone.trim()
          const ungroupedMatches = coreRecords.filter((r) => {
            if (r.kind !== 'locations') return false
            const locGroups = strArray(r.fields['所属集团'])
            if (locGroups.length > 0) return false
            if (normalizeWarehouseMatchKey(str(r.fields['仓库名称'])) !== key) return false
            const priorOwner = claimedLocationOwner.get(r.id)
            if (priorOwner && priorOwner !== ownerKey) return false
            const linkedCustomer = existingWhCustomerMap.get(r.id)
            if (linkedCustomer && custTarget && linkedCustomer !== custTarget.folioId) return false
            const hasLinkEvidence = Boolean(linkedCustomer && custTarget && linkedCustomer === custTarget.folioId)
            const hasAddressEvidence = Boolean(addr && str(r.fields['详细地址']) === addr)
            const hasContactEvidence = Boolean(
              recv && phone && str(r.fields['联系人']) === recv && str(r.fields['联系电话']) === phone,
            )
            return hasLinkEvidence || hasAddressEvidence || hasContactEvidence
          })
          if (ungroupedMatches.length === 1) {
            target = ungroupedMatches[0]
          } else if (ungroupedMatches.length > 1) {
            recordItem({
              resource: 'warehouses',
              sourceId: wh.id,
              sourceLabel: label,
              action: 'conflict',
              folioId: null,
              folioCode: null,
              folioKind: 'locations',
              backfilledFields: {},
              reason: `无集团客户存在 ${ungroupedMatches.length} 条同名同归属候选仓库`,
            })
            continue
          }
        }
      }

      if (!target) {
        const code = await allocateCode('locations')
        const fields: Record<string, unknown> = {
          仓库名称: label,
          所属集团: customerGroupIds,
          所在地区: wh.destination_name.trim() || null,
          详细地址: wh.receiver_address.trim() || null,
          联系人: wh.receiver_name.trim() || null,
          联系电话: wh.receiver_phone.trim() || null,
          资料状态: '正常',
        }
        const created = dryRun
          ? { id: `dryrun:locations:${code}`, kind: 'locations', code, version: 1, availability: 'available', fields }
          : await insertFolioRecord(client, { kind: 'locations', code, label, fields, actorAuthUserId, actorDisplayName })
        recordUpdate(created)
        claimedLocationOwner.set(created.id, ownerKey)
        resolvedWarehouses.set(wh.id, created.id)
        recordItem({
          resource: 'warehouses',
          sourceId: wh.id,
          sourceLabel: label,
          action: 'inserted',
          folioId: created.id,
          folioCode: created.code,
          folioKind: 'locations',
          backfilledFields: {},
        })
        continue
      }

      claimedLocationOwner.set(target.id, ownerKey)
      resolvedWarehouses.set(wh.id, target.id)
      if (target.availability === 'archived') {
        recordItem({
          resource: 'warehouses',
          sourceId: wh.id,
          sourceLabel: label,
          action: 'aligned-archived',
          folioId: target.id,
          folioCode: target.code,
          folioKind: 'locations',
          backfilledFields: {},
        })
        continue
      }

      const { nextFields, patch } = computeBackfillPatch(target.fields, {
        所在地区: wh.destination_name.trim() || null,
        详细地址: wh.receiver_address.trim() || null,
        联系人: wh.receiver_name.trim() || null,
        联系电话: wh.receiver_phone.trim() || null,
      })
      if (Object.keys(patch).length > 0) {
        const updated = dryRun
          ? { ...target, version: target.version + 1, fields: nextFields }
          : await backfillFolioRecord(client, target, nextFields, patch, label, actorAuthUserId, actorDisplayName)
        recordUpdate(updated)
        recordItem({
          resource: 'warehouses',
          sourceId: wh.id,
          sourceLabel: label,
          action: 'backfilled',
          folioId: updated.id,
          folioCode: updated.code,
          folioKind: 'locations',
          backfilledFields: patch,
        })
      } else {
        recordItem({
          resource: 'warehouses',
          sourceId: wh.id,
          sourceLabel: label,
          action: 'aligned',
          folioId: target.id,
          folioCode: target.code,
          folioKind: 'locations',
          backfilledFields: {},
        })
      }
    }

    // 6. Contracts -> folio.contracts (strict identity & direction validation; preserve ungrouped purchase customer link)
    const contractsByOriginalNumber = new Map<string, CoreContractRow[]>()
    const contractsByCode = new Map<string, CoreContractRow[]>()
    const indexContract = (c: CoreContractRow) => {
      const orig = c.original_contract_number?.trim().toLowerCase()
      if (orig) {
        const list = contractsByOriginalNumber.get(orig) ?? []
        list.push(c)
        contractsByOriginalNumber.set(orig, list)
      }
      const code = c.code?.trim().toLowerCase()
      if (code) {
        const list = contractsByCode.get(code) ?? []
        list.push(c)
        contractsByCode.set(code, list)
      }
    }
    for (const c of coreContracts) indexContract(c)

    for (const contract of snapshot.contracts) {
      const contractNumber = contract.contract_number.trim()
      if (!contractNumber) continue
      const normalizedNumber = contractNumber.toLowerCase()

      const custTarget = contract.customer_id ? resolvedCustomers.get(contract.customer_id) : undefined
      const custRecord = custTarget ? coreById.get(custTarget.folioId) : undefined
      const customerGroupId =
        custRecord?.kind === 'groups'
          ? custRecord.id
          : strArray(custRecord?.fields['所属集团'])[0] ?? null
      const contractKind: FolioContractKind =
        contract.contract_type === 'upstream'
          ? 'purchase'
          : contract.contract_type === 'downstream'
            ? 'sale'
            : 'other'
      const signedDate = isValidIsoDate(contract.added_date.trim()) ? contract.added_date.trim() : null

      // Match by original_contract_number first, then by Folio code — never silently pick one of multiple matches
      const origMatches = contractsByOriginalNumber.get(normalizedNumber) ?? []
      const codeMatches = origMatches.length === 0 ? (contractsByCode.get(normalizedNumber) ?? []) : []
      const candidates = origMatches.length > 0 ? origMatches : codeMatches

      if (candidates.length > 1) {
        recordItem({
          resource: 'contracts',
          sourceId: contract.id,
          sourceLabel: contractNumber,
          action: 'conflict',
          folioId: null,
          folioCode: null,
          folioKind: 'contracts',
          backfilledFields: {},
          reason: `Folio 中存在 ${candidates.length} 条同编号合同，无法唯一对齐`,
        })
        continue
      }

      const existing = candidates[0]

      if (!existing) {
        const code = await allocateCode('contracts')
        const title = contract.description.trim() || `${CONTRACT_KIND_TO_LABEL[contractKind]} ${contractNumber}`
        // Only bind customer entity as counterparty for downstream (sale) contracts;
        // for upstream (purchase) contracts, customer_group_id records the served group,
        // and ungrouped customers are preserved in `formdesk_contract_customers` without mislabeling customer as supplier.
        const counterpartyEntityIds =
          contractKind === 'sale' && custRecord?.kind === 'entities' ? [custRecord.id] : []

        if (dryRun) {
          const fakeContract: CoreContractRow = {
            id: `dryrun:contracts:${code}`,
            code,
            title,
            original_contract_number: contractNumber,
            contract_kind: contractKind,
            customer_group_id: customerGroupId,
            signed_date: signedDate,
            notes: contract.description.trim() || null,
            status: 'active',
            version: 1,
          }
          indexContract(fakeContract)
          if (contractKind !== 'sale' && !customerGroupId && custRecord?.kind === 'entities') {
            resolvedContractCustomers.set(fakeContract.id, custRecord.id)
          }
          recordItem({
            resource: 'contracts',
            sourceId: contract.id,
            sourceLabel: contractNumber,
            action: 'inserted',
            folioId: fakeContract.id,
            folioCode: code,
            folioKind: 'contracts',
            backfilledFields: {},
          })
        } else {
          const created = await createFolioContract(client, {
            code,
            title,
            originalContractNumber: contractNumber,
            contractKind,
            documentNature: 'formal',
            ownEntityIds: [],
            counterpartyEntityIds,
            customerGroupId,
            signedDate,
            notes: contract.description.trim() || null,
            actorAuthUserId,
            actorDisplayName,
            originApp: 'formdesk',
          })
          indexContract({
            id: created.id,
            code: created.code,
            title: created.title,
            original_contract_number: created.originalContractNumber,
            contract_kind: created.contractKind,
            customer_group_id: created.customerGroupId,
            signed_date: created.signedDate,
            notes: created.notes,
            status: created.status,
            version: created.version,
          })
          if (contractKind !== 'sale' && !customerGroupId && custRecord?.kind === 'entities') {
            resolvedContractCustomers.set(created.id, custRecord.id)
          }
          recordItem({
            resource: 'contracts',
            sourceId: contract.id,
            sourceLabel: contractNumber,
            action: 'inserted',
            folioId: created.id,
            folioCode: created.code,
            folioKind: 'contracts',
            backfilledFields: {},
          })
        }
        continue
      }

      // Validate contract direction & group compatibility before aligning or backfilling
      if (existing.contract_kind !== contractKind) {
        recordItem({
          resource: 'contracts',
          sourceId: contract.id,
          sourceLabel: contractNumber,
          action: 'conflict',
          folioId: existing.id,
          folioCode: existing.code,
          folioKind: 'contracts',
          backfilledFields: {},
          reason: `合同类型不一致：Folio 为 ${existing.contract_kind}，FormDesk 为 ${contractKind}`,
        })
        continue
      }
      if (existing.customer_group_id && customerGroupId && existing.customer_group_id !== customerGroupId) {
        recordItem({
          resource: 'contracts',
          sourceId: contract.id,
          sourceLabel: contractNumber,
          action: 'conflict',
          folioId: existing.id,
          folioCode: existing.code,
          folioKind: 'contracts',
          backfilledFields: {},
          reason: `合同客户集团不一致：Folio 为 ${existing.customer_group_id}，FormDesk 为 ${customerGroupId}`,
        })
        continue
      }

      if (contractKind !== 'sale' && !customerGroupId && !existing.customer_group_id && custRecord?.kind === 'entities') {
        resolvedContractCustomers.set(existing.id, custRecord.id)
      }

      // Existing Folio contract: ONLY backfill empty columns with optimistic version check
      const patch: Record<string, unknown> = {}
      if (!existing.customer_group_id && customerGroupId) patch['customer_group_id'] = customerGroupId
      if (!existing.signed_date && signedDate) patch['signed_date'] = signedDate
      if (!existing.notes && contract.description.trim()) patch['notes'] = contract.description.trim()

      if (Object.keys(patch).length > 0) {
        if (!dryRun) {
          const updateRes = await client.query(
            `UPDATE folio.contracts
             SET customer_group_id = COALESCE(customer_group_id, $2),
                 signed_date = COALESCE(signed_date, $3::date),
                 notes = COALESCE(notes, $4),
                 version = version + 1,
                 updated_at = now()
             WHERE id = $1 AND version = $5`,
            [
              existing.id,
              patch['customer_group_id'] ?? null,
              patch['signed_date'] ?? null,
              patch['notes'] ?? null,
              existing.version,
            ],
          )
          if ((updateRes.rowCount ?? 0) !== 1) {
            throw new Error(
              `并发修改冲突：Folio 合同 ${existing.code}（期望版本 ${existing.version}）已被其他操作更新，请重新干跑核验`,
            )
          }
          existing.version += 1
        }
        recordItem({
          resource: 'contracts',
          sourceId: contract.id,
          sourceLabel: contractNumber,
          action: 'backfilled',
          folioId: existing.id,
          folioCode: existing.code,
          folioKind: 'contracts',
          backfilledFields: patch,
        })
      } else {
        recordItem({
          resource: 'contracts',
          sourceId: contract.id,
          sourceLabel: contractNumber,
          action: 'aligned',
          folioId: existing.id,
          folioCode: existing.code,
          folioKind: 'contracts',
          backfilledFields: {},
        })
      }
    }

    // Build group -> active customer entity IDs map for expanding legacy group permissions
    const groupMemberEntityIds = new Map<string, string[]>()
    for (const rec of coreRecords) {
      if (
        rec.kind === 'entities' &&
        rec.availability === 'available' &&
        strArray(rec.fields['主体用途']).includes('往来主体') &&
        strArray(rec.fields['往来角色']).includes('客户')
      ) {
        for (const gid of strArray(rec.fields['所属集团'])) {
          const list = groupMemberEntityIds.get(gid) ?? []
          list.push(rec.id)
          groupMemberEntityIds.set(gid, list)
        }
      }
    }

    // Validate SQLite alignment plan (including UNIQUE(resource_type, folio_record_id)) BEFORE committing PG!
    const sqlitePlan = buildSqliteAlignmentPlan(
      {
        customers: resolvedCustomers,
        serviceCompanies: resolvedServiceCompanies,
        upstreamCompanies: resolvedUpstreamCompanies,
        products: resolvedProducts,
        warehouses: resolvedWarehouses,
        stokaSharedLocationIds,
        contractCustomers: resolvedContractCustomers,
        groupMemberEntityIds,
      },
      snapshot,
    )
    for (const conflictItem of sqlitePlan.bindingConflicts) {
      recordItem(conflictItem)
    }

    const allConflicts = items.filter((item) => item.action === 'conflict')

    // Abort and rollback PG if ANY conflict was detected — never commit partial changes!
    if (!dryRun && allConflicts.length > 0) {
      await client.query('ROLLBACK')
      return {
        dryRun: false,
        abortedOnConflicts: true,
        summary,
        conflicts: allConflicts,
        items,
        sqliteAlignment: sqlitePlan.summary,
        sequenceWatermarks: simulatedWatermarks,
      }
    }

    const finalWatermarks = dryRun ? simulatedWatermarks : await syncSequencesToMax(client)

    if (!dryRun) {
      await client.query('COMMIT')
    }

    let sqliteAlignment = sqlitePlan.summary
    if (!dryRun && shouldAlignSqlite) {
      try {
        sqliteAlignment = applySqliteAlignmentPlan(options.formdeskSqlitePath, sqlitePlan)
      } catch (sqliteError) {
        throw new Error(
          `Core PG 事务已提交，但 FormDesk SQLite 对齐阶段失败（幂等脚本可安全重跑以完成 SQLite 对齐）：${sqliteError instanceof Error ? sqliteError.message : String(sqliteError)}`,
        )
      }
    }

    return {
      dryRun,
      abortedOnConflicts: false,
      summary,
      conflicts: allConflicts,
      items,
      sqliteAlignment,
      sequenceWatermarks: finalWatermarks,
    }
  } catch (error) {
    if (!dryRun) {
      await client.query('ROLLBACK').catch(() => {})
    }
    throw error
  } finally {
    client.release()
  }
}
