import type { Pool, PoolClient, QueryResultRow } from 'pg'
import { ensureFolioFieldOptionsSchema, ensureFolioRoleModelMigrated } from './folioRoleMigration.js'
import { ensureOriginalContractNumberMerged } from './originalContractNumberMerge.js'
import { clearCoreSchemaCache } from './schemaCache.js'

export type Queryable = Pick<Pool | PoolClient, 'query'>

export const AUTO_NUMBER_KINDS = ['groups', 'entities', 'products', 'locations', 'contracts'] as const
export type AutoNumberKind = (typeof AUTO_NUMBER_KINDS)[number]

export const FOLIO_SEQUENCE_MAP: Record<AutoNumberKind, { prefix: string; sequenceName: string; padLength: number }> = {
  groups: { prefix: 'FG', sequenceName: 'folio_seq_fg', padLength: 6 },
  entities: { prefix: 'FE', sequenceName: 'folio_seq_fe', padLength: 6 },
  products: { prefix: 'FP', sequenceName: 'folio_seq_fp', padLength: 6 },
  locations: { prefix: 'FL', sequenceName: 'folio_seq_fl', padLength: 6 },
  contracts: { prefix: 'FC', sequenceName: 'folio_seq_fc', padLength: 6 },
}

export function isAutoNumberKind(kind: string): kind is AutoNumberKind {
  return (AUTO_NUMBER_KINDS as readonly string[]).includes(kind)
}

export function formatFolioCode(kind: AutoNumberKind, seqValue: number): string {
  const { prefix, padLength } = FOLIO_SEQUENCE_MAP[kind]
  return `${prefix}-${String(seqValue).padStart(padLength, '0')}`
}

export function extractSequenceNumber(prefix: string, code: string | null | undefined): number | null {
  if (!code) return null
  const match = new RegExp(`^${prefix}-(\\d+)$`).exec(code.trim())
  if (!match) return null
  const parsed = Number.parseInt(match[1], 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

/**
 * Ensures the unified Core PG `folio` schema, native sequences, and tables exist.
 * Idempotent and compatible with both PostgreSQL 16+ and pg-mem.
 */
export async function ensureCoreSchema(client: Queryable): Promise<void> {
  await client.query(`CREATE SCHEMA IF NOT EXISTS folio`)

  for (const { sequenceName } of Object.values(FOLIO_SEQUENCE_MAP)) {
    const exists = await client.query(
      `SELECT 1 FROM information_schema.sequences WHERE sequence_schema = 'public' AND sequence_name = $1 LIMIT 1`,
      [sequenceName],
    ).catch(() => ({ rowCount: 0 }))
    if (!exists.rowCount) {
      await client.query(`CREATE SEQUENCE IF NOT EXISTS public.${sequenceName}`).catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error)
        if (!msg.includes('already exists') && !msg.includes('checkAstCoverage') && !msg.includes('.options')) throw error
      })
    }
  }

  const alreadyReady = await client
    .query(`SELECT 1 FROM folio.contracts LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (alreadyReady) {
    await ensureFolioFilePurposeSchema(client)
    await ensureSigningAssetSchema(client)
    await ensureContractProductQuotaColumns(client)
    await ensureContractCommercialColumns(client)
    await ensureContractDraftsSchema(client)
    await ensureContractDeletionSchema(client)
    await ensurePactaCoreSchema(client)
    await ensureContractHierarchyAndM2mSchema(client)
    await ensureFolioFieldOptionsSchema(client)
    await ensureFolioRoleModelMigrated(client)
    await ensureOriginalContractNumberMerged(client)
    await ensureUnifiedBusinessCostSchema(client)
    return
  }

  await client.query(`
    CREATE TABLE IF NOT EXISTS folio.records (
      id text PRIMARY KEY,
      kind text NOT NULL CHECK (kind IN ('groups', 'entities', 'memberships', 'products', 'skus', 'locations', 'contracts')),
      code text,
      fields jsonb NOT NULL DEFAULT '{}'::jsonb,
      version integer NOT NULL DEFAULT 1,
      availability text NOT NULL DEFAULT 'available' CHECK (availability IN ('available', 'archived')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_folio_records_code ON folio.records (code) WHERE code IS NOT NULL`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_folio_records_kind_updated ON folio.records (kind, updated_at)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS folio.record_revisions (
      id text PRIMARY KEY,
      record_id text NOT NULL REFERENCES folio.records(id),
      version integer NOT NULL,
      fields jsonb NOT NULL DEFAULT '{}'::jsonb,
      code text,
      availability text NOT NULL DEFAULT 'available',
      source text NOT NULL DEFAULT 'folio',
      actor_auth_user_id text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_folio_record_revisions_ver ON folio.record_revisions (record_id, version)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_folio_record_revisions_record ON folio.record_revisions (record_id)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS folio.record_changes (
      id text PRIMARY KEY,
      record_id text NOT NULL,
      kind text NOT NULL,
      code text,
      label text NOT NULL DEFAULT '',
      version integer,
      action text NOT NULL,
      origin_system text NOT NULL DEFAULT 'folio',
      origin_app text,
      actor_auth_user_id text,
      actor_display_name text,
      occurred_at timestamptz,
      detected_at timestamptz NOT NULL DEFAULT now(),
      field_changes jsonb NOT NULL DEFAULT '[]'::jsonb,
      evidence jsonb NOT NULL DEFAULT '{}'::jsonb
    )
  `)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_folio_record_changes_record ON folio.record_changes (record_id, detected_at)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_folio_record_changes_kind ON folio.record_changes (kind, detected_at)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS folio.files (
      id text PRIMARY KEY,
      file_name text NOT NULL,
      mime_type text NOT NULL,
      byte_size integer NOT NULL CHECK (byte_size > 0),
      sha256 text NOT NULL,
      storage_key text NOT NULL,
      owner_auth_user_id text NOT NULL,
      asset_purpose text NOT NULL DEFAULT 'general' CHECK (asset_purpose IN ('general', 'ar_ap_invoice', 'ar_ap_payment')),
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_folio_files_sha256 ON folio.files (sha256)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS folio.contracts (
      id text PRIMARY KEY,
      code text NOT NULL UNIQUE,
      title text NOT NULL,
      original_contract_number text,
      contract_kind text NOT NULL CHECK (contract_kind IN ('purchase', 'sale', 'transport', 'tripartite', 'other')),
      document_nature text NOT NULL CHECK (document_nature IN ('formal', 'framework', 'addendum', 'quotation', 'other')),
      customer_group_id text REFERENCES folio.records(id),
      parent_contract_id text,
      signed_date date,
      effective_date date,
      expiry_date date,
      currency text CHECK (currency IS NULL OR currency IN ('CNY', 'USD', 'HKD', 'EUR')),
      total_amount numeric(18, 2) CHECK (total_amount IS NULL OR total_amount >= 0),
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'deleted')),
      deleted_at timestamptz,
      deleted_by_auth_user_id text,
      deleted_by_display_name text,
      pre_delete_status text,
      party_roles_summary text,
      notes text,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK (effective_date IS NULL OR expiry_date IS NULL OR expiry_date >= effective_date),
      CONSTRAINT chk_folio_contracts_deleted_state CHECK (
        (status = 'deleted' AND deleted_at IS NOT NULL AND pre_delete_status IN ('active', 'archived'))
        OR (status IN ('active', 'archived') AND deleted_at IS NULL AND pre_delete_status IS NULL)
      )
    )
  `)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_folio_contracts_kind ON folio.contracts (contract_kind)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_folio_contracts_status ON folio.contracts (status)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_folio_contracts_customer_group ON folio.contracts (customer_group_id)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_folio_contracts_parent ON folio.contracts (parent_contract_id)`)
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_folio_contracts_deleted_at ON folio.contracts (deleted_at) WHERE status = 'deleted'`,
  ).catch(() => {})

  await client.query(`
    CREATE TABLE IF NOT EXISTS folio.contract_parties (
      id text PRIMARY KEY,
      contract_id text NOT NULL REFERENCES folio.contracts(id) ON DELETE CASCADE,
      entity_id text NOT NULL REFERENCES folio.records(id),
      party_side text NOT NULL CHECK (party_side IN ('own', 'counterparty')),
      role_label text,
      sort_order integer NOT NULL DEFAULT 0
    )
  `)
  await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_folio_contract_parties_side_entity ON folio.contract_parties (contract_id, party_side, entity_id)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_folio_contract_parties_contract ON folio.contract_parties (contract_id)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS folio.contract_products (
      id text PRIMARY KEY,
      contract_id text NOT NULL REFERENCES folio.contracts(id) ON DELETE CASCADE,
      product_id text NOT NULL REFERENCES folio.records(id),
      tier_index integer NOT NULL DEFAULT 0 CHECK (tier_index >= 0),
      tier_label text,
      ratio_percent numeric(7, 4) CHECK (ratio_percent IS NULL OR (ratio_percent > 0 AND ratio_percent <= 100)),
      agreed_quantity numeric(18, 3) CHECK (agreed_quantity IS NULL OR agreed_quantity > 0),
      agreed_unit text,
      unit_weight_kg numeric(18, 4) CHECK (unit_weight_kg IS NULL OR unit_weight_kg > 0),
      agreed_qty_ton numeric(18, 3) CHECK (agreed_qty_ton IS NULL OR agreed_qty_ton > 0),
      quota_deduction_basis text NOT NULL DEFAULT 'auto_direction' CHECK (quota_deduction_basis IN ('auto_direction', 'outbound', 'received')),
      sort_order integer NOT NULL DEFAULT 0,
      UNIQUE (contract_id, product_id, tier_index)
    )
  `)
  await client.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_folio_contract_products_tier ON folio.contract_products (contract_id, product_id, tier_index)`,
  )
  await client.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_folio_contract_products_id ON folio.contract_products (id) WHERE id IS NOT NULL`,
  )

  await client.query(`
    CREATE TABLE IF NOT EXISTS folio.contract_files (
      contract_id text NOT NULL REFERENCES folio.contracts(id) ON DELETE CASCADE,
      file_id text NOT NULL REFERENCES folio.files(id),
      sort_order integer NOT NULL DEFAULT 0,
      PRIMARY KEY (contract_id, file_id)
    )
  `)

  await client.query(`
    CREATE TABLE IF NOT EXISTS folio.contacts (
      id text PRIMARY KEY,
      entity_id text NOT NULL REFERENCES folio.records(id),
      name text NOT NULL,
      phone text NOT NULL DEFAULT '',
      role_phones jsonb NOT NULL DEFAULT '[]'::jsonb,
      status text NOT NULL DEFAULT '正常' CHECK (status IN ('正常', '归档')),
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_folio_contacts_entity ON folio.contacts (entity_id)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS folio.contact_revisions (
      id text PRIMARY KEY,
      contact_id text NOT NULL REFERENCES folio.contacts(id),
      snapshot jsonb NOT NULL,
      actor_auth_user_id text NOT NULL,
      actor_display_name text,
      recorded_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_folio_contact_revisions_contact ON folio.contact_revisions (contact_id)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS folio.capability_overrides (
      auth_user_id text PRIMARY KEY,
      allow jsonb NOT NULL DEFAULT '[]'::jsonb,
      deny jsonb NOT NULL DEFAULT '[]'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)

  await client.query(`
    CREATE TABLE IF NOT EXISTS folio.catalog_groupings (
      kind text PRIMARY KEY,
      field text NOT NULL DEFAULT '',
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)

  await client.query(`
    CREATE TABLE IF NOT EXISTS folio.audit_logs (
      id text PRIMARY KEY,
      actor_auth_user_id text NOT NULL,
      actor_display_name text,
      action text NOT NULL,
      target_type text NOT NULL,
      target_id text NOT NULL,
      details jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_folio_audit_logs_target ON folio.audit_logs (target_type, target_id)`)

  await ensureSigningAssetSchema(client)
  await ensureContractProductQuotaColumns(client)
  await ensureContractCommercialColumns(client)
  await ensureContractDraftsSchema(client)
  await ensureContractDeletionSchema(client)
  await ensurePactaCoreSchema(client)
  await ensureContractHierarchyAndM2mSchema(client)
  await ensureFolioFieldOptionsSchema(client)
  await ensureFolioRoleModelMigrated(client)
  await ensureUnifiedBusinessCostSchema(client)
  clearCoreSchemaCache(client)
}

export const PACTA_SEQUENCE_MAP = {
  batches: { prefix: 'PD', sequenceName: 'pacta_seq_pd', padLength: 6 },
  vehicles: { prefix: 'PV', sequenceName: 'pacta_seq_pv', padLength: 6 },
  invoiceSubmissions: { prefix: 'PI', sequenceName: 'pacta_seq_pi', padLength: 6 },
  businessCosts: { prefix: 'BC', sequenceName: 'pacta_seq_bc', padLength: 6 },
} as const

export type PactaSequenceKind = keyof typeof PACTA_SEQUENCE_MAP

export function formatPactaCode(kind: PactaSequenceKind, seqValue: number): string {
  const { prefix, padLength } = PACTA_SEQUENCE_MAP[kind]
  return `${prefix}-${String(seqValue).padStart(padLength, '0')}`
}

export async function nextPactaCode(client: Queryable, kind: PactaSequenceKind): Promise<string> {
  const { sequenceName } = PACTA_SEQUENCE_MAP[kind]
  await acquireAdvisoryXactLock(client, `pacta:seq:${sequenceName}`)
  const row = (await client.query<QueryResultRow & { val: string | number }>(`SELECT nextval('${sequenceName}') AS val`)).rows[0]
  const seqVal = Number(row?.val)
  if (!Number.isSafeInteger(seqVal) || seqVal < 1) {
    throw new Error(`Invalid pacta sequence value for ${kind}: ${String(row?.val)}`)
  }
  return formatPactaCode(kind, seqVal)
}

export async function syncPactaSequencesToMax(poolOrClient: Queryable): Promise<Record<PactaSequenceKind, number>> {
  const watermarks = {} as Record<PactaSequenceKind, number>
  const tableByKind: Record<PactaSequenceKind, string> = {
    batches: 'pacta.dispatch_batches',
    vehicles: 'pacta.vehicle_groups',
    invoiceSubmissions: 'pacta.invoice_submissions',
    businessCosts: 'public.other_cost_items',
  }

  for (const kind of Object.keys(PACTA_SEQUENCE_MAP) as PactaSequenceKind[]) {
    const { prefix, sequenceName } = PACTA_SEQUENCE_MAP[kind]
    const runOne = async (client: Queryable): Promise<number> => {
      await acquireAdvisoryXactLock(client, `pacta:seq:${sequenceName}`)
      let maxVal = 0
      const rows = (
        await client
          .query<QueryResultRow & { code: string | null }>(`SELECT code FROM ${tableByKind[kind]} WHERE code IS NOT NULL`)
          .catch(() => ({ rows: [] as Array<{ code: string | null }> }))
      ).rows
      for (const row of rows) {
        const n = extractSequenceNumber(prefix, row.code)
        if (n !== null && n > maxVal) maxVal = n
      }
      return advanceSequenceMonotonically(client, sequenceName, maxVal)
    }

    if (isPoolLike(poolOrClient)) {
      const txClient = await poolOrClient.connect()
      try {
        await txClient.query('BEGIN')
        watermarks[kind] = await runOne(txClient)
        await txClient.query('COMMIT')
      } catch (error) {
        await txClient.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        txClient.release()
      }
    } else {
      watermarks[kind] = await runOne(poolOrClient)
    }
  }
  return watermarks
}

/**
 * Non-destructively adds physical agreed-quantity columns onto `folio.contract_products`
 * and backfills `id` for existing rows. Compatible with PostgreSQL 16+ and pg-mem.
 */
export async function ensureContractProductQuotaColumns(client: Queryable): Promise<void> {
  const hasColumn = async (col: string) =>
    client
      .query(`SELECT ${col} FROM folio.contract_products LIMIT 0`)
      .then(() => true)
      .catch(() => false)

  if (!(await hasColumn('id'))) {
    await client.query(`ALTER TABLE folio.contract_products ADD COLUMN id text`)
  }
  if (!(await hasColumn('agreed_quantity'))) {
    await client.query(`ALTER TABLE folio.contract_products ADD COLUMN agreed_quantity numeric(18, 3)`)
  }
  if (!(await hasColumn('agreed_unit'))) {
    await client.query(`ALTER TABLE folio.contract_products ADD COLUMN agreed_unit text`)
  }
  if (!(await hasColumn('unit_weight_kg'))) {
    await client.query(`ALTER TABLE folio.contract_products ADD COLUMN unit_weight_kg numeric(18, 4)`)
  }
  if (!(await hasColumn('agreed_qty_ton'))) {
    await client.query(`ALTER TABLE folio.contract_products ADD COLUMN agreed_qty_ton numeric(18, 3)`)
  }
  if (!(await hasColumn('quota_deduction_basis'))) {
    await client.query(
      `ALTER TABLE folio.contract_products ADD COLUMN quota_deduction_basis text NOT NULL DEFAULT 'auto_direction'`,
    )
  }

  const missingIds = (
    await client
      .query<QueryResultRow & { contract_id: string; product_id: string }>(
        `SELECT contract_id, product_id FROM folio.contract_products WHERE id IS NULL`,
      )
      .catch(() => ({ rows: [] as Array<{ contract_id: string; product_id: string }> }))
  ).rows
  for (const row of missingIds) {
    await client.query(
      `UPDATE folio.contract_products SET id = $3 WHERE contract_id = $1 AND product_id = $2 AND id IS NULL`,
      [row.contract_id, row.product_id, `${row.contract_id}:${row.product_id}`],
    )
  }
  await client
    .query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_folio_contract_products_id ON folio.contract_products (id) WHERE id IS NOT NULL`)
    .catch(() => {})
  clearCoreSchemaCache(client)
}

/**
 * Non-destructively adds commercial term columns onto `folio.contracts` and `folio.contract_products`
 * so Pacta, Folio, and Richer share a single authoritative contract record in Core PostgreSQL.
 * Strictly additive and compatible with both PostgreSQL 16+ and pg-mem.
 */
export async function ensureContractCommercialColumns(client: Queryable): Promise<void> {
  const hasColumn = async (table: string, col: string) =>
    client
      .query(`SELECT ${col} FROM ${table} LIMIT 0`)
      .then(() => true)
      .catch(() => false)

  if (!(await hasColumn('folio.contracts', 'commercial_terms_scope'))) {
    await client.query(`ALTER TABLE folio.contracts ADD COLUMN commercial_terms_scope text NOT NULL DEFAULT 'unified'`)
  }
  if (!(await hasColumn('folio.contracts', 'tax_basis'))) {
    await client.query(`ALTER TABLE folio.contracts ADD COLUMN tax_basis text`)
  }
  if (!(await hasColumn('folio.contracts', 'trade_term'))) {
    await client.query(`ALTER TABLE folio.contracts ADD COLUMN trade_term text`)
  }
  if (!(await hasColumn('folio.contracts', 'price_basis'))) {
    await client.query(`ALTER TABLE folio.contracts ADD COLUMN price_basis text`)
  }
  if (!(await hasColumn('folio.contracts', 'payment_days'))) {
    await client.query(`ALTER TABLE folio.contracts ADD COLUMN payment_days integer`)
  }

  if (!(await hasColumn('folio.contract_products', 'pricing_mode'))) {
    await client.query(`ALTER TABLE folio.contract_products ADD COLUMN pricing_mode text NOT NULL DEFAULT 'unit_price'`)
  }
  if (!(await hasColumn('folio.contract_products', 'unit_price'))) {
    await client.query(`ALTER TABLE folio.contract_products ADD COLUMN unit_price numeric(18, 6)`)
  }
  if (!(await hasColumn('folio.contract_products', 'line_total_amount'))) {
    await client.query(`ALTER TABLE folio.contract_products ADD COLUMN line_total_amount numeric(18, 2)`)
  }
  if (!(await hasColumn('folio.contract_products', 'tax_rate'))) {
    await client.query(`ALTER TABLE folio.contract_products ADD COLUMN tax_rate numeric(6, 2)`)
  }
  if (!(await hasColumn('folio.contract_products', 'tax_basis'))) {
    await client.query(`ALTER TABLE folio.contract_products ADD COLUMN tax_basis text`)
  }
  if (!(await hasColumn('folio.contract_products', 'trade_term'))) {
    await client.query(`ALTER TABLE folio.contract_products ADD COLUMN trade_term text`)
  }
  if (!(await hasColumn('folio.contract_products', 'price_basis'))) {
    await client.query(`ALTER TABLE folio.contract_products ADD COLUMN price_basis text`)
  }
  if (!(await hasColumn('folio.contract_products', 'payment_days'))) {
    await client.query(`ALTER TABLE folio.contract_products ADD COLUMN payment_days integer`)
  }
  clearCoreSchemaCache(client)
}

/**
 * Ensures the shared `folio.contract_drafts` table exists so drafts created in Pacta or Folio
 * are persisted cleanly in Core PG and synchronized across both apps for the same user.
 */
export async function ensureContractDraftsSchema(client: Queryable): Promise<void> {
  const ready = await client
    .query(`SELECT 1 FROM folio.contract_drafts LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (ready) return

  await client.query(`
    CREATE TABLE IF NOT EXISTS folio.contract_drafts (
      id text PRIMARY KEY,
      owner_auth_user_id text NOT NULL,
      origin_app text NOT NULL DEFAULT 'folio',
      title text NOT NULL DEFAULT '',
      contract_kind text NOT NULL DEFAULT 'purchase',
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      status text NOT NULL DEFAULT 'editing' CHECK (status IN ('editing', 'completed', 'archived')),
      completed_contract_id text,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_folio_contract_drafts_owner_status ON folio.contract_drafts (owner_auth_user_id, status, updated_at)`,
  )
  clearCoreSchemaCache(client)
}

/**
 * Read-only preview of the next Folio contract code (`FC-XXXXXX`).
 * Never invokes `nextval()`, so drafts and form previews never consume sequence numbers.
 */
export async function previewNextFolioContractCode(
  client: Queryable,
  fallbackCodes: Array<string | null | undefined> = [],
): Promise<{ nextCode: string; nextSequence: number }> {
  let maxExisting = 0
  for (const code of fallbackCodes) {
    const n = extractSequenceNumber('FC', code)
    if (n !== null && n > maxExisting) maxExisting = n
  }

  let seqNext: number | null = null
  const seqRow = await client
    .query<QueryResultRow & { last_value: string | number; is_called: boolean }>(
      `SELECT last_value, is_called FROM public.folio_seq_fc`,
    )
    .then((res) => res.rows[0] ?? null)
    .catch(() => null)
  if (seqRow) {
    const lastVal = Number(seqRow.last_value)
    if (Number.isSafeInteger(lastVal) && lastVal >= 1) {
      seqNext = seqRow.is_called ? lastVal + 1 : lastVal
    }
  }

  const folioContractRows = await client
    .query<QueryResultRow & { code: string | null }>(`SELECT code FROM folio.contracts WHERE code IS NOT NULL`)
    .then((res) => res.rows)
    .catch(() => [])
  for (const row of folioContractRows) {
    const n = extractSequenceNumber('FC', row.code)
    if (n !== null && n > maxExisting) maxExisting = n
  }

  const folioRecordRows = await client
    .query<QueryResultRow & { code: string | null }>(
      `SELECT code FROM folio.records WHERE kind = 'contracts' AND code IS NOT NULL`,
    )
    .then((res) => res.rows)
    .catch(() => [])
  for (const row of folioRecordRows) {
    const n = extractSequenceNumber('FC', row.code)
    if (n !== null && n > maxExisting) maxExisting = n
  }

  const nextSequence = Math.max(seqNext ?? 1, maxExisting + 1)
  return {
    nextCode: formatFolioCode('contracts', nextSequence),
    nextSequence,
  }
}

/**
 * Ensures the `pacta` schema, native sequences (`PD-*`, `PV-*`), and core fulfillment tables exist.
 * Strictly additive and idempotent on both PostgreSQL 16+ and pg-mem.
 */
export async function ensurePactaCoreSchema(client: Queryable): Promise<void> {
  await client.query(`CREATE SCHEMA IF NOT EXISTS pacta`)

  for (const { sequenceName } of Object.values(PACTA_SEQUENCE_MAP)) {
    const exists = await client
      .query(
        `SELECT 1 FROM information_schema.sequences WHERE sequence_schema = 'public' AND sequence_name = $1 LIMIT 1`,
        [sequenceName],
      )
      .catch(() => ({ rowCount: 0 }))
    if (!exists.rowCount) {
      await client.query(`CREATE SEQUENCE IF NOT EXISTS public.${sequenceName}`).catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error)
        if (!msg.includes('already exists') && !msg.includes('checkAstCoverage') && !msg.includes('.options')) throw error
      })
    }
  }

  const ready = await client
    .query(`SELECT 1 FROM pacta.dispatch_documents LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (ready) {
    await ensurePactaReceiptFilesTable(client)
    await ensureOrderDeletionSchema(client)
    await ensurePactaReceiptAdjustmentSchema(client)
    await ensurePactaArApBridgeSchema(client)
    return
  }

  await client.query(`
    CREATE TABLE IF NOT EXISTS pacta.dispatch_batches (
      id text PRIMARY KEY,
      code text NOT NULL UNIQUE,
      source_kind text NOT NULL DEFAULT 'pacta_native' CHECK (source_kind IN ('pacta_native', 'formdesk_sync', 'historical_import')),
      source_export_key text,
      export_revision integer NOT NULL DEFAULT 1,
      business_type text NOT NULL DEFAULT 'normal_trade' CHECK (business_type IN ('normal_trade', 'stockpile', 'transfer', 'sample')),
      attribution_status text NOT NULL DEFAULT 'matched' CHECK (attribution_status IN ('matched', 'pending_attribution', 'uncontracted_confirmed', 'cancelled')),
      attribution_reason text,
      fulfillment_status text NOT NULL DEFAULT 'ordered' CHECK (fulfillment_status IN ('draft', 'ordered', 'dispatched', 'partially_received', 'received', 'rejected', 'cancelled')),
      deleted_at timestamptz,
      deleted_by_auth_user_id text,
      deleted_by_display_name text,
      customer_group_id text REFERENCES folio.records(id),
      customer_entity_id text REFERENCES folio.records(id),
      receiving_company_name text,
      upstream_entity_id text REFERENCES folio.records(id),
      pickup_service_entity_id text REFERENCES folio.records(id),
      delivery_service_entity_id text REFERENCES folio.records(id),
      ship_from_warehouse_id text REFERENCES folio.records(id),
      ship_from_warehouse_kind text NOT NULL DEFAULT 'external_other' CHECK (ship_from_warehouse_kind IN ('xsy_port_warehouse', 'supplier_factory', 'external_other')),
      ship_from_warehouse_raw text,
      ship_to_location_id text REFERENCES folio.records(id),
      ship_to_warehouse_raw text,
      destination_city text,
      receiver_name text,
      receiver_phone text,
      receiver_address text,
      customer_receiving_time text,
      order_date date,
      fill_date date,
      pickup_date date,
      shipping_date date,
      arrival_date date,
      actual_received_date date,
      raw_upstream_contract_number text,
      raw_downstream_contract_number text,
      revision_alert text,
      notes text,
      created_by_auth_user_id text,
      updated_by_auth_user_id text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_pacta_dispatch_batches_deleted_at ON pacta.dispatch_batches (deleted_at)`,
  ).catch(() => {})
  // Partial unique index on (source_export_key) WHERE deleted_at IS NULL is created in ensureOrderDeletionSchema on real PostgreSQL
  // (pg-mem has a query-planner bug with partial indexes containing `IS NULL` predicates).
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_pacta_dispatch_batches_status ON pacta.dispatch_batches (fulfillment_status, attribution_status)`,
  )
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_pacta_dispatch_batches_customer ON pacta.dispatch_batches (customer_group_id, customer_entity_id)`,
  )
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_pacta_dispatch_batches_dates ON pacta.dispatch_batches (pickup_date, shipping_date, arrival_date)`,
  )

  await client.query(`
    CREATE TABLE IF NOT EXISTS pacta.vehicle_groups (
      id text PRIMARY KEY,
      code text NOT NULL UNIQUE,
      dispatch_batch_id text NOT NULL REFERENCES pacta.dispatch_batches(id) ON DELETE CASCADE,
      vehicle_key text,
      vehicle_number text,
      vehicle_type text,
      driver_name text,
      driver_phone text,
      driver_id_card text,
      external_shared_tonnage numeric(12, 3) CHECK (external_shared_tonnage IS NULL OR external_shared_tonnage >= 0),
      external_tonnage_note text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_pacta_vehicle_groups_batch ON pacta.vehicle_groups (dispatch_batch_id)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS pacta.fulfillment_lines (
      id text PRIMARY KEY,
      dispatch_batch_id text NOT NULL REFERENCES pacta.dispatch_batches(id) ON DELETE CASCADE,
      vehicle_group_id text REFERENCES pacta.vehicle_groups(id) ON DELETE SET NULL,
      line_no integer NOT NULL DEFAULT 1,
      product_id text NOT NULL REFERENCES folio.records(id),
      package_unit text NOT NULL DEFAULT '箱',
      unit_weight_kg numeric(18, 4),
      ordered_box_qty integer NOT NULL CHECK (ordered_box_qty > 0),
      ordered_qty_ton numeric(18, 3),
      pickup_box_qty integer CHECK (pickup_box_qty IS NULL OR pickup_box_qty >= 0),
      pickup_qty_ton numeric(18, 3),
      pickup_status text NOT NULL DEFAULT 'pending_pickup' CHECK (pickup_status IN ('pending_pickup', 'picked_up', 'cancelled')),
      received_box_qty integer CHECK (received_box_qty IS NULL OR received_box_qty >= 0),
      received_qty_ton numeric(18, 3),
      variance_box_qty integer,
      variance_reason text,
      receipt_status text NOT NULL DEFAULT 'pending_receipt' CHECK (receipt_status IN ('pending_receipt', 'received', 'partial_receipt', 'partial_return', 'rejected', 'received_with_variance')),
      return_disposition text CHECK (return_disposition IS NULL OR return_disposition IN ('reusable', 'damaged_loss')),
      batch_text text,
      pickup_notes text,
      delivery_notes text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_pacta_fulfillment_lines_batch ON pacta.fulfillment_lines (dispatch_batch_id, line_no)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_pacta_fulfillment_lines_vehicle ON pacta.fulfillment_lines (vehicle_group_id)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_pacta_fulfillment_lines_product ON pacta.fulfillment_lines (product_id)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS pacta.contract_allocations (
      id text PRIMARY KEY,
      fulfillment_line_id text NOT NULL REFERENCES pacta.fulfillment_lines(id) ON DELETE CASCADE,
      contract_direction text NOT NULL CHECK (contract_direction IN ('purchase', 'sale')),
      folio_contract_id text REFERENCES folio.contracts(id) ON DELETE SET NULL,
      contract_code_snapshot text,
      contract_title_snapshot text,
      product_id text NOT NULL REFERENCES folio.records(id),
      allocation_mode text NOT NULL DEFAULT 'single' CHECK (allocation_mode IN ('single', 'cross_contract_split')),
      split_sequence integer NOT NULL DEFAULT 0,
      allocated_ordered_box_qty integer NOT NULL CHECK (allocated_ordered_box_qty > 0),
      allocated_ordered_qty_ton numeric(18, 3),
      allocated_pickup_box_qty integer CHECK (allocated_pickup_box_qty IS NULL OR allocated_pickup_box_qty >= 0),
      allocated_pickup_qty_ton numeric(18, 3),
      allocated_received_box_qty integer CHECK (allocated_received_box_qty IS NULL OR allocated_received_box_qty >= 0),
      allocated_received_qty_ton numeric(18, 3),
      variance_disposition text NOT NULL DEFAULT 'keep_open' CHECK (variance_disposition IN ('keep_open', 'close_as_fulfilled')),
      allocation_status text NOT NULL DEFAULT 'confirmed' CHECK (allocation_status IN ('confirmed', 'pending_confirm', 'cancelled')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_pacta_contract_allocations_line ON pacta.contract_allocations (fulfillment_line_id, contract_direction, split_sequence)`,
  )
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_pacta_contract_allocations_contract ON pacta.contract_allocations (folio_contract_id, product_id, allocation_status)`,
  )

  await client.query(`
    CREATE TABLE IF NOT EXISTS pacta.dispatch_documents (
      id text PRIMARY KEY,
      dispatch_batch_id text NOT NULL REFERENCES pacta.dispatch_batches(id) ON DELETE CASCADE,
      vehicle_group_id text REFERENCES pacta.vehicle_groups(id) ON DELETE SET NULL,
      side text NOT NULL CHECK (side IN ('pickup', 'delivery')),
      document_revision integer NOT NULL DEFAULT 1,
      export_id text,
      file_name text NOT NULL,
      sha256 text,
      storage_key text,
      snapshot_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      exported_by_auth_user_id text,
      exported_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_pacta_dispatch_documents_batch ON pacta.dispatch_documents (dispatch_batch_id, side, document_revision)`,
  )
  await ensurePactaReceiptFilesTable(client)
  await ensureOrderDeletionSchema(client)
  await ensurePactaReceiptAdjustmentSchema(client)
  await ensurePactaArApBridgeSchema(client)
  clearCoreSchemaCache(client)
}

/**
 * Strictly additive, idempotent, reversible migration for TRADA-15/TRADA-17:
 * - `folio.contracts`: addendum mode, parent terms resolution snapshot, amount discrepancy confirm, structured reconciliation schedule
 * - `folio.contract_products`: multi-tier pricing (`tier_index`, `tier_label`, `ratio_percent`) + `id` PK + `(contract_id, product_id, tier_index)` unique key
 * - `folio.contract_supply_links`: many-to-many planned supply reservation links
 * - `pacta.contract_allocations`: price tier binding, ratio/qty input mode, fulfillment role (`inventory_cost_trace`), cost source mode, explicit FX rate
 * Compatible with both PostgreSQL 16+ and pg-mem.
 */
export async function ensureContractHierarchyAndM2mSchema(client: Queryable): Promise<void> {
  const hasColumn = async (table: string, col: string) =>
    client
      .query(`SELECT ${col} FROM ${table} LIMIT 0`)
      .then(() => true)
      .catch(() => false)

  const addColIfMissing = async (table: string, col: string, ddl: string) => {
    if (!(await hasColumn(table, col))) {
      await client.query(ddl).catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error)
        if (!msg.includes('already exists')) throw error
      })
    }
  }

  // 1. folio.contracts new columns (inline CHECK avoided for pg-mem compatibility; constraints added on real PG below)
  await addColIfMissing('folio.contracts', 'addendum_mode', `ALTER TABLE folio.contracts ADD COLUMN addendum_mode text`)
  await addColIfMissing('folio.contracts', 'effective_boundary_date', `ALTER TABLE folio.contracts ADD COLUMN effective_boundary_date date`)
  await addColIfMissing('folio.contracts', 'parent_terms_resolution', `ALTER TABLE folio.contracts ADD COLUMN parent_terms_resolution jsonb`)
  await addColIfMissing(
    'folio.contracts',
    'amount_discrepancy_confirmed',
    `ALTER TABLE folio.contracts ADD COLUMN amount_discrepancy_confirmed boolean NOT NULL DEFAULT false`,
  )
  await addColIfMissing('folio.contracts', 'amount_discrepancy_note', `ALTER TABLE folio.contracts ADD COLUMN amount_discrepancy_note text`)
  await addColIfMissing('folio.contracts', 'settlement_cycle', `ALTER TABLE folio.contracts ADD COLUMN settlement_cycle text`)
  await addColIfMissing('folio.contracts', 'reconciliation_day', `ALTER TABLE folio.contracts ADD COLUMN reconciliation_day smallint`)
  await addColIfMissing(
    'folio.contracts',
    'reconciliation_day_secondary',
    `ALTER TABLE folio.contracts ADD COLUMN reconciliation_day_secondary smallint`,
  )
  await addColIfMissing('folio.contracts', 'payment_anchor', `ALTER TABLE folio.contracts ADD COLUMN payment_anchor text`)

  // 2. folio.contract_products multi-tier columns & PK/unique upgrade
  await addColIfMissing(
    'folio.contract_products',
    'tier_index',
    `ALTER TABLE folio.contract_products ADD COLUMN tier_index integer NOT NULL DEFAULT 0`,
  )
  await addColIfMissing('folio.contract_products', 'tier_label', `ALTER TABLE folio.contract_products ADD COLUMN tier_label text`)
  await addColIfMissing(
    'folio.contract_products',
    'ratio_percent',
    `ALTER TABLE folio.contract_products ADD COLUMN ratio_percent numeric(7, 4)`,
  )

  // Deterministically backfill missing ids for legacy contract_products rows
  await client
    .query(
      `UPDATE folio.contract_products
       SET id = 'cprod_' || contract_id || '_' || product_id || '_' || COALESCE(tier_index, 0)
       WHERE id IS NULL`,
    )
    .catch(() => {})

  // Upgrade legacy (contract_id, product_id) PK / unique index to PK(id) + UNIQUE(contract_id, product_id, tier_index) on real PostgreSQL
  try {
    const pkRows = (
      await client.query<QueryResultRow & { conname: string; condef: string }>(
        `SELECT c.conname, pg_get_constraintdef(c.oid) AS condef
         FROM pg_constraint c
         JOIN pg_class r ON r.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = r.relnamespace
         WHERE n.nspname = 'folio' AND r.relname = 'contract_products' AND c.contype IN ('p', 'u')`,
      )
    ).rows
    let hasIdPk = false
    let hasTierUnique = false
    const legacyConstraintsToDrop: string[] = []
    for (const row of pkRows) {
      const def = row.condef.replace(/\s+/g, ' ')
      if (def === 'PRIMARY KEY (id)') {
        hasIdPk = true
      } else if (def.includes('tier_index')) {
        hasTierUnique = true
      } else if (def.includes('contract_id, product_id') && !def.includes('tier_index')) {
        legacyConstraintsToDrop.push(row.conname)
      }
    }

    const legacyIdx = (
      await client.query<QueryResultRow & { indexname: string; indexdef: string }>(
        `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'folio' AND tablename = 'contract_products'`,
      )
    ).rows
    const legacyPairIdx = legacyIdx.find(
      (i) => i.indexname === 'uq_folio_contract_products_pair' && !i.indexdef.includes('tier_index'),
    )
    if (legacyIdx.some((i) => i.indexname === 'uq_folio_contract_products_tier')) {
      hasTierUnique = true
    }

    if (!hasIdPk || !hasTierUnique || legacyConstraintsToDrop.length > 0 || legacyPairIdx) {
      await runAtomicDdl(client, async (tx) => {
        await tx.query(`ALTER TABLE folio.contract_products ALTER COLUMN id SET NOT NULL`)
        for (const conname of legacyConstraintsToDrop) {
          await tx.query(
            `ALTER TABLE folio.contract_products DROP CONSTRAINT IF EXISTS "${conname.replace(/"/g, '""')}"`,
          )
        }
        if (legacyPairIdx) {
          await tx.query(`DROP INDEX IF EXISTS folio.uq_folio_contract_products_pair`)
        }
        if (!hasIdPk) {
          await tx.query(`ALTER TABLE folio.contract_products ADD CONSTRAINT folio_contract_products_pkey PRIMARY KEY (id)`)
        }
        await tx.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS uq_folio_contract_products_tier ON folio.contract_products (contract_id, product_id, tier_index)`,
        )
      })
    }
  } catch (error: unknown) {
    if (!isPgMemCatalogInspectionUnsupported(error)) {
      const msg = (error instanceof Error ? error.message : String(error)).toLowerCase()
      if (!msg.includes('pg_indexes') && !msg.includes('pg_constraint')) {
        throw error
      }
    }
  }

  // 3. folio.contract_supply_links (many-to-many planned supply reservation)
  const hasSupplyLinks = await client
    .query(`SELECT 1 FROM folio.contract_supply_links LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (!hasSupplyLinks) {
    await client.query(`
      CREATE TABLE IF NOT EXISTS folio.contract_supply_links (
        id text PRIMARY KEY,
        purchase_contract_id text REFERENCES folio.contracts(id) ON DELETE CASCADE,
        purchase_contract_product_id text REFERENCES folio.contract_products(id) ON DELETE SET NULL,
        sales_contract_id text NOT NULL REFERENCES folio.contracts(id) ON DELETE CASCADE,
        sales_contract_product_id text REFERENCES folio.contract_products(id) ON DELETE SET NULL,
        product_id text NOT NULL REFERENCES folio.records(id),
        delivery_mode text NOT NULL DEFAULT 'port_warehouse' CHECK (delivery_mode IN ('port_warehouse', 'direct_ship')),
        target_warehouse_folio_id text,
        cost_source_mode text NOT NULL DEFAULT 'contract_tier' CHECK (cost_source_mode IN ('contract_tier', 'warehouse_pool_mwac')),
        explicit_fx_rate numeric(18, 6) CHECK (explicit_fx_rate IS NULL OR explicit_fx_rate > 0),
        planned_quantity numeric(18, 4) CHECK (planned_quantity IS NULL OR planned_quantity > 0),
        planned_unit text,
        note text,
        status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released')),
        created_by text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CHECK (
          (cost_source_mode = 'contract_tier' AND purchase_contract_id IS NOT NULL)
          OR (cost_source_mode = 'warehouse_pool_mwac' AND target_warehouse_folio_id IS NOT NULL)
        )
      )
    `)
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_contract_supply_links_purchase ON folio.contract_supply_links (purchase_contract_id)`,
    )
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_contract_supply_links_sales ON folio.contract_supply_links (sales_contract_id)`,
    )
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_contract_supply_links_product ON folio.contract_supply_links (product_id)`,
    )
  }

  // 4. pacta.contract_allocations new columns
  const hasAllocations = await client
    .query(`SELECT 1 FROM pacta.contract_allocations LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (hasAllocations) {
    await addColIfMissing(
      'pacta.contract_allocations',
      'folio_contract_product_id',
      `ALTER TABLE pacta.contract_allocations ADD COLUMN folio_contract_product_id text`,
    )
    await addColIfMissing(
      'pacta.contract_allocations',
      'input_mode',
      `ALTER TABLE pacta.contract_allocations ADD COLUMN input_mode text NOT NULL DEFAULT 'quantity'`,
    )
    await addColIfMissing(
      'pacta.contract_allocations',
      'input_ratio_percent',
      `ALTER TABLE pacta.contract_allocations ADD COLUMN input_ratio_percent numeric(7, 4)`,
    )
    await addColIfMissing(
      'pacta.contract_allocations',
      'fulfillment_role',
      `ALTER TABLE pacta.contract_allocations ADD COLUMN fulfillment_role text NOT NULL DEFAULT 'direct_fulfillment'`,
    )
    await addColIfMissing(
      'pacta.contract_allocations',
      'cost_source_mode',
      `ALTER TABLE pacta.contract_allocations ADD COLUMN cost_source_mode text NOT NULL DEFAULT 'contract_tier'`,
    )
    await addColIfMissing(
      'pacta.contract_allocations',
      'explicit_fx_rate',
      `ALTER TABLE pacta.contract_allocations ADD COLUMN explicit_fx_rate numeric(18, 6)`,
    )
    await addColIfMissing(
      'pacta.contract_allocations',
      'paired_allocation_id',
      `ALTER TABLE pacta.contract_allocations ADD COLUMN paired_allocation_id text`,
    )
    await addColIfMissing(
      'pacta.contract_allocations',
      'target_warehouse_folio_id',
      `ALTER TABLE pacta.contract_allocations ADD COLUMN target_warehouse_folio_id text`,
    )
    await client
      .query(
        `CREATE INDEX IF NOT EXISTS idx_pacta_allocations_product_tier ON pacta.contract_allocations (folio_contract_product_id)`,
      )
      .catch(() => {})
  }

  // 5. folio.override_retroactive_grants (persists explicitly authorized in-transit execution IDs for override addendums)
  const hasOverrideGrants = await client
    .query(`SELECT 1 FROM folio.override_retroactive_grants LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (!hasOverrideGrants) {
    await client.query(`
      CREATE TABLE IF NOT EXISTS folio.override_retroactive_grants (
        id text PRIMARY KEY,
        addendum_contract_id text NOT NULL REFERENCES folio.contracts(id) ON DELETE CASCADE,
        parent_contract_id text NOT NULL REFERENCES folio.contracts(id) ON DELETE CASCADE,
        execution_id text NOT NULL,
        authorized_by_auth_user_id text NOT NULL,
        authorized_at timestamptz NOT NULL DEFAULT now(),
        consumed_at timestamptz,
        UNIQUE (addendum_contract_id, execution_id)
      )
    `)
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_override_grants_execution ON folio.override_retroactive_grants (execution_id, consumed_at)`,
    )
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_override_grants_parent ON folio.override_retroactive_grants (parent_contract_id)`,
    )
  }
  clearCoreSchemaCache(client)
}

export interface CoreHierarchyRollbackConflict {
  kind: 'multi_tier_contract_product' | 'active_supply_link' | 'override_addendum'
  count: number
  samples: string[]
  message: string
}

/**
 * Inspects whether Core DB data can be safely rolled back to pre-TRADA-17 schema
 * (composite PK `(contract_id, product_id)` on `folio.contract_products`, no supply links).
 */
export async function inspectCoreHierarchyRollbackConflicts(
  client: Queryable,
): Promise<CoreHierarchyRollbackConflict[]> {
  const conflicts: CoreHierarchyRollbackConflict[] = []

  // 1. Multi-tier products on the same (contract_id, product_id) cannot fit into composite PK(contract_id, product_id)
  const dupRows = (
    await client
      .query<QueryResultRow & { contract_id: string; product_id: string; cnt: string | number }>(
        `SELECT contract_id, product_id, count(*)::int AS cnt
         FROM folio.contract_products
         GROUP BY contract_id, product_id
         HAVING count(*) > 1`,
      )
      .catch(() => ({ rows: [] }))
  ).rows
  if (dupRows.length > 0) {
    conflicts.push({
      kind: 'multi_tier_contract_product',
      count: dupRows.length,
      samples: dupRows.slice(0, 10).map((r) => `${r.contract_id}:${r.product_id}(${r.cnt}档)`),
      message: `存在 ${dupRows.length} 组同合同同产品多价格档位记录，旧版复合主键 (contract_id, product_id) 无法容纳`,
    })
  }

  // 2. Non-zero tier_index rows
  const tierRows = (
    await client
      .query<QueryResultRow & { id: string; contract_id: string; product_id: string; tier_index: number }>(
        `SELECT id, contract_id, product_id, tier_index
         FROM folio.contract_products
         WHERE COALESCE(tier_index, 0) > 0`,
      )
      .catch(() => ({ rows: [] }))
  ).rows
  if (tierRows.length > 0 && dupRows.length === 0) {
    conflicts.push({
      kind: 'multi_tier_contract_product',
      count: tierRows.length,
      samples: tierRows.slice(0, 10).map((r) => `${r.contract_id}:${r.product_id}#${r.tier_index}`),
      message: `存在 ${tierRows.length} 条非零价格档位记录（tier_index > 0），回退将丢失分档信息`,
    })
  }

  return conflicts
}

/**
 * Reversible DOWN procedure for Core DB `ensureContractHierarchyAndM2mSchema`.
 * Pre-flight checks run FIRST; aborts with explicit conflict list if legacy constraints cannot hold current rows.
 */
export async function rollbackContractHierarchyAndM2mSchema(client: Queryable): Promise<void> {
  const conflicts = await inspectCoreHierarchyRollbackConflicts(client)
  if (conflicts.length > 0) {
    const detail = conflicts.map((c) => `${c.message} [${c.samples.join(', ')}]`).join('；')
    throw new Error(`CORE_ROLLBACK_CONFLICT_DETECTED: ${detail}`)
  }

  await client.query(`DROP TABLE IF EXISTS folio.override_retroactive_grants`)
  await client.query(`DROP TABLE IF EXISTS folio.contract_supply_links`)

  // Restore legacy composite PK (contract_id, product_id) on real PG (and clean unique index)
  await client.query(`DROP INDEX IF EXISTS folio.uq_folio_contract_products_tier`).catch(() => {})
  try {
    const pkRows = (
      await client.query<QueryResultRow & { conname: string; condef: string }>(
        `SELECT c.conname, pg_get_constraintdef(c.oid) AS condef
         FROM pg_constraint c
         JOIN pg_class r ON r.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = r.relnamespace
         WHERE n.nspname = 'folio' AND r.relname = 'contract_products' AND c.contype = 'p'`,
      )
    ).rows
    const idPk = pkRows.find((r) => r.condef.replace(/\s+/g, ' ') === 'PRIMARY KEY (id)')
    if (idPk) {
      await runAtomicDdl(client, async (tx) => {
        await tx.query(
          `ALTER TABLE folio.contract_products DROP CONSTRAINT IF EXISTS "${idPk.conname.replace(/"/g, '""')}"`,
        )
        await tx.query(
          `ALTER TABLE folio.contract_products ADD CONSTRAINT folio_contract_products_pkey PRIMARY KEY (contract_id, product_id)`,
        )
      })
    }
  } catch (error: unknown) {
    if (!isPgMemCatalogInspectionUnsupported(error)) {
      const msg = (error instanceof Error ? error.message : String(error)).toLowerCase()
      if (!msg.includes('pg_constraint')) throw error
    }
  }
  await client
    .query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_folio_contract_products_pair ON folio.contract_products (contract_id, product_id)`,
    )
    .catch(() => {})

  const dropCol = async (table: string, col: string) => {
    await client.query(`ALTER TABLE ${table} DROP COLUMN IF EXISTS ${col}`).catch(() => {})
  }
  for (const col of ['ratio_percent', 'tier_label', 'tier_index']) {
    await dropCol('folio.contract_products', col)
  }
  for (const col of [
    'payment_anchor',
    'reconciliation_day_secondary',
    'reconciliation_day',
    'settlement_cycle',
    'amount_discrepancy_note',
    'amount_discrepancy_confirmed',
    'parent_terms_resolution',
    'effective_boundary_date',
    'addendum_mode',
  ]) {
    await dropCol('folio.contracts', col)
  }
  for (const col of [
    'target_warehouse_folio_id',
    'paired_allocation_id',
    'explicit_fx_rate',
    'cost_source_mode',
    'fulfillment_role',
    'input_ratio_percent',
    'input_mode',
    'folio_contract_product_id',
  ]) {
    await dropCol('pacta.contract_allocations', col)
  }
}

function isPgMemCatalogInspectionUnsupported(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase()
  return (
    msg.includes('pg_get_constraintdef') ||
    msg.includes('pg_constraint') ||
    msg.includes('checkastcoverage') ||
    msg.includes('not implemented') ||
    msg.includes('not supported')
  )
}

async function runAtomicDdl(client: Queryable, fn: (execClient: Queryable) => Promise<void>): Promise<void> {
  if (isPoolLike(client)) {
    const txClient = await client.connect()
    try {
      await txClient.query('BEGIN')
      await fn(txClient)
      await txClient.query('COMMIT')
    } catch (error) {
      await txClient.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      txClient.release()
    }
    return
  }

  // client is a PoolClient: may already be inside a transaction (use SAVEPOINT) or standalone (use BEGIN/COMMIT).
  const savepointName = 'sp_pacta_receipt_adj_chk'
  let inExistingTx = false
  try {
    await client.query(`SAVEPOINT ${savepointName}`)
    inExistingTx = true
  } catch (error: unknown) {
    const code = (error as { code?: string })?.code
    const msg = (error instanceof Error ? error.message : String(error)).toLowerCase()
    if (code !== '25P01' && !msg.includes('transaction block')) {
      throw error
    }
  }

  if (inExistingTx) {
    try {
      await fn(client)
      await client.query(`RELEASE SAVEPOINT ${savepointName}`)
    } catch (error) {
      await client.query(`ROLLBACK TO SAVEPOINT ${savepointName}`).catch(() => {})
      throw error
    }
  } else {
    try {
      await client.query('BEGIN')
      await fn(client)
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    }
  }
  clearCoreSchemaCache(client)
}

/**
 * Strictly additive, idempotent migration for receipt adjustment statuses
 * (`partial_return`, `rejected`), batch `rejected` status, and nullable `return_disposition`
 * (historical `received_with_variance` rows keep `NULL` so their legacy quota/cost/claim semantics stay intact).
 * Compatible with both PostgreSQL 16+ and pg-mem.
 */
export async function ensurePactaReceiptAdjustmentSchema(client: Queryable): Promise<void> {
  const hasReturnDisp = await client
    .query(`SELECT return_disposition FROM pacta.fulfillment_lines LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (!hasReturnDisp) {
    await client
      .query(`ALTER TABLE pacta.fulfillment_lines ADD COLUMN return_disposition text`)
      .catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error)
        if (!msg.includes('already exists')) throw error
      })
    clearCoreSchemaCache(client)
  }

  // Probe pg_constraint catalog (read-only); skip ONLY for recognized pg-mem capability gaps.
  let flChecks: Array<QueryResultRow & { conname: string; condef: string }>
  let dbChecks: Array<QueryResultRow & { conname: string; condef: string }>
  try {
    flChecks = (
      await client.query<QueryResultRow & { conname: string; condef: string }>(
        `SELECT c.conname, pg_get_constraintdef(c.oid) AS condef
         FROM pg_constraint c
         JOIN pg_class r ON r.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = r.relnamespace
         WHERE n.nspname = 'pacta' AND r.relname = 'fulfillment_lines' AND c.contype = 'c'`,
      )
    ).rows
    dbChecks = (
      await client.query<QueryResultRow & { conname: string; condef: string }>(
        `SELECT c.conname, pg_get_constraintdef(c.oid) AS condef
         FROM pg_constraint c
         JOIN pg_class r ON r.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = r.relnamespace
         WHERE n.nspname = 'pacta' AND r.relname = 'dispatch_batches' AND c.contype = 'c'`,
      )
    ).rows
  } catch (error: unknown) {
    if (isPgMemCatalogInspectionUnsupported(error)) {
      return
    }
    throw error
  }

  // pg-mem returns 0 rows from pg_constraint for CHECK constraints (contype = 'c'),
  // whereas real PostgreSQL always has table CHECK constraints (ordered_box_qty, pickup_status, source_kind, etc.).
  if (flChecks.length === 0 && dbChecks.length === 0) {
    return
  }

  const flReceiptChecksToDrop: string[] = []
  let hasExtendedReceiptCheck = false
  const flReturnDispChecksToDrop: string[] = []
  let hasNullableReturnDispCheck = false
  for (const row of flChecks) {
    if (row.condef.includes('receipt_status')) {
      if (
        row.condef.includes('partial_receipt') &&
        row.condef.includes('partial_return') &&
        row.condef.includes('rejected')
      ) {
        hasExtendedReceiptCheck = true
      } else {
        flReceiptChecksToDrop.push(row.conname)
      }
    } else if (row.condef.includes('return_disposition')) {
      if (row.condef.toUpperCase().includes('IS NULL')) {
        hasNullableReturnDispCheck = true
      } else {
        flReturnDispChecksToDrop.push(row.conname)
      }
    }
  }

  const dbBatchChecksToDrop: string[] = []
  let hasExtendedBatchCheck = false
  for (const row of dbChecks) {
    if (row.condef.includes('fulfillment_status')) {
      if (row.condef.includes('rejected')) {
        hasExtendedBatchCheck = true
      } else {
        dbBatchChecksToDrop.push(row.conname)
      }
    }
  }

  const needsDdl =
    !hasExtendedReceiptCheck ||
    !hasNullableReturnDispCheck ||
    !hasExtendedBatchCheck ||
    flReceiptChecksToDrop.length > 0 ||
    flReturnDispChecksToDrop.length > 0 ||
    dbBatchChecksToDrop.length > 0

  if (!needsDdl) return

  // Execute constraint replacements atomically so any DDL failure rolls back and propagates.
  await runAtomicDdl(client, async (tx) => {
    for (const conname of flReceiptChecksToDrop) {
      await tx.query(
        `ALTER TABLE pacta.fulfillment_lines DROP CONSTRAINT IF EXISTS "${conname.replace(/"/g, '""')}"`,
      )
    }
    if (!hasExtendedReceiptCheck) {
      await tx.query(
        `ALTER TABLE pacta.fulfillment_lines
         ADD CONSTRAINT chk_pacta_fulfillment_lines_receipt_status
         CHECK (receipt_status IN ('pending_receipt', 'received', 'partial_receipt', 'partial_return', 'rejected', 'received_with_variance'))`,
      )
    }

    for (const conname of flReturnDispChecksToDrop) {
      await tx.query(
        `ALTER TABLE pacta.fulfillment_lines DROP CONSTRAINT IF EXISTS "${conname.replace(/"/g, '""')}"`,
      )
    }
    if (!hasNullableReturnDispCheck) {
      await tx.query(
        `ALTER TABLE pacta.fulfillment_lines
         ADD CONSTRAINT chk_pacta_fulfillment_lines_return_disposition
         CHECK (return_disposition IS NULL OR return_disposition IN ('reusable', 'damaged_loss'))`,
      )
    }

    for (const conname of dbBatchChecksToDrop) {
      await tx.query(
        `ALTER TABLE pacta.dispatch_batches DROP CONSTRAINT IF EXISTS "${conname.replace(/"/g, '""')}"`,
      )
    }
    if (!hasExtendedBatchCheck) {
      await tx.query(
        `ALTER TABLE pacta.dispatch_batches
         ADD CONSTRAINT chk_pacta_dispatch_batches_fulfillment
         CHECK (fulfillment_status IN ('draft', 'ordered', 'dispatched', 'partially_received', 'received', 'rejected', 'cancelled'))`,
      )
    }
  })
  clearCoreSchemaCache(client)
}

/**
 * Strictly additive, idempotent migration for order recycle-bin soft deletion,
 * contract allocation snapshot decoupling, and Richer derived-row soft hiding.
 * Compatible with both PostgreSQL 16+ and pg-mem.
 */
export async function ensureOrderDeletionSchema(client: Queryable): Promise<void> {
  const hasColumn = async (table: string, col: string) =>
    client
      .query(`SELECT ${col} FROM ${table} LIMIT 0`)
      .then(() => true)
      .catch(() => false)

  const addColIfMissing = async (table: string, col: string, ddl: string) => {
    if (!(await hasColumn(table, col))) {
      await client.query(ddl).catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error)
        if (!msg.includes('already exists')) throw error
      })
    }
  }

  // 1. pacta.dispatch_batches soft-delete columns & partial indexes
  await addColIfMissing('pacta.dispatch_batches', 'deleted_at', `ALTER TABLE pacta.dispatch_batches ADD COLUMN deleted_at timestamptz`)
  await addColIfMissing(
    'pacta.dispatch_batches',
    'deleted_by_auth_user_id',
    `ALTER TABLE pacta.dispatch_batches ADD COLUMN deleted_by_auth_user_id text`,
  )
  await addColIfMissing(
    'pacta.dispatch_batches',
    'deleted_by_display_name',
    `ALTER TABLE pacta.dispatch_batches ADD COLUMN deleted_by_display_name text`,
  )
  await client
    .query(
      `CREATE INDEX IF NOT EXISTS idx_pacta_dispatch_batches_deleted_at ON pacta.dispatch_batches (deleted_at)`,
    )
    .catch(() => {})

  // Create or upgrade source_export_key partial unique index on real PostgreSQL
  // (excludes soft-deleted batches so FormDesk re-export creates a clean batch; skipped on pg-mem).
  try {
    const idxRow = (
      await client.query<QueryResultRow & { indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE schemaname = 'pacta' AND indexname = 'uq_pacta_dispatch_batches_source_export_key'`,
      )
    ).rows[0]
    if (!idxRow) {
      await client.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS uq_pacta_dispatch_batches_source_export_key ON pacta.dispatch_batches (source_export_key) WHERE source_export_key IS NOT NULL AND deleted_at IS NULL`,
      )
    } else if (!idxRow.indexdef.includes('deleted_at')) {
      await client.query(`DROP INDEX IF EXISTS pacta.uq_pacta_dispatch_batches_source_export_key`)
      await client.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS uq_pacta_dispatch_batches_source_export_key ON pacta.dispatch_batches (source_export_key) WHERE source_export_key IS NOT NULL AND deleted_at IS NULL`,
      )
    }
  } catch {
    // pg-mem does not support pg_indexes inspection
  }

  // 2. pacta.contract_allocations snapshot columns + nullable FK ON DELETE SET NULL
  await addColIfMissing(
    'pacta.contract_allocations',
    'contract_code_snapshot',
    `ALTER TABLE pacta.contract_allocations ADD COLUMN contract_code_snapshot text`,
  )
  await addColIfMissing(
    'pacta.contract_allocations',
    'contract_title_snapshot',
    `ALTER TABLE pacta.contract_allocations ADD COLUMN contract_title_snapshot text`,
  )

  // Backfill missing snapshots from folio.contracts
  await client
    .query(
      `UPDATE pacta.contract_allocations ca
       SET contract_code_snapshot = COALESCE(ca.contract_code_snapshot, fc.code),
           contract_title_snapshot = COALESCE(ca.contract_title_snapshot, fc.title)
       FROM folio.contracts fc
       WHERE ca.folio_contract_id = fc.id
         AND (ca.contract_code_snapshot IS NULL OR ca.contract_title_snapshot IS NULL)`,
    )
    .catch(() => {})

  // Allow NULL on folio_contract_id and switch FK to ON DELETE SET NULL
  await client
    .query(`ALTER TABLE pacta.contract_allocations ALTER COLUMN folio_contract_id DROP NOT NULL`)
    .catch(() => {})

  try {
    const fkRows = (
      await client.query<QueryResultRow & { conname: string; condef: string }>(
        `SELECT c.conname, pg_get_constraintdef(c.oid) AS condef
         FROM pg_constraint c
         JOIN pg_class r ON r.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = r.relnamespace
         WHERE n.nspname = 'pacta' AND r.relname = 'contract_allocations' AND c.contype = 'f'`,
      )
    ).rows
    let hasSetNullFk = false
    for (const row of fkRows) {
      if (row.condef.includes('folio_contract_id') && row.condef.includes('folio.contracts')) {
        if (row.condef.toUpperCase().includes('ON DELETE SET NULL')) {
          hasSetNullFk = true
        } else {
          await client.query(
            `ALTER TABLE pacta.contract_allocations DROP CONSTRAINT IF EXISTS "${row.conname.replace(/"/g, '""')}"`,
          )
        }
      }
    }
    if (!hasSetNullFk) {
      await client.query(
        `ALTER TABLE pacta.contract_allocations
         ADD CONSTRAINT pacta_contract_allocations_folio_contract_id_fkey
         FOREIGN KEY (folio_contract_id) REFERENCES folio.contracts(id) ON DELETE SET NULL`,
      )
    }
  } catch {
    // pg-mem does not support pg_constraint inspection
  }

  // 3. Richer derived tables soft-hide columns (if present in Core PG)
  for (const table of ['public.executions', 'public.freight_orders', 'public.contract_amount_items']) {
    const tableExists = await client
      .query(`SELECT 1 FROM ${table} LIMIT 0`)
      .then(() => true)
      .catch(() => false)
    if (!tableExists) continue
    await addColIfMissing(table, 'deleted_at', `ALTER TABLE ${table} ADD COLUMN deleted_at timestamptz`)
    await addColIfMissing(table, 'deleted_reason', `ALTER TABLE ${table} ADD COLUMN deleted_reason text`)
  }
}

async function ensurePactaReceiptFilesTable(client: Queryable): Promise<void> {
  const ready = await client
    .query(`SELECT 1 FROM pacta.fulfillment_line_receipt_files LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (ready) return

  await client.query(`
    CREATE TABLE IF NOT EXISTS pacta.fulfillment_line_receipt_files (
      id text PRIMARY KEY,
      fulfillment_line_id text NOT NULL REFERENCES pacta.fulfillment_lines(id) ON DELETE CASCADE,
      dispatch_batch_id text NOT NULL REFERENCES pacta.dispatch_batches(id) ON DELETE CASCADE,
      file_id text NOT NULL REFERENCES folio.files(id) ON DELETE RESTRICT,
      uploaded_by_auth_user_id text,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_pacta_receipt_files_line_file ON pacta.fulfillment_line_receipt_files (fulfillment_line_id, file_id)`,
  )
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_pacta_receipt_files_line ON pacta.fulfillment_line_receipt_files (fulfillment_line_id, created_at DESC)`,
  )
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_pacta_receipt_files_batch ON pacta.fulfillment_line_receipt_files (dispatch_batch_id)`,
  )
  clearCoreSchemaCache(client)
}

/**
 * Strictly additive migration for `folio.files.asset_purpose` to isolate
 * sensitive AR/AP invoice and payment originals from general Folio file downloads.
 */
export async function ensureFolioFilePurposeSchema(client: Queryable): Promise<void> {
  const hasPurpose = await client
    .query(`SELECT asset_purpose FROM folio.files LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (!hasPurpose) {
    await client
      .query(`ALTER TABLE folio.files ADD COLUMN asset_purpose text NOT NULL DEFAULT 'general'`)
      .catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error)
        if (!msg.includes('already exists')) throw error
      })
    clearCoreSchemaCache(client)
  }
}

/**
 * Strictly additive migration for Pacta <-> Richer zero-amount invoice dropbox
 * and order finance micro-status projections (`pacta.invoice_submissions`,
 * `pacta.invoice_submission_links`, `pacta.order_finance_status_projections`).
 */
export async function ensurePactaArApBridgeSchema(client: Queryable): Promise<void> {
  await ensureFolioFilePurposeSchema(client)

  const hasSubmissions = await client
    .query(`SELECT 1 FROM pacta.invoice_submissions LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (!hasSubmissions) {
    await client.query(`
      CREATE TABLE IF NOT EXISTS pacta.invoice_submissions (
        id text PRIMARY KEY,
        code text NOT NULL UNIQUE,
        submission_kind text NOT NULL CHECK (submission_kind IN ('sale_invoice', 'purchase_invoice', 'freight_invoice')),
        folio_file_id text NOT NULL REFERENCES folio.files(id) ON DELETE RESTRICT,
        file_sha256 text NOT NULL,
        customer_group_id text REFERENCES folio.records(id),
        counterparty_entity_id text REFERENCES folio.records(id),
        status text NOT NULL DEFAULT 'pending_verification' CHECK (status IN ('pending_verification', 'posted', 'returned', 'withdrawn')),
        is_active_submission boolean NOT NULL DEFAULT true,
        submitter_note text NOT NULL DEFAULT '',
        return_reason_code text CHECK (return_reason_code IS NULL OR return_reason_code IN ('wrong_invoice_file', 'unclear_scan', 'wrong_counterparty', 'wrong_order_link', 'duplicate_invoice', 'missing_attachment_pages', 'other_non_financial')),
        preview_recognition jsonb,
        submitted_by_auth_user_id text NOT NULL,
        submitted_by_display_name text,
        reviewed_by_auth_user_id text,
        reviewed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `)
    await client
      .query(
        `CREATE UNIQUE INDEX IF NOT EXISTS uq_pacta_invoice_submissions_active_sha256 ON pacta.invoice_submissions (file_sha256) WHERE is_active_submission`,
      )
      .catch(() => {})
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_pacta_invoice_submissions_submitter ON pacta.invoice_submissions (submitted_by_auth_user_id, created_at DESC)`,
    )
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_pacta_invoice_submissions_status ON pacta.invoice_submissions (status, created_at DESC)`,
    )
  }

  const hasLinks = await client
    .query(`SELECT 1 FROM pacta.invoice_submission_links LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (!hasLinks) {
    await client.query(`
      CREATE TABLE IF NOT EXISTS pacta.invoice_submission_links (
        id text PRIMARY KEY,
        submission_id text NOT NULL REFERENCES pacta.invoice_submissions(id) ON DELETE CASCADE,
        link_kind text NOT NULL CHECK (link_kind IN ('dispatch_batch', 'fulfillment_line', 'vehicle_group', 'folio_contract', 'other_cost_item')),
        target_id text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `)
    await client.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_pacta_invoice_submission_links_unique ON pacta.invoice_submission_links (submission_id, link_kind, target_id)`,
    )
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_pacta_invoice_submission_links_target ON pacta.invoice_submission_links (link_kind, target_id)`,
    )
  } else {
    try {
      const constraintRows = (
        await client.query<QueryResultRow & { conname: string; condef: string }>(
          `SELECT c.conname, pg_get_constraintdef(c.oid) AS condef
           FROM pg_constraint c
           JOIN pg_class r ON r.oid = c.conrelid
           JOIN pg_namespace n ON n.oid = r.relnamespace
           WHERE n.nspname = 'pacta' AND r.relname = 'invoice_submission_links' AND c.contype = 'c'`,
        )
      ).rows
      let hasUpdatedLinkKind = false
      for (const row of constraintRows) {
        if (row.condef.includes('link_kind')) {
          if (row.condef.includes('other_cost_item')) {
            hasUpdatedLinkKind = true
          } else {
            await client.query(
              `ALTER TABLE pacta.invoice_submission_links DROP CONSTRAINT IF EXISTS "${row.conname.replace(/"/g, '""')}"`,
            )
          }
        }
      }
      if (!hasUpdatedLinkKind) {
        await client.query(
          `ALTER TABLE pacta.invoice_submission_links ADD CONSTRAINT chk_pacta_invoice_submission_links_kind
           CHECK (link_kind IN ('dispatch_batch', 'fulfillment_line', 'vehicle_group', 'folio_contract', 'other_cost_item'))`,
        )
      }
    } catch {
      // pg-mem does not support pg_constraint inspection
    }
  }

  const hasProjections = await client
    .query(`SELECT 1 FROM pacta.order_finance_status_projections LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (!hasProjections) {
    await client.query(`
      CREATE TABLE IF NOT EXISTS pacta.order_finance_status_projections (
        target_kind text NOT NULL CHECK (target_kind IN ('fulfillment_line', 'vehicle_group', 'other_cost_item')),
        target_id text NOT NULL,
        direction text NOT NULL CHECK (direction IN ('receivable', 'payable')),
        reconciliation_status text NOT NULL DEFAULT 'unreconciled' CHECK (reconciliation_status IN ('unreconciled', 'reconciling', 'reconciled')),
        invoice_status text NOT NULL DEFAULT 'uninvoiced' CHECK (invoice_status IN ('uninvoiced', 'partially_invoiced', 'invoiced')),
        settlement_status text NOT NULL DEFAULT 'unsettled' CHECK (settlement_status IN ('unsettled', 'partially_settled', 'settled')),
        is_locked boolean NOT NULL DEFAULT false,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (target_kind, target_id, direction)
      )
    `)
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_pacta_finance_proj_target ON pacta.order_finance_status_projections (target_kind, target_id)`,
    )
  } else {
    try {
      const constraintRows = (
        await client.query<QueryResultRow & { conname: string; condef: string }>(
          `SELECT c.conname, pg_get_constraintdef(c.oid) AS condef
           FROM pg_constraint c
           JOIN pg_class r ON r.oid = c.conrelid
           JOIN pg_namespace n ON n.oid = r.relnamespace
           WHERE n.nspname = 'pacta' AND r.relname = 'order_finance_status_projections' AND c.contype = 'c'`,
        )
      ).rows
      let hasUpdatedTargetKind = false
      for (const row of constraintRows) {
        if (row.condef.includes('target_kind')) {
          if (row.condef.includes('other_cost_item')) {
            hasUpdatedTargetKind = true
          } else {
            await client.query(
              `ALTER TABLE pacta.order_finance_status_projections DROP CONSTRAINT IF EXISTS "${row.conname.replace(/"/g, '""')}"`,
            )
          }
        }
      }
      if (!hasUpdatedTargetKind) {
        await client.query(
          `ALTER TABLE pacta.order_finance_status_projections ADD CONSTRAINT chk_pacta_finance_proj_target_kind
           CHECK (target_kind IN ('fulfillment_line', 'vehicle_group', 'other_cost_item'))`,
        )
      }
    } catch {
      // pg-mem does not support pg_constraint inspection
    }
  }
  clearCoreSchemaCache(client)
}

/**
 * Strictly additive, idempotent schema bootstrapper for Unified Business Costs (TRADA-36 / 0046).
 * Compatible with both PostgreSQL 16+ and pg-mem (never adds inline CHECK on ALTER TABLE ADD COLUMN).
 */
export async function ensureUnifiedBusinessCostSchema(client: Queryable): Promise<void> {
  // Always ensure BC sequence exists
  const seqExists = await client
    .query(
      `SELECT 1 FROM information_schema.sequences WHERE sequence_schema = 'public' AND sequence_name = 'pacta_seq_bc' LIMIT 1`,
    )
    .catch(() => ({ rowCount: 0 }))
  if (!seqExists.rowCount) {
    await client.query(`CREATE SEQUENCE IF NOT EXISTS public.pacta_seq_bc`).catch((error: unknown) => {
      const msg = error instanceof Error ? error.message : String(error)
      if (!msg.includes('already exists') && !msg.includes('checkAstCoverage') && !msg.includes('.options')) throw error
    })
  }

  const hasOtherCostItems = await client
    .query(`SELECT 1 FROM public.other_cost_items LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (!hasOtherCostItems) return

  const addColIfMissing = async (table: string, col: string, ddl: string) => {
    const exists = await client
      .query(`SELECT ${col} FROM ${table} LIMIT 0`)
      .then(() => true)
      .catch(() => false)
    if (!exists) {
      await client.query(ddl).catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error)
        if (!msg.includes('already exists')) throw error
      })
    }
  }

  await addColIfMissing('public.other_cost_items', 'code', `ALTER TABLE public.other_cost_items ADD COLUMN code text`)
  await addColIfMissing(
    'public.other_cost_items',
    'reference_no',
    `ALTER TABLE public.other_cost_items ADD COLUMN reference_no text NOT NULL DEFAULT ''`,
  )
  await addColIfMissing(
    'public.other_cost_items',
    'allocation_scope',
    `ALTER TABLE public.other_cost_items ADD COLUMN allocation_scope text NOT NULL DEFAULT 'contract_only'`,
  )
  await addColIfMissing(
    'public.other_cost_items',
    'allocation_basis',
    `ALTER TABLE public.other_cost_items ADD COLUMN allocation_basis text`,
  )
  await addColIfMissing(
    'public.other_cost_items',
    'borne_by',
    `ALTER TABLE public.other_cost_items ADD COLUMN borne_by text NOT NULL DEFAULT 'company'`,
  )
  await addColIfMissing(
    'public.other_cost_items',
    'own_entity_id',
    `ALTER TABLE public.other_cost_items ADD COLUMN own_entity_id text`,
  )
  await addColIfMissing(
    'public.other_cost_items',
    'payee_party_id',
    `ALTER TABLE public.other_cost_items ADD COLUMN payee_party_id text`,
  )
  await addColIfMissing(
    'public.other_cost_items',
    'gross_amount',
    `ALTER TABLE public.other_cost_items ADD COLUMN gross_amount numeric(18, 2)`,
  )
  await addColIfMissing(
    'public.other_cost_items',
    'external_shared_tonnage',
    `ALTER TABLE public.other_cost_items ADD COLUMN external_shared_tonnage numeric(12, 3)`,
  )
  await addColIfMissing(
    'public.other_cost_items',
    'external_shared_amount',
    `ALTER TABLE public.other_cost_items ADD COLUMN external_shared_amount numeric(18, 2)`,
  )
  await addColIfMissing(
    'public.other_cost_items',
    'external_tonnage_note',
    `ALTER TABLE public.other_cost_items ADD COLUMN external_tonnage_note text`,
  )
  await addColIfMissing(
    'public.other_cost_items',
    'legacy_freight_order_id',
    `ALTER TABLE public.other_cost_items ADD COLUMN legacy_freight_order_id text`,
  )
  await addColIfMissing(
    'public.other_cost_items',
    'legacy_vehicle_group_id',
    `ALTER TABLE public.other_cost_items ADD COLUMN legacy_vehicle_group_id text`,
  )
  await addColIfMissing(
    'public.other_cost_items',
    'deleted_at',
    `ALTER TABLE public.other_cost_items ADD COLUMN deleted_at timestamptz`,
  )
  await addColIfMissing(
    'public.other_cost_items',
    'deleted_by_auth_user_id',
    `ALTER TABLE public.other_cost_items ADD COLUMN deleted_by_auth_user_id text`,
  )
  await addColIfMissing(
    'public.other_cost_items',
    'deleted_reason',
    `ALTER TABLE public.other_cost_items ADD COLUMN deleted_reason text`,
  )

  await client
    .query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_other_cost_items_code ON public.other_cost_items (code) WHERE code IS NOT NULL`)
    .catch(() => {})
  await client
    .query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_other_cost_items_legacy_freight ON public.other_cost_items (legacy_freight_order_id) WHERE legacy_freight_order_id IS NOT NULL`,
    )
    .catch(() => {})
  await client.query(`CREATE INDEX IF NOT EXISTS idx_other_cost_items_payee ON public.other_cost_items (payee_party_id)`).catch(() => {})
  await client.query(`CREATE INDEX IF NOT EXISTS idx_other_cost_items_own_entity ON public.other_cost_items (own_entity_id)`).catch(() => {})
  await client.query(`CREATE INDEX IF NOT EXISTS idx_other_cost_items_legacy_vg ON public.other_cost_items (legacy_vehicle_group_id)`).catch(() => {})

  const hasEntries = await client
    .query(`SELECT 1 FROM public.other_cost_entries LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (hasEntries) {
    await addColIfMissing(
      'public.other_cost_entries',
      'source_statement_id',
      `ALTER TABLE public.other_cost_entries ADD COLUMN source_statement_id text`,
    )
    await addColIfMissing(
      'public.other_cost_entries',
      'source_statement_revision',
      `ALTER TABLE public.other_cost_entries ADD COLUMN source_statement_revision integer`,
    )
    await addColIfMissing(
      'public.other_cost_entries',
      'reversal_of_entry_id',
      `ALTER TABLE public.other_cost_entries ADD COLUMN reversal_of_entry_id text`,
    )
    await client
      .query(
        `CREATE INDEX IF NOT EXISTS idx_other_cost_entries_statement ON public.other_cost_entries (source_statement_id, source_statement_revision)`,
      )
      .catch(() => {})
    await client
      .query(`CREATE INDEX IF NOT EXISTS idx_other_cost_entries_reversal ON public.other_cost_entries (reversal_of_entry_id)`)
      .catch(() => {})
  }

  const hasOrderAllocs = await client
    .query(`SELECT 1 FROM public.other_cost_order_allocations LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (!hasOrderAllocs) {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.other_cost_order_allocations (
        id text PRIMARY KEY,
        cost_item_id text NOT NULL REFERENCES public.other_cost_items(id) ON DELETE CASCADE,
        dispatch_batch_id text,
        fulfillment_line_id text,
        legacy_execution_id text,
        weight_ton numeric(18, 4),
        weight_source text NOT NULL DEFAULT 'received_tonnage' CHECK (weight_source IN ('received_tonnage', 'dispatched_tonnage', 'ordered_tonnage', 'manual', 'legacy_quantity')),
        allocated_amount numeric(18, 2) NOT NULL CHECK (allocated_amount >= 0),
        is_manual_override boolean NOT NULL DEFAULT false,
        effective_month text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CHECK (fulfillment_line_id IS NOT NULL OR legacy_execution_id IS NOT NULL)
      )
    `)
    await client
      .query(
        `CREATE UNIQUE INDEX IF NOT EXISTS uq_other_cost_order_alloc_line ON public.other_cost_order_allocations (cost_item_id, fulfillment_line_id) WHERE fulfillment_line_id IS NOT NULL`,
      )
      .catch(() => {})
    await client
      .query(
        `CREATE UNIQUE INDEX IF NOT EXISTS uq_other_cost_order_alloc_exec ON public.other_cost_order_allocations (cost_item_id, legacy_execution_id) WHERE legacy_execution_id IS NOT NULL`,
      )
      .catch(() => {})
    await client.query(`CREATE INDEX IF NOT EXISTS idx_other_cost_order_alloc_cost ON public.other_cost_order_allocations (cost_item_id)`).catch(() => {})
    await client.query(`CREATE INDEX IF NOT EXISTS idx_other_cost_order_alloc_batch ON public.other_cost_order_allocations (dispatch_batch_id)`).catch(() => {})
    await client.query(`CREATE INDEX IF NOT EXISTS idx_other_cost_order_alloc_line ON public.other_cost_order_allocations (fulfillment_line_id)`).catch(() => {})
    await client.query(`CREATE INDEX IF NOT EXISTS idx_other_cost_order_alloc_exec ON public.other_cost_order_allocations (legacy_execution_id)`).catch(() => {})
  }

  const hasAllocLedger = await client
    .query(`SELECT 1 FROM public.other_cost_allocation_ledger LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (!hasAllocLedger) {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.other_cost_allocation_ledger (
        id text PRIMARY KEY,
        cost_item_id text NOT NULL REFERENCES public.other_cost_items(id) ON DELETE CASCADE,
        target_key text NOT NULL,
        dispatch_batch_id text,
        fulfillment_line_id text,
        execution_id text,
        deal_id text,
        currency text NOT NULL CHECK (currency IN ('CNY', 'USD', 'HKD', 'EUR')),
        effective_month text NOT NULL,
        delta_amount numeric(18, 2) NOT NULL,
        entry_kind text NOT NULL CHECK (entry_kind IN ('initial', 'reallocation', 'reconcile_delta', 'reopen_reversal', 'void_reversal', 'migration')),
        source_entry_id text,
        source_statement_id text,
        source_statement_revision integer,
        idempotency_key text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `)
    await client
      .query(
        `CREATE UNIQUE INDEX IF NOT EXISTS uq_other_cost_alloc_ledger_idem ON public.other_cost_allocation_ledger (cost_item_id, idempotency_key, target_key, effective_month)`,
      )
      .catch(() => {})
    await client
      .query(`CREATE INDEX IF NOT EXISTS idx_other_cost_alloc_ledger_cost ON public.other_cost_allocation_ledger (cost_item_id, effective_month)`)
      .catch(() => {})
    await client
      .query(
        `CREATE INDEX IF NOT EXISTS idx_other_cost_alloc_ledger_exec_month ON public.other_cost_allocation_ledger (execution_id, currency, effective_month)`,
      )
      .catch(() => {})
    await client
      .query(
        `CREATE INDEX IF NOT EXISTS idx_other_cost_alloc_ledger_line_month ON public.other_cost_allocation_ledger (fulfillment_line_id, currency, effective_month)`,
      )
      .catch(() => {})
  }

  const hasCostContracts = await client
    .query(`SELECT 1 FROM public.other_cost_contracts LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (!hasCostContracts) {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.other_cost_contracts (
        cost_item_id text NOT NULL REFERENCES public.other_cost_items(id) ON DELETE CASCADE,
        legal_contract_id text NOT NULL,
        folio_contract_id text,
        source_role text NOT NULL DEFAULT 'derived_from_order' CHECK (source_role IN ('explicit_contract', 'derived_from_order')),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (cost_item_id, legal_contract_id)
      )
    `)
    await client.query(`CREATE INDEX IF NOT EXISTS idx_other_cost_contracts_legal ON public.other_cost_contracts (legal_contract_id)`).catch(() => {})
    await client.query(`CREATE INDEX IF NOT EXISTS idx_other_cost_contracts_folio ON public.other_cost_contracts (folio_contract_id)`).catch(() => {})
  }
  await ensureContractAmountItemCarrierClaimSchema(client)
  clearCoreSchemaCache(client)
}

/**
 * Strictly additive, idempotent extension on `public.contract_amount_items` so independent
 * logistics/carrier damage claims can be recorded without binding to a goods purchase/sale contract.
 * Compatible with both PostgreSQL 16+ and pg-mem (no inline CHECK on ADD COLUMN).
 */
export async function ensureContractAmountItemCarrierClaimSchema(client: Queryable): Promise<void> {
  const hasTable = await client
    .query(`SELECT 1 FROM public.contract_amount_items LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (!hasTable) return

  const addColIfMissing = async (col: string, ddl: string) => {
    const exists = await client
      .query(`SELECT ${col} FROM public.contract_amount_items LIMIT 0`)
      .then(() => true)
      .catch(() => false)
    if (!exists) {
      await client.query(ddl).catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err)
        if (!msg.includes('already exists')) throw err
      })
    }
  }

  await client
    .query(`ALTER TABLE public.contract_amount_items ALTER COLUMN contract_id DROP NOT NULL`)
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err)
      if (!msg.includes('is not') && !msg.includes('already')) throw err
    })

  await addColIfMissing('party_id', `ALTER TABLE public.contract_amount_items ADD COLUMN party_id text`)
  await addColIfMissing('own_entity_id', `ALTER TABLE public.contract_amount_items ADD COLUMN own_entity_id text`)
  await addColIfMissing('deal_id', `ALTER TABLE public.contract_amount_items ADD COLUMN deal_id text`)
  await addColIfMissing(
    'fulfillment_line_id',
    `ALTER TABLE public.contract_amount_items ADD COLUMN fulfillment_line_id text`,
  )

  await client
    .query(`CREATE INDEX IF NOT EXISTS idx_contract_amount_items_party ON public.contract_amount_items (party_id)`)
    .catch(() => {})
  await client
    .query(`CREATE INDEX IF NOT EXISTS idx_contract_amount_items_deal ON public.contract_amount_items (deal_id)`)
    .catch(() => {})
  await client
    .query(
      `CREATE INDEX IF NOT EXISTS idx_contract_amount_items_fulfillment_line ON public.contract_amount_items (fulfillment_line_id)`,
    )
    .catch(() => {})

  clearCoreSchemaCache(client)
}

export async function ensureSigningAssetSchema(client: Queryable): Promise<void> {
  const ready = await client
    .query(`SELECT 1 FROM folio.signing_assets LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (ready) {
    const hasStampType = await client
      .query(`SELECT stamp_type FROM folio.signing_assets LIMIT 0`)
      .then(() => true)
      .catch(() => false)
    if (!hasStampType) {
      await client.query(`ALTER TABLE folio.signing_assets ADD COLUMN stamp_type text NOT NULL DEFAULT ''`)
      clearCoreSchemaCache(client)
    }
    return
  }

  await client.query(`
    CREATE TABLE IF NOT EXISTS folio.signing_asset_folders (
      id text PRIMARY KEY,
      kind text NOT NULL DEFAULT 'stamp' CHECK (kind IN ('stamp')),
      name text NOT NULL,
      entity_id text REFERENCES folio.records(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_folio_signing_asset_folders_kind_name ON folio.signing_asset_folders (kind, name)`,
  )

  await client.query(`
    CREATE TABLE IF NOT EXISTS folio.signing_assets (
      id text PRIMARY KEY,
      asset_id text NOT NULL,
      kind text NOT NULL CHECK (kind IN ('stamp', 'signature')),
      stamp_type text NOT NULL DEFAULT '',
      name text NOT NULL,
      folder_id text NOT NULL DEFAULT '',
      entity_id text NOT NULL DEFAULT '',
      owner_auth_user_id text NOT NULL DEFAULT '',
      image_data text NOT NULL,
      image_hash text NOT NULL DEFAULT '',
      image_size_bytes integer NOT NULL DEFAULT 0,
      width_px integer NOT NULL DEFAULT 0,
      height_px integer NOT NULL DEFAULT 0,
      default_rotation integer NOT NULL DEFAULT 0,
      document_sides jsonb NOT NULL DEFAULT '["pickup","delivery"]'::jsonb,
      default_layers jsonb,
      is_default boolean NOT NULL DEFAULT false,
      enabled boolean NOT NULL DEFAULT true,
      crop_source_version_id text,
      source_app text NOT NULL DEFAULT 'folio',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_folio_signing_assets_asset_created ON folio.signing_assets (asset_id, created_at)`,
  )
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_folio_signing_assets_kind_enabled ON folio.signing_assets (kind, enabled)`,
  )
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_folio_signing_assets_owner ON folio.signing_assets (owner_auth_user_id)`,
  )
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_folio_signing_assets_entity ON folio.signing_assets (entity_id)`,
  )
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_folio_signing_assets_folder ON folio.signing_assets (folder_id)`,
  )
  clearCoreSchemaCache(client)
}

/**
 * Ensures soft-deletion columns/constraints on `folio.contracts` and the cross-app
 * `folio.file_cleanup_jobs` queue table exist. Strictly additive and idempotent on
 * both PostgreSQL 16+ and pg-mem.
 */
export async function ensureContractDeletionSchema(client: Queryable): Promise<void> {
  const columns: Array<{ name: string; sql: string }> = [
    { name: 'deleted_at', sql: `ALTER TABLE folio.contracts ADD COLUMN deleted_at timestamptz` },
    { name: 'deleted_by_auth_user_id', sql: `ALTER TABLE folio.contracts ADD COLUMN deleted_by_auth_user_id text` },
    { name: 'deleted_by_display_name', sql: `ALTER TABLE folio.contracts ADD COLUMN deleted_by_display_name text` },
    { name: 'pre_delete_status', sql: `ALTER TABLE folio.contracts ADD COLUMN pre_delete_status text` },
  ]
  for (const col of columns) {
    const exists = await client
      .query(`SELECT ${col.name} FROM folio.contracts LIMIT 0`)
      .then(() => true)
      .catch(() => false)
    if (!exists) {
      await client.query(col.sql).catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error)
        if (!msg.includes('already exists')) throw error
      })
    }
  }

  // Upgrade status CHECK constraint & add joint deleted-state CHECK constraint on real PostgreSQL
  // (pg-mem lacks pg_constraint / pg_get_constraintdef).
  try {
    const constraintRows = (
      await client.query<QueryResultRow & { conname: string; condef: string }>(
        `SELECT c.conname, pg_get_constraintdef(c.oid) AS condef
         FROM pg_constraint c
         JOIN pg_class r ON r.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = r.relnamespace
         WHERE n.nspname = 'folio' AND r.relname = 'contracts' AND c.contype = 'c'`,
      )
    ).rows

    let hasUpdatedStatusCheck = false
    let hasDeletedStateCheck = false
    for (const row of constraintRows) {
      if (row.conname === 'chk_folio_contracts_deleted_state') {
        hasDeletedStateCheck = true
      }
      if (row.condef.includes('status') && row.condef.includes('archived') && !row.condef.includes('deleted_at')) {
        if (row.condef.includes('deleted')) {
          hasUpdatedStatusCheck = true
        } else {
          await client.query(`ALTER TABLE folio.contracts DROP CONSTRAINT IF EXISTS "${row.conname.replace(/"/g, '""')}"`)
        }
      }
    }

    if (!hasUpdatedStatusCheck) {
      await client.query(
        `ALTER TABLE folio.contracts ADD CONSTRAINT chk_folio_contracts_status CHECK (status IN ('active', 'archived', 'deleted'))`,
      )
    }
    if (!hasDeletedStateCheck) {
      await client.query(
        `ALTER TABLE folio.contracts ADD CONSTRAINT chk_folio_contracts_deleted_state CHECK (
          (status = 'deleted' AND deleted_at IS NOT NULL AND pre_delete_status IN ('active', 'archived'))
          OR (status IN ('active', 'archived') AND deleted_at IS NULL AND pre_delete_status IS NULL)
        )`,
      )
    }
  } catch {
    // pg-mem does not support pg_constraint inspection or ALTER TABLE constraint updates
  }

  await client
    .query(`CREATE INDEX IF NOT EXISTS idx_folio_contracts_deleted_at ON folio.contracts (deleted_at) WHERE status = 'deleted'`)
    .catch(() => {})

  const hasCleanupJobs = await client
    .query(`SELECT 1 FROM folio.file_cleanup_jobs LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (!hasCleanupJobs) {
    await client.query(`
      CREATE TABLE IF NOT EXISTS folio.file_cleanup_jobs (
        job_id text PRIMARY KEY,
        storage_key text NOT NULL UNIQUE,
        base_name text NOT NULL,
        sha256 text NOT NULL,
        artifact_kind text NOT NULL DEFAULT 'folio_shared',
        folio_cleaned boolean NOT NULL DEFAULT false,
        pacta_cleaned boolean NOT NULL DEFAULT false,
        richer_cleaned boolean NOT NULL DEFAULT false,
        attempts integer NOT NULL DEFAULT 0,
        last_error text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `)
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_folio_file_cleanup_jobs_sha256 ON folio.file_cleanup_jobs (sha256)`,
    )
  } else {
    const hasArtifactKind = await client
      .query(`SELECT artifact_kind FROM folio.file_cleanup_jobs LIMIT 0`)
      .then(() => true)
      .catch(() => false)
    if (!hasArtifactKind) {
      await client
        .query(`ALTER TABLE folio.file_cleanup_jobs ADD COLUMN artifact_kind text NOT NULL DEFAULT 'folio_shared'`)
        .catch(() => {})
    }
  }
  clearCoreSchemaCache(client)
}

/**
 * Acquires a PostgreSQL transaction-scoped advisory lock using `hashtextextended`.
 * Safe no-op on pg-mem where `pg_advisory_xact_lock` / `hashtextextended` are unavailable.
 */
export async function acquireAdvisoryXactLock(client: Queryable, lockKey: string): Promise<void> {
  try {
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [lockKey])
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error)
    if (
      msg.includes('pg_advisory_xact_lock') ||
      msg.includes('hashtextextended') ||
      msg.includes('does not exist') ||
      msg.includes('not implemented')
    ) {
      return
    }
    throw error
  }
}

/**
 * Acquires the shared cross-app dispatch-batch lifecycle lock (`pacta:batch-lifecycle:<batchId>`)
 * in deterministic ascending order so Pacta receipt edits / batch deletions and Richer
 * reconciliation / invoice locking contend on the exact same stable object lock.
 */
export async function acquireFulfillmentFinanceLocks(
  client: Queryable,
  dispatchBatchIds: ReadonlyArray<string | null | undefined>,
): Promise<string[]> {
  const sortedUnique = [...new Set(dispatchBatchIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))].sort()
  for (const batchId of sortedUnique) {
    await acquireAdvisoryXactLock(client, `pacta:batch-lifecycle:${batchId}`)
  }
  return sortedUnique
}

function isPoolLike(client: Queryable): client is Pool {
  return typeof (client as Pool).connect === 'function'
}

/**
 * Allocates the next official Folio code atomically inside the active transaction.
 * Acquires the same sequence advisory lock used by `syncSequencesToMax` so concurrent
 * calibration and allocation can never race or roll back a sequence.
 */
export async function nextFolioCode(client: Queryable, kind: AutoNumberKind): Promise<string> {
  const { sequenceName } = FOLIO_SEQUENCE_MAP[kind]
  await acquireAdvisoryXactLock(client, `folio:seq:${sequenceName}`)
  const row = (await client.query<QueryResultRow & { val: string | number }>(`SELECT nextval('${sequenceName}') AS val`)).rows[0]
  const seqVal = Number(row?.val)
  if (!Number.isSafeInteger(seqVal) || seqVal < 1) {
    throw new Error(`Invalid sequence value for ${kind}: ${String(row?.val)}`)
  }
  return formatFolioCode(kind, seqVal)
}

async function advanceSequenceMonotonically(
  client: Queryable,
  sequenceName: string,
  maxVal: number,
): Promise<number> {
  // Real PostgreSQL path: single atomic query respecting uncalled sequence state
  // (is_called = false => effectiveAllocated = last_value - 1) and never rolling back.
  try {
    const row = (
      await client.query<QueryResultRow & { effective_watermark: string | number }>(
        `SELECT CASE
           WHEN $1::bigint > (CASE WHEN s.is_called THEN s.last_value ELSE s.last_value - 1 END)
           THEN setval($2::regclass, $1::bigint, true)
           ELSE (CASE WHEN s.is_called THEN s.last_value ELSE s.last_value - 1 END)
         END AS effective_watermark
         FROM public.${sequenceName} s`,
        [maxVal, `public.${sequenceName}`],
      )
    ).rows[0]
    const wm = Number(row?.effective_watermark)
    if (Number.isSafeInteger(wm) && wm >= 0) {
      return wm
    }
  } catch {
    // Fallback for pg-mem where selecting from a sequence relation or ::regclass is unsupported.
  }

  let effectiveAllocated = 0
  try {
    const currRow = (
      await client.query<QueryResultRow & { val: string | number }>(`SELECT currval('${sequenceName}') AS val`)
    ).rows[0]
    const parsed = Number(currRow?.val)
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      effectiveAllocated = parsed
    }
  } catch {
    // Uncalled sequence => effectiveAllocated remains 0
    effectiveAllocated = 0
  }

  if (maxVal > effectiveAllocated) {
    await client.query(`SELECT setval('${sequenceName}', $1, true)`, [maxVal])
    return maxVal
  }
  return effectiveAllocated
}

/**
 * Monotonically advances every native sequence to at least the maximum existing numeric suffix
 * across `folio.records` and `folio.contracts`, so new codes never collide and sequences never
 * roll back after physical purges.
 */
export async function syncSequencesToMax(poolOrClient: Queryable): Promise<Record<AutoNumberKind, number>> {
  const watermarks = {} as Record<AutoNumberKind, number>

  for (const kind of AUTO_NUMBER_KINDS) {
    const { prefix, sequenceName } = FOLIO_SEQUENCE_MAP[kind]

    const runOne = async (client: Queryable): Promise<number> => {
      await acquireAdvisoryXactLock(client, `folio:seq:${sequenceName}`)

      let maxVal = 0
      const recordCodes = (
        await client.query<QueryResultRow & { code: string | null }>(
          `SELECT code FROM folio.records WHERE kind = $1 AND code IS NOT NULL`,
          [kind],
        )
      ).rows
      for (const row of recordCodes) {
        const n = extractSequenceNumber(prefix, row.code)
        if (n !== null && n > maxVal) maxVal = n
      }

      if (kind === 'contracts') {
        const contractCodes = (
          await client.query<QueryResultRow & { code: string | null }>(`SELECT code FROM folio.contracts WHERE code IS NOT NULL`)
        ).rows
        for (const row of contractCodes) {
          const n = extractSequenceNumber(prefix, row.code)
          if (n !== null && n > maxVal) maxVal = n
        }
      }

      return advanceSequenceMonotonically(client, sequenceName, maxVal)
    }

    if (isPoolLike(poolOrClient)) {
      const txClient = await poolOrClient.connect()
      try {
        await txClient.query('BEGIN')
        watermarks[kind] = await runOne(txClient)
        await txClient.query('COMMIT')
      } catch (error) {
        await txClient.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        txClient.release()
      }
    } else {
      watermarks[kind] = await runOne(poolOrClient)
    }
  }

  return watermarks
}
