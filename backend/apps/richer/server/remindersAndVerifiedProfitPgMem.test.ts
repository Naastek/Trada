import { DataType, newDb } from 'pg-mem'
import type { Pool } from 'pg'
import { describe, expect, it } from 'vitest'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
import type { RicherActor } from './domain.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'

const adminActor: RicherActor = {
  authUserId: 'admin-1',
  username: 'admin',
  displayName: '系统管理员',
  role: 'admin',
  isPlatformAdmin: true,
}

const financeActor: RicherActor = {
  authUserId: 'fin-1',
  username: 'finance',
  displayName: '财务主管',
  role: 'finance',
  isPlatformAdmin: false,
}

const salesA: RicherActor = {
  authUserId: 'sales-a',
  username: 'sales_a',
  displayName: '业务员甲',
  role: 'sales',
  isPlatformAdmin: false,
}

const managerOfA: RicherActor = {
  authUserId: 'mgr-a',
  username: 'mgr_a',
  displayName: '甲组主管',
  role: 'sales',
  isPlatformAdmin: false,
  subordinateAuthUserIds: ['sales-a'],
}

const salesB: RicherActor = {
  authUserId: 'sales-b',
  username: 'sales_b',
  displayName: '业务员乙',
  role: 'sales',
  isPlatformAdmin: false,
}

async function createPgMemRicherFixture() {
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
      ? sql
          .replace(/\s+for\s+update(?:\s+of\s+[a-z0-9_,\s]+)?/gi, '')
          .replace(/\bwhere\s+true\s+and\s+/gi, 'where ')
      : sql
  const dateColNames = new Set([
    'execution_date',
    'period_start',
    'period_end',
    'month',
    'occurred_on',
    'expected_payment_date',
    'execution_start_date',
    'execution_end_date',
    'signed_date',
    'effective_date',
    'expiry_date',
    'valid_from',
    'valid_to',
    'start_date',
    'end_date',
    'last_executable_date',
  ])
  const numericColNames = new Set([
    'quantity',
    'unit_price',
    'total_amount',
    'tax_rate',
    'amount',
    'revenue_amount',
    'purchase_cost_amount',
    'freight_cost_amount',
    'allocated_direct_cost_amount',
    'contribution_margin_amount',
    'contribution_margin_rate',
    'total_confirmed_amount',
    'estimated_amount',
    'confirmed_amount',
    'adjustment_amount',
    'committed_quantity',
    'unit_weight_kg',
    'weight_value',
  ])
  const normalizePgMemResult = (res: unknown) => {
    if (!res || typeof res !== 'object' || !Array.isArray((res as { rows?: unknown[] }).rows)) return res
    for (const row of (res as { rows: Array<Record<string, unknown>> }).rows) {
      for (const [key, val] of Object.entries(row)) {
        if (val instanceof Date && dateColNames.has(key)) {
          row[key] = val.toISOString().slice(0, 10)
        } else if (typeof val === 'number' && numericColNames.has(key)) {
          row[key] = String(val)
        }
      }
    }
    return res
  }
  const wrapQueryable = <T extends { query: (...args: unknown[]) => unknown }>(q: T): T => {
    const orig = q.query.bind(q)
    q.query = ((sql: unknown, ...rest: unknown[]) => {
      const result = orig(sanitizeSql(sql), ...rest)
      return result && typeof (result as Promise<unknown>).then === 'function'
        ? (result as Promise<unknown>).then(normalizePgMemResult)
        : normalizePgMemResult(result)
    }) as T['query']
    return q
  }
  wrapQueryable(rawPool as unknown as { query: (...args: unknown[]) => unknown })
  const origConnect = rawPool.connect.bind(rawPool)
  rawPool.connect = (async () =>
    wrapQueryable((await origConnect()) as unknown as { query: (...args: unknown[]) => unknown })) as typeof rawPool.connect

  await ensureCoreSchema(rawPool)

  await rawPool.query(`
    CREATE TABLE categories (id text PRIMARY KEY, name text NOT NULL UNIQUE, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE customer_groups (id text PRIMARY KEY, name text NOT NULL UNIQUE, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE business_portfolios (id text PRIMARY KEY, customer_group_id text NOT NULL, name text NOT NULL, status text NOT NULL DEFAULT 'active', created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE own_entities (id text PRIMARY KEY, name text NOT NULL UNIQUE, short_name text, tax_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE parties (id text PRIMARY KEY, name text NOT NULL UNIQUE, tax_id text, customer_group_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE party_roles (id text PRIMARY KEY, party_id text NOT NULL, role text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE party_contacts (id text PRIMARY KEY, party_id text NOT NULL, name text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT '', is_primary integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE customer_titles (id text PRIMARY KEY, customer_party_id text NOT NULL, name text NOT NULL, tax_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE products (id text PRIMARY KEY, code text NOT NULL UNIQUE, name text NOT NULL, category_id text NOT NULL, specification text, unit text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE trade_deals (
      id text PRIMARY KEY, code text NOT NULL UNIQUE, name text, trade_type text, category_id text, product_id text, customer_group_id text,
      business_portfolio_id text, customer_party_id text, owner_auth_user_id text NOT NULL, committed_quantity numeric(18,3),
      execution_start_date date, execution_end_date date, currency text, status text NOT NULL DEFAULT 'active',
      current_terms_version integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE deal_terms_versions (id text PRIMARY KEY, deal_id text NOT NULL, version integer NOT NULL, tax_basis text NOT NULL, created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE deal_leg_terms (id text PRIMARY KEY, terms_version_id text NOT NULL, direction text NOT NULL, party_id text NOT NULL, unit_price numeric(18,6) NOT NULL, tax_rate numeric(5,2), price_basis text NOT NULL, payment_days integer NOT NULL DEFAULT 0);
    CREATE TABLE direct_costs (id text PRIMARY KEY, terms_version_id text, contract_revision_id text, label text NOT NULL, amount numeric(18,2) NOT NULL, allocation_policy text NOT NULL DEFAULT 'quantity', created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE legal_contracts (
      id text PRIMARY KEY, deal_id text, direction text NOT NULL, folio_contract_kind text, own_entity_id text, party_id text,
      customer_title_id text, contract_number text NOT NULL, title text, document_nature text, contract_structure text NOT NULL DEFAULT 'complete',
      currency text, quantity numeric(18,3), quantity_unit text, pricing_mode text NOT NULL DEFAULT 'unit_price',
      unit_price numeric(18,6), total_amount numeric(18,2), tax_basis text, tax_rate numeric(5,2), price_basis text, trade_term text,
      payment_days integer, execution_start_date date, execution_end_date date, signed_date date, effective_date date,
      expiry_date date, status text NOT NULL DEFAULT 'effective', current_revision integer NOT NULL DEFAULT 1,
      owner_auth_user_id text NOT NULL DEFAULT 'system', folio_contract_id text, folio_code text,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE contract_lines (
      id text PRIMARY KEY, contract_id text NOT NULL, product_id text NOT NULL,
      quantity numeric(18,3), quantity_unit text, unit_weight_kg numeric(18,4),
      pricing_mode text NOT NULL DEFAULT 'unit_price', unit_price numeric(18,6), total_amount numeric(18,2),
      tax_rate numeric(5,2), tax_basis text, trade_term text, price_basis text, payment_days integer,
      valid_from date, valid_to date, source_file_id text, change_reason text NOT NULL DEFAULT '',
      sort_order integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE legal_contract_revisions (
      id text PRIMARY KEY, contract_id text NOT NULL, revision_number integer NOT NULL, amendment_type text NOT NULL,
      change_reason text NOT NULL DEFAULT '', contract_number text NOT NULL, own_entity_id text, party_id text,
      customer_title_id text, currency text, quantity numeric(18,3), quantity_unit text, pricing_mode text NOT NULL DEFAULT 'unit_price',
      unit_price numeric(18,6), total_amount numeric(18,2), tax_basis text, tax_rate numeric(5,2), price_basis text, trade_term text,
      payment_days integer, execution_start_date date, execution_end_date date, signed_date date, effective_date date,
      expiry_date date, status text NOT NULL, created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE legal_contract_products (contract_id text NOT NULL, product_id text NOT NULL, sort_order integer NOT NULL);
    CREATE TABLE legal_contract_revision_products (contract_revision_id text NOT NULL, product_id text NOT NULL, sort_order integer NOT NULL);
    CREATE TABLE contract_links (id text PRIMARY KEY, deal_id text NOT NULL, purchase_contract_id text NOT NULL, sale_contract_id text NOT NULL, created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE other_cost_items (
      id text PRIMARY KEY, deal_id text, contract_id text, contract_link_id text, cost_type text NOT NULL, label text NOT NULL,
      currency text NOT NULL DEFAULT 'CNY', period_start date, period_end date, expected_payment_date date,
      notes text NOT NULL DEFAULT '', created_by_auth_user_id text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE other_cost_entries (
      id text PRIMARY KEY, cost_item_id text NOT NULL, entry_type text NOT NULL, amount numeric(18,2) NOT NULL,
      occurred_on date NOT NULL, evidence_document_id text, notes text NOT NULL DEFAULT '',
      created_by_auth_user_id text NOT NULL, idempotency_key text, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE execution_bases (id text PRIMARY KEY, contract_id text NOT NULL, basis_number text NOT NULL, source_type text NOT NULL, source_document_id text NOT NULL, contract_revision_id text NOT NULL, purpose text NOT NULL DEFAULT 'independent', target_basis_id text, entry_status text NOT NULL DEFAULT 'draft', quantity numeric(18,3), quantity_unit text, valid_from date, valid_to date, created_by_auth_user_id text NOT NULL, completed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE price_intervals (id text PRIMARY KEY, basis_id text NOT NULL, origin_draft_basis_id text, contract_revision_id text NOT NULL, source_document_id text NOT NULL, start_date date, end_date date, currency text, pricing_mode text NOT NULL DEFAULT 'unit_price', unit_price numeric(18,6), total_amount numeric(18,2), tax_basis text, tax_rate numeric(5,2), price_basis text, payment_days integer, direct_costs jsonb NOT NULL DEFAULT '[]'::jsonb, entry_status text NOT NULL DEFAULT 'draft', change_reason text NOT NULL DEFAULT '', created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE contract_legal_events (id text PRIMARY KEY, contract_id text NOT NULL, event_type text NOT NULL, last_executable_date date NOT NULL, reason text NOT NULL, evidence_document_id text NOT NULL, created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE contract_amount_items (id text PRIMARY KEY, contract_id text NOT NULL, legal_event_id text, execution_id text, settlement_period_id text, amount_type text NOT NULL, financial_effect text NOT NULL, amount numeric(18,2) NOT NULL, currency text NOT NULL, occurred_on date NOT NULL, expected_payment_date date, status text NOT NULL DEFAULT 'expected', reason text NOT NULL, notes text NOT NULL DEFAULT '', evidence_document_id text, created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE executions (
      id text PRIMARY KEY, deal_id text, terms_version_id text, purchase_contract_id text, sale_contract_id text,
      purchase_contract_revision_id text, sale_contract_revision_id text,
      purchase_execution_basis_id text, sale_execution_basis_id text,
      purchase_price_interval_id text, sale_price_interval_id text,
      execution_date date NOT NULL, quantity numeric(18,3) NOT NULL, reference text NOT NULL DEFAULT '',
      status text NOT NULL DEFAULT 'posted', created_by_auth_user_id text NOT NULL, idempotency_key text NOT NULL UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE profit_snapshots (
      id text PRIMARY KEY, execution_id text NOT NULL, revision integer NOT NULL, policy_version text NOT NULL DEFAULT 'v1',
      terms_version integer, tax_basis text NOT NULL DEFAULT 'tax_inclusive', quantity numeric(18,3) NOT NULL,
      revenue_amount numeric(18,2) NOT NULL, purchase_cost_amount numeric(18,2) NOT NULL,
      freight_cost_amount numeric(18,2) NOT NULL DEFAULT '0.00', allocated_direct_cost_amount numeric(18,2) NOT NULL DEFAULT '0.00',
      contribution_margin_amount numeric(18,2) NOT NULL, contribution_margin_rate numeric(12,2) NOT NULL DEFAULT '0.00',
      input_hash text NOT NULL DEFAULT 'h1', created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE freight_orders (
      id text PRIMARY KEY, carrier_party_id text NOT NULL, reference text NOT NULL, amount numeric(18,2) NOT NULL,
      currency text NOT NULL DEFAULT 'CNY', borne_by text NOT NULL DEFAULT 'company', expected_payment_date date,
      allocation_basis text NOT NULL DEFAULT 'quantity', status text NOT NULL DEFAULT 'allocated',
      idempotency_key text NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE freight_allocations (
      id text PRIMARY KEY, freight_order_id text NOT NULL, execution_id text NOT NULL,
      amount numeric(18,2) NOT NULL, basis text NOT NULL DEFAULT 'quantity', weight_value numeric(18,4),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE settlement_periods (
      id text PRIMARY KEY, deal_id text, legal_contract_id text, party_id text NOT NULL, direction text NOT NULL,
      period_start date NOT NULL, period_end date NOT NULL, status text NOT NULL DEFAULT 'open',
      current_revision integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE settlement_revisions (
      id text PRIMARY KEY, period_id text NOT NULL, revision_number integer NOT NULL,
      total_confirmed_amount numeric(18,2) NOT NULL, confirmed_by_auth_user_id text NOT NULL,
      idempotency_key text NOT NULL, confirmed_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE settlement_lines (
      id text PRIMARY KEY, revision_id text NOT NULL, execution_id text NOT NULL,
      estimated_amount numeric(18,2) NOT NULL, confirmed_amount numeric(18,2) NOT NULL,
      adjustment_amount numeric(18,2) NOT NULL DEFAULT '0.00'
    );
    CREATE TABLE adjustments (
      id text PRIMARY KEY, period_id text NOT NULL, execution_id text NOT NULL,
      amount numeric(18,2) NOT NULL, reason text NOT NULL, created_by_auth_user_id text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE verified_profit_declarations (
      id text PRIMARY KEY, deal_id text NOT NULL, month date NOT NULL, currency text NOT NULL,
      revision integer NOT NULL, components jsonb NOT NULL, reason text NOT NULL,
      evidence_document_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
      created_by_auth_user_id text NOT NULL, idempotency_key text NOT NULL, input_hash text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (deal_id, month, currency, revision),
      UNIQUE (deal_id, idempotency_key)
    );
    CREATE TABLE documents (
      id text PRIMARY KEY, file_name text NOT NULL, mime_type text NOT NULL, byte_size integer NOT NULL,
      sha256 text NOT NULL, storage_key text NOT NULL, owner_auth_user_id text NOT NULL,
      contract_revision_id text, root_document_id text, version integer NOT NULL DEFAULT 1,
      is_current integer NOT NULL DEFAULT 1, document_kind text NOT NULL DEFAULT 'supporting',
      change_reason text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE document_links (id text PRIMARY KEY, document_id text NOT NULL, linked_type text NOT NULL, linked_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE contract_document_heads (contract_id text PRIMARY KEY, document_id text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE folio_reference_snapshots (id text PRIMARY KEY, owner_type text NOT NULL, owner_id text NOT NULL, source_table text NOT NULL, source_record_id text NOT NULL, selection_mode text NOT NULL DEFAULT 'initial', snapshot jsonb NOT NULL, is_current boolean NOT NULL DEFAULT true, selected_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE payment_reminder_settlements (
      reminder_key text PRIMARY KEY, direction text NOT NULL,
      settled_at timestamptz NOT NULL DEFAULT now(), settled_by_auth_user_id text NOT NULL, note text NOT NULL DEFAULT ''
    );
    CREATE TABLE audit_events (
      id text PRIMARY KEY, action text NOT NULL, actor_auth_user_id text NOT NULL,
      target_type text NOT NULL, target_id text NOT NULL, reason text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `)

  await rawPool.query(`
    INSERT INTO categories (id, name) VALUES ('cat-1', '薯制品');
    INSERT INTO customer_groups (id, name) VALUES ('cg-a', '客户集团甲'), ('cg-b', '客户集团乙');
    INSERT INTO business_portfolios (id, customer_group_id, name, created_by_auth_user_id) VALUES
      ('bp-a', 'cg-a', '甲组薯条业务', 'sales-a'),
      ('bp-b', 'cg-b', '乙组鸡排业务', 'sales-b');
    INSERT INTO own_entities (id, name, short_name) VALUES ('oe-1', '恒伟实创（上海）', '恒伟实创');
    INSERT INTO parties (id, name, customer_group_id) VALUES
      ('party-sup', '爱味客供应商', NULL),
      ('party-cust-a', '甲客户主体', 'cg-a'),
      ('party-cust-b', '乙客户主体', 'cg-b'),
      ('party-car', '顺丰冷运', NULL);
    INSERT INTO products (id, code, name, category_id) VALUES ('prod-1', 'FP-001', '1/4细薯', 'cat-1');

    INSERT INTO trade_deals (id, code, name, category_id, product_id, customer_group_id, business_portfolio_id, customer_party_id, owner_auth_user_id, currency, status) VALUES
      ('deal-a', 'DL-A', '甲组核心子业务', 'cat-1', 'prod-1', 'cg-a', 'bp-a', 'party-cust-a', 'sales-a', 'CNY', 'active'),
      ('deal-b', 'DL-B', '乙组核心子业务', 'cat-1', 'prod-1', 'cg-b', 'bp-b', 'party-cust-b', 'sales-b', 'CNY', 'active');
  `)

  const repository = new PostgresRicherBusinessRepository(rawPool)
  return { pool: rawPool, repository }
}

describe('PostgresRicherBusinessRepository pg-mem real SQL regressions (Wave 2A)', () => {
  it('enforces actor visibility scope in listReminderSettlements across contracts, executions, amount items, costs, and freight orders', async () => {
    const { pool, repository } = await createPgMemRicherFixture()

    await pool.query(`
      INSERT INTO legal_contracts (id, deal_id, direction, own_entity_id, party_id, contract_number, currency, status, owner_auth_user_id) VALUES
        ('lc-a-buy', 'deal-a', 'purchase', 'oe-1', 'party-sup', 'PO-A-001', 'CNY', 'effective', 'sales-a'),
        ('lc-a-sale', 'deal-a', 'sale', 'oe-1', 'party-cust-a', 'SO-A-001', 'CNY', 'effective', 'sales-a'),
        ('lc-b-buy', 'deal-b', 'purchase', 'oe-1', 'party-sup', 'PO-B-001', 'CNY', 'effective', 'sales-b'),
        ('lc-b-sale', 'deal-b', 'sale', 'oe-1', 'party-cust-b', 'SO-B-001', 'CNY', 'effective', 'sales-b');

      INSERT INTO executions (id, deal_id, purchase_contract_id, sale_contract_id, execution_date, quantity, reference, created_by_auth_user_id, idempotency_key) VALUES
        ('exec-a', 'deal-a', 'lc-a-buy', 'lc-a-sale', '2026-09-10', '10.000', 'EX-A-1', 'sales-a', 'idem-exec-a'),
        ('exec-b', 'deal-b', 'lc-b-buy', 'lc-b-sale', '2026-09-10', '10.000', 'EX-B-1', 'sales-b', 'idem-exec-b');

      INSERT INTO contract_amount_items (id, contract_id, amount_type, financial_effect, amount, currency, occurred_on, expected_payment_date, status, reason, created_by_auth_user_id) VALUES
        ('cai-a', 'lc-a-sale', 'compensation', 'increase_receivable', '500.00', 'CNY', '2026-09-11', '2026-09-25', 'confirmed', '甲途损赔付', 'sales-a'),
        ('cai-b', 'lc-b-sale', 'compensation', 'increase_receivable', '800.00', 'CNY', '2026-09-11', '2026-09-25', 'confirmed', '乙途损赔付', 'sales-b');

      INSERT INTO other_cost_items (id, deal_id, contract_id, cost_type, label, currency, expected_payment_date, created_by_auth_user_id) VALUES
        ('cost-a', 'deal-a', 'lc-a-buy', 'warehousing', '甲仓储费', 'CNY', '2026-09-28', 'sales-a'),
        ('cost-b', 'deal-b', 'lc-b-buy', 'warehousing', '乙仓储费', 'CNY', '2026-09-28', 'sales-b');

      INSERT INTO freight_orders (id, carrier_party_id, reference, amount, currency, expected_payment_date, idempotency_key) VALUES
        ('fo-a', 'party-car', 'FR-A-01', '300.00', 'CNY', '2026-09-29', 'idem-fo-a'),
        ('fo-b', 'party-car', 'FR-B-01', '450.00', 'CNY', '2026-09-29', 'idem-fo-b');

      INSERT INTO freight_allocations (id, freight_order_id, execution_id, amount) VALUES
        ('fa-a', 'fo-a', 'exec-a', '300.00'),
        ('fa-b', 'fo-b', 'exec-b', '450.00');
    `)

    const settlementsToCreate: Array<{ reminderKey: string; direction: 'payable' | 'receivable'; note: string }> = [
      { reminderKey: 'contract:lc-a-buy', direction: 'payable', note: '甲采购已付' },
      { reminderKey: 'contract:lc-a-sale:days:30', direction: 'receivable', note: '甲分产品账期已收' },
      { reminderKey: 'exec-pay:exec-a', direction: 'payable', note: '甲履约应付已结' },
      { reminderKey: 'amount-item:cai-a', direction: 'receivable', note: '甲赔付已收' },
      { reminderKey: 'cost:cost-a', direction: 'payable', note: '甲费用已付' },
      { reminderKey: 'freight:fo-a', direction: 'payable', note: '甲运费已付' },
      { reminderKey: 'contract:lc-b-buy', direction: 'payable', note: '机密备注-乙采购' },
      { reminderKey: 'exec-rec:exec-b', direction: 'receivable', note: '机密备注-乙履约' },
      { reminderKey: 'amount-item:cai-b', direction: 'receivable', note: '机密备注-乙赔付' },
      { reminderKey: 'cost:cost-b', direction: 'payable', note: '机密备注-乙费用' },
      { reminderKey: 'freight:fo-b', direction: 'payable', note: '机密备注-乙运费' },
    ]
    for (const item of settlementsToCreate) {
      await repository.settleReminder(item, financeActor)
    }

    // 1. Global readers (admin & finance) see all 11 records
    const adminRows = await repository.listReminderSettlements(adminActor)
    const financeRows = await repository.listReminderSettlements(financeActor)
    expect(adminRows).toHaveLength(11)
    expect(financeRows).toHaveLength(11)

    // 2. Restricted salesA sees ONLY sales-a's 6 records and ZERO notes/keys from sales-b
    const salesARows = await repository.listReminderSettlements(salesA)
    expect(salesARows.map((r) => r.reminderKey).sort()).toEqual([
      'amount-item:cai-a',
      'contract:lc-a-buy',
      'contract:lc-a-sale:days:30',
      'cost:cost-a',
      'exec-pay:exec-a',
      'freight:fo-a',
    ])
    expect(salesARows.some((r) => r.note.includes('机密备注-乙'))).toBe(false)

    // 3. Manager of salesA inherits salesA's 6 records via reporting tree, still blind to salesB
    const managerRows = await repository.listReminderSettlements(managerOfA)
    expect(managerRows.map((r) => r.reminderKey).sort()).toEqual(salesARows.map((r) => r.reminderKey).sort())

    // 4. Restricted salesB sees ONLY sales-b's 5 records
    const salesBRows = await repository.listReminderSettlements(salesB)
    expect(salesBRows.map((r) => r.reminderKey).sort()).toEqual([
      'amount-item:cai-b',
      'contract:lc-b-buy',
      'cost:cost-b',
      'exec-rec:exec-b',
      'freight:fo-b',
    ])
  })

  it('blocks non-global actors with settlements.manage from settling or unsettling reminders outside their visible scope while allowing their own', async () => {
    const { pool, repository } = await createPgMemRicherFixture()

    await pool.query(`
      INSERT INTO legal_contracts (id, deal_id, direction, own_entity_id, party_id, contract_number, currency, status, owner_auth_user_id) VALUES
        ('lc-a-buy', 'deal-a', 'purchase', 'oe-1', 'party-sup', 'PO-A-001', 'CNY', 'effective', 'sales-a'),
        ('lc-b-buy', 'deal-b', 'purchase', 'oe-1', 'party-sup', 'PO-B-001', 'CNY', 'effective', 'sales-b');

      INSERT INTO other_cost_items (id, deal_id, contract_id, cost_type, label, currency, expected_payment_date, created_by_auth_user_id) VALUES
        ('cost-a', 'deal-a', 'lc-a-buy', 'warehousing', '甲仓储费', 'CNY', '2026-09-28', 'sales-a'),
        ('cost-b', 'deal-b', 'lc-b-buy', 'warehousing', '乙仓储费', 'CNY', '2026-09-28', 'sales-b');
    `)

    const scopedSettlerA: RicherActor = {
      ...salesA,
      permissionOverrides: { allow: ['settlements.manage'], deny: [] },
    }

    // Seed an existing settlement for sales-b's contract by finance
    await repository.settleReminder({ reminderKey: 'contract:lc-b-buy', direction: 'payable', note: '财务已结乙合同' }, financeActor)

    // 1. Scoped actor A CANNOT settle sales-b's invisible contract, cost, or non-existent target
    await expect(
      repository.settleReminder({ reminderKey: 'contract:lc-b-buy', direction: 'payable', note: '越权篡改' }, scopedSettlerA),
    ).rejects.toMatchObject({ status: 404, message: '提醒对应的单据不存在或无权操作' })
    await expect(
      repository.settleReminder({ reminderKey: 'cost:cost-b', direction: 'payable', note: '越权结清' }, scopedSettlerA),
    ).rejects.toMatchObject({ status: 404, message: '提醒对应的单据不存在或无权操作' })
    await expect(
      repository.settleReminder({ reminderKey: 'contract:non-existent', direction: 'payable', note: '不存在单据' }, scopedSettlerA),
    ).rejects.toMatchObject({ status: 404, message: '提醒对应的单据不存在或无权操作' })

    // 2. Scoped actor A CANNOT unsettle sales-b's settled contract reminder, and DB row stays intact
    await expect(repository.unsettleReminder('contract:lc-b-buy', scopedSettlerA)).rejects.toMatchObject({
      status: 404,
      message: '提醒对应的单据不存在或无权操作',
    })
    const bRowsAfterBlocked = await repository.listReminderSettlements(adminActor)
    expect(bRowsAfterBlocked).toEqual([
      expect.objectContaining({ reminderKey: 'contract:lc-b-buy', note: '财务已结乙合同' }),
    ])

    // 3. Scoped actor A CAN settle and unsettle their own visible contract & cost reminders
    const settledOwnContract = await repository.settleReminder(
      { reminderKey: 'contract:lc-a-buy', direction: 'payable', note: '本人结清甲合同' },
      scopedSettlerA,
    )
    expect(settledOwnContract).toMatchObject({ reminderKey: 'contract:lc-a-buy', note: '本人结清甲合同' })

    const settledOwnCost = await repository.settleReminder(
      { reminderKey: 'cost:cost-a', direction: 'payable', note: '本人结清甲费用' },
      scopedSettlerA,
    )
    expect(settledOwnCost).toMatchObject({ reminderKey: 'cost:cost-a', note: '本人结清甲费用' })

    await repository.unsettleReminder('contract:lc-a-buy', scopedSettlerA)
    await repository.unsettleReminder('cost:cost-a', scopedSettlerA)
    expect(await repository.listReminderSettlements(scopedSettlerA)).toHaveLength(0)

    // 4. Global admin can still settle and unsettle sales-b's reminder cleanly
    await repository.unsettleReminder('contract:lc-b-buy', adminActor)
    expect(await repository.listReminderSettlements(adminActor)).toHaveLength(0)
  })

  it('persists verified profit declarations with revision increments and strict cross-currency isolation via real SQL', async () => {
    const { pool, repository } = await createPgMemRicherFixture()

    await pool.query(`
      INSERT INTO legal_contracts (id, deal_id, direction, own_entity_id, party_id, contract_number, currency, pricing_mode, unit_price, tax_basis, tax_rate, price_basis, payment_days, status, owner_auth_user_id) VALUES
        ('lc-cny-buy', 'deal-a', 'purchase', 'oe-1', 'party-sup', 'PO-CNY', 'CNY', 'unit_price', '70.000000', 'tax_inclusive', '13.00', 'delivered', 30, 'effective', 'sales-a'),
        ('lc-cny-sale', 'deal-a', 'sale', 'oe-1', 'party-cust-a', 'SO-CNY', 'CNY', 'unit_price', '100.000000', 'tax_inclusive', '13.00', 'delivered', 30, 'effective', 'sales-a'),
        ('lc-usd-buy', 'deal-a', 'purchase', 'oe-1', 'party-sup', 'PO-USD', 'USD', 'unit_price', '10.000000', 'tax_inclusive', '0.00', 'delivered', 30, 'effective', 'sales-a'),
        ('lc-usd-sale', 'deal-a', 'sale', 'oe-1', 'party-cust-a', 'SO-USD', 'USD', 'unit_price', '15.000000', 'tax_inclusive', '0.00', 'delivered', 30, 'effective', 'sales-a');

      INSERT INTO legal_contract_revisions (id, contract_id, revision_number, amendment_type, contract_number, own_entity_id, party_id, currency, pricing_mode, unit_price, tax_basis, tax_rate, price_basis, payment_days, status, created_by_auth_user_id) VALUES
        ('rev-cny-buy', 'lc-cny-buy', 1, 'initial', 'PO-CNY', 'oe-1', 'party-sup', 'CNY', 'unit_price', '70.000000', 'tax_inclusive', '13.00', 'delivered', 30, 'effective', 'sales-a'),
        ('rev-cny-sale', 'lc-cny-sale', 1, 'initial', 'SO-CNY', 'oe-1', 'party-cust-a', 'CNY', 'unit_price', '100.000000', 'tax_inclusive', '13.00', 'delivered', 30, 'effective', 'sales-a'),
        ('rev-usd-buy', 'lc-usd-buy', 1, 'initial', 'PO-USD', 'oe-1', 'party-sup', 'USD', 'unit_price', '10.000000', 'tax_inclusive', '0.00', 'delivered', 30, 'effective', 'sales-a'),
        ('rev-usd-sale', 'lc-usd-sale', 1, 'initial', 'SO-USD', 'oe-1', 'party-cust-a', 'USD', 'unit_price', '15.000000', 'tax_inclusive', '0.00', 'delivered', 30, 'effective', 'sales-a');

      INSERT INTO executions (id, deal_id, purchase_contract_id, sale_contract_id, purchase_contract_revision_id, sale_contract_revision_id, execution_date, quantity, reference, created_by_auth_user_id, idempotency_key) VALUES
        ('exec-cny', 'deal-a', 'lc-cny-buy', 'lc-cny-sale', 'rev-cny-buy', 'rev-cny-sale', '2026-09-12', '10.000', 'EX-CNY-1', 'sales-a', 'idem-ex-cny'),
        ('exec-usd', 'deal-a', 'lc-usd-buy', 'lc-usd-sale', 'rev-usd-buy', 'rev-usd-sale', '2026-09-15', '10.000', 'EX-USD-1', 'sales-a', 'idem-ex-usd');

      INSERT INTO profit_snapshots (id, execution_id, revision, tax_basis, quantity, revenue_amount, purchase_cost_amount, freight_cost_amount, allocated_direct_cost_amount, contribution_margin_amount, contribution_margin_rate) VALUES
        ('ps-cny', 'exec-cny', 1, 'tax_inclusive', '10.000', '1000.00', '700.00', '0.00', '0.00', '300.00', '30.00'),
        ('ps-usd', 'exec-usd', 1, 'tax_inclusive', '10.000', '150.00', '100.00', '0.00', '0.00', '50.00', '33.33');

      INSERT INTO settlement_periods (id, deal_id, legal_contract_id, party_id, direction, period_start, period_end, status, current_revision) VALUES
        ('sp-cny-rec', 'deal-a', 'lc-cny-sale', 'party-cust-a', 'receivable', '2026-09-01', '2026-09-30', 'confirmed', 1),
        ('sp-cny-pay', 'deal-a', 'lc-cny-buy', 'party-sup', 'payable', '2026-09-01', '2026-09-30', 'confirmed', 1),
        ('sp-usd-rec', 'deal-a', 'lc-usd-sale', 'party-cust-a', 'receivable', '2026-09-01', '2026-09-30', 'confirmed', 1),
        ('sp-usd-pay', 'deal-a', 'lc-usd-buy', 'party-sup', 'payable', '2026-09-01', '2026-09-30', 'confirmed', 1);

      INSERT INTO settlement_revisions (id, period_id, revision_number, total_confirmed_amount, confirmed_by_auth_user_id, idempotency_key) VALUES
        ('sr-cny-rec', 'sp-cny-rec', 1, '1000.00', 'fin-1', 'idem-sr-cny-rec'),
        ('sr-cny-pay', 'sp-cny-pay', 1, '700.00', 'fin-1', 'idem-sr-cny-pay'),
        ('sr-usd-rec', 'sp-usd-rec', 1, '150.00', 'fin-1', 'idem-sr-usd-rec'),
        ('sr-usd-pay', 'sp-usd-pay', 1, '100.00', 'fin-1', 'idem-sr-usd-pay');

      INSERT INTO settlement_lines (id, revision_id, execution_id, estimated_amount, confirmed_amount) VALUES
        ('sl-cny-rec', 'sr-cny-rec', 'exec-cny', '1000.00', '1000.00'),
        ('sl-cny-pay', 'sr-cny-pay', 'exec-cny', '700.00', '700.00'),
        ('sl-usd-rec', 'sr-usd-rec', 'exec-usd', '150.00', '150.00'),
        ('sl-usd-pay', 'sr-usd-pay', 'exec-usd', '100.00', '100.00');

      INSERT INTO documents (id, file_name, mime_type, byte_size, sha256, storage_key, owner_auth_user_id, document_kind) VALUES
        ('doc-ev-1', 'september-reconciliation.pdf', 'application/pdf', 1024, 'sha-ev-1', 'key-ev-1', 'fin-1', 'supporting');
      INSERT INTO document_links (id, document_id, linked_type, linked_id) VALUES
        ('dl-ev-1', 'doc-ev-1', 'trade_deal', 'deal-a');
    `)

    // 1. Review CNY scope: confirms revenue 1000.00 / purchase 700.00, isolated from USD
    const cnyReview = await repository.verifiedProfitReview('deal-a', { month: '2026-09', currency: 'CNY' }, financeActor)
    expect(cnyReview.canSubmit).toBe(true)
    expect(cnyReview.baseRevision).toBe(0)
    expect(cnyReview.settlement.revenueAmount).toBe('1000.00')
    expect(cnyReview.settlement.purchaseAmount).toBe('700.00')

    const zeroComp = (basis: string) => ({
      state: 'verified_zero' as const,
      source: 'none' as const,
      sourceIds: [] as string[],
      verificationBasis: basis,
      evidenceDocumentIds: [] as string[],
    })

    // 2. Declare CNY revision 1
    const cnyV1 = await repository.createVerifiedProfitDeclaration(
      'deal-a',
      {
        month: '2026-09',
        currency: 'CNY',
        baseRevision: 0,
        reason: 'CNY 九月首版核实',
        evidenceDocumentIds: ['doc-ev-1'],
        components: {
          freight: zeroComp('本月无我方运费'),
          directCost: zeroComp('本月无直接成本'),
          otherCost: zeroComp('本月无其他费用'),
          adjustments: { ...zeroComp('本月无差异调整'), decisions: [] },
          specialLoss: { ...zeroComp('无特殊损失'), state: 'not_applicable' },
        },
        idempotencyKey: 'vp-cny-v1',
      },
      financeActor,
    )
    expect(cnyV1.revision).toBe(1)
    expect(cnyV1.currency).toBe('CNY')
    expect(cnyV1.month).toBe('2026-09')

    // 3. Stale baseRevision=0 rejected with 409
    await expect(
      repository.createVerifiedProfitDeclaration(
        'deal-a',
        {
          month: '2026-09',
          currency: 'CNY',
          baseRevision: 0,
          reason: '过期版本重试',
          evidenceDocumentIds: ['doc-ev-1'],
          components: {
            freight: zeroComp('无运费'),
            directCost: zeroComp('无直接成本'),
            otherCost: zeroComp('无其他费用'),
            adjustments: { ...zeroComp('无差异调整'), decisions: [] },
            specialLoss: { ...zeroComp('无特殊损失'), state: 'not_applicable' },
          },
          idempotencyKey: 'vp-cny-stale',
        },
        financeActor,
      ),
    ).rejects.toMatchObject({ status: 409, message: '核实声明版本已变化，请刷新后重试' })

    // 4. Increment CNY to revision 2
    const cnyV2 = await repository.createVerifiedProfitDeclaration(
      'deal-a',
      {
        month: '2026-09',
        currency: 'CNY',
        baseRevision: 1,
        reason: 'CNY 九月复核修订',
        evidenceDocumentIds: ['doc-ev-1'],
        components: {
          freight: zeroComp('二次复核确认无运费'),
          directCost: zeroComp('二次复核确认无直接成本'),
          otherCost: zeroComp('二次复核确认无其他费用'),
          adjustments: { ...zeroComp('无差异调整'), decisions: [] },
          specialLoss: { ...zeroComp('无特殊损失'), state: 'not_applicable' },
        },
        idempotencyKey: 'vp-cny-v2',
      },
      financeActor,
    )
    expect(cnyV2.revision).toBe(2)

    // 5. USD scope remains completely independent (baseRevision=0, revision=1, separate revenue/purchase amounts)
    const usdReview = await repository.verifiedProfitReview('deal-a', { month: '2026-09', currency: 'USD' }, financeActor)
    expect(usdReview.canSubmit).toBe(true)
    expect(usdReview.baseRevision).toBe(0)
    expect(usdReview.settlement.revenueAmount).toBe('150.00')
    expect(usdReview.settlement.purchaseAmount).toBe('100.00')

    const usdV1 = await repository.createVerifiedProfitDeclaration(
      'deal-a',
      {
        month: '2026-09',
        currency: 'USD',
        baseRevision: 0,
        reason: 'USD 九月首版核实',
        evidenceDocumentIds: ['doc-ev-1'],
        components: {
          freight: zeroComp('美元段无我方运费'),
          directCost: zeroComp('美元段无直接成本'),
          otherCost: zeroComp('美元段无其他费用'),
          adjustments: { ...zeroComp('无差异调整'), decisions: [] },
          specialLoss: { ...zeroComp('无特殊损失'), state: 'not_applicable' },
        },
        idempotencyKey: 'vp-usd-v1',
      },
      financeActor,
    )
    expect(usdV1.revision).toBe(1)
    expect(usdV1.currency).toBe('USD')

    // 6. Contribution report in verified mode separates CNY (300.00) and USD (50.00) cleanly without cross-currency summing
    const report = await repository.contributionReport(financeActor, {
      mode: 'verified',
      dimension: 'trade_deal',
      month: '2026-09',
    })
    expect(report.buckets.map((b) => b.currency).sort()).toEqual(['CNY', 'USD'])
    const cnyBucket = report.buckets.find((b) => b.currency === 'CNY')!
    const usdBucket = report.buckets.find((b) => b.currency === 'USD')!
    expect(cnyBucket.totalSalesAmount).toBe('1000.00')
    expect(cnyBucket.totalProfitAmount).toBe('300.00')
    expect(usdBucket.totalSalesAmount).toBe('150.00')
    expect(usdBucket.totalProfitAmount).toBe('50.00')

    // 7. Restricted salesB cannot view salesA's declarations
    const salesBDecls = await repository.listVerifiedProfitDeclarations(salesB, { dealId: 'deal-a', month: '2026-09' })
    expect(salesBDecls).toHaveLength(0)
  })
})
