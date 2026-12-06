import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { DataType, newDb } from 'pg-mem'
import type { Pool } from 'pg'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
import { ensureArApSchema } from './arApSchemaBootstrap.js'
import { createApp } from './createApp.js'
import { MemoryDocumentStorage } from './documentStorage.js'
import type { RicherActor } from './domain.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { PostgresProfileRepository } from './profileRepository.js'
import { queryRicherTradeLineage, queryRicherTradeLineageGroupPage } from './tradeLineage.js'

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
      parent_contract_id text, addendum_mode text,
      own_entity_id text, party_id text, contract_number text NOT NULL, title text,
      folio_contract_id text, folio_code text,
      currency text, quantity numeric(18,3), quantity_unit text,
      pricing_mode text DEFAULT 'unit_price', unit_price numeric(18,6), total_amount numeric(18,2),
      tax_basis text, tax_rate numeric(5,2), status text NOT NULL DEFAULT 'effective',
      signed_date date, effective_date date, owner_auth_user_id text DEFAULT 'system'
    );
    CREATE TABLE contract_links (
      id text PRIMARY KEY, deal_id text NOT NULL,
      purchase_contract_id text NOT NULL, sale_contract_id text NOT NULL,
      created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE executions (
      id text PRIMARY KEY, deal_id text, purchase_contract_id text, sale_contract_id text,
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
    CREATE TABLE contract_amount_items (
      id text PRIMARY KEY, contract_id text NOT NULL, execution_id text,
      amount_type text NOT NULL, financial_effect text NOT NULL,
      amount numeric(18,2) NOT NULL, currency text NOT NULL, occurred_on date NOT NULL,
      status text NOT NULL DEFAULT 'expected', reason text NOT NULL DEFAULT '',
      created_by_auth_user_id text NOT NULL
    );
    CREATE TABLE other_cost_items (
      id text PRIMARY KEY, code text, reference_no text NOT NULL DEFAULT '',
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
      source_statement_id text, created_by_auth_user_id text NOT NULL,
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

describe('0047_richer_lineage_indexes migration & rollback', () => {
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

    // Verify 0047 down SQL does NOT drop pre-existing 0023/0041 indexes
    expect(downSql).not.toContain('idx_executions_pacta_line')
    expect(downSql).not.toContain('idx_executions_pacta_vehicle_group')
    expect(downSql).not.toContain('idx_contract_amount_items_execution')
    expect(downSql).toContain('idx_ar_ap_statement_lines_source')
    expect(downSql).toContain('idx_ar_ap_invoice_allocations_statement')
    expect(downSql).toContain('idx_ar_ap_invoices_original_invoice')
    expect(downSql).toContain('idx_ar_ap_payment_allocations_statement')

    // Execute UP twice (idempotency), then DOWN, then UP again
    for (const stmt of splitDrizzleStatements(upSql)) {
      await pool.query(stmt)
    }
    for (const stmt of splitDrizzleStatements(upSql)) {
      await pool.query(stmt)
    }
    for (const stmt of splitDrizzleStatements(downSql)) {
      await pool.query(stmt)
    }
    for (const stmt of splitDrizzleStatements(upSql)) {
      await pool.query(stmt)
    }
  })
})

describe('Richer bounded full-lineage aggregation (/api/lineage)', () => {
  async function seedRichMultiGroupScenario(pool: Pool) {
    // Deal A (owned by sales-a) & Deal B (owned by sales-b)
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
        ordered_quantity, received_quantity, quantity, quantity_unit, settlement_qty_status, execution_date, reference, created_by_auth_user_id
      ) VALUES
        ('ex-a1', 'deal-a', 'c-buy-main', 'c-sale-a', 'fl-a1', 'vg-88', 'PD-000101', 'PV-000088',
         40000, 48000, 25, 24, 24, '吨', 'actual_received', '2026-04-15', 'PD-000101', 'sales-a'),
        ('ex-b1', 'deal-b', 'c-buy-main', 'c-sale-b', 'fl-b1', 'vg-88', 'PD-000102', 'PV-000088',
         40000, 49000, 16, 16, 16, '吨', 'actual_received', '2026-04-15', 'PD-000102', 'sales-b');

      INSERT INTO profit_snapshots (
        id, execution_id, revision, quantity, revenue_amount, purchase_cost_amount, freight_cost_amount,
        allocated_direct_cost_amount, contribution_margin_amount, contribution_margin_rate
      ) VALUES
        ('ps-a1', 'ex-a1', 1, 24.000, 1152000.00, 960000.00, 4800.00, 0.00, 187200.00, 16.25),
        ('ps-b1', 'ex-b1', 1, 16.000, 784000.00, 640000.00, 3200.00, 0.00, 140800.00, 17.96);

      -- Shared cross-group vehicle freight (BC-000051: 10000 gross, 2000 external, 8000 est -> 7500 actual)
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

      -- Cross-group confirmed statement (includes ex-a1 AND ex-b1)
      INSERT INTO ar_ap_statements (
        id, code, direction, own_entity_id, party_id, currency, period_start, period_end,
        status, current_revision, confirmed_gross_amount, invoiced_amount, settled_amount, created_by_auth_user_id
      ) VALUES
        ('st-9', 'RS-000009', 'receivable', 'own-1', 'party-cust-a', 'CNY', '2026-04-01', '2026-04-30',
         'confirmed', 1, 1936000.00, 1200000.00, 600000.00, 'fin-global');

      INSERT INTO ar_ap_statement_lines (
        id, statement_id, revision_number, is_active_head, source_type, source_id, legal_contract_id, deal_id,
        system_estimated_amount, adjustment_amount, confirmed_line_amount
      ) VALUES
        ('stl-1', 'st-9', 1, true, 'execution_sale', 'ex-a1', 'c-sale-a', 'deal-a', 1152000.00, 0.00, 1152000.00),
        ('stl-2', 'st-9', 1, true, 'execution_sale', 'ex-b1', 'c-sale-b', 'deal-b', 784000.00, 0.00, 784000.00);

      -- Blue invoice + Red credit invoice reverse lookup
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

    // Verify incremental vs override edges
    const ovrEdge = graph.edges.find(
      (e) => e.source === 'contract:c-sale-a' && e.target === 'contract:c-sale-a-ovr',
    )
    expect(ovrEdge?.style).toBe('dashdot')
    expect(ovrEdge?.relation).toBe('contract_override_addendum')

    // Verify red credit invoice reverse lookup edge
    const redEdge = graph.edges.find((e) => e.source === 'invoice:inv-red' && e.target === 'invoice:inv-blue')
    expect(redEdge?.relation).toBe('red_credit_offsets_invoice')
    expect(nodeById.get('invoice:inv-red')?.statusTone).toBe('danger')

    // Verify reverse finance lock edge from confirmed statement -> execution
    const lockEdge = graph.edges.find((e) => e.style === 'lock' && e.source === 'statement:st-9' && e.target === 'execution:ex-a1')
    expect(lockEdge).toBeDefined()
    expect(nodeById.get('execution:ex-a1')?.locks.some((l) => l.code === 'statement_confirmed')).toBe(true)

    // Verify business cost effective net = 8000 + 7500 - 8000 = 7500.00
    const bc51 = nodeById.get('business_cost:bc-51')!
    expect(bc51.amounts.find((a) => a.label === '有效净额')?.amount).toBe('7500.00')
    expect(bc51.locks.some((l) => l.code === 'cost_reconciled')).toBe(true)

    // Verify multi-currency strict separation (CNY and USD never mixed!)
    expect(graph.summary.isMultiCurrency).toBe(true)
    expect(graph.summary.currencies).toEqual(['CNY', 'USD'])
    // USD contract_only cost appears separately in USD bucket; order_allocated CNY cost is NOT double-counted beyond profit_snapshot freight
    expect(graph.summary.businessCostByCurrency.find((b) => b.currency === 'USD')?.amount).toBe('500.00')
  })

  it('enforces Red Line 2 reporting-tree partial masking across cross-group costs, statements, invoices, and blocks IDOR anchor access', async () => {
    const pool = await createLineageTestPool()
    await seedRichMultiGroupScenario(pool)

    // 1. Direct IDOR probe on Deal B by sales-a must 404
    await expect(
      queryRicherTradeLineage(pool, salesA, { anchorType: 'deal', anchorId: 'deal-b' }),
    ).rejects.toThrow(/不存在或无权查看/)

    // 2. Starting from sales-a's own execution ex-a1, cross-group entities are masked and containers are partially masked
    const graphA = await queryRicherTradeLineage(pool, salesA, {
      anchorType: 'execution',
      anchorId: 'ex-a1',
    })
    expect(graphA.scopeMode).toBe('reporting_tree')
    expect(graphA.hasMaskedNodes).toBe(true)

    const nodeById = new Map(graphA.nodes.map((n) => [n.id, n]))

    // Deal B, Contract B, Execution B MUST be completely masked (zero sensitive leak)
    for (const maskedId of ['deal:deal-b', 'contract:c-sale-b', 'execution:ex-b1']) {
      const mNode = nodeById.get(maskedId)
      expect(mNode, `expected ${maskedId} to be present as masked node`).toBeDefined()
      expect(mNode!.masked).toBe(true)
      expect(mNode!.entityId).toBeNull()
      expect(mNode!.code).toBe('已脱敏关联单')
      expect(mNode!.amounts).toEqual([])
      expect(mNode!.counterpartyName).toBeNull()
      expect(JSON.stringify(mNode)).not.toContain('784000')
      expect(JSON.stringify(mNode)).not.toContain('140800')
      expect(JSON.stringify(mNode)).not.toContain('华南餐饮')
      expect(JSON.stringify(mNode)).not.toContain('SALE-2002')
    }

    // Shared vehicle freight bc-51 MUST be partiallyMasked so sales-a CANNOT subtract 4500 from 7500 to infer sales-b's 3000!
    const bc51 = nodeById.get('business_cost:bc-51')!
    expect(bc51.partiallyMasked).toBe(true)
    expect(bc51.amounts.find((a) => a.label === '本权限范围分摊额')?.amount).toBe('4500.00')
    expect(bc51.amounts.find((a) => a.label === '整单有效净额')?.amount).toBeNull()
    expect(JSON.stringify(bc51)).not.toContain('7500')
    expect(JSON.stringify(bc51)).not.toContain('3000')

    // Cross-group statement st-9 MUST hide gross total 1936000 and only show visible share 1152000
    const st9 = nodeById.get('statement:st-9')!
    expect(st9.partiallyMasked).toBe(true)
    expect(st9.amounts.find((a) => a.label === '本权限范围对账额')?.amount).toBe('1152000.00')
    expect(st9.amounts.find((a) => a.label === '对账单总额')?.amount).toBeNull()
    expect(JSON.stringify(st9)).not.toContain('1936000')
    expect(JSON.stringify(st9)).not.toContain('784000')

    // Cross-group invoice inv-blue MUST hide total 1200000 and only show visible share 800000
    const invBlue = nodeById.get('invoice:inv-blue')!
    expect(invBlue.partiallyMasked).toBe(true)
    expect(invBlue.amounts.find((a) => a.label === '本权限范围拆挂额')?.amount).toBe('800000.00')
    expect(invBlue.amounts.find((a) => a.label === '价税合计')?.amount).toBeNull()
    expect(JSON.stringify(invBlue)).not.toContain('1200000')
    expect(JSON.stringify(invBlue)).not.toContain('400000')

    // Edges touching masked nodes must also have masked labels (no amount leak)
    const maskedEdges = graphA.edges.filter((e) => e.source === 'execution:ex-b1' || e.target === 'execution:ex-b1')
    expect(maskedEdges.length).toBeGreaterThan(0)
    for (const e of maskedEdges) {
      expect(e.masked).toBe(true)
      expect(e.label).not.toContain('3000')
      expect(e.label).not.toContain('784000')
      expect(e.label).not.toContain('400000')
    }

    // 3. Manager of sales-a (via subordinateAuthUserIds) sees Deal A fully, while Deal B remains masked
    const graphMgr = await queryRicherTradeLineage(pool, managerOfA, {
      anchorType: 'deal',
      anchorId: 'deal-a',
    })
    const mgrNodes = new Map(graphMgr.nodes.map((n) => [n.id, n]))
    expect(mgrNodes.get('deal:deal-a')?.masked).toBe(false)
    expect(mgrNodes.get('execution:ex-a1')?.masked).toBe(false)
    expect(mgrNodes.get('execution:ex-b1')?.masked).toBe(true)
  })

  it('never coerces missing valuation or missing FX rate to 0 (returns null instead)', async () => {
    const pool = await createLineageTestPool()
    await pool.query(`
      INSERT INTO trade_deals (id, code, name, owner_auth_user_id, currency, status) VALUES
        ('deal-fx', 'TD-FX', '异币未锁汇案', 'sales-a', 'CNY', 'active');
      INSERT INTO legal_contracts (id, deal_id, direction, own_entity_id, party_id, contract_number, currency, status, owner_auth_user_id) VALUES
        ('c-buy-usd', 'deal-fx', 'purchase', 'own-1', 'party-sup', 'BUY-USD', 'USD', 'effective', 'sales-a'),
        ('c-sale-cny', 'deal-fx', 'sale', 'own-1', 'party-cust-a', 'SALE-CNY', 'CNY', 'effective', 'sales-a');
      INSERT INTO executions (
        id, deal_id, purchase_contract_id, sale_contract_id, explicit_fx_rate,
        quantity, quantity_unit, execution_date, reference, created_by_auth_user_id
      ) VALUES
        ('ex-nofx', 'deal-fx', 'c-buy-usd', 'c-sale-cny', NULL, 10, '吨', '2026-04-18', 'PD-NOFX', 'sales-a');
    `)

    const graph = await queryRicherTradeLineage(pool, financeGlobal, {
      anchorType: 'deal',
      anchorId: 'deal-fx',
    })
    const execNode = graph.nodes.find((n) => n.id === 'execution:ex-nofx')!
    expect(execNode.hasMissingValue).toBe(true)
    expect(execNode.amounts[0]?.amount).toBeNull()
    expect(execNode.amounts[0]?.missingReason).toContain('未填锁汇汇率')

    expect(graph.summary.hasMissingValuation).toBe(true)
    const cnyMargin = graph.summary.grossMarginByCurrency.find((b) => b.currency === 'CNY')
    expect(cnyMargin?.amount).toBeNull()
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

    // Paginated expand via /api/lineage/group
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
})
