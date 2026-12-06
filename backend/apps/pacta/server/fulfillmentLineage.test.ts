import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createFolioContract, createFolioContractSupplyLink } from '@trada/core-db/folio-master'
import { createPactaOrderBatch } from '@trada/core-db/pacta-fulfillment'
import type { Pool } from 'pg'
import { createPactaApp } from './createApp.js'
import { PactaStore } from './pactaStore.js'

const SENSITIVE_KEY_RE =
  /^(?:unitPrice|unitPriceFen|totalAmount|totalAmountFen|taxAmount|taxAmountFen|grossProfit|netProfit|margin|marginRate|costAmount|costFen|unitCost|priceFen|taxRate|exchangeRate|settlementAmount|receivableAmount|payableAmount|invoiceAmount|amountFen|currency|grossAmount|lineTotalAmount)$/i

function findSensitiveKeys(value: unknown, path = '$', hits: string[] = []): string[] {
  if (Array.isArray(value)) {
    value.forEach((item, idx) => findSensitiveKeys(item, `${path}[${idx}]`, hits))
    return hits
  }
  if (value && typeof value === 'object') {
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(key)) hits.push(`${path}.${key}`)
      findSensitiveKeys(val, `${path}.${key}`, hits)
    }
  }
  return hits
}

async function createLineageFixture() {
  const db = newDb()
  const { Pool: MemPool } = db.adapters.createPg()
  const pool = new MemPool() as unknown as Pool
  const store = new PactaStore(pool)
  await store.init()

  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.own_entities (id text PRIMARY KEY, name text NOT NULL, status text DEFAULT 'active');
    CREATE TABLE IF NOT EXISTS public.parties (id text PRIMARY KEY, name text NOT NULL, status text DEFAULT 'active');
    CREATE TABLE IF NOT EXISTS public.customer_groups (id text PRIMARY KEY, name text NOT NULL, folio_group_id text);
    CREATE TABLE IF NOT EXISTS public.trade_deals (id text PRIMARY KEY, code text NOT NULL, name text, customer_group_id text, status text DEFAULT 'active');
    CREATE TABLE IF NOT EXISTS public.legal_contracts (
      id text PRIMARY KEY,
      direction text,
      contract_number text,
      title text,
      folio_contract_id text,
      deal_id text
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
      legacy_vehicle_group_id text,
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
    INSERT INTO folio.records (id, kind, code, fields) VALUES
      ('grp-a', 'groups', 'FG-000001', '{"集团名称":"华东烘焙集团","往来角色":["客户"]}'::jsonb),
      ('grp-b', 'groups', 'FG-000002', '{"集团名称":"华南餐饮集团","往来角色":["客户"]}'::jsonb),
      ('own-gh', 'entities', 'FE-000001', '{"全名":"广荟食品有限公司","简称":"广荟食品","主体用途":["我方主体"]}'::jsonb),
      ('sup-1', 'entities', 'FE-000012', '{"全名":"恒天然贸易有限公司","简称":"恒天然","主体用途":["往来主体"],"往来角色":["供应商"],"供应商细分":["货品"]}'::jsonb),
      ('cust-a', 'entities', 'FE-000021', '{"全名":"华东烘焙中心有限公司","简称":"华东烘焙","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-a"]}'::jsonb),
      ('cust-b', 'entities', 'FE-000022', '{"全名":"华南餐饮连锁有限公司","简称":"华南餐饮","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-b"]}'::jsonb),
      ('prod-butter', 'products', 'FP-000001', '{"产品名称":"安佳黄油","产品全名":"安佳无盐黄油 25kg/箱","规格名称":"25 kg/箱","包装单位":"箱","每包装净含量":25,"计量单位":"kg","每包装净重":25,"净重单位":"kg"}'::jsonb),
      ('wh-sh', 'locations', 'FL-000001', '{"仓库名称":"上海洋山冷库","所在地区":"上海"}'::jsonb),
      ('wh-a', 'locations', 'FL-000002', '{"仓库名称":"苏州中心仓","所在地区":"苏州"}'::jsonb),
      ('wh-b', 'locations', 'FL-000003', '{"仓库名称":"广州配送站","所在地区":"广州"}'::jsonb)
  `)

  // Shared purchase framework + formal purchase contract (unscoped customerGroupId = null)
  const purchaseFramework = await createFolioContract(pool, {
    title: '恒天然年度采购框架协议',
    contractKind: 'purchase',
    documentNature: 'framework',
    ownEntityIds: ['own-gh'],
    counterpartyEntityIds: ['sup-1'],
    productIds: ['prod-butter'],
    productQuotas: [{ productId: 'prod-butter', agreedQuantity: 4000, agreedUnit: '箱', unitPrice: 412.5 }],
    currency: 'USD',
    totalAmount: 1650000,
    actorAuthUserId: 'admin-1',
  })

  const purchaseFormal = await createFolioContract(pool, {
    title: '恒天然第一批采购执行合同',
    contractKind: 'purchase',
    documentNature: 'formal',
    parentContractId: purchaseFramework.id,
    ownEntityIds: ['own-gh'],
    counterpartyEntityIds: ['sup-1'],
    productIds: ['prod-butter'],
    productQuotas: [{ productId: 'prod-butter', agreedQuantity: 2000, agreedUnit: '箱', unitPrice: 410.0 }],
    currency: 'USD',
    totalAmount: 820000,
    actorAuthUserId: 'admin-1',
  })

  const saleA = await createFolioContract(pool, {
    title: '华东烘焙销售合同 XS-A',
    contractKind: 'sale',
    documentNature: 'formal',
    ownEntityIds: ['own-gh'],
    counterpartyEntityIds: ['cust-a'],
    customerGroupId: 'grp-a',
    productIds: ['prod-butter'],
    productQuotas: [{ productId: 'prod-butter', agreedQuantity: 1000, agreedUnit: '箱', unitPrice: 1234.56 }],
    currency: 'CNY',
    totalAmount: 1234560,
    actorAuthUserId: 'admin-1',
  })

  const saleB = await createFolioContract(pool, {
    title: '华南餐饮隐秘销售合同 XS-B',
    contractKind: 'sale',
    documentNature: 'formal',
    ownEntityIds: ['own-gh'],
    counterpartyEntityIds: ['cust-b'],
    customerGroupId: 'grp-b',
    productIds: ['prod-butter'],
    productQuotas: [{ productId: 'prod-butter', agreedQuantity: 800, agreedUnit: '箱', unitPrice: 1299.99 }],
    currency: 'CNY',
    totalAmount: 1039992,
    actorAuthUserId: 'admin-1',
  })

  await createFolioContractSupplyLink(pool, {
    purchaseContractId: purchaseFormal.id,
    salesContractId: saleA.id,
    productId: 'prod-butter',
    deliveryMode: 'direct_ship',
    costSourceMode: 'contract_tier',
    plannedQuantity: 1000,
    actorAuthUserId: 'admin-1',
  })
  await createFolioContractSupplyLink(pool, {
    purchaseContractId: purchaseFormal.id,
    salesContractId: saleB.id,
    productId: 'prod-butter',
    deliveryMode: 'direct_ship',
    costSourceMode: 'contract_tier',
    plannedQuantity: 800,
    actorAuthUserId: 'admin-1',
  })

  const batchA = await createPactaOrderBatch(pool, {
    customerGroupId: 'grp-a',
    customerEntityId: 'cust-a',
    shipFromWarehouseId: 'wh-sh',
    shipFromWarehouseKind: 'xsy_port_warehouse',
    shipToLocationId: 'wh-a',
    orderDate: '2026-06-10',
    actorAuthUserId: 'sales-a',
    lines: [
      {
        productId: 'prod-butter',
        orderedBoxQty: 400,
        allocations: [
          { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 400 },
          { contractDirection: 'purchase', folioContractId: purchaseFormal.id, allocatedOrderedBoxQty: 400 },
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
    orderDate: '2026-06-11',
    actorAuthUserId: 'sales-b',
    lines: [
      {
        productId: 'prod-butter',
        orderedBoxQty: 200,
        allocations: [
          { contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 200 },
          { contractDirection: 'purchase', folioContractId: purchaseFormal.id, allocatedOrderedBoxQty: 200 },
        ],
      },
    ],
  })

  // Seed zero-amount finance micro-status projection for batchA line
  await pool.query(
    `INSERT INTO pacta.order_finance_status_projections (
       target_kind, target_id, direction, reconciliation_status, invoice_status, settlement_status, is_locked
     ) VALUES ('fulfillment_line', $1, 'receivable', 'reconciled', 'partially_invoiced', 'partially_settled', true)`,
    [batchA.lineIds[0]],
  )

  // Seed cross-group pooled business cost BC-000051 with sentinel amounts 987654.32 & 592592.59
  await pool.query(
    `INSERT INTO public.other_cost_items (id, code, cost_type, label, currency, allocation_scope, allocation_basis, borne_by, gross_amount)
     VALUES ('cost-pool-1', 'BC-000051', 'freight', '冷链拼车跨集团运费', 'CNY', 'order_allocated', 'auto_tonnage', 'company', 987654.32)`,
  )
  await pool.query(
    `INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount)
     VALUES ('ce-1', 'cost-pool-1', 'estimate', 8000.00),
            ('ce-2', 'cost-pool-1', 'actual', 987654.32),
            ('ce-3', 'cost-pool-1', 'offset', 8000.00)`,
  )
  await pool.query(
    `INSERT INTO public.other_cost_order_allocations (id, cost_item_id, dispatch_batch_id, fulfillment_line_id, weight_ton, weight_source, allocated_amount)
     VALUES ('oca-a', 'cost-pool-1', $1, $2, 10.0000, 'ordered', 592592.59),
            ('oca-b', 'cost-pool-1', $3, $4, 5.0000, 'ordered', 395061.73)`,
    [batchA.dispatchBatchId, batchA.lineIds[0], batchB.dispatchBatchId, batchB.lineIds[0]],
  )

  // Seed invoice submissions for P0-1 submitter-only isolation
  await pool.query(
    `INSERT INTO folio.files (id, owner_auth_user_id, file_name, mime_type, byte_size, storage_key, sha256)
     VALUES ('file-inv-a', 'sales-a', 'secret-invoice-a.pdf', 'application/pdf', 1024, 'key-a', 'sha-a'),
            ('file-inv-b', 'sales-a-peer', 'secret-invoice-b.pdf', 'application/pdf', 1024, 'key-b', 'sha-b')`,
  )
  await pool.query(
    `INSERT INTO pacta.invoice_submissions (
       id, code, submission_kind, folio_file_id, file_sha256, customer_group_id, status,
       preview_recognition, submitted_by_auth_user_id, submitted_by_display_name
     ) VALUES
       ('sub-real-a', 'PI-000019', 'sale_invoice', 'file-inv-a', 'sha-a', 'grp-a', 'posted',
        '{"invoiceNumber":{"value":"INV-99887766","sourceText":null,"confidence":"high"},"issueDate":{"value":"2026-06-15","sourceText":null,"confidence":"high"}}'::jsonb,
        'sales-a', '华东业务员'),
       ('sub-real-peer', 'PI-000020', 'sale_invoice', 'file-inv-b', 'sha-a2', 'grp-a', 'pending_verification',
        '{"invoiceNumber":{"value":"INV-77665544","sourceText":null,"confidence":"high"},"issueDate":{"value":"2026-06-16","sourceText":null,"confidence":"high"}}'::jsonb,
        'sales-a-peer', '同组同事')`,
  )
  await pool.query(
    `INSERT INTO pacta.invoice_submission_links (id, submission_id, link_kind, target_id)
     VALUES ('isl-1', 'sub-real-a', 'dispatch_batch', $1),
            ('isl-2', 'sub-real-peer', 'dispatch_batch', $1)`,
    [batchA.dispatchBatchId],
  )

  const adminApp = createPactaApp(store, {
    authOverride: {
      authUserId: 'admin-1',
      username: 'admin',
      displayName: '系统管理员',
      isPlatformAdmin: true,
      role: 'admin',
      subordinateAuthUserIds: ['sales-a', 'sales-a-peer', 'sales-b'],
    },
  })

  await request(adminApp)
    .put('/api/admin/users/sales-a')
    .send({ username: 'sales_a', displayName: '华东业务员', role: 'dispatcher', customerGroupIds: ['grp-a'] })
    .expect(200)
  await request(adminApp)
    .put('/api/admin/users/sales-a-peer')
    .send({ username: 'sales_a_peer', displayName: '同组同事', role: 'dispatcher', customerGroupIds: ['grp-a'] })
    .expect(200)
  // Pure fulfillment user: only pacta.fulfillment.read, denied contracts/costs write
  await request(adminApp)
    .put('/api/admin/users/fulfill-only-a')
    .send({ username: 'fulfill_a', displayName: '纯履约跟单', role: 'dispatcher', customerGroupIds: ['grp-a'] })
    .expect(200)
  await pool.query(
    `UPDATE pacta.user_profiles SET permission_overrides_json = $2::jsonb WHERE auth_user_id = $1`,
    ['fulfill-only-a', JSON.stringify({ allow: [], deny: ['pacta.contracts.read', 'pacta.contracts.write', 'pacta.fulfillment.write'] })],
  )

  const salesAApp = createPactaApp(store, {
    authOverride: { authUserId: 'sales-a', username: 'sales_a', displayName: '华东业务员', isPlatformAdmin: false },
  })
  const peerAApp = createPactaApp(store, {
    authOverride: { authUserId: 'sales-a-peer', username: 'sales_a_peer', displayName: '同组同事', isPlatformAdmin: false },
  })
  const pureFulfillmentAApp = createPactaApp(store, {
    authOverride: { authUserId: 'fulfill-only-a', username: 'fulfill_a', displayName: '纯履约跟单', isPlatformAdmin: false },
  })

  return {
    pool,
    store,
    adminApp,
    salesAApp,
    peerAApp,
    pureFulfillmentAApp,
    purchaseFramework,
    purchaseFormal,
    saleA,
    saleB,
    batchA,
    batchB,
  }
}

describe('GET /api/fulfillment-lineage security, isolation, and bounded folding', () => {
  it('enforces P0-1 submitter-only invoice isolation (even admins & peers cannot see others PI code, invoiceNumber, or fileName)', async () => {
    const { adminApp, salesAApp, peerAApp, batchA } = await createLineageFixture()

    // 1. Submitter sales-a sees own PI-000019 details, while peer's PI-000020 is strictly redacted!
    const ownRes = await request(salesAApp)
      .get(`/api/fulfillment-lineage?rootKind=dispatch_batch&rootId=${batchA.dispatchBatchId}`)
      .expect(200)
    const ownSubs = ownRes.body.lineage.invoiceSubmissions as Array<Record<string, unknown>>
    expect(ownSubs).toHaveLength(2)

    const mine = ownSubs.find((s) => s.isOwnSubmission === true)
    const redactedPeer = ownSubs.find((s) => s.isOwnSubmission === false)
    expect(mine).toMatchObject({
      id: 'sub-real-a',
      isOwnSubmission: true,
      isRedacted: false,
      code: 'PI-000019',
      invoiceNumber: 'INV-99887766',
      fileName: 'secret-invoice-a.pdf',
      status: 'posted',
    })
    expect(redactedPeer).toMatchObject({
      isOwnSubmission: false,
      isRedacted: true,
      code: null,
      invoiceNumber: null,
      fileName: null,
      status: 'pending_verification',
    })
    expect(JSON.stringify(ownRes.body)).not.toContain('PI-000020')
    expect(JSON.stringify(ownRes.body)).not.toContain('INV-77665544')
    expect(JSON.stringify(ownRes.body)).not.toContain('sub-real-peer')

    // 2. Even platform admin (with subordinateAuthUserIds containing sales-a) CANNOT view PI-000019 or PI-000020!
    const adminRes = await request(adminApp)
      .get(`/api/fulfillment-lineage?rootKind=dispatch_batch&rootId=${batchA.dispatchBatchId}`)
      .expect(200)
    const adminSerialized = JSON.stringify(adminRes.body)
    expect(adminSerialized).not.toContain('PI-000019')
    expect(adminSerialized).not.toContain('PI-000020')
    expect(adminSerialized).not.toContain('INV-99887766')
    expect(adminSerialized).not.toContain('secret-invoice-a.pdf')
    expect(adminSerialized).not.toContain('sub-real-a')
    expect(adminSerialized).not.toContain('sub-real-peer')

    // 3. Same-group peer sales-a-peer sees own PI-000020, NOT sales-a's PI-000019
    const peerRes = await request(peerAApp)
      .get(`/api/fulfillment-lineage?rootKind=dispatch_batch&rootId=${batchA.dispatchBatchId}`)
      .expect(200)
    expect(JSON.stringify(peerRes.body)).not.toContain('PI-000019')
    expect(JSON.stringify(peerRes.body)).not.toContain('INV-99887766')
    expect(JSON.stringify(peerRes.body)).toContain('PI-000020')
  })

  it('strips ALL cost amounts, contract prices, and currency keys for pure fulfillment actors', async () => {
    const { pureFulfillmentAApp, saleA, batchA } = await createLineageFixture()

    for (const url of [
      `/api/fulfillment-lineage?rootKind=folio_contract&rootId=${saleA.id}`,
      `/api/fulfillment-lineage?rootKind=dispatch_batch&rootId=${batchA.dispatchBatchId}`,
      '/api/fulfillment-lineage?rootKind=other_cost_item&rootId=cost-pool-1',
    ]) {
      const res = await request(pureFulfillmentAApp).get(url).expect(200)
      expect(findSensitiveKeys(res.body), `sensitive finance keys leaked on ${url}`).toEqual([])
      const raw = JSON.stringify(res.body)
      for (const sentinel of ['987654', '592592', '395061', '1234.56', '1234560', '820000', 'CNY', 'USD']) {
        expect(raw, `sentinel "${sentinel}" leaked on ${url}`).not.toContain(sentinel)
      }
      expect(res.body.lineage.expenses).toHaveLength(1)
      expect(res.body.lineage.expenses[0]).toMatchObject({
        id: 'cost-pool-1',
        code: 'BC-000051',
        status: 'reconciled',
        borneBy: 'company',
      })
    }
  })

  it('prunes unauthorized customer-group branches on shared purchase contracts & pooled expenses, and returns 403 on direct IDOR', async () => {
    const { salesAApp, purchaseFormal, purchaseFramework, saleB, batchB } = await createLineageFixture()

    // Direct IDOR on grp-b contract or batch MUST fail with 403
    await request(salesAApp)
      .get(`/api/fulfillment-lineage?rootKind=folio_contract&rootId=${saleB.id}`)
      .expect(403)
    await request(salesAApp)
      .get(`/api/fulfillment-lineage?rootKind=dispatch_batch&rootId=${batchB.dispatchBatchId}`)
      .expect(403)

    // Starting from shared purchase contract -> MUST keep grp-a branch, prune grp-b branch completely!
    const sharedRes = await request(salesAApp)
      .get(`/api/fulfillment-lineage?rootKind=folio_contract&rootId=${purchaseFormal.id}`)
      .expect(200)
    const lineage = sharedRes.body.lineage
    expect(lineage.hasPrunedBranches).toBe(true)
    const contractIds = lineage.contracts.map((c: { id: string }) => c.id)
    expect(contractIds).toContain(purchaseFramework.id)
    expect(contractIds).toContain(purchaseFormal.id)
    expect(contractIds).not.toContain(saleB.id)

    const raw = JSON.stringify(sharedRes.body)
    expect(raw).not.toContain(saleB.id)
    expect(raw).not.toContain(batchB.dispatchBatchId)
    expect(raw).not.toContain('华南餐饮')
    expect(raw).not.toContain('XS-B')

    // Cross-group pooled expense truncates grp-b allocation & hides sharePercent to prevent tonnage side-channel
    const exp = lineage.expenses[0]
    expect(exp.isScopeTruncated).toBe(true)
    expect(exp.allocations).toHaveLength(1)
    expect(exp.allocations[0].sharePercent).toBeNull()
  })

  it('folds large batch lists after 5 rows with summary card, supports paginated expansion, and pins root batch first', async () => {
    const { pool, salesAApp, saleA, purchaseFormal } = await createLineageFixture()

    const extraBatchIds: string[] = []
    for (let i = 1; i <= 7; i++) {
      const b = await createPactaOrderBatch(pool, {
        customerGroupId: 'grp-a',
        customerEntityId: 'cust-a',
        shipFromWarehouseId: 'wh-sh',
        shipFromWarehouseKind: 'xsy_port_warehouse',
        shipToLocationId: 'wh-a',
        orderDate: `2026-06-${String(12 + i).padStart(2, '0')}`,
        actorAuthUserId: 'sales-a',
        lines: [
          {
            productId: 'prod-butter',
            orderedBoxQty: 10 + i,
            allocations: [
              { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 10 + i },
              { contractDirection: 'purchase', folioContractId: purchaseFormal.id, allocatedOrderedBoxQty: 10 + i },
            ],
          },
        ],
      })
      extraBatchIds.push(b.dispatchBatchId)
    }

    // Total batches for grp-a on saleA = 1 (batchA, 2026-06-10) + 7 (2026-06-13..19) = 8
    const defaultRes = await request(salesAApp)
      .get(`/api/fulfillment-lineage?rootKind=folio_contract&rootId=${saleA.id}`)
      .expect(200)
    const defaultLineage = defaultRes.body.lineage
    expect(defaultLineage.batches).toHaveLength(5)
    expect(defaultLineage.batchCollapsedSummary).toMatchObject({
      totalCount: 8,
      visibleCount: 5,
      remainingCount: 3,
      nextOffset: 5,
      lockedCount: 1,
    })

    // Expand remaining batches
    const expandRes = await request(salesAApp)
      .get(`/api/fulfillment-lineage?rootKind=folio_contract&rootId=${saleA.id}&batchLimit=20`)
      .expect(200)
    expect(expandRes.body.lineage.batches).toHaveLength(8)
    expect(expandRes.body.lineage.batchCollapsedSummary).toBeNull()

    // Oldest batch (extraBatchIds[0] or batchA) requested as root -> pinned as batches[0]!
    const oldestBatchId = extraBatchIds[0]!
    const pinnedRes = await request(salesAApp)
      .get(`/api/fulfillment-lineage?rootKind=dispatch_batch&rootId=${oldestBatchId}`)
      .expect(200)
    expect(pinnedRes.body.lineage.batches).toHaveLength(5)
    expect(pinnedRes.body.lineage.batches[0].id).toBe(oldestBatchId)
    expect(pinnedRes.body.lineage.batches[0].isRoot).toBe(true)
  })

  it('rejects actors without read permissions with 403', async () => {
    const { pool, store, adminApp, saleA } = await createLineageFixture()
    await request(adminApp)
      .put('/api/admin/users/no-read')
      .send({ username: 'noread', displayName: '无读权限', role: 'dispatcher', customerGroupIds: ['grp-a'] })
      .expect(200)
    await pool.query(
      `UPDATE pacta.user_profiles SET permission_overrides_json = $2::jsonb WHERE auth_user_id = $1`,
      ['no-read', JSON.stringify({ allow: [], deny: ['pacta.fulfillment.read', 'pacta.contracts.read'] })],
    )
    const noReadApp = createPactaApp(store, {
      authOverride: { authUserId: 'no-read', username: 'noread', displayName: '无读权限', isPlatformAdmin: false },
    })
    await request(noReadApp)
      .get(`/api/fulfillment-lineage?rootKind=folio_contract&rootId=${saleA.id}`)
      .expect(403)
  })
})
