import { DataType, newDb } from 'pg-mem'
import type { Pool } from 'pg'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createFolioContract, ensureUnifiedBusinessCostSchema } from '@trada/core-db/folio-master'
import { createPactaOrderBatch } from '@trada/core-db/pacta-fulfillment'
import { createPactaApp } from './createApp.js'
import { PactaStore } from './pactaStore.js'

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0s0AAAAASUVORK5CYII='

async function createPactaUnifiedCostFixture() {
  const db = newDb()
  db.public.registerFunction({
    name: 'pg_advisory_xact_lock',
    args: [DataType.integer, DataType.integer],
    returns: DataType.void,
    implementation: () => undefined,
  })
  const { Pool: MemPool } = db.adapters.createPg()
  const pool = new MemPool() as unknown as Pool
  const store = new PactaStore(pool)
  await store.init()

  // Seed shared Richer public tables required by unified business costs
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.own_entities (
      id text PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'active'
    );
    CREATE TABLE IF NOT EXISTS public.parties (
      id text PRIMARY KEY, name text NOT NULL, customer_group_id text, status text NOT NULL DEFAULT 'active'
    );
    CREATE TABLE IF NOT EXISTS public.customer_groups (
      id text PRIMARY KEY, name text NOT NULL, folio_group_id text
    );
    CREATE TABLE IF NOT EXISTS public.trade_deals (
      id text PRIMARY KEY, code text NOT NULL, name text, trade_type text, customer_group_id text,
      owner_auth_user_id text NOT NULL DEFAULT 'admin-1', status text NOT NULL DEFAULT 'active',
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.legal_contracts (
      id text PRIMARY KEY, direction text NOT NULL DEFAULT 'sale', folio_contract_kind text,
      contract_number text NOT NULL, title text, document_nature text, contract_structure text,
      currency text NOT NULL DEFAULT 'CNY', signed_date date, effective_date date, expiry_date date,
      status text NOT NULL DEFAULT 'effective', current_revision integer NOT NULL DEFAULT 1,
      owner_auth_user_id text NOT NULL DEFAULT 'admin-1', folio_contract_id text, folio_code text,
      deal_id text, party_id text, own_entity_id text, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.executions (
      id text PRIMARY KEY, deal_id text, purchase_contract_id text, sale_contract_id text,
      pacta_fulfillment_line_id text, execution_date date NOT NULL DEFAULT '2026-07-01',
      quantity numeric(18,3) NOT NULL DEFAULT '10.000', deleted_at timestamptz
    );
    CREATE TABLE IF NOT EXISTS public.other_cost_items (
      id text PRIMARY KEY, deal_id text, contract_id text, contract_link_id text,
      cost_type text NOT NULL, label text NOT NULL, currency text NOT NULL DEFAULT 'CNY',
      period_start date, period_end date, expected_payment_date date, notes text NOT NULL DEFAULT '',
      created_by_auth_user_id text NOT NULL DEFAULT 'admin-1',
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.other_cost_entries (
      id text PRIMARY KEY, cost_item_id text NOT NULL REFERENCES public.other_cost_items(id),
      entry_type text NOT NULL, amount numeric(18,2) NOT NULL, occurred_on date NOT NULL,
      evidence_document_id text, notes text NOT NULL DEFAULT '',
      created_by_auth_user_id text NOT NULL DEFAULT 'admin-1', idempotency_key text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.ar_ap_statements (
      id text PRIMARY KEY, code text NOT NULL, direction text NOT NULL, own_entity_id text NOT NULL,
      party_id text NOT NULL, currency text NOT NULL, period_start date NOT NULL, period_end date NOT NULL,
      status text NOT NULL DEFAULT 'draft'
    );
    CREATE TABLE IF NOT EXISTS public.ar_ap_statement_lines (
      id text PRIMARY KEY, statement_id text NOT NULL REFERENCES public.ar_ap_statements(id),
      revision_number integer NOT NULL DEFAULT 0, is_active_head boolean NOT NULL DEFAULT true,
      source_type text NOT NULL, source_id text NOT NULL, canonical_source_key text,
      confirmed_line_amount numeric(18,2) NOT NULL DEFAULT '0.00'
    );
  `)
  await ensureUnifiedBusinessCostSchema(pool)

  await pool.query(`
    INSERT INTO public.own_entities (id, name) VALUES ('oe-1', '广荟食品有限公司');
    INSERT INTO public.parties (id, name) VALUES ('carrier-1', '华东冷链物流');
    INSERT INTO folio.records (id, kind, code, fields) VALUES
      ('grp-a', 'groups', 'FG-000001', '{"集团名称":"A集团","往来角色":["客户"]}'::jsonb),
      ('grp-b', 'groups', 'FG-000002', '{"集团名称":"B集团","往来角色":["客户"]}'::jsonb),
      ('grp-c', 'groups', 'FG-000003', '{"集团名称":"C集团","往来角色":["客户"]}'::jsonb),
      ('own-1', 'entities', 'FE-000001', '{"全名":"广荟食品有限公司","主体用途":["我方主体"]}'::jsonb),
      ('cust-a', 'entities', 'FE-000002', '{"全名":"A客户有限公司","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-a"]}'::jsonb),
      ('cust-b', 'entities', 'FE-000003', '{"全名":"B客户有限公司","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-b"]}'::jsonb),
      ('prod-1', 'products', 'FP-000001', '{"产品名称":"牛油","包装单位":"箱","每包装净重":10}'::jsonb),
      ('prod-no-wt', 'products', 'FP-000002', '{"产品名称":"无净重品","包装单位":"箱"}'::jsonb)
  `)

  const contractA = await createFolioContract(pool, {
    title: 'A集团销售合同',
    contractKind: 'sale',
    documentNature: 'formal',
    ownEntityIds: ['own-1'],
    counterpartyEntityIds: ['cust-a'],
    customerGroupId: 'grp-a',
    productIds: ['prod-1'],
    productQuotas: [{ productId: 'prod-1', agreedQuantity: 500, agreedUnit: '箱' }],
    currency: 'CNY',
    actorAuthUserId: 'admin-1',
  })
  const contractB = await createFolioContract(pool, {
    title: 'B集团销售合同',
    contractKind: 'sale',
    documentNature: 'formal',
    ownEntityIds: ['own-1'],
    counterpartyEntityIds: ['cust-b'],
    customerGroupId: 'grp-b',
    productIds: ['prod-1'],
    productQuotas: [{ productId: 'prod-1', agreedQuantity: 500, agreedUnit: '箱' }],
    currency: 'CNY',
    actorAuthUserId: 'admin-1',
  })

  // Batch A: 600 boxes * 10kg = 6.000 tons
  const batchA = await createPactaOrderBatch(pool, {
    customerGroupId: 'grp-a',
    customerEntityId: 'cust-a',
    orderDate: '2026-07-01',
    actorAuthUserId: 'admin-1',
    lines: [
      {
        productId: 'prod-1',
        orderedBoxQty: 600,
        saleAllocations: [{ folioContractId: contractA.id, allocatedOrderedBoxQty: 600 }],
      },
    ],
  })
  // Batch B: 400 boxes * 10kg = 4.000 tons
  const batchB = await createPactaOrderBatch(pool, {
    customerGroupId: 'grp-b',
    customerEntityId: 'cust-b',
    orderDate: '2026-07-01',
    actorAuthUserId: 'admin-1',
    lines: [
      {
        productId: 'prod-1',
        orderedBoxQty: 400,
        saleAllocations: [{ folioContractId: contractB.id, allocatedOrderedBoxQty: 400 }],
      },
    ],
  })
  // Batch without net weight (ordered_qty_ton IS NULL)
  const batchNoWt = await createPactaOrderBatch(pool, {
    customerGroupId: 'grp-a',
    customerEntityId: 'cust-a',
    orderDate: '2026-07-01',
    actorAuthUserId: 'admin-1',
    lines: [{ productId: 'prod-no-wt', orderedBoxQty: 50 }],
  })
  await pool.query(
    `UPDATE pacta.fulfillment_lines SET ordered_qty_ton = '6.0000', pickup_qty_ton = '6.0000' WHERE dispatch_batch_id = $1`,
    [batchA.dispatchBatchId],
  )
  await pool.query(
    `UPDATE pacta.fulfillment_lines SET ordered_qty_ton = '4.0000', pickup_qty_ton = '4.0000' WHERE dispatch_batch_id = $1`,
    [batchB.dispatchBatchId],
  )
  await pool.query(
    `UPDATE pacta.fulfillment_lines SET ordered_qty_ton = NULL, pickup_qty_ton = NULL, received_qty_ton = NULL WHERE dispatch_batch_id = $1`,
    [batchNoWt.dispatchBatchId],
  )

  const appAdmin = createPactaApp(store, {
    authOverride: {
      authUserId: 'admin-1',
      username: 'admin',
      displayName: '全局管理员',
      role: 'admin',
      isPlatformAdmin: true,
      customerGroupIds: [],
    },
  })
  const appSalesA = createPactaApp(store, {
    authOverride: {
      authUserId: 'sales-a',
      username: 'sales-a',
      displayName: 'A集团业务员',
      role: 'dispatcher',
      isPlatformAdmin: false,
      customerGroupIds: ['grp-a'],
    },
  })
  const appSalesC = createPactaApp(store, {
    authOverride: {
      authUserId: 'sales-c',
      username: 'sales-c',
      displayName: 'C集团业务员',
      role: 'dispatcher',
      isPlatformAdmin: false,
      customerGroupIds: ['grp-c'],
    },
  })

  return {
    appAdmin,
    appSalesA,
    appSalesC,
    pool,
    batchA: { id: batchA.dispatchBatchId },
    batchB: { id: batchB.dispatchBatchId },
    batchNoWt: { id: batchNoWt.dispatchBatchId },
    contractA,
    contractB,
  }
}

describe('Pacta Unified Business Expenses — Policy A-1, Hard Constraint #6 & 4-Level Finance Locks', () => {
  it('[Policy A-1 & Zero Silent Zero] allows estimate without payeePartyId, enforces payeePartyId+ownEntityId on actual/reconcile, and rejects missing tonnage', async () => {
    const { appSalesA, batchA, batchNoWt } = await createPactaUnifiedCostFixture()

    // 1. Missing tonnage must throw 400 (never silently default to 0)
    await request(appSalesA)
      .post('/api/costs/expenses')
      .send({
        costType: 'freight',
        label: '缺吨位测试',
        allocationScope: 'order_allocated',
        allocationBasis: 'auto_tonnage',
        borneBy: 'company',
        entryType: 'estimate',
        grossAmount: '500.00',
        occurredOn: '2026-07-02',
        orderAllocations: [{ dispatchBatchId: batchNoWt.id }],
      })
      .expect(400)

    // 2. Estimate without payeePartyId or ownEntityId -> 201 Allowed (Policy A-1 lenient estimate)
    const estRes = await request(appSalesA)
      .post('/api/costs/expenses')
      .send({
        costType: 'freight',
        label: 'A集团预估运费',
        allocationScope: 'order_allocated',
        allocationBasis: 'auto_tonnage',
        borneBy: 'company',
        entryType: 'estimate',
        grossAmount: '600.00',
        occurredOn: '2026-07-02',
        orderAllocations: [{ dispatchBatchId: batchA.id }],
      })
      .expect(201)

    const expenseId = estRes.body.item.id
    expect(estRes.body.item.code).toMatch(/^BC-/)
    expect(estRes.body.item.status).toBe('estimated')
    expect(estRes.body.item.payeePartyId).toBeNull()

    // 3. Creating direct actual without payeePartyId -> 400 Rejected (Policy A-1 strict actual)
    await request(appSalesA)
      .post('/api/costs/expenses')
      .send({
        costType: 'freight',
        label: '无服务商实际运费',
        allocationScope: 'order_allocated',
        borneBy: 'company',
        entryType: 'actual',
        grossAmount: '600.00',
        occurredOn: '2026-07-02',
        ownEntityId: 'oe-1',
        orderAllocations: [{ dispatchBatchId: batchA.id }],
      })
      .expect(400)

    // 4. Reconcile estimate -> actual WITHOUT payeePartyId/ownEntityId -> 400 Rejected
    await request(appSalesA)
      .post(`/api/costs/expenses/${expenseId}/reconcile`)
      .send({ actualAmount: '580.00', occurredOn: '2026-07-05' })
      .expect(400)

    // 5. Reconcile WITH payeePartyId & ownEntityId -> 200 Success
    const recRes = await request(appSalesA)
      .post(`/api/costs/expenses/${expenseId}/reconcile`)
      .send({
        actualAmount: '580.00',
        occurredOn: '2026-07-05',
        payeePartyId: 'carrier-1',
        ownEntityId: 'oe-1',
      })
      .expect(200)

    expect(recRes.body.item.status).toBe('reconciled')
    expect(recRes.body.item.effectiveAmount).toBe('580.00')
    expect(recRes.body.item.orderAllocations[0].allocatedAmount).toBe('580.00')
  })

  it('[Hard Constraint #6] strictly truncates cross-group pooled cost reads (zero unauthorized totals/orders) and rejects all writes & invoice submissions with 403', async () => {
    const { appAdmin, appSalesA, appSalesC, batchA, batchB } = await createPactaUnifiedCostFixture()

    // Admin creates a 1000.00 pooled freight spanning Group A (6t -> 600.00) and Group B (4t -> 400.00)
    const createRes = await request(appAdmin)
      .post('/api/costs/expenses')
      .send({
        costType: 'freight',
        label: '跨集团拼车整车运费',
        allocationScope: 'order_allocated',
        allocationBasis: 'auto_tonnage',
        borneBy: 'company',
        entryType: 'estimate',
        grossAmount: '1000.00',
        occurredOn: '2026-07-03',
        payeePartyId: 'carrier-1',
        ownEntityId: 'oe-1',
        orderAllocations: [{ dispatchBatchId: batchA.id }, { dispatchBatchId: batchB.id }],
      })
      .expect(201)

    const pooledId = createRes.body.item.id
    expect(createRes.body.item.grossAmount).toBe('1000.00')
    expect(createRes.body.item.orderAllocations).toHaveLength(2)

    // 1. Group A user reads list & detail -> ONLY Group A line & 600.00 subtotal; NO Group B info or whole-order 1000.00!
    const listA = await request(appSalesA).get('/api/costs/expenses').expect(200)
    const itemA = listA.body.items.find((i: { id: string }) => i.id === pooledId)
    expect(itemA).toBeTruthy()
    expect(itemA.isScopeTruncated).toBe(true)
    expect(itemA.canEdit).toBe(false)
    expect(itemA.grossAmount).toBeNull()
    expect(itemA.effectiveAmount).toBeNull()
    expect(itemA.estimatedAmount).toBeNull()
    expect(itemA.actualAmount).toBeNull()
    expect(itemA.externalSharedAmount).toBeNull()
    expect(itemA.scopedAllocatedTotal).toBe('600.00')
    expect(itemA.orderAllocations).toHaveLength(1)
    expect(itemA.orderAllocations[0].dispatchBatchId).toBe(batchA.id)
    expect(JSON.stringify(itemA)).not.toContain(batchB.id)
    expect(JSON.stringify(itemA)).not.toContain('400.00')
    expect(JSON.stringify(itemA)).not.toContain('1000.00')
    // Zero financial-sensitive leak check on Pacta response
    expect(itemA.financeStatus).toEqual({
      reconciliationStatus: 'unreconciled',
      invoiceStatus: 'uninvoiced',
      settlementStatus: 'unsettled',
      isLocked: false,
    })

    // 2. Group A user attempts PATCH (edit/reallocate), reconcile, DELETE, and invoice submission -> ALL 403!
    await request(appSalesA)
      .patch(`/api/costs/expenses/${pooledId}`)
      .send({ label: '试图越权修改', grossAmount: '900.00' })
      .expect(403)

    await request(appSalesA)
      .post(`/api/costs/expenses/${pooledId}/reconcile`)
      .send({ actualAmount: '950.00', occurredOn: '2026-07-06', payeePartyId: 'carrier-1', ownEntityId: 'oe-1' })
      .expect(403)

    await request(appSalesA)
      .delete(`/api/costs/expenses/${pooledId}`)
      .expect(403)

    await request(appSalesA)
      .post('/api/invoice-submissions')
      .send({
        submissionKind: 'freight_invoice',
        base64: TINY_PNG_BASE64,
        mimeType: 'image/png',
        fileName: 'freight.png',
        links: [{ linkKind: 'other_cost_item', targetId: pooledId }],
      })
      .expect(403)

    // 3. Unrelated Group C user -> invisible in list & 403 on detail
    const listC = await request(appSalesC).get('/api/costs/expenses').expect(200)
    expect(listC.body.items.some((i: { id: string }) => i.id === pooledId)).toBe(false)
    await request(appSalesC).get(`/api/costs/expenses/${pooledId}`).expect(403)
  })

  it('[4-Level Finance Locks] blocks editing, reconciling, and deleting expenses locked by AR/AP statement or active invoice submission', async () => {
    const { appSalesA, pool, batchA } = await createPactaUnifiedCostFixture()

    const createRes = await request(appSalesA)
      .post('/api/costs/expenses')
      .send({
        costType: 'freight',
        label: '单集团可投递运费',
        allocationScope: 'order_allocated',
        borneBy: 'company',
        entryType: 'estimate',
        grossAmount: '500.00',
        occurredOn: '2026-07-04',
        payeePartyId: 'carrier-1',
        ownEntityId: 'oe-1',
        orderAllocations: [{ dispatchBatchId: batchA.id }],
      })
      .expect(201)
    const expenseId = createRes.body.item.id

    // Submit active invoice linked to this other_cost_item (authorized single-group user succeeds!)
    const subRes = await request(appSalesA)
      .post('/api/invoice-submissions')
      .send({
        submissionKind: 'freight_invoice',
        base64: TINY_PNG_BASE64,
        mimeType: 'image/png',
        fileName: 'valid-freight.png',
        links: [{ linkKind: 'other_cost_item', targetId: expenseId }],
      })
      .expect(201)

    // Level 3 lock: active invoice submission blocks edit/reconcile/delete with 409
    await request(appSalesA).patch(`/api/costs/expenses/${expenseId}`).send({ label: '改名' }).expect(409)
    await request(appSalesA).delete(`/api/costs/expenses/${expenseId}`).expect(409)

    // Withdraw submission -> unlocked, then add active AR/AP statement line -> Level 1 lock blocks with 409
    await request(appSalesA).post(`/api/invoice-submissions/${subRes.body.submission.id}/withdraw`).expect(200)
    await pool.query(
      `INSERT INTO public.ar_ap_statements VALUES ('st-lock', 'AP-LOCK', 'payable', 'oe-1', 'carrier-1', 'CNY', '2026-07-01', '2026-07-31', 'draft');
       INSERT INTO public.ar_ap_statement_lines (id, statement_id, revision_number, is_active_head, source_type, source_id, canonical_source_key, confirmed_line_amount)
       VALUES ('sl-lock', 'st-lock', 0, true, 'other_cost_item', $1, 'other_cost_item:' || $1, '500.00');`,
      [expenseId],
    )
    await request(appSalesA).patch(`/api/costs/expenses/${expenseId}`).send({ label: '改名2' }).expect(409)
    await request(appSalesA)
      .post(`/api/costs/expenses/${expenseId}/reconcile`)
      .send({ actualAmount: '480.00', occurredOn: '2026-07-10', payeePartyId: 'carrier-1', ownEntityId: 'oe-1' })
      .expect(409)
    await request(appSalesA).delete(`/api/costs/expenses/${expenseId}`).expect(409)
  })

  it('[Blockers #1, #2 & #6 Regression] blocks creating actual expense in closed period or mutating currency, clips legacy GET /api/costs/other cross-group totals, and re-checks full scope under lock', async () => {
    const { appAdmin, appSalesA, pool, batchA, batchB } = await createPactaUnifiedCostFixture()

    // Setup a confirmed payable statement closing 2026-07-01..2026-07-31 for (oe-1, carrier-1, CNY)
    await pool.query(`
      INSERT INTO public.ar_ap_statements VALUES ('st-closed-jul', 'AP-JUL', 'payable', 'oe-1', 'carrier-1', 'CNY', '2026-07-01', '2026-07-31', 'confirmed');
    `)

    // Blocker #1: Creating actual expense in closed period MUST return 409!
    await request(appSalesA)
      .post('/api/costs/expenses')
      .send({
        costType: 'freight',
        label: '倒填关账期实际运费',
        allocationScope: 'order_allocated',
        borneBy: 'company',
        entryType: 'actual',
        grossAmount: '300.00',
        occurredOn: '2026-07-15',
        payeePartyId: 'carrier-1',
        ownEntityId: 'oe-1',
        orderAllocations: [{ dispatchBatchId: batchA.id }],
      })
      .expect(409)

    // Blocker #1: Creating actual expense with non-existent resolved payeePartyId in open month -> 400 inside tx!
    await request(appSalesA)
      .post('/api/costs/expenses')
      .send({
        costType: 'freight',
        label: '无效服务商实际运费',
        allocationScope: 'order_allocated',
        borneBy: 'company',
        entryType: 'actual',
        grossAmount: '300.00',
        occurredOn: '2026-08-05',
        payeePartyId: 'non-existent-carrier',
        ownEntityId: 'oe-1',
        orderAllocations: [{ dispatchBatchId: batchA.id }],
      })
      .expect(400)

    // Create valid actual expense (100.00) in open month 2026-08, then adjust down to 90.00
    const actRes = await request(appSalesA)
      .post('/api/costs/expenses')
      .send({
        costType: 'freight',
        label: '八月实际运费',
        allocationScope: 'order_allocated',
        borneBy: 'company',
        entryType: 'actual',
        grossAmount: '100.00',
        occurredOn: '2026-08-05',
        payeePartyId: 'carrier-1',
        ownEntityId: 'oe-1',
        orderAllocations: [{ dispatchBatchId: batchA.id }],
      })
      .expect(201)
    const actId = actRes.body.item.id

    // Blocker #2: Mutating currency (CNY -> USD) on expense with existing entries MUST fail with 400!
    await request(appSalesA)
      .patch(`/api/costs/expenses/${actId}`)
      .send({ currency: 'USD', occurredOn: '2026-08-06' })
      .expect(400)

    // Blocker #1: Adjusting actual 100 -> 90 writes an explicit :act_offset entry so Richer confirm NEVER double-deducts
    await request(appSalesA)
      .patch(`/api/costs/expenses/${actId}`)
      .send({ grossAmount: '90.00', occurredOn: '2026-08-06' })
      .expect(200)
    const offsetEntry = (
      await pool.query<{ entry_type: string; amount: string; idempotency_key: string }>(
        `SELECT entry_type, amount, idempotency_key FROM public.other_cost_entries WHERE cost_item_id = $1 AND entry_type = 'offset'`,
        [actId],
      )
    ).rows[0]!
    expect(Number(offsetEntry.amount)).toBe(10)
    expect(offsetEntry.idempotency_key).toContain(':act_offset')

    // Blocker #6: Cross-group pooled cost whose header deal belongs to Group A MUST NOT leak full total via legacy GET /api/costs/other!
    await pool.query(`
      INSERT INTO public.customer_groups (id, name, folio_group_id) VALUES ('grp-a', 'A集团', 'grp-a');
      INSERT INTO public.trade_deals (id, code, name, customer_group_id, status)
      VALUES ('deal-group-a', 'D-GA', '集团A归组', 'grp-a', 'active');
    `)
    const pooledRes = await request(appAdmin)
      .post('/api/costs/expenses')
      .send({
        dealId: 'deal-group-a',
        costType: 'freight',
        label: '表头A但AB拼单运费',
        allocationScope: 'order_allocated',
        allocationBasis: 'auto_tonnage',
        borneBy: 'company',
        entryType: 'estimate',
        grossAmount: '1000.00',
        occurredOn: '2026-08-08',
        payeePartyId: 'carrier-1',
        ownEntityId: 'oe-1',
        orderAllocations: [{ dispatchBatchId: batchA.id }, { dispatchBatchId: batchB.id }],
      })
      .expect(201)
    const pooledId = pooledRes.body.item.id

    const legacyListA = await request(appSalesA).get('/api/costs/other').expect(200)
    const legacyItemA = legacyListA.body.items.find((i: { id: string }) => i.id === pooledId)
    expect(legacyItemA).toBeTruthy()
    expect(legacyItemA.isScopeTruncated).toBe(true)
    expect(legacyItemA.effectiveAmount).toBeNull()
    expect(legacyItemA.estimatedAmount).toBeNull()
    expect(legacyItemA.actualAmount).toBeNull()
    expect(legacyItemA.scopedAllocatedTotal).toBe('600.00')
    expect(legacyItemA.orderAllocations).toHaveLength(1)
    expect(JSON.stringify(legacyItemA)).not.toContain('1000.00')
    expect(JSON.stringify(legacyItemA)).not.toContain('400.00')

    // Blocker #6: After single-group expense expands to Group B, write routes re-check full scope under lock -> 403!
    await request(appAdmin)
      .patch(`/api/costs/expenses/${actId}`)
      .send({
        occurredOn: '2026-08-09',
        orderAllocations: [{ dispatchBatchId: batchA.id }, { dispatchBatchId: batchB.id }],
      })
      .expect(200)
    await request(appSalesA).patch(`/api/costs/expenses/${actId}`).send({ label: '锁内应拦截' }).expect(403)
    await request(appSalesA)
      .post(`/api/costs/expenses/${actId}/reconcile`)
      .send({ actualAmount: '90.00', occurredOn: '2026-08-10', payeePartyId: 'carrier-1', ownEntityId: 'oe-1' })
      .expect(403)
    await request(appSalesA).delete(`/api/costs/expenses/${actId}`).expect(403)
  })

  it('[TRADA-40] derives unique dealId from order->contract->deal, keeps null across multi-deal pools, aggregates scoped deals, and updates dealId on PATCH', async () => {
    const { appAdmin, appSalesA, pool, batchA, batchB, contractA, contractB } = await createPactaUnifiedCostFixture()

    await pool.query(`
      INSERT INTO public.customer_groups (id, name, folio_group_id) VALUES
        ('grp-a', 'A集团', 'grp-a'),
        ('grp-b', 'B集团', 'grp-b')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.trade_deals (id, code, name, customer_group_id, status) VALUES
        ('deal-a', 'DL-A', 'A集团归组', 'grp-a', 'active'),
        ('deal-b', 'DL-B', 'B集团归组', 'grp-b', 'active');
    `)
    await pool.query(
      `INSERT INTO public.legal_contracts (id, direction, contract_number, title, folio_contract_id, deal_id) VALUES
         ('lc-a', 'sale', $1, 'A集团销售合同', $2, 'deal-a'),
         ('lc-b', 'sale', $3, 'B集团销售合同', $4, 'deal-b')`,
      [contractA.code, contractA.id, contractB.code, contractB.id],
    )
    const lineA = (
      await pool.query<{ id: string }>(`SELECT id FROM pacta.fulfillment_lines WHERE dispatch_batch_id = $1 LIMIT 1`, [
        batchA.id,
      ])
    ).rows[0]!
    const lineB = (
      await pool.query<{ id: string }>(`SELECT id FROM pacta.fulfillment_lines WHERE dispatch_batch_id = $1 LIMIT 1`, [
        batchB.id,
      ])
    ).rows[0]!
    await pool.query(
      `INSERT INTO pacta.contract_allocations (
         id, fulfillment_line_id, contract_direction, folio_contract_id, product_id,
         allocation_mode, split_sequence, allocated_ordered_box_qty, variance_disposition, allocation_status
       ) VALUES
         ('ca-a', $1, 'sale', $2, 'prod-1', 'single', 0, 600, 'keep_open', 'confirmed'),
         ('ca-b', $3, 'sale', $4, 'prod-1', 'single', 0, 400, 'keep_open', 'confirmed')
       ON CONFLICT (id) DO NOTHING`,
      [lineA.id, contractA.id, lineB.id, contractB.id],
    )

    // 1. Order-allocated expense without explicit dealId or contractIds -> automatically derives unique deal-a!
    const singleOrderRes = await request(appSalesA)
      .post('/api/costs/expenses')
      .send({
        costType: 'freight',
        label: 'A归组单边运费',
        allocationScope: 'order_allocated',
        borneBy: 'company',
        entryType: 'estimate',
        grossAmount: '300.00',
        occurredOn: '2026-07-02',
        orderAllocations: [{ dispatchBatchId: batchA.id }],
      })
      .expect(201)
    expect(singleOrderRes.body.item.dealId).toBe('deal-a')
    expect(singleOrderRes.body.item.dealName).toBe('A集团归组')
    expect(singleOrderRes.body.item.deals).toEqual([
      expect.objectContaining({ dealId: 'deal-a', dealCode: 'DL-A', dealName: 'A集团归组' }),
    ])

    // 2. Contract-only expense with single contract -> automatically derives unique deal-a!
    const singleContractRes = await request(appSalesA)
      .post('/api/costs/expenses')
      .send({
        costType: 'warehousing',
        label: 'A归组合同级仓储费',
        allocationScope: 'contract_only',
        borneBy: 'company',
        entryType: 'estimate',
        grossAmount: '200.00',
        occurredOn: '2026-07-02',
        contractIds: [contractA.id],
      })
      .expect(201)
    expect(singleContractRes.body.item.dealId).toBe('deal-a')
    expect(singleContractRes.body.item.deals).toHaveLength(1)

    // 3. Cross-deal pooled order expense -> header dealId MUST stay null, while deals lists all authorized deals!
    const multiDealRes = await request(appAdmin)
      .post('/api/costs/expenses')
      .send({
        costType: 'freight',
        label: '跨AB归组拼单运费',
        allocationScope: 'order_allocated',
        borneBy: 'company',
        entryType: 'estimate',
        grossAmount: '1000.00',
        occurredOn: '2026-07-03',
        orderAllocations: [{ dispatchBatchId: batchA.id }, { dispatchBatchId: batchB.id }],
      })
      .expect(201)
    const multiDealId = multiDealRes.body.item.id
    expect(multiDealRes.body.item.dealId).toBeNull()
    expect(multiDealRes.body.item.dealName).toBeNull()
    expect(multiDealRes.body.item.deals.map((d: { dealId: string }) => d.dealId).sort()).toEqual(['deal-a', 'deal-b'])

    // Group A user viewing cross-deal expense sees ONLY deal-a in deals (never leaks deal-b!)
    const multiViewForA = await request(appSalesA).get(`/api/costs/expenses/${multiDealId}`).expect(200)
    expect(multiViewForA.body.item.isScopeTruncated).toBe(true)
    expect(multiViewForA.body.item.deals.map((d: { dealId: string }) => d.dealId)).toEqual(['deal-a'])
    expect(JSON.stringify(multiViewForA.body.item)).not.toContain('deal-b')
    expect(JSON.stringify(multiViewForA.body.item)).not.toContain('B集团归组')

    // 4. Cross-deal contract-only expense -> header dealId MUST stay null (must NOT pick first contract's dealId)
    const multiContractRes = await request(appAdmin)
      .post('/api/costs/expenses')
      .send({
        costType: 'customs',
        label: '跨AB归组合同费',
        allocationScope: 'contract_only',
        borneBy: 'company',
        entryType: 'estimate',
        grossAmount: '400.00',
        occurredOn: '2026-07-03',
        contractIds: [contractA.id, contractB.id],
      })
      .expect(201)
    expect(multiContractRes.body.item.dealId).toBeNull()
    expect(multiContractRes.body.item.deals.map((d: { dealId: string }) => d.dealId).sort()).toEqual([
      'deal-a',
      'deal-b',
    ])

    // 5. PATCH dynamic re-derivation:
    // 5a) Narrowing cross-deal pooled order expense down to batchA -> auto-populates header dealId = 'deal-a'
    const narrowedRes = await request(appAdmin)
      .patch(`/api/costs/expenses/${multiDealId}`)
      .send({
        occurredOn: '2026-07-04',
        orderAllocations: [{ dispatchBatchId: batchA.id }],
      })
      .expect(200)
    expect(narrowedRes.body.item.dealId).toBe('deal-a')
    expect(narrowedRes.body.item.dealName).toBe('A集团归组')

    // 5b) Expanding back to batchA + batchB -> clears header dealId back to null
    const expandedRes = await request(appAdmin)
      .patch(`/api/costs/expenses/${multiDealId}`)
      .send({
        occurredOn: '2026-07-04',
        orderAllocations: [{ dispatchBatchId: batchA.id }, { dispatchBatchId: batchB.id }],
      })
      .expect(200)
    expect(expandedRes.body.item.dealId).toBeNull()

    // 5c) Legacy deal-only expense keeps its deal_id when edited without contracts/orders
    const legacyDealOnlyRes = await request(appSalesA)
      .post('/api/costs/expenses')
      .send({
        dealId: 'deal-a',
        costType: 'other',
        label: '历史仅挂归组旧费用',
        allocationScope: 'contract_only',
        borneBy: 'company',
        entryType: 'estimate',
        grossAmount: '150.00',
        occurredOn: '2026-07-01',
      })
      .expect(201)
    const editedLegacyRes = await request(appSalesA)
      .patch(`/api/costs/expenses/${legacyDealOnlyRes.body.item.id}`)
      .send({
        label: '历史仅挂归组旧费用（已改说明）',
        grossAmount: '180.00',
        occurredOn: '2026-07-05',
      })
      .expect(200)
    expect(editedLegacyRes.body.item.dealId).toBe('deal-a')
    expect(editedLegacyRes.body.item.dealName).toBe('A集团归组')
  })
})
