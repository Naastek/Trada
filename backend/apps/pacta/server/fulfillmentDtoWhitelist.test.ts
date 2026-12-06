import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createFolioContract } from '@trada/core-db/folio-master'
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
})
