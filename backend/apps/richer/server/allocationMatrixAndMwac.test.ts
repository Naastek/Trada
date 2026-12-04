import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import {
  createFolioContract,
  createFolioContractSupplyLink,
  ensureCoreSchema,
} from '@trada/core-db'
import { buildRicherAllocationMatrix } from './allocationMatrix.js'
import type { RicherBusinessRepository } from './businessRepository.js'
import type { LegalContract, RicherActor } from './domain.js'
import {
  getLatestWarehousePoolState,
  recordWarehousePoolInbound,
  recordWarehousePoolOutbound,
} from './warehousePoolCostLedger.js'

function createTestPool() {
  const db = newDb()
  const { Pool } = db.adapters.createPg()
  return new Pool()
}

async function initPoolWithLedger(pool: ReturnType<typeof createTestPool>) {
  await ensureCoreSchema(pool)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.warehouse_pool_cost_ledgers (
      id text PRIMARY KEY,
      warehouse_folio_id text NOT NULL,
      product_id text NOT NULL,
      event_type text NOT NULL,
      execution_id text,
      source_contract_id text,
      event_date text NOT NULL,
      currency text NOT NULL,
      tax_basis text NOT NULL,
      qty_delta numeric(18,3) NOT NULL,
      unit_cost numeric(18,6),
      total_cost numeric(18,2),
      running_pool_qty numeric(18,3) NOT NULL DEFAULT 0,
      running_mwac_unit_cost numeric(18,6),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.folio_source_bindings (
      source_table text NOT NULL,
      source_id text NOT NULL,
      folio_record_id text NOT NULL,
      status text NOT NULL DEFAULT 'active'
    );
  `)
  await pool.query(`
    INSERT INTO folio.records (id, kind, code, fields) VALUES
      ('own-1', 'entities', 'FE-000001', '{"全名":"恒伟实创","简称":"恒伟","主体用途":["我方主体"]}'::jsonb),
      ('sup-1', 'entities', 'FE-000002', '{"全名":"南侨食品","简称":"南侨","主体用途":["往来主体"],"往来角色":["供应商"]}'::jsonb),
      ('cust-1', 'entities', 'FE-000003', '{"全名":"正新餐饮","简称":"正新","主体用途":["往来主体"],"往来角色":["客户"]}'::jsonb),
      ('prod-1', 'products', 'FP-000001', '{"产品名称":"起酥油","规格名称":"16 kg/箱","包装单位":"箱","每包装净重":16}'::jsonb),
      ('wh-sh', 'locations', 'FL-000001', '{"仓库名称":"星双耀上海大仓","所在地区":"上海"}'::jsonb);
    INSERT INTO public.folio_source_bindings (source_table, source_id, folio_record_id, status)
    VALUES ('products', 'local-prod-1', 'prod-1', 'active');
  `)
}

const adminActor: RicherActor = {
  authUserId: 'admin-1',
  username: 'admin',
  displayName: 'Admin',
  role: 'admin',
  isPlatformAdmin: true,
  subordinateAccountIds: [],
}

function makeStubRepo(contracts: LegalContract[]): RicherBusinessRepository {
  return {
    listLegalContracts: async () => contracts,
    listExecutions: async () => [],
    listOtherCosts: async () => [],
  } as unknown as RicherBusinessRepository
}

function makeContract(overrides: Partial<LegalContract> & Pick<LegalContract, 'id' | 'folioContractId' | 'direction' | 'contractNumber'>): LegalContract {
  return {
    dealId: null,
    productIds: ['local-prod-1'],
    lines: [],
    contractStructure: 'complete',
    documentNature: 'formal',
    ownEntityId: 'own-1',
    partyId: 'party-1',
    customerTitleId: null,
    currency: 'CNY',
    quantity: '1000',
    quantityUnit: '箱',
    pricingMode: 'unit_price',
    unitPrice: '100.00',
    totalAmount: null,
    taxBasis: 'tax_inclusive',
    taxRate: '13',
    priceBasis: 'delivered',
    paymentDays: 30,
    executionStartDate: '2026-01-01',
    executionEndDate: null,
    directCosts: [],
    signedDate: '2026-01-01',
    effectiveDate: '2026-01-01',
    expiryDate: null,
    status: 'effective',
    entryStatus: 'completed',
    dateStatus: 'active',
    executionStatus: 'executable',
    scheduledLegalEvent: null,
    legalEvents: [],
    executionBases: [],
    amountItems: [],
    currentRevision: 1,
    revisions: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('Warehouse pool MWAC ledger & Richer allocation matrix financial redlines', () => {
  it('computes weighted average cost accurately and returns null when inbound lacks pricing evidence', async () => {
    const pool = createTestPool()
    await initPoolWithLedger(pool)

    // 100 @ 100 + 100 @ 140 => MWAC = 120
    await recordWarehousePoolInbound(pool, {
      warehouseFolioId: 'wh-sh',
      productId: 'local-prod-1',
      eventDate: '2026-03-01',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      qtyIn: 100,
      unitCost: 100,
    })
    await recordWarehousePoolInbound(pool, {
      warehouseFolioId: 'wh-sh',
      productId: 'local-prod-1',
      eventDate: '2026-03-05',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      qtyIn: 100,
      unitCost: 140,
    })

    const state = await getLatestWarehousePoolState(pool, {
      warehouseFolioId: 'wh-sh',
      productId: 'local-prod-1',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
    })
    expect(state?.runningPoolQty).toBe(200)
    expect(state?.runningMwacUnitCost).toBe(120)

    const out = await recordWarehousePoolOutbound(pool, {
      warehouseFolioId: 'wh-sh',
      productId: 'local-prod-1',
      eventDate: '2026-03-10',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      qtyOut: 50,
    })
    expect(out.unitCost).toBe(120)
    expect(out.totalCost).toBe(6000)

    // Unpriced inbound (unitCost: null) MUST poison pool MWAC to null rather than fabricating 0
    await recordWarehousePoolInbound(pool, {
      warehouseFolioId: 'wh-sh',
      productId: 'local-prod-1',
      eventDate: '2026-03-12',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      qtyIn: 50,
      unitCost: null,
    })
    const outMissing = await recordWarehousePoolOutbound(pool, {
      warehouseFolioId: 'wh-sh',
      productId: 'local-prod-1',
      eventDate: '2026-03-15',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      qtyOut: 20,
    })
    expect(outMissing.unitCost).toBeNull()
    expect(outMissing.totalCost).toBeNull()
    expect(outMissing.missingReason).toBeTruthy()
  })

  it('enforces all 3 financial redlines: matched-only margin, null on pending price, and null on cross-currency without FX', async () => {
    const pool = createTestPool()
    await initPoolWithLedger(pool)

    const pCny = await createFolioContract(pool, {
      title: 'CNY 采购',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      currency: 'CNY',
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 1000, agreedUnit: '箱', unitPrice: 100 }],
    })
    const sCny = await createFolioContract(pool, {
      title: 'CNY 销售',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['cust-1'],
      currency: 'CNY',
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 500, agreedUnit: '箱', unitPrice: 150 }],
    })
    const sUsd = await createFolioContract(pool, {
      title: 'USD 销售（未锁汇）',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['cust-1'],
      currency: 'USD',
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 200, agreedUnit: '箱', unitPrice: 30 }],
    })
    const sUnpriced = await createFolioContract(pool, {
      title: '暂定价销售',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['cust-1'],
      currency: 'CNY',
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 200, agreedUnit: '箱', unitPrice: null }],
    })

    // Link 1: CNY -> CNY (200 boxes, margin = 200 * (150 - 100) = 10,000, coverage = 200/500 = 0.4)
    await createFolioContractSupplyLink(pool, {
      purchaseContractId: pCny.id,
      salesContractId: sCny.id,
      productId: 'prod-1',
      deliveryMode: 'direct_ship',
      costSourceMode: 'contract_tier',
      plannedQuantity: 200,
    })
    // Link 2: CNY -> USD without explicitFxRate -> MUST block with fx_rate_required
    await createFolioContractSupplyLink(pool, {
      purchaseContractId: pCny.id,
      salesContractId: sUsd.id,
      productId: 'prod-1',
      deliveryMode: 'direct_ship',
      costSourceMode: 'contract_tier',
      plannedQuantity: 100,
    })
    // Link 3: CNY -> unpriced -> MUST block with pending_price_or_tax
    await createFolioContractSupplyLink(pool, {
      purchaseContractId: pCny.id,
      salesContractId: sUnpriced.id,
      productId: 'prod-1',
      deliveryMode: 'direct_ship',
      costSourceMode: 'contract_tier',
      plannedQuantity: 100,
    })

    const repo = makeStubRepo([
      makeContract({ id: 'rc-p', folioContractId: pCny.id, direction: 'purchase', contractNumber: pCny.code, currency: 'CNY', unitPrice: '100.00' }),
      makeContract({ id: 'rc-s1', folioContractId: sCny.id, direction: 'sale', contractNumber: sCny.code, currency: 'CNY', unitPrice: '150.00' }),
      makeContract({ id: 'rc-s2', folioContractId: sUsd.id, direction: 'sale', contractNumber: sUsd.code, currency: 'USD', unitPrice: '30.00' }),
      makeContract({ id: 'rc-s3', folioContractId: sUnpriced.id, direction: 'sale', contractNumber: sUnpriced.code, currency: 'CNY', unitPrice: null }),
    ])

    const salesView = await buildRicherAllocationMatrix(pool, repo, adminActor, { perspective: 'sales' })
    const rowCny = salesView.rows.find((r) => r.contractId === sCny.id)!
    expect(rowCny.marginStatus).toBe('ok')
    expect(rowCny.estimatedRevenueAmount).toBe(30000)
    expect(rowCny.estimatedPurchaseCostAmount).toBe(20000)
    expect(rowCny.estimatedMarginAmount).toBe(10000)
    expect(rowCny.matchedCoverageRatio).toBeCloseTo(0.4, 3)

    const rowUsd = salesView.rows.find((r) => r.contractId === sUsd.id)!
    expect(rowUsd.marginStatus).toBe('fx_rate_required')
    expect(rowUsd.estimatedMarginAmount).toBeNull()

    const rowUnpriced = salesView.rows.find((r) => r.contractId === sUnpriced.id)!
    expect(rowUnpriced.marginStatus).toBe('pending_price_or_tax')
    expect(rowUnpriced.estimatedMarginAmount).toBeNull()
  })
})
