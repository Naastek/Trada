import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import type { Pool } from 'pg'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
import { ensurePactaCoreSchema } from '@trada/core-db/sequences'
import { createFolioContract } from '@trada/core-db/folio-master'
import { createPactaOrderBatch } from '@trada/core-db/pacta-fulfillment'
import {
  queryCustomerBusinessCosts,
  queryCustomerBusinessCustomers,
  queryCustomerBusinessOrders,
  queryCustomerBusinessWorkspace,
} from '@trada/core-db/customer-business'
import { createApp } from './createApp.js'
import { MemoryDocumentStorage } from './documentStorage.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { PostgresProfileRepository } from './profileRepository.js'

async function createRicherPanoramaFixture() {
  const db = newDb()
  const { Pool: MemPool } = db.adapters.createPg()
  const pool = new MemPool() as unknown as Pool
  await ensureCoreSchema(pool)
  await ensurePactaCoreSchema(pool)

  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS pacta;
    CREATE TABLE IF NOT EXISTS pacta.user_profiles (
      auth_user_id text PRIMARY KEY,
      username text NOT NULL DEFAULT '',
      display_name text NOT NULL DEFAULT '',
      role text NOT NULL DEFAULT 'dispatcher',
      customer_group_ids jsonb NOT NULL DEFAULT '[]'::jsonb
    );
    CREATE TABLE IF NOT EXISTS public.richer_profiles (
      id text PRIMARY KEY,
      auth_user_id text NOT NULL UNIQUE,
      display_name text NOT NULL,
      role text NOT NULL,
      status text NOT NULL DEFAULT 'active',
      permission_overrides jsonb NOT NULL DEFAULT '{"allow":[],"deny":[]}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.own_entities (id text PRIMARY KEY, name text NOT NULL, status text DEFAULT 'active');
    CREATE TABLE IF NOT EXISTS public.parties (id text PRIMARY KEY, name text NOT NULL, customer_group_id text, status text DEFAULT 'active');
    CREATE TABLE IF NOT EXISTS public.customer_groups (id text PRIMARY KEY, name text NOT NULL, status text DEFAULT 'active');
    CREATE TABLE IF NOT EXISTS public.products (id text PRIMARY KEY, code text, name text NOT NULL, status text DEFAULT 'active');
    CREATE TABLE IF NOT EXISTS public.folio_source_bindings (
      id text PRIMARY KEY,
      source_table text NOT NULL,
      source_id text NOT NULL,
      folio_record_id text NOT NULL,
      field_bindings jsonb NOT NULL DEFAULT '{}'::jsonb,
      record_versions jsonb NOT NULL DEFAULT '{}'::jsonb,
      status text NOT NULL DEFAULT 'active'
    );
    CREATE TABLE IF NOT EXISTS public.trade_deals (
      id text PRIMARY KEY,
      code text NOT NULL,
      name text,
      trade_type text,
      customer_group_id text,
      owner_auth_user_id text NOT NULL,
      status text NOT NULL DEFAULT 'active',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.legal_contracts (
      id text PRIMARY KEY,
      deal_id text,
      direction text NOT NULL,
      folio_contract_kind text,
      document_nature text DEFAULT 'formal',
      parent_contract_id text,
      addendum_mode text,
      own_entity_id text,
      party_id text,
      contract_number text NOT NULL,
      title text,
      folio_contract_id text,
      folio_code text,
      currency text,
      quantity numeric(18,3),
      quantity_unit text,
      pricing_mode text DEFAULT 'unit_price',
      unit_price numeric(18,6),
      total_amount numeric(18,2),
      tax_basis text,
      tax_rate numeric(5,2),
      status text NOT NULL DEFAULT 'effective',
      owner_auth_user_id text NOT NULL DEFAULT 'u-sales-a',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.executions (
      id text PRIMARY KEY,
      deal_id text,
      purchase_contract_id text,
      sale_contract_id text,
      pacta_fulfillment_line_id text,
      pacta_batch_code text,
      pacta_vehicle_group_code text,
      ordered_quantity numeric(18,3),
      pickup_quantity numeric(18,3),
      received_quantity numeric(18,3),
      quantity numeric(18,3),
      quantity_unit text,
      unit_weight_kg numeric(18,4),
      frozen_sale_unit_price numeric(18,6),
      frozen_purchase_unit_price numeric(18,6),
      execution_date date,
      reference text DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS public.other_cost_items (
      id text PRIMARY KEY,
      code text,
      reference_no text,
      deal_id text,
      contract_id text,
      cost_type text NOT NULL,
      label text NOT NULL,
      currency text NOT NULL DEFAULT 'CNY',
      allocation_scope text NOT NULL DEFAULT 'order_allocated',
      allocation_basis text,
      borne_by text NOT NULL DEFAULT 'company',
      gross_amount numeric(14,2),
      own_entity_id text,
      payee_party_id text,
      period_start date,
      period_end date,
      expected_payment_date date,
      notes text,
      deleted_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.other_cost_entries (
      id text PRIMARY KEY,
      cost_item_id text NOT NULL,
      entry_type text NOT NULL,
      amount numeric(14,2) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.other_cost_order_allocations (
      id text PRIMARY KEY,
      cost_item_id text NOT NULL,
      dispatch_batch_id text,
      fulfillment_line_id text,
      legacy_execution_id text,
      weight_ton numeric(12,4),
      weight_source text,
      allocated_amount numeric(14,2),
      is_manual_override boolean DEFAULT false
    );
    CREATE TABLE IF NOT EXISTS public.other_cost_contracts (
      id text PRIMARY KEY,
      cost_item_id text NOT NULL,
      legal_contract_id text,
      folio_contract_id text
    );
  `)

  await pool.query(`
    INSERT INTO public.richer_profiles (id, auth_user_id, display_name, role) VALUES
      ('rp-fin', 'u-fin', '全局财务', 'finance'),
      ('rp-mgr', 'u-mgr', '华东主管', 'sales'),
      ('rp-sa', 'u-sales-a', '业务员A', 'sales'),
      ('rp-sb', 'u-sales-b', '业务员B', 'sales');
    INSERT INTO pacta.user_profiles (auth_user_id, username, display_name, role, customer_group_ids) VALUES
      ('u-sales-a', 'sales_a', '业务员A', 'dispatcher', '["grp-a"]'::jsonb);

    INSERT INTO folio.records (id, kind, code, fields) VALUES
      ('grp-a', 'groups', 'FG-000001', '{"集团名称":"华东烘焙集团","往来角色":["客户"]}'::jsonb),
      ('grp-b', 'groups', 'FG-000002', '{"集团名称":"华南餐饮集团","往来角色":["客户"]}'::jsonb),
      ('own-gh', 'entities', 'FE-000001', '{"全名":"广荟食品有限公司","简称":"广荟食品","主体用途":["我方主体"]}'::jsonb),
      ('cust-a', 'entities', 'FE-000020', '{"全名":"华东烘焙中心有限公司","简称":"华东烘焙","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-a"]}'::jsonb),
      ('cust-b', 'entities', 'FE-000021', '{"全名":"华南餐饮连锁有限公司","简称":"华南餐饮","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-b"]}'::jsonb),
      ('prod-butter', 'products', 'FP-000001', '{"产品名称":"安佳黄油","产品全名":"安佳无盐黄油 25kg/箱","规格名称":"25kg/箱","包装单位":"箱","每包装净含量":25,"计量单位":"kg","每包装净重":25,"净重单位":"kg"}'::jsonb),
      ('wh-sh', 'locations', 'FL-000001', '{"仓库名称":"上海冷库","所在地区":"上海"}'::jsonb),
      ('wh-a', 'locations', 'FL-000002', '{"仓库名称":"苏州中心仓","所在地区":"苏州"}'::jsonb);

    INSERT INTO public.own_entities (id, name) VALUES ('own-gh', '广荟食品有限公司');
    INSERT INTO public.customer_groups (id, name) VALUES ('rcg-a', '华东烘焙集团'), ('rcg-b', '华南餐饮集团');
    INSERT INTO public.folio_source_bindings (id, source_table, source_id, folio_record_id) VALUES
      ('b-cg-a', 'customer_groups', 'rcg-a', 'grp-a'),
      ('b-cg-b', 'customer_groups', 'rcg-b', 'grp-b'),
      ('b-p-a', 'parties', 'rp-a', 'cust-a'),
      ('b-p-b', 'parties', 'rp-b', 'cust-b');
    INSERT INTO public.parties (id, name, customer_group_id) VALUES
      ('rp-a', '华东烘焙中心有限公司', 'rcg-a'),
      ('rp-b', '华南餐饮连锁有限公司', 'rcg-b');

    INSERT INTO public.trade_deals (id, code, name, trade_type, customer_group_id, owner_auth_user_id, status) VALUES
      ('deal-a1', '20260401-HDHB-001', '华东主业务', '内贸', 'rcg-a', 'u-sales-a', 'active'),
      ('deal-b1', '20260401-HNCY-001', '华南主业务', '内贸', 'rcg-b', 'u-sales-b', 'active');
  `)

  const saleA = await createFolioContract(pool, {
    title: 'SA-001',
    contractKind: 'sale',
    documentNature: 'formal',
    ownEntityIds: ['own-gh'],
    counterpartyEntityIds: ['cust-a'],
    customerGroupId: 'grp-a',
    productIds: ['prod-butter'],
    terms: {
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      taxRate: 13,
      products: [{ productId: 'prod-butter', agreedQuantity: 2000, agreedUnit: '箱', unitPrice: 1100 }],
    },
  })

  const saleB = await createFolioContract(pool, {
    title: 'SB-001',
    contractKind: 'sale',
    documentNature: 'formal',
    ownEntityIds: ['own-gh'],
    counterpartyEntityIds: ['cust-b'],
    customerGroupId: 'grp-b',
    productIds: ['prod-butter'],
    terms: {
      currency: 'USD',
      taxBasis: 'tax_inclusive',
      taxRate: 0,
      products: [{ productId: 'prod-butter', agreedQuantity: 1000, agreedUnit: '箱', unitPrice: 180 }],
    },
  })

  await pool.query(
    `INSERT INTO public.legal_contracts
      (id, deal_id, direction, folio_contract_kind, document_nature, own_entity_id, party_id, contract_number, title, folio_contract_id, folio_code, currency, quantity, quantity_unit, status, owner_auth_user_id)
     VALUES
      ('lc-sa', 'deal-a1', 'sale', 'sale', 'formal', 'own-gh', 'rp-a', 'SA-001', 'SA-001', $1, $2, 'CNY', 2000, '箱', 'effective', 'u-sales-a'),
      ('lc-sb', 'deal-b1', 'sale', 'sale', 'formal', 'own-gh', 'rp-b', 'SB-001', 'SB-001', $3, $4, 'USD', 1000, '箱', 'effective', 'u-sales-b')`,
    [saleA.id, saleA.code, saleB.id, saleB.code],
  )

  const batchA = await createPactaOrderBatch(pool, {
    customerGroupId: 'grp-a',
    customerEntityId: 'cust-a',
    shipFromWarehouseId: 'wh-sh',
    shipFromWarehouseKind: 'xsy_port_warehouse',
    shipToLocationId: 'wh-a',
    orderDate: '2026-04-12',
    actorAuthUserId: 'u-sales-a',
    lines: [
      {
        productId: 'prod-butter',
        orderedBoxQty: 200,
        allocations: [{ contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 200 }],
      },
    ],
  })

  await pool.query(
    `INSERT INTO public.other_cost_items (id, code, deal_id, contract_id, cost_type, label, currency, allocation_scope, borne_by, gross_amount) VALUES
      ('cost-a1', 'BC-000201', 'deal-a1', NULL, 'warehousing', '华东冷库统包', 'CNY', 'deal_level', 'company', 6000.00);
     INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount) VALUES
      ('ce-a1', 'cost-a1', 'actual', 6000.00);`,
  )

  const profileRepository = new PostgresProfileRepository(pool)
  const businessRepository = new PostgresRicherBusinessRepository(pool)
  const documentStorage = new MemoryDocumentStorage()
  const makeApp = (authOverride: {
    authUserId: string
    username: string
    displayName: string
    role: 'admin' | 'finance' | 'sales'
    isPlatformAdmin: boolean
    subordinateAuthUserIds?: string[]
  }) =>
    createApp({
      coreDbPool: pool,
      profileRepository,
      businessRepository,
      documentStorage,
      auth: { authOverride },
    })

  const finApp = makeApp({ authUserId: 'u-fin', username: 'fin', displayName: '全局财务', role: 'finance', isPlatformAdmin: false })
  const mgrApp = makeApp({
    authUserId: 'u-mgr',
    username: 'mgr',
    displayName: '华东主管',
    role: 'sales',
    isPlatformAdmin: false,
    subordinateAuthUserIds: ['u-sales-a'],
  })
  const salesAApp = makeApp({ authUserId: 'u-sales-a', username: 'sales_a', displayName: '业务员A', role: 'sales', isPlatformAdmin: false })

  return { finApp, mgrApp, salesAApp, pool, saleA, saleB, batchA }
}

describe('Richer customer-business panorama routes', () => {
  it('produces 100% identical numbers to Pacta core engine for equal global scope and probes canAccessPacta', async () => {
    const { finApp, pool, saleA } = await createRicherPanoramaFixture()

    const richerCustomers = await request(finApp)
      .get('/api/customer-business/customers')
      .expect(200)
    const pactaEquivalentCustomers = await queryCustomerBusinessCustomers(pool, { mode: 'all' })
    expect(richerCustomers.body.customers).toEqual(pactaEquivalentCustomers.customers)
    expect(richerCustomers.body.allSummary).toEqual(pactaEquivalentCustomers.allSummary)
    expect(richerCustomers.body.hostCapabilities.canAccessPacta).toBe(false)

    const richerWorkspace = await request(finApp)
      .get('/api/customer-business/workspace')
      .query({ customerKey: 'group:grp-a', metric: 'sale_tax_inclusive_amount' })
      .expect(200)
    const pactaEquivalentWorkspace = await queryCustomerBusinessWorkspace(pool, { mode: 'all' }, {
      customerKey: 'group:grp-a',
    })
    expect(richerWorkspace.body).toEqual(pactaEquivalentWorkspace)

    const richerOrders = await request(finApp)
      .get('/api/customer-business/orders')
      .query({ anchorType: 'contract', anchorId: saleA.id, customerKey: 'group:grp-a' })
      .expect(200)
    const pactaEquivalentOrders = await queryCustomerBusinessOrders(pool, { mode: 'all' }, {
      scopeKind: 'contract',
      scopeId: saleA.id,
      customerKey: 'group:grp-a',
    })
    expect(richerOrders.body).toEqual(pactaEquivalentOrders)

    const richerCosts = await request(finApp)
      .get('/api/customer-business/costs')
      .query({ anchorType: 'sub_business', anchorId: 'deal-a1', customerKey: 'group:grp-a' })
      .expect(200)
    const pactaEquivalentCosts = await queryCustomerBusinessCosts(pool, { mode: 'all' }, {
      scopeKind: 'deal',
      scopeId: 'deal-a1',
      customerKey: 'group:grp-a',
    })
    expect(richerCosts.body).toEqual(pactaEquivalentCosts)
  })

  it('enforces self + subordinateAuthUserIds scope isolation and reports canAccessPacta=true for Pacta-provisioned user', async () => {
    const { mgrApp, salesAApp, saleB } = await createRicherPanoramaFixture()

    // Manager of salesA sees group A, cannot see group B
    const mgrCustomers = await request(mgrApp)
      .get('/api/customer-business/customers')
      .expect(200)
    expect(mgrCustomers.body.customers.map((c: { key: string }) => c.key)).toEqual(['group:grp-a'])
    expect(mgrCustomers.body.hostCapabilities.canAccessPacta).toBe(false)

    await request(mgrApp)
      .get('/api/customer-business/workspace')
      .query({ customerKey: 'group:grp-b' })
      .expect(404)

    await request(mgrApp)
      .get('/api/customer-business/orders')
      .query({ anchorType: 'contract', anchorId: saleB.id })
      .expect(404)

    // salesA has pacta.user_profiles row -> canAccessPacta = true
    const salesACustomers = await request(salesAApp)
      .get('/api/customer-business/customers')
      .expect(200)
    expect(salesACustomers.body.hostCapabilities.canAccessPacta).toBe(true)
  })

  it('keeps strict sale/purchase price isolation and exact tier pricing on Richer orders endpoint', async () => {
    const { pool, finApp, saleA } = await createRicherPanoramaFixture()
    await pool.query(
      `INSERT INTO public.executions (id, deal_id, sale_contract_id, reference, execution_date, quantity, quantity_unit, frozen_sale_unit_price, frozen_purchase_unit_price)
       VALUES ('ex-sale-only', 'deal-a1', 'lc-sa', 'EX-S1', '2026-04-15', 100, '箱', NULL, 800.00)`,
    )
    // Remove contract product unit price so sale price is genuinely missing -> must NOT fall back to frozen_purchase_unit_price=800
    await pool.query(`UPDATE folio.contract_products SET unit_price = NULL WHERE contract_id = $1`, [saleA.id])

    const res = await request(finApp)
      .get('/api/customer-business/orders')
      .query({ anchorType: 'contract', anchorId: saleA.id, customerKey: 'group:grp-a' })
      .expect(200)
    const legacyRow = res.body.orders.find((o: { executionId: string | null }) => o.executionId === 'ex-sale-only')
    expect(legacyRow).toBeTruthy()
    expect(legacyRow.orderContractAmount).toBeNull()
  })

  it('serves GET /api/customer-business/lineage on Richer with identical structure and owners scope isolation', async () => {
    const { finApp, mgrApp, saleA, saleB } = await createRicherPanoramaFixture()

    const finRes = await request(finApp)
      .get('/api/customer-business/lineage')
      .query({ anchorKind: 'deal', anchorId: 'deal-a1', customerKey: 'group:grp-a' })
      .expect(200)

    expect(finRes.body.anchor.anchorKind).toBe('deal')
    expect(finRes.body.anchor.dealId).toBe('deal-a1')
    expect(finRes.body.downstreamSales.some((s: { folioContractId: string }) => s.folioContractId === saleA.id)).toBe(true)
    expect(finRes.body.attribution.subBusinesses.some((sb: { subBusinessId: string }) => sb.subBusinessId === 'deal-a1')).toBe(true)

    // Manager of salesA cannot access Group B's sale contract lineage
    await request(mgrApp)
      .get('/api/customer-business/lineage')
      .query({ anchorKind: 'contract', anchorId: saleB.id })
      .expect(404)
  })

  it('serves GET /api/customer-business/lineage-options and batch-anchored lineage under Richer reporting-tree scope', async () => {
    const { pool, finApp, mgrApp, saleA, saleB, batchA } = await createRicherPanoramaFixture()

    const batchB = await createPactaOrderBatch(pool, {
      customerGroupId: 'grp-b',
      customerEntityId: 'cust-b',
      shipFromWarehouseId: 'wh-sh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'wh-a',
      orderDate: '2026-04-22',
      actorAuthUserId: 'u-sales-b',
      lines: [
        {
          productId: 'prod-butter',
          orderedBoxQty: 100,
          allocations: [
            { contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 100 },
          ],
        },
      ],
    })

    // Finance (global scope) sees both groups and both batches
    const finOpts = await request(finApp).get('/api/customer-business/lineage-options').expect(200)
    expect(finOpts.body.customers.map((c: { key: string }) => c.key)).toEqual(
      expect.arrayContaining(['group:grp-a', 'group:grp-b']),
    )
    expect(finOpts.body.batches.map((b: { batchId: string }) => b.batchId)).toEqual(
      expect.arrayContaining([batchA.dispatchBatchId, batchB.dispatchBatchId]),
    )

    // Manager of salesA sees only Group A & batchA, gets 404 for batchB
    const mgrOpts = await request(mgrApp).get('/api/customer-business/lineage-options').expect(200)
    expect(mgrOpts.body.customers.map((c: { key: string }) => c.key)).toEqual(['group:grp-a'])
    expect(mgrOpts.body.batches.map((b: { batchId: string }) => b.batchId)).toContain(batchA.dispatchBatchId)
    expect(mgrOpts.body.batches.map((b: { batchId: string }) => b.batchId)).not.toContain(batchB.dispatchBatchId)

    const mgrBatchA = await request(mgrApp)
      .get('/api/customer-business/lineage')
      .query({ anchorKind: 'batch', anchorId: batchA.dispatchBatchId })
      .expect(200)
    expect(mgrBatchA.body.anchor.anchorKind).toBe('batch')
    expect(mgrBatchA.body.downstreamSales.map((s: { folioContractId: string }) => s.folioContractId)).toEqual([saleA.id])

    await request(mgrApp)
      .get('/api/customer-business/lineage')
      .query({ anchorKind: 'batch', anchorId: batchB.dispatchBatchId })
      .expect(404)
  })
})
