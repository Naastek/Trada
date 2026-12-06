import type { Pool, PoolClient, QueryResultRow } from 'pg'
import { acquireAdvisoryXactLock } from '@trada/core-db/richer-finance'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
import { ensureUnifiedBusinessCostSchema } from '@trada/core-db/folio-master'

export type ArApQueryable = Pick<Pool | PoolClient, 'query'>

const AR_AP_SEQUENCES = {
  statement: { prefix: 'RS', seq: 'ar_ap_seq_rs' },
  invoice: { prefix: 'RI', seq: 'ar_ap_seq_ri' },
  payment: { prefix: 'RP', seq: 'ar_ap_seq_rp' },
  importBatch: { prefix: 'IB', seq: 'ar_ap_seq_ib' },
} as const

export type ArApSequenceKind = keyof typeof AR_AP_SEQUENCES

export async function nextArApCode(client: ArApQueryable, kind: ArApSequenceKind): Promise<string> {
  const { prefix, seq } = AR_AP_SEQUENCES[kind]
  await acquireAdvisoryXactLock(client, `ar_ap:seq:${seq}`)
  const row = (await client.query<QueryResultRow & { val: string | number }>(`SELECT nextval('public.${seq}') AS val`)).rows[0]
  const n = Number(row?.val)
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new Error(`Invalid sequence value for ${kind}: ${String(row?.val)}`)
  }
  return `${prefix}-${String(n).padStart(6, '0')}`
}

/**
 * Idempotent AR/AP schema bootstrapper compatible with both PostgreSQL 16+ and pg-mem.
 * Production uses Drizzle migration `0045_ar_ap_full_lifecycle.sql`; this helper guarantees
 * isolated test pools and dev instances initialize cleanly without modifying existing tables.
 */
export async function ensureArApSchema(client: ArApQueryable): Promise<void> {
  await ensureCoreSchema(client)

  for (const { seq } of Object.values(AR_AP_SEQUENCES)) {
    const exists = await client
      .query(
        `SELECT 1 FROM information_schema.sequences WHERE sequence_schema = 'public' AND sequence_name = $1 LIMIT 1`,
        [seq],
      )
      .catch(() => ({ rowCount: 0 }))
    if (!exists.rowCount) {
      await client.query(`CREATE SEQUENCE IF NOT EXISTS public.${seq}`).catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error)
        if (!msg.includes('already exists') && !msg.includes('checkAstCoverage')) throw error
      })
    }
  }

  const ready = await client
    .query(`SELECT 1 FROM ar_ap_idempotency_keys LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (ready) {
    await ensureArApStatementLineUnifiedSourceSchema(client)
    await ensureUnifiedBusinessCostSchema(client)
    await ensureLineageIndexes(client)
    return
  }

  await client.query(`
    CREATE TABLE IF NOT EXISTS ar_ap_import_batches (
      id text PRIMARY KEY NOT NULL,
      code text NOT NULL UNIQUE,
      direction text NOT NULL CHECK (direction IN ('receivable', 'payable')),
      own_entity_id text NOT NULL REFERENCES own_entities(id),
      currency text NOT NULL CHECK (currency IN ('CNY', 'USD', 'HKD', 'EUR')),
      cutoff_date date NOT NULL,
      file_name text NOT NULL,
      file_sha256 text NOT NULL,
      status text NOT NULL DEFAULT 'committed' CHECK (status IN ('committed', 'reverted')),
      summary jsonb NOT NULL DEFAULT '{}'::jsonb,
      idempotency_key text NOT NULL UNIQUE,
      created_by_auth_user_id text NOT NULL,
      reverted_by_auth_user_id text,
      reverted_at timestamptz,
      revert_reason text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_import_batches_sha256 ON ar_ap_import_batches (file_sha256)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS ar_ap_statements (
      id text PRIMARY KEY NOT NULL,
      code text NOT NULL UNIQUE,
      direction text NOT NULL CHECK (direction IN ('receivable', 'payable')),
      own_entity_id text NOT NULL REFERENCES own_entities(id),
      party_id text NOT NULL REFERENCES parties(id),
      customer_title_id text REFERENCES customer_titles(id),
      currency text NOT NULL CHECK (currency IN ('CNY', 'USD', 'HKD', 'EUR')),
      period_start date NOT NULL,
      period_end date NOT NULL CHECK (period_end >= period_start),
      due_date date,
      due_date_basis text,
      status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'under_review', 'confirmed', 'reopened', 'voided')),
      current_revision integer NOT NULL DEFAULT 0 CHECK (current_revision >= 0),
      confirmed_gross_amount numeric(18, 2),
      invoiced_amount numeric(18, 2) NOT NULL DEFAULT 0 CHECK (invoiced_amount >= 0),
      settled_amount numeric(18, 2) NOT NULL DEFAULT 0 CHECK (settled_amount >= 0),
      statement_document_id text REFERENCES documents(id),
      notes text NOT NULL DEFAULT '',
      created_by_auth_user_id text NOT NULL,
      confirmed_by_auth_user_id text,
      confirmed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_statements_scope ON ar_ap_statements (direction, own_entity_id, party_id, currency, status)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_statements_period ON ar_ap_statements (period_start, period_end)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS ar_ap_statement_revisions (
      id text PRIMARY KEY NOT NULL,
      statement_id text NOT NULL REFERENCES ar_ap_statements(id) ON DELETE CASCADE,
      revision_number integer NOT NULL CHECK (revision_number >= 1),
      total_confirmed_amount numeric(18, 2) NOT NULL,
      reason text NOT NULL DEFAULT '',
      confirmed_by_auth_user_id text NOT NULL,
      idempotency_key text NOT NULL,
      confirmed_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (statement_id, revision_number),
      UNIQUE (statement_id, idempotency_key)
    )
  `)

  await client.query(`
    CREATE TABLE IF NOT EXISTS ar_ap_statement_lines (
      id text PRIMARY KEY NOT NULL,
      statement_id text NOT NULL REFERENCES ar_ap_statements(id) ON DELETE CASCADE,
      revision_number integer NOT NULL DEFAULT 0 CHECK (revision_number >= 0),
      is_active_head boolean NOT NULL DEFAULT true,
      source_type text NOT NULL CHECK (source_type IN ('execution_sale', 'execution_purchase', 'freight_order', 'other_cost_entry', 'other_cost_item', 'contract_amount_item')),
      source_id text NOT NULL,
      canonical_source_key text,
      legal_contract_id text REFERENCES legal_contracts(id),
      deal_id text REFERENCES trade_deals(id),
      settled_quantity numeric(18, 3),
      quantity_unit text,
      unit_price numeric(18, 6),
      system_estimated_amount numeric(18, 2) NOT NULL,
      adjustment_amount numeric(18, 2) NOT NULL DEFAULT 0,
      adjustment_reason text NOT NULL DEFAULT '',
      confirmed_line_amount numeric(18, 2) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client
    .query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_ar_ap_statement_active_source ON ar_ap_statement_lines (source_type, source_id) WHERE is_active_head`)
    .catch(() => {})
  await client
    .query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_ar_ap_statement_active_canonical_source ON ar_ap_statement_lines (canonical_source_key) WHERE is_active_head AND canonical_source_key IS NOT NULL`,
    )
    .catch(() => {})
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_statement_lines_statement ON ar_ap_statement_lines (statement_id, revision_number)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_statement_lines_source ON ar_ap_statement_lines (source_type, source_id)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS ar_ap_invoices (
      id text PRIMARY KEY NOT NULL,
      code text NOT NULL UNIQUE,
      direction text NOT NULL CHECK (direction IN ('receivable', 'payable')),
      invoice_nature text NOT NULL DEFAULT 'normal' CHECK (invoice_nature IN ('normal', 'red_credit')),
      original_invoice_id text REFERENCES ar_ap_invoices(id),
      invoice_kind text NOT NULL CHECK (invoice_kind IN ('vat_digital_special', 'vat_digital_normal', 'vat_paper_special', 'vat_paper_normal', 'overseas_commercial', 'other')),
      invoice_code text,
      invoice_number text NOT NULL,
      domestic_unique_key text,
      overseas_unique_key text,
      issue_date date,
      issue_date_status text NOT NULL DEFAULT 'confirmed' CHECK (issue_date_status IN ('confirmed', 'pending_verification')),
      due_date date,
      own_entity_id text NOT NULL REFERENCES own_entities(id),
      party_id text NOT NULL REFERENCES parties(id),
      customer_title_id text REFERENCES customer_titles(id),
      currency text NOT NULL CHECK (currency IN ('CNY', 'USD', 'HKD', 'EUR')),
      tax_exclusive_amount numeric(18, 2),
      tax_amount numeric(18, 2),
      tax_rate numeric(5, 2),
      total_amount numeric(18, 2),
      total_amount_status text NOT NULL DEFAULT 'confirmed' CHECK (total_amount_status IN ('confirmed', 'pending_verification')),
      imported_allocated_sum numeric(18, 2),
      allocated_amount numeric(18, 2) NOT NULL DEFAULT 0,
      settled_amount numeric(18, 2) NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'posted' CHECK (status IN ('draft', 'posted', 'partially_settled', 'settled', 'voided')),
      is_live boolean NOT NULL DEFAULT true,
      source_channel text NOT NULL CHECK (source_channel IN ('richer_direct', 'pacta_submission', 'erp_opening_import')),
      pacta_submission_id text,
      opening_batch_id text REFERENCES ar_ap_import_batches(id),
      folio_file_id text,
      document_id text REFERENCES documents(id),
      recognition_snapshot jsonb,
      notes text NOT NULL DEFAULT '',
      idempotency_key text NOT NULL UNIQUE,
      void_reason text,
      voided_at timestamptz,
      voided_by_auth_user_id text,
      created_by_auth_user_id text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client
    .query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_ar_ap_invoices_domestic_live ON ar_ap_invoices (domestic_unique_key) WHERE domestic_unique_key IS NOT NULL`)
    .catch(() => {})
  await client
    .query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_ar_ap_invoices_overseas_live ON ar_ap_invoices (overseas_unique_key) WHERE overseas_unique_key IS NOT NULL`)
    .catch(() => {})
  await client
    .query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_ar_ap_invoices_pacta_submission ON ar_ap_invoices (pacta_submission_id) WHERE pacta_submission_id IS NOT NULL`)
    .catch(() => {})
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_invoices_scope ON ar_ap_invoices (direction, own_entity_id, party_id, currency, status)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_invoices_original_invoice ON ar_ap_invoices (original_invoice_id)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS ar_ap_invoice_items (
      id text PRIMARY KEY NOT NULL,
      invoice_id text NOT NULL REFERENCES ar_ap_invoices(id) ON DELETE CASCADE,
      line_no integer NOT NULL,
      item_name text NOT NULL,
      specification text,
      unit text,
      quantity numeric(18, 4),
      unit_price numeric(18, 6),
      amount numeric(18, 2),
      tax_rate numeric(5, 2),
      tax_amount numeric(18, 2),
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_invoice_items_invoice ON ar_ap_invoice_items (invoice_id, line_no)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS ar_ap_invoice_allocations (
      id text PRIMARY KEY NOT NULL,
      invoice_id text NOT NULL REFERENCES ar_ap_invoices(id) ON DELETE CASCADE,
      allocation_mode text NOT NULL CHECK (allocation_mode IN ('statement_line', 'direct_source', 'contract_advance')),
      statement_id text REFERENCES ar_ap_statements(id),
      statement_line_id text REFERENCES ar_ap_statement_lines(id),
      source_type text,
      source_id text,
      legal_contract_id text REFERENCES legal_contracts(id),
      allocated_amount numeric(18, 2) NOT NULL CHECK (allocated_amount <> 0),
      is_active boolean NOT NULL DEFAULT true,
      superseded_by_id text,
      opening_batch_id text REFERENCES ar_ap_import_batches(id),
      voided_at timestamptz,
      created_by_auth_user_id text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_invoice_allocations_invoice ON ar_ap_invoice_allocations (invoice_id, is_active)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_invoice_allocations_source ON ar_ap_invoice_allocations (source_type, source_id, is_active)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_invoice_allocations_contract ON ar_ap_invoice_allocations (legal_contract_id, is_active)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_invoice_allocations_statement ON ar_ap_invoice_allocations (statement_id, is_active)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS ar_ap_payments (
      id text PRIMARY KEY NOT NULL,
      code text NOT NULL UNIQUE,
      direction text NOT NULL CHECK (direction IN ('receivable', 'payable')),
      payment_kind text NOT NULL DEFAULT 'regular' CHECK (payment_kind IN ('regular', 'advance', 'refund')),
      original_payment_id text REFERENCES ar_ap_payments(id),
      payment_date date NOT NULL,
      own_entity_id text NOT NULL REFERENCES own_entities(id),
      party_id text NOT NULL REFERENCES parties(id),
      currency text NOT NULL CHECK (currency IN ('CNY', 'USD', 'HKD', 'EUR')),
      total_amount numeric(18, 2) NOT NULL CHECK (total_amount > 0),
      allocated_amount numeric(18, 2) NOT NULL DEFAULT 0 CHECK (allocated_amount >= 0 AND allocated_amount <= total_amount),
      refunded_amount numeric(18, 2) NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0 AND refunded_amount <= total_amount),
      prelinked_contract_id text REFERENCES legal_contracts(id),
      payment_method text NOT NULL DEFAULT 'bank_transfer' CHECK (payment_method IN ('bank_transfer', 'acceptance_bill', 'offset', 'cash', 'other')),
      bank_reference text NOT NULL DEFAULT '',
      folio_file_id text,
      status text NOT NULL DEFAULT 'unallocated' CHECK (status IN ('unallocated', 'partially_allocated', 'allocated', 'voided')),
      source_channel text NOT NULL DEFAULT 'manual' CHECK (source_channel IN ('manual', 'erp_opening_import')),
      opening_batch_id text REFERENCES ar_ap_import_batches(id),
      notes text NOT NULL DEFAULT '',
      idempotency_key text NOT NULL UNIQUE,
      void_reason text,
      voided_at timestamptz,
      voided_by_auth_user_id text,
      created_by_auth_user_id text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_payments_scope ON ar_ap_payments (direction, own_entity_id, party_id, currency, status)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS ar_ap_payment_allocations (
      id text PRIMARY KEY NOT NULL,
      payment_id text NOT NULL REFERENCES ar_ap_payments(id) ON DELETE CASCADE,
      target_kind text NOT NULL CHECK (target_kind IN ('invoice', 'statement_direct', 'source_direct', 'payment_refund')),
      entry_kind text NOT NULL DEFAULT 'settlement' CHECK (entry_kind IN ('settlement', 'advance_offset', 'direct_transfer', 'refund_offset')),
      invoice_id text REFERENCES ar_ap_invoices(id),
      statement_id text REFERENCES ar_ap_statements(id),
      source_type text,
      source_id text,
      target_payment_id text REFERENCES ar_ap_payments(id),
      target_allocation_id text REFERENCES ar_ap_payment_allocations(id),
      transferred_to_allocation_id text,
      explicit_source_breakdown jsonb,
      opening_settlement_status text NOT NULL DEFAULT 'confirmed' CHECK (opening_settlement_status IN ('confirmed', 'pending_verification')),
      allocated_amount numeric(18, 2) NOT NULL CHECK (allocated_amount > 0),
      effective_date date NOT NULL,
      is_active boolean NOT NULL DEFAULT true,
      opening_batch_id text REFERENCES ar_ap_import_batches(id),
      void_reason text,
      voided_at timestamptz,
      voided_by_auth_user_id text,
      reverse_effective_date date,
      allocated_by_auth_user_id text NOT NULL,
      allocated_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_payment_allocations_payment ON ar_ap_payment_allocations (payment_id, is_active)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_payment_allocations_invoice ON ar_ap_payment_allocations (invoice_id, is_active)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_payment_allocations_source ON ar_ap_payment_allocations (source_type, source_id, is_active)`)
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_payment_allocations_statement ON ar_ap_payment_allocations (statement_id, is_active)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS ar_ap_import_row_identities (
      id text PRIMARY KEY NOT NULL,
      batch_id text NOT NULL REFERENCES ar_ap_import_batches(id) ON DELETE CASCADE,
      identity_key text NOT NULL,
      erp_doc_no text NOT NULL,
      line_key text NOT NULL,
      invoice_number text,
      source_type text NOT NULL,
      source_id text NOT NULL,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await client
    .query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_ar_ap_import_row_identities_active ON ar_ap_import_row_identities (identity_key) WHERE is_active`)
    .catch(() => {})
  await client.query(`CREATE INDEX IF NOT EXISTS idx_ar_ap_import_row_identities_batch ON ar_ap_import_row_identities (batch_id)`)

  await client.query(`
    CREATE TABLE IF NOT EXISTS ar_ap_idempotency_keys (
      scope text NOT NULL,
      idempotency_key text NOT NULL,
      actor_auth_user_id text NOT NULL,
      request_fingerprint text NOT NULL,
      response_json jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (scope, idempotency_key)
    )
  `)

  await ensureUnifiedBusinessCostSchema(client)
}

async function ensureArApStatementLineUnifiedSourceSchema(client: ArApQueryable): Promise<void> {
  const hasCanonical = await client
    .query(`SELECT canonical_source_key FROM ar_ap_statement_lines LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (!hasCanonical) {
    await client
      .query(`ALTER TABLE ar_ap_statement_lines ADD COLUMN canonical_source_key text`)
      .catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error)
        if (!msg.includes('already exists')) throw error
      })
  }
  await client
    .query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_ar_ap_statement_active_canonical_source ON ar_ap_statement_lines (canonical_source_key) WHERE is_active_head AND canonical_source_key IS NOT NULL`,
    )
    .catch(() => {})
  try {
    const constraintRows = (
      await client.query<QueryResultRow & { conname: string; condef: string }>(
        `SELECT c.conname, pg_get_constraintdef(c.oid) AS condef
         FROM pg_constraint c
         JOIN pg_class r ON r.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = r.relnamespace
         WHERE n.nspname = 'public' AND r.relname = 'ar_ap_statement_lines' AND c.contype = 'c'`,
      )
    ).rows
    let hasOtherCostItem = false
    for (const row of constraintRows) {
      if (row.condef.includes('source_type')) {
        if (row.condef.includes('other_cost_item')) {
          hasOtherCostItem = true
        } else {
          await client.query(
            `ALTER TABLE ar_ap_statement_lines DROP CONSTRAINT IF EXISTS "${row.conname.replace(/"/g, '""')}"`,
          )
        }
      }
    }
    if (!hasOtherCostItem) {
      await client.query(
        `ALTER TABLE ar_ap_statement_lines ADD CONSTRAINT chk_ar_ap_statement_lines_source_type
         CHECK (source_type IN ('execution_sale', 'execution_purchase', 'freight_order', 'other_cost_entry', 'other_cost_item', 'contract_amount_item'))`,
      )
    }
  } catch {
    // pg-mem does not support pg_constraint inspection
  }
}

export async function ensureLineageIndexes(client: ArApQueryable): Promise<void> {
  const indexSqls: ReadonlyArray<{ name: string; sql: string }> = [
    {
      name: 'idx_ar_ap_statement_lines_source',
      sql: `CREATE INDEX IF NOT EXISTS idx_ar_ap_statement_lines_source ON ar_ap_statement_lines (source_type, source_id)`,
    },
    {
      name: 'idx_ar_ap_invoices_original_invoice',
      sql: `CREATE INDEX IF NOT EXISTS idx_ar_ap_invoices_original_invoice ON ar_ap_invoices (original_invoice_id)`,
    },
    {
      name: 'idx_ar_ap_invoice_allocations_statement',
      sql: `CREATE INDEX IF NOT EXISTS idx_ar_ap_invoice_allocations_statement ON ar_ap_invoice_allocations (statement_id, is_active)`,
    },
    {
      name: 'idx_ar_ap_payment_allocations_statement',
      sql: `CREATE INDEX IF NOT EXISTS idx_ar_ap_payment_allocations_statement ON ar_ap_payment_allocations (statement_id, is_active)`,
    },
  ]
  for (const idx of indexSqls) {
    try {
      await client.query(idx.sql)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      if (msg.includes('already exists')) continue
      console.error(`[arApSchemaBootstrap] failed to ensure lineage index ${idx.name}:`, error)
      throw error
    }
  }
}
