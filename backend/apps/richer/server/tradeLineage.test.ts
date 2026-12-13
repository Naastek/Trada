import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { DataType, newDb } from 'pg-mem'
import type { Pool } from 'pg'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
import { ensureArApSchema, ensureLineageIndexes } from './arApSchemaBootstrap.js'
import { createApp } from './createApp.js'
import { MemoryDocumentStorage } from './documentStorage.js'
import type { RicherActor } from './domain.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { PostgresProfileRepository } from './profileRepository.js'
import {
  queryRicherTradeLineage,
  queryRicherTradeLineageGroupPage,
  type LineageQueryable,
} from './tradeLineage.js'

const financeGlobal: RicherActor = {
  authUserId: 'fin-global',
  username: 'fin-global',
  displayName: '全局财务',
  role: 'finance',
  isPlatformAdmin: false,
}

const salesA: RicherActor = {
  authUserId: 'sales-a',
  username: 'sales-a',
  displayName: '业务员A',
  role: 'sales',
  isPlatformAdmin: false,
}

const managerOfA: RicherActor = {
  authUserId: 'mgr-a',
  username: 'mgr-a',
  displayName: '业务主管A',
  role: 'sales',
  isPlatformAdmin: false,
  subordinateAuthUserIds: ['sales-a'],
}

async function createLineageTestPool() {
  const db = newDb()
  db.public.registerFunction({
    name: 'hashtextextended',
    args: [DataType.text, DataType.integer],
    returns: DataType.bigint,
    implementation: () => 0,
  })
  db.public.registerFunction({
    name: 'pg_advisory_xact_lock',
    args: [DataType.bigint],
    returns: DataType.integer,
    implementation: () => 0,
  })
  const { Pool: MemPool } = db.adapters.createPg()
  const rawPool = new MemPool() as unknown as Pool

  await ensureCoreSchema(rawPool)

  await rawPool.query(`
    CREATE TABLE richer_profiles (
      id text PRIMARY KEY, auth_user_id text NOT NULL UNIQUE, display_name text NOT NULL,
      role text NOT NULL, status text NOT NULL DEFAULT 'active',
      permission_overrides jsonb NOT NULL DEFAULT '{"allow":[],"deny":[]}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE own_entities (id text PRIMARY KEY, name text NOT NULL, tax_id text, status text NOT NULL DEFAULT 'active');
    CREATE TABLE parties (id text PRIMARY KEY, name text NOT NULL, tax_id text, status text NOT NULL DEFAULT 'active');
    CREATE TABLE customer_titles (id text PRIMARY KEY, customer_party_id text NOT NULL, name text NOT NULL, tax_id text, status text NOT NULL DEFAULT 'active');
    CREATE TABLE products (id text PRIMARY KEY, code text NOT NULL, name text NOT NULL, status text NOT NULL DEFAULT 'active');
    CREATE TABLE documents (id text PRIMARY KEY, storage_key text NOT NULL, sha256 text NOT NULL, file_name text NOT NULL);
    CREATE TABLE trade_deals (
      id text PRIMARY KEY, code text NOT NULL, name text, trade_type text,
      owner_auth_user_id text NOT NULL, currency text, status text NOT NULL DEFAULT 'active',
      committed_quantity numeric(18,3), execution_start_date date, execution_end_date date
    );
    CREATE TABLE legal_contracts (
      id text PRIMARY KEY, deal_id text, direction text NOT NULL,
      document_nature text DEFAULT 'formal', contract_structure text DEFAULT 'complete',
      parent_contract_id text, addendum_mode text, quota_deduction_basis text DEFAULT 'auto_direction',
      own_entity_id text, party_id text, contract_number text NOT NULL, title text,
      folio_contract_id text, folio_code text,
      currency text, quantity numeric(18,3), quantity_unit text,
      pricing_mode text DEFAULT 'unit_price', unit_price numeric(18,6), total_amount numeric(18,2),
      tax_basis text, tax_rate numeric(5,2), status text NOT NULL DEFAULT 'effective',
      signed_date date, effective_date date, owner_auth_user_id text DEFAULT 'system'
    );
    CREATE TABLE legal_contract_revisions (
      id text PRIMARY KEY, contract_id text NOT NULL, revision_number integer NOT NULL DEFAULT 1,
      currency text, unit_price numeric(18,6), total_amount numeric(18,2),
      tax_basis text, tax_rate numeric(5,2)
    );
    CREATE TABLE contract_lines (
      id text PRIMARY KEY, contract_id text NOT NULL, product_id text NOT NULL,
      quantity numeric(18,3), quantity_unit text, pricing_mode text DEFAULT 'unit_price',
      unit_price numeric(18,6), total_amount numeric(18,2), tax_rate numeric(5,2), tax_basis text,
      valid_from date, valid_to date, sort_order integer NOT NULL DEFAULT 0
    );
    CREATE TABLE contract_links (
      id text PRIMARY KEY, deal_id text NOT NULL,
      purchase_contract_id text NOT NULL, sale_contract_id text NOT NULL,
      created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE executions (
      id text PRIMARY KEY, deal_id text, purchase_contract_id text, sale_contract_id text,
      purchase_contract_revision_id text, sale_contract_revision_id text,
      pacta_fulfillment_line_id text, pacta_vehicle_group_id text,
      pacta_batch_code text, pacta_vehicle_group_code text,
      purchase_fulfillment_role text DEFAULT 'direct_fulfillment',
      cost_source_mode text DEFAULT 'contract_tier',
      explicit_fx_rate numeric(18,6),
      frozen_purchase_unit_price numeric(18,6), frozen_sale_unit_price numeric(18,6),
      ordered_quantity numeric(18,3), pickup_quantity numeric(18,3), received_quantity numeric(18,3),
      quantity numeric(18,3) NOT NULL, quantity_unit text, unit_weight_kg numeric(18,4),
      settlement_qty_status text, execution_date date NOT NULL, reference text NOT NULL DEFAULT '',
      created_by_auth_user_id text NOT NULL
    );
    CREATE TABLE profit_snapshots (
      id text PRIMARY KEY, execution_id text NOT NULL, revision integer NOT NULL,
      policy_version text NOT NULL DEFAULT 'v1', tax_basis text NOT NULL DEFAULT 'tax_inclusive',
      quantity numeric(18,3) NOT NULL, revenue_amount numeric(18,2) NOT NULL,
      purchase_cost_amount numeric(18,2) NOT NULL, freight_cost_amount numeric(18,2) NOT NULL DEFAULT 0,
      allocated_direct_cost_amount numeric(18,2) NOT NULL DEFAULT 0,
      contribution_margin_amount numeric(18,2) NOT NULL,
      contribution_margin_rate numeric(12,2) NOT NULL, input_hash text NOT NULL DEFAULT 'h'
    );
    CREATE TABLE verified_profit_declarations (
      id text PRIMARY KEY, deal_id text NOT NULL, month date NOT NULL, currency text NOT NULL,
      revision integer NOT NULL, components jsonb NOT NULL DEFAULT '{}'::jsonb,
      reason text NOT NULL DEFAULT '', created_by_auth_user_id text NOT NULL,
      idempotency_key text NOT NULL, input_hash text NOT NULL
    );
    CREATE TABLE settlement_periods (
      id text PRIMARY KEY, deal_id text, legal_contract_id text, party_id text NOT NULL,
      direction text NOT NULL, period_start date NOT NULL, period_end date NOT NULL,
      status text NOT NULL DEFAULT 'open', current_revision integer NOT NULL DEFAULT 0
    );
    CREATE TABLE settlement_revisions (
      id text PRIMARY KEY, period_id text NOT NULL, revision_number integer NOT NULL,
      total_confirmed_amount numeric(18,2) NOT NULL, confirmed_by_auth_user_id text NOT NULL,
      idempotency_key text NOT NULL
    );
    CREATE TABLE settlement_lines (
      id text PRIMARY KEY, revision_id text NOT NULL, execution_id text NOT NULL,
      estimated_amount numeric(18,2) NOT NULL, confirmed_amount numeric(18,2) NOT NULL,
      adjustment_amount numeric(18,2) NOT NULL DEFAULT 0
    );
    CREATE TABLE payment_reminder_settlements (
      reminder_key text PRIMARY KEY, direction text NOT NULL,
      settled_at timestamptz NOT NULL DEFAULT now(), settled_by_auth_user_id text NOT NULL, note text NOT NULL DEFAULT ''
    );
    CREATE TABLE contract_amount_items (
      id text PRIMARY KEY, contract_id text NOT NULL, execution_id text,
      amount_type text NOT NULL, financial_effect text NOT NULL,
      amount numeric(18,2) NOT NULL, currency text NOT NULL, occurred_on date NOT NULL,
      status text NOT NULL DEFAULT 'expected', reason text NOT NULL DEFAULT '',
      created_by_auth_user_id text NOT NULL
    );
    CREATE TABLE other_cost_items (
      id text PRIMARY KEY, code text, reference_no text NOT NULL DEFAULT '',
      legacy_freight_order_id text,
      deal_id text, contract_id text, contract_link_id text,
      cost_type text NOT NULL, label text NOT NULL, currency text NOT NULL,
      allocation_scope text NOT NULL DEFAULT 'contract_only',
      borne_by text NOT NULL DEFAULT 'company',
      own_entity_id text, payee_party_id text,
      gross_amount numeric(18,2), external_shared_tonnage numeric(12,3), external_shared_amount numeric(18,2),
      created_by_auth_user_id text NOT NULL, deleted_at timestamptz
    );
    CREATE TABLE other_cost_entries (
      id text PRIMARY KEY, cost_item_id text NOT NULL, entry_type text NOT NULL,
      amount numeric(18,2) NOT NULL, occurred_on date NOT NULL,
      source_statement_id text, reversal_of_entry_id text,
      created_by_auth_user_id text NOT NULL,
      idempotency_key text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    );
  `)

  await ensureArApSchema(rawPool)

  await rawPool.query(`
    INSERT INTO own_entities (id, name) VALUES ('own-1', '广荟食品');
    INSERT INTO parties (id, name) VALUES
      ('party-sup', '恒天然贸易'),
      ('party-cust-a', '华东烘焙'),
      ('party-cust-b', '华南餐饮'),
      ('party-carrier', '沪通冷链');
  `)

  return rawPool
}

function splitDrizzleStatements(sqlText: string): string[] {
  return sqlText
    .split('--> statement-breakpoint')
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0 && !chunk.split('\n').every((line) => !line.trim() || line.trim().startsWith('--')))
}

describe('0047_richer_lineage_indexes migration, rollback & bootstrap observability', () => {
  it('executes real 0047 up SQL, is idempotent, and cleanly rolls back via real 0047 down SQL without dropping pre-existing indexes', async () => {
    const pool = await createLineageTestPool()
    const upSql = readFileSync(
      fileURLToPath(new URL('../drizzle/0047_richer_lineage_indexes.sql', import.meta.url)),
      'utf8',
    )
    const downSql = readFileSync(
      fileURLToPath(new URL('../drizzle/0047_richer_lineage_indexes.down.sql', import.meta.url)),
      'utf8',
    )

    expect(downSql).not.toContain('idx_executions_pacta_line')
    expect(downSql).not.toContain('idx_executions_pacta_vehicle_group')
    expect(downSql).not.toContain('idx_contract_amount_items_execution')
    expect(downSql).toContain('idx_ar_ap_statement_lines_source')
    expect(downSql).toContain('idx_ar_ap_invoice_allocations_statement')
    expect(downSql).toContain('idx_ar_ap_invoices_original_invoice')
    expect(downSql).toContain('idx_ar_ap_payment_allocations_statement')

    for (const stmt of splitDrizzleStatements(upSql)) await pool.query(stmt)
    for (const stmt of splitDrizzleStatements(upSql)) await pool.query(stmt)
    for (const stmt of splitDrizzleStatements(downSql)) await pool.query(stmt)
    for (const stmt of splitDrizzleStatements(upSql)) await pool.query(stmt)
  })

  it('Issue 7: surfaces real index creation failures from ensureLineageIndexes instead of swallowing them', async () => {
    const consoleErr = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failingClient = {
      query: vi.fn().mockRejectedValue(new Error('permission denied for table ar_ap_statement_lines')),
    }
    await expect(ensureLineageIndexes(failingClient as never)).rejects.toThrow(/permission denied/)
    expect(consoleErr).toHaveBeenCalled()

    // Idempotent "already exists" error continues cleanly
    const idempotentClient = {
      query: vi.fn().mockRejectedValue(new Error('relation "idx_ar_ap_statement_lines_source" already exists')),
    }
    await expect(ensureLineageIndexes(idempotentClient as never)).resolves.toBeUndefined()
    consoleErr.mockRestore()
  })
})

describe('Richer bounded full-lineage aggregation (/api/lineage)', () => {
  async function seedRichMultiGroupScenario(pool: Pool) {
    await pool.query(`
      INSERT INTO trade_deals (id, code, name, trade_type, owner_auth_user_id, currency, status) VALUES
        ('deal-a', 'TD-0001', '华东安佳黄油案', '常规贸易', 'sales-a', 'CNY', 'active'),
        ('deal-b', 'TD-0002', '华南安佳黄油案', '常规贸易', 'sales-b', 'CNY', 'active');

      INSERT INTO legal_contracts (
        id, deal_id, direction, document_nature, contract_structure, parent_contract_id, addendum_mode,
        own_entity_id, party_id, contract_number, title, folio_code, currency, quantity, quantity_unit,
        unit_price, total_amount, tax_basis, tax_rate, status, effective_date, owner_auth_user_id
      ) VALUES
        ('c-buy-main', 'deal-a', 'purchase', 'formal', 'complete', NULL, NULL,
         'own-1', 'party-sup', 'BUY-1001', '安佳采购主合同', 'FC-1001', 'CNY', 100, '吨',
         40000, 4000000, 'tax_inclusive', 13, 'effective', '2026-04-01', 'sales-a'),
        ('c-sale-a', 'deal-a', 'sale', 'formal', 'complete', NULL, NULL,
         'own-1', 'party-cust-a', 'SALE-2001', '华东销售主合同', 'FC-2001', 'CNY', 60, '吨',
         48000, 2880000, 'tax_inclusive', 13, 'effective', '2026-04-02', 'sales-a'),
        ('c-sale-a-inc', 'deal-a', 'sale', 'addendum', 'complete', 'c-sale-a', 'incremental',
         'own-1', 'party-cust-a', 'SALE-2001-ADD1', '华东增量补充协议', 'FC-2003', 'CNY', 20, '吨',
         48000, 960000, 'tax_inclusive', 13, 'effective', '2026-04-05', 'sales-a'),
        ('c-sale-a-ovr', 'deal-a', 'sale', 'addendum', 'complete', 'c-sale-a', 'override',
         'own-1', 'party-cust-a', 'SALE-2001-OVR1', '华东调价修订协议', 'FC-2004', 'CNY', 60, '吨',
         50000, 3000000, 'tax_inclusive', 13, 'effective', '2026-04-10', 'sales-a'),
        ('c-sale-b', 'deal-b', 'sale', 'formal', 'complete', NULL, NULL,
         'own-1', 'party-cust-b', 'SALE-2002', '华南销售主合同', 'FC-2002', 'CNY', 30, '吨',
         49000, 1470000, 'tax_inclusive', 13, 'effective', '2026-04-02', 'sales-b');

      INSERT INTO contract_links (id, deal_id, purchase_contract_id, sale_contract_id, created_by_auth_user_id) VALUES
        ('cl-1', 'deal-a', 'c-buy-main', 'c-sale-a', 'sales-a'),
        ('cl-2', 'deal-b', 'c-buy-main', 'c-sale-b', 'sales-b');

      INSERT INTO executions (
        id, deal_id, purchase_contract_id, sale_contract_id, pacta_fulfillment_line_id, pacta_vehicle_group_id,
        pacta_batch_code, pacta_vehicle_group_code, frozen_purchase_unit_price, frozen_sale_unit_price,
        ordered_quantity, pickup_quantity, received_quantity, quantity, quantity_unit, settlement_qty_status, execution_date, reference, created_by_auth_user_id
      ) VALUES
        ('ex-a1', 'deal-a', 'c-buy-main', 'c-sale-a', 'fl-a1', 'vg-88', 'PD-000101', 'PV-000088',
         40000, 48000, 25, 24, 24, 24, '吨', 'actual_received', '2026-04-15', 'PD-000101', 'sales-a'),
        ('ex-b1', 'deal-b', 'c-buy-main', 'c-sale-b', 'fl-b1', 'vg-88', 'PD-000102', 'PV-000088',
         40000, 49000, 16, 16, 16, 16, '吨', 'actual_received', '2026-04-15', 'PD-000102', 'sales-b');

      INSERT INTO profit_snapshots (
        id, execution_id, revision, quantity, revenue_amount, purchase_cost_amount, freight_cost_amount,
        allocated_direct_cost_amount, contribution_margin_amount, contribution_margin_rate
      ) VALUES
        ('ps-a1', 'ex-a1', 1, 24.000, 1152000.00, 960000.00, 4800.00, 0.00, 187200.00, 16.25),
        ('ps-b1', 'ex-b1', 1, 16.000, 784000.00, 640000.00, 3200.00, 0.00, 140800.00, 17.96);

      INSERT INTO other_cost_items (
        id, code, deal_id, contract_id, cost_type, label, currency, allocation_scope, borne_by,
        own_entity_id, payee_party_id, gross_amount, external_shared_tonnage, external_shared_amount, created_by_auth_user_id
      ) VALUES
        ('bc-51', 'BC-000051', NULL, NULL, 'freight', '冷链整车拼车运费', 'CNY', 'order_allocated', 'company',
         'own-1', 'party-carrier', 10000.00, 10.000, 2000.00, 'sales-a'),
        ('bc-usd', 'BC-000052', 'deal-a', 'c-sale-a', 'inspection', '海外商检费(USD)', 'USD', 'contract_only', 'company',
         'own-1', 'party-carrier', 500.00, NULL, NULL, 'sales-a');

      INSERT INTO other_cost_entries (id, cost_item_id, entry_type, amount, occurred_on, created_by_auth_user_id, idempotency_key) VALUES
        ('oce-1', 'bc-51', 'estimate', 8000.00, '2026-04-15', 'sales-a', 'k1'),
        ('oce-2', 'bc-51', 'actual', 7500.00, '2026-05-12', 'fin-global', 'k2'),
        ('oce-3', 'bc-51', 'offset', 8000.00, '2026-05-12', 'fin-global', 'k3'),
        ('oce-usd', 'bc-usd', 'actual', 500.00, '2026-04-20', 'fin-global', 'k4');

      INSERT INTO other_cost_order_allocations (id, cost_item_id, fulfillment_line_id, legacy_execution_id, weight_ton, allocated_amount, effective_month) VALUES
        ('oca-1', 'bc-51', 'fl-a1', 'ex-a1', 24.0000, 4500.00, '2026-04'),
        ('oca-2', 'bc-51', 'fl-b1', 'ex-b1', 16.0000, 3000.00, '2026-04');

      INSERT INTO other_cost_allocation_ledger (
        id, cost_item_id, target_key, execution_id, deal_id, currency, effective_month, delta_amount, entry_kind, idempotency_key
      ) VALUES
        ('ocl-1', 'bc-51', 'exec:ex-a1', 'ex-a1', 'deal-a', 'CNY', '2026-05', -300.00, 'reconcile_delta', 'lk1');

      INSERT INTO ar_ap_statements (
        id, code, direction, own_entity_id, party_id, currency, period_start, period_end,
        status, current_revision, confirmed_gross_amount, invoiced_amount, settled_amount, created_by_auth_user_id
      ) VALUES
        ('st-9', 'RS-000009', 'receivable', 'own-1', 'party-cust-a', 'CNY', '2026-04-01', '2026-04-30',
         'confirmed', 1, 1936000.00, 1200000.00, 600000.00, 'fin-global'),
        ('st-cost', 'PS-000010', 'payable', 'own-1', 'party-carrier', 'CNY', '2026-04-01', '2026-04-30',
         'confirmed', 1, 7500.00, 0.00, 0.00, 'fin-global');

      INSERT INTO ar_ap_statement_lines (
        id, statement_id, revision_number, is_active_head, source_type, source_id, legal_contract_id, deal_id,
        system_estimated_amount, adjustment_amount, confirmed_line_amount
      ) VALUES
        ('stl-1', 'st-9', 1, true, 'execution_sale', 'ex-a1', 'c-sale-a', 'deal-a', 1152000.00, 0.00, 1152000.00),
        ('stl-2', 'st-9', 1, true, 'execution_sale', 'ex-b1', 'c-sale-b', 'deal-b', 784000.00, 0.00, 784000.00),
        ('stl-cost', 'st-cost', 1, true, 'other_cost_item', 'bc-51', NULL, NULL, 8000.00, -500.00, 7500.00);

      INSERT INTO ar_ap_invoices (
        id, code, direction, invoice_nature, original_invoice_id, invoice_kind, invoice_number, issue_date,
        own_entity_id, party_id, currency, tax_exclusive_amount, tax_amount, tax_rate, total_amount,
        allocated_amount, settled_amount, status, source_channel, idempotency_key, created_by_auth_user_id
      ) VALUES
        ('inv-blue', 'RI-000031', 'receivable', 'normal', NULL, 'vat_digital_special', '263100000001', '2026-04-28',
         'own-1', 'party-cust-a', 'CNY', 1061946.90, 138053.10, 13.00, 1200000.00,
         1200000.00, 600000.00, 'partially_settled', 'richer_direct', 'ik-blue', 'fin-global'),
        ('inv-red', 'RI-000032', 'receivable', 'red_credit', 'inv-blue', 'vat_digital_special', '263100000002', '2026-05-03',
         'own-1', 'party-cust-a', 'CNY', -88495.58, -11504.42, 13.00, -100000.00,
         -100000.00, 0.00, 'posted', 'richer_direct', 'ik-red', 'fin-global');

      INSERT INTO ar_ap_invoice_allocations (
        id, invoice_id, allocation_mode, statement_id, statement_line_id, source_type, source_id, legal_contract_id,
        allocated_amount, is_active, created_by_auth_user_id
      ) VALUES
        ('ia-1', 'inv-blue', 'statement_line', 'st-9', 'stl-1', 'execution_sale', 'ex-a1', 'c-sale-a', 800000.00, true, 'fin-global'),
        ('ia-2', 'inv-blue', 'statement_line', 'st-9', 'stl-2', 'execution_sale', 'ex-b1', 'c-sale-b', 400000.00, true, 'fin-global'),
        ('ia-red', 'inv-red', 'statement_line', 'st-9', 'stl-1', 'execution_sale', 'ex-a1', 'c-sale-a', -100000.00, true, 'fin-global');

      INSERT INTO ar_ap_payments (
        id, code, direction, payment_kind, payment_date, own_entity_id, party_id, currency,
        total_amount, allocated_amount, refunded_amount, status, idempotency_key, created_by_auth_user_id
      ) VALUES
        ('pay-15', 'RP-000015', 'receivable', 'regular', '2026-05-10', 'own-1', 'party-cust-a', 'CNY',
         600000.00, 600000.00, 0.00, 'allocated', 'pk-15', 'fin-global');

      INSERT INTO ar_ap_payment_allocations (
        id, payment_id, target_kind, entry_kind, invoice_id, statement_id, source_type, source_id,
        allocated_amount, effective_date, is_active, allocated_by_auth_user_id
      ) VALUES
        ('pa-1', 'pay-15', 'invoice', 'settlement', 'inv-blue', 'st-9', 'execution_sale', 'ex-a1',
         600000.00, '2026-05-10', true, 'fin-global');
    `)
  }

  it('builds complete M2M, addendum (incremental/override), cross-contract cost, red invoice reverse lookup, lock edges, and multi-currency separation for global finance actor', async () => {
    const pool = await createLineageTestPool()
    await seedRichMultiGroupScenario(pool)

    const graph = await queryRicherTradeLineage(pool, financeGlobal, {
      anchorType: 'execution',
      anchorId: 'ex-a1',
    })

    expect(graph.scopeMode).toBe('global')
    expect(graph.hasMaskedNodes).toBe(false)
    expect(graph.anchor.nodeId).toBe('execution:ex-a1')

    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]))
    expect(nodeById.has('deal:deal-a')).toBe(true)
    expect(nodeById.has('contract:c-buy-main')).toBe(true)
    expect(nodeById.has('contract:c-sale-a')).toBe(true)
    expect(nodeById.has('contract:c-sale-a-inc')).toBe(true)
    expect(nodeById.has('contract:c-sale-a-ovr')).toBe(true)
    expect(nodeById.has('business_cost:bc-51')).toBe(true)
    expect(nodeById.has('business_cost:bc-usd')).toBe(true)
    expect(nodeById.has('statement:st-9')).toBe(true)
    expect(nodeById.has('invoice:inv-blue')).toBe(true)
    expect(nodeById.has('invoice:inv-red')).toBe(true)
    expect(nodeById.has('payment:pay-15')).toBe(true)

    const ovrEdge = graph.edges.find(
      (e) => e.source === 'contract:c-sale-a' && e.target === 'contract:c-sale-a-ovr',
    )
    expect(ovrEdge?.style).toBe('dashdot')
    expect(ovrEdge?.relation).toBe('contract_override_addendum')

    const redEdge = graph.edges.find((e) => e.source === 'invoice:inv-red' && e.target === 'invoice:inv-blue')
    expect(redEdge?.relation).toBe('red_credit_offsets_invoice')
    expect(redEdge?.label).toContain('-100000.00')
    expect(nodeById.get('invoice:inv-red')?.statusTone).toBe('danger')

    const lockEdge = graph.edges.find((e) => e.style === 'lock' && e.source === 'statement:st-9' && e.target === 'execution:ex-a1')
    expect(lockEdge).toBeDefined()
    expect(nodeById.get('execution:ex-a1')?.locks.some((l) => l.code === 'statement_confirmed')).toBe(true)

    const bc51 = nodeById.get('business_cost:bc-51')!
    expect(bc51.amounts.find((a) => a.label === '有效净额')?.amount).toBe('7500.00')
    expect(bc51.locks.some((l) => l.code === 'cost_reconciled')).toBe(true)

    expect(graph.summary.isMultiCurrency).toBe(true)
    expect(graph.summary.currencies).toEqual(['CNY', 'USD'])
    expect(graph.summary.businessCostByCurrency.find((b) => b.currency === 'USD')?.amount).toBe('500.00')
    expect(graph.summary.profitLayers.estimated.layer).toBe('estimated')
    expect(graph.summary.profitLayers.fulfillment.layer).toBe('fulfillment')
    expect(graph.summary.profitLayers.verified.layer).toBe('verified')
  })

  it('Issue 1: enforces opaque masked IDs, partial masking across nodes, edges (statement/red-credit/invoice/payment), shared contract waterline, and blocks IDOR anchor access', async () => {
    const pool = await createLineageTestPool()
    await seedRichMultiGroupScenario(pool)

    // 1. Direct IDOR probe on Deal B by sales-a must 404 (both routes)
    await expect(
      queryRicherTradeLineage(pool, salesA, { anchorType: 'deal', anchorId: 'deal-b' }),
    ).rejects.toThrow(/不存在或无权查看/)
    await expect(
      queryRicherTradeLineageGroupPage(pool, salesA, {
        anchorType: 'deal',
        anchorId: 'deal-b',
        groupKey: 'execution:all',
      }),
    ).rejects.toThrow(/不存在或无权查看/)

    // 2. Starting from sales-a's own execution ex-a1
    const graphA = await queryRicherTradeLineage(pool, salesA, {
      anchorType: 'execution',
      anchorId: 'ex-a1',
    })
    expect(graphA.scopeMode).toBe('reporting_tree')
    expect(graphA.hasMaskedNodes).toBe(true)

    // ZERO raw primary keys of cross-group entities anywhere in serialized graph (nodes OR edges)!
    const rawJson = JSON.stringify(graphA)
    expect(rawJson).not.toContain('deal-b')
    expect(rawJson).not.toContain('c-sale-b')
    expect(rawJson).not.toContain('ex-b1')
    expect(rawJson).not.toContain('784000')
    expect(rawJson).not.toContain('140800')
    expect(rawJson).not.toContain('华南餐饮')
    expect(rawJson).not.toContain('SALE-2002')
    expect(rawJson).not.toContain('1936000')
    expect(rawJson).not.toContain('1200000')
    expect(rawJson).not.toContain('400000.00')
    expect(rawJson).not.toContain('"7500.00"')
    expect(rawJson).not.toContain('7500.00 CNY')

    const maskedNodes = graphA.nodes.filter((n) => n.masked)
    expect(maskedNodes.length).toBeGreaterThanOrEqual(3)
    for (const mn of maskedNodes) {
      expect(mn.id.startsWith(`masked:${mn.kind}:`)).toBe(true)
      expect(mn.entityId).toBeNull()
      expect(mn.code).toBe('已脱敏关联单')
      expect(mn.amounts).toEqual([])
    }

    const nodeById = new Map(graphA.nodes.map((n) => [n.id, n]))

    // Shared purchase contract c-buy-main MUST be partiallyMasked and only show sales-a's 24t (NOT 24+16=40t!)
    const buyMain = nodeById.get('contract:c-buy-main')!
    expect(buyMain.partiallyMasked).toBe(true)
    expect(buyMain.waterline?.filled).toBe('24')
    expect(buyMain.waterline?.remaining).toBeNull()
    expect(buyMain.waterline?.percent).toBeNull()

    // Shared vehicle freight bc-51 MUST hide gross 7500 and only show sales-a's 4500
    const bc51 = nodeById.get('business_cost:bc-51')!
    expect(bc51.partiallyMasked).toBe(true)
    expect(bc51.amounts.find((a) => a.label === '本权限范围分摊额')?.amount).toBe('4500.00')
    expect(bc51.amounts.find((a) => a.label === '整单有效净额')?.amount).toBeNull()

    // Statement line edge from partiallyMasked bc-51 -> st-cost MUST mask the 7500 confirmed line amount!
    const costStmtEdge = graphA.edges.find(
      (e) => e.source === 'business_cost:bc-51' && e.target === 'statement:st-cost',
    )
    expect(costStmtEdge).toBeDefined()
    expect(costStmtEdge!.masked).toBe(true)
    expect(costStmtEdge!.label).toBe('跨权限入账')
    // st-cost only has a partiallyMasked cost line -> cannot independently attribute a line amount -> null (not 0.00!)
    const stCost = nodeById.get('statement:st-cost')!
    expect(stCost.partiallyMasked).toBe(true)
    expect(stCost.amounts[0]?.amount).toBeNull()

    // Cross-group statement st-9 hides 1936000 and shows only visible independent share 1152000
    const st9 = nodeById.get('statement:st-9')!
    expect(st9.partiallyMasked).toBe(true)
    expect(st9.amounts.find((a) => a.label === '本权限范围对账额')?.amount).toBe('1152000.00')
    expect(st9.amounts.find((a) => a.label === '对账单总额')?.amount).toBeNull()

    // Cross-group invoice inv-blue hides 1200000 and shows only visible share 800000
    const invBlue = nodeById.get('invoice:inv-blue')!
    expect(invBlue.partiallyMasked).toBe(true)
    expect(invBlue.amounts.find((a) => a.label === '本权限范围拆挂额')?.amount).toBe('800000.00')
    expect(invBlue.amounts.find((a) => a.label === '价税合计')?.amount).toBeNull()

    // Red credit edge touching partiallyMasked inv-blue MUST mask the red credit amount!
    const redEdge = graphA.edges.find(
      (e) => e.source === 'invoice:inv-red' && e.target === 'invoice:inv-blue',
    )
    expect(redEdge).toBeDefined()
    expect(redEdge!.masked).toBe(true)
    expect(redEdge!.label).toBe('跨权限红冲')

    // Payment settlement edge touching partiallyMasked inv-blue MUST mask the 600000 settlement amount!
    const payEdge = graphA.edges.find(
      (e) => e.source === 'invoice:inv-blue' && e.target === 'payment:pay-15',
    )
    expect(payEdge).toBeDefined()
    expect(payEdge!.masked).toBe(true)
    expect(payEdge!.label).toBe('跨权限核销')

    // Manager of sales-a sees Deal A fully while Deal B remains opaque-masked
    const graphMgr = await queryRicherTradeLineage(pool, managerOfA, {
      anchorType: 'deal',
      anchorId: 'deal-a',
    })
    expect(graphMgr.nodes.find((n) => n.id === 'deal:deal-a')?.masked).toBe(false)
    expect(graphMgr.nodes.find((n) => n.id === 'execution:ex-a1')?.masked).toBe(false)
    expect(JSON.stringify(graphMgr)).not.toContain('ex-b1')

    // Group pagination on cross-group statement st-9 for sales-a MUST also use opaque IDs & masked edges
    const pageA = await queryRicherTradeLineageGroupPage(pool, salesA, {
      anchorType: 'statement',
      anchorId: 'st-9',
      groupKey: 'execution:all',
      offset: 0,
      limit: 10,
    })
    expect(pageA.totalCount).toBe(2)
    expect(pageA.nodes).toHaveLength(2)
    expect(JSON.stringify(pageA)).not.toContain('ex-b1')
    expect(JSON.stringify(pageA)).not.toContain('784000')
    expect(pageA.nodes.some((n) => n.masked && n.id.startsWith('masked:execution:'))).toBe(true)
    expect(pageA.edges.some((e) => e.masked && e.label === '跨权限入账')).toBe(true)
  })

  it('Issue 2: detects cross-group sources beyond LIMIT 400 before trusting statement totals AND blocks unauthorized anchors before graph expansion', async () => {
    const pool = await createLineageTestPool()
    await pool.query(`
      INSERT INTO trade_deals (id, code, name, owner_auth_user_id, currency, status) VALUES
        ('deal-405-a', 'TD-405A', '大单A组', 'sales-a', 'CNY', 'active'),
        ('deal-405-b', 'TD-405B', '大单B组', 'sales-b', 'CNY', 'active');
      INSERT INTO legal_contracts (id, deal_id, direction, own_entity_id, party_id, contract_number, currency, status, owner_auth_user_id) VALUES
        ('c-405-a', 'deal-405-a', 'sale', 'own-1', 'party-cust-a', 'SALE-405A', 'CNY', 'effective', 'sales-a'),
        ('c-405-b', 'deal-405-b', 'sale', 'own-1', 'party-cust-b', 'SALE-405B', 'CNY', 'effective', 'sales-b');
      INSERT INTO ar_ap_statements (
        id, code, direction, own_entity_id, party_id, currency, period_start, period_end,
        status, current_revision, confirmed_gross_amount, invoiced_amount, settled_amount, created_by_auth_user_id
      ) VALUES
        ('st-405', 'RS-000405', 'receivable', 'own-1', 'party-cust-a', 'CNY', '2026-04-01', '2026-04-30',
         'confirmed', 1, 999999.00, 0.00, 0.00, 'fin-global');
    `)

    // Insert 402 executions owned by sales-a (IDs stl-001..stl-402) + 1 execution owned by sales-b at row 403 (stl-999, beyond LIMIT 400!)
    const execValues: string[] = []
    const lineValues: string[] = []
    for (let i = 1; i <= 402; i += 1) {
      const idx = String(i).padStart(3, '0')
      execValues.push(`('ex-405-${idx}', 'deal-405-a', 'c-405-a', 1, '吨', '2026-04-10', 'PD-${idx}', 'sales-a')`)
      lineValues.push(`('stl-405-${idx}', 'st-405', 1, true, 'execution_sale', 'ex-405-${idx}', 'c-405-a', 'deal-405-a', 100.00, 0.00, 100.00)`)
    }
    execValues.push(`('ex-405-b999', 'deal-405-b', 'c-405-b', 1, '吨', '2026-04-10', 'PD-B999', 'sales-b')`)
    lineValues.push(`('stl-405-z999', 'st-405', 1, true, 'execution_sale', 'ex-405-b999', 'c-405-b', 'deal-405-b', 959799.00, 0.00, 959799.00)`)

    await pool.query(`
      INSERT INTO executions (id, deal_id, sale_contract_id, quantity, quantity_unit, execution_date, reference, created_by_auth_user_id)
      VALUES ${execValues.join(',')}
    `)
    await pool.query(`
      INSERT INTO ar_ap_statement_lines (
        id, statement_id, revision_number, is_active_head, source_type, source_id, legal_contract_id, deal_id,
        system_estimated_amount, adjustment_amount, confirmed_line_amount
      ) VALUES ${lineValues.join(',')}
    `)

    // 1. Even though sales-b's line is at row 403 (beyond LIMIT 400), sales-a MUST see st-405 as partiallyMasked and NEVER see 999999.00!
    const graph = await queryRicherTradeLineage(pool, salesA, {
      anchorType: 'statement',
      anchorId: 'st-405',
    })
    const stNode = graph.nodes.find((n) => n.id === 'statement:st-405')!
    expect(stNode.partiallyMasked).toBe(true)
    expect(stNode.amounts.find((a) => a.label === '对账单总额')?.amount).toBeNull()
    expect(stNode.amounts.find((a) => a.label === '本权限范围对账额')?.amount).toBe('40200.00')
    expect(JSON.stringify(graph)).not.toContain('999999')
    expect(JSON.stringify(graph)).not.toContain('959799')
    expect(graph.summary.truncated).toBe(true)

    // 2. Unauthorized anchor probe must fail BEFORE touching profit_snapshots / ar_ap_invoices / ar_ap_payments
    const executedSqls: string[] = []
    const trackedPool: LineageQueryable = {
      query: ((text: string, values?: unknown[]) => {
        executedSqls.push(String(text))
        return pool.query(text, values)
      }) as Pool['query'],
    }
    await expect(
      queryRicherTradeLineage(trackedPool, salesA, { anchorType: 'deal', anchorId: 'deal-405-b' }),
    ).rejects.toThrow(/不存在或无权查看/)
    expect(executedSqls.some((s) => s.includes('profit_snapshots'))).toBe(false)
    expect(executedSqls.some((s) => s.includes('ar_ap_invoices'))).toBe(false)
    expect(executedSqls.some((s) => s.includes('ar_ap_payments'))).toBe(false)
  })

  it('Issue 3: aligns 3 profit layers (estimated/fulfillment/verified), frozen revision currency precedence, and poisons entire currency bucket on missing valuation/FX', async () => {
    const pool = await createLineageTestPool()
    await pool.query(`
      INSERT INTO trade_deals (id, code, name, owner_auth_user_id, currency, status) VALUES
        ('deal-p3', 'TD-P3', '三层毛利与冻结币种案', 'sales-a', 'CNY', 'active');

      -- Contract header currently says CNY, but frozen revision rev-usd is USD!
      INSERT INTO legal_contracts (
        id, deal_id, direction, document_nature, own_entity_id, party_id, contract_number,
        currency, quantity, unit_price, total_amount, tax_basis, tax_rate, status, owner_auth_user_id
      ) VALUES
        ('c-p3-buy', 'deal-p3', 'purchase', 'formal', 'own-1', 'party-sup', 'BUY-P3',
         'CNY', 10, 700, 7000, 'tax_exclusive', 13, 'effective', 'sales-a'),
        ('c-p3-sale', 'deal-p3', 'sale', 'formal', 'own-1', 'party-cust-a', 'SALE-P3',
         'CNY', 10, 1130, 11300, 'tax_inclusive', 13, 'effective', 'sales-a');

      INSERT INTO legal_contract_revisions (id, contract_id, revision_number, currency) VALUES
        ('rev-usd-sale', 'c-p3-sale', 1, 'USD'),
        ('rev-usd-buy', 'c-p3-buy', 1, 'USD');

      INSERT INTO executions (
        id, deal_id, purchase_contract_id, sale_contract_id,
        purchase_contract_revision_id, sale_contract_revision_id,
        quantity, quantity_unit, execution_date, reference, created_by_auth_user_id
      ) VALUES
        -- ex-usd uses frozen USD revisions -> MUST bucket into USD (not header CNY!)
        ('ex-usd', 'deal-p3', 'c-p3-buy', 'c-p3-sale', 'rev-usd-buy', 'rev-usd-sale', 5, '吨', '2026-04-12', 'PD-USD', 'sales-a'),
        -- ex-cny-ok has snapshot; ex-cny-miss lacks snapshot -> CNY bucket MUST poison revenue, purchaseCost & grossMargin to null!
        ('ex-cny-ok', 'deal-p3', 'c-p3-buy', 'c-p3-sale', NULL, NULL, 3, '吨', '2026-04-13', 'PD-CNY-OK', 'sales-a'),
        ('ex-cny-miss', 'deal-p3', 'c-p3-buy', 'c-p3-sale', NULL, NULL, 2, '吨', '2026-04-14', 'PD-CNY-MISS', 'sales-a');

      INSERT INTO profit_snapshots (
        id, execution_id, revision, quantity, revenue_amount, purchase_cost_amount, freight_cost_amount,
        allocated_direct_cost_amount, contribution_margin_amount, contribution_margin_rate
      ) VALUES
        ('ps-usd', 'ex-usd', 1, 5, 5000.00, 3500.00, 100.00, 0.00, 1400.00, 28.00),
        ('ps-cny-ok', 'ex-cny-ok', 1, 3, 3000.00, 2100.00, 0.00, 0.00, 900.00, 30.00);

      -- Verified profit declaration & confirmed settlement for USD in 2026-04
      INSERT INTO settlement_periods (id, deal_id, legal_contract_id, party_id, direction, period_start, period_end, status, current_revision) VALUES
        ('sp-rec', 'deal-p3', 'c-p3-sale', 'party-cust-a', 'receivable', '2026-04-01', '2026-04-30', 'confirmed', 1),
        ('sp-pay', 'deal-p3', 'c-p3-buy', 'party-sup', 'payable', '2026-04-01', '2026-04-30', 'confirmed', 1);
      INSERT INTO settlement_revisions (id, period_id, revision_number, total_confirmed_amount, confirmed_by_auth_user_id, idempotency_key) VALUES
        ('sr-rec', 'sp-rec', 1, 5100.00, 'fin-global', 'ik-sr-rec'),
        ('sr-pay', 'sp-pay', 1, 3500.00, 'fin-global', 'ik-sr-pay');
      INSERT INTO settlement_lines (id, revision_id, execution_id, estimated_amount, confirmed_amount) VALUES
        ('sl-rec', 'sr-rec', 'ex-usd', 5000.00, 5100.00),
        ('sl-pay', 'sr-pay', 'ex-usd', 3500.00, 3500.00);
      INSERT INTO verified_profit_declarations (id, deal_id, month, currency, revision, components, reason, created_by_auth_user_id, idempotency_key, input_hash) VALUES
        ('vpd-usd', 'deal-p3', '2026-04-01', 'USD', 1, '{}'::jsonb, '4月USD核实', 'fin-global', 'ik-vpd-usd', 'h1');
    `)

    const graph = await queryRicherTradeLineage(pool, financeGlobal, {
      anchorType: 'deal',
      anchorId: 'deal-p3',
    })

    // 1. Frozen revision currency precedence: ex-usd MUST be USD
    const exUsdNode = graph.nodes.find((n) => n.id === 'execution:ex-usd')!
    expect(exUsdNode.currency).toBe('USD')

    // 2. Same-currency missing snapshot poisoning: CNY revenue, purchaseCost & grossMargin MUST ALL be null!
    expect(graph.summary.hasMissingValuation).toBe(true)
    expect(graph.summary.revenueByCurrency.find((b) => b.currency === 'CNY')?.amount).toBeNull()
    expect(graph.summary.purchaseCostByCurrency.find((b) => b.currency === 'CNY')?.amount).toBeNull()
    expect(graph.summary.grossMarginByCurrency.find((b) => b.currency === 'CNY')?.amount).toBeNull()
    // USD has complete snapshot -> USD fulfillment values intact
    expect(graph.summary.revenueByCurrency.find((b) => b.currency === 'USD')?.amount).toBe('5000.00')
    expect(graph.summary.grossMarginByCurrency.find((b) => b.currency === 'USD')?.amount).toBe('1400.00')

    // 3. L1 Estimated layer: mixed tax basis (11300 tax_inclusive 13% -> 10000 excl; 7000 tax_exclusive -> 7000 excl; margin = 3000.00)
    const est = graph.summary.profitLayers.estimated
    expect(est.revenueByCurrency.find((b) => b.currency === 'CNY')?.amount).toBe('10000.00')
    expect(est.purchaseCostByCurrency.find((b) => b.currency === 'CNY')?.amount).toBe('7000.00')
    expect(est.grossMarginByCurrency.find((b) => b.currency === 'CNY')?.amount).toBe('3000.00')

    // 4. L3 Verified layer: USD 5100 - 3500 - 100 = 1500.00
    const ver = graph.summary.profitLayers.verified
    expect(ver.revenueByCurrency.find((b) => b.currency === 'USD')?.amount).toBe('5100.00')
    expect(ver.purchaseCostByCurrency.find((b) => b.currency === 'USD')?.amount).toBe('3500.00')
    expect(ver.grossMarginByCurrency.find((b) => b.currency === 'USD')?.amount).toBe('1500.00')
  })

  it('Issue 4: computes contract waterline by direction, quota_deduction_basis, 3-decimal quantity precision, inventory_cost_trace (purchase-exempt only), and excludes override from collapsed subtotals', async () => {
    const pool = await createLineageTestPool()
    await pool.query(`
      INSERT INTO trade_deals (id, code, name, owner_auth_user_id, currency, status) VALUES
        ('deal-q', 'TD-QTY', '精度与扣量规则案', 'sales-a', 'CNY', 'active');

      INSERT INTO legal_contracts (
        id, deal_id, direction, document_nature, parent_contract_id, addendum_mode, quota_deduction_basis,
        own_entity_id, party_id, contract_number, currency, quantity, quantity_unit,
        unit_price, total_amount, status, effective_date, owner_auth_user_id
      ) VALUES
        -- Purchase contract: auto_direction -> pickup_quantity
        ('c-q-buy', 'deal-q', 'purchase', 'formal', NULL, NULL, 'auto_direction', 'own-1', 'party-sup', 'BUY-Q1', 'CNY', 50, '吨', 1000, 50000, 'effective', '2026-04-01', 'sales-a'),
        -- Sale contract: auto_direction -> received_quantity (still deducts on inventory_cost_trace!)
        ('c-q-sale', 'deal-q', 'sale', 'formal', NULL, NULL, 'auto_direction', 'own-1', 'party-cust-a', 'SALE-Q1', 'CNY', 50, '吨', 1200, 60000, 'effective', '2026-04-01', 'sales-a'),
        -- Purchase contract with explicit received basis
        ('c-q-buy-rec', 'deal-q', 'purchase', 'formal', NULL, NULL, 'received', 'own-1', 'party-sup', 'BUY-Q2', 'CNY', 20, '吨', 1000, 20000, 'effective', '2026-04-02', 'sales-a'),
        -- Additional contracts to trigger contract collapse (>5 contracts) including an override addendum
        ('c-q-ext1', 'deal-q', 'sale', 'formal', NULL, NULL, 'outbound', 'own-1', 'party-cust-a', 'SALE-Q2', 'CNY', 10, '吨', 1000, 10000, 'effective', '2026-04-03', 'sales-a'),
        ('c-q-ext2', 'deal-q', 'sale', 'formal', NULL, NULL, 'auto_direction', 'own-1', 'party-cust-a', 'SALE-Q3', 'CNY', 10, '吨', 1000, 10000, 'effective', '2026-04-04', 'sales-a'),
        ('c-q-ext3', 'deal-q', 'sale', 'formal', NULL, NULL, 'auto_direction', 'own-1', 'party-cust-a', 'SALE-Q4', 'CNY', 10, '吨', 1000, 10000, 'effective', '2026-04-05', 'sales-a'),
        ('c-q-ovr', 'deal-q', 'sale', 'addendum', 'c-q-sale', 'override', 'auto_direction', 'own-1', 'party-cust-a', 'SALE-Q1-OVR', 'CNY', 50, '吨', 1300, 65000, 'effective', '2026-03-01', 'sales-a');

      INSERT INTO executions (
        id, deal_id, purchase_contract_id, sale_contract_id, purchase_fulfillment_role,
        pickup_quantity, received_quantity, quantity, quantity_unit, execution_date, reference, created_by_auth_user_id
      ) VALUES
        -- Direct fulfillment: pickup 10.125, received 9.875
        ('ex-q1', 'deal-q', 'c-q-buy', 'c-q-sale', 'direct_fulfillment', 10.125, 9.875, 9.875, '吨', '2026-04-10', 'PD-Q1', 'sales-a'),
        -- Inventory cost trace: skips purchase contract c-q-buy ONLY, MUST STILL deduct c-q-sale by 5.375!
        ('ex-q2', 'deal-q', 'c-q-buy', 'c-q-sale', 'inventory_cost_trace', 5.500, 5.375, 5.375, '吨', '2026-04-11', 'PD-Q2', 'sales-a'),
        -- Purchase received basis & sale outbound basis
        ('ex-q3', 'deal-q', 'c-q-buy-rec', 'c-q-ext1', 'direct_fulfillment', 4.255, 4.105, 4.105, '吨', '2026-04-12', 'PD-Q3', 'sales-a');
    `)

    const graph = await queryRicherTradeLineage(pool, financeGlobal, {
      anchorType: 'contract',
      anchorId: 'c-q-buy',
    })
    const buyNode = graph.nodes.find((n) => n.id === 'contract:c-q-buy')!
    // Purchase auto_direction uses pickup 10.125 (3 decimal precision preserved, skips ex-q2 trace!)
    expect(buyNode.waterline?.filled).toBe('10.125')
    expect(buyNode.waterline?.remaining).toBe('39.875')

    const saleGraph = await queryRicherTradeLineage(pool, financeGlobal, {
      anchorType: 'contract',
      anchorId: 'c-q-sale',
    })
    const saleNode = saleGraph.nodes.find((n) => n.id === 'contract:c-q-sale')!
    // Sale auto_direction uses received 9.875 + 5.375 (inventory_cost_trace STILL deducts sale!) = 15.25
    expect(saleNode.waterline?.filled).toBe('15.25')
    expect(saleNode.waterline?.remaining).toBe('34.75')

    const buyRecGraph = await queryRicherTradeLineage(pool, financeGlobal, {
      anchorType: 'contract',
      anchorId: 'c-q-buy-rec',
    })
    expect(buyRecGraph.nodes.find((n) => n.id === 'contract:c-q-buy-rec')?.waterline?.filled).toBe('4.105')

    const saleOutGraph = await queryRicherTradeLineage(pool, financeGlobal, {
      anchorType: 'contract',
      anchorId: 'c-q-ext1',
    })
    expect(saleOutGraph.nodes.find((n) => n.id === 'contract:c-q-ext1')?.waterline?.filled).toBe('4.255')

    // Deal graph collapses contracts (7 contracts -> 5 shown + 2 collapsed, oldest includes c-q-ovr 65000 + c-q-buy 50000 or c-q-sale 60000)
    // Verify override addendum 65000 is excluded from collapsed subtotal!
    const dealGraph = await queryRicherTradeLineage(pool, financeGlobal, {
      anchorType: 'deal',
      anchorId: 'deal-q',
    })
    const collapsedContractCard = dealGraph.nodes.find((n) => n.id === 'collapsed:contract:all')!
    expect(collapsedContractCard).toBeDefined()
    expect(collapsedContractCard.collapsed?.totalsByCurrency[0]?.amount).not.toContain('115000')
    expect(collapsedContractCard.collapsed?.totalsByCurrency[0]?.amount).not.toContain('125000')
  })

  it('Issue 5: nets reopen/void reversals for business costs & cross-month ledger, enforces all 5 lock types (with currency-matched verified profit), and resolves legacy freight_order & other_cost_entry sources', async () => {
    const pool = await createLineageTestPool()
    await pool.query(`
      INSERT INTO trade_deals (id, code, name, owner_auth_user_id, currency, status) VALUES
        ('deal-l5', 'TD-L5', '五类锁账与历史来源案', 'sales-a', 'CNY', 'active');
      INSERT INTO legal_contracts (id, deal_id, direction, own_entity_id, party_id, contract_number, currency, status, owner_auth_user_id) VALUES
        ('c-l5-sale', 'deal-l5', 'sale', 'own-1', 'party-cust-a', 'SALE-L5', 'CNY', 'effective', 'sales-a');

      INSERT INTO executions (id, deal_id, sale_contract_id, quantity, execution_date, reference, created_by_auth_user_id) VALUES
        ('ex-l5-cny', 'deal-l5', 'c-l5-sale', 10, '2026-04-15', 'PD-L5-CNY', 'sales-a');

      -- Verified profit declared ONLY for USD in 2026-04 (must NOT lock CNY execution!)
      INSERT INTO verified_profit_declarations (id, deal_id, month, currency, revision, components, reason, created_by_auth_user_id, idempotency_key, input_hash) VALUES
        ('vpd-l5-usd', 'deal-l5', '2026-04-01', 'USD', 1, '{}'::jsonb, 'USD声明', 'fin-global', 'ik-vpd-l5', 'h1');

      -- Legacy confirmed settlement period + manual payment reminder settlement
      INSERT INTO settlement_periods (id, deal_id, legal_contract_id, party_id, direction, period_start, period_end, status, current_revision) VALUES
        ('sp-l5', 'deal-l5', 'c-l5-sale', 'party-cust-a', 'receivable', '2026-04-01', '2026-04-30', 'confirmed', 1);
      INSERT INTO payment_reminder_settlements (reminder_key, direction, settled_by_auth_user_id) VALUES
        ('exec-rec:ex-l5-cny', 'receivable', 'fin-global'),
        ('freight:legacy-fo-1', 'payable', 'fin-global');

      -- Confirmed special contract amount item (Lock Type 4)
      INSERT INTO contract_amount_items (id, contract_id, execution_id, amount_type, financial_effect, amount, currency, occurred_on, status, reason, created_by_auth_user_id) VALUES
        ('cai-l5', 'c-l5-sale', 'ex-l5-cny', 'compensation', 'decrease_receivable', 500.00, 'CNY', '2026-04-18', 'confirmed', '货损赔付', 'fin-global');

      -- Reopened business cost (actual 7500 reversed by reopen_rev_actual 7500 -> netActualFen = 0!)
      -- Also carries legacy_freight_order_id = 'legacy-fo-1'
      INSERT INTO other_cost_items (id, code, legacy_freight_order_id, deal_id, contract_id, cost_type, label, currency, allocation_scope, borne_by, own_entity_id, payee_party_id, created_by_auth_user_id) VALUES
        ('bc-reopen', 'BC-REOPEN', 'legacy-fo-1', 'deal-l5', 'c-l5-sale', 'freight', '重开冲抵运费', 'CNY', 'order_allocated', 'company', 'own-1', 'party-carrier', 'sales-a'),
        ('bc-legacy-entry', 'BC-ENTRY', NULL, 'deal-l5', 'c-l5-sale', 'warehousing', '历史分录来源仓储费', 'CNY', 'contract_only', 'company', 'own-1', 'party-carrier', 'sales-a');

      INSERT INTO other_cost_entries (id, cost_item_id, entry_type, amount, occurred_on, reversal_of_entry_id, created_by_auth_user_id, idempotency_key) VALUES
        ('e-est1', 'bc-reopen', 'estimate', 8000.00, '2026-04-15', NULL, 'sales-a', 'k-est1'),
        ('e-act1', 'bc-reopen', 'actual', 7500.00, '2026-05-05', NULL, 'fin-global', 'k-act1'),
        ('e-off1', 'bc-reopen', 'offset', 8000.00, '2026-05-05', 'e-est1', 'fin-global', 'stmt:st:est_offset'),
        ('e-rev-act', 'bc-reopen', 'offset', 7500.00, '2026-05-06', 'e-act1', 'fin-global', 'stmt:st:reopen_rev_actual:1'),
        ('e-re-est', 'bc-reopen', 'estimate', 8000.00, '2026-05-06', NULL, 'fin-global', 'stmt:st:reopen_est:1'),
        ('e-leg-ent', 'bc-legacy-entry', 'actual', 1200.00, '2026-04-20', NULL, 'fin-global', 'k-leg-ent');

      -- Cross-month delta +300 in 2026-05 reversed by reopen_reversal -300 in 2026-05 -> net 0!
      INSERT INTO other_cost_allocation_ledger (id, cost_item_id, target_key, execution_id, deal_id, currency, effective_month, delta_amount, entry_kind, idempotency_key) VALUES
        ('ocl-a', 'bc-reopen', 'exec:ex-l5-cny', 'ex-l5-cny', 'deal-l5', 'CNY', '2026-05', -500.00, 'reconcile_delta', 'lk-a'),
        ('ocl-b', 'bc-reopen', 'exec:ex-l5-cny', 'ex-l5-cny', 'deal-l5', 'CNY', '2026-05', 500.00, 'reopen_reversal', 'lk-b');

      -- Statement referencing legacy freight_order & other_cost_entry source types!
      INSERT INTO ar_ap_statements (id, code, direction, own_entity_id, party_id, currency, period_start, period_end, status, current_revision, confirmed_gross_amount, invoiced_amount, settled_amount, created_by_auth_user_id) VALUES
        ('st-leg', 'PS-LEG01', 'payable', 'own-1', 'party-carrier', 'CNY', '2026-04-01', '2026-04-30', 'confirmed', 1, 9200.00, 0.00, 0.00, 'fin-global');
      INSERT INTO ar_ap_statement_lines (id, statement_id, revision_number, is_active_head, source_type, source_id, system_estimated_amount, adjustment_amount, confirmed_line_amount) VALUES
        ('stl-leg-fo', 'st-leg', 1, true, 'freight_order', 'legacy-fo-1', 8000.00, 0.00, 8000.00),
        ('stl-leg-ent', 'st-leg', 1, true, 'other_cost_entry', 'e-leg-ent', 1200.00, 0.00, 1200.00);
    `)

    const graph = await queryRicherTradeLineage(pool, financeGlobal, {
      anchorType: 'deal',
      anchorId: 'deal-l5',
    })
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]))

    // Execution locks: legacy settlement confirmed + reminder settled, but NOT verified_profit_locked (USD != CNY!)
    const execNode = nodeById.get('execution:ex-l5-cny')!
    expect(execNode.locks.some((l) => l.code === 'legacy_settlement_confirmed')).toBe(true)
    expect(execNode.locks.some((l) => l.code === 'reminder_settled')).toBe(true)
    expect(execNode.locks.some((l) => l.code === 'verified_profit_locked')).toBe(false)

    // Confirmed special amount item lock
    expect(nodeById.get('contract_amount_item:cai-l5')?.locks.some((l) => l.code === 'amount_item_confirmed')).toBe(true)

    // Reopened cost: netActualFen === 0 -> status is 预估态 (NOT 已实绩核平!), NO cost_reconciled lock, NO residual cross-month delta detail!
    const bcReopen = nodeById.get('business_cost:bc-reopen')!
    expect(bcReopen.statusLabel).toBe('预估态')
    expect(bcReopen.locks.some((l) => l.code === 'cost_reconciled')).toBe(false)
    expect(bcReopen.locks.some((l) => l.code === 'reminder_settled')).toBe(true) // matched via freight:legacy-fo-1!
    expect(bcReopen.locks.some((l) => l.code === 'statement_confirmed')).toBe(true) // matched via legacy freight_order line!
    expect(bcReopen.details.some((d) => d.label === '跨月核平净调差')).toBe(false)

    // Legacy other_cost_entry statement line resolved to unified business_cost:bc-legacy-entry with edge & lock!
    const bcEntry = nodeById.get('business_cost:bc-legacy-entry')!
    expect(bcEntry.locks.some((l) => l.code === 'cost_reconciled')).toBe(true)
    expect(bcEntry.locks.some((l) => l.code === 'statement_confirmed')).toBe(true)
    expect(graph.edges.some((e) => e.source === 'business_cost:bc-reopen' && e.target === 'statement:st-leg')).toBe(true)
    expect(graph.edges.some((e) => e.source === 'business_cost:bc-legacy-entry' && e.target === 'statement:st-leg')).toBe(true)
  })

  it('Issue 6: fetches only latest profit snapshot per execution in SQL and paginates beyond 400 records via DB-side count + LIMIT/OFFSET', async () => {
    const pool = await createLineageTestPool()
    await pool.query(`
      INSERT INTO trade_deals (id, code, name, owner_auth_user_id, currency, status) VALUES
        ('deal-p6', 'TD-P6', '超400笔分页与最新快照案', 'sales-a', 'CNY', 'active');
      INSERT INTO legal_contracts (id, deal_id, direction, own_entity_id, party_id, contract_number, currency, status, owner_auth_user_id) VALUES
        ('c-p6', 'deal-p6', 'sale', 'own-1', 'party-cust-a', 'SALE-P6', 'CNY', 'effective', 'sales-a');
    `)

    const execRows: string[] = []
    for (let i = 1; i <= 405; i += 1) {
      const idx = String(i).padStart(3, '0')
      execRows.push(`('ex-p6-${idx}', 'deal-p6', 'c-p6', 1, '吨', '2026-04-10', 'PD-P6-${idx}', 'sales-a')`)
    }
    await pool.query(`
      INSERT INTO executions (id, deal_id, sale_contract_id, quantity, quantity_unit, execution_date, reference, created_by_auth_user_id)
      VALUES ${execRows.join(',')}
    `)
    // Multi-revision snapshots on ex-p6-001 (rev 1 = 5000, rev 2 = 8800)
    await pool.query(`
      INSERT INTO profit_snapshots (id, execution_id, revision, quantity, revenue_amount, purchase_cost_amount, freight_cost_amount, allocated_direct_cost_amount, contribution_margin_amount, contribution_margin_rate) VALUES
        ('ps-p6-r1', 'ex-p6-001', 1, 1, 5000.00, 4000.00, 0.00, 0.00, 1000.00, 20.00),
        ('ps-p6-r2', 'ex-p6-001', 2, 1, 8800.00, 7000.00, 0.00, 0.00, 1800.00, 20.45);
    `)

    // Main graph clearly reports truncation & true DB totalCount = 405
    const graph = await queryRicherTradeLineage(pool, financeGlobal, {
      anchorType: 'deal',
      anchorId: 'deal-p6',
    })
    expect(graph.summary.truncated).toBe(true)
    const collapsedExecs = graph.nodes.find((n) => n.id === 'collapsed:execution:all')!
    expect(collapsedExecs.collapsed?.totalCount).toBe(405)

    // Latest snapshot revision = 2 (8800.00, NOT rev 1 5000.00!)
    const firstExec = graph.nodes.find((n) => n.id === 'execution:ex-p6-001')!
    expect(firstExec.amounts.find((a) => a.label === '确认收入')?.amount).toBe('8800.00')

    // DB-side SQL pagination reaches records 401..405 (offset=400, limit=10)!
    const tailPage = await queryRicherTradeLineageGroupPage(pool, financeGlobal, {
      anchorType: 'deal',
      anchorId: 'deal-p6',
      groupKey: 'execution:all',
      offset: 400,
      limit: 10,
    })
    expect(tailPage.totalCount).toBe(405)
    expect(tailPage.nodes).toHaveLength(5)
    expect(tailPage.remainingCount).toBe(0)
    expect(tailPage.nodes.map((n) => n.id)).toEqual([
      'execution:ex-p6-401',
      'execution:ex-p6-402',
      'execution:ex-p6-403',
      'execution:ex-p6-404',
      'execution:ex-p6-405',
    ])
  })

  it('collapses large homogeneous batches (>5 items) into 5 representatives + 1 summary card and supports paginated group expansion via HTTP /api/lineage & /api/lineage/group', async () => {
    const pool = await createLineageTestPool()
    await pool.query(`
      INSERT INTO richer_profiles (id, auth_user_id, display_name, role, status) VALUES
        ('prof-fin', 'fin-global', '全局财务', 'finance', 'active');
      INSERT INTO trade_deals (id, code, name, owner_auth_user_id, currency, status) VALUES
        ('deal-big', 'TD-BIG', '大月结归组', 'sales-a', 'CNY', 'active');
      INSERT INTO legal_contracts (id, deal_id, direction, own_entity_id, party_id, contract_number, currency, status, owner_auth_user_id) VALUES
        ('c-big-sale', 'deal-big', 'sale', 'own-1', 'party-cust-a', 'SALE-BIG', 'CNY', 'effective', 'sales-a');
      INSERT INTO ar_ap_statements (
        id, code, direction, own_entity_id, party_id, currency, period_start, period_end,
        status, current_revision, confirmed_gross_amount, invoiced_amount, settled_amount, created_by_auth_user_id
      ) VALUES
        ('st-big', 'RS-BIG001', 'receivable', 'own-1', 'party-cust-a', 'CNY', '2026-04-01', '2026-04-30',
         'confirmed', 1, 120000.00, 0.00, 0.00, 'fin-global');
    `)

    for (let i = 1; i <= 12; i += 1) {
      const idx = String(i).padStart(2, '0')
      await pool.query(
        `INSERT INTO executions (id, deal_id, sale_contract_id, quantity, quantity_unit, execution_date, reference, created_by_auth_user_id)
         VALUES ($1, 'deal-big', 'c-big-sale', 1, '吨', $2, $3, 'sales-a')`,
        [`ex-big-${idx}`, `2026-04-${idx}`, `PD-BIG-${idx}`],
      )
      await pool.query(
        `INSERT INTO profit_snapshots (id, execution_id, revision, quantity, revenue_amount, purchase_cost_amount, freight_cost_amount, allocated_direct_cost_amount, contribution_margin_amount, contribution_margin_rate)
         VALUES ($1, $2, 1, 1, 10000.00, 8000.00, 0.00, 0.00, 2000.00, 20.00)`,
        [`ps-big-${idx}`, `ex-big-${idx}`],
      )
      await pool.query(
        `INSERT INTO ar_ap_statement_lines (id, statement_id, revision_number, is_active_head, source_type, source_id, legal_contract_id, deal_id, system_estimated_amount, adjustment_amount, confirmed_line_amount)
         VALUES ($1, 'st-big', 1, true, 'execution_sale', $2, 'c-big-sale', 'deal-big', 10000.00, 0.00, 10000.00)`,
        [`stl-big-${idx}`, `ex-big-${idx}`],
      )
    }

    const app = createApp({
      coreDbPool: pool,
      profileRepository: new PostgresProfileRepository(pool),
      businessRepository: new PostgresRicherBusinessRepository(pool),
      documentStorage: new MemoryDocumentStorage(),
      auth: { authOverride: financeGlobal },
    })

    const res = await request(app).get('/api/lineage?anchorType=statement&anchorId=st-big')
    expect(res.status).toBe(200)
    const graph = res.body
    const visibleExecs = graph.nodes.filter((n: { kind: string }) => n.kind === 'execution')
    const collapsedCards = graph.nodes.filter((n: { kind: string }) => n.kind === 'collapsed_group')
    expect(visibleExecs).toHaveLength(5)
    expect(collapsedCards).toHaveLength(1)
    expect(collapsedCards[0].collapsed.totalCount).toBe(12)
    expect(collapsedCards[0].collapsed.shownCount).toBe(5)
    expect(collapsedCards[0].collapsed.remainingCount).toBe(7)
    expect(collapsedCards[0].collapsed.totalsByCurrency).toEqual([{ currency: 'CNY', amount: '70000.00' }])

    const page1 = await request(app).get(
      `/api/lineage/group?anchorType=statement&anchorId=st-big&groupKey=${encodeURIComponent(collapsedCards[0].collapsed.groupKey)}&offset=5&limit=4`,
    )
    expect(page1.status).toBe(200)
    expect(page1.body.nodes).toHaveLength(4)
    expect(page1.body.remainingCount).toBe(3)

    const page2 = await queryRicherTradeLineageGroupPage(pool, financeGlobal, {
      anchorType: 'statement',
      anchorId: 'st-big',
      groupKey: collapsedCards[0].collapsed.groupKey,
      offset: 9,
      limit: 10,
    })
    expect(page2.nodes).toHaveLength(3)
    expect(page2.remainingCount).toBe(0)
  })

  it('supports querying full lineage from any anchor (contract, business_cost, red invoice, payment)', async () => {
    const pool = await createLineageTestPool()
    await seedRichMultiGroupScenario(pool)

    for (const [anchorType, anchorId] of [
      ['contract', 'c-sale-a'],
      ['business_cost', 'bc-51'],
      ['invoice', 'inv-red'],
      ['payment', 'pay-15'],
    ] as const) {
      const g = await queryRicherTradeLineage(pool, financeGlobal, { anchorType, anchorId })
      const ids = new Set(g.nodes.map((n) => n.id))
      expect(g.anchor.nodeId).toBe(`${anchorType}:${anchorId}`)
      expect(ids.has('execution:ex-a1'), `anchor ${anchorType}:${anchorId} should reach execution:ex-a1`).toBe(true)
      expect(ids.has('contract:c-sale-a'), `anchor ${anchorType}:${anchorId} should reach contract:c-sale-a`).toBe(true)
      if (anchorType === 'invoice') {
        expect(ids.has('invoice:inv-blue')).toBe(true)
        expect(ids.has('statement:st-9')).toBe(true)
      }
    }
  })

  it('executes ZERO information_schema queries on warm trade lineage drawer opens and drops total SQL count vs cold run', async () => {
    const pool = await createLineageTestPool()
    await seedRichMultiGroupScenario(pool)

    const executedSql: string[] = []
    const origQuery = pool.query.bind(pool)
    pool.query = ((sql: unknown, ...rest: unknown[]) => {
      const text = typeof sql === 'string' ? sql : (sql as { text?: string })?.text ?? ''
      executedSql.push(text)
      return origQuery(sql as never, ...(rest as never[]))
    }) as typeof pool.query

    const countStats = () => {
      const total = executedSql.length
      const infoSchema = executedSql.filter((s) => /information_schema/i.test(s)).length
      return { total, infoSchema }
    }

    // Cold open (populates positive-only WeakMap schema cache)
    executedSql.length = 0
    const coldGraph = await queryRicherTradeLineage(pool, financeGlobal, {
      anchorType: 'statement',
      anchorId: 'st-9',
    })
    const coldStats = countStats()
    expect(coldGraph.anchor.nodeId).toBe('statement:st-9')
    expect(coldStats.infoSchema).toBeGreaterThan(0)

    // Warm open (same drawer / another anchor): ZERO information_schema queries!
    executedSql.length = 0
    const warmGraph = await queryRicherTradeLineage(pool, financeGlobal, {
      anchorType: 'statement',
      anchorId: 'st-9',
    })
    const warmStats = countStats()
    expect(warmGraph.anchor.nodeId).toBe('statement:st-9')
    expect(warmGraph.nodes.length).toBe(coldGraph.nodes.length)
    expect(warmStats.infoSchema).toBe(0)
    expect(warmStats.total).toBeLessThan(coldStats.total)
    expect(coldStats.total - warmStats.total).toBeGreaterThanOrEqual(20)
  })
})
