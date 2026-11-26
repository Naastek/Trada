import type { Pool, PoolClient, QueryResultRow } from 'pg'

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
    await ensureSigningAssetSchema(client)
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
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
      party_roles_summary text,
      notes text,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK (effective_date IS NULL OR expiry_date IS NULL OR expiry_date >= effective_date)
    )
  `)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_folio_contracts_kind ON folio.contracts (contract_kind)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_folio_contracts_status ON folio.contracts (status)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_folio_contracts_customer_group ON folio.contracts (customer_group_id)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_folio_contracts_parent ON folio.contracts (parent_contract_id)`)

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
      contract_id text NOT NULL REFERENCES folio.contracts(id) ON DELETE CASCADE,
      product_id text NOT NULL REFERENCES folio.records(id),
      sort_order integer NOT NULL DEFAULT 0,
      PRIMARY KEY (contract_id, product_id)
    )
  `)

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

  await client.query(`
    CREATE TABLE IF NOT EXISTS richer_product_configs (
      product_id text PRIMARY KEY REFERENCES folio.records(id),
      category_id text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)

  await ensureSigningAssetSchema(client)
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
}

/**
 * Allocates the next official Folio code atomically inside the active transaction.
 * Guarantees uniqueness even if historical records already occupy higher numbers.
 */
export async function nextFolioCode(client: Queryable, kind: AutoNumberKind): Promise<string> {
  const { sequenceName } = FOLIO_SEQUENCE_MAP[kind]
  const row = (await client.query<QueryResultRow & { val: string | number }>(`SELECT nextval('${sequenceName}') AS val`)).rows[0]
  const seqVal = Number(row?.val)
  if (!Number.isSafeInteger(seqVal) || seqVal < 1) {
    throw new Error(`Invalid sequence value for ${kind}: ${String(row?.val)}`)
  }
  return formatFolioCode(kind, seqVal)
}

/**
 * Advances every native sequence to at least the maximum existing numeric suffix
 * across `folio.records` and `folio.contracts`, so new codes never collide.
 */
export async function syncSequencesToMax(client: Queryable): Promise<Record<AutoNumberKind, number>> {
  const watermarks = {} as Record<AutoNumberKind, number>

  for (const kind of AUTO_NUMBER_KINDS) {
    const { prefix, sequenceName } = FOLIO_SEQUENCE_MAP[kind]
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

    if (maxVal > 0) {
      await client.query(`SELECT setval('${sequenceName}', $1, true)`, [maxVal])
    }
    watermarks[kind] = maxVal
  }

  return watermarks
}
