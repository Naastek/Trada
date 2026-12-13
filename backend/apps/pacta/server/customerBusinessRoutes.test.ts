import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import type { Pool } from 'pg'
import { createFolioContract, createFolioContractSupplyLink } from '@trada/core-db/folio-master'
import { createPactaOrderBatch } from '@trada/core-db/pacta-fulfillment'
import { createPactaApp } from './createApp.js'
import { PactaStore } from './pactaStore.js'

async function createPanoramaFixture() {
  const db = newDb()
  const { Pool: MemPool } = db.adapters.createPg()
  const pool = new MemPool() as unknown as Pool
  const store = new PactaStore(pool)
  await store.init()

  await pool.query(`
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
      owner_auth_user_id text NOT NULL DEFAULT 'u-admin',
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
      owner_auth_user_id text NOT NULL DEFAULT 'u-admin',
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
      external_shared_tonnage numeric(12,3),
      external_shared_amount numeric(14,2),
      external_tonnage_note text,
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
    CREATE TABLE IF NOT EXISTS public.richer_profiles (
      auth_user_id text PRIMARY KEY,
      display_name text NOT NULL
    );
  `)

  await pool.query(`
    INSERT INTO folio.records (id, kind, code, fields) VALUES
      ('grp-a', 'groups', 'FG-000001', '{"集团名称":"华东烘焙集团","往来角色":["客户"]}'::jsonb),
      ('grp-b', 'groups', 'FG-000002', '{"集团名称":"华南餐饮集团","往来角色":["客户"]}'::jsonb),
      ('own-gh', 'entities', 'FE-000001', '{"全名":"广荟食品有限公司","简称":"广荟食品","主体用途":["我方主体"]}'::jsonb),
      ('sup-1', 'entities', 'FE-000010', '{"全名":"恒天然贸易有限公司","简称":"恒天然","主体用途":["往来主体"],"往来角色":["供应商"]}'::jsonb),
      ('cust-a', 'entities', 'FE-000020', '{"全名":"华东烘焙中心有限公司","简称":"华东烘焙","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-a"]}'::jsonb),
      ('cust-b', 'entities', 'FE-000021', '{"全名":"华南餐饮连锁有限公司","简称":"华南餐饮","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-b"]}'::jsonb),
      ('prod-butter', 'products', 'FP-000001', '{"产品名称":"安佳黄油","产品全名":"安佳无盐黄油 25kg/箱","规格名称":"25kg/箱","包装单位":"箱","每包装净含量":25,"计量单位":"kg","每包装净重":25,"净重单位":"kg"}'::jsonb),
      ('wh-sh', 'locations', 'FL-000001', '{"仓库名称":"上海冷库","所在地区":"上海"}'::jsonb),
      ('wh-a', 'locations', 'FL-000002', '{"仓库名称":"苏州中心仓","所在地区":"苏州"}'::jsonb),
      ('wh-b', 'locations', 'FL-000003', '{"仓库名称":"广州配送站","所在地区":"广州"}'::jsonb);

    INSERT INTO public.own_entities (id, name) VALUES ('own-gh', '广荟食品有限公司');
    INSERT INTO public.customer_groups (id, name) VALUES ('rcg-a', '华东烘焙集团'), ('rcg-b', '华南餐饮集团');
    INSERT INTO public.folio_source_bindings (id, source_table, source_id, folio_record_id) VALUES
      ('b-cg-a', 'customer_groups', 'rcg-a', 'grp-a'),
      ('b-cg-b', 'customer_groups', 'rcg-b', 'grp-b'),
      ('b-p-a', 'parties', 'rp-a', 'cust-a'),
      ('b-p-b', 'parties', 'rp-b', 'cust-b');
    INSERT INTO public.parties (id, name, customer_group_id) VALUES
      ('rp-a', '华东烘焙中心有限公司', 'rcg-a'),
      ('rp-b', '华南餐饮连锁有限公司', 'rcg-b'),
      ('rp-sup', '恒天然贸易有限公司', NULL);

    INSERT INTO public.trade_deals (id, code, name, trade_type, customer_group_id, owner_auth_user_id, status) VALUES
      ('deal-a1', '20260401-HDHB-001', '华东冷链主业务', '内贸', 'rcg-a', 'u-admin', 'active'),
      ('deal-a-closed', '20260301-HDHB-000', '华东已归档旧业务', '内贸', 'rcg-a', 'u-admin', 'closed'),
      ('deal-b1', '20260401-HNCY-001', '华南主业务', '内贸', 'rcg-b', 'u-admin', 'active');
  `)

  const saleA = await createFolioContract(pool, {
    title: 'SA-001 华东黄油销售',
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
      products: [
        {
          productId: 'prod-butter',
          agreedQuantity: 4000, // 4000箱 * 25kg = 100吨
          agreedUnit: '箱',
          unitPrice: 1200,
          taxBasis: 'tax_inclusive',
          taxRate: 13,
        },
      ],
    },
  })

  const saleB = await createFolioContract(pool, {
    title: 'SB-001 华南黄油销售',
    contractKind: 'sale',
    documentNature: 'formal',
    ownEntityIds: ['own-gh'],
    counterpartyEntityIds: ['cust-b'],
    customerGroupId: 'grp-b',
    productIds: ['prod-butter'],
    terms: {
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      taxRate: 13,
      products: [
        {
          productId: 'prod-butter',
          agreedQuantity: 2000, // 50吨
          agreedUnit: '箱',
          unitPrice: 1250,
          taxBasis: 'tax_inclusive',
          taxRate: 13,
        },
      ],
    },
  })

  const purchaseShared = await createFolioContract(pool, {
    title: 'PO-001 恒天然公共采购',
    contractKind: 'purchase',
    documentNature: 'formal',
    ownEntityIds: ['own-gh'],
    counterpartyEntityIds: ['sup-1'],
    productIds: ['prod-butter'],
    terms: {
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      taxRate: 13,
      products: [
        {
          productId: 'prod-butter',
          agreedQuantity: 6000,
          agreedUnit: '箱',
          unitPrice: 1000,
        },
      ],
    },
  })

  await createFolioContractSupplyLink(pool, {
    purchaseContractId: purchaseShared.id,
    salesContractId: saleA.id,
    productId: 'prod-butter',
    createdByAuthUserId: 'u-admin',
  })

  await pool.query(
    `INSERT INTO public.legal_contracts
      (id, deal_id, direction, folio_contract_kind, document_nature, own_entity_id, party_id, contract_number, title, folio_contract_id, folio_code, currency, quantity, quantity_unit, status, owner_auth_user_id)
     VALUES
      ('lc-sa', 'deal-a1', 'sale', 'sale', 'formal', 'own-gh', 'rp-a', 'SA-001', 'SA-001 华东黄油销售', $1, $2, 'CNY', 4000, '箱', 'effective', 'u-admin'),
      ('lc-sb', 'deal-b1', 'sale', 'sale', 'formal', 'own-gh', 'rp-b', 'SB-001', 'SB-001 华南黄油销售', $3, $4, 'CNY', 2000, '箱', 'effective', 'u-admin'),
      ('lc-po', NULL, 'purchase', 'purchase', 'formal', 'own-gh', 'rp-sup', 'PO-001', 'PO-001 恒天然公共采购', $5, $6, 'CNY', 6000, '箱', 'effective', 'u-admin')`,
    [saleA.id, saleA.code, saleB.id, saleB.code, purchaseShared.id, purchaseShared.code],
  )

  const batchA = await createPactaOrderBatch(pool, {
    customerGroupId: 'grp-a',
    customerEntityId: 'cust-a',
    shipFromWarehouseId: 'wh-sh',
    shipFromWarehouseKind: 'xsy_port_warehouse',
    shipToLocationId: 'wh-a',
    orderDate: '2026-04-10',
    actorAuthUserId: 'u-admin',
    lines: [
      {
        productId: 'prod-butter',
        orderedBoxQty: 400, // 10吨
        allocations: [
          { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 400 },
          { contractDirection: 'purchase', folioContractId: purchaseShared.id, allocatedOrderedBoxQty: 400 },
        ],
      },
    ],
  })

  const batchB = await createPactaOrderBatch(pool, {
    customerGroupId: 'grp-b',
    customerEntityId: 'cust-b',
    shipFromWarehouseId: 'wh-sh',
    shipFromWarehouseKind: 'xsy_port_warehouse',
    shipToLocationId: 'wh-b',
    orderDate: '2026-04-10',
    actorAuthUserId: 'u-admin',
    lines: [
      {
        productId: 'prod-butter',
        orderedBoxQty: 400, // 10吨
        allocations: [
          { contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 400 },
        ],
      },
    ],
  })

  // 1. Sub-business lump-sum cost (deal-a1)
  // 2. Cross-group pooled freight allocated across batchA (grp-a) and batchB (grp-b)
  await pool.query(
    `INSERT INTO public.other_cost_items (id, code, deal_id, contract_id, cost_type, label, currency, allocation_scope, borne_by, gross_amount) VALUES
      ('cost-lump-a', 'BC-000101', 'deal-a1', NULL, 'warehousing', '华东冷库统包月租', 'CNY', 'deal_level', 'company', 12000.00),
      ('cost-pooled', 'BC-000102', NULL, NULL, 'freight', '华东华南跨集团拼车运费', 'CNY', 'order_allocated', 'company', 10000.00);

     INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount) VALUES
      ('ce-lump-a', 'cost-lump-a', 'actual', 12000.00),
      ('ce-pooled', 'cost-pooled', 'actual', 10000.00);

     INSERT INTO public.other_cost_order_allocations (id, cost_item_id, dispatch_batch_id, fulfillment_line_id, weight_ton, allocated_amount) VALUES
      ('alloc-a', 'cost-pooled', $1, $2, 10, 4500.00),
      ('alloc-b', 'cost-pooled', $3, $4, 10, 5500.00);`,
    [batchA.dispatchBatchId, batchA.lineIds[0], batchB.dispatchBatchId, batchB.lineIds[0]],
  )

  await pool.query(`
    INSERT INTO pacta.user_profiles (auth_user_id, username, display_name, role, customer_group_ids) VALUES
      ('u-admin', 'admin', '平台管理员', 'admin', '[]'::jsonb),
      ('u-empty', 'empty_user', '空授权调度员', 'dispatcher', '[]'::jsonb),
      ('u-grp-a', 'disp_a', '华东调度员', 'dispatcher', '["grp-a"]'::jsonb);
  `)

  const adminApp = createPactaApp(store, {
    authOverride: { authUserId: 'u-admin', username: 'admin', displayName: '平台管理员', isPlatformAdmin: true },
  })
  const emptyApp = createPactaApp(store, {
    authOverride: { authUserId: 'u-empty', username: 'empty_user', displayName: '空授权调度员', isPlatformAdmin: false },
  })
  const grpAApp = createPactaApp(store, {
    authOverride: { authUserId: 'u-grp-a', username: 'disp_a', displayName: '华东调度员', isPlatformAdmin: false },
  })

  return { adminApp, emptyApp, grpAApp, pool, saleA, saleB, purchaseShared, batchA, batchB }
}

describe('Pacta customer-business panorama routes & empty-scope security', () => {
  it('strictly returns empty results for non-admin user with empty customerGroupIds (zero IDOR fallback)', async () => {
    const { emptyApp, saleA } = await createPanoramaFixture()

    const customersRes = await request(emptyApp)
      .get('/api/customer-business/customers')
      .expect(200)
    expect(customersRes.body.customers).toEqual([])
    expect(customersRes.body.allSummary.saleContractCount).toBe(0)

    const contractsRes = await request(emptyApp)
      .get('/api/contracts')
      .expect(200)
    expect(contractsRes.body.contracts).toEqual([])

    const dealsRes = await request(emptyApp)
      .get('/api/deals')
      .expect(200)
    expect(dealsRes.body.deals).toEqual([])

    await request(emptyApp)
      .get('/api/customer-business/workspace')
      .query({ customerKey: 'group:grp-a' })
      .expect(404)

    await request(emptyApp)
      .get('/api/customer-business/costs')
      .query({ anchorType: 'contract', anchorId: saleA.id })
      .expect(404)
  })

  it('scopes single-group dispatcher, masks cross-group pooled cost gross total, and blocks cross-group IDOR', async () => {
    const { grpAApp, saleA, saleB } = await createPanoramaFixture()

    const customersRes = await request(grpAApp)
      .get('/api/customer-business/customers')
      .expect(200)
    expect(customersRes.body.customers.map((c: { key: string }) => c.key)).toEqual(['group:grp-a'])

    // Blocked from group B
    await request(grpAApp)
      .get('/api/customer-business/workspace')
      .query({ customerKey: 'group:grp-b' })
      .expect(404)

    await request(grpAApp)
      .get('/api/customer-business/orders')
      .query({ anchorType: 'contract', anchorId: saleB.id })
      .expect(404)

    // Sub-business costs for deal-a1 include lump-sum (12000) + masked pooled freight (scoped=4500, gross=null)
    const dealCostsRes = await request(grpAApp)
      .get('/api/customer-business/costs')
      .query({ anchorType: 'sub_business', anchorId: 'deal-a1', customerKey: 'group:grp-a' })
      .expect(200)

    expect(dealCostsRes.body.costs).toHaveLength(2)
    const lump = dealCostsRes.body.costs.find((c: { id: string }) => c.id === 'cost-lump-a')
    const pooled = dealCostsRes.body.costs.find((c: { id: string }) => c.id === 'cost-pooled')
    expect(lump.sourceScope).toBe('deal_bundle')
    expect(lump.effectiveAmount).toBe('12000.00')
    expect(lump.scopedAmount).toBe('12000.00')

    expect(pooled.sourceScope).toBe('order_allocated')
    expect(pooled.isScopeTruncated).toBe(true)
    expect(pooled.effectiveAmount).toBeNull()
    expect(pooled.scopedAmount).toBe('4500.00')
    expect(dealCostsRes.body.summaryByBorneAndCurrency).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '16500.00', itemCount: 2 },
    ])

    // Contract-level costs do not guess lump-sum allocation; they expose dealBundleCostCount hint instead
    const contractCostsRes = await request(grpAApp)
      .get('/api/customer-business/costs')
      .query({ anchorType: 'contract', anchorId: saleA.id, customerKey: 'group:grp-a' })
      .expect(200)
    expect(contractCostsRes.body.costs.map((c: { id: string }) => c.id)).toEqual(['cost-pooled'])
    expect(contractCostsRes.body.dealBundleCostCount).toBe(1)
  })

  it('enforces source/target authorization, archived lock, and readonly preview block on deal assignment writes', async () => {
    const { adminApp, grpAApp, saleA, saleB } = await createPanoramaFixture()

    // Readonly preview cookie must reject writes
    await request(adminApp)
      .post('/api/deals/assign-contract')
      .set('Cookie', 'passauth_readonly_preview=pv-1')
      .send({ contractId: saleA.id, dealId: null })
      .expect(403)

    // Moving contract into archived deal is rejected with 409
    await request(grpAApp)
      .post('/api/deals/assign-contract')
      .send({ contractId: saleA.id, dealId: 'deal-a-closed' })
      .expect(409)

    // Dispatcher A cannot touch contract B from group B
    await request(grpAApp)
      .post('/api/deals/assign-contract')
      .send({ contractId: saleB.id, dealId: 'deal-a1' })
      .expect(403)

    // Dispatcher A can unassign & re-assign own contract A within active group A
    await request(grpAApp)
      .post('/api/deals/assign-contract')
      .send({ contractId: saleA.id, dealId: null })
      .expect(200)
  })

  it('blocks Group B sale contract IDOR at HTTP boundary even when mixed into Group A deal', async () => {
    const { pool, grpAApp, saleB } = await createPanoramaFixture()
    await pool.query(`UPDATE public.legal_contracts SET deal_id = 'deal-a1' WHERE folio_contract_id = $1`, [saleB.id])

    const dirRes = await request(grpAApp).get('/api/customer-business/customers').expect(200)
    expect(dirRes.body.customers.map((c: { key: string }) => c.key)).toEqual(['group:grp-a'])

    const wsRes = await request(grpAApp)
      .get('/api/customer-business/workspace')
      .query({ customerKey: 'group:grp-a' })
      .expect(200)
    expect(wsRes.body.salesContracts.some((c: { folioContractId: string }) => c.folioContractId === saleB.id)).toBe(false)

    await request(grpAApp)
      .get('/api/customer-business/orders')
      .query({ anchorType: 'contract', anchorId: saleB.id })
      .expect(404)
  })

  it('serves GET /api/customer-business/lineage with strict scope isolation and zero finance margin exposure', async () => {
    const { adminApp, grpAApp, emptyApp, saleA, saleB } = await createPanoramaFixture()

    await request(emptyApp)
      .get('/api/customer-business/lineage')
      .query({ anchorKind: 'contract', anchorId: saleA.id })
      .expect(404)

    await request(grpAApp)
      .get('/api/customer-business/lineage')
      .query({ anchorKind: 'contract', anchorId: saleB.id })
      .expect(404)

    // Cross-group customerKey IDOR: visible saleA paired with unauthorized group:grp-b MUST 404
    await request(grpAApp)
      .get('/api/customer-business/lineage')
      .query({ anchorKind: 'contract', anchorId: saleA.id, customerKey: 'group:grp-b' })
      .expect(404)
    await request(grpAApp)
      .get('/api/customer-business/orders')
      .query({ anchorType: 'contract', anchorId: saleA.id, customerKey: 'group:grp-b' })
      .expect(404)
    await request(grpAApp)
      .get('/api/customer-business/costs')
      .query({ anchorType: 'contract', anchorId: saleA.id, customerKey: 'group:grp-b' })
      .expect(404)

    const res = await request(adminApp)
      .get('/api/customer-business/lineage')
      .query({ anchorKind: 'contract', anchorId: saleA.id, customerKey: 'group:grp-a' })
      .expect(200)

    expect(res.body.anchor.folioContractId).toBe(saleA.id)
    expect(res.body.downstreamSales.some((s: { folioContractId: string }) => s.folioContractId === saleA.id)).toBe(true)
    expect(res.body.attribution.customerKey).toBe('group:grp-a')
    // Pacta boundary: never expose net profit / gross margin / cash flow keys
    const bodyText = JSON.stringify(res.body)
    expect(bodyText).not.toMatch(/grossProfit|netMargin|maxCashOccupied|verifiedProfit/i)
  })

  it('serves GET /api/customer-business/lineage-options and batch-anchored lineage with strict Pacta scope isolation', async () => {
    const { adminApp, grpAApp, emptyApp, saleA, saleB, purchaseShared, batchA, batchB } = await createPanoramaFixture()

    // Empty-scope user gets empty options and 404 on batch lineage
    const emptyOpts = await request(emptyApp).get('/api/customer-business/lineage-options').expect(200)
    expect(emptyOpts.body).toEqual({
      customers: [],
      deals: [],
      contracts: [],
      batches: [],
      defaultAnchor: null,
    })
    await request(emptyApp)
      .get('/api/customer-business/lineage')
      .query({ anchorKind: 'batch', anchorId: batchA.dispatchBatchId })
      .expect(404)

    // Group A user sees only Group A in options and can trace batchA, but gets 404 for batchB
    const grpAOpts = await request(grpAApp).get('/api/customer-business/lineage-options').expect(200)
    expect(grpAOpts.body.customers.map((c: { key: string }) => c.key)).toEqual(['group:grp-a'])
    expect(grpAOpts.body.batches.map((b: { batchId: string }) => b.batchId)).toContain(batchA.dispatchBatchId)
    expect(grpAOpts.body.batches.map((b: { batchId: string }) => b.batchId)).not.toContain(batchB.dispatchBatchId)
    expect(grpAOpts.body.defaultAnchor).not.toBeNull()

    const grpABatchRes = await request(grpAApp)
      .get('/api/customer-business/lineage')
      .query({ anchorKind: 'order', anchorId: batchA.dispatchBatchId })
      .expect(200)
    expect(grpABatchRes.body.anchor.anchorKind).toBe('batch')
    expect(grpABatchRes.body.fulfillmentHub.batches[0]?.isAnchor).toBe(true)
    expect(grpABatchRes.body.upstreamPurchases.map((u: { folioContractId: string }) => u.folioContractId)).toEqual([purchaseShared.id])
    expect(grpABatchRes.body.downstreamSales.map((s: { folioContractId: string }) => s.folioContractId)).toEqual([saleA.id])

    await request(grpAApp)
      .get('/api/customer-business/lineage')
      .query({ anchorKind: 'batch', anchorId: batchB.dispatchBatchId })
      .expect(404)

    // Admin sees both batches and can filter options by contractId
    const adminFiltered = await request(adminApp)
      .get('/api/customer-business/lineage-options')
      .query({ customerKey: 'group:grp-b', contractId: saleB.id })
      .expect(200)
    expect(adminFiltered.body.batches.map((b: { batchId: string }) => b.batchId)).toEqual([batchB.dispatchBatchId])

    // [Item #22] Customer-level anchor HTTP route: authorized group returns 200 with shipToWarehouseName, unauthorized returns 404
    const grpACustRes = await request(grpAApp)
      .get('/api/customer-business/lineage')
      .query({ anchorKind: 'customer', anchorId: 'group:grp-a' })
      .expect(200)
    expect(grpACustRes.body.anchor.anchorKind).toBe('customer')
    expect(grpACustRes.body.anchor.anchorId).toBe('group:grp-a')
    expect(grpACustRes.body.fulfillmentHub.batches[0]?.shipToWarehouseName).toBeTruthy()
    expect(grpACustRes.body.attribution.subBusinesses.map((s: { subBusinessId: string }) => s.subBusinessId)).toEqual(['deal-a1'])

    await request(grpAApp)
      .get('/api/customer-business/lineage')
      .query({ anchorKind: 'customer', anchorId: 'group:grp-b' })
      .expect(404)

    // [Plan A] All-customers overview via __all_customers__ / __all__:
    // - Admin gets 200 with both groups and defaultAnchor = ALL_CUSTOMERS_KEY
    const adminAllOpts = await request(adminApp).get('/api/customer-business/lineage-options').expect(200)
    expect(adminAllOpts.body.defaultAnchor).toEqual({
      anchorKind: 'customer',
      anchorId: '__all__',
      label: '全部客户',
      customerKey: '__all__',
    })
    const adminAllRes = await request(adminApp)
      .get('/api/customer-business/lineage')
      .query({ anchorKind: 'customer', anchorId: '__all_customers__', status: 'active' })
      .expect(200)
    expect(adminAllRes.body.anchor.anchorKind).toBe('customer')
    expect(adminAllRes.body.anchor.anchorId).toBe('__all__')
    expect(adminAllRes.body.downstreamSales.map((s: { folioContractId: string }) => s.folioContractId).sort()).toEqual(
      [saleA.id, saleB.id].sort(),
    )

    // - Restricted Group A actor gets 200 strictly scoped to Group A (zero Group B leak)
    const grpAAllRes = await request(grpAApp)
      .get('/api/customer-business/lineage')
      .query({ anchorKind: 'customer', anchorId: '__all_customers__', status: 'active' })
      .expect(200)
    expect(grpAAllRes.body.downstreamSales.map((s: { folioContractId: string }) => s.folioContractId)).toEqual([saleA.id])
    expect(JSON.stringify(grpAAllRes.body)).not.toContain(saleB.code)

    // - Empty-scope actor gets 404 (fail-closed)
    await request(emptyApp)
      .get('/api/customer-business/lineage')
      .query({ anchorKind: 'customer', anchorId: '__all_customers__' })
      .expect(404)
  })
})
