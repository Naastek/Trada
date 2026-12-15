import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DataType, newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { applyOverrideAddendumToParent, createFolioContract, ensureUnifiedBusinessCostSchema, updateFolioContract } from '@trada/core-db/folio-master'
import {
  assignPactaDispatchAndPickup,
  createPactaOrderBatch,
  recordPactaReceipt,
} from '@trada/core-db/pacta-fulfillment'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
import { listActiveOverrideRetroactiveGrants, type RicherFulfillmentFeedItem } from '@trada/core-db/richer-finance'
import { loadBillableSourceValuations } from './arApSourceValuation.js'
import { createApp } from './createApp.js'
import type { Execution, LegalContract } from './domain.js'
import { FileDocumentStorage } from './documentStorage.js'
import { pairFeedItemAllocations } from './pactaFulfillment.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { PostgresProfileRepository } from './profileRepository.js'
import { buildContributionReport, buildVerifiedProfitReview, prepareVerifiedProfitComponents } from './verifiedProfit.js'

const admin = { authUserId: 'admin-1', displayName: '管理员', role: 'admin' as const, isPlatformAdmin: true }
const salesA = { authUserId: 'sales-a', displayName: '业务员甲', role: 'sales' as const, isPlatformAdmin: false }
const salesB = { authUserId: 'sales-b', displayName: '业务员乙', role: 'sales' as const, isPlatformAdmin: false }

async function createPactaRicherFixture() {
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
  const { Pool } = db.adapters.createPg()
  const rawPool = new Pool()
  const sanitizeSql = (sql: unknown) =>
    typeof sql === 'string'
      ? sql
          .replace(/\s+for\s+update(?:\s+of\s+[a-z0-9_,\s]+)?/gi, '')
          .replace(/\bwhere\s+true\s+and\s+/gi, 'where ')
      : sql
  const wrapQueryable = <T extends { query: (...args: unknown[]) => unknown }>(q: T): T => {
    const orig = q.query.bind(q)
    q.query = ((sql: unknown, ...rest: unknown[]) => orig(sanitizeSql(sql), ...rest)) as T['query']
    return q
  }
  wrapQueryable(rawPool)
  const origConnect = rawPool.connect.bind(rawPool)
  rawPool.connect = (async () => wrapQueryable(await origConnect())) as typeof rawPool.connect
  const pool = rawPool
  await ensureCoreSchema(pool)

  await pool.query(`
    CREATE TABLE richer_profiles (
      id text PRIMARY KEY, auth_user_id text NOT NULL UNIQUE, display_name text NOT NULL,
      role text NOT NULL, status text NOT NULL DEFAULT 'active',
      permission_overrides jsonb NOT NULL DEFAULT '{"allow":[],"deny":[]}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE categories (id text PRIMARY KEY, name text NOT NULL UNIQUE, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE customer_groups (id text PRIMARY KEY, name text NOT NULL UNIQUE, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE business_portfolios (id text PRIMARY KEY, customer_group_id text NOT NULL, name text NOT NULL, status text NOT NULL DEFAULT 'active', created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE own_entities (id text PRIMARY KEY, name text NOT NULL UNIQUE, short_name text, tax_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE parties (id text PRIMARY KEY, name text NOT NULL UNIQUE, tax_id text, customer_group_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE party_roles (id text PRIMARY KEY, party_id text NOT NULL, role text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE party_contacts (id text PRIMARY KEY, party_id text NOT NULL, name text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT '', is_primary integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE customer_titles (id text PRIMARY KEY, customer_party_id text NOT NULL, name text NOT NULL, tax_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE products (id text NOT NULL, code text NOT NULL UNIQUE, name text NOT NULL, category_id text NOT NULL, specification text, unit text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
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
      expiry_date date, status text NOT NULL DEFAULT 'draft', current_revision integer NOT NULL DEFAULT 1,
      owner_auth_user_id text NOT NULL DEFAULT 'system', folio_contract_id text, folio_code text,
      quota_deduction_basis text NOT NULL DEFAULT 'auto_direction',
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX uq_legal_contracts_folio_contract_id ON legal_contracts (folio_contract_id) WHERE folio_contract_id IS NOT NULL;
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
    CREATE TABLE documents (id text PRIMARY KEY, file_name text NOT NULL, mime_type text NOT NULL, byte_size integer NOT NULL, sha256 text NOT NULL, storage_key text NOT NULL, owner_auth_user_id text NOT NULL, contract_revision_id text, root_document_id text, version integer NOT NULL DEFAULT 1, is_current integer NOT NULL DEFAULT 1, document_kind text NOT NULL DEFAULT 'supporting', change_reason text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE document_links (id text PRIMARY KEY, document_id text NOT NULL, linked_type text NOT NULL, linked_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE contract_document_heads (contract_id text PRIMARY KEY, document_id text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE executions (
      id text PRIMARY KEY, deal_id text, terms_version_id text,
      purchase_contract_id text, sale_contract_id text,
      purchase_contract_revision_id text, sale_contract_revision_id text,
      purchase_execution_basis_id text, sale_execution_basis_id text,
      purchase_price_interval_id text, sale_price_interval_id text,
      pacta_sync_key text, pacta_fulfillment_line_id text,
      pacta_purchase_allocation_id text, pacta_sale_allocation_id text,
      purchase_fulfillment_role text NOT NULL DEFAULT 'direct_fulfillment',
      cost_source_mode text NOT NULL DEFAULT 'contract_tier',
      explicit_fx_rate numeric(18,6),
      target_warehouse_folio_id text,
      frozen_purchase_payment_days integer,
      frozen_sale_payment_days integer,
      frozen_purchase_settlement_json jsonb,
      frozen_sale_settlement_json jsonb,
      frozen_purchase_unit_price numeric(18,6),
      frozen_sale_unit_price numeric(18,6),
      override_retroactive_addendum_id text,
      override_retroactive_authorized_at timestamptz,
      pacta_vehicle_group_id text, pacta_batch_code text, pacta_vehicle_group_code text,
      product_id text, purchase_contract_line_id text, sale_contract_line_id text,
      ordered_quantity numeric(18,3), pickup_quantity numeric(18,3), received_quantity numeric(18,3),
      quantity_unit text, unit_weight_kg numeric(18,4), settlement_qty_status text,
      pickup_date date, arrival_date date, actual_received_date date,
      variance_quantity numeric(18,3), variance_reason text, variance_resolved_amount_item_id text,
      execution_date date NOT NULL, quantity numeric(18,3) NOT NULL, reference text NOT NULL DEFAULT '',
      status text NOT NULL DEFAULT 'posted', created_by_auth_user_id text NOT NULL, idempotency_key text NOT NULL UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX uq_executions_pacta_sync_key ON executions (pacta_sync_key) WHERE pacta_sync_key IS NOT NULL;
    CREATE TABLE profit_snapshots (
      id text PRIMARY KEY, execution_id text NOT NULL, revision integer NOT NULL, policy_version text NOT NULL,
      terms_version integer, tax_basis text NOT NULL, quantity numeric(18,3) NOT NULL,
      revenue_amount numeric(18,2) NOT NULL, purchase_cost_amount numeric(18,2) NOT NULL,
      freight_cost_amount numeric(18,2) NOT NULL, allocated_direct_cost_amount numeric(18,2) NOT NULL,
      contribution_margin_amount numeric(18,2) NOT NULL, contribution_margin_rate numeric(12,2) NOT NULL,
      input_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE freight_orders (
      id text PRIMARY KEY, carrier_party_id text NOT NULL, reference text NOT NULL,
      amount numeric(18,2) NOT NULL, currency text NOT NULL DEFAULT 'CNY',
      expected_payment_date date, allocation_basis text NOT NULL DEFAULT 'quantity',
      pacta_vehicle_group_id text, pacta_vehicle_group_code text,
      gross_vehicle_amount numeric(18,2), external_shared_tonnage numeric(18,4),
      external_shared_amount numeric(18,2), external_tonnage_note text,
      borne_by text NOT NULL DEFAULT 'company', status text NOT NULL DEFAULT 'allocated',
      idempotency_key text NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE freight_allocations (
      id text PRIMARY KEY, freight_order_id text NOT NULL, execution_id text NOT NULL,
      amount numeric(18,2) NOT NULL, basis text NOT NULL DEFAULT 'quantity', weight_value numeric(18,4),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE settlement_periods (
      id text PRIMARY KEY, deal_id text NOT NULL, legal_contract_id text, party_id text NOT NULL,
      direction text NOT NULL, period_start date NOT NULL, period_end date NOT NULL,
      status text NOT NULL DEFAULT 'open', current_revision integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE settlement_revisions (
      id text PRIMARY KEY, period_id text NOT NULL, revision_number integer NOT NULL, status text NOT NULL DEFAULT 'confirmed',
      total_confirmed_amount numeric(18,2) NOT NULL, confirmed_by_auth_user_id text NOT NULL, confirmed_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE settlement_lines (
      id text PRIMARY KEY, revision_id text NOT NULL, execution_id text NOT NULL,
      estimated_amount numeric(18,2) NOT NULL, confirmed_amount numeric(18,2) NOT NULL, adjustment_amount numeric(18,2) NOT NULL
    );
    CREATE TABLE adjustments (id text PRIMARY KEY, period_id text NOT NULL, execution_id text NOT NULL, amount numeric(18,2) NOT NULL, reason text NOT NULL, created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE verified_profit_declarations (id text PRIMARY KEY, deal_id text NOT NULL);
    CREATE TABLE folio_source_bindings (
      id text PRIMARY KEY, source_table text NOT NULL, source_id text NOT NULL, folio_record_id text NOT NULL,
      field_bindings jsonb NOT NULL DEFAULT '{}'::jsonb, record_versions jsonb NOT NULL DEFAULT '{}'::jsonb,
      status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX uq_folio_source_bindings_source ON folio_source_bindings (source_table, source_id);
    CREATE UNIQUE INDEX uq_folio_source_bindings_folio ON folio_source_bindings (source_table, folio_record_id);
    CREATE TABLE folio_reference_snapshots (id text PRIMARY KEY, owner_type text NOT NULL, owner_id text NOT NULL, source_table text NOT NULL, source_record_id text NOT NULL, snapshot jsonb NOT NULL, is_current boolean NOT NULL DEFAULT true, selected_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE idempotency_requests (id text PRIMARY KEY, operation text NOT NULL, idempotency_key text NOT NULL, actor_auth_user_id text NOT NULL, request_fingerprint text NOT NULL, resource_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE audit_events (id text PRIMARY KEY, action text NOT NULL, actor_auth_user_id text NOT NULL, target_type text NOT NULL, target_id text NOT NULL, reason text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now());
  `)

  await pool.query(
    `INSERT INTO richer_profiles (id, auth_user_id, display_name, role) VALUES
      ('prof-admin', $1, $2, 'admin'),
      ('prof-sa', $3, $4, 'sales'),
      ('prof-sb', $5, $6, 'sales')`,
    [admin.authUserId, admin.displayName, salesA.authUserId, salesA.displayName, salesB.authUserId, salesB.displayName],
  )

  const repo = new PostgresRicherBusinessRepository(pool)
  const profiles = new PostgresProfileRepository(pool)
  return { pool, repo, profiles }
}

async function seedMasterData(pool: Awaited<ReturnType<typeof createPactaRicherFixture>>['pool']) {
  await pool.query(`INSERT INTO categories (id, name) VALUES ('cat-1', '薯制品')`)
  await pool.query(`INSERT INTO customer_groups (id, name) VALUES ('grp-1', '正新集团')`)
  await pool.query(`INSERT INTO own_entities (id, name, short_name) VALUES ('own-1', '恒伟实创（上海）', '恒伟实创')`)
  await pool.query(`INSERT INTO parties (id, name, customer_group_id) VALUES
    ('sup-1', '爱味客（上海）', null),
    ('cust-1', '正新食品供应链', 'grp-1'),
    ('car-1', '顺丰冷运', null)`)
  await pool.query(`INSERT INTO party_roles (id, party_id, role) VALUES
    ('pr-1', 'sup-1', 'supplier'),
    ('pr-2', 'cust-1', 'customer'),
    ('pr-3', 'car-1', 'carrier')`)
  await pool.query(`INSERT INTO products (id, code, name, category_id, specification) VALUES
    ('prod-1', 'FP-000001', '1/4细薯', 'cat-1', '10kg/箱'),
    ('prod-2', 'FP-000002', '3/8粗薯', 'cat-1', '10kg/箱')`)

  // Folio records & bindings matching Richer local IDs
  await pool.query(`INSERT INTO folio.records (id, kind, code, fields) VALUES
    ('f-grp-1', 'groups', 'FG-000001', '{"集团名称":"正新集团"}'::jsonb),
    ('f-own-1', 'entities', 'FE-000001', '{"全名":"恒伟实创（上海）","简称":"恒伟实创"}'::jsonb),
    ('f-sup-1', 'entities', 'FE-000002', '{"全名":"爱味客（上海）"}'::jsonb),
    ('f-cust-1', 'entities', 'FE-000003', '{"全名":"正新食品供应链"}'::jsonb),
    ('f-prod-1', 'products', 'FP-000001', '{"产品名称":"1/4细薯","规格":"10kg/箱","unitWeightKg":10,"packageUnit":"箱"}'::jsonb),
    ('f-prod-2', 'products', 'FP-000002', '{"产品名称":"3/8粗薯","规格":"10kg/箱","unitWeightKg":10,"packageUnit":"箱"}'::jsonb)`)
  await pool.query(`INSERT INTO folio_source_bindings (id, source_table, source_id, folio_record_id) VALUES
    ('b-1', 'customer_groups', 'grp-1', 'f-grp-1'),
    ('b-2', 'own_entities', 'own-1', 'f-own-1'),
    ('b-3', 'parties', 'sup-1', 'f-sup-1'),
    ('b-4', 'parties', 'cust-1', 'f-cust-1'),
    ('b-5', 'products', 'prod-1', 'f-prod-1'),
    ('b-6', 'products', 'prod-2', 'f-prod-2')`)
}

describe('Richer Pacta zero-re-entry fulfillment costing, variance special loss & vehicle freight', () => {
  it('syncs in-transit -> actual receipt with shortage, resolves variance without double-deduction, toggles quota basis, and allocates cross-owner vehicle freight with external shared tonnage', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'richer-pacta-'))
    try {
      const { pool, repo, profiles } = await createPactaRicherFixture()
      await seedMasterData(pool)

      const makeAuthedApp = (authOverride: { authUserId: string; username: string; displayName: string; role: 'admin' | 'finance' | 'sales'; isPlatformAdmin: boolean }) =>
        createApp({
          coreDbPool: pool,
          profileRepository: profiles,
          businessRepository: repo,
          documentStorage: new FileDocumentStorage(dir),
          auth: { authOverride },
        })
      const app = makeAuthedApp({ ...admin, username: 'admin' })
      const salesAApp = makeAuthedApp({ ...salesA, username: 'sales-a' })
      const cookie = 'passauth_session=ok'
      const dummyPdfBase64 = Buffer.from('%PDF-1.4\n%test\n%%EOF').toString('base64')
      const activateWithDoc = async (contractId: string) => {
        await request(app)
          .post('/api/documents')
          .set('Cookie', cookie)
          .send({
            fileName: `${contractId}.pdf`,
            mimeType: 'application/pdf',
            base64: dummyPdfBase64,
            linkedType: 'legal_contract',
            linkedId: contractId,
            documentKind: 'main_contract',
          })
          .expect(201)
        await request(app).post(`/api/legal-contracts/${contractId}/activate`).set('Cookie', cookie).expect(200)
      }

      // 1. Create deal + purchase & sale contracts in Richer (purchase missing quote initially to test pending-quote queue)
      const dealRes = await request(app)
        .post('/api/trade-deals')
        .set('Cookie', cookie)
        .send({ customerGroupId: 'grp-1', name: '正新薯条年度项目', ownerAuthUserId: salesA.authUserId })
        .expect(201)
      const dealId = dealRes.body.tradeDeal.id as string

      const purchaseRes = await request(app)
        .post('/api/legal-contracts')
        .set('Cookie', cookie)
        .send({
          dealId,
          direction: 'purchase',
          contractStructure: 'framework',
          documentNature: 'formal',
          ownEntityId: 'own-1',
          partyId: 'sup-1',
          contractNumber: 'PO-2026-001',
          currency: 'CNY',
          taxBasis: 'tax_inclusive',
          taxRate: '9',
          priceBasis: 'ex_works',
          paymentDays: 15,
          executionStartDate: '2026-06-01',
          executionEndDate: '2026-12-31',
          productIds: ['prod-1'],
          lines: [
            // Quantity synced to Folio without unitPrice initially -> triggers pending_quote!
            { productId: 'prod-1', quantity: '2000', quantityUnit: '箱', unitWeightKg: '10', pricingMode: 'unit_price' },
          ],
        })
      expect(purchaseRes.status, JSON.stringify(purchaseRes.body)).toBe(201)
      const purchaseContract = purchaseRes.body.legalContract
      expect(purchaseContract.folioContractId).toBeTruthy()
      await activateWithDoc(purchaseContract.id)

      const saleRes = await request(app)
        .post('/api/legal-contracts')
        .set('Cookie', cookie)
        .send({
          dealId,
          direction: 'sale',
          contractStructure: 'framework',
          documentNature: 'formal',
          ownEntityId: 'own-1',
          partyId: 'cust-1',
          contractNumber: 'SO-2026-001',
          currency: 'CNY',
          taxBasis: 'tax_inclusive',
          taxRate: '9',
          priceBasis: 'delivered',
          paymentDays: 30,
          executionStartDate: '2026-06-01',
          executionEndDate: '2026-12-31',
          productIds: ['prod-1'],
          lines: [
            { productId: 'prod-1', quantity: '2000', quantityUnit: '箱', unitWeightKg: '10', pricingMode: 'unit_price', unitPrice: '120' },
          ],
        })
        .expect(201)
      const saleContract = saleRes.body.legalContract
      expect(saleContract.folioContractId).toBeTruthy()
      await activateWithDoc(saleContract.id)

      // Second sale contract owned by salesB (for cross-owner shared-truck freight verification)
      const dealBRes = await request(app)
        .post('/api/trade-deals')
        .set('Cookie', cookie)
        .send({ customerGroupId: 'grp-1', name: '业务员乙拼车项目', ownerAuthUserId: salesB.authUserId })
        .expect(201)
      const saleBRes = await request(app)
        .post('/api/legal-contracts')
        .set('Cookie', cookie)
        .send({
          dealId: dealBRes.body.tradeDeal.id,
          direction: 'sale',
          contractStructure: 'framework',
          documentNature: 'formal',
          ownEntityId: 'own-1',
          partyId: 'cust-1',
          contractNumber: 'SO-2026-B01',
          currency: 'CNY',
          taxBasis: 'tax_inclusive',
          taxRate: '9',
          priceBasis: 'delivered',
          paymentDays: 30,
          executionStartDate: '2026-06-01',
          executionEndDate: '2026-12-31',
          productIds: ['prod-2'],
          lines: [
            { productId: 'prod-2', quantity: '1000', quantityUnit: '箱', unitWeightKg: '10', pricingMode: 'unit_price', unitPrice: '130' },
          ],
        })
        .expect(201)
      const saleBContract = saleBRes.body.legalContract
      await activateWithDoc(saleBContract.id)

      // 2. Create Pacta order batch with 2 lines sharing one truck (1000 boxes = 10t for salesA + 600 boxes = 6t for salesB + 8t external = 24t total!)
      const batch = await createPactaOrderBatch(pool, {
        businessType: 'normal_trade',
        orderDate: '2026-06-10',
        arrivalDate: '2026-06-12',
        customerGroupId: 'f-grp-1',
        customerEntityId: 'f-cust-1',
        upstreamEntityId: 'f-sup-1',
        lines: [
          {
            productId: 'f-prod-1',
            packageUnit: '箱',
            unitWeightKg: 10,
            orderedBoxQty: 1000,
            allocations: [
              { contractDirection: 'purchase', folioContractId: purchaseContract.folioContractId, allocatedOrderedBoxQty: 1000 },
              { contractDirection: 'sale', folioContractId: saleContract.folioContractId, allocatedOrderedBoxQty: 1000 },
            ],
          },
          {
            productId: 'f-prod-2',
            packageUnit: '箱',
            unitWeightKg: 10,
            orderedBoxQty: 600,
            allocations: [
              { contractDirection: 'sale', folioContractId: saleBContract.folioContractId, allocatedOrderedBoxQty: 600 },
            ],
          },
        ],
      })

      const dispatched = await assignPactaDispatchAndPickup(pool, batch.dispatchBatchId, {
        pickupDate: '2026-06-11',
        shippingDate: '2026-06-11',
        arrivalDate: '2026-06-13',
        vehicles: [
          {
            vehicleNumber: '沪A88888',
            vehicleType: '9.6米冷藏车',
            driverName: '张师傅',
            externalSharedTonnage: 8,
            externalTonnageNote: '拼车捎带外部冻品 8 吨',
            lineUpdates: [
              { fulfillmentLineId: batch.lineIds[0]!, pickupBoxQty: 1000 },
              { fulfillmentLineId: batch.lineIds[1]!, pickupBoxQty: 600 },
            ],
          },
        ],
      })
      const vehicleGroupId = dispatched.vehicleGroups[0]!.id

      // 3. Before adding purchase quote: overview flags line 0 as pending_quote, line 1 as ready_to_sync
      const overviewBeforeQuote = await request(app).get('/api/fulfillment/overview').set('Cookie', cookie).expect(200)
      expect(overviewBeforeQuote.body.overview.pendingQuoteItems).toHaveLength(1)
      expect(overviewBeforeQuote.body.overview.pendingQuoteItems[0].missingQuoteDirection).toBe('purchase')

      // 4. Add purchase contract quote line via PUT /lines -> automatically unblocks & syncs Stage 1 (estimated_in_transit, rev=1)
      await request(app)
        .put(`/api/legal-contracts/${purchaseContract.id}/lines`)
        .set('Cookie', cookie)
        .send({
          mode: 'quote_update',
          lines: [
            { productId: 'prod-1', quantity: '2000', quantityUnit: '箱', unitWeightKg: '10', pricingMode: 'unit_price', unitPrice: '80', validFrom: '2026-06-01' },
          ],
        })
        .expect(200)

      // Sync remaining lines (salesB line)
      const sync1 = await request(app).post('/api/fulfillment/sync').set('Cookie', cookie).send({}).expect(200)
      expect(sync1.body.result.pendingQuoteCount).toBe(0)

      const execsStage1 = (await request(app).get('/api/executions').set('Cookie', cookie).expect(200)).body.executions as Execution[]
      const mainExecStage1 = execsStage1.find((e) => e.purchaseContractId === purchaseContract.id)!
      expect(mainExecStage1.settlementQtyStatus).toBe('estimated_in_transit')
      expect(mainExecStage1.profitSnapshot.revision).toBe(1)
      expect(mainExecStage1.profitSnapshot.purchaseCostAmount).toBe('80000.00')
      expect(mainExecStage1.profitSnapshot.revenueAmount).toBe('120000.00')
      expect(mainExecStage1.profitSnapshot.contributionMarginAmount).toBe('40000.00')

      // Check live contract fulfillment progress on GET /api/legal-contracts
      const contractsWithProgress = (await request(app).get('/api/legal-contracts').set('Cookie', cookie).expect(200)).body.legalContracts as LegalContract[]
      const saleWithProgress = contractsWithProgress.find((c) => c.id === saleContract.id)!
      expect(saleWithProgress.fulfillmentProgress).toBeTruthy()
      expect(saleWithProgress.fulfillmentProgress!.agreedTotal).toBe(2000)
      expect(saleWithProgress.fulfillmentProgress!.inTransitTotal).toBe(1000)
      expect(saleWithProgress.fulfillmentProgress!.receivedTotal).toBe(0)

      // 5. Stage 2: Customer receives 999 boxes (1 box transit loss!) on line 0, and full 600 boxes on line 1
      await recordPactaReceipt(pool, batch.lineIds[0]!, {
        receivedBoxQty: 999,
        actualReceivedDate: '2026-06-14',
        varianceReason: '运输破损 1 箱',
        varianceDisposition: 'close_as_fulfilled',
      })
      // Simulate legacy received_with_variance row (return_disposition = NULL) to verify legacy basis-toggle & claim compatibility
      await pool.query(
        `UPDATE pacta.fulfillment_lines SET receipt_status = 'received_with_variance', return_disposition = NULL WHERE id = $1`,
        [batch.lineIds[0]],
      )
      await recordPactaReceipt(pool, batch.lineIds[1]!, {
        receivedBoxQty: 600,
        actualReceivedDate: '2026-06-14',
      })

      const sync2 = await request(app).post('/api/fulfillment/sync').set('Cookie', cookie).send({}).expect(200)
      expect(sync2.body.result.updatedCount).toBe(2)

      const execsStage2 = (await request(app).get('/api/executions').set('Cookie', cookie).expect(200)).body.executions as Execution[]
      const mainExecStage2 = execsStage2.find((e) => e.id === mainExecStage1.id)!
      expect(mainExecStage2.settlementQtyStatus).toBe('actual_received')
      expect(mainExecStage2.profitSnapshot.revision).toBe(2)
      // Purchase stays at pickup qty (1000 * 80 = 80,000), sale recalculates to received qty (999 * 120 = 119,880)
      expect(mainExecStage2.profitSnapshot.purchaseCostAmount).toBe('80000.00')
      expect(mainExecStage2.profitSnapshot.revenueAmount).toBe('119880.00')
      expect(mainExecStage2.varianceQuantity).toBe('1.000')

      // 6. Overview surfaces shortage in varianceCandidates; resolve it via contract_amount_items (no double-deduction!)
      const overviewAfterReceipt = (await request(app).get('/api/fulfillment/overview').set('Cookie', cookie).expect(200)).body.overview
      expect(overviewAfterReceipt.varianceCandidates).toHaveLength(1)
      expect(overviewAfterReceipt.varianceCandidates[0].varianceQty).toBe('1.000')

      const resolvedRes = await request(app)
        .post(`/api/fulfillment/executions/${mainExecStage2.id}/resolve-variance`)
        .set('Cookie', cookie)
        .send({
          contractId: purchaseContract.id,
          amountType: 'compensation',
          financialEffect: 'decrease_payable',
          amount: '80.00',
          currency: 'CNY',
          occurredOn: '2026-06-15',
          expectedPaymentDate: '2026-06-25',
          status: 'confirmed',
          reason: '运输破损 1 箱向供应商扣赔',
        })
        .expect(201)
      expect(resolvedRes.body.amountItem.executionId).toBe(mainExecStage2.id)
      expect(resolvedRes.body.execution.varianceResolvedAmountItemId).toBe(resolvedRes.body.amountItem.id)

      // Duplicate resolution blocked with 409
      await request(app)
        .post(`/api/fulfillment/executions/${mainExecStage2.id}/resolve-variance`)
        .set('Cookie', cookie)
        .send({
          contractId: purchaseContract.id,
          amountType: 'compensation',
          financialEffect: 'decrease_payable',
          amount: '80.00',
          currency: 'CNY',
          occurredOn: '2026-06-15',
          status: 'confirmed',
          reason: '重复登记',
        })
        .expect(409)

      // 7. Cross-owner vehicle freight allocation with external shared tonnage:
      // First verify salesA cannot allocate a cross-owner truck (403)
      await request(salesAApp)
        .post(`/api/fulfillment/vehicle-groups/${vehicleGroupId}/freight`)
        .set('Cookie', cookie)
        .send({
          carrierPartyId: 'car-1',
          reference: 'FRT-DENIED',
          grossVehicleAmount: '2400.00',
          currency: 'CNY',
          expectedPaymentDate: '2026-06-20',
          idempotencyKey: 'vg-denied-1',
        })
        .expect(403)

      // Admin allocates using dispatched_tonnage (10t + 6t + 8t = 24t -> ¥1,000 + ¥600 business = ¥1,600, ¥800 external!)
      const freightRes = await request(app)
        .post(`/api/fulfillment/vehicle-groups/${vehicleGroupId}/freight`)
        .set('Cookie', cookie)
        .send({
          carrierPartyId: 'car-1',
          reference: 'FRT-PV-001',
          grossVehicleAmount: '2400.00',
          currency: 'CNY',
          borneBy: 'company',
          allocationBasis: 'dispatched_tonnage',
          expectedPaymentDate: '2026-06-20',
          includeExternalSharedTonnage: true,
          idempotencyKey: 'vg-freight-1',
        })
        .expect(201)
      expect(freightRes.body.freightOrder.grossVehicleAmount).toBe('2400.00')
      expect(freightRes.body.freightOrder.externalSharedTonnage).toBe('8.0000')
      expect(freightRes.body.freightOrder.externalSharedAmount).toBe('800.00')
      expect(freightRes.body.freightOrder.amount).toBe('1600.00')
      expect(freightRes.body.freightOrder.expectedPaymentDate).toBe('2026-06-20')
      expect(freightRes.body.freightOrder.allocations).toHaveLength(2)

      // salesA only sees their own ¥1,000 share of the cross-owner freight order!
      const salesAFreight = (await request(salesAApp).get('/api/freight-orders').set('Cookie', cookie).expect(200)).body.freightOrders
      expect(salesAFreight).toHaveLength(1)
      expect(salesAFreight[0].amount).toBe('1000.00')
      expect(salesAFreight[0].allocations).toHaveLength(1)

      // Profit snapshot appended to rev=3 with freight = ¥1,000.00 and margin = 119,880 - 80,000 - 1,000 = 38,880.00
      const execAfterFreight = ((await request(app).get('/api/executions').set('Cookie', cookie).expect(200)).body.executions as Execution[]).find((e) => e.id === mainExecStage2.id)!
      expect(execAfterFreight.profitSnapshot.revision).toBe(3)
      expect(execAfterFreight.profitSnapshot.freightCostAmount).toBe('1000.00')
      expect(execAfterFreight.profitSnapshot.contributionMarginAmount).toBe('38880.00')

      // 8. Verify dated company-borne freight flows into reportingSummary.estimatedPeakCashOccupation!
      const reportingRes = await request(app).get('/api/reporting/summary').set('Cookie', cookie).expect(200)
      const peakCash = reportingRes.body.summary.estimatedPeakCashOccupation
      expect(peakCash.includedComponents).toContain('freight')
      expect(peakCash.excludedComponents.some((c: { component: string }) => c.component === 'freight')).toBe(false)

      // 9. Switch purchase contract quotaDeductionBasis from auto_direction -> received:
      // Updates folio.contract_products & recalculates purchase cost from 1000*80=80,000 to 999*80=79,920 (rev=4)!
      const basisRes = await request(app)
        .patch(`/api/legal-contracts/${purchaseContract.id}/quota-deduction-basis`)
        .set('Cookie', cookie)
        .send({ quotaDeductionBasis: 'received' })
        .expect(200)
      expect(basisRes.body.legalContract.quotaDeductionBasis).toBe('received')

      const folioBasisRow = (
        await pool.query<{ quota_deduction_basis: string }>(
          'select quota_deduction_basis from folio.contract_products where contract_id = $1',
          [purchaseContract.folioContractId],
        )
      ).rows[0]
      expect(folioBasisRow?.quota_deduction_basis).toBe('received')

      const execAfterBasisToggle = ((await request(app).get('/api/executions').set('Cookie', cookie).expect(200)).body.executions as Execution[]).find((e) => e.id === mainExecStage2.id)!
      expect(execAfterBasisToggle.profitSnapshot.revision).toBe(4)
      expect(execAfterBasisToggle.profitSnapshot.purchaseCostAmount).toBe('79920.00')
      expect(execAfterBasisToggle.profitSnapshot.contributionMarginAmount).toBe('38960.00')

      // 10. Confirmed settlement period locks historical synced execution against re-sync mutation & freight recalculation
      await pool.query(
        `INSERT INTO settlement_periods (id, deal_id, legal_contract_id, party_id, direction, period_start, period_end, status, current_revision)
         VALUES ('sp-lock-1', $1, $2, 'sup-1', 'payable', '2026-06-01', '2026-06-30', 'confirmed', 1)`,
        [dealId, purchaseContract.id],
      )
      await pool.query(
        `INSERT INTO settlement_revisions (id, period_id, revision_number, status, total_confirmed_amount, confirmed_by_auth_user_id)
         VALUES ('sr-lock-1', 'sp-lock-1', 1, 'confirmed', 79920.00, $1)`,
        [admin.authUserId],
      )
      await pool.query(
        `INSERT INTO settlement_lines (id, revision_id, execution_id, estimated_amount, confirmed_amount, adjustment_amount)
         VALUES ('sl-lock-1', 'sr-lock-1', $1, 79920.00, 79920.00, 0.00)`,
        [mainExecStage2.id],
      )

      const syncWhileLocked = await request(app).post('/api/fulfillment/sync').set('Cookie', cookie).send({}).expect(200)
      expect(syncWhileLocked.body.result.skippedLockedCount).toBe(1)

      await request(app)
        .post(`/api/fulfillment/vehicle-groups/${vehicleGroupId}/freight`)
        .set('Cookie', cookie)
        .send({
          carrierPartyId: 'car-1',
          reference: 'FRT-PV-001-RECALC',
          grossVehicleAmount: '2500.00',
          currency: 'CNY',
          borneBy: 'company',
          allocationBasis: 'received_tonnage',
          expectedPaymentDate: '2026-06-20',
          recalculateExisting: true,
          idempotencyKey: 'vg-freight-locked-recalc',
        })
        .expect(409)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('zeros reusable rejected revenue/purchase cost, skips reusable returns from varianceCandidates, and handles rejected lines in received_tonnage freight allocation', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'richer-pacta-ret-'))
    try {
      const { pool, repo, profiles } = await createPactaRicherFixture()
      await seedMasterData(pool)
      const app = createApp({
        coreDbPool: pool,
        profileRepository: profiles,
        businessRepository: repo,
        documentStorage: new FileDocumentStorage(dir),
        auth: { authOverride: { ...admin, username: 'admin' } },
      })
      const cookie = 'passauth_session=ok'
      const dummyPdfBase64 = Buffer.from('%PDF-1.4\n%test\n%%EOF').toString('base64')
      const activateWithDoc = async (contractId: string) => {
        await request(app)
          .post('/api/documents')
          .set('Cookie', cookie)
          .send({
            fileName: `${contractId}.pdf`,
            mimeType: 'application/pdf',
            base64: dummyPdfBase64,
            linkedType: 'legal_contract',
            linkedId: contractId,
            documentKind: 'main_contract',
          })
          .expect(201)
        await request(app).post(`/api/legal-contracts/${contractId}/activate`).set('Cookie', cookie).expect(200)
      }

      const dealRes = await request(app)
        .post('/api/trade-deals')
        .set('Cookie', cookie)
        .send({ customerGroupId: 'grp-1', name: '退货拒收联动测试', ownerAuthUserId: salesA.authUserId })
        .expect(201)
      const dealId = dealRes.body.tradeDeal.id as string

      const purchaseRes = await request(app)
        .post('/api/legal-contracts')
        .set('Cookie', cookie)
        .send({
          dealId,
          direction: 'purchase',
          contractStructure: 'framework',
          documentNature: 'formal',
          ownEntityId: 'own-1',
          partyId: 'sup-1',
          contractNumber: 'PO-RET-001',
          signedDate: '2026-07-01',
          currency: 'CNY',
          taxBasis: 'tax_inclusive',
          taxRate: '9',
          priceBasis: 'ex_works',
          paymentDays: 15,
          executionStartDate: '2026-07-01',
          executionEndDate: '2026-12-31',
          productIds: ['prod-1'],
          lines: [
            { productId: 'prod-1', quantity: '1000', quantityUnit: '箱', unitWeightKg: '10', pricingMode: 'unit_price', unitPrice: '80' },
          ],
        })
        .expect(201)
      const purchaseContract = purchaseRes.body.legalContract as LegalContract
      await activateWithDoc(purchaseContract.id)

      const saleRes = await request(app)
        .post('/api/legal-contracts')
        .set('Cookie', cookie)
        .send({
          dealId,
          direction: 'sale',
          contractStructure: 'framework',
          documentNature: 'formal',
          ownEntityId: 'own-1',
          partyId: 'cust-1',
          contractNumber: 'SO-RET-001',
          signedDate: '2026-07-01',
          currency: 'CNY',
          taxBasis: 'tax_inclusive',
          taxRate: '9',
          priceBasis: 'delivered',
          paymentDays: 30,
          executionStartDate: '2026-07-01',
          executionEndDate: '2026-12-31',
          productIds: ['prod-1'],
          lines: [
            { productId: 'prod-1', quantity: '1000', quantityUnit: '箱', unitWeightKg: '10', pricingMode: 'unit_price', unitPrice: '120' },
          ],
        })
        .expect(201)
      const saleContract = saleRes.body.legalContract as LegalContract
      await activateWithDoc(saleContract.id)

      // Truck 1: line 0 = 100 boxes (whole-order rejected reusable), line 1 = 100 boxes (partial_return 80 reusable)
      const batch1 = await createPactaOrderBatch(pool, {
        customerGroupId: 'f-grp-1',
        customerEntityId: 'f-cust-1',
        upstreamEntityId: 'f-sup-1',
        shipFromWarehouseKind: 'xsy_port_warehouse',
        orderDate: '2026-07-01',
        lines: [
          {
            productId: 'f-prod-1',
            unitWeightKg: 10,
            orderedBoxQty: 100,
            allocations: [
              { contractDirection: 'purchase', folioContractId: purchaseContract.folioContractId!, allocatedOrderedBoxQty: 100 },
              { contractDirection: 'sale', folioContractId: saleContract.folioContractId!, allocatedOrderedBoxQty: 100 },
            ],
          },
          {
            productId: 'f-prod-1',
            unitWeightKg: 10,
            orderedBoxQty: 100,
            allocations: [
              { contractDirection: 'purchase', folioContractId: purchaseContract.folioContractId!, allocatedOrderedBoxQty: 100 },
              { contractDirection: 'sale', folioContractId: saleContract.folioContractId!, allocatedOrderedBoxQty: 100 },
            ],
          },
        ],
      })
      const dispatch1 = await assignPactaDispatchAndPickup(pool, batch1.dispatchBatchId, {
        pickupDate: '2026-07-02',
        vehicles: [
          {
            vehicleNumber: '沪C99999',
            lineUpdates: [
              { fulfillmentLineId: batch1.lineIds[0]!, pickupBoxQty: 100 },
              { fulfillmentLineId: batch1.lineIds[1]!, pickupBoxQty: 100 },
            ],
          },
        ],
      })
      const vg1Id = dispatch1.vehicleGroups[0]!.id

      // Line 0: whole-order rejected (reusable)
      await recordPactaReceipt(pool, batch1.lineIds[0]!, {
        receivedBoxQty: 0,
        actualReceivedDate: '2026-07-03',
        varianceReason: '客户仓爆仓整单拒收',
        varianceDisposition: 'keep_open',
        returnDisposition: 'reusable',
      })
      // Line 1: partial return 80 of 100 (reusable)
      await recordPactaReceipt(pool, batch1.lineIds[1]!, {
        receivedBoxQty: 80,
        actualReceivedDate: '2026-07-03',
        varianceReason: '退回20箱待重发',
        varianceDisposition: 'keep_open',
        returnDisposition: 'reusable',
      })

      // Truck 2: single line, whole-order rejected (tests all-rejected empty-run freight fallback)
      const batch2 = await createPactaOrderBatch(pool, {
        customerGroupId: 'f-grp-1',
        customerEntityId: 'f-cust-1',
        upstreamEntityId: 'f-sup-1',
        shipFromWarehouseKind: 'xsy_port_warehouse',
        orderDate: '2026-07-04',
        lines: [
          {
            productId: 'f-prod-1',
            unitWeightKg: 10,
            orderedBoxQty: 100,
            allocations: [
              { contractDirection: 'purchase', folioContractId: purchaseContract.folioContractId!, allocatedOrderedBoxQty: 100 },
              { contractDirection: 'sale', folioContractId: saleContract.folioContractId!, allocatedOrderedBoxQty: 100 },
            ],
          },
        ],
      })
      const dispatch2 = await assignPactaDispatchAndPickup(pool, batch2.dispatchBatchId, {
        pickupDate: '2026-07-05',
        vehicles: [
          {
            vehicleNumber: '沪C88888',
            lineUpdates: [{ fulfillmentLineId: batch2.lineIds[0]!, pickupBoxQty: 100 }],
          },
        ],
      })
      const vg2Id = dispatch2.vehicleGroups[0]!.id
      await recordPactaReceipt(pool, batch2.lineIds[0]!, {
        receivedBoxQty: 0,
        actualReceivedDate: '2026-07-06',
        varianceReason: '整车拒收拉回',
        varianceDisposition: 'keep_open',
        returnDisposition: 'reusable',
      })

      await request(app).post('/api/fulfillment/sync').set('Cookie', cookie).send({}).expect(200)
      const execs = (await request(app).get('/api/executions').set('Cookie', cookie).expect(200)).body.executions as Execution[]

      const rejExec = execs.find((e) => e.pactaFulfillmentLineId === batch1.lineIds[0])!
      const partialExec = execs.find((e) => e.pactaFulfillmentLineId === batch1.lineIds[1])!
      const emptyRunExec = execs.find((e) => e.pactaFulfillmentLineId === batch2.lineIds[0])!

      // Whole-order rejected reusable -> revenue 0.00, purchase cost 0.00, display quantity still > 0
      expect(Number(rejExec.quantity)).toBeGreaterThan(0)
      expect(rejExec.profitSnapshot.revenueAmount).toBe('0.00')
      expect(rejExec.profitSnapshot.purchaseCostAmount).toBe('0.00')

      // Partial return 80 reusable -> purchase 80*80=6400.00, sale 80*120=9600.00
      expect(partialExec.profitSnapshot.purchaseCostAmount).toBe('6400.00')
      expect(partialExec.profitSnapshot.revenueAmount).toBe('9600.00')

      // Reusable returns must NOT be auto-pushed into varianceCandidates
      const overview = (await request(app).get('/api/fulfillment/overview').set('Cookie', cookie).expect(200)).body.overview
      expect(overview.varianceCandidates).toHaveLength(0)

      // Mixed truck freight (received_tonnage): rejected line gets 0.00, received line gets full 1000.00
      await request(app)
        .post(`/api/fulfillment/vehicle-groups/${vg1Id}/freight`)
        .set('Cookie', cookie)
        .send({
          carrierPartyId: 'car-1',
          reference: 'FRT-MIXED-01',
          grossVehicleAmount: '1000.00',
          currency: 'CNY',
          borneBy: 'company',
          allocationBasis: 'received_tonnage',
          expectedPaymentDate: '2026-07-10',
          idempotencyKey: 'vg-mixed-freight-1',
        })
        .expect(201)

      // All-rejected truck freight (received_tonnage): falls back to dispatched tonnage without 400 error
      await request(app)
        .post(`/api/fulfillment/vehicle-groups/${vg2Id}/freight`)
        .set('Cookie', cookie)
        .send({
          carrierPartyId: 'car-1',
          reference: 'FRT-EMPTY-RUN-01',
          grossVehicleAmount: '800.00',
          currency: 'CNY',
          borneBy: 'company',
          allocationBasis: 'received_tonnage',
          expectedPaymentDate: '2026-07-10',
          idempotencyKey: 'vg-empty-run-freight-1',
        })
        .expect(201)

      const execsAfterFreight = (await request(app).get('/api/executions').set('Cookie', cookie).expect(200)).body.executions as Execution[]
      const rejAfter = execsAfterFreight.find((e) => e.id === rejExec.id)!
      const partialAfter = execsAfterFreight.find((e) => e.id === partialExec.id)!
      const emptyRunAfter = execsAfterFreight.find((e) => e.id === emptyRunExec.id)!

      expect(rejAfter.profitSnapshot.freightCostAmount).toBe('0.00')
      expect(partialAfter.profitSnapshot.freightCostAmount).toBe('1000.00')
      expect(emptyRunAfter.profitSnapshot.freightCostAmount).toBe('800.00')
      expect(emptyRunAfter.profitSnapshot.contributionMarginAmount).toBe('-800.00')

      // Switch purchase contract to quotaDeductionBasis='received' and verify explicit damaged_loss
      // STILL retains full pickup purchase cost (both partial 80/100 and whole-order 0/100)!
      await request(app)
        .patch(`/api/legal-contracts/${purchaseContract.id}/quota-deduction-basis`)
        .set('Cookie', cookie)
        .send({ quotaDeductionBasis: 'received' })
        .expect(200)

      const batchLoss = await createPactaOrderBatch(pool, {
        customerGroupId: 'f-grp-1',
        customerEntityId: 'f-cust-1',
        upstreamEntityId: 'f-sup-1',
        shipFromWarehouseKind: 'xsy_port_warehouse',
        orderDate: '2026-07-08',
        lines: [
          {
            productId: 'f-prod-1',
            unitWeightKg: 10,
            orderedBoxQty: 100,
            allocations: [
              { contractDirection: 'purchase', folioContractId: purchaseContract.folioContractId!, allocatedOrderedBoxQty: 100 },
              { contractDirection: 'sale', folioContractId: saleContract.folioContractId!, allocatedOrderedBoxQty: 100 },
            ],
          },
          {
            productId: 'f-prod-1',
            unitWeightKg: 10,
            orderedBoxQty: 100,
            allocations: [
              { contractDirection: 'purchase', folioContractId: purchaseContract.folioContractId!, allocatedOrderedBoxQty: 100 },
              { contractDirection: 'sale', folioContractId: saleContract.folioContractId!, allocatedOrderedBoxQty: 100 },
            ],
          },
        ],
      })
      await assignPactaDispatchAndPickup(pool, batchLoss.dispatchBatchId, {
        pickupDate: '2026-07-09',
        vehicles: [
          {
            vehicleNumber: '沪C77777',
            lineUpdates: [
              { fulfillmentLineId: batchLoss.lineIds[0]!, pickupBoxQty: 100 },
              { fulfillmentLineId: batchLoss.lineIds[1]!, pickupBoxQty: 100 },
            ],
          },
        ],
      })
      // Partial damaged_loss (80/100) and whole-order damaged_loss (0/100)
      await recordPactaReceipt(pool, batchLoss.lineIds[0]!, {
        receivedBoxQty: 80,
        actualReceivedDate: '2026-07-10',
        varianceReason: '途中撞毁20箱',
        varianceDisposition: 'keep_open',
        returnDisposition: 'damaged_loss',
      })
      await recordPactaReceipt(pool, batchLoss.lineIds[1]!, {
        receivedBoxQty: 0,
        actualReceivedDate: '2026-07-10',
        varianceReason: '整车冷链失效报废',
        varianceDisposition: 'keep_open',
        returnDisposition: 'damaged_loss',
      })

      await request(app).post('/api/fulfillment/sync').set('Cookie', cookie).send({}).expect(200)
      const execsAfterLoss = (await request(app).get('/api/executions').set('Cookie', cookie).expect(200)).body.executions as Execution[]
      const partialLossExec = execsAfterLoss.find((e) => e.pactaFulfillmentLineId === batchLoss.lineIds[0])!
      const fullLossExec = execsAfterLoss.find((e) => e.pactaFulfillmentLineId === batchLoss.lineIds[1])!

      // Even with purchaseContract.quotaDeductionBasis='received', explicit damaged_loss retains full 100 * 80 = 8000.00!
      expect(partialLossExec.profitSnapshot.purchaseCostAmount).toBe('8000.00')
      expect(partialLossExec.profitSnapshot.revenueAmount).toBe('9600.00')
      expect(fullLossExec.profitSnapshot.purchaseCostAmount).toBe('8000.00')
      expect(fullLossExec.profitSnapshot.revenueAmount).toBe('0.00')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('[Blocker 5] preserves frozen unit prices on unchecked in-transit executions during resync and only recalculates explicitly authorized executions', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'richer-pacta-override-freeze-'))
    try {
      const { pool, repo, profiles } = await createPactaRicherFixture()
      await seedMasterData(pool)
      const app = createApp({
        coreDbPool: pool,
        profileRepository: profiles,
        businessRepository: repo,
        documentStorage: new FileDocumentStorage(dir),
        auth: { authOverride: { ...admin, username: 'admin' } },
      })
      const cookie = 'passauth_session=ok'

      // Create parent purchase + sale contracts in Folio and sync into Richer
      const folioPurchase = await createFolioContract(pool, {
        title: '被修订采购父合同',
        contractKind: 'purchase',
        documentNature: 'formal',
        ownEntityIds: ['f-own-1'],
        counterpartyEntityIds: ['f-sup-1'],
        customerGroupId: 'f-grp-1',
        currency: 'CNY',
        productQuotas: [{ productId: 'f-prod-1', agreedQuantity: 500, agreedUnit: '箱', unitPrice: 80 }],
      })
      const folioSale = await createFolioContract(pool, {
        title: '配套销售合同',
        contractKind: 'sale',
        documentNature: 'formal',
        ownEntityIds: ['f-own-1'],
        counterpartyEntityIds: ['f-cust-1'],
        customerGroupId: 'f-grp-1',
        currency: 'CNY',
        productQuotas: [{ productId: 'f-prod-1', agreedQuantity: 500, agreedUnit: '箱', unitPrice: 120 }],
      })

      await pool.query(
        `INSERT INTO legal_contracts (
           id, direction, folio_contract_kind, own_entity_id, party_id, contract_number, title,
           document_nature, contract_structure, currency, quantity, quantity_unit,
           pricing_mode, unit_price, tax_basis, tax_rate, price_basis, payment_days,
           status, current_revision, owner_auth_user_id, folio_contract_id, folio_code
         ) VALUES
           ('lc-ov-p', 'purchase', 'purchase', 'own-1', 'sup-1', $1, $2, 'formal', 'complete', 'CNY', 500, '箱', 'unit_price', 80, 'tax_inclusive', 13, 'delivered', 30, 'effective', 1, 'admin-1', $3, $1),
           ('lc-ov-s', 'sale', 'sale', 'own-1', 'cust-1', $4, $5, 'formal', 'complete', 'CNY', 500, '箱', 'unit_price', 120, 'tax_inclusive', 13, 'delivered', 30, 'effective', 1, 'admin-1', $6, $4)`,
        [folioPurchase.code, folioPurchase.title, folioPurchase.id, folioSale.code, folioSale.title, folioSale.id],
      )
      await pool.query(
        `INSERT INTO legal_contract_revisions (
           id, contract_id, revision_number, amendment_type, contract_number, own_entity_id, party_id,
           currency, quantity, quantity_unit, pricing_mode, unit_price, tax_basis, tax_rate, price_basis, payment_days,
           status, created_by_auth_user_id
         ) VALUES
           ('rev-ov-p-1', 'lc-ov-p', 1, 'initial', $1, 'own-1', 'sup-1', 'CNY', 500, '箱', 'unit_price', 80, 'tax_inclusive', 13, 'delivered', 30, 'effective', 'admin-1'),
           ('rev-ov-s-1', 'lc-ov-s', 1, 'initial', $2, 'own-1', 'cust-1', 'CNY', 500, '箱', 'unit_price', 120, 'tax_inclusive', 13, 'delivered', 30, 'effective', 'admin-1')`,
        [folioPurchase.code, folioSale.code],
      )
      await pool.query(
        `INSERT INTO legal_contract_products (contract_id, product_id, sort_order) VALUES ('lc-ov-p', 'prod-1', 0), ('lc-ov-s', 'prod-1', 0);
         INSERT INTO legal_contract_revision_products (contract_revision_id, product_id, sort_order) VALUES ('rev-ov-p-1', 'prod-1', 0), ('rev-ov-s-1', 'prod-1', 0);`,
      )

      // Dispatch 2 in-transit batches (100 boxes each) at original purchase price 80
      const b1 = await createPactaOrderBatch(pool, {
        customerGroupId: 'f-grp-1',
        customerEntityId: 'f-cust-1',
        upstreamEntityId: 'f-sup-1',
        shipFromWarehouseKind: 'xsy_port_warehouse',
        orderDate: '2026-07-01',
        lines: [
          {
            productId: 'f-prod-1',
            unitWeightKg: 10,
            orderedBoxQty: 100,
            allocations: [
              { contractDirection: 'purchase', folioContractId: folioPurchase.id, allocatedOrderedBoxQty: 100 },
              { contractDirection: 'sale', folioContractId: folioSale.id, allocatedOrderedBoxQty: 100 },
            ],
          },
        ],
      })
      const b2 = await createPactaOrderBatch(pool, {
        customerGroupId: 'f-grp-1',
        customerEntityId: 'f-cust-1',
        upstreamEntityId: 'f-sup-1',
        shipFromWarehouseKind: 'xsy_port_warehouse',
        orderDate: '2026-07-02',
        lines: [
          {
            productId: 'f-prod-1',
            unitWeightKg: 10,
            orderedBoxQty: 100,
            allocations: [
              { contractDirection: 'purchase', folioContractId: folioPurchase.id, allocatedOrderedBoxQty: 100 },
              { contractDirection: 'sale', folioContractId: folioSale.id, allocatedOrderedBoxQty: 100 },
            ],
          },
        ],
      })
      await assignPactaDispatchAndPickup(pool, b1.dispatchBatchId, {
        pickupDate: '2026-07-03',
        vehicles: [{ vehicleNumber: '沪D10001', lineUpdates: [{ fulfillmentLineId: b1.lineIds[0]!, pickupBoxQty: 100 }] }],
      })
      await assignPactaDispatchAndPickup(pool, b2.dispatchBatchId, {
        pickupDate: '2026-07-04',
        vehicles: [{ vehicleNumber: '沪D10002', lineUpdates: [{ fulfillmentLineId: b2.lineIds[0]!, pickupBoxQty: 100 }] }],
      })

      // Initial sync: both executions freeze purchase unitPrice = 80 (cost = 8000.00)
      await request(app).post('/api/fulfillment/sync').set('Cookie', cookie).send({}).expect(200)
      const execsInitial = (await request(app).get('/api/executions').set('Cookie', cookie).expect(200)).body.executions as Execution[]
      const exec1 = execsInitial.find((e) => e.pactaFulfillmentLineId === b1.lineIds[0])!
      const exec2 = execsInitial.find((e) => e.pactaFulfillmentLineId === b2.lineIds[0])!
      expect(exec1.profitSnapshot.purchaseCostAmount).toBe('8000.00')
      expect(exec2.profitSnapshot.purchaseCostAmount).toBe('8000.00')

      // Apply override addendum changing purchase price 80 -> 95, checking ONLY exec1 (leaving exec2 unchecked!)
      const addendum = await createFolioContract(pool, {
        title: '调价修订协议 80->95',
        contractKind: 'purchase',
        documentNature: 'addendum',
        addendumMode: 'override',
        parentContractId: folioPurchase.id,
        ownEntityIds: ['f-own-1'],
        counterpartyEntityIds: ['f-sup-1'],
        customerGroupId: 'f-grp-1',
        currency: 'CNY',
        productQuotas: [{ productId: 'f-prod-1', agreedQuantity: 500, agreedUnit: '箱', unitPrice: 95 }],
      })
      const applied = await applyOverrideAddendumToParent(pool, addendum, {
        recalculateExecutionIds: [exec1.id],
        actorAuthUserId: 'admin-1',
      })
      expect(applied.approvedRetroactiveExecutionIds).toEqual([exec1.id])

      // Update Richer's current purchase contract price to 95 (mirroring revised parent contract)
      await pool.query(`UPDATE legal_contracts SET unit_price = 95, current_revision = 2 WHERE id = 'lc-ov-p'`)
      await pool.query(
        `INSERT INTO legal_contract_revisions (
           id, contract_id, revision_number, amendment_type, contract_number, own_entity_id, party_id,
           currency, quantity, quantity_unit, pricing_mode, unit_price, tax_basis, tax_rate, price_basis, payment_days,
           status, created_by_auth_user_id
         ) VALUES ('rev-ov-p-2', 'lc-ov-p', 2, 'content_update', $1, 'own-1', 'sup-1', 'CNY', 500, '箱', 'unit_price', 95, 'tax_inclusive', 13, 'delivered', 30, 'effective', 'admin-1')`,
        [folioPurchase.code],
      )

      // Resync Richer fulfillments!
      await request(app).post('/api/fulfillment/sync').set('Cookie', cookie).send({}).expect(200)
      const execsAfter = (await request(app).get('/api/executions').set('Cookie', cookie).expect(200)).body.executions as Execution[]
      const exec1After = execsAfter.find((e) => e.id === exec1.id)!
      const exec2After = execsAfter.find((e) => e.id === exec2.id)!

      // exec1 (explicitly checked) -> recalculated at new price 95 * 100 = 9500.00!
      expect(exec1After.profitSnapshot.purchaseCostAmount).toBe('9500.00')
      expect(exec1After.overrideRetroactiveAddendumId).toBe(addendum.id)
      // exec2 (NOT checked) -> STRICTLY preserves frozen original unit price 80 * 100 = 8000.00!
      expect(exec2After.profitSnapshot.purchaseCostAmount).toBe('8000.00')

      // Grant for exec1 is now consumed
      const remainingGrants = await listActiveOverrideRetroactiveGrants(pool, [exec1.id, exec2.id])
      expect(remainingGrants).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('[V2 Wave 1B] aligns Richer pairFeedItemAllocations with canonical MxN truth: never fabricates 1:1 FIFO pairs for ambiguous 60/40 x 50/50 lines, and honors explicit paired_allocation_id', () => {
    const baseItem: RicherFulfillmentFeedItem = {
      fulfillmentLineId: 'fl-mxn-1',
      dispatchBatchId: 'db-mxn-1',
      batchCode: 'DB-MXN-1',
      businessType: 'normal_trade',
      fulfillmentStatus: 'in_transit',
      pickupStatus: 'picked_up',
      receiptStatus: 'pending_receipt',
      productId: 'f-prod-1',
      packageUnit: '箱',
      unitWeightKg: 16,
      orderedBoxQty: 100,
      orderedQtyTon: 1.6,
      pickupBoxQty: 100,
      pickupQtyTon: 1.6,
      receivedBoxQty: null,
      receivedQtyTon: null,
      varianceBoxQty: null,
      varianceReason: null,
      returnDisposition: null,
      orderDate: '2026-06-01',
      pickupDate: '2026-06-02',
      shippingDate: '2026-06-02',
      arrivalDate: '2026-06-05',
      actualReceivedDate: null,
      vehicleGroup: null,
      purchaseAllocations: [
        { allocationId: 'pa-1', folioContractId: 'fc-p1', pairedAllocationId: null, allocatedOrderedBoxQty: 60, allocatedPickupBoxQty: 60, allocatedReceivedBoxQty: null, allocationStatus: 'confirmed' },
        { allocationId: 'pa-2', folioContractId: 'fc-p2', pairedAllocationId: null, allocatedOrderedBoxQty: 40, allocatedPickupBoxQty: 40, allocatedReceivedBoxQty: null, allocationStatus: 'confirmed' },
      ],
      saleAllocations: [
        { allocationId: 'sa-1', folioContractId: 'fc-s1', pairedAllocationId: null, allocatedOrderedBoxQty: 50, allocatedPickupBoxQty: 50, allocatedReceivedBoxQty: null, allocationStatus: 'confirmed' },
        { allocationId: 'sa-2', folioContractId: 'fc-s2', pairedAllocationId: null, allocatedOrderedBoxQty: 50, allocatedPickupBoxQty: 50, allocatedReceivedBoxQty: null, allocationStatus: 'confirmed' },
      ],
    }

    // Ambiguous 2x2 without paired_allocation_id -> ZERO 1:1 paired units (NO 50/10/40 FIFO fabrication!)
    const ambiguousUnits = pairFeedItemAllocations(baseItem)
    expect(ambiguousUnits.filter((u) => u.purchaseAllocationId && u.saleAllocationId)).toHaveLength(0)
    expect(ambiguousUnits.filter((u) => u.purchaseAllocationId && !u.saleAllocationId).map((u) => [u.purchaseAllocationId, u.orderedQty])).toEqual([
      ['pa-1', 60],
      ['pa-2', 40],
    ])
    expect(ambiguousUnits.filter((u) => !u.purchaseAllocationId && u.saleAllocationId).map((u) => [u.saleAllocationId, u.orderedQty])).toEqual([
      ['sa-1', 50],
      ['sa-2', 50],
    ])

    // Explicit conserved paired_allocation_id (60<->60, 40<->40) -> strictly 2 deterministic paired units!
    const explicitItem: RicherFulfillmentFeedItem = {
      ...baseItem,
      purchaseAllocations: [
        { allocationId: 'pa-1', folioContractId: 'fc-p1', pairedAllocationId: 'sa-1', allocatedOrderedBoxQty: 60, allocatedPickupBoxQty: 60, allocatedReceivedBoxQty: null, allocationStatus: 'confirmed' },
        { allocationId: 'pa-2', folioContractId: 'fc-p2', pairedAllocationId: 'sa-2', allocatedOrderedBoxQty: 40, allocatedPickupBoxQty: 40, allocatedReceivedBoxQty: null, allocationStatus: 'confirmed' },
      ],
      saleAllocations: [
        { allocationId: 'sa-1', folioContractId: 'fc-s1', pairedAllocationId: 'pa-1', allocatedOrderedBoxQty: 60, allocatedPickupBoxQty: 60, allocatedReceivedBoxQty: null, allocationStatus: 'confirmed' },
        { allocationId: 'sa-2', folioContractId: 'fc-s2', pairedAllocationId: 'pa-2', allocatedOrderedBoxQty: 40, allocatedPickupBoxQty: 40, allocatedReceivedBoxQty: null, allocationStatus: 'confirmed' },
      ],
    }
    const explicitUnits = pairFeedItemAllocations(explicitItem)
    expect(explicitUnits).toHaveLength(2)
    expect(explicitUnits.map((u) => [u.purchaseAllocationId, u.saleAllocationId, u.orderedQty])).toEqual([
      ['pa-1', 'sa-1', 60],
      ['pa-2', 'sa-2', 40],
    ])
  })

  it('[V2 Wave 1B] GET /api/bootstrap executes ZERO write/sync SQL on 200 and on If-None-Match 304', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'richer-bootstrap-'))
    try {
      const { pool, repo, profiles } = await createPactaRicherFixture()
      await seedMasterData(pool)
      // Simulate server startup sync (index.ts) before serving read traffic
      await repo.ensureExternalDataSynced()
      const app = createApp({
        coreDbPool: pool,
        profileRepository: profiles,
        businessRepository: repo,
        documentStorage: new FileDocumentStorage(dir),
        auth: { authOverride: { ...admin, username: 'admin' } },
      })
      const cookie = 'passauth_session=ok'

      const executedSql: string[] = []
      const origQuery = pool.query.bind(pool)
      pool.query = ((sql: unknown, ...rest: unknown[]) => {
        if (typeof sql === 'string') executedSql.push(sql)
        return origQuery(sql as never, ...(rest as []))
      }) as typeof pool.query

      const first = await request(app).get('/api/bootstrap').set('Cookie', cookie).expect(200)
      const etag = first.headers.etag
      expect(etag).toBeTruthy()
      const writeSqlOn200 = executedSql.filter((s) => /\b(INSERT|UPDATE|DELETE|CREATE|ALTER)\b/i.test(s))
      expect(writeSqlOn200).toHaveLength(0)

      executedSql.length = 0
      await request(app).get('/api/bootstrap').set('Cookie', cookie).set('If-None-Match', etag).expect(304)
      const writeSqlOn304 = executedSql.filter((s) => /\b(INSERT|UPDATE|DELETE|CREATE|ALTER)\b/i.test(s))
      expect(writeSqlOn304).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('[V2 Redline Blocker 1] reflects unlocked Folio price edit (120 -> 220, 120,000 -> 220,000) immediately via watermark probe while keeping unchanged reads, 304, and readonlyPreview at ZERO write SQL', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'richer-folio-price-wm-'))
    try {
      const { pool, repo, profiles } = await createPactaRicherFixture()
      await seedMasterData(pool)

      const folioPurchase = await createFolioContract(pool, {
        title: '爱味客未锁账采购合同 WM-01',
        contractKind: 'purchase',
        documentNature: 'formal',
        ownEntityIds: ['f-own-1'],
        counterpartyEntityIds: ['f-sup-1'],
        currency: 'CNY',
        totalAmount: 120000,
        taxBasis: 'tax_inclusive',
        tradeTerm: 'DDP',
        priceBasis: 'delivered',
        paymentDays: 30,
        productQuotas: [
          {
            productId: 'f-prod-1',
            agreedQuantity: 1000,
            agreedUnit: '箱',
            unitWeightKg: 16,
            pricingMode: 'unit_price',
            unitPrice: 120,
            lineTotalAmount: 120000,
            taxRate: 13,
          },
        ],
        actorAuthUserId: admin.authUserId,
      })

      // Startup sync primes Richer & watermarks
      await repo.ensureExternalDataSynced()

      const app = createApp({
        coreDbPool: pool,
        profileRepository: profiles,
        businessRepository: repo,
        documentStorage: new FileDocumentStorage(dir),
        auth: { authOverride: { ...admin, username: 'admin' } },
      })
      const cookie = 'passauth_session=ok'

      const executedSql: string[] = []
      const spyQuery = <T extends { query: (...args: unknown[]) => unknown }>(q: T): T => {
        const orig = q.query.bind(q)
        q.query = ((sql: unknown, ...rest: unknown[]) => {
          if (typeof sql === 'string') executedSql.push(sql)
          return orig(sql, ...rest)
        }) as T['query']
        return q
      }
      spyQuery(pool)
      const origConnect = pool.connect.bind(pool)
      pool.connect = (async () => spyQuery(await origConnect())) as typeof pool.connect
      const writeSqlCount = () =>
        executedSql.filter((s) => /\b(INSERT|UPDATE|DELETE|CREATE|ALTER)\b/i.test(s)).length

      // 1. Initial reads see 120 / 120,000 with ZERO write SQL
      executedSql.length = 0
      const boot1 = await request(app).get('/api/bootstrap').set('Cookie', cookie).expect(200)
      const etag1 = boot1.headers.etag
      expect(etag1).toBeTruthy()
      const list1 = await request(app).get('/api/legal-contracts').set('Cookie', cookie).expect(200)
      const c1 = (list1.body.legalContracts as LegalContract[]).find((c) => c.folioContractId === folioPurchase.id)!
      expect(Number(c1.unitPrice)).toBe(120)
      expect(Number(c1.lines?.[0]?.unitPrice)).toBe(120)
      expect(Number(c1.totalAmount)).toBe(120000)
      expect(writeSqlCount()).toBe(0)

      // Unchanged If-None-Match hits 304 with ZERO write SQL
      executedSql.length = 0
      await request(app).get('/api/bootstrap').set('Cookie', cookie).set('If-None-Match', etag1).expect(304)
      expect(writeSqlCount()).toBe(0)

      // 2. Folio updates unlocked contract price 120 -> 220 (total 120,000 -> 220,000)
      await updateFolioContract(pool, folioPurchase.id, {
        expectedVersion: folioPurchase.version,
        title: '爱味客未锁账采购合同 WM-01',
        contractKind: 'purchase',
        documentNature: 'formal',
        ownEntityIds: ['f-own-1'],
        counterpartyEntityIds: ['f-sup-1'],
        currency: 'CNY',
        totalAmount: 220000,
        taxBasis: 'tax_inclusive',
        tradeTerm: 'DDP',
        priceBasis: 'delivered',
        paymentDays: 30,
        productQuotas: [
          {
            productId: 'f-prod-1',
            agreedQuantity: 1000,
            agreedUnit: '箱',
            unitWeightKg: 16,
            pricingMode: 'unit_price',
            unitPrice: 220,
            lineTotalAmount: 220000,
            taxRate: 13,
          },
        ],
        status: 'active',
        actorAuthUserId: admin.authUserId,
      })

      // 3. Old ETag MUST NOT return stale 304; immediately busts to 200 and refreshes!
      const boot2 = await request(app).get('/api/bootstrap').set('Cookie', cookie).set('If-None-Match', etag1).expect(200)
      const etag2 = boot2.headers.etag
      expect(etag2).toBeTruthy()
      expect(etag2).not.toBe(etag1)

      // 4. GET /api/legal-contracts immediately reflects 220 / 220,000
      const list2 = await request(app).get('/api/legal-contracts').set('Cookie', cookie).expect(200)
      const c2 = (list2.body.legalContracts as LegalContract[]).find((c) => c.folioContractId === folioPurchase.id)!
      expect(Number(c2.unitPrice)).toBe(220)
      expect(Number(c2.lines?.[0]?.unitPrice)).toBe(220)
      expect(Number(c2.totalAmount)).toBe(220000)

      // 5. Subsequent unchanged reads & 304 return strictly to ZERO write SQL
      executedSql.length = 0
      await request(app).get('/api/legal-contracts').set('Cookie', cookie).expect(200)
      await request(app).get('/api/bootstrap').set('Cookie', cookie).set('If-None-Match', etag2).expect(304)
      expect(writeSqlCount()).toBe(0)

      // 6. Exact Verifier counterexample: unlocked contract at 1000 boxes @ 120 = 120,000 is updated in Folio
      // simultaneously to 800 boxes @ 220 = 176,000; first HTTP readonlyPreview read via /api/bootstrap and
      // /api/legal-contracts MUST return 800 / 220 / 176,000 consistently on both header & line with ZERO write SQL!
      const folioPreviewContract = await createFolioContract(pool, {
        title: '只读预览双改采购合同 WM-PV-02',
        contractKind: 'purchase',
        documentNature: 'formal',
        ownEntityIds: ['f-own-1'],
        counterpartyEntityIds: ['f-sup-1'],
        currency: 'CNY',
        totalAmount: 120000,
        taxBasis: 'tax_inclusive',
        tradeTerm: 'DDP',
        priceBasis: 'delivered',
        paymentDays: 30,
        productQuotas: [
          {
            productId: 'f-prod-1',
            agreedQuantity: 1000,
            agreedUnit: '箱',
            unitWeightKg: 16,
            pricingMode: 'unit_price',
            unitPrice: 120,
            lineTotalAmount: 120000,
            taxRate: 13,
          },
        ],
        actorAuthUserId: admin.authUserId,
      })
      await repo.ensureExternalDataSynced()

      await updateFolioContract(pool, folioPreviewContract.id, {
        expectedVersion: folioPreviewContract.version,
        title: '只读预览双改采购合同 WM-PV-02',
        contractKind: 'purchase',
        documentNature: 'formal',
        ownEntityIds: ['f-own-1'],
        counterpartyEntityIds: ['f-sup-1'],
        currency: 'CNY',
        totalAmount: 176000,
        taxBasis: 'tax_inclusive',
        tradeTerm: 'DDP',
        priceBasis: 'delivered',
        paymentDays: 45,
        productQuotas: [
          {
            productId: 'f-prod-1',
            agreedQuantity: 800,
            agreedUnit: '箱',
            unitWeightKg: 16,
            pricingMode: 'unit_price',
            unitPrice: 220,
            lineTotalAmount: 176000,
            taxRate: 13,
          },
        ],
        status: 'active',
        actorAuthUserId: admin.authUserId,
      })

      const previewApp = createApp({
        coreDbPool: pool,
        profileRepository: profiles,
        businessRepository: repo,
        documentStorage: new FileDocumentStorage(dir),
        auth: {
          platformAuthMode: 'required',
          verifyPlatformAccess: async () => ({
            moduleKey: 'richer',
            accountId: admin.authUserId,
            username: 'admin',
            displayName: admin.displayName,
            isPlatformAdmin: true,
            readonlyPreview: {
              id: 'pv-richer-1',
              actor: { accountId: 'root-admin', username: 'root', displayName: '总管', isPlatformAdmin: true },
              target: { accountId: admin.authUserId, username: 'admin', displayName: admin.displayName },
              readOnly: true,
              expiresAt: '2099-01-01T00:00:00.000Z',
            },
          }),
        },
      })

      const previewHeaders = {
        Cookie: 'passauth_session=ok; passauth_readonly_preview=ok',
        'x-trada-preview-id': 'pv-richer-1',
      }
      executedSql.length = 0
      const previewBoot = await request(previewApp).get('/api/bootstrap').set(previewHeaders).expect(200)
      expect(previewBoot.headers['cache-control']).toBe('no-store')

      const previewContractsRes = await request(previewApp).get('/api/legal-contracts').set(previewHeaders).expect(200)
      expect(previewContractsRes.headers['cache-control']).toBe('no-store')
      const cPreview = (previewContractsRes.body.legalContracts as LegalContract[]).find(
        (c) => c.folioContractId === folioPreviewContract.id,
      )!
      expect(Number(cPreview.quantity)).toBe(800)
      expect(cPreview.quantityUnit).toBe('箱')
      expect(Number(cPreview.unitPrice)).toBe(220)
      expect(Number(cPreview.totalAmount)).toBe(176000)
      expect(cPreview.paymentDays).toBe(45)
      expect(Number(cPreview.lines?.[0]?.quantity)).toBe(800)
      expect(cPreview.lines?.[0]?.quantityUnit).toBe('箱')
      expect(Number(cPreview.lines?.[0]?.unitPrice)).toBe(220)
      expect(writeSqlCount()).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('executes ONLY 1 external watermark probe per GET /api/bootstrap and blocks pre-write mutation on monthly-locked executions', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'richer-knife2-'))
    try {
      const { pool, repo, profiles } = await createPactaRicherFixture()
      await seedMasterData(pool)
      const executedSql: string[] = []
      const origQuery = pool.query.bind(pool)
      pool.query = ((sql: unknown, ...rest: unknown[]) => {
        const text = typeof sql === 'string' ? sql : (sql as { text?: string })?.text ?? ''
        executedSql.push(text)
        return origQuery(sql as never, ...(rest as never[]))
      }) as typeof pool.query

      const app = createApp({
        coreDbPool: pool,
        profileRepository: profiles,
        businessRepository: repo,
        documentStorage: new FileDocumentStorage(dir),
        auth: {
          platformAuthMode: 'required',
          verifyPlatformAccess: async () => ({
            moduleKey: 'richer',
            accountId: admin.authUserId,
            username: 'admin',
            displayName: admin.displayName,
            isPlatformAdmin: true,
          }),
        },
      })

      // Warm up initial sync first
      await repo.ensureExternalDataSynced()

      // 1. Single GET /api/bootstrap (200) must run ONLY 1 external watermark probe across getBootstrapWatermark + ensureExternalDataSynced + listBusinessPortfolios
      executedSql.length = 0
      const bootRes = await request(app).get('/api/bootstrap').set('Cookie', 'passauth_session=ok').expect(200)
      expect(bootRes.headers.etag).toBeTruthy()
      const watermarkProbeQueries = executedSql.filter(
        (s) => /from\s+folio\.records/i.test(s) && /count\(\*\)/i.test(s),
      )
      expect(watermarkProbeQueries).toHaveLength(1)

      // 2. Single reportingSummary call must also run ONLY 1 external watermark probe despite nested listParties + listProducts
      executedSql.length = 0
      await repo.reportingSummary(admin)
      const reportWatermarkQueries = executedSql.filter(
        (s) => /from\s+folio\.records/i.test(s) && /count\(\*\)/i.test(s),
      )
      expect(reportWatermarkQueries).toHaveLength(1)

      // 3. Pre-write monthly lock guard: create deal + contract + synced execution, lock month via verified_profit_declarations, then update Pacta receipt
      await pool.query(`
        ALTER TABLE verified_profit_declarations ADD COLUMN IF NOT EXISTS month date;
        ALTER TABLE verified_profit_declarations ADD COLUMN IF NOT EXISTS currency text;
      `)
      const { clearCoreSchemaCache } = await import('@trada/core-db/folio-read')
      clearCoreSchemaCache(pool)

      const folioSale = await createFolioContract(pool, {
        title: '月锁保护销售合同 ML-01',
        contractKind: 'sale',
        documentNature: 'formal',
        ownEntityIds: ['f-own-1'],
        counterpartyEntityIds: ['f-cust-1'],
        currency: 'CNY',
        taxBasis: 'tax_inclusive',
        tradeTerm: 'DDP',
        priceBasis: 'delivered',
        paymentDays: 30,
        productQuotas: [
          { productId: 'f-prod-1', agreedQuantity: 1000, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 100, lineTotalAmount: 100000, taxRate: 13 },
        ],
        actorAuthUserId: admin.authUserId,
      })
      const deal = await repo.createDeal({ name: '月锁保护业务', customerGroupId: 'grp-1', customerPartyId: 'cust-1', productId: 'prod-1', ownerAuthUserId: admin.authUserId }, admin)
      await repo.ensureExternalDataSynced()
      const lcSale = (await repo.listLegalContracts(admin)).find((c) => c.folioContractId === folioSale.id)!
      await pool.query(`UPDATE legal_contracts SET deal_id = $1, status = 'effective' WHERE id = $2`, [deal.id, lcSale.id])

      const batch = await createPactaOrderBatch(pool, {
        businessType: 'normal_trade',
        orderDate: '2026-07-10',
        actorAuthUserId: admin.authUserId,
        lines: [
          {
            productId: 'f-prod-1',
            packageUnit: '箱',
            unitWeightKg: 10,
            orderedBoxQty: 100,
            allocations: [{ contractDirection: 'sale', folioContractId: folioSale.id, allocatedOrderedBoxQty: 100 }],
          },
        ],
      })
      await assignPactaDispatchAndPickup(pool, batch.dispatchBatchId, {
        pickupDate: '2026-07-10',
        shippingDate: '2026-07-10',
        arrivalDate: '2026-07-12',
        vehicles: [
          {
            vehicleNumber: '沪A99999',
            lineUpdates: [{ fulfillmentLineId: batch.lineIds[0]!, pickupBoxQty: 100 }],
          },
        ],
      })

      const syncInitial = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
      expect(syncInitial.createdCount).toBe(1)
      const execId = syncInitial.executionIds[0]!

      // Lock 2026-07 CNY on this deal via verified_profit_declarations
      await pool.query(
        `INSERT INTO verified_profit_declarations (id, deal_id, month, currency) VALUES ('vpd-lock-2026-07', $1, '2026-07-01', 'CNY')`,
        [deal.id],
      )

      // Update Pacta receipt to 80 boxes (would otherwise mutate executions.received_quantity & quantity)
      await recordPactaReceipt(pool, batch.lineIds[0]!, {
        receivedBoxQty: 80,
        actualReceivedDate: '2026-07-15',
      })

      const syncAfterLock = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
      expect(syncAfterLock.updatedCount).toBe(0)
      expect(syncAfterLock.skippedLockedCount).toBeGreaterThanOrEqual(1)

      // Verify executions row was NEVER mutated before monthly lock check
      const execRow = (
        await pool.query<{ quantity: string; received_quantity: string | null; settlement_qty_status: string }>(
          'select quantity, received_quantity, settlement_qty_status from executions where id = $1',
          [execId],
        )
      ).rows[0]!
      expect(Number(execRow.quantity)).toBe(100)
      expect(execRow.received_quantity).toBeNull()
      expect(execRow.settlement_qty_status).toBe('estimated_in_transit')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('[Verifier #1] isolates watermark probes per request so an in-flight probe from Request A never serves stale pre-edit prices to Request B', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'richer-verifier-wm-'))
    try {
      const { pool, repo, profiles } = await createPactaRicherFixture()
      await seedMasterData(pool)

      const folioSale = await createFolioContract(pool, {
        title: '跨请求水位隔离合同 ISO-01',
        contractKind: 'sale',
        documentNature: 'formal',
        ownEntityIds: ['f-own-1'],
        counterpartyEntityIds: ['f-cust-1'],
        currency: 'CNY',
        totalAmount: 120000,
        taxBasis: 'tax_inclusive',
        tradeTerm: 'DDP',
        priceBasis: 'delivered',
        paymentDays: 30,
        productQuotas: [
          { productId: 'f-prod-1', agreedQuantity: 1000, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 120, lineTotalAmount: 120000, taxRate: 13 },
        ],
        actorAuthUserId: admin.authUserId,
      })
      await repo.ensureExternalDataSynced()

      const app = createApp({
        coreDbPool: pool,
        profileRepository: profiles,
        businessRepository: repo,
        documentStorage: new FileDocumentStorage(dir),
        auth: {
          platformAuthMode: 'required',
          verifyPlatformAccess: async () => ({
            moduleKey: 'richer',
            accountId: admin.authUserId,
            username: 'admin',
            displayName: admin.displayName,
            isPlatformAdmin: true,
          }),
        },
      })

      // Hold the first contracts watermark probe (Request A) AFTER its pre-edit snapshot executes
      let holdNextProbe = true
      let releaseRequestAProbe!: () => void
      let requestAProbeCaptured!: () => void
      const probeCapturedPromise = new Promise<void>((resolve) => { requestAProbeCaptured = resolve })
      const releasePromise = new Promise<void>((resolve) => { releaseRequestAProbe = resolve })

      const origQuery = pool.query.bind(pool)
      pool.query = ((sql: unknown, ...rest: unknown[]) => {
        const text = typeof sql === 'string' ? sql : (sql as { text?: string })?.text ?? ''
        const isContractsWatermark = /from\s+folio\.records/i.test(text) && /from\s+folio\.contracts/i.test(text)
        if (holdNextProbe && isContractsWatermark) {
          holdNextProbe = false
          const preEditResultPromise = origQuery(sql as never, ...(rest as never[]))
          return (async () => {
            const preEditRes = await preEditResultPromise
            requestAProbeCaptured()
            await releasePromise
            return preEditRes
          })()
        }
        return origQuery(sql as never, ...(rest as never[]))
      }) as typeof pool.query

      // Start Request A (supertest Test is a lazy thenable — attach .then to actually dispatch HTTP immediately)
      const reqAPromise = request(app)
        .get('/api/legal-contracts')
        .set('Cookie', 'passauth_session=ok')
        .then((res) => res)
      await probeCapturedPromise

      // At t=2ms, Folio commits price edit 120 -> 220 while Request A's probe is STILL in-flight
      await updateFolioContract(pool, folioSale.id, {
        expectedVersion: folioSale.version,
        title: '跨请求水位隔离合同 ISO-01',
        contractKind: 'sale',
        documentNature: 'formal',
        ownEntityIds: ['f-own-1'],
        counterpartyEntityIds: ['f-cust-1'],
        currency: 'CNY',
        totalAmount: 220000,
        taxBasis: 'tax_inclusive',
        tradeTerm: 'DDP',
        priceBasis: 'delivered',
        paymentDays: 30,
        productQuotas: [
          { productId: 'f-prod-1', agreedQuantity: 1000, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 220, lineTotalAmount: 220000, taxRate: 13 },
        ],
        status: 'active',
        actorAuthUserId: admin.authUserId,
      })

      // At t=3ms, Request B arrives while Request A's probe is still suspended -> MUST run its own fresh probe and see 220 immediately!
      const reqBRes = await request(app).get('/api/legal-contracts').set('Cookie', 'passauth_session=ok').expect(200)
      const contractB = (reqBRes.body.legalContracts as LegalContract[]).find((c) => c.folioContractId === folioSale.id)!
      expect(Number(contractB.unitPrice)).toBe(220)
      expect(Number(contractB.lines?.[0]?.unitPrice)).toBe(220)

      releaseRequestAProbe()
      const reqARes = await reqAPromise
      expect(reqARes.status).toBe(200)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('[Verifier #2] excludes FK-retained removed high-sortOrder tier from active contract.lines so new executions use remaining active tier price', async () => {
    const { pool, repo } = await createPactaRicherFixture()
    await seedMasterData(pool)
    await pool.query(`
      ALTER TABLE contract_lines ADD COLUMN IF NOT EXISTS folio_contract_product_id text;
      ALTER TABLE contract_lines ADD COLUMN IF NOT EXISTS tier_index integer NOT NULL DEFAULT 0;
      ALTER TABLE contract_lines ADD COLUMN IF NOT EXISTS tier_label text;
      ALTER TABLE contract_lines ADD COLUMN IF NOT EXISTS ratio_percent numeric(7,4);
    `)
    const { clearCoreSchemaCache } = await import('@trada/core-db/folio-read')
    clearCoreSchemaCache(pool)

    const folioSale = await createFolioContract(pool, {
      title: '双阶梯撤销保护合同 TIER-01',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-cust-1'],
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      tradeTerm: 'DDP',
      priceBasis: 'delivered',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-1', tierIndex: 0, tierLabel: '基础阶梯', agreedQuantity: 500, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 100, lineTotalAmount: 50000, taxRate: 13 },
        { productId: 'f-prod-1', tierIndex: 1, tierLabel: '高价阶梯', agreedQuantity: 500, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 300, lineTotalAmount: 150000, taxRate: 13 },
      ],
      actorAuthUserId: admin.authUserId,
    })
    await repo.ensureExternalDataSynced()
    const lcBefore = (await repo.listLegalContracts(admin)).find((c) => c.folioContractId === folioSale.id)!
    await pool.query(`UPDATE legal_contracts SET status = 'effective' WHERE id = $1`, [lcBefore.id])

    // Dispatch & sync Execution #1 -> matches high sortOrder tier (300) and records FK sale_contract_line_id
    const batch1 = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      orderDate: '2026-08-01',
      actorAuthUserId: admin.authUserId,
      lines: [
        { productId: 'f-prod-1', packageUnit: '箱', unitWeightKg: 10, orderedBoxQty: 10, allocations: [{ contractDirection: 'sale', folioContractId: folioSale.id, allocatedOrderedBoxQty: 10 }] },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batch1.dispatchBatchId, {
      pickupDate: '2026-08-01',
      shippingDate: '2026-08-01',
      arrivalDate: '2026-08-02',
      vehicles: [{ vehicleNumber: '沪A11111', lineUpdates: [{ fulfillmentLineId: batch1.lineIds[0]!, pickupBoxQty: 10 }] }],
    })
    const sync1 = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(sync1.createdCount).toBe(1)
    const exec1 = (await repo.listExecutions(admin)).find((e) => e.id === sync1.executionIds[0])!
    expect(exec1.profitSnapshot.revenueAmount).toBe('3000.00')
    expect(exec1.saleContractLineId).toBeTruthy()
    const removedTierLineId = exec1.saleContractLineId!

    // Remove high-price tier (tierIndex=1) in Folio, leaving only tierIndex=0 (unitPrice=100)
    await updateFolioContract(pool, folioSale.id, {
      expectedVersion: folioSale.version,
      title: '双阶梯撤销保护合同 TIER-01',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-cust-1'],
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      tradeTerm: 'DDP',
      priceBasis: 'delivered',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-1', tierIndex: 0, tierLabel: '基础阶梯', agreedQuantity: 500, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 100, lineTotalAmount: 50000, taxRate: 13 },
      ],
      status: 'active',
      actorAuthUserId: admin.authUserId,
    })

    // Sync succeeds without FK error, archives removedTierLineId physically, and excludes it from active contract.lines
    await repo.ensureExternalDataSynced()
    const retainedRow = (
      await pool.query<{ change_reason: string | null; folio_contract_product_id: string | null }>(
        'select change_reason, folio_contract_product_id from contract_lines where id = $1',
        [removedTierLineId],
      )
    ).rows[0]!
    expect(retainedRow.change_reason).toBe('folio_line_removed_fk_retained')
    expect(retainedRow.folio_contract_product_id).toBeNull()

    const lcAfter = (await repo.listLegalContracts(admin)).find((c) => c.folioContractId === folioSale.id)!
    expect(lcAfter.lines).toHaveLength(1)
    expect(Number(lcAfter.lines![0]!.unitPrice)).toBe(100)

    // Dispatch & sync Execution #2 -> MUST price at remaining active tier 100 (10 * 100 = 1000.00), NOT deleted 300!
    const batch2 = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      orderDate: '2026-08-05',
      actorAuthUserId: admin.authUserId,
      lines: [
        { productId: 'f-prod-1', packageUnit: '箱', unitWeightKg: 10, orderedBoxQty: 10, allocations: [{ contractDirection: 'sale', folioContractId: folioSale.id, allocatedOrderedBoxQty: 10 }] },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batch2.dispatchBatchId, {
      pickupDate: '2026-08-05',
      shippingDate: '2026-08-05',
      arrivalDate: '2026-08-06',
      vehicles: [{ vehicleNumber: '沪A22222', lineUpdates: [{ fulfillmentLineId: batch2.lineIds[0]!, pickupBoxQty: 10 }] }],
    })
    const sync2 = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(sync2.createdCount).toBe(1)
    const exec2 = (await repo.listExecutions(admin)).find((e) => e.pactaFulfillmentLineId === batch2.lineIds[0])!
    expect(exec2.profitSnapshot.revenueAmount).toBe('1000.00')
  })

  it('[Verifier #3] preserves non-zero warehouse_pool_mwac purchase cost on pure-sale unlocked resyncs and syncs ledger quantity', async () => {
    const { pool, repo } = await createPactaRicherFixture()
    await seedMasterData(pool)
    await pool.query(`
      CREATE TABLE warehouse_pool_cost_ledgers (
        id text PRIMARY KEY,
        warehouse_folio_id text NOT NULL,
        product_id text NOT NULL,
        currency text NOT NULL,
        tax_basis text NOT NULL,
        event_type text NOT NULL,
        source_contract_id text,
        source_execution_id text REFERENCES executions(id),
        quantity numeric(18,3) NOT NULL,
        unit_cost numeric(18,6),
        total_cost numeric(18,2),
        running_pool_qty numeric(18,3) NOT NULL,
        running_mwac_unit_cost numeric(18,6),
        occurred_on date NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO warehouse_pool_cost_ledgers (
        id, warehouse_folio_id, product_id, currency, tax_basis, event_type,
        quantity, unit_cost, total_cost, running_pool_qty, running_mwac_unit_cost, occurred_on
      ) VALUES (
        'wl-in-1', 'wh-port-1', 'prod-1', 'CNY', 'tax_inclusive', 'inbound_stockpile',
        500.000, 75.000000, 37500.00, 500.000, 75.000000, '2026-08-01'
      );
    `)
    const { clearCoreSchemaCache } = await import('@trada/core-db/folio-read')
    clearCoreSchemaCache(pool)

    const folioSale = await createFolioContract(pool, {
      title: '纯销售备库MWAC合同 MWAC-01',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-cust-1'],
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      tradeTerm: 'DDP',
      priceBasis: 'delivered',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-1', agreedQuantity: 500, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 120, lineTotalAmount: 60000, taxRate: 13 },
      ],
      actorAuthUserId: admin.authUserId,
    })
    await repo.ensureExternalDataSynced()
    const lcSale = (await repo.listLegalContracts(admin)).find((c) => c.folioContractId === folioSale.id)!
    await pool.query(`UPDATE legal_contracts SET status = 'effective' WHERE id = $1`, [lcSale.id])

    const batch = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      orderDate: '2026-08-10',
      actorAuthUserId: admin.authUserId,
      lines: [
        {
          productId: 'f-prod-1',
          packageUnit: '箱',
          unitWeightKg: 10,
          orderedBoxQty: 100,
          allocations: [
            {
              contractDirection: 'sale',
              folioContractId: folioSale.id,
              allocatedOrderedBoxQty: 100,
              costSourceMode: 'warehouse_pool_mwac',
              targetWarehouseFolioId: 'wh-port-1',
            },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batch.dispatchBatchId, {
      pickupDate: '2026-08-10',
      shippingDate: '2026-08-10',
      arrivalDate: '2026-08-12',
      vehicles: [{ vehicleNumber: '沪A33333', lineUpdates: [{ fulfillmentLineId: batch.lineIds[0]!, pickupBoxQty: 100 }] }],
    })

    const sync1 = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(sync1.createdCount).toBe(1)
    const execId = sync1.executionIds[0]!
    const execBefore = (await repo.listExecutions(admin)).find((e) => e.id === execId)!
    expect(execBefore.profitSnapshot.purchaseCostAmount).toBe('7500.00')
    expect(execBefore.profitSnapshot.revenueAmount).toBe('12000.00')

    // Update receipt date (same 100 boxes) -> unlocked resync MUST preserve 7500.00 (NEVER overwrite with 0.00!)
    await recordPactaReceipt(pool, batch.lineIds[0]!, {
      receivedBoxQty: 100,
      actualReceivedDate: '2026-08-15',
    })
    const sync2 = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(sync2.updatedCount).toBe(1)
    const execAfterDate = (await repo.listExecutions(admin)).find((e) => e.id === execId)!
    expect(execAfterDate.actualReceivedDate).toBe('2026-08-15')
    expect(execAfterDate.profitSnapshot.purchaseCostAmount).toBe('7500.00')
    expect(execAfterDate.profitSnapshot.revenueAmount).toBe('12000.00')

    // Also update received quantity to 80 boxes -> scales MWAC cost by frozen unit_cost (80 * 75 = 6000.00) and updates ledger
    await recordPactaReceipt(pool, batch.lineIds[0]!, {
      receivedBoxQty: 80,
      actualReceivedDate: '2026-08-16',
    })
    const sync3 = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(sync3.updatedCount).toBe(1)
    const execAfterQty = (await repo.listExecutions(admin)).find((e) => e.id === execId)!
    expect(execAfterQty.profitSnapshot.purchaseCostAmount).toBe('6000.00')
    const outLedger = (
      await pool.query<{ quantity: string; total_cost: string; running_pool_qty: string }>(
        `select quantity, total_cost, running_pool_qty from warehouse_pool_cost_ledgers where source_execution_id = $1 and event_type = 'outbound_consumption'`,
        [execId],
      )
    ).rows[0]!
    expect(Number(outLedger.quantity)).toBe(-80)
    expect(Number(outLedger.total_cost)).toBe(6000)
    expect(Number(outLedger.running_pool_qty)).toBe(420)
  })

  it('[Verifier #4] blocks resync via original deal monthly lock even after contract is re-bound to an unlocked deal B', async () => {
    const { pool, repo } = await createPactaRicherFixture()
    await seedMasterData(pool)
    await pool.query(`
      ALTER TABLE verified_profit_declarations ADD COLUMN IF NOT EXISTS month date;
      ALTER TABLE verified_profit_declarations ADD COLUMN IF NOT EXISTS currency text;
    `)
    const { clearCoreSchemaCache } = await import('@trada/core-db/folio-read')
    clearCoreSchemaCache(pool)

    const dealA = await repo.createDeal({ name: '已锁账原业务A', customerGroupId: 'grp-1', customerPartyId: 'cust-1', productId: 'prod-1', ownerAuthUserId: admin.authUserId }, admin)
    const dealB = await repo.createDeal({ name: '未锁账新业务B', customerGroupId: 'grp-1', customerPartyId: 'cust-1', productId: 'prod-1', ownerAuthUserId: admin.authUserId }, admin)

    const folioSale = await createFolioContract(pool, {
      title: '改绑业务月锁防绕过合同 REBIND-01',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-cust-1'],
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      tradeTerm: 'DDP',
      priceBasis: 'delivered',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-1', agreedQuantity: 1000, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 100, lineTotalAmount: 100000, taxRate: 13 },
      ],
      actorAuthUserId: admin.authUserId,
    })
    await repo.ensureExternalDataSynced()
    const lcSale = (await repo.listLegalContracts(admin)).find((c) => c.folioContractId === folioSale.id)!
    await pool.query(`UPDATE legal_contracts SET deal_id = $1, status = 'effective' WHERE id = $2`, [dealA.id, lcSale.id])

    const batch = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      orderDate: '2026-07-10',
      actorAuthUserId: admin.authUserId,
      lines: [
        { productId: 'f-prod-1', packageUnit: '箱', unitWeightKg: 10, orderedBoxQty: 100, allocations: [{ contractDirection: 'sale', folioContractId: folioSale.id, allocatedOrderedBoxQty: 100 }] },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batch.dispatchBatchId, {
      pickupDate: '2026-07-10',
      shippingDate: '2026-07-10',
      arrivalDate: '2026-07-12',
      vehicles: [{ vehicleNumber: '沪A44444', lineUpdates: [{ fulfillmentLineId: batch.lineIds[0]!, pickupBoxQty: 100 }] }],
    })
    const sync1 = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(sync1.createdCount).toBe(1)
    const execId = sync1.executionIds[0]!

    // Lock Deal A for 2026-07 CNY, then move contract from Deal A to unlocked Deal B
    await pool.query(
      `INSERT INTO verified_profit_declarations (id, deal_id, month, currency) VALUES ('vpd-deal-a-2026-07', $1, '2026-07-01', 'CNY')`,
      [dealA.id],
    )
    await pool.query(`UPDATE legal_contracts SET deal_id = $1 WHERE id = $2`, [dealB.id, lcSale.id])

    // Update receipt -> resync MUST still check original dealA's monthly lock and skip mutation!
    await recordPactaReceipt(pool, batch.lineIds[0]!, {
      receivedBoxQty: 80,
      actualReceivedDate: '2026-07-16',
    })
    const sync2 = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(sync2.skippedLockedCount).toBe(1)
    expect(sync2.updatedCount).toBe(0)

    const execRow = (
      await pool.query<{ deal_id: string | null; quantity: string; received_quantity: string | null }>(
        'select deal_id, quantity, received_quantity from executions where id = $1',
        [execId],
      )
    ).rows[0]!
    expect(execRow.deal_id).toBe(dealA.id)
    expect(Number(execRow.quantity)).toBe(100)
    expect(execRow.received_quantity).toBeNull()
  })

  it('[Verifier #5] does NOT advance lastContractWatermark when target tables are missing, auto-backfilling once tables appear without source changes', async () => {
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
    const { Pool } = db.adapters.createPg()
    const pool = new Pool()
    await ensureCoreSchema(pool)

    // Seed folio.records and folio.contracts BEFORE Richer's local tables (legal_contracts, etc.) exist
    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields, availability, version) VALUES
        ('f-own-late', 'entities', 'FE-900001', '{"全名":"延迟建表我方","角色":["我方"],"资料状态":"正常"}'::jsonb, 'available', 1),
        ('f-cust-late', 'entities', 'FE-900002', '{"全名":"延迟建表客户","角色":["客户"],"资料状态":"正常"}'::jsonb, 'available', 1);
    `)
    const fc = await createFolioContract(pool, {
      title: '缺表恢复自动补同步合同 LATE-01',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['f-own-late'],
      counterpartyEntityIds: ['f-cust-late'],
      currency: 'CNY',
      actorAuthUserId: admin.authUserId,
    })

    const repo = new PostgresRicherBusinessRepository(pool)

    // First sync runs while legal_contracts does NOT exist -> must NOT throw and must NOT advance watermarks
    await repo.ensureExternalDataSynced({ scope: 'contracts' })

    // Now create Richer's target tables WITHOUT modifying folio.records or folio.contracts (source watermark unchanged!)
    await pool.query(`
      CREATE TABLE categories (id text PRIMARY KEY, name text NOT NULL UNIQUE, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE customer_groups (id text PRIMARY KEY, name text NOT NULL UNIQUE, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE own_entities (id text PRIMARY KEY, name text NOT NULL UNIQUE, short_name text, tax_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE parties (id text PRIMARY KEY, name text NOT NULL UNIQUE, tax_id text, customer_group_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE party_roles (id text PRIMARY KEY, party_id text NOT NULL, role text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE products (id text PRIMARY KEY, code text NOT NULL UNIQUE, name text NOT NULL, category_id text NOT NULL, specification text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE legal_contracts (
        id text PRIMARY KEY, deal_id text, direction text NOT NULL, folio_contract_kind text, own_entity_id text, party_id text,
        customer_title_id text, contract_number text NOT NULL, title text, document_nature text, contract_structure text NOT NULL DEFAULT 'complete',
        currency text, quantity numeric(18,3), quantity_unit text, pricing_mode text NOT NULL DEFAULT 'unit_price',
        unit_price numeric(18,6), total_amount numeric(18,2), tax_basis text, tax_rate numeric(5,2), price_basis text, trade_term text,
        payment_days integer, execution_start_date date, execution_end_date date, signed_date date, effective_date date,
        expiry_date date, status text NOT NULL DEFAULT 'draft', current_revision integer NOT NULL DEFAULT 1,
        owner_auth_user_id text NOT NULL DEFAULT 'system', folio_contract_id text, folio_code text,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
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
      CREATE TABLE documents (id text PRIMARY KEY, file_name text NOT NULL, mime_type text NOT NULL, byte_size integer NOT NULL, sha256 text NOT NULL, storage_key text NOT NULL, owner_auth_user_id text NOT NULL, contract_revision_id text, root_document_id text, version integer NOT NULL DEFAULT 1, is_current integer NOT NULL DEFAULT 1, document_kind text NOT NULL DEFAULT 'supporting', change_reason text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE document_links (id text PRIMARY KEY, document_id text NOT NULL, linked_type text NOT NULL, linked_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE contract_document_heads (contract_id text PRIMARY KEY, document_id text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    `)

    // Second sync (with IDENTICAL source watermark!) MUST now automatically backfill legal_contracts!
    await repo.ensureExternalDataSynced({ scope: 'contracts' })
    const synced = await pool.query<{ title: string }>('select title from legal_contracts where folio_contract_id = $1', [fc.id])
    expect(synced.rows).toHaveLength(1)
    expect(synced.rows[0]!.title).toBe('缺表恢复自动补同步合同 LATE-01')
  })

  it('[Knife2-Final #1] clears active contract_lines and header/rev1 residual unit_price when Folio removes the last product line so new executions never reuse stale price', async () => {
    const { pool, repo } = await createPactaRicherFixture()
    await seedMasterData(pool)
    await pool.query(`
      ALTER TABLE contract_lines ADD COLUMN IF NOT EXISTS folio_contract_product_id text;
      ALTER TABLE contract_lines ADD COLUMN IF NOT EXISTS tier_index integer NOT NULL DEFAULT 0;
      ALTER TABLE contract_lines ADD COLUMN IF NOT EXISTS tier_label text;
      ALTER TABLE contract_lines ADD COLUMN IF NOT EXISTS ratio_percent numeric(7,4);
    `)
    const { clearCoreSchemaCache } = await import('@trada/core-db/folio-read')
    clearCoreSchemaCache(pool)

    const folioSale = await createFolioContract(pool, {
      title: '清空明细合同 EMPTY-01',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-cust-1'],
      currency: 'CNY',
      totalAmount: 18000,
      taxBasis: 'tax_inclusive',
      tradeTerm: 'DDP',
      priceBasis: 'delivered',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-1', agreedQuantity: 100, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 180, lineTotalAmount: 18000, taxRate: 13 },
      ],
      actorAuthUserId: admin.authUserId,
    })
    await repo.ensureExternalDataSynced()
    const lcBefore = (await repo.listLegalContracts(admin)).find((c) => c.folioContractId === folioSale.id)!
    await pool.query(`UPDATE legal_contracts SET status = 'effective' WHERE id = $1`, [lcBefore.id])

    // Sync Execution #1 referencing the single line (gets 10 * 180 = 1800.00)
    const batch1 = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      orderDate: '2026-09-01',
      actorAuthUserId: admin.authUserId,
      lines: [
        { productId: 'f-prod-1', packageUnit: '箱', unitWeightKg: 10, orderedBoxQty: 10, allocations: [{ contractDirection: 'sale', folioContractId: folioSale.id, allocatedOrderedBoxQty: 10 }] },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batch1.dispatchBatchId, {
      pickupDate: '2026-09-01',
      shippingDate: '2026-09-01',
      arrivalDate: '2026-09-02',
      vehicles: [{ vehicleNumber: '沪A55551', lineUpdates: [{ fulfillmentLineId: batch1.lineIds[0]!, pickupBoxQty: 10 }] }],
    })
    const sync1 = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(sync1.createdCount).toBe(1)
    const exec1 = (await repo.listExecutions(admin)).find((e) => e.id === sync1.executionIds[0])!
    expect(exec1.profitSnapshot.revenueAmount).toBe('1800.00')
    const oldLineId = exec1.saleContractLineId!
    expect(oldLineId).toBeTruthy()

    // Remove the LAST product line in Folio (0 lines, null totalAmount)
    await updateFolioContract(pool, folioSale.id, {
      expectedVersion: folioSale.version,
      title: '清空明细合同 EMPTY-01',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-cust-1'],
      currency: 'CNY',
      totalAmount: null,
      taxBasis: 'tax_inclusive',
      tradeTerm: 'DDP',
      priceBasis: 'delivered',
      paymentDays: 30,
      productQuotas: [],
      status: 'active',
      actorAuthUserId: admin.authUserId,
    })

    await repo.ensureExternalDataSynced()

    // 1. Referenced line archived out of active pricing (preserving FK)
    const archivedLine = (
      await pool.query<{ change_reason: string | null; folio_contract_product_id: string | null }>(
        'select change_reason, folio_contract_product_id from contract_lines where id = $1',
        [oldLineId],
      )
    ).rows[0]!
    expect(archivedLine.change_reason).toBe('folio_line_removed_fk_retained')
    expect(archivedLine.folio_contract_product_id).toBeNull()

    // 2. Both legal_contracts header and rev-1 residual pricing cleared to null
    const lcAfter = (await repo.listLegalContracts(admin)).find((c) => c.folioContractId === folioSale.id)!
    expect(lcAfter.lines).toHaveLength(0)
    expect(lcAfter.unitPrice).toBeNull()
    expect(lcAfter.quantity).toBeNull()
    expect(lcAfter.totalAmount).toBeNull()
    expect(lcAfter.revisions[0]?.unitPrice).toBeNull()
    expect(lcAfter.revisions[0]?.totalAmount).toBeNull()

    // 3. New fulfillment execution MUST fail pricing (pendingQuoteCount=1, createdCount=0), NEVER fall back to old 180!
    const batch2 = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      orderDate: '2026-09-05',
      actorAuthUserId: admin.authUserId,
      lines: [
        { productId: 'f-prod-1', packageUnit: '箱', unitWeightKg: 10, orderedBoxQty: 10, allocations: [{ contractDirection: 'sale', folioContractId: folioSale.id, allocatedOrderedBoxQty: 10 }] },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batch2.dispatchBatchId, {
      pickupDate: '2026-09-05',
      shippingDate: '2026-09-05',
      arrivalDate: '2026-09-06',
      vehicles: [{ vehicleNumber: '沪A55552', lineUpdates: [{ fulfillmentLineId: batch2.lineIds[0]!, pickupBoxQty: 10 }] }],
    })
    const sync2 = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(sync2.createdCount).toBe(0)
    expect(sync2.pendingQuoteCount).toBe(2)
    const execsAfterClear = await repo.listExecutions(admin)
    expect(execsAfterClear.find((e) => e.pactaFulfillmentLineId === batch2.lineIds[0])).toBeUndefined()
  })

  it('[Knife2-Final #2] does NOT advance contract watermark when public.contract_lines is missing, and auto-backfills lines once table is created with ZERO Folio source changes', async () => {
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
    const { Pool } = db.adapters.createPg()
    const pool = new Pool()
    await ensureCoreSchema(pool)

    await pool.query(`
      CREATE TABLE categories (id text PRIMARY KEY, name text NOT NULL UNIQUE, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE customer_groups (id text PRIMARY KEY, name text NOT NULL UNIQUE, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE own_entities (id text PRIMARY KEY, name text NOT NULL UNIQUE, short_name text, tax_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE parties (id text PRIMARY KEY, name text NOT NULL UNIQUE, tax_id text, customer_group_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE party_roles (id text PRIMARY KEY, party_id text NOT NULL, role text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE products (id text PRIMARY KEY, code text NOT NULL UNIQUE, name text NOT NULL, category_id text NOT NULL, specification text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE legal_contracts (
        id text PRIMARY KEY, deal_id text, direction text NOT NULL, folio_contract_kind text, own_entity_id text, party_id text,
        customer_title_id text, contract_number text NOT NULL, title text, document_nature text, contract_structure text NOT NULL DEFAULT 'complete',
        currency text, quantity numeric(18,3), quantity_unit text, pricing_mode text NOT NULL DEFAULT 'unit_price',
        unit_price numeric(18,6), total_amount numeric(18,2), tax_basis text, tax_rate numeric(5,2), price_basis text, trade_term text,
        payment_days integer, execution_start_date date, execution_end_date date, signed_date date, effective_date date,
        expiry_date date, status text NOT NULL DEFAULT 'draft', current_revision integer NOT NULL DEFAULT 1,
        owner_auth_user_id text NOT NULL DEFAULT 'system', folio_contract_id text, folio_code text,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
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
      CREATE TABLE documents (id text PRIMARY KEY, file_name text NOT NULL, mime_type text NOT NULL, byte_size integer NOT NULL, sha256 text NOT NULL, storage_key text NOT NULL, owner_auth_user_id text NOT NULL, contract_revision_id text, root_document_id text, version integer NOT NULL DEFAULT 1, is_current integer NOT NULL DEFAULT 1, document_kind text NOT NULL DEFAULT 'supporting', change_reason text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE document_links (id text PRIMARY KEY, document_id text NOT NULL, linked_type text NOT NULL, linked_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE contract_document_heads (contract_id text PRIMARY KEY, document_id text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO folio.records (id, kind, code, fields, availability, version) VALUES
        ('f-own-cl', 'entities', 'FE-910001', '{"全名":"缺明细表我方","角色":["我方"],"资料状态":"正常"}'::jsonb, 'available', 1),
        ('f-cust-cl', 'entities', 'FE-910002', '{"全名":"缺明细表客户","角色":["客户"],"资料状态":"正常"}'::jsonb, 'available', 1),
        ('f-prod-cl', 'products', 'FP-910001', '{"产品名称":"缺明细表产品","简称":"缺明细表产品","资料状态":"正常"}'::jsonb, 'available', 1);
    `)

    const fc = await createFolioContract(pool, {
      title: '延迟建明细表自动回填合同 CL-LATE-01',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['f-own-cl'],
      counterpartyEntityIds: ['f-cust-cl'],
      currency: 'CNY',
      totalAmount: 19000,
      taxBasis: 'tax_inclusive',
      tradeTerm: 'DDP',
      priceBasis: 'delivered',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-cl', agreedQuantity: 200, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 95, lineTotalAmount: 19000, taxRate: 13 },
      ],
      actorAuthUserId: admin.authUserId,
    })

    const repo = new PostgresRicherBusinessRepository(pool)

    // 1. First sync runs while public.contract_lines does NOT exist -> header created, watermark MUST NOT advance
    await repo.ensureExternalDataSynced({ scope: 'contracts' })
    const lcRow = (await pool.query<{ id: string }>('select id from legal_contracts where folio_contract_id = $1', [fc.id])).rows[0]
    expect(lcRow).toBeTruthy()

    // 2. Now create public.contract_lines WITHOUT touching any row in folio.contracts or folio.contract_products!
    await pool.query(`
      CREATE TABLE contract_lines (
        id text PRIMARY KEY,
        contract_id text NOT NULL,
        product_id text NOT NULL,
        folio_contract_product_id text,
        tier_index integer NOT NULL DEFAULT 0,
        tier_label text,
        ratio_percent numeric(7,4),
        quantity numeric(18,3),
        quantity_unit text,
        unit_weight_kg numeric(18,4),
        pricing_mode text NOT NULL DEFAULT 'unit_price',
        unit_price numeric(18,6),
        total_amount numeric(18,2),
        tax_rate numeric(5,2),
        tax_basis text,
        trade_term text,
        price_basis text,
        payment_days integer,
        valid_from date,
        valid_to date,
        source_file_id text,
        change_reason text NOT NULL DEFAULT '',
        sort_order integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
    `)

    // 3. Second sync with IDENTICAL Folio watermark MUST auto-backfill public.contract_lines!
    await repo.ensureExternalDataSynced({ scope: 'contracts' })
    const backfilledLines = (
      await pool.query<{ product_id: string; quantity: string; unit_price: string }>(
        'select product_id, quantity, unit_price from contract_lines where contract_id = $1',
        [lcRow!.id],
      )
    ).rows
    expect(backfilledLines).toHaveLength(1)
    expect(Number(backfilledLines[0]!.quantity)).toBe(200)
    expect(Number(backfilledLines[0]!.unit_price)).toBe(95)

    // 4. Subsequent sync with unchanged Folio watermark executes 0 writes because watermark is now cleanly advanced
    const writes: string[] = []
    const origQ = pool.query.bind(pool)
    pool.query = ((sql: unknown, ...rest: unknown[]) => {
      const text = typeof sql === 'string' ? sql : (sql as { text?: string })?.text ?? ''
      if (/^\s*(insert|update|delete)\b/i.test(text)) writes.push(text)
      return origQ(sql as never, ...(rest as never[]))
    }) as typeof pool.query
    await repo.ensureExternalDataSynced({ scope: 'contracts' })
    expect(writes).toHaveLength(0)
  })

  it('[Knife2-Final #3] replays warehouse_pool_cost_ledgers chronologically on outbound qty change (in 100@10 -> out 50->25 -> in 50@20 => pool 125@14.000000 and downstream out 10 => 140.00)', async () => {
    const { pool, repo } = await createPactaRicherFixture()
    await seedMasterData(pool)
    await pool.query(`
      CREATE TABLE warehouse_pool_cost_ledgers (
        id text PRIMARY KEY,
        warehouse_folio_id text NOT NULL,
        product_id text NOT NULL,
        currency text NOT NULL,
        tax_basis text NOT NULL,
        event_type text NOT NULL,
        source_contract_id text,
        source_execution_id text REFERENCES executions(id),
        quantity numeric(18,3) NOT NULL,
        unit_cost numeric(18,6),
        total_cost numeric(18,2),
        running_pool_qty numeric(18,3) NOT NULL,
        running_mwac_unit_cost numeric(18,6),
        occurred_on date NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      -- Step 1: Inbound 100 @ 10 on 2026-08-01 (running 100 @ 10)
      INSERT INTO warehouse_pool_cost_ledgers (
        id, warehouse_folio_id, product_id, currency, tax_basis, event_type,
        quantity, unit_cost, total_cost, running_pool_qty, running_mwac_unit_cost, occurred_on, created_at
      ) VALUES (
        'wl-replay-in-1', 'wh-replay-1', 'prod-1', 'CNY', 'tax_inclusive', 'inbound_stockpile',
        100.000, 10.000000, 1000.00, 100.000, 10.000000, '2026-08-01', '2026-08-01T08:00:00Z'
      );
    `)
    const { clearCoreSchemaCache } = await import('@trada/core-db/folio-read')
    clearCoreSchemaCache(pool)

    const folioSale = await createFolioContract(pool, {
      title: 'MWAC时间序重放销售合同 REPLAY-01',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-cust-1'],
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      tradeTerm: 'DDP',
      priceBasis: 'delivered',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-1', agreedQuantity: 500, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 30, lineTotalAmount: 15000, taxRate: 13 },
      ],
      actorAuthUserId: admin.authUserId,
    })
    await repo.ensureExternalDataSynced()
    const lcSale = (await repo.listLegalContracts(admin)).find((c) => c.folioContractId === folioSale.id)!
    await pool.query(`UPDATE legal_contracts SET status = 'effective' WHERE id = $1`, [lcSale.id])

    // Step 2: Outbound 50 @ 10 on 2026-08-05 (running 50 @ 10)
    const batch1 = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      orderDate: '2026-08-05',
      actorAuthUserId: admin.authUserId,
      lines: [
        {
          productId: 'f-prod-1',
          packageUnit: '箱',
          unitWeightKg: 10,
          orderedBoxQty: 50,
          allocations: [
            {
              contractDirection: 'sale',
              folioContractId: folioSale.id,
              allocatedOrderedBoxQty: 50,
              costSourceMode: 'warehouse_pool_mwac',
              targetWarehouseFolioId: 'wh-replay-1',
            },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batch1.dispatchBatchId, {
      pickupDate: '2026-08-05',
      shippingDate: '2026-08-05',
      arrivalDate: '2026-08-06',
      vehicles: [{ vehicleNumber: '沪A66661', lineUpdates: [{ fulfillmentLineId: batch1.lineIds[0]!, pickupBoxQty: 50 }] }],
    })
    const sync1 = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(sync1.createdCount).toBe(1)
    const exec1Id = sync1.executionIds[0]!
    const exec1Before = (await repo.listExecutions(admin)).find((e) => e.id === exec1Id)!
    expect(exec1Before.profitSnapshot.purchaseCostAmount).toBe('500.00')

    // Step 3: Inbound 50 @ 20 on 2026-08-10 (initially running 100 @ 15)
    await pool.query(`
      INSERT INTO warehouse_pool_cost_ledgers (
        id, warehouse_folio_id, product_id, currency, tax_basis, event_type,
        quantity, unit_cost, total_cost, running_pool_qty, running_mwac_unit_cost, occurred_on, created_at
      ) VALUES (
        'wl-replay-in-2', 'wh-replay-1', 'prod-1', 'CNY', 'tax_inclusive', 'inbound_stockpile',
        50.000, 20.000000, 1000.00, 100.000, 15.000000, '2026-08-10', '2026-08-10T08:00:00Z'
      );
    `)

    // Step 3b: Existing unlocked downstream outbound of 10 boxes on 2026-08-12 -> initially priced at 15 => 150.00
    const batchDownstream = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      orderDate: '2026-08-12',
      actorAuthUserId: admin.authUserId,
      lines: [
        {
          productId: 'f-prod-1',
          packageUnit: '箱',
          unitWeightKg: 10,
          orderedBoxQty: 10,
          allocations: [
            {
              contractDirection: 'sale',
              folioContractId: folioSale.id,
              allocatedOrderedBoxQty: 10,
              costSourceMode: 'warehouse_pool_mwac',
              targetWarehouseFolioId: 'wh-replay-1',
            },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batchDownstream.dispatchBatchId, {
      pickupDate: '2026-08-12',
      shippingDate: '2026-08-12',
      arrivalDate: '2026-08-13',
      vehicles: [{ vehicleNumber: '沪A66660', lineUpdates: [{ fulfillmentLineId: batchDownstream.lineIds[0]!, pickupBoxQty: 10 }] }],
    })
    const syncDownstreamInitial = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(syncDownstreamInitial.createdCount).toBe(1)
    const downstreamExecBefore = (await repo.listExecutions(admin)).find((e) => e.pactaFulfillmentLineId === batchDownstream.lineIds[0])!
    expect(downstreamExecBefore.profitSnapshot.purchaseCostAmount).toBe('150.00')

    // Step 4: Modify Step 2 outbound from 50 -> 25 and resync -> replays Step 3 inbound to 125.000 @ 14.000000 AND updates unlocked downstream execution 150.00 -> 140.00!
    await recordPactaReceipt(pool, batch1.lineIds[0]!, {
      receivedBoxQty: 25,
      actualReceivedDate: '2026-08-07',
    })
    const sync2 = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(sync2.updatedCount).toBe(1)

    const exec1After = (await repo.listExecutions(admin)).find((e) => e.id === exec1Id)!
    expect(exec1After.profitSnapshot.purchaseCostAmount).toBe('250.00')

    const latestInbound = (
      await pool.query<{ running_pool_qty: string; running_mwac_unit_cost: string }>(
        `select running_pool_qty, running_mwac_unit_cost from warehouse_pool_cost_ledgers where id = 'wl-replay-in-2'`,
      )
    ).rows[0]!
    expect(Number(latestInbound.running_pool_qty).toFixed(3)).toBe('125.000')
    expect(Number(latestInbound.running_mwac_unit_cost).toFixed(6)).toBe('14.000000')

    // Unlocked downstream execution automatically refreshed from 150.00 -> 140.00 (10 * 14)
    const downstreamExecAfter = (await repo.listExecutions(admin)).find((e) => e.id === downstreamExecBefore.id)!
    expect(downstreamExecAfter.profitSnapshot.purchaseCostAmount).toBe('140.00')

    // Step 5: Brand-new outbound of 10 boxes on 2026-08-15 MUST consume at recalculated MWAC 14.000000 -> purchaseCostAmount = 140.00!
    const batch2 = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      orderDate: '2026-08-15',
      actorAuthUserId: admin.authUserId,
      lines: [
        {
          productId: 'f-prod-1',
          packageUnit: '箱',
          unitWeightKg: 10,
          orderedBoxQty: 10,
          allocations: [
            {
              contractDirection: 'sale',
              folioContractId: folioSale.id,
              allocatedOrderedBoxQty: 10,
              costSourceMode: 'warehouse_pool_mwac',
              targetWarehouseFolioId: 'wh-replay-1',
            },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batch2.dispatchBatchId, {
      pickupDate: '2026-08-15',
      shippingDate: '2026-08-15',
      arrivalDate: '2026-08-16',
      vehicles: [{ vehicleNumber: '沪A66662', lineUpdates: [{ fulfillmentLineId: batch2.lineIds[0]!, pickupBoxQty: 10 }] }],
    })
    const sync3 = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(sync3.createdCount).toBe(1)
    const exec2 = (await repo.listExecutions(admin)).find((e) => e.pactaFulfillmentLineId === batch2.lineIds[0])!
    expect(exec2.profitSnapshot.purchaseCostAmount).toBe('140.00')
  })

  it('[Knife2-Closure #1] mixed contracts (A already synced with products + B new without products) withhold watermark when contract_lines is missing and auto-backfill A after table creation', async () => {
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
    const { Pool } = db.adapters.createPg()
    const pool = new Pool()
    await ensureCoreSchema(pool)

    await pool.query(`
      CREATE TABLE categories (id text PRIMARY KEY, name text NOT NULL UNIQUE, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE customer_groups (id text PRIMARY KEY, name text NOT NULL UNIQUE, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE own_entities (id text PRIMARY KEY, name text NOT NULL UNIQUE, short_name text, tax_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE parties (id text PRIMARY KEY, name text NOT NULL UNIQUE, tax_id text, customer_group_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE party_roles (id text PRIMARY KEY, party_id text NOT NULL, role text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE products (id text PRIMARY KEY, code text NOT NULL UNIQUE, name text NOT NULL, category_id text NOT NULL, specification text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE legal_contracts (
        id text PRIMARY KEY, deal_id text, direction text NOT NULL, folio_contract_kind text, own_entity_id text, party_id text,
        customer_title_id text, contract_number text NOT NULL, title text, document_nature text, contract_structure text NOT NULL DEFAULT 'complete',
        currency text, quantity numeric(18,3), quantity_unit text, pricing_mode text NOT NULL DEFAULT 'unit_price',
        unit_price numeric(18,6), total_amount numeric(18,2), tax_basis text, tax_rate numeric(5,2), price_basis text, trade_term text,
        payment_days integer, execution_start_date date, execution_end_date date, signed_date date, effective_date date,
        expiry_date date, status text NOT NULL DEFAULT 'draft', current_revision integer NOT NULL DEFAULT 1,
        owner_auth_user_id text NOT NULL DEFAULT 'system', folio_contract_id text, folio_code text,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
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
      CREATE TABLE documents (id text PRIMARY KEY, file_name text NOT NULL, mime_type text NOT NULL, byte_size integer NOT NULL, sha256 text NOT NULL, storage_key text NOT NULL, owner_auth_user_id text NOT NULL, contract_revision_id text, root_document_id text, version integer NOT NULL DEFAULT 1, is_current integer NOT NULL DEFAULT 1, document_kind text NOT NULL DEFAULT 'supporting', change_reason text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE document_links (id text PRIMARY KEY, document_id text NOT NULL, linked_type text NOT NULL, linked_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE contract_document_heads (contract_id text PRIMARY KEY, document_id text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO folio.records (id, kind, code, fields, availability, version) VALUES
        ('f-own-mix', 'entities', 'FE-920001', '{"全名":"混合缺表我方","角色":["我方"],"资料状态":"正常"}'::jsonb, 'available', 1),
        ('f-cust-mix', 'entities', 'FE-920002', '{"全名":"混合缺表客户","角色":["客户"],"资料状态":"正常"}'::jsonb, 'available', 1),
        ('f-prod-mix', 'products', 'FP-920001', '{"产品名称":"混合缺表产品","简称":"混合缺表产品","资料状态":"正常"}'::jsonb, 'available', 1);
    `)

    // Contract A: has product quote
    const contractA = await createFolioContract(pool, {
      title: '混合缺表合同 A（带报价）',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['f-own-mix'],
      counterpartyEntityIds: ['f-cust-mix'],
      currency: 'CNY',
      totalAmount: 15000,
      productQuotas: [
        { productId: 'f-prod-mix', agreedQuantity: 100, agreedUnit: '箱', pricingMode: 'unit_price', unitPrice: 150, lineTotalAmount: 15000 },
      ],
      actorAuthUserId: admin.authUserId,
    })

    const repo = new PostgresRicherBusinessRepository(pool)
    await repo.ensureExternalDataSynced({ scope: 'contracts' })
    const lcA = (await pool.query<{ id: string }>('select id from legal_contracts where folio_contract_id = $1', [contractA.id])).rows[0]!
    // Align lcA.updated_at == fcA.updated_at to exercise the exact scenario where needsSync(A) === false while B is new
    await pool.query(
      `update legal_contracts set updated_at = (select updated_at from folio.contracts where id = $1) where id = $2`,
      [contractA.id, lcA.id],
    )

    // Contract B: newly added WITHOUT any product lines -> candidates = [B] only!
    const contractB = await createFolioContract(pool, {
      title: '混合缺表合同 B（无商品）',
      contractKind: 'sale',
      documentNature: 'framework',
      ownEntityIds: ['f-own-mix'],
      counterpartyEntityIds: ['f-cust-mix'],
      currency: 'CNY',
      productQuotas: [],
      actorAuthUserId: admin.authUserId,
    })

    // Sync runs while contract_lines is STILL missing -> B is created, watermark MUST STILL NOT advance because A has products!
    await repo.ensureExternalDataSynced({ scope: 'contracts' })
    const lcB = (await pool.query<{ id: string }>('select id from legal_contracts where folio_contract_id = $1', [contractB.id])).rows[0]
    expect(lcB).toBeTruthy()

    // Now create public.contract_lines WITHOUT touching any Folio row
    await pool.query(`
      CREATE TABLE contract_lines (
        id text PRIMARY KEY,
        contract_id text NOT NULL,
        product_id text NOT NULL,
        folio_contract_product_id text,
        tier_index integer NOT NULL DEFAULT 0,
        tier_label text,
        ratio_percent numeric(7,4),
        quantity numeric(18,3),
        quantity_unit text,
        unit_weight_kg numeric(18,4),
        pricing_mode text NOT NULL DEFAULT 'unit_price',
        unit_price numeric(18,6),
        total_amount numeric(18,2),
        tax_rate numeric(5,2),
        tax_basis text,
        trade_term text,
        price_basis text,
        payment_days integer,
        valid_from date,
        valid_to date,
        source_file_id text,
        change_reason text NOT NULL DEFAULT '',
        sort_order integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
    `)

    // Next sync (ZERO Folio changes!) MUST automatically backfill contract A's lines and then advance watermark
    await repo.ensureExternalDataSynced({ scope: 'contracts' })
    const backfilledA = (
      await pool.query<{ quantity: string; unit_price: string }>(
        'select quantity, unit_price from contract_lines where contract_id = $1',
        [lcA.id],
      )
    ).rows
    expect(backfilledA).toHaveLength(1)
    expect(Number(backfilledA[0]!.quantity)).toBe(100)
    expect(Number(backfilledA[0]!.unit_price)).toBe(150)
  })

  it('[Knife2-Closure #2] keeps locked downstream MWAC outbound ledger row 100% immutable and conserves pool value via tail settlement_adjustment (115 @ 13.913043)', async () => {
    const { pool, repo } = await createPactaRicherFixture()
    await seedMasterData(pool)
    await pool.query(`
      CREATE TABLE warehouse_pool_cost_ledgers (
        id text PRIMARY KEY,
        warehouse_folio_id text NOT NULL,
        product_id text NOT NULL,
        currency text NOT NULL,
        tax_basis text NOT NULL,
        event_type text NOT NULL,
        source_contract_id text,
        source_execution_id text REFERENCES executions(id),
        quantity numeric(18,3) NOT NULL,
        unit_cost numeric(18,6),
        total_cost numeric(18,2),
        running_pool_qty numeric(18,3) NOT NULL,
        running_mwac_unit_cost numeric(18,6),
        occurred_on date NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      -- Step 1: Inbound 100 @ 10 on 2026-08-01
      INSERT INTO warehouse_pool_cost_ledgers (
        id, warehouse_folio_id, product_id, currency, tax_basis, event_type,
        quantity, unit_cost, total_cost, running_pool_qty, running_mwac_unit_cost, occurred_on, created_at
      ) VALUES (
        'wl-lock-in-1', 'wh-lock-pool-1', 'prod-1', 'CNY', 'tax_inclusive', 'inbound_stockpile',
        100.000, 10.000000, 1000.00, 100.000, 10.000000, '2026-08-01', '2026-08-01T08:00:00Z'
      );
    `)
    const { clearCoreSchemaCache } = await import('@trada/core-db/folio-read')
    const { getLatestWarehousePoolState } = await import('./warehousePoolCostLedger.js')
    clearCoreSchemaCache(pool)

    const folioSale = await createFolioContract(pool, {
      title: 'MWAC已锁出库不可变销售合同 LOCK-POOL-01',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-cust-1'],
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      tradeTerm: 'DDP',
      priceBasis: 'delivered',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-1', agreedQuantity: 500, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 30, lineTotalAmount: 15000, taxRate: 13 },
      ],
      actorAuthUserId: admin.authUserId,
    })
    await repo.ensureExternalDataSynced()
    const lcSale = (await repo.listLegalContracts(admin)).find((c) => c.folioContractId === folioSale.id)!
    await pool.query(`UPDATE legal_contracts SET status = 'effective' WHERE id = $1`, [lcSale.id])

    // Step 2: Unlocked outbound 50 @ 10 on 2026-08-05
    const batch1 = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      orderDate: '2026-08-05',
      actorAuthUserId: admin.authUserId,
      lines: [
        {
          productId: 'f-prod-1',
          packageUnit: '箱',
          unitWeightKg: 10,
          orderedBoxQty: 50,
          allocations: [
            {
              contractDirection: 'sale',
              folioContractId: folioSale.id,
              allocatedOrderedBoxQty: 50,
              costSourceMode: 'warehouse_pool_mwac',
              targetWarehouseFolioId: 'wh-lock-pool-1',
            },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batch1.dispatchBatchId, {
      pickupDate: '2026-08-05',
      shippingDate: '2026-08-05',
      arrivalDate: '2026-08-06',
      vehicles: [{ vehicleNumber: '沪A77771', lineUpdates: [{ fulfillmentLineId: batch1.lineIds[0]!, pickupBoxQty: 50 }] }],
    })
    const sync1 = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(sync1.createdCount).toBe(1)

    // Step 3: Inbound 50 @ 20 on 2026-08-10 (pool becomes 100 @ 15)
    await pool.query(`
      INSERT INTO warehouse_pool_cost_ledgers (
        id, warehouse_folio_id, product_id, currency, tax_basis, event_type,
        quantity, unit_cost, total_cost, running_pool_qty, running_mwac_unit_cost, occurred_on, created_at
      ) VALUES (
        'wl-lock-in-2', 'wh-lock-pool-1', 'prod-1', 'CNY', 'tax_inclusive', 'inbound_stockpile',
        50.000, 20.000000, 1000.00, 100.000, 15.000000, '2026-08-10', '2026-08-10T08:00:00Z'
      );
    `)

    // Step 4: Downstream outbound 10 @ 15 = 150 on 2026-08-12 (pool becomes 90 @ 15), then LOCK via confirmed settlement_period!
    const batchLocked = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      orderDate: '2026-08-12',
      actorAuthUserId: admin.authUserId,
      lines: [
        {
          productId: 'f-prod-1',
          packageUnit: '箱',
          unitWeightKg: 10,
          orderedBoxQty: 10,
          allocations: [
            {
              contractDirection: 'sale',
              folioContractId: folioSale.id,
              allocatedOrderedBoxQty: 10,
              costSourceMode: 'warehouse_pool_mwac',
              targetWarehouseFolioId: 'wh-lock-pool-1',
            },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batchLocked.dispatchBatchId, {
      pickupDate: '2026-08-12',
      shippingDate: '2026-08-12',
      arrivalDate: '2026-08-13',
      vehicles: [{ vehicleNumber: '沪A77772', lineUpdates: [{ fulfillmentLineId: batchLocked.lineIds[0]!, pickupBoxQty: 10 }] }],
    })
    const syncLocked = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(syncLocked.createdCount).toBe(1)
    const lockedExec = (await repo.listExecutions(admin)).find((e) => e.pactaFulfillmentLineId === batchLocked.lineIds[0])!
    expect(lockedExec.profitSnapshot.purchaseCostAmount).toBe('150.00')

    // Lock downstream execution via confirmed settlement_period + revision + line
    await pool.query(`
      INSERT INTO settlement_periods (id, deal_id, legal_contract_id, party_id, direction, period_start, period_end, status, current_revision)
      VALUES ('sp-mwac-lock', 'deal-mwac-lock', $1, 'cust-1', 'receivable', '2026-08-12', '2026-08-12', 'confirmed', 1);
      INSERT INTO settlement_revisions (id, period_id, revision_number, status, total_confirmed_amount, confirmed_by_auth_user_id)
      VALUES ('sr-mwac-lock', 'sp-mwac-lock', 1, 'confirmed', 300.00, $3);
      INSERT INTO settlement_lines (id, revision_id, execution_id, estimated_amount, confirmed_amount, adjustment_amount)
      VALUES ('sl-mwac-lock', 'sr-mwac-lock', $2, 300.00, 300.00, 0.00);
    `, [lcSale.id, lockedExec.id, admin.authUserId])

    // Step 5: Change earlier unlocked outbound (2026-08-05) from 50 -> 25 and resync!
    await recordPactaReceipt(pool, batch1.lineIds[0]!, {
      receivedBoxQty: 25,
      actualReceivedDate: '2026-08-07',
    })
    const syncReplay = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(syncReplay.updatedCount).toBe(1)

    // 1. Locked downstream ledger row MUST be 100% UNCHANGED (zero fields mutated!)
    const lockedLedgerAfter = (
      await pool.query<{
        quantity: string
        unit_cost: string
        total_cost: string
        running_pool_qty: string
        running_mwac_unit_cost: string
      }>(
        `select quantity, unit_cost, total_cost, running_pool_qty, running_mwac_unit_cost
         from warehouse_pool_cost_ledgers
         where source_execution_id = $1 and event_type = 'outbound_consumption'`,
        [lockedExec.id],
      )
    ).rows[0]!
    expect(Number(lockedLedgerAfter.quantity).toFixed(3)).toBe('-10.000')
    expect(Number(lockedLedgerAfter.unit_cost).toFixed(6)).toBe('15.000000')
    expect(Number(lockedLedgerAfter.total_cost).toFixed(2)).toBe('150.00')
    expect(Number(lockedLedgerAfter.running_pool_qty).toFixed(3)).toBe('90.000')
    expect(Number(lockedLedgerAfter.running_mwac_unit_cost).toFixed(6)).toBe('15.000000')

    // 2. Locked execution snapshot remains untouched at 150.00 (revision still 1)
    const lockedExecAfter = (await repo.listExecutions(admin)).find((e) => e.id === lockedExec.id)!
    expect(lockedExecAfter.profitSnapshot.purchaseCostAmount).toBe('150.00')
    expect(lockedExecAfter.profitSnapshot.revision).toBe(1)

    // 3. Pool tail state via getLatestWarehousePoolState reflects exact conserved state: 115 qty @ 1600/115 = 13.913043!
    const latestPool = await getLatestWarehousePoolState(pool, {
      warehouseFolioId: 'wh-lock-pool-1',
      productId: 'prod-1',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
    })
    expect(latestPool).toBeTruthy()
    expect(latestPool!.runningPoolQty).toBe(115)
    expect(latestPool!.runningMwacUnitCost).toBe(13.913043)

    // Step 6 (Sequential Replay): Add unlocked E3 (20 boxes on 2026-08-18 @ 13.913043), then edit E3 qty 20 -> 5!
    const batchE3 = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      orderDate: '2026-08-18',
      actorAuthUserId: admin.authUserId,
      lines: [
        {
          productId: 'f-prod-1',
          packageUnit: '箱',
          unitWeightKg: 10,
          orderedBoxQty: 20,
          allocations: [
            {
              contractDirection: 'sale',
              folioContractId: folioSale.id,
              allocatedOrderedBoxQty: 20,
              costSourceMode: 'warehouse_pool_mwac',
              targetWarehouseFolioId: 'wh-lock-pool-1',
            },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batchE3.dispatchBatchId, {
      pickupDate: '2026-08-18',
      shippingDate: '2026-08-18',
      arrivalDate: '2026-08-19',
      vehicles: [{ vehicleNumber: '沪A77773', lineUpdates: [{ fulfillmentLineId: batchE3.lineIds[0]!, pickupBoxQty: 20 }] }],
    })
    const syncE3Initial = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(syncE3Initial.createdCount).toBe(1)
    const execE3 = (await repo.listExecutions(admin)).find((e) => e.pactaFulfillmentLineId === batchE3.lineIds[0])!
    expect(execE3.profitSnapshot.purchaseCostAmount).toBe('278.26')

    // Modify E3 receipt qty from 20 -> 5 and resync -> sequential replay MUST conserve E2's 150.00 so E3 stays at 13.913043 (5 * 13.913043 = 69.57, NOT 70.00!)
    await recordPactaReceipt(pool, batchE3.lineIds[0]!, {
      receivedBoxQty: 5,
      actualReceivedDate: '2026-08-20',
    })
    const syncE3Edit = await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    expect(syncE3Edit.updatedCount).toBe(1)

    // 1) Locked historical E2 ledger row STILL 100% immutable
    const lockedLedgerStillIntact = (
      await pool.query<{
        quantity: string
        unit_cost: string
        total_cost: string
        running_pool_qty: string
        running_mwac_unit_cost: string
      }>(
        `select quantity, unit_cost, total_cost, running_pool_qty, running_mwac_unit_cost
         from warehouse_pool_cost_ledgers
         where source_execution_id = $1 and event_type = 'outbound_consumption'`,
        [lockedExec.id],
      )
    ).rows[0]!
    expect(Number(lockedLedgerStillIntact.quantity).toFixed(3)).toBe('-10.000')
    expect(Number(lockedLedgerStillIntact.unit_cost).toFixed(6)).toBe('15.000000')
    expect(Number(lockedLedgerStillIntact.total_cost).toFixed(2)).toBe('150.00')
    expect(Number(lockedLedgerStillIntact.running_pool_qty).toFixed(3)).toBe('90.000')
    expect(Number(lockedLedgerStillIntact.running_mwac_unit_cost).toFixed(6)).toBe('15.000000')

    // 2) E3 execution snapshot & ledger row BOTH equal 69.57 (unit_cost 13.913043, running 110.000 @ 13.913043)
    const execE3After = (await repo.listExecutions(admin)).find((e) => e.id === execE3.id)!
    expect(execE3After.profitSnapshot.purchaseCostAmount).toBe('69.57')

    const ledgerE3After = (
      await pool.query<{
        quantity: string
        unit_cost: string
        total_cost: string
        running_pool_qty: string
        running_mwac_unit_cost: string
      }>(
        `select quantity, unit_cost, total_cost, running_pool_qty, running_mwac_unit_cost
         from warehouse_pool_cost_ledgers
         where source_execution_id = $1 and event_type = 'outbound_consumption'`,
        [execE3.id],
      )
    ).rows[0]!
    expect(Number(ledgerE3After.quantity).toFixed(3)).toBe('-5.000')
    expect(Number(ledgerE3After.unit_cost).toFixed(6)).toBe('13.913043')
    expect(Number(ledgerE3After.total_cost).toFixed(2)).toBe('69.57')
    expect(Number(ledgerE3After.running_pool_qty).toFixed(3)).toBe('110.000')
    expect(Number(ledgerE3After.running_mwac_unit_cost).toFixed(6)).toBe('13.913043')

    // 3) getLatestWarehousePoolState returns 110 @ 13.913043
    const latestPoolAfterE3 = await getLatestWarehousePoolState(pool, {
      warehouseFolioId: 'wh-lock-pool-1',
      productId: 'prod-1',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
    })
    expect(latestPoolAfterE3).toBeTruthy()
    expect(latestPoolAfterE3!.runningPoolQty).toBe(110)
    expect(latestPoolAfterE3!.runningMwacUnitCost).toBe(13.913043)
  })

  it('keeps partial_receipt revenue/AR consistent (even on outbound saleBasis), reflects freight claim deduction in AP/margin/verifiedProfit, and includes standalone carrier claim without anti-double-deduction skip', async () => {
    // 0) Verify real 0048 migration SQL file exists and is strictly additive
    const migrationSql = readFileSync(
      path.resolve(import.meta.dirname, '../drizzle/0048_partial_receipt_and_carrier_claims.sql'),
      'utf8',
    )
    expect(migrationSql).toContain('ALTER TABLE "contract_amount_items" ALTER COLUMN "contract_id" DROP NOT NULL')
    expect(migrationSql).toContain('ADD COLUMN IF NOT EXISTS "party_id"')
    expect(migrationSql).toContain('partial_receipt')
    expect(migrationSql).not.toMatch(/\b(?:drop\s+(?:table|column)|truncate)\b/i)

    const { pool, repo } = await createPactaRicherFixture()
    await seedMasterData(pool)
    await pool.query(
      `INSERT INTO folio.records (id, kind, code, fields) VALUES ('wh-1', 'locations', 'FL-000001', '{"仓库名称":"上海冷库"}'::jsonb) ON CONFLICT DO NOTHING`,
    )
    await ensureUnifiedBusinessCostSchema(pool)

    // Create deal + Folio purchase (100/box) & sale (150/box) contracts and sync to Richer
    const dealId = 'deal-partial-receipt-1'
    await pool.query(
      `INSERT INTO trade_deals (id, code, name, customer_group_id, owner_auth_user_id, status)
       VALUES ($1, 'TD-PR-01', '部分签收账务闭环项目', 'grp-1', $2, 'active')`,
      [dealId, admin.authUserId],
    )
    const folioPurchase = await createFolioContract(pool, {
      title: '部分签收上游采购合同 PR-P1',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-sup-1'],
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      tradeTerm: 'EXW',
      priceBasis: 'factory',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-1', agreedQuantity: 500, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 100, lineTotalAmount: 50000, taxRate: 13 },
      ],
      actorAuthUserId: admin.authUserId,
    })
    const folioSale = await createFolioContract(pool, {
      title: '部分签收下游销售合同 PR-S1',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-cust-1'],
      customerGroupId: 'f-grp-1',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      tradeTerm: 'DDP',
      priceBasis: 'delivered',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-1', agreedQuantity: 500, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 150, lineTotalAmount: 75000, taxRate: 13 },
      ],
      actorAuthUserId: admin.authUserId,
    })
    await repo.ensureExternalDataSynced()
    const contracts = await repo.listLegalContracts(admin)
    const lcPurchase = contracts.find((c) => c.folioContractId === folioPurchase.id)!
    const lcSale = contracts.find((c) => c.folioContractId === folioSale.id)!
    await pool.query(`UPDATE legal_contracts SET deal_id = $1, status = 'effective' WHERE id IN ($2, $3)`, [
      dealId,
      lcPurchase.id,
      lcSale.id,
    ])
    // Configure sale contract with quota_deduction_basis = 'outbound' to test Bug #4 consistency
    await pool.query(`UPDATE legal_contracts SET quota_deduction_basis = 'outbound' WHERE id = $1`, [lcSale.id])

    const ids = {
      dealId,
      ownEntityId: 'own-1',
      carrierPartyId: 'car-1',
      saleContractId: lcSale.id,
      purchaseContractId: lcPurchase.id,
      folioPurchaseId: folioPurchase.id,
      folioSaleId: folioSale.id,
    }

    // Create direct-ship order: 100 boxes picked up, 80 boxes received under partial_receipt (damaged_loss)
    const batch = await createPactaOrderBatch(pool, {
      customerGroupId: 'f-grp-1',
      customerEntityId: 'f-cust-1',
      upstreamEntityId: 'f-sup-1',
      shipFromWarehouseId: 'wh-1',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      orderDate: '2026-08-01',
      lines: [
        {
          productId: 'f-prod-1',
          orderedBoxQty: 100,
          allocations: [
            { contractDirection: 'purchase', folioContractId: ids.folioPurchaseId, allocatedOrderedBoxQty: 100 },
            { contractDirection: 'sale', folioContractId: ids.folioSaleId, allocatedOrderedBoxQty: 100 },
          ],
        },
      ],
    })
    const lineId = batch.lineIds[0]!
    await assignPactaDispatchAndPickup(pool, batch.dispatchBatchId, {
      pickupDate: '2026-08-02',
      vehicles: [{ vehicleNumber: '沪E66601', lineUpdates: [{ fulfillmentLineId: lineId, pickupBoxQty: 100 }] }],
    })
    await recordPactaReceipt(pool, lineId, {
      receivedBoxQty: 80,
      actualReceivedDate: '2026-08-03',
      varianceReason: '运输货损 20 箱',
      varianceDisposition: 'keep_open',
      receiptMode: 'partial_receipt',
    })

    // Sync Pacta fulfillment into Richer
    const syncRes = await repo.syncPactaFulfillments({}, admin)
    expect(syncRes.createdCount).toBe(1)
    const exec = (await repo.listExecutions(admin)).find((e) => e.pactaFulfillmentLineId === lineId)!
    expect(exec).toBeTruthy()
    // Sale price = 150, Purchase price = 100 (from fixture):
    // Sale revenue MUST be 80 * 150 = 12,000.00 (NOT 15,000.00 even with saleBasis='outbound'!)
    // Purchase cost MUST be 100 * 100 = 10,000.00 (100% pickup qty retained!)
    expect(exec.profitSnapshot.revenueAmount).toBe('12000.00')
    expect(exec.profitSnapshot.purchaseCostAmount).toBe('10000.00')
    expect(exec.profitSnapshot.contributionMarginAmount).toBe('2000.00')

    // Verify AR/AP source valuation matches execution revenue & purchase cost 100%!
    const execValuations = await loadBillableSourceValuations(pool, { sourceIds: [exec.id] })
    const saleAr = execValuations.find((v) => v.sourceType === 'execution_sale')!
    const purchaseAp = execValuations.find((v) => v.sourceType === 'execution_purchase')!
    expect(saleAr.billableAmount).toBe('12000.00')
    expect(purchaseAp.billableAmount).toBe('10000.00')

    // Channel A: Add actual company-borne freight cost (1000.00) + claim deduction offset (400.00)
    await pool.query(
      `INSERT INTO other_cost_items (
         id, deal_id, cost_type, label, currency, allocation_scope, borne_by,
         own_entity_id, payee_party_id, gross_amount, expected_payment_date, notes, created_by_auth_user_id
       ) VALUES ('cost-freight-1', $1, 'freight', '主线冷链运费', 'CNY', 'contract_only', 'company',
                 $2, $3, 600.00, '2026-08-25', '', 'admin-1')`,
      [ids.dealId, ids.ownEntityId, ids.carrierPartyId],
    )
    await pool.query(
      `INSERT INTO other_cost_entries (
         id, cost_item_id, entry_type, amount, occurred_on, notes, created_by_auth_user_id, idempotency_key
       ) VALUES
         ('oce-act-1', 'cost-freight-1', 'actual', 1000.00, '2026-08-03', '原始运费', 'admin-1', 'k-act-1'),
         ('oce-claim-1', 'cost-freight-1', 'offset', 400.00, '2026-08-04', '[货损扣减] 短少20箱扣减', 'admin-1', 'pacta-bc-claim:cost-freight-1:act_offset:claim')`,
    )

    // AP valuation for freight cost MUST equal net 600.00
    const freightVal = (await loadBillableSourceValuations(pool, { sourceType: 'other_cost_item', sourceIds: ['cost-freight-1'] }))[0]!
    expect(freightVal.billableAmount).toBe('600.00')

    // Channel B: Add standalone carrier receivable claim (contract_id IS NULL, party_id = carrier, linked via variance_resolved_amount_item_id)
    await pool.query(
      `INSERT INTO contract_amount_items (
         id, contract_id, party_id, own_entity_id, deal_id, fulfillment_line_id, execution_id,
         amount_type, financial_effect, amount, currency, occurred_on, expected_payment_date,
         status, reason, notes, created_by_auth_user_id
       ) VALUES (
         'cai-carrier-1', NULL, $1, $2, $3, $4, $5,
         'compensation', 'increase_receivable', 1600.00, 'CNY', '2026-08-04', '2026-08-20',
         'confirmed', '顺丰冷运货损余款赔付', '', 'admin-1'
       )`,
      [ids.carrierPartyId, ids.ownEntityId, ids.dealId, lineId, exec.id],
    )
    await pool.query(`UPDATE executions SET variance_resolved_amount_item_id = 'cai-carrier-1' WHERE id = $1`, [exec.id])

    // Bug #1 regression: standalone carrier claim MUST appear in AR valuation (NOT skipped by variance_resolved_amount_item_id!)
    const claimVal = (
      await loadBillableSourceValuations(pool, { sourceType: 'contract_amount_item', sourceIds: ['cai-carrier-1'] })
    )[0]!
    expect(claimVal).toBeTruthy()
    expect(claimVal.direction).toBe('receivable')
    expect(claimVal.partyId).toBe(ids.carrierPartyId)
    expect(claimVal.legalContractId).toBeNull()
    expect(claimVal.productName).toBe('物流货损赔款')
    expect(claimVal.billableAmount).toBe('1600.00')

    // Operating margin: base 2000.00 - net freight 600.00 + carrier claim 1600.00 = 3000.00!
    const summary = await repo.reportingSummary(admin, { dealId: ids.dealId, month: '2026-08' })
    expect(summary.estimatedRevenueAmount).toBe('12000.00')
    expect(summary.estimatedPurchaseCostAmount).toBe('10000.00')
    expect(summary.contractAmountSummary.receivableAdjustmentAmount).toBe('1600.00')
    expect(summary.estimatedContributionMarginAmount).toBe('3000.00')

    // Verified profit review MUST reflect net freight 600.00 (1000 - 400 claim offset) & carrier claim 1600.00
    await pool.query(`
      ALTER TABLE verified_profit_declarations ADD COLUMN IF NOT EXISTS month date;
      ALTER TABLE verified_profit_declarations ADD COLUMN IF NOT EXISTS currency text;
      ALTER TABLE verified_profit_declarations ADD COLUMN IF NOT EXISTS revision integer;
    `)
    const rawContribData = await repo.contributionSourceData(admin)
    // pg-mem returns numeric columns on settlement_lines as JS numbers (real node-postgres returns decimal strings)
    const contribData = {
      ...rawContribData,
      settlements: rawContribData.settlements.map((sp) => ({
        ...sp,
        revisions: sp.revisions.map((rev) => ({
          ...rev,
          totalConfirmedAmount: Number(rev.totalConfirmedAmount).toFixed(2),
          lines: rev.lines.map((l) => ({
            ...l,
            estimatedAmount: Number(l.estimatedAmount).toFixed(2),
            confirmedAmount: Number(l.confirmedAmount).toFixed(2),
            adjustmentAmount: Number(l.adjustmentAmount).toFixed(2),
          })),
        })),
      })),
    }
    const dealObj = contribData.deals.find((d) => d.id === ids.dealId)!
    const review = buildVerifiedProfitReview(
      { deal: dealObj, currency: 'CNY', executions: [exec] },
      contribData,
      '2026-08',
    )
    const freightCandidate = review.components.freight.candidates.find((c) => c.source === 'other_costs')!
    expect(freightCandidate).toBeTruthy()
    expect(freightCandidate.amount).toBe('600.00')
    expect(review.components.adjustments.items.some((i) => i.id === 'cai-carrier-1' && i.amount === '1600.00')).toBe(true)
  })

  it('[P0 #5] uses true physical warehouse stock qty in MWAC ledger: stockpile inbound 100->80 enters 80 (not 100) and MWAC outbound 100->80 partial_receipt deducts full 100 (not 80)', async () => {
    const { pool, repo } = await createPactaRicherFixture()
    await seedMasterData(pool)
    await pool.query(
      `INSERT INTO folio.records (id, kind, code, fields) VALUES ('wh-mwac-1', 'locations', 'FL-MWAC-1', '{"仓库名称":"星双耀上海大仓"}'::jsonb) ON CONFLICT DO NOTHING`,
    )
    await pool.query(`
      CREATE TABLE IF NOT EXISTS warehouse_pool_cost_ledgers (
        id text PRIMARY KEY,
        warehouse_folio_id text NOT NULL,
        product_id text NOT NULL,
        currency text NOT NULL,
        tax_basis text NOT NULL,
        event_type text NOT NULL,
        source_contract_id text,
        source_execution_id text,
        quantity numeric(18,3) NOT NULL,
        unit_cost numeric(18,6),
        total_cost numeric(18,2),
        running_pool_qty numeric(18,3) NOT NULL,
        running_mwac_unit_cost numeric(18,6),
        occurred_on date NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `)
    const { clearCoreSchemaCache } = await import('@trada/core-db/folio-read')
    clearCoreSchemaCache(pool)

    const folioPurchase = await createFolioContract(pool, {
      title: '备库入仓采购合同 P0-5-P',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-sup-1'],
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      tradeTerm: 'EXW',
      priceBasis: 'factory',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-1', agreedQuantity: 500, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 100, lineTotalAmount: 50000, taxRate: 13 },
      ],
      actorAuthUserId: admin.authUserId,
    })
    const folioSale = await createFolioContract(pool, {
      title: '备库出仓销售合同 P0-5-S',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-cust-1'],
      customerGroupId: 'f-grp-1',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      tradeTerm: 'DDP',
      priceBasis: 'delivered',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-1', agreedQuantity: 500, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 150, lineTotalAmount: 75000, taxRate: 13 },
      ],
      actorAuthUserId: admin.authUserId,
    })
    await repo.ensureExternalDataSynced()
    const contracts = await repo.listLegalContracts(admin)
    const lcPurchase = contracts.find((c) => c.folioContractId === folioPurchase.id)!
    const lcSale = contracts.find((c) => c.folioContractId === folioSale.id)!
    await pool.query(`UPDATE legal_contracts SET status = 'effective' WHERE id IN ($1, $2)`, [lcPurchase.id, lcSale.id])

    // 5A) Stockpile inbound: pickup 100 @ 100, first synced in-transit -> 100 in pool;
    // then confirmed partial_receipt (received 80, transit loss 20) -> resync MUST update inbound ledger to 80 (not 100)
    // while keeping supplier purchase cost at full 100 * 100 = 10,000.00!
    const spBatch = await createPactaOrderBatch(pool, {
      businessType: 'stockpile',
      upstreamEntityId: 'f-sup-1',
      shipFromWarehouseId: 'wh-mwac-1',
      shipFromWarehouseKind: 'supplier_factory',
      orderDate: '2026-08-01',
      lines: [
        {
          productId: 'f-prod-1',
          orderedBoxQty: 100,
          allocations: [
            {
              contractDirection: 'purchase',
              folioContractId: folioPurchase.id,
              allocatedOrderedBoxQty: 100,
              targetWarehouseFolioId: 'wh-mwac-1',
            },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, spBatch.dispatchBatchId, {
      pickupDate: '2026-08-02',
      vehicles: [{ vehicleNumber: '沪G50001', lineUpdates: [{ fulfillmentLineId: spBatch.lineIds[0]!, pickupBoxQty: 100 }] }],
    })
    await repo.syncPactaFulfillments({ folioContractId: folioPurchase.id }, admin)
    const spExecBefore = (await repo.listExecutions(admin)).find((e) => e.pactaFulfillmentLineId === spBatch.lineIds[0])!
    expect(spExecBefore.profitSnapshot.purchaseCostAmount).toBe('10000.00')

    await recordPactaReceipt(pool, spBatch.lineIds[0]!, {
      receivedBoxQty: 80,
      actualReceivedDate: '2026-08-03',
      varianceReason: '备库入仓途损 20 箱',
      receiptMode: 'partial_receipt',
    })
    await repo.syncPactaFulfillments({ folioContractId: folioPurchase.id }, admin)
    const spExecAfter = (await repo.listExecutions(admin)).find((e) => e.pactaFulfillmentLineId === spBatch.lineIds[0])!
    expect(spExecAfter.profitSnapshot.purchaseCostAmount).toBe('10000.00')

    const inLedger = (
      await pool.query<{ quantity: string; running_pool_qty: string; total_cost: string; running_mwac_unit_cost: string }>(
        `SELECT quantity, running_pool_qty, total_cost, running_mwac_unit_cost
         FROM public.warehouse_pool_cost_ledgers
         WHERE source_execution_id = $1 AND event_type = 'inbound_stockpile'`,
        [spExecAfter.id],
      )
    ).rows[0]!
    expect(Number(inLedger.quantity)).toBe(80)
    expect(Number(inLedger.running_pool_qty)).toBe(80)
    expect(Number(inLedger.total_cost)).toBe(8000)
    expect(Number(inLedger.running_mwac_unit_cost)).toBe(100)

    // Seed another 120 boxes @ 100 into the same warehouse pool so pool has 200 boxes @ 100
    await pool.query(`
      INSERT INTO public.warehouse_pool_cost_ledgers (
        id, warehouse_folio_id, product_id, currency, tax_basis, event_type,
        quantity, unit_cost, total_cost, running_pool_qty, running_mwac_unit_cost, occurred_on, created_at
      ) VALUES (
        'wl-seed-120', 'wh-mwac-1', 'prod-1', 'CNY', 'tax_inclusive', 'inbound_stockpile',
        120.000, 100.000000, 12000.00, 200.000, 100.000000, '2026-08-04', now() + interval '1 second'
      )
    `)

    // 5B) MWAC outbound sale order: dispatch 100 boxes, confirm partial_receipt (received 80, damaged_loss 20)
    // Revenue = 80 * 150 = 12,000.00; MWAC outbound MUST deduct full 100 boxes (running_pool_qty = 100, NOT 120!)
    // and COGS = 100 * 100 = 10,000.00, margin = 2,000.00!
    const outBatch = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      customerGroupId: 'f-grp-1',
      customerEntityId: 'f-cust-1',
      orderDate: '2026-08-05',
      lines: [
        {
          productId: 'f-prod-1',
          orderedBoxQty: 100,
          allocations: [
            {
              contractDirection: 'sale',
              folioContractId: folioSale.id,
              allocatedOrderedBoxQty: 100,
              costSourceMode: 'warehouse_pool_mwac',
              targetWarehouseFolioId: 'wh-mwac-1',
            },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, outBatch.dispatchBatchId, {
      pickupDate: '2026-08-05',
      vehicles: [{ vehicleNumber: '沪G50002', lineUpdates: [{ fulfillmentLineId: outBatch.lineIds[0]!, pickupBoxQty: 100 }] }],
    })
    await recordPactaReceipt(pool, outBatch.lineIds[0]!, {
      receivedBoxQty: 80,
      actualReceivedDate: '2026-08-06',
      varianceReason: '备库出仓途中货损 20 箱',
      receiptMode: 'partial_receipt',
    })
    await repo.syncPactaFulfillments({ folioContractId: folioSale.id }, admin)
    const outExec = (await repo.listExecutions(admin)).find((e) => e.pactaFulfillmentLineId === outBatch.lineIds[0])!
    expect(outExec.profitSnapshot.revenueAmount).toBe('12000.00')
    expect(outExec.profitSnapshot.purchaseCostAmount).toBe('10000.00')
    expect(outExec.profitSnapshot.contributionMarginAmount).toBe('2000.00')

    const outLedger = (
      await pool.query<{ quantity: string; running_pool_qty: string; total_cost: string }>(
        `SELECT quantity, running_pool_qty, total_cost
         FROM public.warehouse_pool_cost_ledgers
         WHERE source_execution_id = $1 AND event_type = 'outbound_consumption'`,
        [outExec.id],
      )
    ).rows[0]!
    expect(Number(outLedger.quantity)).toBe(-100)
    expect(Number(outLedger.running_pool_qty)).toBe(100)
    expect(Number(outLedger.total_cost)).toBe(10000)
  })

  it('[P0 #6] values MxN splits on execution-level split qty without doubling: 1-purchase-2-sales AP = 10000 (not 20000) and 2-purchases-1-sale AR = 8000 (not 16000)', async () => {
    const { pool, repo } = await createPactaRicherFixture()
    await seedMasterData(pool)
    await pool.query(
      `INSERT INTO folio.records (id, kind, code, fields) VALUES ('wh-mxn', 'locations', 'FL-MXN-1', '{"仓库名称":"上海冷库"}'::jsonb) ON CONFLICT DO NOTHING`,
    )

    const p1 = await createFolioContract(pool, {
      title: '采1-P0-6',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-sup-1'],
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      tradeTerm: 'EXW',
      priceBasis: 'factory',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-1', agreedQuantity: 500, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 100, lineTotalAmount: 50000, taxRate: 13 },
      ],
      actorAuthUserId: admin.authUserId,
    })
    const p2 = await createFolioContract(pool, {
      title: '采2-P0-6',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-sup-1'],
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      tradeTerm: 'EXW',
      priceBasis: 'factory',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-1', agreedQuantity: 500, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 100, lineTotalAmount: 50000, taxRate: 13 },
      ],
      actorAuthUserId: admin.authUserId,
    })
    const s1 = await createFolioContract(pool, {
      title: '销1-P0-6',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-cust-1'],
      customerGroupId: 'f-grp-1',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      tradeTerm: 'DDP',
      priceBasis: 'delivered',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-1', agreedQuantity: 500, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 100, lineTotalAmount: 50000, taxRate: 13 },
      ],
      actorAuthUserId: admin.authUserId,
    })
    const s2 = await createFolioContract(pool, {
      title: '销2-P0-6',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-cust-1'],
      customerGroupId: 'f-grp-1',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      tradeTerm: 'DDP',
      priceBasis: 'delivered',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-1', agreedQuantity: 500, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 100, lineTotalAmount: 50000, taxRate: 13 },
      ],
      actorAuthUserId: admin.authUserId,
    })
    await repo.ensureExternalDataSynced()
    const allContracts = await repo.listLegalContracts(admin)
    for (const c of allContracts) {
      await pool.query(`UPDATE legal_contracts SET status = 'effective' WHERE id = $1`, [c.id])
    }

    // 6A) 一采两销: Purchase 100 @ 100 paired with Sale1 (60) + Sale2 (40), partial_receipt 80
    const batch1P2S = await createPactaOrderBatch(pool, {
      customerGroupId: 'f-grp-1',
      customerEntityId: 'f-cust-1',
      upstreamEntityId: 'f-sup-1',
      shipFromWarehouseId: 'wh-mxn',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      orderDate: '2026-08-10',
      lines: [
        {
          productId: 'f-prod-1',
          orderedBoxQty: 100,
          allocations: [
            { contractDirection: 'purchase', folioContractId: p1.id, allocatedOrderedBoxQty: 100 },
            { contractDirection: 'sale', folioContractId: s1.id, allocatedOrderedBoxQty: 60, allocationMode: 'cross_contract_split', splitSequence: 0 },
            { contractDirection: 'sale', folioContractId: s2.id, allocatedOrderedBoxQty: 40, allocationMode: 'cross_contract_split', splitSequence: 1 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batch1P2S.dispatchBatchId, {
      pickupDate: '2026-08-10',
      vehicles: [{ vehicleNumber: '沪H60001', lineUpdates: [{ fulfillmentLineId: batch1P2S.lineIds[0]!, pickupBoxQty: 100 }] }],
    })
    await recordPactaReceipt(pool, batch1P2S.lineIds[0]!, {
      receivedBoxQty: 80,
      actualReceivedDate: '2026-08-11',
      varianceReason: '一采两销货损20箱',
      receiptMode: 'partial_receipt',
    })

    // 6B) 两采一销: Purchase1 (60) + Purchase2 (40) paired with Sale1 (100 @ 100), partial_receipt 80
    const batch2P1S = await createPactaOrderBatch(pool, {
      customerGroupId: 'f-grp-1',
      customerEntityId: 'f-cust-1',
      upstreamEntityId: 'f-sup-1',
      shipFromWarehouseId: 'wh-mxn',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      orderDate: '2026-08-12',
      lines: [
        {
          productId: 'f-prod-1',
          orderedBoxQty: 100,
          allocations: [
            { contractDirection: 'purchase', folioContractId: p1.id, allocatedOrderedBoxQty: 60, allocationMode: 'cross_contract_split', splitSequence: 0 },
            { contractDirection: 'purchase', folioContractId: p2.id, allocatedOrderedBoxQty: 40, allocationMode: 'cross_contract_split', splitSequence: 1 },
            { contractDirection: 'sale', folioContractId: s1.id, allocatedOrderedBoxQty: 100 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batch2P1S.dispatchBatchId, {
      pickupDate: '2026-08-12',
      vehicles: [{ vehicleNumber: '沪H60002', lineUpdates: [{ fulfillmentLineId: batch2P1S.lineIds[0]!, pickupBoxQty: 100 }] }],
    })
    await recordPactaReceipt(pool, batch2P1S.lineIds[0]!, {
      receivedBoxQty: 80,
      actualReceivedDate: '2026-08-13',
      varianceReason: '两采一销货损20箱',
      receiptMode: 'partial_receipt',
    })

    await repo.syncPactaFulfillments({}, admin)
    const allExecs = await repo.listExecutions(admin)
    const execs1P2S = allExecs.filter((e) => e.pactaFulfillmentLineId === batch1P2S.lineIds[0])
    const execs2P1S = allExecs.filter((e) => e.pactaFulfillmentLineId === batch2P1S.lineIds[0])
    expect(execs1P2S).toHaveLength(2)
    expect(execs2P1S).toHaveLength(2)

    const vals1P2S = await loadBillableSourceValuations(pool, { sourceIds: execs1P2S.map((e) => e.id) })
    const totalAp1P2S = vals1P2S
      .filter((v) => v.sourceType === 'execution_purchase')
      .reduce((acc, v) => acc + Number(v.billableAmount), 0)
    const totalAr1P2S = vals1P2S
      .filter((v) => v.sourceType === 'execution_sale')
      .reduce((acc, v) => acc + Number(v.billableAmount), 0)
    expect(totalAp1P2S).toBe(10000) // Strictly 10,000 (NOT 20,000!)
    expect(totalAr1P2S).toBe(8000)

    const vals2P1S = await loadBillableSourceValuations(pool, { sourceIds: execs2P1S.map((e) => e.id) })
    const totalAr2P1S = vals2P1S
      .filter((v) => v.sourceType === 'execution_sale')
      .reduce((acc, v) => acc + Number(v.billableAmount), 0)
    const totalAp2P1S = vals2P1S
      .filter((v) => v.sourceType === 'execution_purchase')
      .reduce((acc, v) => acc + Number(v.billableAmount), 0)
    expect(totalAr2P1S).toBe(8000) // Strictly 8,000 (NOT 16,000!)
    expect(totalAp2P1S).toBe(10000)
  })

  it('[P0 #2/#7/#8/#9] preserves sale deduction anti-double-count, captures next-month 400 freight claim offset in verified profit, unblocks confirmed carrier claim with proof doc, keeps 1600 claim out of sales (12000), and aligns grouped portfolio/trend margin (3600) with total (3600)', async () => {
    const { pool, repo } = await createPactaRicherFixture()
    await seedMasterData(pool)
    await pool.query(
      `INSERT INTO folio.records (id, kind, code, fields) VALUES ('wh-9', 'locations', 'FL-9', '{"仓库名称":"上海冷库"}'::jsonb) ON CONFLICT DO NOTHING`,
    )
    await ensureUnifiedBusinessCostSchema(pool)

    const dealId = 'deal-p0-789'
    await pool.query(
      `INSERT INTO trade_deals (id, code, name, customer_group_id, owner_auth_user_id, status)
       VALUES ($1, 'TD-P0-789', '月度核实与分组口径回归', 'grp-1', $2, 'active')`,
      [dealId, admin.authUserId],
    )
    const folioPurchase = await createFolioContract(pool, {
      title: '采-P0-789',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-sup-1'],
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      tradeTerm: 'EXW',
      priceBasis: 'factory',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-1', agreedQuantity: 500, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 100, lineTotalAmount: 50000, taxRate: 13 },
      ],
      actorAuthUserId: admin.authUserId,
    })
    const folioSale = await createFolioContract(pool, {
      title: '销-P0-789',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['f-own-1'],
      counterpartyEntityIds: ['f-cust-1'],
      customerGroupId: 'f-grp-1',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      tradeTerm: 'DDP',
      priceBasis: 'delivered',
      paymentDays: 30,
      productQuotas: [
        { productId: 'f-prod-1', agreedQuantity: 500, agreedUnit: '箱', unitWeightKg: 10, pricingMode: 'unit_price', unitPrice: 150, lineTotalAmount: 75000, taxRate: 13 },
      ],
      actorAuthUserId: admin.authUserId,
    })
    await repo.ensureExternalDataSynced()
    const contracts = await repo.listLegalContracts(admin)
    const lcPurchase = contracts.find((c) => c.folioContractId === folioPurchase.id)!
    const lcSale = contracts.find((c) => c.folioContractId === folioSale.id)!
    await pool.query(`UPDATE legal_contracts SET deal_id = $1, status = 'effective' WHERE id IN ($2, $3)`, [
      dealId,
      lcPurchase.id,
      lcSale.id,
    ])

    // Month 1 (2026-08): 100 pickup -> 80 partial_receipt => revenue 12,000, purchase 10,000, base margin 2,000
    const bAug = await createPactaOrderBatch(pool, {
      customerGroupId: 'f-grp-1',
      customerEntityId: 'f-cust-1',
      upstreamEntityId: 'f-sup-1',
      shipFromWarehouseId: 'wh-9',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      orderDate: '2026-08-01',
      lines: [
        {
          productId: 'f-prod-1',
          orderedBoxQty: 100,
          allocations: [
            { contractDirection: 'purchase', folioContractId: folioPurchase.id, allocatedOrderedBoxQty: 100 },
            { contractDirection: 'sale', folioContractId: folioSale.id, allocatedOrderedBoxQty: 100 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, bAug.dispatchBatchId, {
      pickupDate: '2026-08-02',
      vehicles: [{ vehicleNumber: '沪J90001', lineUpdates: [{ fulfillmentLineId: bAug.lineIds[0]!, pickupBoxQty: 100 }] }],
    })
    await recordPactaReceipt(pool, bAug.lineIds[0]!, {
      receivedBoxQty: 80,
      actualReceivedDate: '2026-08-03',
      varianceReason: '8月货损20箱',
      receiptMode: 'partial_receipt',
    })

    // Month 2 (2026-09): Normal full receipt 100 -> revenue 15,000, purchase 10,000, base margin 5,000
    const bSep = await createPactaOrderBatch(pool, {
      customerGroupId: 'f-grp-1',
      customerEntityId: 'f-cust-1',
      upstreamEntityId: 'f-sup-1',
      shipFromWarehouseId: 'wh-9',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      orderDate: '2026-09-01',
      lines: [
        {
          productId: 'f-prod-1',
          orderedBoxQty: 100,
          allocations: [
            { contractDirection: 'purchase', folioContractId: folioPurchase.id, allocatedOrderedBoxQty: 100 },
            { contractDirection: 'sale', folioContractId: folioSale.id, allocatedOrderedBoxQty: 100 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, bSep.dispatchBatchId, {
      pickupDate: '2026-09-02',
      vehicles: [{ vehicleNumber: '沪J90002', lineUpdates: [{ fulfillmentLineId: bSep.lineIds[0]!, pickupBoxQty: 100 }] }],
    })
    await recordPactaReceipt(pool, bSep.lineIds[0]!, {
      receivedBoxQty: 100,
      actualReceivedDate: '2026-09-03',
      receiptMode: 'full',
    })

    await repo.syncPactaFulfillments({}, admin)
    const execs = await repo.listExecutions(admin)
    const execAug = execs.find((e) => e.pactaFulfillmentLineId === bAug.lineIds[0])!
    const execSep = execs.find((e) => e.pactaFulfillmentLineId === bSep.lineIds[0])!

    // P0 #2: Preserve original sale decrease_receivable (linked via variance_resolved_amount_item_id) AND add standalone carrier claim 1600.00
    await pool.query(
      `INSERT INTO contract_amount_items (
         id, contract_id, execution_id, amount_type, financial_effect, amount, currency,
         occurred_on, status, reason, notes, created_by_auth_user_id
       ) VALUES (
         'cai-sale-dec-orig', $1, $2, 'price_difference', 'decrease_receivable', 3000.00, 'CNY',
         '2026-08-03', 'confirmed', '原销售减收记录（已在实收80箱体现）', '', 'admin-1'
       )`,
      [lcSale.id, execAug.id],
    )
    await pool.query(`UPDATE executions SET variance_resolved_amount_item_id = 'cai-sale-dec-orig' WHERE id = $1`, [execAug.id])

    await pool.query(
      `INSERT INTO contract_amount_items (
         id, contract_id, party_id, own_entity_id, deal_id, fulfillment_line_id, execution_id,
         amount_type, financial_effect, amount, currency, occurred_on, expected_payment_date,
         status, reason, notes, created_by_auth_user_id
       ) VALUES (
         'cai-carrier-p9', NULL, 'car-1', 'own-1', $1, $2, $3,
         'compensation', 'increase_receivable', 1600.00, 'CNY', '2026-08-04', '2026-08-20',
         'confirmed', '承运商赔付1600元', '', 'admin-1'
       )`,
      [dealId, bAug.lineIds[0], execAug.id],
    )

    // P0 #2 check: AR valuation MUST skip 'cai-sale-dec-orig' (NO double deduction) AND include 'cai-carrier-p9' (+1600.00)!
    const arItems = await loadBillableSourceValuations(pool, {
      sourceType: 'contract_amount_item',
      sourceIds: ['cai-sale-dec-orig', 'cai-carrier-p9'],
    })
    expect(arItems.map((i) => i.sourceId)).toEqual(['cai-carrier-p9'])
    expect(arItems[0]!.billableAmount).toBe('1600.00')

    // Final #4 & P0 #9: Keep BOTH 'cai-sale-dec-orig' (reflected sale decrease_receivable 3000.00) AND 'cai-carrier-p9' (1600.00)
    // active simultaneously! reportingSummary MUST filter out the already-reflected 3000.00 so margin stays strictly 3600.00 (NEVER 600.00!)
    const summaryAug = await repo.reportingSummary(admin, { dealId, month: '2026-08' })
    expect(summaryAug.estimatedRevenueAmount).toBe('12000.00')
    expect(summaryAug.estimatedContributionMarginAmount).toBe('3600.00')
    const portfolioMarginSum = summaryAug.portfolio.reduce((acc, r) => acc + Number(r.contributionMarginAmount), 0)
    const trendMarginSum = summaryAug.marginTrend.reduce((acc, r) => acc + Number(r.contributionMarginAmount), 0)
    expect(portfolioMarginSum).toBe(3600)
    expect(trendMarginSum).toBe(3600)

    // Final #5: Ungrouped standalone carrier claim (deal_id = NULL, execution_id = NULL, 500.00 CNY) MUST enter an explicit
    // ungrouped portfolio row so sum(portfolio.contributionMarginAmount) === estimatedContributionMarginAmount (3600 + 500 = 4100.00)!
    await pool.query(
      `INSERT INTO contract_amount_items (
         id, contract_id, party_id, own_entity_id, deal_id, fulfillment_line_id, execution_id,
         amount_type, financial_effect, amount, currency, occurred_on, expected_payment_date,
         status, reason, notes, created_by_auth_user_id
       ) VALUES (
         'cai-carrier-ungrouped-cny', NULL, 'car-1', 'own-1', NULL, NULL, NULL,
         'compensation', 'increase_receivable', 500.00, 'CNY', '2026-08-06', '2026-08-22',
         'confirmed', '无业务归属独立物流赔款500CNY', '', 'admin-1'
       )`,
    )
    const summaryAugGlobalCny = await repo.reportingSummary(admin, { month: '2026-08' })
    expect(summaryAugGlobalCny.currency).toBe('CNY')
    expect(summaryAugGlobalCny.estimatedContributionMarginAmount).toBe('4100.00')
    const ungroupedRow = summaryAugGlobalCny.portfolio.find((r) => r.dealId === '__ungrouped_carrier_claims__')
    expect(ungroupedRow).toBeTruthy()
    expect(ungroupedRow!.code).toBe('UNGROUPED-CLAIM')
    expect(ungroupedRow!.contributionMarginAmount).toBe('500.00')
    const globalPortfolioSum = summaryAugGlobalCny.portfolio.reduce((acc, r) => acc + Number(r.contributionMarginAmount), 0)
    expect(globalPortfolioSum).toBe(4100)

    // Final #5 (multi-currency marginTrend isolation): Add a USD carrier claim (200.00 USD on 2026-08-05) even linked to
    // the CNY execution — marginTrend MUST isolate by (occurredOn, currency) and NEVER add USD into CNY!
    await pool.query(
      `INSERT INTO contract_amount_items (
         id, contract_id, party_id, own_entity_id, deal_id, fulfillment_line_id, execution_id,
         amount_type, financial_effect, amount, currency, occurred_on, expected_payment_date,
         status, reason, notes, created_by_auth_user_id
       ) VALUES (
         'cai-carrier-usd', NULL, 'car-1', 'own-1', $1, $2, $3,
         'compensation', 'increase_receivable', 200.00, 'USD', '2026-08-05', '2026-08-25',
         'confirmed', '美元物流赔款200USD', '', 'admin-1'
       )`,
      [dealId, bAug.lineIds[0], execAug.id],
    )
    const summaryAugMixed = await repo.reportingSummary(admin, { month: '2026-08' })
    expect(summaryAugMixed.currency).toBe('MIXED')
    expect(summaryAugMixed.estimatedContributionMarginAmount).toBeNull()
    const cnyTrendSum = summaryAugMixed.marginTrend
      .filter((pt) => pt.currency === 'CNY')
      .reduce((acc, pt) => acc + Number(pt.contributionMarginAmount), 0)
    const usdTrendPoints = summaryAugMixed.marginTrend.filter((pt) => pt.currency === 'USD')
    expect(cnyTrendSum).toBe(4100) // NEVER 4300!
    expect(usdTrendPoints).toEqual([
      expect.objectContaining({
        date: '2026-08-05',
        currency: 'USD',
        contributionMarginAmount: '200.00',
      }),
    ])
    // Clean up temporary global ungrouped/USD claims so the CNY deal-scoped verifiedProfit assertions below remain crisp
    await pool.query(`DELETE FROM contract_amount_items WHERE id IN ('cai-carrier-ungrouped-cny', 'cai-carrier-usd')`)

    // P0 #7 & Final #3: Freight item with explicit Aug period (period_start/end = 2026-08-01..31),
    // actual 1000 in 2026-08, standalone claim deduction offset 400 in 2026-09!
    await pool.query(
      `INSERT INTO other_cost_items (
         id, deal_id, cost_type, label, currency, allocation_scope, borne_by,
         own_entity_id, payee_party_id, gross_amount, period_start, period_end, expected_payment_date, notes, created_by_auth_user_id
       ) VALUES ('cost-cross-month', $1, 'freight', '8月冷链运费', 'CNY', 'contract_only', 'company',
                 'own-1', 'car-1', 600.00, '2026-08-01', '2026-08-31', '2026-08-25', '', 'admin-1')`,
      [dealId],
    )
    await pool.query(
      `INSERT INTO other_cost_entries (
         id, cost_item_id, entry_type, amount, occurred_on, evidence_document_id, notes, created_by_auth_user_id, idempotency_key
       ) VALUES
         ('oce-aug-act', 'cost-cross-month', 'actual', 1000.00, '2026-08-03', 'doc-freight-aug', '8月实际运费', 'admin-1', 'k-aug-act'),
         ('oce-sep-claim', 'cost-cross-month', 'offset', 400.00, '2026-09-05', NULL, '[货损扣减] 次月运费索赔400', 'admin-1', 'pacta-bc-claim:cost-cross-month:act_offset:claim')`,
    )

    // Seed confirmed receivable & payable settlements for Aug & Sep so verified profit declarations can run
    await pool.query(`
      INSERT INTO settlement_periods (id, deal_id, legal_contract_id, party_id, direction, period_start, period_end, status, current_revision)
      VALUES
        ('sp-ar-aug', $1, $2, 'cust-1', 'receivable', '2026-08-01', '2026-08-31', 'confirmed', 1),
        ('sp-ap-aug', $1, $3, 'sup-1', 'payable', '2026-08-01', '2026-08-31', 'confirmed', 1),
        ('sp-ar-sep', $1, $2, 'cust-1', 'receivable', '2026-09-01', '2026-09-30', 'confirmed', 1),
        ('sp-ap-sep', $1, $3, 'sup-1', 'payable', '2026-09-01', '2026-09-30', 'confirmed', 1);
      INSERT INTO settlement_revisions (id, period_id, revision_number, status, total_confirmed_amount, confirmed_by_auth_user_id)
      VALUES
        ('sr-ar-aug', 'sp-ar-aug', 1, 'confirmed', 12000.00, 'admin-1'),
        ('sr-ap-aug', 'sp-ap-aug', 1, 'confirmed', 10000.00, 'admin-1'),
        ('sr-ar-sep', 'sp-ar-sep', 1, 'confirmed', 15000.00, 'admin-1'),
        ('sr-ap-sep', 'sp-ap-sep', 1, 'confirmed', 10000.00, 'admin-1');
      INSERT INTO settlement_lines (id, revision_id, execution_id, estimated_amount, confirmed_amount, adjustment_amount)
      VALUES
        ('sl-ar-aug', 'sr-ar-aug', $4, 12000.00, 12000.00, 0.00),
        ('sl-ap-aug', 'sr-ap-aug', $4, 10000.00, 10000.00, 0.00),
        ('sl-ar-sep', 'sr-ar-sep', $5, 15000.00, 15000.00, 0.00),
        ('sl-ap-sep', 'sr-ap-sep', $5, 10000.00, 10000.00, 0.00);
      ALTER TABLE verified_profit_declarations ADD COLUMN IF NOT EXISTS month date;
      ALTER TABLE verified_profit_declarations ADD COLUMN IF NOT EXISTS currency text;
      ALTER TABLE verified_profit_declarations ADD COLUMN IF NOT EXISTS revision integer;
      ALTER TABLE verified_profit_declarations ADD COLUMN IF NOT EXISTS components jsonb;
      ALTER TABLE verified_profit_declarations ADD COLUMN IF NOT EXISTS reason text;
      ALTER TABLE verified_profit_declarations ADD COLUMN IF NOT EXISTS evidence_document_ids jsonb;
      ALTER TABLE verified_profit_declarations ADD COLUMN IF NOT EXISTS created_by_auth_user_id text;
      ALTER TABLE verified_profit_declarations ADD COLUMN IF NOT EXISTS idempotency_key text;
      ALTER TABLE verified_profit_declarations ADD COLUMN IF NOT EXISTS input_hash text;
      ALTER TABLE verified_profit_declarations ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();
    `, [dealId, lcSale.id, lcPurchase.id, execAug.id, execSep.id])

    const rawContribData = await repo.contributionSourceData(admin)
    // pg-mem returns numeric columns on settlement_lines as JS numbers (real node-postgres returns decimal strings)
    const contribData = {
      ...rawContribData,
      settlements: rawContribData.settlements.map((sp) => ({
        ...sp,
        revisions: sp.revisions.map((rev) => ({
          ...rev,
          totalConfirmedAmount: Number(rev.totalConfirmedAmount).toFixed(2),
          lines: rev.lines.map((l) => ({
            ...l,
            estimatedAmount: Number(l.estimatedAmount).toFixed(2),
            confirmedAmount: Number(l.confirmedAmount).toFixed(2),
            adjustmentAmount: Number(l.adjustmentAmount).toFixed(2),
          })),
        })),
      })),
    }
    const dealObj = contribData.deals.find((d) => d.id === dealId)!

    // P0 #9 & Final #4 (estimated mode): WITH reflected sale decrease_receivable (3000.00) still in DB,
    // 2026-08 sales MUST remain 12000.00 (NEVER 9000.00 or 13600.00!) and profit = 2000 - 1000 + 1600 = 2600.00 (NEVER -400.00!)
    const estAug = buildContributionReport(contribData, { mode: 'estimated', dimension: 'deal', month: '2026-08', dealId }, 'global')
    expect(estAug.buckets[0]!.totalSalesAmount).toBe('12000.00')
    expect(estAug.buckets[0]!.totalProfitAmount).toBe('2600.00')

    // P0 #8, #9, Final #3 & Final #4 (verified mode for 2026-08):
    // - Freight candidate MUST be strictly 1000.00 (NEVER 600.00 — September -400 offset MUST NOT be pulled into August!)
    // - Adjustments MUST filter out reflected 'cai-sale-dec-orig' (3000.00) and ONLY list 'cai-carrier-p9' (1600.00)!
    const reviewAug = buildVerifiedProfitReview({ deal: dealObj, currency: 'CNY', executions: [execAug] }, contribData, '2026-08')
    expect(reviewAug.canSubmit).toBe(true)
    const augFreightCand = reviewAug.components.freight.candidates.find((c) => c.source === 'other_costs')!
    expect(augFreightCand.sourceIds).toEqual(['oce-aug-act'])
    expect(augFreightCand.amount).toBe('1000.00')
    expect(reviewAug.components.adjustments.items.map((i) => i.id)).toEqual(['cai-carrier-p9'])
    const carrierAdjItem = reviewAug.components.adjustments.items.find((i) => i.id === 'cai-carrier-p9')!
    expect(carrierAdjItem.allowedTreatments).toEqual(['profit_increase'])

    // Submitting without adjustment evidence doc MUST still be rejected
    expect(() =>
      prepareVerifiedProfitComponents({ deal: dealObj, currency: 'CNY', executions: [execAug] }, contribData, {
        month: '2026-08',
        currency: 'CNY',
        reason: '8月核实缺凭证应拦截',
        evidenceDocumentIds: ['doc-freight-aug'],
        idempotencyKey: 'vp-aug-no-proof',
        components: {
          freight: { state: 'verified_complete', source: 'other_costs', sourceIds: ['oce-aug-act'], verificationBasis: '8月运费单', evidenceDocumentIds: ['doc-freight-aug'] },
          directCost: { state: 'not_applicable', source: 'none', sourceIds: [], verificationBasis: '无', evidenceDocumentIds: [] },
          otherCost: { state: 'not_applicable', source: 'none', sourceIds: [], verificationBasis: '无', evidenceDocumentIds: [] },
          adjustments: { state: 'verified_complete', source: 'contract_amount_items', sourceIds: ['cai-carrier-p9'], verificationBasis: '无凭证', evidenceDocumentIds: [], decisions: [{ itemId: 'cai-carrier-p9', treatment: 'profit_increase' }] },
          specialLoss: { state: 'not_applicable', source: 'none', sourceIds: [], verificationBasis: '无', evidenceDocumentIds: [] },
        },
      }),
    ).toThrow(/必须绑定本组件的人工核实凭证/)

    // Submitting WITH claim proof doc succeeds and keeps sales at 12,000.00 while crediting +1,600.00 profit!
    const verifiedAugComponents = prepareVerifiedProfitComponents(
      { deal: dealObj, currency: 'CNY', executions: [execAug] },
      contribData,
      {
        month: '2026-08',
        currency: 'CNY',
        reason: '8月利润核实',
        evidenceDocumentIds: ['doc-freight-aug', 'doc-carrier-proof-aug'],
        idempotencyKey: 'vp-aug-ok',
        components: {
          freight: { state: 'verified_complete', source: 'other_costs', sourceIds: ['oce-aug-act'], verificationBasis: '8月运费单', evidenceDocumentIds: ['doc-freight-aug'] },
          directCost: { state: 'not_applicable', source: 'none', sourceIds: [], verificationBasis: '无', evidenceDocumentIds: [] },
          otherCost: { state: 'not_applicable', source: 'none', sourceIds: [], verificationBasis: '无', evidenceDocumentIds: [] },
          adjustments: { state: 'verified_complete', source: 'contract_amount_items', sourceIds: ['cai-carrier-p9'], verificationBasis: '顺丰赔付回执', evidenceDocumentIds: ['doc-carrier-proof-aug'], decisions: [{ itemId: 'cai-carrier-p9', treatment: 'profit_increase' }] },
          specialLoss: { state: 'not_applicable', source: 'none', sourceIds: [], verificationBasis: '无', evidenceDocumentIds: [] },
        },
      },
    )
    const verifiedAugReport = buildContributionReport(
      {
        ...contribData,
        declarations: [
          {
            id: 'decl-aug-1',
            dealId,
            month: '2026-08',
            currency: 'CNY',
            revision: 1,
            components: verifiedAugComponents,
            reason: '8月利润核实',
            evidenceDocumentIds: ['doc-freight-aug', 'doc-carrier-proof-aug'],
            createdByAuthUserId: 'admin-1',
            idempotencyKey: 'vp-aug-ok',
            inputHash: 'h-aug',
            createdAt: new Date().toISOString(),
          },
        ],
      },
      { mode: 'verified', dimension: 'deal', month: '2026-08', dealId },
      'global',
    )
    expect(verifiedAugReport.buckets[0]!.totalSalesAmount).toBe('12000.00') // NEVER 13,600.00!
    expect(verifiedAugReport.buckets[0]!.totalProfitAmount).toBe('2600.00') // 12000 - 10000 - 1000 + 1600

    // P0 #7: Month 2 (2026-09) MUST pick up the standalone -400.00 freight claim offset (NOT dropped / NOT clamped to 0!)
    const reviewSep = buildVerifiedProfitReview({ deal: dealObj, currency: 'CNY', executions: [execSep] }, contribData, '2026-09')
    expect(reviewSep.canSubmit).toBe(true)
    const sepFreightCand = reviewSep.components.freight.candidates.find((c) => c.source === 'other_costs')!
    expect(sepFreightCand).toBeTruthy()
    expect(sepFreightCand.sourceIds).toEqual(['oce-sep-claim'])
    expect(sepFreightCand.amount).toBe('-400.00')

    const verifiedSepComponents = prepareVerifiedProfitComponents(
      { deal: dealObj, currency: 'CNY', executions: [execSep] },
      contribData,
      {
        month: '2026-09',
        currency: 'CNY',
        reason: '9月利润核实（含次月运费扣减400冲回）',
        evidenceDocumentIds: ['doc-freight-claim-sep'],
        idempotencyKey: 'vp-sep-ok',
        components: {
          freight: { state: 'verified_complete', source: 'other_costs', sourceIds: ['oce-sep-claim'], verificationBasis: '9月运费索赔扣减凭证', evidenceDocumentIds: ['doc-freight-claim-sep'] },
          directCost: { state: 'not_applicable', source: 'none', sourceIds: [], verificationBasis: '无', evidenceDocumentIds: [] },
          otherCost: { state: 'not_applicable', source: 'none', sourceIds: [], verificationBasis: '无', evidenceDocumentIds: [] },
          adjustments: { state: 'not_applicable', source: 'none', sourceIds: [], verificationBasis: '无', evidenceDocumentIds: [], decisions: [] },
          specialLoss: { state: 'not_applicable', source: 'none', sourceIds: [], verificationBasis: '无', evidenceDocumentIds: [] },
        },
      },
    )
    const verifiedSepReport = buildContributionReport(
      {
        ...contribData,
        declarations: [
          {
            id: 'decl-sep-1',
            dealId,
            month: '2026-09',
            currency: 'CNY',
            revision: 1,
            components: verifiedSepComponents,
            reason: '9月利润核实',
            evidenceDocumentIds: ['doc-freight-claim-sep'],
            createdByAuthUserId: 'admin-1',
            idempotencyKey: 'vp-sep-ok',
            inputHash: 'h-sep',
            createdAt: new Date().toISOString(),
          },
        ],
      },
      { mode: 'verified', dimension: 'deal', month: '2026-09', dealId },
      'global',
    )
    expect(verifiedSepReport.buckets[0]!.totalSalesAmount).toBe('15000.00')
    expect(verifiedSepReport.buckets[0]!.totalProfitAmount).toBe('5400.00') // 15000 - 10000 - (-400) = 5400.00!

    // Final #3 (0-execution pure adjustment month): September with ZERO executions MUST still pass verified profit review,
    // allow declaration creation, report freight = -400.00 (Aug 1000 + Sep -400 = 600 total, ZERO double count!), and credit +400.00 profit!
    const zeroExecSepData = {
      ...contribData,
      executions: contribData.executions.filter((row) => row.execution.id !== execSep.id),
      settlements: contribData.settlements.filter((sp) => sp.id !== 'sp-ar-sep' && sp.id !== 'sp-ap-sep'),
    }
    const reviewZeroExecSep = buildVerifiedProfitReview(
      { deal: dealObj, currency: 'CNY', executions: [] },
      zeroExecSepData,
      '2026-09',
    )
    expect(reviewZeroExecSep.canSubmit).toBe(true)
    expect(reviewZeroExecSep.blockers).toEqual([])
    const zeroExecFreightCand = reviewZeroExecSep.components.freight.candidates.find((c) => c.source === 'other_costs')!
    expect(zeroExecFreightCand.sourceIds).toEqual(['oce-sep-claim'])
    expect(zeroExecFreightCand.amount).toBe('-400.00')

    const verifiedZeroExecSepComponents = prepareVerifiedProfitComponents(
      { deal: dealObj, currency: 'CNY', executions: [] },
      zeroExecSepData,
      {
        month: '2026-09',
        currency: 'CNY',
        reason: '9月零执行纯运费索赔冲回核实',
        evidenceDocumentIds: ['doc-freight-claim-sep'],
        idempotencyKey: 'vp-sep-zero-exec',
        components: {
          freight: { state: 'verified_complete', source: 'other_costs', sourceIds: ['oce-sep-claim'], verificationBasis: '9月运费索赔扣减凭证', evidenceDocumentIds: ['doc-freight-claim-sep'] },
          directCost: { state: 'not_applicable', source: 'none', sourceIds: [], verificationBasis: '无', evidenceDocumentIds: [] },
          otherCost: { state: 'not_applicable', source: 'none', sourceIds: [], verificationBasis: '无', evidenceDocumentIds: [] },
          adjustments: { state: 'not_applicable', source: 'none', sourceIds: [], verificationBasis: '无', evidenceDocumentIds: [], decisions: [] },
          specialLoss: { state: 'not_applicable', source: 'none', sourceIds: [], verificationBasis: '无', evidenceDocumentIds: [] },
        },
      },
    )
    const verifiedZeroExecSepReport = buildContributionReport(
      {
        ...zeroExecSepData,
        declarations: [
          {
            id: 'decl-sep-zero-exec',
            dealId,
            month: '2026-09',
            currency: 'CNY',
            revision: 1,
            components: verifiedZeroExecSepComponents,
            reason: '9月零执行纯调整核实',
            evidenceDocumentIds: ['doc-freight-claim-sep'],
            createdByAuthUserId: 'admin-1',
            idempotencyKey: 'vp-sep-zero-exec',
            inputHash: 'h-sep-zero',
            createdAt: new Date().toISOString(),
          },
        ],
      },
      { mode: 'verified', dimension: 'deal', month: '2026-09', dealId },
      'global',
    )
    expect(verifiedZeroExecSepReport.buckets[0]!.totalSalesAmount).toBe('0.00')
    expect(verifiedZeroExecSepReport.buckets[0]!.totalProfitAmount).toBe('400.00')
  })
})
