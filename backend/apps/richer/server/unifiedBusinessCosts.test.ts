import { DataType, newDb } from 'pg-mem'
import type { Pool } from 'pg'
import { describe, expect, it } from 'vitest'
import { computeSameCurrencyOrderCostsForExecution, migrateLegacyFreightToBusinessCosts } from '@trada/core-db/richer-finance'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
import { ensureUnifiedBusinessCostSchema } from '@trada/core-db/folio-master'
import { ArApRepository } from './arApRepository.js'
import { ensureArApSchema } from './arApSchemaBootstrap.js'
import type { Execution, FreightOrder, OtherCostItem, RicherActor, SettlementPeriod, TradeDeal, VerifiedProfitDeclaration } from './domain.js'
import { buildReportingAnalytics, calculateEstimatedPeakCashOccupation, summarizeReportingOtherCostAdjustments } from './reporting.js'
import { buildContributionReport } from './verifiedProfit.js'

const financeActor: RicherActor = {
  authUserId: 'fin-1',
  username: 'finance',
  displayName: '财务主管',
  role: 'finance',
  isPlatformAdmin: false,
}

async function createRicherUnifiedCostEnv() {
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
  db.public.registerFunction({
    name: 'pg_advisory_xact_lock',
    args: [DataType.integer, DataType.integer],
    returns: DataType.void,
    implementation: () => undefined,
  })
  const { Pool: MemPool } = db.adapters.createPg()
  const rawPool = new MemPool() as unknown as Pool
  const sanitizeSql = (sql: unknown) =>
    typeof sql === 'string'
      ? sql.replace(/\s+for\s+update(?:\s+of\s+[a-z0-9_,\s]+)?/gi, '').replace(/\bwhere\s+true\s+and\s+/gi, 'where ')
      : sql
  const wrapQueryable = <T extends { query: (...args: unknown[]) => unknown }>(q: T): T => {
    const orig = q.query.bind(q)
    q.query = ((sql: unknown, ...rest: unknown[]) => orig(sanitizeSql(sql), ...rest)) as T['query']
    return q
  }
  wrapQueryable(rawPool as unknown as { query: (...args: unknown[]) => unknown })
  const origConnect = rawPool.connect.bind(rawPool)
  rawPool.connect = (async () =>
    wrapQueryable((await origConnect()) as unknown as { query: (...args: unknown[]) => unknown })) as typeof rawPool.connect

  await ensureCoreSchema(rawPool)

  await rawPool.query(`
    CREATE TABLE own_entities (id text PRIMARY KEY, name text NOT NULL, tax_id text, status text NOT NULL DEFAULT 'active');
    CREATE TABLE parties (id text PRIMARY KEY, name text NOT NULL, tax_id text, status text NOT NULL DEFAULT 'active');
    CREATE TABLE customer_titles (id text PRIMARY KEY, customer_party_id text NOT NULL, name text NOT NULL, tax_id text, status text NOT NULL DEFAULT 'active');
    CREATE TABLE products (id text PRIMARY KEY, code text NOT NULL, name text NOT NULL, status text NOT NULL DEFAULT 'active');
    CREATE TABLE trade_deals (id text PRIMARY KEY, code text NOT NULL, name text, owner_auth_user_id text NOT NULL, currency text DEFAULT 'CNY', status text NOT NULL DEFAULT 'active');
    CREATE TABLE documents (id text PRIMARY KEY, storage_key text NOT NULL, sha256 text NOT NULL, file_name text NOT NULL);
    CREATE TABLE legal_contracts (
      id text PRIMARY KEY, folio_contract_id text, deal_id text REFERENCES trade_deals(id), direction text NOT NULL,
      contract_number text NOT NULL DEFAULT 'SC',
      own_entity_id text REFERENCES own_entities(id), party_id text NOT NULL REFERENCES parties(id),
      customer_title_id text REFERENCES customer_titles(id), currency text, pricing_mode text,
      unit_price numeric(18,6), total_amount numeric(18,2), quantity numeric(18,3), quantity_unit text,
      tax_basis text, tax_rate numeric(5,2), payment_days integer, quota_deduction_basis text,
      owner_auth_user_id text
    );
    CREATE TABLE legal_contract_revisions (
      id text PRIMARY KEY, contract_id text NOT NULL, own_entity_id text, party_id text, customer_title_id text,
      currency text, pricing_mode text, unit_price numeric(18,6), total_amount numeric(18,2),
      quantity numeric(18,3), quantity_unit text, tax_basis text, tax_rate numeric(5,2), payment_days integer
    );
    CREATE TABLE contract_lines (
      id text PRIMARY KEY, contract_id text NOT NULL, unit_price numeric(18,6), total_amount numeric(18,2),
      quantity numeric(18,3), quantity_unit text, pricing_mode text, tax_basis text, tax_rate numeric(5,2), payment_days integer
    );
    CREATE TABLE execution_bases (id text PRIMARY KEY, contract_revision_id text, quantity numeric(18,3), quantity_unit text);
    CREATE TABLE price_intervals (
      id text PRIMARY KEY, basis_id text NOT NULL, contract_revision_id text, currency text, pricing_mode text,
      unit_price numeric(18,6), total_amount numeric(18,2), tax_basis text, tax_rate numeric(5,2), payment_days integer
    );
    CREATE TABLE executions (
      id text PRIMARY KEY, deal_id text, purchase_contract_id text, sale_contract_id text,
      purchase_contract_revision_id text, sale_contract_revision_id text,
      purchase_execution_basis_id text, sale_execution_basis_id text,
      purchase_price_interval_id text, sale_price_interval_id text,
      purchase_contract_line_id text, sale_contract_line_id text,
      pacta_fulfillment_line_id text, pacta_purchase_allocation_id text, pacta_sale_allocation_id text,
      pacta_vehicle_group_id text, pacta_batch_code text, pacta_vehicle_group_code text,
      product_id text, ordered_quantity numeric(18,3), pickup_quantity numeric(18,3), received_quantity numeric(18,3),
      quantity_unit text, unit_weight_kg numeric(18,4), settlement_qty_status text,
      execution_date date NOT NULL, actual_received_date date, pickup_date date,
      quantity numeric(18,3) NOT NULL, reference text NOT NULL DEFAULT '',
      variance_resolved_amount_item_id text, deleted_at timestamptz, deleted_reason text
    );
    CREATE TABLE profit_snapshots (
      id text PRIMARY KEY, execution_id text NOT NULL REFERENCES executions(id), revision integer NOT NULL,
      policy_version text NOT NULL DEFAULT 'v1', terms_version integer, tax_basis text NOT NULL DEFAULT 'tax_inclusive',
      quantity numeric(18,3) NOT NULL, revenue_amount numeric(18,2) NOT NULL, purchase_cost_amount numeric(18,2) NOT NULL,
      freight_cost_amount numeric(18,2) NOT NULL DEFAULT '0.00', allocated_direct_cost_amount numeric(18,2) NOT NULL DEFAULT '0.00',
      contribution_margin_amount numeric(18,2) NOT NULL, contribution_margin_rate numeric(10,2) NOT NULL DEFAULT '0.00',
      input_hash text NOT NULL DEFAULT 'h1', created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE freight_orders (
      id text PRIMARY KEY, carrier_party_id text NOT NULL, reference text NOT NULL, amount numeric(18,2) NOT NULL,
      currency text NOT NULL DEFAULT 'CNY', borne_by text NOT NULL DEFAULT 'company', expected_payment_date date,
      allocation_basis text NOT NULL DEFAULT 'received_tonnage',
      pacta_vehicle_group_id text, pacta_vehicle_group_code text,
      gross_vehicle_amount numeric(18,2), external_shared_tonnage numeric(18,3), external_shared_amount numeric(18,2),
      external_tonnage_note text, deleted_at timestamptz, deleted_reason text, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE freight_allocations (
      id text PRIMARY KEY, freight_order_id text NOT NULL, execution_id text NOT NULL,
      amount numeric(18,2) NOT NULL, basis text NOT NULL DEFAULT 'received_tonnage', weight_value numeric(18,4)
    );
    CREATE TABLE contract_amount_items (
      id text PRIMARY KEY, contract_id text NOT NULL, financial_effect text NOT NULL, amount numeric(18,2) NOT NULL,
      currency text NOT NULL DEFAULT 'CNY', occurred_on date NOT NULL, expected_payment_date date,
      reason text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'confirmed', deleted_at timestamptz
    );
    CREATE TABLE other_cost_items (
      id text PRIMARY KEY, deal_id text, contract_id text, contract_link_id text,
      cost_type text NOT NULL, label text NOT NULL, currency text NOT NULL DEFAULT 'CNY',
      period_start date, period_end date, expected_payment_date date, notes text NOT NULL DEFAULT '',
      created_by_auth_user_id text NOT NULL DEFAULT 'fin-1',
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE other_cost_entries (
      id text PRIMARY KEY, cost_item_id text NOT NULL REFERENCES other_cost_items(id),
      entry_type text NOT NULL, amount numeric(18,2) NOT NULL, occurred_on date NOT NULL,
      evidence_document_id text, notes text NOT NULL DEFAULT '',
      created_by_auth_user_id text NOT NULL DEFAULT 'fin-1', idempotency_key text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE settlement_periods (
      id text PRIMARY KEY, deal_id text, legal_contract_id text, party_id text, direction text NOT NULL,
      period_start date NOT NULL, period_end date NOT NULL, status text NOT NULL
    );
    CREATE TABLE settlement_revisions (id text PRIMARY KEY, period_id text NOT NULL, revision_number integer NOT NULL);
    CREATE TABLE settlement_lines (id text PRIMARY KEY, revision_id text NOT NULL, execution_id text NOT NULL);
    CREATE TABLE verified_profit_declarations (
      id text PRIMARY KEY, deal_id text NOT NULL, month date NOT NULL, currency text NOT NULL
    );
    CREATE TABLE audit_events (
      id text PRIMARY KEY, actor_auth_user_id text NOT NULL, action text NOT NULL,
      target_type text NOT NULL, target_id text NOT NULL, reason text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE idempotency_requests (
      id text PRIMARY KEY, scope text NOT NULL, idempotency_key text NOT NULL,
      actor_auth_user_id text NOT NULL, request_hash text NOT NULL,
      response_status integer NOT NULL DEFAULT 200, response_body jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (scope, idempotency_key)
    );
  `)

  await ensureArApSchema(rawPool)
  await ensureUnifiedBusinessCostSchema(rawPool)

  await rawPool.query(`
    INSERT INTO own_entities (id, name) VALUES ('oe-1', '广荟食品有限公司');
    INSERT INTO parties (id, name) VALUES ('carrier-1', '顺丰冷链'), ('cust-1', 'A客户');
    INSERT INTO trade_deals (id, code, name, owner_auth_user_id, currency, status)
    VALUES ('deal-1', 'D-01', '归组一', 'sales-1', 'CNY', 'active');
    INSERT INTO legal_contracts (id, deal_id, direction, contract_number, own_entity_id, party_id, currency, owner_auth_user_id)
    VALUES ('lc-sale-1', 'deal-1', 'sale', 'SC-01', 'oe-1', 'cust-1', 'CNY', 'sales-1');
  `)

  const repo = new ArApRepository(rawPool)
  return { pool: rawPool, repo }
}

describe('Richer Unified Business Costs — Hard Constraints #1, #2, #3 & Policies A-1 / A-2 / A-3', () => {
  it('[Hard Constraint #1 & Policies A-1/A-3] reconciles estimate (100->90, 100->100) and actual delta (100->85) atomically on statement confirm, reverses cleanly on reopen & void, supports re-confirm, and blocks missing payee/ownEntity', async () => {
    const { pool, repo } = await createRicherUnifiedCostEnv()

    // Seed 4 business cost items:
    //  - ci-est-90: estimate 100 -> confirm 90 -> reopen -> update 95 -> reconfirm 95 -> reopen -> void
    //  - ci-est-eq: estimate 100 -> confirm 100 (equal-amount MUST still settle estimate!)
    //  - ci-act-85: already actual 100 -> confirm 85 (delta-only offset 15)
    //  - ci-missing-payee: estimate 50 without payee -> pending_party, blocked from statement
    await pool.query(`
      INSERT INTO other_cost_items (id, code, reference_no, deal_id, contract_id, cost_type, label, currency, allocation_scope, borne_by, own_entity_id, payee_party_id, gross_amount)
      VALUES ('ci-est-90', 'BC-101', '', 'deal-1', 'lc-sale-1', 'freight', '预估调减运费', 'CNY', 'contract_only', 'company', 'oe-1', 'carrier-1', '100.00'),
             ('ci-est-eq', 'BC-102', '', 'deal-1', 'lc-sale-1', 'freight', '预估同额运费', 'CNY', 'contract_only', 'company', 'oe-1', 'carrier-1', '100.00'),
             ('ci-act-85', 'BC-103', '', 'deal-1', 'lc-sale-1', 'warehousing', '已实际仓储费', 'CNY', 'contract_only', 'company', 'oe-1', 'carrier-1', '100.00'),
             ('ci-missing-payee', 'BC-104', '', 'deal-1', 'lc-sale-1', 'handling', '缺服务商费用', 'CNY', 'contract_only', 'company', 'oe-1', NULL, '50.00');

      INSERT INTO other_cost_entries (id, cost_item_id, entry_type, amount, occurred_on, idempotency_key)
      VALUES ('e-1', 'ci-est-90', 'estimate', '100.00', '2026-05-02', 'init-1'),
             ('e-2', 'ci-est-eq', 'estimate', '100.00', '2026-05-02', 'init-2'),
             ('e-3', 'ci-act-85', 'actual', '100.00', '2026-05-02', 'init-3'),
             ('e-4', 'ci-missing-payee', 'estimate', '50.00', '2026-05-02', 'init-4');
    `)

    // 1. Check billable sources: missing payee -> pending_party, blocked from entering statement
    const billable = await repo.listBillableSources(financeActor, { direction: 'payable' })
    const missingSource = billable.find((b) => b.valuation.sourceId === 'ci-missing-payee')
    expect(missingSource?.valuation.valuationStatus).toBe('pending_party')
    await expect(
      repo.createStatement(financeActor, {
        direction: 'payable',
        ownEntityId: 'oe-1',
        partyId: 'carrier-1',
        currency: 'CNY',
        periodStart: '2026-05-01',
        periodEnd: '2026-05-31',
        lines: [{ sourceType: 'other_cost_item', sourceId: 'ci-missing-payee' }],
      }),
    ).rejects.toThrow(/不一致|缺少核算依据/)

    // 2. Create payable statement with ci-est-90 (-10 => 90), ci-est-eq (0 => 100), ci-act-85 (-15 => 85)
    const stmt = await repo.createStatement(financeActor, {
      direction: 'payable',
      ownEntityId: 'oe-1',
      partyId: 'carrier-1',
      currency: 'CNY',
      periodStart: '2026-05-01',
      periodEnd: '2026-05-31',
      lines: [
        { sourceType: 'other_cost_item', sourceId: 'ci-est-90', adjustmentAmount: '-10.00', adjustmentReason: '承运商实结优惠' },
        { sourceType: 'other_cost_item', sourceId: 'ci-est-eq' },
        { sourceType: 'other_cost_item', sourceId: 'ci-act-85', adjustmentAmount: '-15.00', adjustmentReason: '仓储核减' },
      ],
    })

    // Confirm statement v1 (MUST bypass self-lock via allowInsideStatementConfirmId!)
    const confirmedV1 = await repo.confirmStatement(financeActor, stmt.id, {
      idempotencyKey: 'confirm-v1',
      reason: '5月运费仓储对账确认',
    })
    expect(confirmedV1.status).toBe('confirmed')
    expect(confirmedV1.currentRevision).toBe(1)

    const entriesOf = async (cid: string) =>
      (
        await pool.query<{ entry_type: string; amount: string; source_statement_revision: number | null; reversal_of_entry_id: string | null }>(
          `SELECT entry_type, amount, source_statement_revision, reversal_of_entry_id
           FROM other_cost_entries WHERE cost_item_id = $1 ORDER BY created_at, id`,
          [cid],
        )
      ).rows
    const effectiveOf = (rows: Array<{ entry_type: string; amount: string }>) =>
      rows.reduce((s, r) => s + (r.entry_type === 'offset' ? -Number(r.amount) : Number(r.amount)), 0)

    // Verify ci-est-90: estimate 100 + actual 90 - offset 100 = 90
    const est90Entries = await entriesOf('ci-est-90')
    expect(est90Entries.filter((e) => e.entry_type === 'actual').map((e) => Number(e.amount))).toEqual([90])
    expect(est90Entries.filter((e) => e.entry_type === 'offset').map((e) => Number(e.amount))).toEqual([100])
    expect(effectiveOf(est90Entries)).toBe(90)

    // Verify ci-est-eq (equal amount 100 -> 100): MUST still post actual 100 + offset 100 to clear estimate!
    const estEqEntries = await entriesOf('ci-est-eq')
    expect(estEqEntries.filter((e) => e.entry_type === 'actual').map((e) => Number(e.amount))).toEqual([100])
    expect(estEqEntries.filter((e) => e.entry_type === 'offset').map((e) => Number(e.amount))).toEqual([100])
    expect(effectiveOf(estEqEntries)).toBe(100)

    // Verify ci-act-85 (already actual 100 -> 85): delta-only offset 15!
    const act85Entries = await entriesOf('ci-act-85')
    expect(act85Entries).toHaveLength(2)
    expect(act85Entries[1]!.entry_type).toBe('offset')
    expect(Number(act85Entries[1]!.amount)).toBe(15)
    expect(effectiveOf(act85Entries)).toBe(85)

    // Verify Pacta zero-amount projection synced for other_cost_item
    const proj1 = (
      await pool.query<{ reconciliation_status: string; is_locked: boolean }>(
        `SELECT reconciliation_status, is_locked FROM pacta.order_finance_status_projections
         WHERE target_kind = 'other_cost_item' AND target_id = 'ci-est-90' AND direction = 'payable'`,
      )
    ).rows[0]
    expect(proj1).toEqual({ reconciliation_status: 'reconciled', is_locked: true })

    // 3. Reopen statement -> exact reversal entries restore all 3 costs back to 100!
    await repo.reopenStatement(financeActor, stmt.id, '财务发现金额录错需重核')
    const afterReopen90 = await entriesOf('ci-est-90')
    expect(afterReopen90.some((e) => e.reversal_of_entry_id !== null)).toBe(true)
    expect(effectiveOf(afterReopen90)).toBe(100)
    expect(effectiveOf(await entriesOf('ci-est-eq'))).toBe(100)
    expect(effectiveOf(await entriesOf('ci-act-85'))).toBe(100)

    // 4. Update reopened statement (change ci-est-90 to 95.00) and re-confirm v2
    await repo.updateStatement(financeActor, stmt.id, {
      lines: [
        { sourceType: 'other_cost_item', sourceId: 'ci-est-90', adjustmentAmount: '-5.00', adjustmentReason: '重核确认为95' },
        { sourceType: 'other_cost_item', sourceId: 'ci-est-eq' },
        { sourceType: 'other_cost_item', sourceId: 'ci-act-85', adjustmentAmount: '-15.00', adjustmentReason: '仓储核减' },
      ],
    })
    const confirmedV2 = await repo.confirmStatement(financeActor, stmt.id, {
      idempotencyKey: 'confirm-v2',
      reason: '二次确认',
    })
    expect(confirmedV2.currentRevision).toBe(2)
    expect(effectiveOf(await entriesOf('ci-est-90'))).toBe(95)

    // 5. Reopen + Void statement -> unlocks projection & restores balance back to 100!
    await repo.reopenStatement(financeActor, stmt.id, '准备作废')
    await repo.voidStatement(financeActor, stmt.id, '整单作废重出')
    expect(effectiveOf(await entriesOf('ci-est-90'))).toBe(100)
    const projVoid = (
      await pool.query<{ reconciliation_status: string; is_locked: boolean }>(
        `SELECT reconciliation_status, is_locked FROM pacta.order_finance_status_projections
         WHERE target_kind = 'other_cost_item' AND target_id = 'ci-est-90' AND direction = 'payable'`,
      )
    ).rows[0]
    expect(projVoid).toEqual({ reconciliation_status: 'unreconciled', is_locked: false })
  })

  it('[Hard Constraint #2 & Policy A-2] keeps prior locked month (50+50) untouched while booking net -10 delta in new month on tonnage change, isolates foreign currency, avoids cross-deal cash double counting, and keeps legacy freight_orders verified declarations valid', async () => {
    const { pool, repo } = await createRicherUnifiedCostEnv()

    // Setup April locked executions (two orders, 10t each, estimated 100 -> 50 + 50)
    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields) VALUES ('prod-x', 'products', 'FP-X', '{"产品名称":"牛油"}'::jsonb);
      INSERT INTO pacta.dispatch_batches (id, code) VALUES ('b-apr-1', 'PD-APR1'), ('b-apr-2', 'PD-APR2');
      INSERT INTO pacta.fulfillment_lines (id, dispatch_batch_id, product_id, ordered_box_qty, ordered_qty_ton, pickup_qty_ton, received_qty_ton, receipt_status)
      VALUES ('fl-apr-1', 'b-apr-1', 'prod-x', 100, '10.000', '10.000', '10.000', 'received'),
             ('fl-apr-2', 'b-apr-2', 'prod-x', 100, '10.000', '10.000', '10.000', 'received');
      INSERT INTO executions (id, deal_id, sale_contract_id, pacta_fulfillment_line_id, execution_date, quantity, reference)
      VALUES ('ex-apr-1', 'deal-1', 'lc-sale-1', 'fl-apr-1', '2026-04-10', '10.000', 'EX-1'),
             ('ex-apr-2', 'deal-1', 'lc-sale-1', 'fl-apr-2', '2026-04-11', '10.000', 'EX-2');
      INSERT INTO profit_snapshots (id, execution_id, revision, quantity, revenue_amount, purchase_cost_amount, freight_cost_amount, allocated_direct_cost_amount, contribution_margin_amount)
      VALUES ('ps-apr-1', 'ex-apr-1', 1, '10.000', '1000.00', '600.00', '50.00', '0.00', '350.00'),
             ('ps-apr-2', 'ex-apr-2', 1, '10.000', '1000.00', '600.00', '50.00', '0.00', '350.00');
      -- Lock April via verified_profit_declarations
      INSERT INTO verified_profit_declarations (id, deal_id, month, currency) VALUES ('vpd-apr', 'deal-1', '2026-04-01', 'CNY');

      INSERT INTO other_cost_items (id, code, reference_no, deal_id, cost_type, label, currency, allocation_scope, allocation_basis, borne_by, own_entity_id, payee_party_id, gross_amount)
      VALUES ('ci-cross', 'BC-201', '', 'deal-1', 'freight', '4月预估5月实结运费', 'CNY', 'order_allocated', 'received_tonnage', 'company', 'oe-1', 'carrier-1', '100.00');
      INSERT INTO other_cost_entries (id, cost_item_id, entry_type, amount, occurred_on, idempotency_key)
      VALUES ('ce-cross-1', 'ci-cross', 'estimate', '100.00', '2026-04-12', 'cross-init');
      INSERT INTO other_cost_order_allocations (id, cost_item_id, dispatch_batch_id, fulfillment_line_id, legacy_execution_id, weight_ton, weight_source, allocated_amount)
      VALUES ('oca-c1', 'ci-cross', 'b-apr-1', 'fl-apr-1', 'ex-apr-1', '10.0000', 'received_tonnage', '50.00'),
             ('oca-c2', 'ci-cross', 'b-apr-2', 'fl-apr-2', 'ex-apr-2', '10.0000', 'received_tonnage', '50.00');
      INSERT INTO other_cost_allocation_ledger (id, cost_item_id, target_key, dispatch_batch_id, fulfillment_line_id, execution_id, deal_id, currency, effective_month, delta_amount, entry_kind, idempotency_key)
      VALUES ('al-1', 'ci-cross', 'line:fl-apr-1', 'b-apr-1', 'fl-apr-1', 'ex-apr-1', 'deal-1', 'CNY', '2026-04', '50.00', 'initial', 'cross-init'),
             ('al-2', 'ci-cross', 'line:fl-apr-2', 'b-apr-2', 'fl-apr-2', 'ex-apr-2', 'deal-1', 'CNY', '2026-04', '50.00', 'initial', 'cross-init');
    `)

    // In May, tonnage changes to 12t & 6t (2:1) and statement confirms actual 90.00!
    await pool.query(`
      UPDATE pacta.fulfillment_lines SET received_qty_ton = '12.000' WHERE id = 'fl-apr-1';
      UPDATE pacta.fulfillment_lines SET received_qty_ton = '6.000' WHERE id = 'fl-apr-2';
    `)

    const stmt = await repo.createStatement(financeActor, {
      direction: 'payable',
      ownEntityId: 'oe-1',
      partyId: 'carrier-1',
      currency: 'CNY',
      periodStart: '2026-05-01',
      periodEnd: '2026-05-31',
      lines: [{ sourceType: 'other_cost_item', sourceId: 'ci-cross', adjustmentAmount: '-10.00', adjustmentReason: '5月实结90元' }],
    })
    await repo.confirmStatement(financeActor, stmt.id, { idempotencyKey: 'confirm-may-90', reason: '5月实结' })

    // 1. Prior locked April profit_snapshots MUST NOT be overwritten!
    const aprSnapshots = (await pool.query<{ execution_id: string; revision: number; freight_cost_amount: string }>(`SELECT execution_id, revision, freight_cost_amount FROM profit_snapshots ORDER BY execution_id, revision`)).rows
    expect(aprSnapshots).toHaveLength(2)
    expect(aprSnapshots.every((s) => s.revision === 1 && Number(s.freight_cost_amount) === 50)).toBe(true)

    // 2. Ledger keeps April (50 + 50) untouched AND appends May (+10, -20 => net -10.00)!
    const ledgerRows = (
      await pool.query<{ effective_month: string; execution_id: string; delta_amount: string }>(
        `SELECT effective_month, execution_id, delta_amount FROM other_cost_allocation_ledger WHERE cost_item_id = 'ci-cross' ORDER BY effective_month, execution_id`,
      )
    ).rows
    const aprLedger = ledgerRows.filter((r) => r.effective_month === '2026-04')
    const mayLedger = ledgerRows.filter((r) => r.effective_month === '2026-05')
    expect(aprLedger.map((r) => Number(r.delta_amount))).toEqual([50, 50])
    expect(mayLedger.map((r) => Number(r.delta_amount))).toEqual([10, -20])
    expect(mayLedger.reduce((s, r) => s + Number(r.delta_amount), 0)).toBe(-10)

    // 3. Cross-deal cash occupation: 1000 pooled across Deal A (600) and Deal B (400) ->
    //    Deal A cash counts 600, Deal B counts 400, Global counts 1000 ONCE; missing expectedPaymentDate listed explicitly!
    const makeDeal = (id: string, code: string): TradeDeal => ({
      id, code, name: code, category: '冷链', productId: 'p1', productName: '牛油',
      customerGroupId: null, customerGroupName: null, businessPortfolioId: null, businessPortfolioName: null,
      customerPartyId: null, customerName: null, ownerAuthUserId: 'sales-1',
      committedQuantity: '10', executionStartDate: '2026-05-01', executionEndDate: '2026-05-31',
      currency: 'CNY', status: 'active', currentTermsVersion: 1, terms: [], createdAt: '2026-05-01T00:00:00Z', updatedAt: '2026-05-01T00:00:00Z',
    })
    const makeExec = (id: string, dealId: string, freight: string): Execution => ({
      id, dealId, termsVersion: 1, purchaseContractId: 'pc', saleContractId: 'sc',
      purchaseContractRevisionId: null, saleContractRevisionId: null, executionDate: '2026-05-10',
      quantity: '10.000', reference: id, status: 'posted', createdByAuthUserId: 'sales-1', createdAt: '2026-05-10T00:00:00Z',
      profitSnapshot: {
        id: `ps-${id}`, executionId: id, revision: 1, policyVersion: 'v1', termsVersion: 1, taxBasis: 'tax_inclusive',
        quantity: '10.000', revenueAmount: '2000.00', purchaseCostAmount: '1000.00', freightCostAmount: freight,
        allocatedDirectCostAmount: '0.00', contributionMarginAmount: String((1000 - Number(freight)).toFixed(2)),
        contributionMarginRate: '20.00', inputHash: 'h', createdAt: '2026-05-10T00:00:00Z',
      },
    })
    const dealA = makeDeal('deal-a', 'DA')
    const dealB = makeDeal('deal-b', 'DB')
    const execA = makeExec('ex-a', 'deal-a', '600.00')
    const execB = makeExec('ex-b', 'deal-b', '400.00')
    const pooledCost: OtherCostItem = {
      id: 'ci-pooled-cash', dealId: null, contractId: null, contractLinkId: null, purchaseContractId: null, saleContractId: null,
      costType: 'freight', label: '跨归组拼车运费', currency: 'CNY', allocationScope: 'order_allocated', borneBy: 'company',
      periodStart: null, periodEnd: null, expectedPaymentDate: '2026-05-15', notes: '', entries: [],
      orderAllocations: [
        { id: 'a1', costItemId: 'ci-pooled-cash', dispatchBatchId: 'ba', fulfillmentLineId: 'fa', legacyExecutionId: 'ex-a', weightTon: '6', weightSource: 'received_tonnage', allocatedAmount: '600.00', isManualOverride: false },
        { id: 'a2', costItemId: 'ci-pooled-cash', dispatchBatchId: 'bb', fulfillmentLineId: 'fb', legacyExecutionId: 'ex-b', weightTon: '4', weightSource: 'received_tonnage', allocatedAmount: '400.00', isManualOverride: false },
      ],
      estimatedAmount: '1000.00', actualAmount: '0.00', offsetAmount: '0.00', effectiveAmount: '1000.00', varianceAmount: null, status: 'estimated',
      createdByAuthUserId: 'sales-1', createdAt: '2026-05-10T00:00:00Z', updatedAt: '2026-05-10T00:00:00Z',
    }
    const undatedCost: OtherCostItem = {
      ...pooledCost, id: 'ci-undated', dealId: 'deal-a', allocationScope: 'contract_only', label: '缺付款日杂费',
      expectedPaymentDate: null, orderAllocations: [], estimatedAmount: '150.00', effectiveAmount: '150.00',
    }
    const ctxA = { execution: execA, deal: dealA, currency: 'CNY' as const, quantityUnit: '吨', purchasePaymentDays: 10, salePaymentDays: 30, purchaseCashBaseDate: '2026-05-10', saleCashBaseDate: '2026-05-10' }
    const ctxB = { execution: execB, deal: dealB, currency: 'CNY' as const, quantityUnit: '吨', purchasePaymentDays: 10, salePaymentDays: 30, purchaseCashBaseDate: '2026-05-10', saleCashBaseDate: '2026-05-10' }

    const cashGlobal = calculateEstimatedPeakCashOccupation(
      [ctxA, ctxB],
      [],
      [{ item: pooledCost, deal: dealA, quantityUnit: '吨' }, { item: pooledCost, deal: dealB, quantityUnit: '吨' }, { item: undatedCost, deal: dealA, quantityUnit: '吨' }],
      [],
    )
    const freightEventsGlobal = cashGlobal.peakComponents.filter((e) => e.otherCostItemId === 'ci-pooled-cash')
    expect(freightEventsGlobal).toHaveLength(1)
    expect(freightEventsGlobal[0]!.amount).toBe('1000.00')
    expect(cashGlobal.excludedComponents.some((c) => c.component === 'other_cost' && c.amount === '150.00')).toBe(true)

    const cashDealA = calculateEstimatedPeakCashOccupation([ctxA], [], [{ item: pooledCost, deal: dealA, quantityUnit: '吨' }], [])
    expect(cashDealA.peakComponents.find((e) => e.otherCostItemId === 'ci-pooled-cash')?.amount).toBe('600.00')

    // 4. Foreign currency isolation (USD deal with CNY cost -> side-by-side foreignCurrencyCosts, USD margin untouched)
    const usdDeal = { ...makeDeal('deal-usd', 'D-USD'), currency: 'USD' as const }
    const usdExec = makeExec('ex-usd', 'deal-usd', '0.00')
    const cnyCostOnUsd: OtherCostItem = {
      ...pooledCost, id: 'ci-cny-on-usd', dealId: 'deal-usd', currency: 'CNY', allocationScope: 'order_allocated',
      orderAllocations: [{ id: 'a-usd', costItemId: 'ci-cny-on-usd', dispatchBatchId: 'bu', fulfillmentLineId: 'fu', legacyExecutionId: 'ex-usd', weightTon: '10', weightSource: 'received_tonnage', allocatedAmount: '350.00', isManualOverride: false }],
      effectiveAmount: '350.00',
    }
    const analytics = buildReportingAnalytics(
      [{ execution: usdExec, deal: usdDeal, currency: 'USD', quantityUnit: '吨', purchasePaymentDays: 10, salePaymentDays: 30, purchaseCashBaseDate: '2026-05-10', saleCashBaseDate: '2026-05-10' }],
      [],
      [{ item: cnyCostOnUsd, deal: usdDeal, quantityUnit: '吨' }],
      [],
    )
    expect(analytics.portfolio[0]!.contributionMarginAmount).toBe('1000.00')
    expect(analytics.portfolio[0]!.foreignCurrencyCosts).toEqual([{ currency: 'CNY', amount: '350.00', count: 1 }])

    // 5. Legacy verified profit declaration with freight.source = 'freight_orders' stays VALID after freight migration!
    const legacyFreight: FreightOrder = {
      id: 'fo-verified-1', carrierPartyId: 'carrier-1', carrierName: '顺丰', reference: 'FRT-V',
      amount: '100.00', currency: 'CNY', borneBy: 'company', expectedPaymentDate: '2026-04-30',
      allocationBasis: 'quantity', status: 'allocated', createdByAuthUserId: 'fin-1', createdAt: '2026-04-10T00:00:00Z',
      allocations: [{ id: 'fa-v1', freightOrderId: 'fo-verified-1', executionId: 'ex-v1', amount: '100.00', basis: 'quantity', weightValue: '10' }],
    }
    const migratedFreightOtherCost: OtherCostItem = {
      ...pooledCost, id: 'ci-mig-v1', dealId: 'deal-a', legacyFreightOrderId: 'fo-verified-1',
      entries: [{ id: 'e-mv1', costItemId: 'ci-mig-v1', entryType: 'actual', amount: '100.00', occurredOn: '2026-04-10', evidenceDocumentId: null, notes: '', createdByAuthUserId: 'sys', createdAt: '2026-04-10T00:00:00Z' }],
      estimatedAmount: '0.00', actualAmount: '100.00', offsetAmount: '0.00', effectiveAmount: '100.00', status: 'actual',
    }
    const settlementRec: SettlementPeriod = {
      id: 'sp-rec', dealId: 'deal-a', contractId: 'sc', partyId: 'cust-1', direction: 'receivable',
      periodStart: '2026-04-01', periodEnd: '2026-04-30', status: 'confirmed', currentRevision: 1, createdAt: '2026-04-30T00:00:00Z', updatedAt: '2026-04-30T00:00:00Z',
      revisions: [{ id: 'sr-r', periodId: 'sp-rec', revisionNumber: 1, totalConfirmedAmount: '2000.00', confirmedByAuthUserId: 'fin-1', confirmedAt: '2026-04-30T00:00:00Z', lines: [{ id: 'sl-rec-1', revisionId: 'sr-r', executionId: 'ex-v1', estimatedAmount: '2000.00', confirmedAmount: '2000.00', adjustmentAmount: '0.00' }] }],
    }
    const settlementPay: SettlementPeriod = {
      id: 'sp-pay', dealId: 'deal-a', contractId: 'pc', partyId: 'carrier-1', direction: 'payable',
      periodStart: '2026-04-01', periodEnd: '2026-04-30', status: 'confirmed', currentRevision: 1, createdAt: '2026-04-30T00:00:00Z', updatedAt: '2026-04-30T00:00:00Z',
      revisions: [{ id: 'sr-p', periodId: 'sp-pay', revisionNumber: 1, totalConfirmedAmount: '1000.00', confirmedByAuthUserId: 'fin-1', confirmedAt: '2026-04-30T00:00:00Z', lines: [{ id: 'sl-pay-1', revisionId: 'sr-p', executionId: 'ex-v1', estimatedAmount: '1000.00', confirmedAmount: '1000.00', adjustmentAmount: '0.00' }] }],
    }
    const declaration: VerifiedProfitDeclaration = {
      id: 'vpd-legacy', dealId: 'deal-a', month: '2026-04', currency: 'CNY', revision: 1,
      reason: '4月核实利润', evidenceDocumentIds: ['doc-1'], createdByAuthUserId: 'fin-1', idempotencyKey: 'k-vpd', inputHash: 'h', createdAt: '2026-05-01T00:00:00Z',
      components: {
        settlements: { receivableLineIds: ['sl-rec-1'], payableLineIds: ['sl-pay-1'] },
        freight: { state: 'verified_complete', source: 'freight_orders', sourceIds: ['fo-verified-1'], verificationBasis: '运费单核对无误', evidenceDocumentIds: ['doc-1'] },
        directCost: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '无合同直摊成本', evidenceDocumentIds: [] },
        otherCost: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '无其他杂费', evidenceDocumentIds: [] },
        adjustments: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '无调整', evidenceDocumentIds: [], decisions: [] },
        specialLoss: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '无特殊损失', evidenceDocumentIds: [] },
      },
    }
    const verifiedReport = buildContributionReport(
      {
        deals: [dealA],
        executions: [{ execution: { ...makeExec('ex-v1', 'deal-a', '100.00'), executionDate: '2026-04-10' }, currency: 'CNY' }],
        freightOrders: [legacyFreight],
        settlements: [settlementRec, settlementPay],
        otherCosts: [migratedFreightOtherCost],
        contractAmountItems: [],
        declarations: [declaration],
      },
      { mode: 'verified', dimension: 'deal', month: '2026-04' },
      'global',
    )
    expect(verifiedReport.buckets[0]!.rows[0]!.coverage).toBe('complete')
    expect(verifiedReport.buckets[0]!.rows[0]!.profitAmount).toBe('900.00')
  })

  it('[Hard Constraint #3] unifies legacy freight_order & migrated other_cost_item financial identity to prevent duplicate billing, preserves legacy row keys, and aggregates indirect invoice payments', async () => {
    const { pool, repo } = await createRicherUnifiedCostEnv()

    await pool.query(`
      INSERT INTO executions (id, deal_id, sale_contract_id, execution_date, quantity, reference)
      VALUES ('ex-u1', 'deal-1', 'lc-sale-1', '2026-04-10', '10.000', 'EX-U1');
      INSERT INTO freight_orders (id, carrier_party_id, reference, amount, currency, borne_by, expected_payment_date)
      VALUES ('fo-u1', 'carrier-1', 'FRT-U1', '400.00', 'CNY', 'company', '2026-04-30');
      INSERT INTO freight_allocations (id, freight_order_id, execution_id, amount, basis, weight_value)
      VALUES ('fa-u1', 'fo-u1', 'ex-u1', '400.00', 'received_tonnage', '10.0000');
    `)

    // 1. Legacy freight_order is billed in a statement, invoiced, and paid indirectly via invoice BEFORE migration
    const legacyStmt = await repo.createStatement(financeActor, {
      direction: 'payable',
      ownEntityId: 'oe-1',
      partyId: 'carrier-1',
      currency: 'CNY',
      periodStart: '2026-04-01',
      periodEnd: '2026-04-30',
      lines: [{ sourceType: 'freight_order', sourceId: 'fo-u1' }],
    })
    await repo.confirmStatement(financeActor, legacyStmt.id, { idempotencyKey: 'leg-confirm-1', reason: '历史运费对账' })
    await pool.query(`
      INSERT INTO ar_ap_invoices (id, code, direction, invoice_nature, own_entity_id, party_id, currency, invoice_kind, invoice_number, issue_date, total_amount, status, source_channel, idempotency_key, created_by_auth_user_id)
      VALUES ('inv-leg-1', 'INV-L1', 'payable', 'normal', 'oe-1', 'carrier-1', 'CNY', 'vat_digital_special', 'N001', '2026-04-20', '400.00', 'posted', 'richer_direct', 'idem-inv-1', 'fin-1');
      INSERT INTO ar_ap_invoice_allocations (id, invoice_id, allocation_mode, statement_id, source_type, source_id, allocated_amount, is_active, created_by_auth_user_id)
      VALUES ('ia-leg-1', 'inv-leg-1', 'statement_line', $1, 'freight_order', 'fo-u1', '400.00', true, 'fin-1');
      INSERT INTO ar_ap_payments (id, code, direction, payment_kind, own_entity_id, party_id, currency, payment_date, payment_method, total_amount, status, idempotency_key, created_by_auth_user_id)
      VALUES ('pay-leg-1', 'PAY-L1', 'payable', 'regular', 'oe-1', 'carrier-1', 'CNY', '2026-04-25', 'bank_transfer', '150.00', 'allocated', 'idem-pay-1', 'fin-1');
      INSERT INTO ar_ap_payment_allocations (id, payment_id, target_kind, entry_kind, invoice_id, allocated_amount, effective_date, is_active, allocated_by_auth_user_id)
      VALUES ('pa-leg-1', 'pay-leg-1', 'invoice', 'settlement', 'inv-leg-1', '150.00', '2026-04-25', true, 'fin-1');
    `, [legacyStmt.id])

    // 2. Migrate legacy freight_order into unified other_cost_items
    const mig = await migrateLegacyFreightToBusinessCosts(pool, { actorAuthUserId: 'sys-mig' })
    expect(mig.migratedFreightOrders).toBe(1)
    const migratedCostId = (
      await pool.query<{ id: string }>(`SELECT id FROM other_cost_items WHERE legacy_freight_order_id = 'fo-u1'`)
    ).rows[0]!.id

    // 3. Historical AR/AP rows MUST preserve original source_type = 'freight_order' and source_id = 'fo-u1'
    const origStmtLine = (
      await pool.query<{ source_type: string; source_id: string; canonical_source_key: string }>(
        `SELECT source_type, source_id, canonical_source_key FROM ar_ap_statement_lines WHERE statement_id = $1 AND revision_number = 0`,
        [legacyStmt.id],
      )
    ).rows[0]!
    expect(origStmtLine.source_type).toBe('freight_order')
    expect(origStmtLine.source_id).toBe('fo-u1')
    expect(origStmtLine.canonical_source_key).toBe(`other_cost_item:${migratedCostId}`)

    // 4. Attempting to create a SECOND statement using the migrated `other_cost_item` MUST be blocked with 409!
    await expect(
      repo.createStatement(financeActor, {
        direction: 'payable',
        ownEntityId: 'oe-1',
        partyId: 'carrier-1',
        currency: 'CNY',
        periodStart: '2026-05-01',
        periodEnd: '2026-05-31',
        lines: [{ sourceType: 'other_cost_item', sourceId: migratedCostId }],
      }),
    ).rejects.toThrow(/禁止重复对账/)

    // 5. Unified ledger aggregation accurately reports billed 400, invoiced 400, indirect invoice paid 150, remaining 250!
    const ledgerMap = await repo.computeSourceLedgerMap(pool, { direction: 'payable' })
    const unifiedRow = ledgerMap.get(`other_cost_item:${migratedCostId}`)
    expect(unifiedRow).toBeTruthy()
    expect(unifiedRow!.reconciliationStatus).toBe('reconciled')
    expect(unifiedRow!.netInvoicedAmount).toBe('400.00')
    expect(unifiedRow!.invoiceSettledAmount).toBe('150.00')
    expect(unifiedRow!.settledOnSourceAmount).toBe('150.00')
    expect(unifiedRow!.remainingClaimAmount).toBe('250.00')
    // Legacy freight_order is NOT duplicated alongside other_cost_item in billable sources
    expect(ledgerMap.has('freight_order:fo-u1')).toBe(false)
  })

  it('[Blocker #1 Regression] does NOT double-deduct an actual cost already adjusted 100->90 in Pacta when finance confirms at 90', async () => {
    const { pool, repo } = await createRicherUnifiedCostEnv()

    // Case A: Pacta adjusted actual 100 -> 90 via an UNTAGGED offset (10.00)
    // Case B: Pacta adjusted actual 100 -> 90 via a TAGGED :act_offset (10.00)
    await pool.query(`
      INSERT INTO other_cost_items (id, code, deal_id, contract_id, cost_type, label, currency, allocation_scope, borne_by, own_entity_id, payee_party_id, gross_amount)
      VALUES ('ci-adj-untagged', 'BC-ADJ1', 'deal-1', 'lc-sale-1', 'freight', '实结调减-无标签', 'CNY', 'contract_only', 'company', 'oe-1', 'carrier-1', '90.00'),
             ('ci-adj-tagged',   'BC-ADJ2', 'deal-1', 'lc-sale-1', 'freight', '实结调减-带标签', 'CNY', 'contract_only', 'company', 'oe-1', 'carrier-1', '90.00');
      INSERT INTO other_cost_entries (id, cost_item_id, entry_type, amount, occurred_on, idempotency_key)
      VALUES ('e-au-1', 'ci-adj-untagged', 'actual', '100.00', '2026-04-01', 'pacta-bc:ci-adj-untagged:init'),
             ('e-au-2', 'ci-adj-untagged', 'offset', '10.00',  '2026-04-05', 'pacta-bc-edit:ci-adj-untagged:legacy'),
             ('e-at-1', 'ci-adj-tagged',   'actual', '100.00', '2026-04-01', 'pacta-bc:ci-adj-tagged:init'),
             ('e-at-2', 'ci-adj-tagged',   'offset', '10.00',  '2026-04-05', 'pacta-bc-edit:ci-adj-tagged:act_offset');
    `)

    const stmt = await repo.createStatement(financeActor, {
      direction: 'payable',
      ownEntityId: 'oe-1',
      partyId: 'carrier-1',
      currency: 'CNY',
      periodStart: '2026-04-01',
      periodEnd: '2026-04-30',
      lines: [
        { sourceType: 'other_cost_item', sourceId: 'ci-adj-untagged' },
        { sourceType: 'other_cost_item', sourceId: 'ci-adj-tagged' },
      ],
    })
    await repo.confirmStatement(financeActor, stmt.id, { idempotencyKey: 'cfm-no-double-deduct', reason: '按90确认' })

    const sumEffective = async (costId: string) => {
      const rows = (await pool.query<{ entry_type: string; amount: string }>(`SELECT entry_type, amount FROM other_cost_entries WHERE cost_item_id = $1`, [costId])).rows
      return rows.reduce((s, r) => s + (r.entry_type === 'offset' ? -Number(r.amount) : Number(r.amount)), 0)
    }
    expect(await sumEffective('ci-adj-untagged')).toBe(90)
    expect(await sumEffective('ci-adj-tagged')).toBe(90)
  })

  it('[Blocker #2 Regression] isolates April profit from May cross-month -10 delta, shows May net adjustment even with zero May executions, and conserves full-cycle total', async () => {
    const { pool } = await createRicherUnifiedCostEnv()

    await pool.query(`
      INSERT INTO executions (id, deal_id, sale_contract_id, execution_date, quantity, reference)
      VALUES ('ex-apr-1', 'deal-1', 'lc-sale-1', '2026-04-10', '10.000', 'EX-A1'),
             ('ex-apr-2', 'deal-1', 'lc-sale-1', '2026-04-11', '10.000', 'EX-A2');
      INSERT INTO other_cost_items (id, code, deal_id, cost_type, label, currency, allocation_scope, borne_by, own_entity_id, payee_party_id, gross_amount)
      VALUES ('ci-apr-may', 'BC-AM', 'deal-1', 'freight', '跨月实结运费', 'CNY', 'order_allocated', 'company', 'oe-1', 'carrier-1', '90.00');
      INSERT INTO other_cost_order_allocations (id, cost_item_id, legacy_execution_id, weight_ton, weight_source, allocated_amount)
      VALUES ('oca-am1', 'ci-apr-may', 'ex-apr-1', '10.0000', 'received_tonnage', '45.00'),
             ('oca-am2', 'ci-apr-may', 'ex-apr-2', '10.0000', 'received_tonnage', '45.00');
      INSERT INTO other_cost_allocation_ledger (id, cost_item_id, target_key, execution_id, deal_id, currency, effective_month, delta_amount, entry_kind, idempotency_key)
      VALUES ('l-a1', 'ci-apr-may', 'exec:ex-apr-1', 'ex-apr-1', 'deal-1', 'CNY', '2026-04', '50.00', 'initial', 'init'),
             ('l-a2', 'ci-apr-may', 'exec:ex-apr-2', 'ex-apr-2', 'deal-1', 'CNY', '2026-04', '50.00', 'initial', 'init'),
             ('l-m1', 'ci-apr-may', 'exec:ex-apr-1', 'ex-apr-1', 'deal-1', 'CNY', '2026-05', '-5.00', 'reconcile_delta', 'rec'),
             ('l-m2', 'ci-apr-may', 'exec:ex-apr-2', 'ex-apr-2', 'deal-1', 'CNY', '2026-05', '-5.00', 'reconcile_delta', 'rec');
    `)

    // Execution-month snapshot calculation for April MUST stay 50.00 per execution (excluding May -5.00!)
    const apr1Costs = await computeSameCurrencyOrderCostsForExecution(pool, {
      id: 'ex-apr-1',
      pactaFulfillmentLineId: null,
      quantity: '10.000',
      currency: 'CNY',
      executionMonth: '2026-04',
    })
    expect(apr1Costs.sameCurrencyFreightFen).toBe(5000n)

    const deal: TradeDeal = {
      id: 'deal-1', code: 'D-01', name: '跨月归组', productId: 'p1', productName: '薯条', category: '冻品',
      customerGroupId: 'g1', customerGroupName: '集团A', businessPortfolioId: null, businessPortfolioName: null,
      customerPartyId: 'cust-1', customerName: '客户A', ownerAuthUserId: 'fin-1',
      committedQuantity: null, executionStartDate: null, executionEndDate: null, currency: 'CNY', status: 'active',
      currentTermsVersion: 1, terms: [], createdAt: '2026-04-01T00:00:00Z', updatedAt: '2026-04-01T00:00:00Z',
    }
    const makeAprExec = (id: string, date: string): Execution => ({
      id, dealId: 'deal-1', purchaseContractId: null, purchaseContractRevisionId: null,
      saleContractId: 'lc-sale-1', saleContractRevisionId: null, termsVersion: 1,
      executionDate: date, quantity: '10.000', quantityUnit: '吨', reference: id,
      profitSnapshot: {
        id: `ps-${id}`, executionId: id, revision: 1, policyVersion: 'v1', termsVersion: 1,
        taxBasis: 'tax_inclusive', quantity: '10.000',
        revenueAmount: '200.00', purchaseCostAmount: '100.00', freightCostAmount: '50.00',
        allocatedDirectCostAmount: '0.00', contributionMarginAmount: '50.00', contributionMarginRate: '25.00',
        inputHash: 'h', createdAt: `${date}T00:00:00Z`,
      },
      createdAt: `${date}T00:00:00Z`,
    })
    const aprContexts = [makeAprExec('ex-apr-1', '2026-04-10'), makeAprExec('ex-apr-2', '2026-04-11')].map((execution) => ({
      execution, deal, currency: 'CNY' as const, quantityUnit: '吨',
      purchasePaymentDays: 10, salePaymentDays: 30, purchaseCashBaseDate: '2026-04-10', saleCashBaseDate: '2026-04-10',
    }))
    const costItem: OtherCostItem = {
      id: 'ci-apr-may', code: 'BC-AM', dealId: 'deal-1', contractId: 'lc-sale-1',
      costType: 'freight', label: '跨月实结运费', currency: 'CNY',
      allocationScope: 'order_allocated', borneBy: 'company',
      periodStart: null, periodEnd: null, expectedPaymentDate: '2026-05-15', notes: '',
      createdByAuthUserId: 'fin-1', createdAt: '2026-04-10T00:00:00Z', updatedAt: '2026-05-05T00:00:00Z',
      entries: [], estimatedAmount: '100.00', actualAmount: '90.00', offsetAmount: '100.00', effectiveAmount: '90.00', status: 'reconciled',
      allocationLedgerEntries: [
        { id: 'l-a1', costItemId: 'ci-apr-may', targetKey: 'exec:ex-apr-1', dispatchBatchId: null, fulfillmentLineId: null, executionId: 'ex-apr-1', dealId: 'deal-1', currency: 'CNY', effectiveMonth: '2026-04', deltaAmount: '50.00', entryKind: 'initial', sourceEntryId: null, sourceStatementId: null, sourceStatementRevision: null, createdAt: '2026-04-10T00:00:00Z' },
        { id: 'l-a2', costItemId: 'ci-apr-may', targetKey: 'exec:ex-apr-2', dispatchBatchId: null, fulfillmentLineId: null, executionId: 'ex-apr-2', dealId: 'deal-1', currency: 'CNY', effectiveMonth: '2026-04', deltaAmount: '50.00', entryKind: 'initial', sourceEntryId: null, sourceStatementId: null, sourceStatementRevision: null, createdAt: '2026-04-10T00:00:00Z' },
        { id: 'l-m1', costItemId: 'ci-apr-may', targetKey: 'exec:ex-apr-1', dispatchBatchId: null, fulfillmentLineId: null, executionId: 'ex-apr-1', dealId: 'deal-1', currency: 'CNY', effectiveMonth: '2026-05', deltaAmount: '-5.00', entryKind: 'reconcile_delta', sourceEntryId: null, sourceStatementId: null, sourceStatementRevision: null, createdAt: '2026-05-05T00:00:00Z' },
        { id: 'l-m2', costItemId: 'ci-apr-may', targetKey: 'exec:ex-apr-2', dispatchBatchId: null, fulfillmentLineId: null, executionId: 'ex-apr-2', dealId: 'deal-1', currency: 'CNY', effectiveMonth: '2026-05', deltaAmount: '-5.00', entryKind: 'reconcile_delta', sourceEntryId: null, sourceStatementId: null, sourceStatementRevision: null, createdAt: '2026-05-05T00:00:00Z' },
      ],
    }
    const allDealsById = new Map([[deal.id, deal]])
    const executionMonthById = new Map([['ex-apr-1', '2026-04'], ['ex-apr-2', '2026-04']])
    const executionDealIdById = new Map([['ex-apr-1', 'deal-1'], ['ex-apr-2', 'deal-1']])

    // 1. Query April (2026-04): MUST NOT pull in May's -10.00! Margin = 50 + 50 = 100.00
    const aprAnalytics = buildReportingAnalytics(aprContexts, [], [{ item: costItem, deal, quantityUnit: '吨' }], [], {
      month: '2026-04', allDealsById, executionMonthById, executionDealIdById,
    })
    expect(aprAnalytics.portfolio).toHaveLength(1)
    expect(aprAnalytics.portfolio[0]!.contributionMarginAmount).toBe('100.00')
    expect(aprAnalytics.portfolio[0]!.crossMonthCostAdjustmentAmount).toBeUndefined()

    // 2. Query May (2026-05) with ZERO May executions: MUST still emit adjustment row (-10.00 cost -> +10.00 margin)!
    const mayAnalytics = buildReportingAnalytics([], [], [{ item: costItem, deal, quantityUnit: '吨' }], [], {
      month: '2026-05', allDealsById, executionMonthById, executionDealIdById,
    })
    expect(mayAnalytics.portfolio).toHaveLength(1)
    expect(mayAnalytics.portfolio[0]!.dealId).toBe('deal-1')
    expect(mayAnalytics.portfolio[0]!.crossMonthCostAdjustmentAmount).toBe('-10.00')
    expect(mayAnalytics.portfolio[0]!.contributionMarginAmount).toBe('10.00')
    const maySummary = summarizeReportingOtherCostAdjustments([{ item: costItem, deal, quantityUnit: '吨' }], {
      month: '2026-05', allDealsById, executionMonthById, executionDealIdById,
    })
    expect(maySummary.totalCrossMonthDeltaByCurrency.get('CNY')?.toString(2)).toBe('-10.00')

    // 3. Full-cycle (no month filter): April 100.00 + May +10.00 = 110.00 (= 400 - 200 - 90)
    const fullAnalytics = buildReportingAnalytics(aprContexts, [], [{ item: costItem, deal, quantityUnit: '吨' }], [], {
      allDealsById, executionMonthById, executionDealIdById,
    })
    expect(fullAnalytics.portfolio[0]!.contributionMarginAmount).toBe('110.00')
    expect(fullAnalytics.portfolio[0]!.crossMonthCostAdjustmentAmount).toBe('-10.00')
  })

  it('[Blocker #3 Regression] confirms pre-migration legacy freight_order draft statement and re-confirms reopened legacy freight_order statement while preserving legacy row keys', async () => {
    const { pool, repo } = await createRicherUnifiedCostEnv()

    await pool.query(`
      INSERT INTO executions (id, deal_id, sale_contract_id, execution_date, quantity, reference)
      VALUES ('ex-lg1', 'deal-1', 'lc-sale-1', '2026-04-10', '10.000', 'EX-LG1'),
             ('ex-lg2', 'deal-1', 'lc-sale-1', '2026-04-11', '10.000', 'EX-LG2');
      INSERT INTO freight_orders (id, carrier_party_id, reference, amount, currency, borne_by, expected_payment_date)
      VALUES ('fo-draft-1', 'carrier-1', 'FRT-DR', '300.00', 'CNY', 'company', '2026-04-30'),
             ('fo-reopen-1', 'carrier-1', 'FRT-RO', '500.00', 'CNY', 'company', '2026-04-30');
      INSERT INTO freight_allocations (id, freight_order_id, execution_id, amount, basis, weight_value)
      VALUES ('fa-lg1', 'fo-draft-1', 'ex-lg1', '300.00', 'received_tonnage', '10.0000'),
             ('fa-lg2', 'fo-reopen-1', 'ex-lg2', '500.00', 'received_tonnage', '10.0000');
    `)

    // Pre-migration: create ONE draft statement and ONE confirmed statement using legacy `freight_order` keys
    const draftStmt = await repo.createStatement(financeActor, {
      direction: 'payable', ownEntityId: 'oe-1', partyId: 'carrier-1', currency: 'CNY',
      periodStart: '2026-04-01', periodEnd: '2026-04-15',
      lines: [{ sourceType: 'freight_order', sourceId: 'fo-draft-1' }],
    })
    const confirmedStmt = await repo.createStatement(financeActor, {
      direction: 'payable', ownEntityId: 'oe-1', partyId: 'carrier-1', currency: 'CNY',
      periodStart: '2026-04-16', periodEnd: '2026-04-30',
      lines: [{ sourceType: 'freight_order', sourceId: 'fo-reopen-1' }],
    })
    await repo.confirmStatement(financeActor, confirmedStmt.id, { idempotencyKey: 'pre-mig-cfm', reason: '迁前确认' })

    // Run migration to unified business costs
    const mig = await migrateLegacyFreightToBusinessCosts(pool, { actorAuthUserId: 'sys-mig' })
    expect(mig.migratedFreightOrders).toBe(2)

    const draftMigratedId = (await pool.query<{ id: string }>(`SELECT id FROM other_cost_items WHERE legacy_freight_order_id = 'fo-draft-1'`)).rows[0]!.id
    const reopenMigratedId = (await pool.query<{ id: string }>(`SELECT id FROM other_cost_items WHERE legacy_freight_order_id = 'fo-reopen-1'`)).rows[0]!.id

    // A. Confirm pre-migration draft statement -> MUST succeed without "源单已失效" and preserve freight_order key!
    await repo.confirmStatement(financeActor, draftStmt.id, { idempotencyKey: 'post-mig-cfm-draft', reason: '迁后确认旧草稿' })
    const draftLine = (
      await pool.query<{ source_type: string; source_id: string; canonical_source_key: string }>(
        `SELECT source_type, source_id, canonical_source_key FROM ar_ap_statement_lines WHERE statement_id = $1 AND revision_number = 0`,
        [draftStmt.id],
      )
    ).rows[0]!
    expect(draftLine.source_type).toBe('freight_order')
    expect(draftLine.source_id).toBe('fo-draft-1')
    expect(draftLine.canonical_source_key).toBe(`other_cost_item:${draftMigratedId}`)

    // B. Reopen pre-migration confirmed statement -> edit adjustment to 480.00 -> re-confirm!
    await repo.reopenStatement(financeActor, confirmedStmt.id, '重核运费')
    await repo.updateStatement(financeActor, confirmedStmt.id, {
      lines: [{ sourceType: 'freight_order', sourceId: 'fo-reopen-1', adjustmentAmount: '-20.00', adjustmentReason: '核减20元' }],
    })
    await repo.confirmStatement(financeActor, confirmedStmt.id, { idempotencyKey: 'post-mig-recfm', reason: '重核再确认' })

    const reopenedLine = (
      await pool.query<{ source_type: string; source_id: string; canonical_source_key: string; confirmed_line_amount: string }>(
        `SELECT source_type, source_id, canonical_source_key, confirmed_line_amount FROM ar_ap_statement_lines WHERE statement_id = $1 AND revision_number = 0`,
        [confirmedStmt.id],
      )
    ).rows[0]!
    expect(reopenedLine.source_type).toBe('freight_order')
    expect(reopenedLine.source_id).toBe('fo-reopen-1')
    expect(reopenedLine.canonical_source_key).toBe(`other_cost_item:${reopenMigratedId}`)
    expect(Number(reopenedLine.confirmed_line_amount)).toBe(480)

    // Cost item effective total reflects 480.00 cleanly!
    const entryRows = (await pool.query<{ entry_type: string; amount: string }>(`SELECT entry_type, amount FROM other_cost_entries WHERE cost_item_id = $1`, [reopenMigratedId])).rows
    const eff = entryRows.reduce((s, r) => s + (r.entry_type === 'offset' ? -Number(r.amount) : Number(r.amount)), 0)
    expect(eff).toBe(480)
  })
})
