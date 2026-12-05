import ExcelJS from 'exceljs'
import { DataType, newDb } from 'pg-mem'
import type { Pool } from 'pg'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
import { ArApOpeningImportService } from './arApOpeningImport.js'
import { ArApRepository } from './arApRepository.js'
import { ensureArApSchema } from './arApSchemaBootstrap.js'
import { createApp } from './createApp.js'
import { MemoryDocumentStorage } from './documentStorage.js'
import type { RicherActor } from './domain.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { PostgresProfileRepository } from './profileRepository.js'

const financeActor: RicherActor = {
  authUserId: 'fin-1',
  username: 'finance',
  displayName: '财务主管',
  role: 'finance',
  isPlatformAdmin: false,
}

const salesActor: RicherActor = {
  authUserId: 'sales-1',
  username: 'sales',
  displayName: '业务员',
  role: 'sales',
  isPlatformAdmin: false,
}

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0s0AAAAASUVORK5CYII='

async function createArApTestEnv() {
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

  // Minimal Richer tables required by AR/AP engine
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
    CREATE TABLE trade_deals (id text PRIMARY KEY, code text NOT NULL, owner_auth_user_id text NOT NULL, status text NOT NULL DEFAULT 'active');
    CREATE TABLE documents (id text PRIMARY KEY, storage_key text NOT NULL, sha256 text NOT NULL, file_name text NOT NULL);
    CREATE TABLE legal_contracts (
      id text PRIMARY KEY, folio_contract_id text, deal_id text REFERENCES trade_deals(id), direction text NOT NULL,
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
      quantity numeric(18,3), quantity_unit text, pricing_mode text, tax_basis text, tax_rate numeric(5,2),
      payment_days integer
    );
    CREATE TABLE execution_bases (
      id text PRIMARY KEY, contract_revision_id text, quantity numeric(18,3), quantity_unit text
    );
    CREATE TABLE price_intervals (
      id text PRIMARY KEY, basis_id text NOT NULL, contract_revision_id text, currency text,
      pricing_mode text NOT NULL DEFAULT 'unit_price', unit_price numeric(18,6), total_amount numeric(18,2),
      tax_basis text, tax_rate numeric(5,2), payment_days integer
    );
    CREATE TABLE executions (
      id text PRIMARY KEY, deal_id text, purchase_contract_id text, sale_contract_id text,
      purchase_contract_revision_id text, sale_contract_revision_id text,
      purchase_execution_basis_id text, sale_execution_basis_id text,
      purchase_price_interval_id text, sale_price_interval_id text,
      purchase_contract_line_id text, sale_contract_line_id text,
      pacta_fulfillment_line_id text, pacta_purchase_allocation_id text, pacta_sale_allocation_id text,
      pacta_vehicle_group_id text, pacta_batch_code text, pacta_vehicle_group_code text,
      product_id text, ordered_quantity numeric(18,3), pickup_quantity numeric(18,3),
      received_quantity numeric(18,3), quantity_unit text, unit_weight_kg numeric(18,4),
      settlement_qty_status text, execution_date date NOT NULL, actual_received_date date, pickup_date date,
      quantity numeric(18,3) NOT NULL, reference text NOT NULL DEFAULT '',
      variance_resolved_amount_item_id text
    );
    CREATE TABLE profit_snapshots (
      id text PRIMARY KEY, execution_id text NOT NULL, revenue_amount numeric(18,2) NOT NULL,
      purchase_cost_amount numeric(18,2) NOT NULL
    );
    CREATE TABLE freight_orders (
      id text PRIMARY KEY, carrier_party_id text NOT NULL, reference text NOT NULL,
      amount numeric(18,2) NOT NULL, currency text NOT NULL DEFAULT 'CNY', borne_by text NOT NULL DEFAULT 'company',
      expected_payment_date date, pacta_vehicle_group_id text, pacta_vehicle_group_code text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE freight_allocations (id text PRIMARY KEY, freight_order_id text NOT NULL, execution_id text NOT NULL);
    CREATE TABLE contract_amount_items (
      id text PRIMARY KEY, contract_id text NOT NULL, financial_effect text NOT NULL,
      amount numeric(18,2) NOT NULL, currency text NOT NULL, occurred_on date NOT NULL,
      expected_payment_date date, reason text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'confirmed'
    );
    CREATE TABLE settlement_periods (
      id text PRIMARY KEY, direction text NOT NULL CHECK (direction IN ('receivable', 'payable')),
      legal_contract_id text, period_start date NOT NULL, period_end date NOT NULL, status text NOT NULL
    );
    CREATE TABLE settlement_revisions (id text PRIMARY KEY, period_id text NOT NULL);
    CREATE TABLE settlement_lines (id text PRIMARY KEY, revision_id text NOT NULL, execution_id text NOT NULL);
    CREATE TABLE audit_events (
      id text PRIMARY KEY, action text NOT NULL, actor_auth_user_id text NOT NULL,
      target_type text NOT NULL, target_id text NOT NULL, reason text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `)

  await ensureArApSchema(rawPool)

  // Seed master data
  await rawPool.query(`
    INSERT INTO own_entities (id, name, tax_id) VALUES ('own-1', '广荟食品有限公司', '91310000111111111A');
    INSERT INTO parties (id, name, tax_id) VALUES
      ('party-sxh', '顺新晖（东莞）供应链管理有限公司', '91441900222222222B'),
      ('party-sup', '南侨食品集团股份有限公司', '91310000333333333C');
    INSERT INTO products (id, code, name) VALUES ('prod-1', 'FP-000001', '牛油');
    INSERT INTO trade_deals (id, code, owner_auth_user_id) VALUES ('deal-1', 'TD-0001', 'sales-1');
    INSERT INTO folio.records (id, kind, code, fields) VALUES ('f-prod-1', 'products', 'FP-000001', '{}'::jsonb);
    INSERT INTO pacta.dispatch_batches (id, code) VALUES ('batch-1', 'PD-000001'), ('batch-2', 'PD-000002');
    INSERT INTO pacta.fulfillment_lines (id, dispatch_batch_id, line_no, product_id, ordered_box_qty, received_box_qty, receipt_status)
      VALUES
        ('line-1', 'batch-1', 1, 'f-prod-1', 100, 100, 'received'),
        ('line-2', 'batch-2', 1, 'f-prod-1', 200, 200, 'received');
    INSERT INTO legal_contracts (
      id, deal_id, direction, own_entity_id, party_id, currency, pricing_mode,
      unit_price, quantity_unit, tax_basis, tax_rate, payment_days, quota_deduction_basis, owner_auth_user_id
    ) VALUES
      ('lc-sale-1', 'deal-1', 'sale', 'own-1', 'party-sxh', 'CNY', 'unit_price', 1.00, '箱', 'tax_inclusive', 13, 30, 'outbound', 'sales-1'),
      ('lc-sale-2', 'deal-1', 'sale', 'own-1', 'party-sxh', 'CNY', 'unit_price', 1.00, '箱', 'tax_inclusive', 13, 30, 'received', 'sales-1'),
      ('lc-sale-notax', 'deal-1', 'sale', 'own-1', 'party-sxh', 'CNY', 'unit_price', 10.00, '箱', 'tax_exclusive', NULL, 30, 'received', 'sales-1'),
      ('lc-sale-usd', 'deal-1', 'sale', 'own-1', 'party-sxh', 'USD', 'unit_price', 10.00, '箱', 'tax_inclusive', 0, 30, 'received', 'sales-1'),
      ('lc-buy-1', 'deal-1', 'purchase', 'own-1', 'party-sup', 'CNY', 'unit_price', 0.80, '箱', 'tax_inclusive', 13, 15, 'auto_direction', 'sales-1');
  `)

  const repo = new ArApRepository(rawPool)
  const openingService = new ArApOpeningImportService(rawPool, repo)
  return { pool: rawPool, repo, openingService }
}

async function buildExcelBuffer(rows: Array<Array<string | number | null>>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Sheet2')
  ws.addRow([
    '序号',
    '单据状态',
    '单据日期',
    '单据编号',
    '客户',
    '已核销收款',
    '未核销收款',
    '开票金额',
    '未开票金额',
    '发票号码',
    '商品编码',
    '商品名称',
    '关联销售订单号',
    '关联销售退货单号',
  ])
  for (const r of rows) ws.addRow(r)
  const arrayBuf = await wb.xlsx.writeBuffer()
  return Buffer.from(arrayBuf)
}

describe('Richer AR/AP full lifecycle & Stage 2 redlines', () => {
  it('P0-2: evaluates tax-inclusive billable amounts independently from profit_snapshots, honors receipt & tax basis, skips unilateral sides, and deducts returns only once', async () => {
    const { pool, repo } = await createArApTestEnv()

    await pool.query(`
      UPDATE pacta.fulfillment_lines SET received_box_qty = 90, receipt_status = 'partial_return' WHERE id = 'line-1';
      UPDATE pacta.fulfillment_lines SET received_box_qty = NULL, receipt_status = 'pending_receipt' WHERE id = 'line-2';
      -- 1) Outbound-basis sale contract with return: picked up 100, received 90 -> billable MUST be 90.00 (NOT profit_snapshot 100.00!)
      INSERT INTO executions (
        id, deal_id, sale_contract_id, pacta_fulfillment_line_id, product_id,
        ordered_quantity, pickup_quantity, received_quantity, settlement_qty_status,
        execution_date, actual_received_date, quantity, reference, variance_resolved_amount_item_id
      ) VALUES (
        'exec-ret', 'deal-1', 'lc-sale-1', 'line-1', 'prod-1',
        100, 100, 90, 'actual_received', '2026-06-01', '2026-06-02', 100, 'PD-RET', 'cai-dup'
      );
      -- Deliberately stale/divergent profit_snapshot to prove we NEVER read profit_snapshots
      INSERT INTO profit_snapshots (id, execution_id, revenue_amount, purchase_cost_amount) VALUES ('ps-1', 'exec-ret', 999.99, 0.00);
      -- Variance amount item already reflected in received_quantity -> MUST NOT be double-deducted!
      INSERT INTO contract_amount_items (id, contract_id, financial_effect, amount, currency, occurred_on, reason)
        VALUES ('cai-dup', 'lc-sale-1', 'decrease_receivable', 10.00, 'CNY', '2026-06-02', '退货扣款');

      -- 2) In-transit sale without actual receipt -> billableAmount MUST be null (pending_receipt), NOT 0!
      INSERT INTO executions (
        id, deal_id, sale_contract_id, pacta_fulfillment_line_id, product_id,
        ordered_quantity, pickup_quantity, received_quantity, settlement_qty_status,
        execution_date, quantity, reference
      ) VALUES (
        'exec-transit', 'deal-1', 'lc-sale-2', 'line-2', 'prod-1',
        50, 50, NULL, 'estimated_in_transit', '2026-06-03', 50, 'PD-TRANSIT'
      );

      -- 3) Tax-exclusive sale missing taxRate -> billableAmount MUST be null (pending_tax_rate)
      INSERT INTO executions (
        id, deal_id, sale_contract_id, product_id, received_quantity, settlement_qty_status,
        execution_date, quantity, reference
      ) VALUES (
        'exec-notax', 'deal-1', 'lc-sale-notax', 'prod-1', 10, 'actual_received',
        '2026-06-04', 10, 'PD-NOTAX'
      );

      -- 4) Unilateral purchase only -> MUST NOT generate any receivable source!
      INSERT INTO executions (
        id, deal_id, purchase_contract_id, product_id, pickup_quantity,
        execution_date, quantity, reference
      ) VALUES (
        'exec-buy-only', 'deal-1', 'lc-buy-1', 'prod-1', 100,
        '2026-06-05', 100, 'PD-BUY-ONLY'
      );
    `)

    const recSources = await repo.listBillableSources(financeActor, { direction: 'receivable' })
    const retRow = recSources.find((r) => r.valuation.sourceId === 'exec-ret')
    expect(retRow?.effectiveBillableAmount).toBe('90.00')
    expect(retRow?.valuation.valuationStatus).toBe('ready')

    // Variance amount item already absorbed by received_quantity must NOT show up as a second deduction source
    expect(recSources.find((r) => r.valuation.sourceId === 'cai-dup')).toBeUndefined()

    const transitRow = recSources.find((r) => r.valuation.sourceId === 'exec-transit')
    expect(transitRow?.effectiveBillableAmount).toBeNull()
    expect(transitRow?.valuation.valuationStatus).toBe('pending_receipt')

    const noTaxRow = recSources.find((r) => r.valuation.sourceId === 'exec-notax')
    expect(noTaxRow?.effectiveBillableAmount).toBeNull()
    expect(noTaxRow?.valuation.valuationStatus).toBe('pending_tax_rate')

    // Unilateral purchase has NO receivable entry
    expect(recSources.find((r) => r.valuation.sourceId === 'exec-buy-only')).toBeUndefined()

    // Unilateral purchase DOES have payable entry = 100 * 0.80 = 80.00
    const paySources = await repo.listBillableSources(financeActor, { direction: 'payable' })
    const buyRow = paySources.find((r) => r.valuation.sourceId === 'exec-buy-only')
    expect(buyRow?.effectiveBillableAmount).toBe('80.00')
  })

  it('P0-3 & 2A: blocks double-path over-settlement (pre-pay 40 + 100 invoice => cap 60), enforces zero-balance settled rule, supports 2A explicit breakdown, red credit, and refunds', async () => {
    const { pool, repo } = await createArApTestEnv()

    await pool.query(`
      INSERT INTO executions (id, deal_id, sale_contract_id, pacta_fulfillment_line_id, product_id, received_quantity, settlement_qty_status, execution_date, quantity, reference) VALUES
        ('exec-100', 'deal-1', 'lc-sale-1', 'line-1', 'prod-1', 100, 'actual_received', '2026-07-01', 100, 'ORD-100'),
        ('exec-200', 'deal-1', 'lc-sale-2', 'line-2', 'prod-1', 200, 'actual_received', '2026-07-02', 200, 'ORD-200'),
        ('exec-usd', 'deal-1', 'lc-sale-usd', NULL, 'prod-1', 10, 'actual_received', '2026-07-02', 10, 'ORD-USD');
    `)

    // --- Scenario A (P0-3 Example 1): 100 CNY order pre-settled 40 directly, then invoiced 100 ---
    await repo.createPayment(financeActor, {
      idempotencyKey: 'pay-pre-40',
      direction: 'receivable',
      paymentKind: 'regular',
      paymentDate: '2026-07-03',
      ownEntityId: 'own-1',
      partyId: 'party-sxh',
      currency: 'CNY',
      totalAmount: '40.00',
      allocations: [{ targetKind: 'source_direct', sourceType: 'execution_sale', sourceId: 'exec-100', allocatedAmount: '40.00' }],
    })

    const inv100 = await repo.createInvoice(financeActor, {
      idempotencyKey: 'inv-100',
      direction: 'receivable',
      invoiceKind: 'vat_digital_special',
      invoiceNumber: '26312000000000000001',
      issueDate: '2026-07-05',
      ownEntityId: 'own-1',
      partyId: 'party-sxh',
      currency: 'CNY',
      totalAmount: '100.00',
      allocations: [{ allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: 'exec-100', allocatedAmount: '100.00' }],
    })

    // Attempting to collect 100.00 or even 60.01 against inv100 MUST fail with 409!
    await expect(
      repo.createPayment(financeActor, {
        idempotencyKey: 'pay-over-61',
        direction: 'receivable',
        paymentDate: '2026-07-06',
        ownEntityId: 'own-1',
        partyId: 'party-sxh',
        currency: 'CNY',
        totalAmount: '60.01',
        allocations: [{ targetKind: 'invoice', invoiceId: inv100.id, allocatedAmount: '60.01' }],
      }),
    ).rejects.toThrow(/超出可收付上限/)

    // Collecting exact 60.00 succeeds and brings remaining claim to 0.00 -> settled!
    const pay60 = await repo.createPayment(financeActor, {
      idempotencyKey: 'pay-exact-60',
      direction: 'receivable',
      paymentDate: '2026-07-06',
      ownEntityId: 'own-1',
      partyId: 'party-sxh',
      currency: 'CNY',
      totalAmount: '60.00',
      allocations: [{ targetKind: 'invoice', invoiceId: inv100.id, allocatedAmount: '60.00' }],
    })

    // Idempotency replay with same key & payload returns same payment; different payload throws 409
    const replayed = await repo.createPayment(financeActor, {
      idempotencyKey: 'pay-exact-60',
      direction: 'receivable',
      paymentDate: '2026-07-06',
      ownEntityId: 'own-1',
      partyId: 'party-sxh',
      currency: 'CNY',
      totalAmount: '60.00',
      allocations: [{ targetKind: 'invoice', invoiceId: inv100.id, allocatedAmount: '60.00' }],
    })
    expect(replayed.id).toBe(pay60.id)

    await expect(
      repo.createPayment(financeActor, {
        idempotencyKey: 'pay-exact-60',
        direction: 'receivable',
        paymentDate: '2026-07-07',
        ownEntityId: 'own-1',
        partyId: 'party-sxh',
        currency: 'CNY',
        totalAmount: '50.00',
      }),
    ).rejects.toThrow(/Idempotency-Key/)

    // Check Pacta projection for line-1 is now settled
    const proj1 = (
      await pool.query(`SELECT invoice_status, settlement_status, is_locked FROM pacta.order_finance_status_projections WHERE target_id = 'line-1' AND direction = 'receivable'`)
    ).rows[0]
    expect(proj1).toEqual({ invoice_status: 'invoiced', settlement_status: 'settled', is_locked: true })

    // --- Scenario B (2A Example 2): 200 CNY order invoiced only 60 CNY and collected 60 CNY -> MUST NOT be settled! ---
    const inv60 = await repo.createInvoice(financeActor, {
      idempotencyKey: 'inv-200-part60',
      direction: 'receivable',
      invoiceKind: 'vat_digital_special',
      invoiceNumber: '26312000000000000002',
      issueDate: '2026-07-07',
      ownEntityId: 'own-1',
      partyId: 'party-sxh',
      currency: 'CNY',
      totalAmount: '60.00',
      allocations: [{ allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: 'exec-200', allocatedAmount: '60.00' }],
    })
    const payPart60 = await repo.createPayment(financeActor, {
      idempotencyKey: 'pay-200-part60',
      direction: 'receivable',
      paymentDate: '2026-07-08',
      ownEntityId: 'own-1',
      partyId: 'party-sxh',
      currency: 'CNY',
      totalAmount: '60.00',
      allocations: [{ targetKind: 'invoice', invoiceId: inv60.id, allocatedAmount: '60.00' }],
    })
    const inv60Fresh = await repo.getInvoice(financeActor, inv60.id)
    expect(inv60Fresh.status).toBe('settled') // invoice itself is collected
    const proj2 = (
      await pool.query(`SELECT invoice_status, settlement_status FROM pacta.order_finance_status_projections WHERE target_id = 'line-2' AND direction = 'receivable'`)
    ).rows[0]
    expect(proj2).toEqual({ invoice_status: 'partially_invoiced', settlement_status: 'partially_settled' })

    // --- Scenario C (P0-3): Refund against settled payment reduces settled amount & restores claim ---
    await repo.createPayment(financeActor, {
      idempotencyKey: 'refund-20',
      direction: 'receivable',
      paymentKind: 'refund',
      originalPaymentId: payPart60.id,
      refundTargetAllocationId: payPart60.allocations[0]!.id,
      paymentDate: '2026-07-09',
      ownEntityId: 'own-1',
      partyId: 'party-sxh',
      currency: 'CNY',
      totalAmount: '20.00',
    })
    const inv60AfterRefund = await repo.getInvoice(financeActor, inv60.id)
    expect(inv60AfterRefund.settledAmount).toBe('40.00')
    expect(inv60AfterRefund.status).toBe('partially_settled')

    // --- Scenario D (P0-3): Red credit invoice offsetting inv60 by -20.00 (remaining net 40.00 == settled 40.00) ---
    await repo.createInvoice(financeActor, {
      idempotencyKey: 'red-20',
      direction: 'receivable',
      invoiceNature: 'red_credit',
      originalInvoiceId: inv60.id,
      invoiceKind: 'vat_digital_special',
      invoiceNumber: '26312000000000000003',
      issueDate: '2026-07-10',
      ownEntityId: 'own-1',
      partyId: 'party-sxh',
      currency: 'CNY',
      totalAmount: '-20.00',
      allocations: [{ allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: 'exec-200', allocatedAmount: '-20.00' }],
    })
    const inv60AfterRed = await repo.getInvoice(financeActor, inv60.id)
    expect(inv60AfterRed.effectiveNetAmount).toBe('40.00')
    expect(inv60AfterRed.status).toBe('settled')

    // --- Scenario E: Cross-currency isolation ---
    await expect(
      repo.createInvoice(financeActor, {
        idempotencyKey: 'inv-cross-cur',
        direction: 'receivable',
        invoiceKind: 'overseas_commercial',
        invoiceNumber: 'USD-INV-001',
        issueDate: '2026-07-10',
        ownEntityId: 'own-1',
        partyId: 'party-sxh',
        currency: 'CNY',
        totalAmount: '100.00',
        allocations: [{ allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: 'exec-usd', allocatedAmount: '100.00' }],
      }),
    ).rejects.toThrow(/币种与发票不一致/)
  })

  it('P1-1: blocks backdating into closed periods, allows current-period collection of older invoices while preserving asOfDate balance, and deduplicates legacy settlements', async () => {
    const { pool, repo } = await createArApTestEnv()

    await pool.query(`
      INSERT INTO executions (id, deal_id, sale_contract_id, pacta_fulfillment_line_id, product_id, received_quantity, settlement_qty_status, execution_date, quantity, reference) VALUES
        ('exec-p1', 'deal-1', 'lc-sale-1', 'line-1', 'prod-1', 100, 'actual_received', '2026-08-10', 100, 'ORD-P1'),
        ('exec-legacy', 'deal-1', 'lc-sale-2', 'line-2', 'prod-1', 200, 'actual_received', '2026-08-15', 200, 'ORD-LEG');
      INSERT INTO settlement_periods (id, direction, legal_contract_id, period_start, period_end, status)
        VALUES ('sp-old', 'receivable', 'lc-sale-2', '2026-08-01', '2026-08-31', 'confirmed');
      INSERT INTO settlement_revisions (id, period_id) VALUES ('sr-old', 'sp-old');
      INSERT INTO settlement_lines (id, revision_id, execution_id) VALUES ('sl-old', 'sr-old', 'exec-legacy');
    `)

    // Legacy settlement deduplication blocks adding exec-legacy to new statement
    await expect(
      repo.createStatement(financeActor, {
        direction: 'receivable',
        ownEntityId: 'own-1',
        partyId: 'party-sxh',
        currency: 'CNY',
        periodStart: '2026-08-01',
        periodEnd: '2026-08-31',
        lines: [{ sourceType: 'execution_sale', sourceId: 'exec-legacy' }],
      }),
    ).rejects.toThrow(/历史结算期间/)

    // Create & confirm August statement for exec-p1
    const stmt = await repo.createStatement(financeActor, {
      direction: 'receivable',
      ownEntityId: 'own-1',
      partyId: 'party-sxh',
      currency: 'CNY',
      periodStart: '2026-08-01',
      periodEnd: '2026-08-31',
      lines: [{ sourceType: 'execution_sale', sourceId: 'exec-p1' }],
    })
    await repo.confirmStatement(financeActor, stmt.id, { idempotencyKey: 'confirm-aug' })

    // Post invoice in open period (September) against August statement
    const inv = await repo.createInvoice(financeActor, {
      idempotencyKey: 'inv-sep',
      direction: 'receivable',
      invoiceKind: 'vat_digital_special',
      invoiceNumber: '26312000000000000088',
      issueDate: '2026-09-02',
      ownEntityId: 'own-1',
      partyId: 'party-sxh',
      currency: 'CNY',
      totalAmount: '100.00',
      allocations: [{ allocationMode: 'statement_line', statementId: stmt.id }],
    })

    // Backdating payment into closed August period MUST fail with 409!
    await expect(
      repo.createPayment(financeActor, {
        idempotencyKey: 'pay-backdated-aug',
        direction: 'receivable',
        paymentDate: '2026-08-25',
        ownEntityId: 'own-1',
        partyId: 'party-sxh',
        currency: 'CNY',
        totalAmount: '100.00',
        allocations: [{ targetKind: 'invoice', invoiceId: inv.id, allocatedAmount: '100.00' }],
      }),
    ).rejects.toThrow(/已确认关账对账单/)

    // Collecting in current open period (September) succeeds!
    const paySep = await repo.createPayment(financeActor, {
      idempotencyKey: 'pay-open-sep',
      direction: 'receivable',
      paymentDate: '2026-09-10',
      ownEntityId: 'own-1',
      partyId: 'party-sxh',
      currency: 'CNY',
      totalAmount: '100.00',
      allocations: [{ targetKind: 'invoice', invoiceId: inv.id, allocatedAmount: '100.00' }],
    })

    // Backdating reversal into closed August period MUST fail with 409!
    await expect(
      repo.reversePaymentAllocation(financeActor, paySep.allocations[0]!.id, {
        reason: '测试倒填反核销',
        effectiveDate: '2026-08-20',
      }),
    ).rejects.toThrow(/已确认关账对账单/)

    // Historical asOfDate = 2026-09-05 still shows 100.00 uncollected (before 2026-09-10 payment)
    const invAsOf05 = (await repo.listInvoices(financeActor, { asOfDate: '2026-09-05' })).find((i) => i.id === inv.id)
    expect(invAsOf05?.settledAmount).toBe('0.00')
    expect(invAsOf05?.remainingAmount).toBe('100.00')
  })

  it('3B & P1-2: blocks unmatched ERP Excel rows, validates F+G=H+I, preserves pending_verification issueDate/totalAmount, blocks reordered duplicates, excludes opening carry-forward from bank flow, and reverts cleanly', async () => {
    const { pool, repo, openingService } = await createArApTestEnv()

    // Explicit 0 cells pass F+G=H+I normally; blank cells remain unknown and block submission!
    const blankRows = [
      [126, '未收款 > 全部开票', '2026-10-01', 'XSCKD20260930055', '顺新晖（东莞）供应链管理有限公司', null, 118300, 118300, null, '26312000006285410176', 'SP00004', '牛油', null, null],
    ]
    const blankBuf = await buildExcelBuffer(blankRows)
    const blankPreview = await openingService.previewImport(financeActor, {
      direction: 'receivable',
      ownEntityId: 'own-1',
      currency: 'CNY',
      cutoffDate: '2026-10-01',
      fileName: 'blank-unknown.xlsx',
      fileBuffer: blankBuf,
    })
    expect(blankPreview.canCommit).toBe(false)
    expect(blankPreview.rows[0]!.settledPaidRaw).toBeNull()
    expect(blankPreview.rows[0]!.uninvoicedRaw).toBeNull()
    expect(blankPreview.rows[0]!.effectiveDocTotal).toBeNull()
    expect(blankPreview.rows[0]!.errors.some((e) => e.includes('空白单元格保持未知'))).toBe(true)

    const sampleRows = [
      [126, '未收款 > 全部开票', '2026-10-01', 'XSCKD20260930055', '顺新晖（东莞）供应链管理有限公司', 0, 118300, 118300, 0, '26312000006285410176', 'SP00004', '牛油', null, null],
      [127, '未收款 > 全部开票', '2026-10-01', 'XSCKD20260930054', '顺新晖（东莞）供应链管理有限公司', 11140, 200000, 211140, 0, '26312000006285410176', 'SP00004', '牛油', null, null],
      [128, '未收款 > 全部开票', '2026-10-01', 'XSCKD20260930053', '顺新晖（东莞）供应链管理有限公司', 0, 499628.4, 499628.4, 0, '26312000006285410176', 'SP00004', '牛油', null, null],
    ]
    const excelBuf = await buildExcelBuffer(sampleRows)

    // 3B: Before historical orders exist in DB, preview MUST block every unmatched row and refuse commit!
    const blockedPreview = await openingService.previewImport(financeActor, {
      direction: 'receivable',
      ownEntityId: 'own-1',
      currency: 'CNY',
      cutoffDate: '2026-10-01',
      fileName: '合同管理 财务需求(1).xlsx',
      fileBuffer: excelBuf,
    })
    expect(blockedPreview.canCommit).toBe(false)
    expect(blockedPreview.unmatchedRows).toBe(3)
    await expect(
      openingService.commitImport(financeActor, {
        idempotencyKey: 'open-blocked',
        direction: 'receivable',
        ownEntityId: 'own-1',
        currency: 'CNY',
        cutoffDate: '2026-10-01',
        fileName: '合同管理 财务需求(1).xlsx',
        fileBuffer: excelBuf,
      }),
    ).rejects.toThrow(/预检未通过/)

    // P1-2: Bad horizontal equation F+G != H+I MUST be blocked
    const badEqBuf = await buildExcelBuffer([
      [126, '未收款', '2026-10-01', 'XSCKD20260930055', '顺新晖（东莞）供应链管理有限公司', 100, 200, 250, 0, '26312000006285410176', 'SP00004', '牛油', null, null],
    ])
    const badEqPreview = await openingService.previewImport(financeActor, {
      direction: 'receivable',
      ownEntityId: 'own-1',
      currency: 'CNY',
      cutoffDate: '2026-10-01',
      fileName: 'bad.xlsx',
      fileBuffer: badEqBuf,
    })
    expect(badEqPreview.canCommit).toBe(false)
    expect(badEqPreview.rows[0]!.errors.some((e) => e.includes('横向勾稽不平'))).toBe(true)

    // Now seed the 3 historical orders (with contracts) matching ERP doc numbers (3B satisfied!)
    await pool.query(`
      INSERT INTO executions (id, deal_id, sale_contract_id, pacta_fulfillment_line_id, product_id, received_quantity, settlement_qty_status, execution_date, quantity, reference) VALUES
        ('exec-055', 'deal-1', 'lc-sale-1', 'line-1', 'prod-1', 118300, 'actual_received', '2026-09-30', 118300, 'XSCKD20260930055'),
        ('exec-054', 'deal-1', 'lc-sale-1', 'line-2', 'prod-1', 211140, 'actual_received', '2026-09-30', 211140, 'XSCKD20260930054'),
        ('exec-053', 'deal-1', 'lc-sale-2', NULL, 'prod-1', 499628.4, 'actual_received', '2026-09-30', 499628.4, 'XSCKD20260930053');
    `)

    const okPreview = await openingService.previewImport(financeActor, {
      direction: 'receivable',
      ownEntityId: 'own-1',
      currency: 'CNY',
      cutoffDate: '2026-10-01',
      fileName: '合同管理 财务需求(1).xlsx',
      fileBuffer: excelBuf,
    })
    expect(okPreview.canCommit).toBe(true)
    expect(okPreview.invoiceGroups).toHaveLength(1)
    expect(okPreview.invoiceGroups[0]!.importedAllocatedSum).toBe('829068.40')
    expect(okPreview.invoiceGroups[0]!.issueDateStatus).toBe('pending_verification')
    expect(okPreview.invoiceGroups[0]!.totalAmountStatus).toBe('pending_verification')
    // Explicit 0 cells preserved accurately
    expect(okPreview.rows[0]!.settledPaidRaw).toBe('0.00')
    expect(okPreview.rows[0]!.uninvoicedRaw).toBe('0.00')

    const committed = await openingService.commitImport(financeActor, {
      idempotencyKey: 'open-commit-1',
      direction: 'receivable',
      ownEntityId: 'own-1',
      currency: 'CNY',
      cutoffDate: '2026-10-01',
      fileName: '合同管理 财务需求(1).xlsx',
      fileBuffer: excelBuf,
    })
    expect(committed.status).toBe('committed')
    expect(committed.summary.createdInvoiceCount).toBe(1)
    expect(committed.summary.createdAllocationCount).toBe(3)
    expect(committed.summary.createdOpeningPaymentCount).toBe(1)

    // Verify opening invoice has NULL issueDate & NULL totalAmount (pending_verification), and opening carry-forward is excluded from current bank payments!
    const invoices = await repo.listInvoices(financeActor, { sourceChannel: 'erp_opening_import' })
    expect(invoices).toHaveLength(1)
    expect(invoices[0]!.issueDate).toBeNull()
    expect(invoices[0]!.issueDateStatus).toBe('pending_verification')
    expect(invoices[0]!.totalAmount).toBeNull()
    expect(invoices[0]!.totalAmountStatus).toBe('pending_verification')
    expect(invoices[0]!.importedAllocatedSum).toBe('829068.40')
    expect(invoices[0]!.settledAmount).toBe('11140.00')

    const bankPayments = await repo.listPayments(financeActor, { includeOpening: false })
    expect(bankPayments).toHaveLength(0) // opening carry-forward excluded from bank cashflow!
    const allPayments = await repo.listPayments(financeActor, { includeOpening: true })
    expect(allPayments).toHaveLength(1)
    expect(allPayments[0]!.allocations[0]!.openingSettlementStatus).toBe('pending_verification')

    // Profit snapshots untouched
    const snapCount = await pool.query(`SELECT count(*) AS cnt FROM profit_snapshots`)
    expect(Number(snapCount.rows[0]!.cnt)).toBe(0)

    // P1-2: Reordered Excel rows with a different file SHA-256 MUST still be blocked by stable ERP row identity!
    const reorderedBuf = await buildExcelBuffer([sampleRows[2]!, sampleRows[0]!, sampleRows[1]!])
    await expect(
      openingService.commitImport(financeActor, {
        idempotencyKey: 'open-commit-reordered',
        direction: 'receivable',
        ownEntityId: 'own-1',
        currency: 'CNY',
        cutoffDate: '2026-10-01',
        fileName: 'reordered.xlsx',
        fileBuffer: reorderedBuf,
      }),
    ).rejects.toThrow(/预检未通过|已存在活跃期初记录/)

    // P1-2: Reversible full-batch rollback reverses invoices, allocations, carry-forwards, identities & Pacta projections, allowing re-import!
    const reverted = await openingService.revertImportBatch(financeActor, committed.batchId, '更正期初金额后重导')
    expect(reverted.status).toBe('reverted')

    const proj1AfterRevert = (
      await pool.query(`SELECT invoice_status, settlement_status, is_locked FROM pacta.order_finance_status_projections WHERE target_id = 'line-1' AND direction = 'receivable'`)
    ).rows[0]
    expect(proj1AfterRevert).toEqual({ invoice_status: 'uninvoiced', settlement_status: 'unsettled', is_locked: false })

    // Re-importing after revert succeeds cleanly!
    const recommitted = await openingService.commitImport(financeActor, {
      idempotencyKey: 'open-commit-after-revert',
      direction: 'receivable',
      ownEntityId: 'own-1',
      currency: 'CNY',
      cutoffDate: '2026-10-01',
      fileName: 'corrected.xlsx',
      fileBuffer: excelBuf,
    })
    expect(recommitted.status).toBe('committed')
  })

  it('HTTP routes enforce 1B zero-amount internal preview, RBAC, and readonly preview write blocks', async () => {
    const { pool, repo } = await createArApTestEnv()
    const app = createApp({
      internalPlatformToken: 'secret-token-123',
      coreDbPool: pool,
      profileRepository: new PostgresProfileRepository(pool),
      businessRepository: new PostgresRicherBusinessRepository(pool),
      documentStorage: new MemoryDocumentStorage(),
      arApRepository: repo,
      contractVisionPreparer: {
        async prepare() {
          return { images: [{ mimeType: 'image/jpeg', base64: TINY_PNG_BASE64, pageNumber: 1 }], pagesProcessed: 1, pagesTotal: 1 }
        },
      },
      invoiceRecognizer: {
        async recognize() {
          return {
            fields: {
              invoiceKind: { value: 'vat_digital_special', sourceText: '全电专票', confidence: 'high' },
              invoiceCode: { value: null, sourceText: null, confidence: 'low' },
              invoiceNumber: { value: '26312000006285410176', sourceText: '26312000006285410176', confidence: 'high' },
              issueDate: { value: '2026-10-01', sourceText: '2026-10-01', confidence: 'high' },
              sellerName: { value: '广荟食品有限公司', sourceText: '广荟食品有限公司', confidence: 'high' },
              sellerTaxId: { value: '91310000111111111A', sourceText: '91310000111111111A', confidence: 'high' },
              buyerName: { value: '顺新晖（东莞）供应链管理有限公司', sourceText: '顺新晖', confidence: 'high' },
              buyerTaxId: { value: '91441900222222222B', sourceText: '91441900222222222B', confidence: 'high' },
              currency: { value: 'CNY', sourceText: '¥', confidence: 'high' },
              taxExclusiveAmount: { value: '733688.85', sourceText: '733688.85', confidence: 'high' },
              taxAmount: { value: '95379.55', sourceText: '95379.55', confidence: 'high' },
              totalAmount: { value: '829068.40', sourceText: '829068.40', confidence: 'high' },
              isRedInvoice: { value: 'false', sourceText: null, confidence: 'high' },
            },
            items: [{ itemName: '牛油', specification: null, unit: '箱', quantity: '100', unitPrice: '8290.68', amount: '733688.85', taxRate: '13', taxAmount: '95379.55' }],
            warnings: ['价税合计 ¥829,068.40 需复核', '建议核对购销方名称'],
            provider: 'qwen',
            model: 'qwen3.8-max',
          }
        },
      },
      auth: { authOverride: salesActor },
    })

    // 1B internal preview endpoint returns strictly ZERO financial fields
    const previewRes = await request(app)
      .post('/internal/platform/invoice-recognition/preview')
      .set('x-trada-internal-token', 'secret-token-123')
      .send({ base64: TINY_PNG_BASE64, mimeType: 'image/png', fileName: 'inv.png' })
      .expect(200)
    const previewJson = JSON.stringify(previewRes.body.preview)
    expect(previewRes.body.preview.invoiceNumber.value).toBe('26312000006285410176')
    expect(previewRes.body.preview.invoiceNumber.sourceText).toBeNull()
    expect(previewJson).not.toContain('totalAmount')
    expect(previewJson).not.toContain('taxAmount')
    expect(previewJson).not.toContain('829068')
    expect(previewJson).not.toContain('733688')
    expect(previewJson).not.toContain('95379')
    expect(previewRes.body.preview.warnings).toEqual([])

    // Sales actor without settlements.manage gets 403 on AR/AP write endpoints
    await request(app).post('/api/ar-ap/statements').send({}).expect(403)

    // Readonly preview cookie gets 403 even on finance writes
    await request(app)
      .post('/api/ar-ap/invoices/recognize')
      .set('Cookie', 'passauth_readonly_preview=preview-1')
      .send({ base64: TINY_PNG_BASE64, mimeType: 'image/png', fileName: 'inv.png' })
      .expect(403)
  })

  it('2A multi-order combined invoice: partial payment defaults to linked partially_settled, and explicitSourceBreakdown settles designated order A while leaving B partial and C unsettled', async () => {
    const { pool, repo } = await createArApTestEnv()

    await pool.query(`
      INSERT INTO pacta.dispatch_batches (id, code) VALUES ('batch-3', 'PD-000003');
      INSERT INTO pacta.fulfillment_lines (id, dispatch_batch_id, line_no, product_id, ordered_box_qty, received_box_qty, receipt_status)
        VALUES ('line-3', 'batch-3', 1, 'f-prod-1', 300, 300, 'received');
      INSERT INTO executions (id, deal_id, sale_contract_id, pacta_fulfillment_line_id, product_id, received_quantity, settlement_qty_status, execution_date, quantity, reference) VALUES
        ('exec-a', 'deal-1', 'lc-sale-1', 'line-1', 'prod-1', 100, 'actual_received', '2026-07-01', 100, 'ORD-A'),
        ('exec-b', 'deal-1', 'lc-sale-1', 'line-2', 'prod-1', 200, 'actual_received', '2026-07-02', 200, 'ORD-B'),
        ('exec-c', 'deal-1', 'lc-sale-2', 'line-3', 'prod-1', 300, 'actual_received', '2026-07-03', 300, 'ORD-C');
    `)

    // Combined 600 CNY invoice spanning 3 orders across 2 contracts
    const combinedInv = await repo.createInvoice(financeActor, {
      idempotencyKey: 'inv-comb-600',
      direction: 'receivable',
      invoiceKind: 'vat_digital_special',
      invoiceNumber: '26312000000000000600',
      issueDate: '2026-07-05',
      ownEntityId: 'own-1',
      partyId: 'party-sxh',
      currency: 'CNY',
      totalAmount: '600.00',
      autoAllocateByWeights: true,
      allocations: [
        { allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: 'exec-a' },
        { allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: 'exec-b' },
        { allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: 'exec-c' },
      ],
    })

    // Part 1: Explicit breakdown of 150 CNY -> 100 to A (full), 50 to B (partial), 0 to C (unsettled)
    await repo.createPayment(financeActor, {
      idempotencyKey: 'pay-explicit-150',
      direction: 'receivable',
      paymentDate: '2026-07-10',
      ownEntityId: 'own-1',
      partyId: 'party-sxh',
      currency: 'CNY',
      totalAmount: '150.00',
      allocations: [
        {
          targetKind: 'invoice',
          invoiceId: combinedInv.id,
          allocatedAmount: '150.00',
          explicitSourceBreakdown: [
            { sourceType: 'execution_sale', sourceId: 'exec-a', amount: '100.00' },
            { sourceType: 'execution_sale', sourceId: 'exec-b', amount: '50.00' },
          ],
        },
      ],
    })

    const projRows = (
      await pool.query(
        `SELECT target_id, settlement_status FROM pacta.order_finance_status_projections WHERE direction = 'receivable' ORDER BY target_id ASC`,
      )
    ).rows
    expect(projRows).toEqual([
      { target_id: 'line-1', settlement_status: 'settled' },
      { target_id: 'line-2', settlement_status: 'partially_settled' },
      { target_id: 'line-3', settlement_status: 'unsettled' },
    ])

    // Part 2: Subsequent unallocated (default linked) partial payment of 100 CNY links remaining B & C to partially_settled
    await repo.createPayment(financeActor, {
      idempotencyKey: 'pay-default-100',
      direction: 'receivable',
      paymentDate: '2026-07-12',
      ownEntityId: 'own-1',
      partyId: 'party-sxh',
      currency: 'CNY',
      totalAmount: '100.00',
      allocations: [{ targetKind: 'invoice', invoiceId: combinedInv.id, allocatedAmount: '100.00' }],
    })

    const projAfterLinked = (
      await pool.query(
        `SELECT target_id, settlement_status FROM pacta.order_finance_status_projections WHERE direction = 'receivable' ORDER BY target_id ASC`,
      )
    ).rows
    expect(projAfterLinked).toEqual([
      { target_id: 'line-1', settlement_status: 'settled' },
      { target_id: 'line-2', settlement_status: 'partially_settled' },
      { target_id: 'line-3', settlement_status: 'partially_settled' },
    ])
  })
})
