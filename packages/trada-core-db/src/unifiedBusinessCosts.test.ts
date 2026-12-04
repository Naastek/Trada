import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DataType, newDb } from 'pg-mem'
import type { Pool } from 'pg'
import {
  capturePreMigrationBaseline,
  computeBusinessCostOrderAllocations,
  ensureUnifiedBusinessCostSchema,
  inspectDispatchBatchFinanceLock,
  inspectFolioContractReferences,
  migrateLegacyFreightToBusinessCosts,
  purgeDeletedContractById,
  purgeDeletedDispatchBatchById,
  purgeExpiredDeletedContracts,
  purgeExpiredPactaDispatchBatches,
  restorePactaDispatchBatch,
  rollbackMigratedFreightInQuiescentWindow,
  softDeleteFolioContract,
  softDeletePactaDispatchBatch,
  verifyBusinessCostMigrationConservation,
} from './index.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MIGRATION_0046_PATH = path.resolve(
  __dirname,
  '../../../backend/apps/richer/drizzle/0046_unified_business_costs.sql',
)

async function createCoreTestPool(): Promise<Pool> {
  const db = newDb({ autoCreateForeignKeyIndices: true })
  db.public.registerFunction({
    name: 'pg_advisory_xact_lock',
    args: [DataType.integer, DataType.integer],
    returns: DataType.void,
    implementation: () => undefined,
  })
  db.public.registerFunction({
    name: 'to_regclass',
    args: [DataType.text],
    returns: DataType.text,
    implementation: () => null,
  })
  const pgMod = db.adapters.createPg()
  const pool = new pgMod.Pool() as unknown as Pool

  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS folio;
    CREATE SCHEMA IF NOT EXISTS pacta;

    CREATE TABLE folio.files (
      id text PRIMARY KEY,
      file_name text NOT NULL,
      mime_type text NOT NULL,
      byte_size integer NOT NULL DEFAULT 0,
      sha256 text NOT NULL DEFAULT '',
      storage_key text NOT NULL,
      owner_auth_user_id text,
      asset_purpose text NOT NULL DEFAULT 'general'
    );
    CREATE TABLE folio.file_cleanup_jobs (
      job_id text PRIMARY KEY,
      storage_key text NOT NULL UNIQUE,
      base_name text NOT NULL,
      sha256 text NOT NULL DEFAULT '',
      artifact_kind text NOT NULL DEFAULT 'folio_shared',
      folio_cleaned boolean NOT NULL DEFAULT false,
      pacta_cleaned boolean NOT NULL DEFAULT false,
      richer_cleaned boolean NOT NULL DEFAULT false,
      attempts integer NOT NULL DEFAULT 0,
      last_error text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE folio.contracts (
      id text PRIMARY KEY,
      code text NOT NULL UNIQUE,
      title text NOT NULL,
      contract_kind text NOT NULL DEFAULT 'sale',
      document_nature text NOT NULL DEFAULT 'normal',
      parent_contract_id text,
      original_contract_number text,
      customer_group_id text,
      currency text NOT NULL DEFAULT 'CNY',
      status text NOT NULL DEFAULT 'active',
      pre_delete_status text,
      version integer NOT NULL DEFAULT 1,
      deleted_at timestamptz,
      deleted_by_auth_user_id text,
      deleted_by_display_name text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE folio.contract_files (contract_id text NOT NULL, file_id text NOT NULL);
    CREATE TABLE folio.contract_parties (contract_id text NOT NULL, party_id text NOT NULL);
    CREATE TABLE folio.contract_products (contract_id text NOT NULL, product_id text NOT NULL);
    CREATE TABLE folio.record_changes (
      id text PRIMARY KEY, record_id text NOT NULL, kind text NOT NULL, code text NOT NULL,
      label text NOT NULL, version integer NOT NULL, action text NOT NULL, origin_system text NOT NULL,
      origin_app text, actor_auth_user_id text NOT NULL, actor_display_name text,
      field_changes jsonb NOT NULL DEFAULT '[]'::jsonb, evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE folio.record_revisions (id text PRIMARY KEY, record_id text NOT NULL);
    CREATE TABLE folio.audit_logs (
      id text PRIMARY KEY, actor_auth_user_id text NOT NULL, actor_display_name text,
      action text NOT NULL, target_type text NOT NULL, target_id text NOT NULL,
      details jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE pacta.dispatch_batches (
      id text PRIMARY KEY,
      code text NOT NULL UNIQUE,
      customer_group_id text,
      fulfillment_status text NOT NULL DEFAULT 'dispatched',
      attribution_status text NOT NULL DEFAULT 'attributed',
      raw_upstream_contract_number text,
      raw_downstream_contract_number text,
      source_export_key text,
      deleted_at timestamptz,
      deleted_by_auth_user_id text,
      deleted_by_display_name text,
      updated_by_auth_user_id text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE pacta.vehicle_groups (
      id text PRIMARY KEY,
      dispatch_batch_id text NOT NULL REFERENCES pacta.dispatch_batches(id) ON DELETE CASCADE,
      code text NOT NULL
    );
    CREATE TABLE pacta.fulfillment_lines (
      id text PRIMARY KEY,
      dispatch_batch_id text NOT NULL REFERENCES pacta.dispatch_batches(id) ON DELETE CASCADE,
      vehicle_group_id text REFERENCES pacta.vehicle_groups(id) ON DELETE SET NULL,
      ordered_qty_ton numeric(18,4),
      pickup_qty_ton numeric(18,4),
      received_qty_ton numeric(18,4),
      receipt_status text NOT NULL DEFAULT 'pending_receipt'
    );
    CREATE TABLE pacta.contract_allocations (
      id text PRIMARY KEY,
      fulfillment_line_id text NOT NULL REFERENCES pacta.fulfillment_lines(id) ON DELETE CASCADE,
      folio_contract_id text,
      contract_code_snapshot text,
      contract_title_snapshot text,
      allocation_status text NOT NULL DEFAULT 'active',
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE pacta.invoice_submissions (
      id text PRIMARY KEY,
      code text NOT NULL,
      is_active_submission boolean NOT NULL DEFAULT true,
      status text NOT NULL DEFAULT 'pending_verification',
      customer_group_id text
    );
    CREATE TABLE pacta.invoice_submission_links (
      id text PRIMARY KEY,
      submission_id text NOT NULL REFERENCES pacta.invoice_submissions(id) ON DELETE CASCADE,
      link_kind text NOT NULL,
      target_id text NOT NULL
    );
    CREATE TABLE pacta.order_finance_status_projections (
      target_kind text NOT NULL,
      target_id text NOT NULL,
      direction text NOT NULL,
      reconciliation_status text NOT NULL DEFAULT 'unreconciled',
      invoice_status text NOT NULL DEFAULT 'uninvoiced',
      settlement_status text NOT NULL DEFAULT 'unsettled',
      is_locked boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (target_kind, target_id, direction)
    );

    CREATE TABLE public.own_entities (id text PRIMARY KEY, name text NOT NULL);
    CREATE TABLE public.parties (id text PRIMARY KEY, name text NOT NULL);
    CREATE TABLE public.trade_deals (
      id text PRIMARY KEY, code text NOT NULL, name text, owner_auth_user_id text NOT NULL DEFAULT 'u1',
      currency text DEFAULT 'CNY', status text NOT NULL DEFAULT 'active'
    );
    CREATE TABLE public.legal_contracts (
      id text PRIMARY KEY, folio_contract_id text, deal_id text, direction text NOT NULL DEFAULT 'sale',
      contract_number text NOT NULL, currency text NOT NULL DEFAULT 'CNY',
      own_entity_id text, owner_auth_user_id text NOT NULL DEFAULT 'u1'
    );
    CREATE TABLE public.contract_links (
      id text PRIMARY KEY, deal_id text, purchase_contract_id text NOT NULL, sale_contract_id text NOT NULL
    );
    CREATE TABLE public.executions (
      id text PRIMARY KEY,
      deal_id text,
      purchase_contract_id text,
      sale_contract_id text,
      pacta_fulfillment_line_id text,
      pacta_vehicle_group_id text,
      execution_date date NOT NULL DEFAULT '2026-04-10',
      quantity numeric(18,3) NOT NULL DEFAULT '10.000',
      deleted_at timestamptz,
      deleted_reason text
    );
    CREATE TABLE public.profit_snapshots (
      id text PRIMARY KEY,
      execution_id text NOT NULL REFERENCES public.executions(id),
      revision integer NOT NULL,
      policy_version text NOT NULL DEFAULT 'v1',
      terms_version integer,
      tax_basis text NOT NULL DEFAULT 'tax_inclusive',
      quantity numeric(18,3) NOT NULL,
      revenue_amount numeric(18,2) NOT NULL,
      purchase_cost_amount numeric(18,2) NOT NULL,
      freight_cost_amount numeric(18,2) NOT NULL DEFAULT '0.00',
      allocated_direct_cost_amount numeric(18,2) NOT NULL DEFAULT '0.00',
      contribution_margin_amount numeric(18,2) NOT NULL,
      contribution_margin_rate numeric(10,2) NOT NULL DEFAULT '0.00',
      input_hash text NOT NULL DEFAULT 'h1',
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.freight_orders (
      id text PRIMARY KEY,
      carrier_party_id text NOT NULL,
      reference text NOT NULL,
      amount numeric(18,2) NOT NULL,
      currency text NOT NULL DEFAULT 'CNY',
      borne_by text NOT NULL DEFAULT 'company',
      expected_payment_date date,
      allocation_basis text NOT NULL DEFAULT 'received_tonnage',
      pacta_vehicle_group_id text,
      pacta_vehicle_group_code text,
      gross_vehicle_amount numeric(18,2),
      external_shared_tonnage numeric(18,3),
      external_shared_amount numeric(18,2),
      external_tonnage_note text,
      deleted_at timestamptz,
      deleted_reason text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.freight_allocations (
      id text PRIMARY KEY,
      freight_order_id text NOT NULL REFERENCES public.freight_orders(id),
      execution_id text NOT NULL REFERENCES public.executions(id),
      amount numeric(18,2) NOT NULL,
      basis text NOT NULL DEFAULT 'received_tonnage',
      weight_value numeric(18,4)
    );
    CREATE TABLE public.other_cost_items (
      id text PRIMARY KEY,
      deal_id text,
      contract_id text,
      contract_link_id text,
      cost_type text NOT NULL,
      label text NOT NULL,
      currency text NOT NULL DEFAULT 'CNY',
      period_start date,
      period_end date,
      expected_payment_date date,
      notes text NOT NULL DEFAULT '',
      created_by_auth_user_id text NOT NULL DEFAULT 'u1',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.other_cost_entries (
      id text PRIMARY KEY,
      cost_item_id text NOT NULL REFERENCES public.other_cost_items(id),
      entry_type text NOT NULL,
      amount numeric(18,2) NOT NULL,
      occurred_on date NOT NULL,
      evidence_document_id text,
      notes text NOT NULL DEFAULT '',
      created_by_auth_user_id text NOT NULL DEFAULT 'u1',
      idempotency_key text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.verified_profit_declarations (
      id text PRIMARY KEY,
      deal_id text NOT NULL,
      month date NOT NULL,
      currency text NOT NULL
    );
    CREATE TABLE public.ar_ap_statements (
      id text PRIMARY KEY,
      code text NOT NULL,
      direction text NOT NULL,
      own_entity_id text NOT NULL,
      party_id text NOT NULL,
      currency text NOT NULL,
      period_start date NOT NULL,
      period_end date NOT NULL,
      status text NOT NULL DEFAULT 'draft'
    );
    CREATE TABLE public.ar_ap_statement_lines (
      id text PRIMARY KEY,
      statement_id text NOT NULL REFERENCES public.ar_ap_statements(id),
      revision_number integer NOT NULL DEFAULT 0,
      is_active_head boolean NOT NULL DEFAULT true,
      source_type text NOT NULL,
      source_id text NOT NULL,
      confirmed_line_amount numeric(18,2) NOT NULL DEFAULT '0.00'
    );
    CREATE TABLE public.ar_ap_invoices (
      id text PRIMARY KEY,
      code text NOT NULL,
      currency text NOT NULL DEFAULT 'CNY',
      status text NOT NULL DEFAULT 'posted'
    );
    CREATE TABLE public.ar_ap_invoice_allocations (
      id text PRIMARY KEY,
      invoice_id text NOT NULL REFERENCES public.ar_ap_invoices(id),
      statement_id text,
      legal_contract_id text,
      source_type text,
      source_id text,
      allocated_amount numeric(18,2) NOT NULL DEFAULT '0.00',
      is_active boolean NOT NULL DEFAULT true
    );
    CREATE TABLE public.ar_ap_payments (
      id text PRIMARY KEY,
      code text NOT NULL,
      currency text NOT NULL DEFAULT 'CNY',
      prelinked_contract_id text,
      status text NOT NULL DEFAULT 'posted'
    );
    CREATE TABLE public.ar_ap_payment_allocations (
      id text PRIMARY KEY,
      payment_id text NOT NULL REFERENCES public.ar_ap_payments(id),
      target_kind text NOT NULL DEFAULT 'source_direct',
      invoice_id text,
      statement_id text,
      source_type text,
      source_id text,
      transferred_to_allocation_id text,
      allocated_amount numeric(18,2) NOT NULL DEFAULT '0.00',
      is_active boolean NOT NULL DEFAULT true
    );
  `)

  await ensureUnifiedBusinessCostSchema(pool)
  // Also add canonical_source_key as migration 0046 does
  await pool.query(`ALTER TABLE public.ar_ap_statement_lines ADD COLUMN IF NOT EXISTS canonical_source_key text`)
  return pool
}

describe('Unified Business Costs — Core DB Hard Constraints (#4 & #5) and Migration 0046', () => {
  it('verifies 0046_unified_business_costs.sql contains all required incremental tables, indexes, and canonical lock constraints', () => {
    const sql = readFileSync(MIGRATION_0046_PATH, 'utf8')
    expect(sql).toContain('CREATE SEQUENCE IF NOT EXISTS "public"."pacta_seq_bc"')
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "other_cost_order_allocations"')
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "other_cost_allocation_ledger"')
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "other_cost_contracts"')
    expect(sql).toContain('canonical_source_key')
    expect(sql).toContain('uq_ar_ap_statement_active_canonical_source')
    expect(sql).toContain("'other_cost_item'")
  })

  it('throws explicitly on missing tonnage instead of silently defaulting to 0', () => {
    expect(() =>
      computeBusinessCostOrderAllocations({
        grossAmount: '1000.00',
        allocationBasis: 'auto_tonnage',
        rows: [
          {
            key: 'line:1',
            dispatchBatchId: 'b1',
            fulfillmentLineId: 'fl1',
            legacyExecutionId: 'e1',
            orderedQtyTon: null,
            pickupQtyTon: null,
            receivedQtyTon: null,
            receiptStatus: 'pending_receipt',
          },
        ],
      }),
    ).toThrow(/缺少可用吨位/)
  })

  it('[Hard Constraint #4] verifies item-by-item migration conservation, flags approved corrections separately, detects currency/offset tampering, and blocks unsafe rollback after new writes', async () => {
    const pool = await createCoreTestPool()

    await pool.query(`INSERT INTO public.own_entities VALUES ('oe-1', '我方主体A')`)
    await pool.query(`INSERT INTO public.parties VALUES ('carrier-1', '顺丰冷链')`)
    await pool.query(`INSERT INTO public.trade_deals VALUES ('deal-1', 'D-01', '归组一', 'u1', 'CNY', 'active')`)
    await pool.query(`
      INSERT INTO public.legal_contracts (id, folio_contract_id, deal_id, direction, contract_number, currency, own_entity_id, owner_auth_user_id)
      VALUES ('lc-cny', 'fc-cny', 'deal-1', 'sale', 'SC-CNY', 'CNY', 'oe-1', 'u1'),
             ('lc-usd', 'fc-usd', 'deal-1', 'sale', 'SC-USD', 'USD', 'oe-1', 'u1')
    `)
    await pool.query(`
      INSERT INTO public.executions (id, deal_id, sale_contract_id, execution_date, quantity)
      VALUES ('exec-1', 'deal-1', 'lc-cny', '2026-04-10', '10.000'),
             ('exec-2', 'deal-1', 'lc-cny', '2026-04-11', '10.000'),
             ('exec-usd', 'deal-1', 'lc-usd', '2026-04-12', '5.000')
    `)
    // Snapshot for exec-1 reflects 300 freight; exec-2 deliberately has stale 0.00 (Pacta unrefreshed snapshot -> approved correction!);
    // exec-usd is USD execution with a CNY freight order (approved foreign-currency isolation!)
    await pool.query(`
      INSERT INTO public.profit_snapshots (id, execution_id, revision, quantity, revenue_amount, purchase_cost_amount, freight_cost_amount, allocated_direct_cost_amount, contribution_margin_amount)
      VALUES ('ps-1', 'exec-1', 1, '10.000', '1000.00', '600.00', '300.00', '0.00', '100.00'),
             ('ps-2', 'exec-2', 1, '10.000', '1000.00', '600.00', '0.00', '0.00', '400.00'),
             ('ps-usd', 'exec-usd', 1, '5.000', '500.00', '300.00', '100.00', '0.00', '100.00')
    `)
    await pool.query(`
      INSERT INTO public.freight_orders (id, carrier_party_id, reference, amount, currency, borne_by, expected_payment_date, deleted_at)
      VALUES ('fo-1', 'carrier-1', 'FRT-001', '500.00', 'CNY', 'company', '2026-04-30', NULL),
             ('fo-cust', 'carrier-1', 'FRT-CUST', '200.00', 'CNY', 'customer', NULL, NULL),
             ('fo-usd-cny', 'carrier-1', 'FRT-FX', '100.00', 'CNY', 'company', '2026-04-30', NULL),
             ('fo-del', 'carrier-1', 'FRT-DEL', '80.00', 'CNY', 'company', NULL, now())
    `)
    await pool.query(`
      INSERT INTO public.freight_allocations (id, freight_order_id, execution_id, amount, basis, weight_value)
      VALUES ('fa-1', 'fo-1', 'exec-1', '300.00', 'received_tonnage', '10.0000'),
             ('fa-2', 'fo-1', 'exec-2', '200.00', 'received_tonnage', '10.0000'),
             ('fa-fx', 'fo-usd-cny', 'exec-usd', '100.00', 'received_tonnage', '5.0000')
    `)
    // Legacy AR/AP statement + invoice + payment attached to fo-1
    await pool.query(`
      INSERT INTO public.ar_ap_statements VALUES ('st-1', 'AP-01', 'payable', 'oe-1', 'carrier-1', 'CNY', '2026-04-01', '2026-04-30', 'confirmed');
      INSERT INTO public.ar_ap_statement_lines (id, statement_id, revision_number, is_active_head, source_type, source_id, confirmed_line_amount)
      VALUES ('sl-1', 'st-1', 0, true, 'freight_order', 'fo-1', '500.00');
      INSERT INTO public.ar_ap_invoices VALUES ('inv-1', 'INV-01', 'CNY', 'posted');
      INSERT INTO public.ar_ap_invoice_allocations (id, invoice_id, statement_id, source_type, source_id, allocated_amount, is_active)
      VALUES ('ia-1', 'inv-1', 'st-1', 'freight_order', 'fo-1', '500.00', true);
      INSERT INTO public.ar_ap_payments VALUES ('pay-1', 'PAY-01', 'CNY', NULL, 'posted');
      INSERT INTO public.ar_ap_payment_allocations (id, payment_id, target_kind, invoice_id, source_type, source_id, allocated_amount, is_active)
      VALUES ('pa-1', 'pay-1', 'source_direct', NULL, 'freight_order', 'fo-1', '200.00', true);
    `)

    // 1. Capture pre-migration baseline
    const baseline = await capturePreMigrationBaseline(pool)
    expect(baseline.freightOrders).toHaveLength(4)

    // 2. Migrate twice to verify strict idempotency
    const mig1 = await migrateLegacyFreightToBusinessCosts(pool, { actorAuthUserId: 'sys-mig' })
    expect(mig1.migratedFreightOrders).toBe(4)
    const mig2 = await migrateLegacyFreightToBusinessCosts(pool, { actorAuthUserId: 'sys-mig' })
    expect(mig2.migratedFreightOrders).toBe(0)
    expect(mig2.skippedAlreadyMigratedFreightOrders).toBe(4)

    // 3. Verify item-by-item conservation & approved corrections
    const report = await verifyBusinessCostMigrationConservation(pool, baseline)
    expect(report.passed).toBe(true)
    expect(report.freightItemMismatches).toEqual([])
    expect(report.freightAllocationMismatches).toEqual([])
    expect(report.arApLedgerMismatches).toEqual([])
    expect(report.unexpectedSnapshotDiffs).toEqual([])
    expect(report.approvedSnapshotCorrections.some((c) => c.reason === 'pacta_missed_snapshot_refresh')).toBe(true)
    expect(report.approvedSnapshotCorrections.some((c) => c.reason === 'cross_currency_freight_isolation')).toBe(true)

    // 4. Tampering detection: cross-currency corruption & +/- offsetting allocation tamper MUST be caught
    await pool.query(`UPDATE public.other_cost_items SET currency = 'USD' WHERE legacy_freight_order_id = 'fo-1'`)
    const tamperedCurrency = await verifyBusinessCostMigrationConservation(pool, baseline)
    expect(tamperedCurrency.passed).toBe(false)
    expect(tamperedCurrency.freightItemMismatches.length).toBeGreaterThan(0)
    await pool.query(`UPDATE public.other_cost_items SET currency = 'CNY' WHERE legacy_freight_order_id = 'fo-1'`)

    // Offset +10 on exec-1 and -10 on exec-2 (total still 500, but per-execution fails conservation!)
    await pool.query(`
      UPDATE public.other_cost_order_allocations
      SET allocated_amount = CASE WHEN legacy_execution_id = 'exec-1' THEN '310.00' ELSE '190.00' END
      WHERE cost_item_id = (SELECT id FROM public.other_cost_items WHERE legacy_freight_order_id = 'fo-1')
    `)
    const tamperedAlloc = await verifyBusinessCostMigrationConservation(pool, baseline)
    expect(tamperedAlloc.passed).toBe(false)
    expect(tamperedAlloc.freightAllocationMismatches.length).toBe(2)

    // Restore allocations and test quiescent-window rollback
    await pool.query(`
      UPDATE public.other_cost_order_allocations
      SET allocated_amount = CASE WHEN legacy_execution_id = 'exec-1' THEN '300.00' ELSE '200.00' END
      WHERE cost_item_id = (SELECT id FROM public.other_cost_items WHERE legacy_freight_order_id = 'fo-1')
    `)
    const rollbackOk = await rollbackMigratedFreightInQuiescentWindow(pool, {
      migrationCutoffAt: mig1.migrationCutoffAt,
    })
    expect(rollbackOk.rolledBack).toBe(true)
    expect(rollbackOk.blocked).toBe(false)
    expect(rollbackOk.deletedMigratedCostItems).toBe(4)

    // Re-migrate, then simulate a NEW business write after resuming traffic -> rollback MUST refuse & preserve incrementals!
    const mig3 = await migrateLegacyFreightToBusinessCosts(pool, { actorAuthUserId: 'sys-mig' })
    expect(mig3.migratedFreightOrders).toBe(4)
    const migratedFo1Id = (
      await pool.query<{ id: string }>(`SELECT id FROM public.other_cost_items WHERE legacy_freight_order_id = 'fo-1'`)
    ).rows[0]!.id
    await pool.query(
      `INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount, occurred_on, idempotency_key, created_at)
       VALUES ('post-cutover-entry-1', $1, 'actual', '20.00', '2026-05-01', 'post-cutover-1', now() + interval '5 seconds')`,
      [migratedFo1Id],
    )
    const rollbackBlocked = await rollbackMigratedFreightInQuiescentWindow(pool, {
      migrationCutoffAt: mig3.migrationCutoffAt,
    })
    expect(rollbackBlocked.rolledBack).toBe(false)
    expect(rollbackBlocked.blocked).toBe(true)
    expect(rollbackBlocked.incrementalRecords.some((r) => r.recordId === 'post-cutover-entry-1')).toBe(true)
    const remainingMigrated = await pool.query(`SELECT count(*) AS cnt FROM public.other_cost_items WHERE legacy_freight_order_id IS NOT NULL`)
    expect(Number(remainingMigrated.rows[0].cnt)).toBe(4)
  })

  it('[Hard Constraint #5] protects contracts from soft-delete, manual purge, and expired purge across direct contract_id, other_cost_contracts, and both ends of contract_link_id', async () => {
    const pool = await createCoreTestPool()

    await pool.query(`
      INSERT INTO folio.contracts (id, code, title, status, deleted_at)
      VALUES ('fc-direct', 'HT-DIR', '直挂合同', 'active', NULL),
             ('fc-map', 'HT-MAP', '映射表合同', 'deleted', now() - interval '40 days'),
             ('fc-buy', 'HT-BUY', '背靠背采合同', 'active', NULL),
             ('fc-sell', 'HT-SELL', '背靠背销合同', 'active', NULL),
             ('fc-clean', 'HT-CLEAN', '可清理合同', 'deleted', now() - interval '40 days');
      INSERT INTO public.legal_contracts (id, folio_contract_id, contract_number, currency)
      VALUES ('lc-direct', 'fc-direct', 'HT-DIR', 'CNY'),
             ('lc-map', 'fc-map', 'HT-MAP', 'CNY'),
             ('lc-buy', 'fc-buy', 'HT-BUY', 'CNY'),
             ('lc-sell', 'fc-sell', 'HT-SELL', 'CNY'),
             ('lc-clean', 'fc-clean', 'HT-CLEAN', 'CNY');
      INSERT INTO public.contract_links (id, purchase_contract_id, sale_contract_id)
      VALUES ('cl-1', 'lc-buy', 'lc-sell');
    `)

    // 1. Direct contract_id cost with active entry
    await pool.query(`
      INSERT INTO public.other_cost_items (id, code, contract_id, cost_type, label, currency, allocation_scope, borne_by)
      VALUES ('ci-direct', 'BC-1', 'lc-direct', 'warehousing', '直挂仓储费', 'CNY', 'contract_only', 'company');
      INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount, occurred_on, idempotency_key)
      VALUES ('ce-direct', 'ci-direct', 'estimate', '500.00', '2026-04-01', 'k1');
    `)
    // 2. Mapping table other_cost_contracts with active entry (even on an already-expired deleted contract!)
    await pool.query(`
      INSERT INTO public.other_cost_items (id, code, cost_type, label, currency, allocation_scope, borne_by)
      VALUES ('ci-map', 'BC-2', 'customs', '多合同报关费', 'CNY', 'contract_only', 'company');
      INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount, occurred_on, idempotency_key)
      VALUES ('ce-map', 'ci-map', 'actual', '800.00', '2026-04-02', 'k2');
      INSERT INTO public.other_cost_contracts (cost_item_id, legal_contract_id, folio_contract_id, source_role)
      VALUES ('ci-map', 'lc-map', 'fc-map', 'explicit_contract');
    `)
    // 3. Legacy contract_link_id (must protect BOTH purchase and sale contract ends!)
    await pool.query(`
      INSERT INTO public.other_cost_items (id, code, contract_link_id, cost_type, label, currency, allocation_scope, borne_by)
      VALUES ('ci-link', 'BC-3', 'cl-1', 'handling', '背靠背装卸费', 'CNY', 'contract_only', 'company');
      INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount, occurred_on, idempotency_key)
      VALUES ('ce-link', 'ci-link', 'estimate', '300.00', '2026-04-03', 'k3');
    `)
    // 4. Isolated soft-deleted zero-finance draft on fc-clean -> allowed to purge!
    await pool.query(`
      INSERT INTO public.other_cost_items (id, code, contract_id, cost_type, label, currency, allocation_scope, borne_by, deleted_at, deleted_reason)
      VALUES ('ci-draft-del', 'BC-4', 'lc-clean', 'other', '废弃草稿', 'CNY', 'contract_only', 'company', now(), 'user_deleted');
    `)

    // Soft-delete direct contract -> blocked
    const delDirect = await softDeleteFolioContract(pool, { id: 'fc-direct', actorAuthUserId: 'u1' })
    expect(delDirect.outcome).toBe('blocked')
    if (delDirect.outcome === 'blocked') {
      expect(delDirect.blockers.some((b) => b.category === 'other_costs')).toBe(true)
    }

    // Soft-delete BOTH ends of contract_link_id -> BOTH blocked
    const delBuy = await softDeleteFolioContract(pool, { id: 'fc-buy', actorAuthUserId: 'u1' })
    const delSell = await softDeleteFolioContract(pool, { id: 'fc-sell', actorAuthUserId: 'u1' })
    expect(delBuy.outcome).toBe('blocked')
    expect(delSell.outcome).toBe('blocked')

    // Manual purge & expired auto-purge on fc-map -> blocked! Cost row MUST remain intact
    const manualPurgeMap = await purgeDeletedContractById(pool, 'fc-map', { bypassRetentionWindow: true })
    expect(manualPurgeMap.outcome).toBe('blocked')
    const expiredRun = await purgeExpiredDeletedContracts(pool)
    expect(expiredRun.skippedBlocked).toBeGreaterThanOrEqual(1)
    expect(expiredRun.purged).toBe(1) // only fc-clean purged

    const ciMapStillExists = await pool.query(`SELECT id FROM public.other_cost_items WHERE id = 'ci-map'`)
    expect(ciMapStillExists.rowCount).toBe(1)

    // Also verify soft-deleted cost item that STILL has AR/AP invoice evidence blocks contract deletion
    await pool.query(`
      UPDATE public.other_cost_items SET deleted_at = now(), deleted_reason = 'user_deleted' WHERE id = 'ci-direct';
      INSERT INTO public.ar_ap_invoices VALUES ('inv-cost-1', 'INV-C1', 'CNY', 'posted');
      INSERT INTO public.ar_ap_invoice_allocations (id, invoice_id, source_type, source_id, allocated_amount, is_active)
      VALUES ('ia-cost-1', 'inv-cost-1', 'other_cost_item', 'ci-direct', '500.00', true);
    `)
    const inspectWithFinance = await inspectFolioContractReferences(pool, 'fc-direct')
    expect(inspectWithFinance.deletable).toBe(false)
    expect(inspectWithFinance.blockers.some((b) => b.category === 'other_costs')).toBe(true)
  })

  it('[Hard Constraint #5] protects orders on soft-delete, manual purge, and expired purge against cross-batch shared costs, legacy finance aliases, and locked accounting periods', async () => {
    const pool = await createCoreTestPool()

    await pool.query(`
      INSERT INTO public.trade_deals VALUES ('deal-lock', 'D-LOCK', '关账归组', 'u1', 'CNY', 'active');
      INSERT INTO public.legal_contracts (id, folio_contract_id, deal_id, contract_number, currency)
      VALUES ('lc-lock', 'fc-lock', 'deal-lock', 'SC-LOCK', 'CNY');

      INSERT INTO pacta.dispatch_batches (id, code, customer_group_id)
      VALUES ('b-share-1', 'PD-S1', 'g1'),
             ('b-share-2', 'PD-S2', 'g1'),
             ('b-fin', 'PD-FIN', 'g1'),
             ('b-closed', 'PD-CLS', 'g1'),
             ('b-solo', 'PD-SOLO', 'g1');

      INSERT INTO pacta.fulfillment_lines (id, dispatch_batch_id, ordered_qty_ton)
      VALUES ('fl-s1', 'b-share-1', '10'),
             ('fl-s2', 'b-share-2', '10'),
             ('fl-fin', 'b-fin', '10'),
             ('fl-closed', 'b-closed', '10'),
             ('fl-solo', 'b-solo', '10');

      INSERT INTO public.executions (id, deal_id, sale_contract_id, pacta_fulfillment_line_id, execution_date, quantity)
      VALUES ('ex-closed', 'deal-lock', 'lc-lock', 'fl-closed', '2026-04-15', '10.000'),
             ('ex-solo', 'deal-lock', 'lc-lock', 'fl-solo', '2026-05-15', '10.000');

      INSERT INTO public.verified_profit_declarations (id, deal_id, month, currency)
      VALUES ('vpd-apr', 'deal-lock', '2026-04-01', 'CNY');
    `)

    // A. Cross-batch shared cost spanning b-share-1 and b-share-2
    await pool.query(`
      INSERT INTO public.other_cost_items (id, code, cost_type, label, currency, allocation_scope, borne_by)
      VALUES ('ci-shared', 'BC-S', 'freight', '拼车运费', 'CNY', 'order_allocated', 'company');
      INSERT INTO public.other_cost_order_allocations (id, cost_item_id, dispatch_batch_id, fulfillment_line_id, weight_ton, weight_source, allocated_amount)
      VALUES ('oca-s1', 'ci-shared', 'b-share-1', 'fl-s1', '10', 'ordered_tonnage', '500.00'),
             ('oca-s2', 'ci-shared', 'b-share-2', 'fl-s2', '10', 'ordered_tonnage', '500.00');
    `)

    // B. Single-batch cost with legacy_freight_order_id that has an active AR/AP payment
    await pool.query(`
      INSERT INTO public.other_cost_items (id, code, cost_type, label, currency, allocation_scope, borne_by, legacy_freight_order_id)
      VALUES ('ci-fin', 'BC-F', 'freight', '已付运费', 'CNY', 'order_allocated', 'company', 'fo-legacy-paid');
      INSERT INTO public.other_cost_order_allocations (id, cost_item_id, dispatch_batch_id, fulfillment_line_id, weight_ton, weight_source, allocated_amount)
      VALUES ('oca-fin', 'ci-fin', 'b-fin', 'fl-fin', '10', 'ordered_tonnage', '400.00');
      INSERT INTO public.ar_ap_payments VALUES ('pay-leg', 'PAY-L', 'CNY', NULL, 'posted');
      INSERT INTO public.ar_ap_payment_allocations (id, payment_id, target_kind, source_type, source_id, allocated_amount, is_active)
      VALUES ('pa-leg', 'pay-leg', 'source_direct', 'freight_order', 'fo-legacy-paid', '400.00', true);
    `)

    // C. Single-batch exclusive unlocked cost on b-solo (in open month 2026-05)
    await pool.query(`
      INSERT INTO public.other_cost_items (id, code, cost_type, label, currency, allocation_scope, borne_by)
      VALUES ('ci-solo', 'BC-SOLO', 'freight', '单批次运费', 'CNY', 'order_allocated', 'company');
      INSERT INTO public.other_cost_order_allocations (id, cost_item_id, dispatch_batch_id, fulfillment_line_id, legacy_execution_id, weight_ton, weight_source, allocated_amount)
      VALUES ('oca-solo', 'ci-solo', 'b-solo', 'fl-solo', 'ex-solo', '10', 'ordered_tonnage', '200.00');
    `)

    // 1. Cross-batch shared cost -> blocked
    const delShared = await softDeletePactaDispatchBatch(pool, { id: 'b-share-1', actorAuthUserId: 'u1' })
    expect(delShared.outcome).toBe('blocked')
    if (delShared.outcome === 'blocked') expect(delShared.reason).toContain('跨单共享')

    // 2. Legacy freight finance alias -> blocked
    const delFin = await softDeletePactaDispatchBatch(pool, { id: 'b-fin', actorAuthUserId: 'u1' })
    expect(delFin.outcome).toBe('blocked')

    // 3. Execution in locked verified profit month -> blocked
    const delClosed = await softDeletePactaDispatchBatch(pool, { id: 'b-closed', actorAuthUserId: 'u1' })
    expect(delClosed.outcome).toBe('blocked')
    if (delClosed.outcome === 'blocked') expect(delClosed.reason).toContain('已关账期或已核实利润月份')

    // Even if b-fin were somehow already expired in recycle bin, physical purge MUST re-check and block!
    await pool.query(`UPDATE pacta.dispatch_batches SET deleted_at = now() - interval '40 days' WHERE id = 'b-fin'`)
    const purgeFin = await purgeDeletedDispatchBatchById(pool, 'b-fin', { bypassRetentionWindow: true })
    expect(purgeFin.outcome).toBe('blocked')
    const expiredPurge = await purgeExpiredPactaDispatchBatches(pool)
    expect(expiredPurge.purged).toBe(0)
    expect((await inspectDispatchBatchFinanceLock(pool, 'b-fin')).locked).toBe(true)

    // 4. Solo unlocked batch -> soft-deletes & restores its exclusive business cost cleanly, then purges cleanly
    const delSolo = await softDeletePactaDispatchBatch(pool, { id: 'b-solo', actorAuthUserId: 'u1' })
    expect(delSolo.outcome).toBe('deleted')
    const soloDeletedRow = (await pool.query(`SELECT deleted_at, deleted_reason FROM public.other_cost_items WHERE id = 'ci-solo'`)).rows[0]
    expect(soloDeletedRow.deleted_reason).toBe('batch_recycle_bin')

    const restSolo = await restorePactaDispatchBatch(pool, { id: 'b-solo', actorAuthUserId: 'u1' })
    expect(restSolo.outcome).toBe('restored')
    const soloRestoredRow = (await pool.query(`SELECT deleted_at FROM public.other_cost_items WHERE id = 'ci-solo'`)).rows[0]
    expect(soloRestoredRow.deleted_at).toBeNull()

    await softDeletePactaDispatchBatch(pool, { id: 'b-solo', actorAuthUserId: 'u1' })
    const purgeSolo = await purgeDeletedDispatchBatchById(pool, 'b-solo', { bypassRetentionWindow: true })
    expect(purgeSolo.outcome).toBe('purged')
    const soloGone = await pool.query(`SELECT id FROM public.other_cost_items WHERE id = 'ci-solo'`)
    expect(soloGone.rowCount).toBe(0)
  })
})
