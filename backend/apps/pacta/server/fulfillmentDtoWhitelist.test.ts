import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createFolioContract, createFolioContractSupplyLink } from '@trada/core-db/folio-master'
import { createPactaOrderBatch } from '@trada/core-db/pacta-fulfillment'
import type { Pool } from 'pg'
import { createPactaApp } from './createApp.js'
import { PactaStore } from './pactaStore.js'

const SENSITIVE_FINANCE_KEY_PATTERN =
  /^(?:unitPrice|unitPriceFen|totalAmount|totalAmountFen|taxAmount|taxAmountFen|grossProfit|netProfit|margin|marginRate|costAmount|costFen|unitCost|priceFen|taxRate|exchangeRate|settlementAmount|receivableAmount|payableAmount|invoiceAmount|amountFen|currency|grossAmount|lineTotalAmount)$/i

function collectSensitiveFindings(value: unknown, path = '$', findings: string[] = []): string[] {
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectSensitiveFindings(item, `${path}[${index}]`, findings))
    return findings
  }
  if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_FINANCE_KEY_PATTERN.test(key)) {
        findings.push(`${path}.${key}`)
      }
      collectSensitiveFindings(nested, `${path}.${key}`, findings)
    }
  }
  return findings
}

function assertOnlyAllowedKeys(record: Record<string, unknown>, allowedKeys: ReadonlySet<string>, label: string) {
  const unexpected = Object.keys(record).filter((key) => !allowedKeys.has(key))
  expect(unexpected, `${label} returned unexpected DTO keys`).toEqual([])
}

describe('Pacta public fulfillment DTO whitelist & zero financial leakage contract', () => {
  it('enforces explicit field whitelists and blocks price/amount/tax/profit leakage on dispatcher endpoints', async () => {
    const db = newDb()
    const { Pool: MemPool } = db.adapters.createPg()
    const pool = new MemPool() as unknown as Pool
    const store = new PactaStore(pool)
    await store.init()

    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('grp-zx', 'groups', 'FG-000001', '{"集团名称":"正新集团","往来角色":["客户"]}'::jsonb),
        ('own-hw', 'entities', 'FE-000001', '{"全名":"恒伟实创（上海）有限公司","简称":"恒伟实创","主体用途":["我方主体"]}'::jsonb),
        ('cust-1', 'entities', 'FE-000003', '{"全名":"上海正新食品有限公司","简称":"上海正新","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-zx"]}'::jsonb),
        ('prod-16', 'products', 'FP-000001', '{"产品名称":"紫维艺起酥油","产品全名":"紫维艺起酥油 16KG/箱","规格名称":"16 kg/箱","包装单位":"箱","每包装净含量":16,"计量单位":"kg","每包装净重":16,"净重单位":"kg"}'::jsonb),
        ('wh-sh', 'locations', 'FL-000001', '{"仓库名称":"星双耀上海大仓","所在地区":"上海"}'::jsonb),
        ('wh-dc', 'locations', 'FL-000002', '{"仓库名称":"正新昆山DC仓","所在地区":"江苏昆山"}'::jsonb)
    `)

    const sentinelTotalAmount = 964321
    const saleContract = await createFolioContract(pool, {
      title: '正新销售合同 XS-DTO-01',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-zx',
      productIds: ['prod-16'],
      productQuotas: [
        {
          productId: 'prod-16',
          agreedQuantity: 500,
          agreedUnit: '箱',
          unitPrice: 1928.64,
        },
      ],
      effectiveDate: '2026-05-01',
      expiryDate: '2026-07-31',
      currency: 'CNY',
      totalAmount: sentinelTotalAmount,
      actorAuthUserId: 'admin-1',
    })

    const batch = await createPactaOrderBatch(pool, {
      customerGroupId: 'grp-zx',
      customerEntityId: 'cust-1',
      shipFromWarehouseId: 'wh-sh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'wh-dc',
      orderDate: '2026-05-10',
      actorAuthUserId: 'admin-1',
      lines: [
        {
          productId: 'prod-16',
          orderedBoxQty: 100,
          allocations: [
            {
              contractDirection: 'sale',
              folioContractId: saleContract.id,
              allocatedOrderedBoxQty: 100,
            },
          ],
        },
      ],
    })

    const adminApp = createPactaApp(store, {
      authOverride: {
        authUserId: 'admin-1',
        username: 'admin',
        displayName: '系统管理员',
        isPlatformAdmin: true,
        role: 'admin',
      },
    })

    await request(adminApp)
      .put('/api/admin/users/disp-dto-1')
      .send({
        username: 'sales-dto',
        displayName: '普通业务员',
        role: 'dispatcher',
        customerGroupIds: ['grp-zx'],
      })
      .expect(200)

    const dispatcherApp = createPactaApp(store, {
      authOverride: {
        authUserId: 'disp-dto-1',
        username: 'sales-dto',
        displayName: '普通业务员',
        isPlatformAdmin: false,
      },
    })

    const endpoints = [
      '/api/contracts?kind=sale',
      `/api/contracts/${saleContract.id}`,
      '/api/batches',
      '/api/dispatches',
      `/api/dispatches/${batch.dispatchBatchId}`,
      '/api/allocation-matrix?perspective=sales',
      '/api/stockpile-sources?productId=prod-16',
      '/api/pending-attributions',
      `/api/fulfillment-lineage?rootKind=folio_contract&rootId=${saleContract.id}`,
      `/api/fulfillment-lineage?rootKind=dispatch_batch&rootId=${batch.dispatchBatchId}`,
    ]

    for (const endpoint of endpoints) {
      const res = await request(dispatcherApp).get(endpoint).expect(200)
      expect(collectSensitiveFindings(res.body), `sensitive finance key leaked on ${endpoint}`).toEqual([])
      expect(JSON.stringify(res.body), `sentinel amount leaked on ${endpoint}`).not.toContain(String(sentinelTotalAmount))
      expect(JSON.stringify(res.body), `sentinel unitPrice leaked on ${endpoint}`).not.toContain('1928.64')
    }

    const contractsRes = await request(dispatcherApp).get('/api/contracts?kind=sale').expect(200)
    expect(contractsRes.body.contracts).toHaveLength(1)
    const contractRow = contractsRes.body.contracts[0] as Record<string, unknown>
    assertOnlyAllowedKeys(
      contractRow,
      new Set([
        'contractId',
        'code',
        'title',
        'contractNumber',
        'contractKind',
        'documentNature',
        'parentContractId',
        'parentContractCode',
        'parentContractTitle',
        'hierarchyDepth',
        'addendumMode',
        'effectiveFrom',
        'status',
        'effectiveDate',
        'expiryDate',
        'customerGroupId',
        'customerGroupName',
        'ownEntityIds',
        'ownEntityNames',
        'counterpartyEntityIds',
        'counterpartyEntityNames',
        'productIds',
        'productNames',
        'quotaDeductionBasis',
        'pricingMode',
        'tradeTerm',
        'reconciliationDay',
        'reconciliationBasis',
        'paymentTermsText',
        'dealId',
        'dealCode',
        'dealName',
        'dealTitle',
        'notes',
        'hasPdf',
        'version',
        'products',
        'productProgress',
        'summary',
        'orders',
        'childContracts',
        'frameworkRollup',
        'supplyLinks',
        'financeStatus',
        'deletedAt',
        'deletedBy',
        'deletedByDisplayName',
        'purgeAt',
        'purgeAfter',
        'createdAt',
        'updatedAt',
      ]),
      'GET /api/contracts item',
    )
    if (Array.isArray(contractRow.productProgress) && contractRow.productProgress.length > 0) {
      assertOnlyAllowedKeys(
        contractRow.productProgress[0] as Record<string, unknown>,
        new Set([
          'quotaId',
          'productId',
          'productCode',
          'productName',
          'productSpec',
          'packageUnit',
          'unitWeightKg',
          'agreedQuantity',
          'agreedUnit',
          'agreedQtyTon',
          'isFrameworkUnlimited',
          'quotaDeductionBasis',
          'orderedPendingPickupBoxQty',
          'orderedPendingPickupTon',
          'pickedUpInTransitBoxQty',
          'pickedUpInTransitTon',
          'inTransitPendingBoxQty',
          'inTransitPendingTon',
          'actualPickedUpBoxQty',
          'actualPickedUpTon',
          'receivedBoxQty',
          'receivedTon',
          'closedVarianceBoxQty',
          'closedVarianceTon',
          'remainingAvailableQty',
          'remainingAvailableTon',
          'tiers',
        ]),
        'GET /api/contracts item.productProgress[0]',
      )
    }

    const lineageRes = await request(dispatcherApp)
      .get(`/api/fulfillment-lineage?rootKind=folio_contract&rootId=${saleContract.id}`)
      .expect(200)
    const lineage = lineageRes.body.lineage as Record<string, unknown>
    assertOnlyAllowedKeys(
      lineage,
      new Set([
        'rootKind',
        'rootId',
        'rootLabel',
        'hasPrunedBranches',
        'isTruncatedByNodeCap',
        'contracts',
        'supplyLinks',
        'batches',
        'batchCollapsedSummary',
        'expenses',
        'invoiceSubmissions',
      ]),
      'GET /api/fulfillment-lineage root',
    )
    const lineageContracts = lineage.contracts as Array<Record<string, unknown>>
    expect(lineageContracts).toHaveLength(1)
    assertOnlyAllowedKeys(
      lineageContracts[0]!,
      new Set([
        'id',
        'code',
        'title',
        'contractKind',
        'documentNature',
        'addendumMode',
        'parentContractId',
        'status',
        'customerGroupId',
        'customerGroupName',
        'ownEntityNames',
        'counterpartyEntityNames',
        'dealId',
        'dealCode',
        'dealName',
        'effectiveDate',
        'expiryDate',
        'isRoot',
        'products',
      ]),
      'GET /api/fulfillment-lineage contracts[0]',
    )
    const lineageBatches = lineage.batches as Array<Record<string, unknown>>
    expect(lineageBatches).toHaveLength(1)
    assertOnlyAllowedKeys(
      lineageBatches[0]!,
      new Set([
        'id',
        'code',
        'businessType',
        'fulfillmentStatus',
        'attributionStatus',
        'customerGroupId',
        'customerGroupName',
        'counterpartyName',
        'shipFromWarehouseName',
        'shipToLocationName',
        'orderDate',
        'pickupDate',
        'actualReceivedDate',
        'isRoot',
        'focusLineId',
        'orderedBoxQty',
        'orderedQtyTon',
        'pickupBoxQty',
        'pickupQtyTon',
        'receivedBoxQty',
        'receivedQtyTon',
        'varianceBoxQty',
        'vehicleCount',
        'vehicles',
        'pickupDocumentCount',
        'deliveryDocumentCount',
        'receiptFileCount',
        'lines',
        'financeSummary',
      ]),
      'GET /api/fulfillment-lineage batches[0]',
    )
  })

  it('enforces explicit field whitelists across ALL non-empty nested lineage objects (products, supplyLinks, allocations, financeStatus, expenses, invoices, and collapsed summary)', async () => {
    const db = newDb()
    const { Pool: MemPool } = db.adapters.createPg()
    const pool = new MemPool() as unknown as Pool
    const store = new PactaStore(pool)
    await store.init()

    await pool.query(`
      CREATE TABLE IF NOT EXISTS public.trade_deals (id text PRIMARY KEY, code text NOT NULL, name text, customer_group_id text, status text DEFAULT 'active');
      CREATE TABLE IF NOT EXISTS public.legal_contracts (id text PRIMARY KEY, direction text, contract_number text, title text, folio_contract_id text, deal_id text);
      CREATE TABLE IF NOT EXISTS public.other_cost_items (
        id text PRIMARY KEY, code text, deal_id text, contract_id text, cost_type text NOT NULL, label text NOT NULL,
        currency text NOT NULL DEFAULT 'CNY', allocation_scope text NOT NULL DEFAULT 'order_allocated',
        allocation_basis text, borne_by text NOT NULL DEFAULT 'company', gross_amount numeric(14,2),
        legacy_vehicle_group_id text, deleted_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS public.other_cost_entries (
        id text PRIMARY KEY, cost_item_id text NOT NULL, entry_type text NOT NULL, amount numeric(14,2) NOT NULL
      );
      CREATE TABLE IF NOT EXISTS public.other_cost_order_allocations (
        id text PRIMARY KEY, cost_item_id text NOT NULL, dispatch_batch_id text, fulfillment_line_id text,
        weight_ton numeric(12,4), weight_source text, allocated_amount numeric(14,2), is_manual_override boolean DEFAULT false
      );
      CREATE TABLE IF NOT EXISTS public.other_cost_contracts (
        id text PRIMARY KEY, cost_item_id text NOT NULL, legal_contract_id text, folio_contract_id text
      );
      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('grp-zx', 'groups', 'FG-000001', '{"集团名称":"正新集团","往来角色":["客户"]}'::jsonb),
        ('own-hw', 'entities', 'FE-000001', '{"全名":"恒伟实创（上海）有限公司","简称":"恒伟实创","主体用途":["我方主体"]}'::jsonb),
        ('sup-1', 'entities', 'FE-000002', '{"全名":"嘉吉贸易有限公司","简称":"嘉吉","主体用途":["往来主体"],"往来角色":["供应商"],"供应商细分":["货品"]}'::jsonb),
        ('cust-1', 'entities', 'FE-000003', '{"全名":"上海正新食品有限公司","简称":"上海正新","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-zx"]}'::jsonb),
        ('prod-16', 'products', 'FP-000001', '{"产品名称":"紫维艺起酥油","产品全名":"紫维艺起酥油 16KG/箱","规格名称":"16 kg/箱","包装单位":"箱","每包装净含量":16,"计量单位":"kg","每包装净重":16,"净重单位":"kg"}'::jsonb),
        ('wh-sh', 'locations', 'FL-000001', '{"仓库名称":"星双耀上海大仓","所在地区":"上海"}'::jsonb),
        ('wh-dc', 'locations', 'FL-000002', '{"仓库名称":"正新昆山DC仓","所在地区":"江苏昆山"}'::jsonb);
    `)

    const purchaseContract = await createFolioContract(pool, {
      title: '白名单采购合同 CG-01',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['sup-1'],
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 1000, agreedUnit: '箱', unitPrice: 555.55 }],
      currency: 'USD',
      totalAmount: 555550,
      actorAuthUserId: 'admin-1',
    })
    const saleContract = await createFolioContract(pool, {
      title: '白名单销售合同 XS-01',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-hw'],
      counterpartyEntityIds: ['cust-1'],
      customerGroupId: 'grp-zx',
      productIds: ['prod-16'],
      productQuotas: [{ productId: 'prod-16', agreedQuantity: 500, agreedUnit: '箱', unitPrice: 888.88 }],
      currency: 'CNY',
      totalAmount: 444440,
      actorAuthUserId: 'admin-1',
    })
    await createFolioContractSupplyLink(pool, {
      purchaseContractId: purchaseContract.id,
      salesContractId: saleContract.id,
      productId: 'prod-16',
      deliveryMode: 'direct_ship',
      costSourceMode: 'contract_tier',
      plannedQuantity: 500,
      actorAuthUserId: 'admin-1',
    })

    const batches: Array<{ dispatchBatchId: string; lineIds: string[] }> = []
    for (let i = 1; i <= 6; i++) {
      const b = await createPactaOrderBatch(pool, {
        customerGroupId: 'grp-zx',
        customerEntityId: 'cust-1',
        shipFromWarehouseId: 'wh-sh',
        shipFromWarehouseKind: 'xsy_port_warehouse',
        shipToLocationId: 'wh-dc',
        orderDate: `2026-07-${String(i).padStart(2, '0')}`,
        actorAuthUserId: 'disp-nested-1',
        lines: [
          {
            productId: 'prod-16',
            orderedBoxQty: 50,
            allocations: [
              { contractDirection: 'sale', folioContractId: saleContract.id, allocatedOrderedBoxQty: 50 },
              { contractDirection: 'purchase', folioContractId: purchaseContract.id, allocatedOrderedBoxQty: 50 },
            ],
          },
        ],
      })
      batches.push(b)
    }

    const latestBatch = batches[5]!
    await pool.query(
      `INSERT INTO pacta.vehicle_groups (id, code, dispatch_batch_id, vehicle_number, driver_phone, driver_id_card, external_shared_tonnage)
       VALUES ('vg-dto-1', 'PV-000001', $1, '沪A10006', '13800001111', '310101199001011234', 1.500)`,
      [latestBatch.dispatchBatchId],
    )
    await pool.query(
      `UPDATE pacta.fulfillment_lines SET vehicle_group_id = 'vg-dto-1' WHERE id = $1`,
      [latestBatch.lineIds[0]],
    )
    await pool.query(
      `INSERT INTO pacta.order_finance_status_projections (
         target_kind, target_id, direction, reconciliation_status, invoice_status, settlement_status, is_locked
       ) VALUES
         ('fulfillment_line', $1, 'receivable', 'reconciled', 'invoiced', 'settled', true),
         ('fulfillment_line', $1, 'payable', 'reconciling', 'partially_invoiced', 'unsettled', false),
         ('other_cost_item', 'cost-nested-1', 'payable', 'reconciled', 'uninvoiced', 'unsettled', false)`,
      [latestBatch.lineIds[0]],
    )
    await pool.query(
      `INSERT INTO public.other_cost_items (id, code, cost_type, label, currency, allocation_scope, allocation_basis, borne_by, gross_amount)
       VALUES ('cost-nested-1', 'BC-000111', 'freight', '整车运费', 'CNY', 'order_allocated', 'auto_tonnage', 'company', 12345.67)`,
    )
    await pool.query(
      `INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount)
       VALUES ('ce-nested-1', 'cost-nested-1', 'actual', 12345.67)`,
    )
    await pool.query(
      `INSERT INTO public.other_cost_order_allocations (id, cost_item_id, dispatch_batch_id, fulfillment_line_id, weight_ton, weight_source, allocated_amount)
       VALUES ('oca-nested-1', 'cost-nested-1', $1, $2, 3.2, 'ordered', 12345.67)`,
      [latestBatch.dispatchBatchId, latestBatch.lineIds[0]],
    )
    await pool.query(
      `INSERT INTO public.other_cost_contracts (id, cost_item_id, folio_contract_id)
       VALUES ('occ-nested-1', 'cost-nested-1', $1)`,
      [saleContract.id],
    )
    await pool.query(
      `INSERT INTO folio.files (id, owner_auth_user_id, file_name, mime_type, byte_size, storage_key, sha256)
       VALUES ('file-dto-own', 'disp-nested-1', 'own.pdf', 'application/pdf', 512, 'k-own', 's-own'),
              ('file-dto-peer', 'disp-nested-2', 'peer.pdf', 'application/pdf', 512, 'k-peer', 's-peer')`,
    )
    await pool.query(
      `INSERT INTO pacta.invoice_submissions (
         id, code, submission_kind, folio_file_id, file_sha256, customer_group_id, status, return_reason_code,
         preview_recognition, submitted_by_auth_user_id, submitted_by_display_name
       ) VALUES
         ('sub-dto-own', 'PI-000101', 'sale_invoice', 'file-dto-own', 's-own', 'grp-zx', 'returned', 'wrong_order_link',
          '{"invoiceNumber":{"value":"INV-DTO-1","sourceText":null,"confidence":"high"},"issueDate":{"value":"2026-07-08","sourceText":null,"confidence":"high"}}'::jsonb,
          'disp-nested-1', '业务员1'),
         ('sub-dto-peer', 'PI-000102', 'sale_invoice', 'file-dto-peer', 's-peer', 'grp-zx', 'posted', NULL,
          '{"invoiceNumber":{"value":"INV-DTO-2","sourceText":null,"confidence":"high"}}'::jsonb,
          'disp-nested-2', '业务员2')`,
    )
    await pool.query(
      `INSERT INTO pacta.invoice_submission_links (id, submission_id, link_kind, target_id)
       VALUES ('isl-dto-1', 'sub-dto-own', 'dispatch_batch', $1),
              ('isl-dto-2', 'sub-dto-peer', 'dispatch_batch', $1)`,
      [latestBatch.dispatchBatchId],
    )

    const adminApp = createPactaApp(store, {
      authOverride: { authUserId: 'admin-1', username: 'admin', displayName: '管理员', isPlatformAdmin: true, role: 'admin' },
    })
    await request(adminApp)
      .put('/api/admin/users/disp-nested-1')
      .send({ username: 'disp_nested_1', displayName: '业务员1', role: 'dispatcher', customerGroupIds: ['grp-zx'] })
      .expect(200)

    const dispatcherApp = createPactaApp(store, {
      authOverride: { authUserId: 'disp-nested-1', username: 'disp_nested_1', displayName: '业务员1', isPlatformAdmin: false },
    })

    const res = await request(dispatcherApp)
      .get(`/api/fulfillment-lineage?rootKind=folio_contract&rootId=${saleContract.id}`)
      .expect(200)
    expect(collectSensitiveFindings(res.body)).toEqual([])
    expect(JSON.stringify(res.body)).not.toContain('555550')
    expect(JSON.stringify(res.body)).not.toContain('444440')
    expect(JSON.stringify(res.body)).not.toContain('12345.67')

    const lineage = res.body.lineage as Record<string, unknown>
    const contracts = lineage.contracts as Array<Record<string, unknown>>
    const supplyLinks = lineage.supplyLinks as Array<Record<string, unknown>>
    const lineageBatches = lineage.batches as Array<Record<string, unknown>>
    const collapsedSummary = lineage.batchCollapsedSummary as Record<string, unknown>
    const expenses = lineage.expenses as Array<Record<string, unknown>>
    const invoiceSubmissions = lineage.invoiceSubmissions as Array<Record<string, unknown>>

    expect(contracts.length).toBeGreaterThanOrEqual(2)
    const saleProducts = (contracts.find((c) => c.id === saleContract.id)!.products as Array<Record<string, unknown>>)
    expect(saleProducts.length).toBeGreaterThan(0)
    assertOnlyAllowedKeys(
      saleProducts[0]!,
      new Set([
        'productId',
        'productName',
        'productSpec',
        'packageUnit',
        'agreedQuantity',
        'agreedUnit',
        'agreedQtyTon',
        'isFrameworkUnlimited',
        'orderedPendingPickupBoxQty',
        'pickedUpInTransitBoxQty',
        'receivedBoxQty',
        'remainingAvailableQty',
        'remainingAvailableTon',
      ]),
      'contracts[].products[0]',
    )

    expect(supplyLinks.length).toBeGreaterThan(0)
    assertOnlyAllowedKeys(
      supplyLinks[0]!,
      new Set([
        'id',
        'purchaseContractId',
        'salesContractId',
        'productId',
        'productName',
        'deliveryMode',
        'costSourceMode',
        'warehouseName',
        'plannedQuantity',
        'plannedUnit',
        'status',
      ]),
      'supplyLinks[0]',
    )

    const microStatusKeys = new Set(['reconciliationStatus', 'invoiceStatus', 'settlementStatus', 'isLocked'])
    expect(lineageBatches).toHaveLength(5)
    const firstBatch = lineageBatches[0]!
    assertOnlyAllowedKeys(firstBatch.financeSummary as Record<string, unknown>, microStatusKeys, 'batches[0].financeSummary')
    const vehicles = firstBatch.vehicles as Array<Record<string, unknown>>
    expect(vehicles.length).toBeGreaterThan(0)
    assertOnlyAllowedKeys(
      vehicles[0]!,
      new Set(['id', 'code', 'vehicleNumber', 'externalSharedTonnage']),
      'batches[0].vehicles[0]',
    )

    const lines = firstBatch.lines as Array<Record<string, unknown>>
    expect(lines.length).toBeGreaterThan(0)
    assertOnlyAllowedKeys(
      lines[0]!,
      new Set([
        'id',
        'lineNo',
        'productId',
        'productName',
        'packageUnit',
        'orderedBoxQty',
        'pickupBoxQty',
        'receivedBoxQty',
        'varianceBoxQty',
        'pickupStatus',
        'receiptStatus',
        'returnDisposition',
        'vehicleGroupId',
        'vehicleCode',
        'financeStatus',
        'allocations',
      ]),
      'batches[0].lines[0]',
    )
    const lineFinanceStatus = lines[0]!.financeStatus as Record<string, unknown>
    assertOnlyAllowedKeys(lineFinanceStatus, new Set(['receivable', 'payable']), 'batches[0].lines[0].financeStatus')
    expect(lineFinanceStatus.receivable).not.toBeNull()
    expect(lineFinanceStatus.payable).not.toBeNull()
    assertOnlyAllowedKeys(lineFinanceStatus.receivable as Record<string, unknown>, microStatusKeys, 'lines[0].financeStatus.receivable')
    assertOnlyAllowedKeys(lineFinanceStatus.payable as Record<string, unknown>, microStatusKeys, 'lines[0].financeStatus.payable')

    const lineAllocs = lines[0]!.allocations as Array<Record<string, unknown>>
    expect(lineAllocs.length).toBeGreaterThan(0)
    assertOnlyAllowedKeys(
      lineAllocs[0]!,
      new Set([
        'id',
        'contractDirection',
        'folioContractId',
        'contractCode',
        'allocationMode',
        'allocatedOrderedBoxQty',
        'allocatedReceivedBoxQty',
        'varianceDisposition',
        'fulfillmentRole',
        'costSourceMode',
      ]),
      'batches[0].lines[0].allocations[0]',
    )

    expect(collapsedSummary).not.toBeNull()
    assertOnlyAllowedKeys(
      collapsedSummary,
      new Set([
        'id',
        'totalCount',
        'visibleCount',
        'remainingCount',
        'nextOffset',
        'totalOrderedBoxQty',
        'totalReceivedBoxQty',
        'stageBreakdown',
        'lockedCount',
      ]),
      'batchCollapsedSummary',
    )
    assertOnlyAllowedKeys(
      collapsedSummary.stageBreakdown as Record<string, unknown>,
      new Set(['pendingPickup', 'inTransit', 'received', 'withVariance']),
      'batchCollapsedSummary.stageBreakdown',
    )

    expect(expenses.length).toBeGreaterThan(0)
    assertOnlyAllowedKeys(
      expenses[0]!,
      new Set([
        'id',
        'code',
        'costType',
        'label',
        'allocationScope',
        'allocationBasis',
        'borneBy',
        'status',
        'dealId',
        'dealName',
        'isRoot',
        'isScopeTruncated',
        'contractIds',
        'allocations',
        'financeStatus',
      ]),
      'expenses[0]',
    )
    assertOnlyAllowedKeys(expenses[0]!.financeStatus as Record<string, unknown>, microStatusKeys, 'expenses[0].financeStatus')
    const expAllocs = expenses[0]!.allocations as Array<Record<string, unknown>>
    expect(expAllocs.length).toBeGreaterThan(0)
    assertOnlyAllowedKeys(
      expAllocs[0]!,
      new Set(['dispatchBatchId', 'batchCode', 'fulfillmentLineId', 'weightTon', 'weightSource', 'sharePercent', 'isManualOverride']),
      'expenses[0].allocations[0]',
    )

    expect(invoiceSubmissions).toHaveLength(2)
    const invKeys = new Set([
      'id',
      'isOwnSubmission',
      'isRedacted',
      'code',
      'submissionKind',
      'status',
      'returnReasonCode',
      'returnReasonLabel',
      'invoiceNumber',
      'issueDate',
      'fileName',
      'links',
    ])
    for (const sub of invoiceSubmissions) {
      assertOnlyAllowedKeys(sub, invKeys, 'invoiceSubmissions[]')
      const subLinks = sub.links as Array<Record<string, unknown>>
      expect(subLinks.length).toBeGreaterThan(0)
      assertOnlyAllowedKeys(subLinks[0]!, new Set(['linkKind', 'targetId']), 'invoiceSubmissions[].links[0]')
    }
  })
})
