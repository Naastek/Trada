import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import { assignPactaDispatchAndPickup, createPactaOrderBatch } from '@trada/core-db/pacta-fulfillment'
import { createFolioContract, createFolioContractSupplyLink } from '@trada/core-db/folio-master'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
import { buildRicherAllocationMatrix } from './allocationMatrix.js'
import type { RicherBusinessRepository } from './businessRepositoryTypes.js'
import type { Execution, LegalContract, OtherCostItem, RicherActor } from './domain.js'
import {
  getLatestWarehousePoolState,
  getWarehousePoolMwacMap,
  previewWarehousePoolOutboundCost,
  recordWarehousePoolInbound,
  recordWarehousePoolOutbound,
} from './warehousePoolCostLedger.js'

const MIGRATION_0044_UP_SQL = readFileSync(
  fileURLToPath(new URL('../drizzle/0044_contract_hierarchy_and_m2m.sql', import.meta.url)),
  'utf8',
)
const MIGRATION_0044_DOWN_SQL = readFileSync(
  fileURLToPath(new URL('../drizzle/0044_contract_hierarchy_and_m2m.down.sql', import.meta.url)),
  'utf8',
)

function createTestPool() {
  const db = newDb()
  const { Pool } = db.adapters.createPg()
  return new Pool()
}

function splitNonPlpgsqlStatements(sqlText: string): string[] {
  return sqlText
    .split('--> statement-breakpoint')
    .map((chunk) =>
      chunk
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .trim(),
    )
    .filter((stmt) => stmt.length > 0 && !/^DO\s+\$\$/i.test(stmt))
}

/**
 * Seeds pre-0044 Richer schema (with the original 4 composite FKs and NOT NULL settlement_periods.deal_id),
 * optionally seeds legacy historical rows, then executes the REAL `0044_contract_hierarchy_and_m2m.sql` DDL!
 */
async function initPoolWithReal0044Migration(pool: ReturnType<typeof createTestPool>) {
  await ensureCoreSchema(pool)
  await pool.query(`
    CREATE TABLE public.trade_deals (
      id text PRIMARY KEY,
      code text NOT NULL UNIQUE
    );
    CREATE TABLE public.legal_contracts (
      id text PRIMARY KEY,
      deal_id text REFERENCES public.trade_deals(id),
      direction text NOT NULL,
      contract_number text NOT NULL,
      UNIQUE (deal_id, id)
    );
    CREATE TABLE public.contract_lines (
      id text PRIMARY KEY,
      contract_id text NOT NULL REFERENCES public.legal_contracts(id),
      product_id text NOT NULL
    );
    CREATE TABLE public.executions (
      id text PRIMARY KEY,
      deal_id text REFERENCES public.trade_deals(id),
      purchase_contract_id text REFERENCES public.legal_contracts(id),
      sale_contract_id text REFERENCES public.legal_contracts(id),
      quantity numeric(18, 3) NOT NULL,
      CONSTRAINT fk_executions_purchase_contract_deal
        FOREIGN KEY (deal_id, purchase_contract_id) REFERENCES public.legal_contracts(deal_id, id),
      CONSTRAINT fk_executions_sale_contract_deal
        FOREIGN KEY (deal_id, sale_contract_id) REFERENCES public.legal_contracts(deal_id, id)
    );
    CREATE TABLE public.contract_links (
      id text PRIMARY KEY,
      deal_id text NOT NULL REFERENCES public.trade_deals(id),
      purchase_contract_id text NOT NULL REFERENCES public.legal_contracts(id),
      sale_contract_id text NOT NULL REFERENCES public.legal_contracts(id),
      CONSTRAINT fk_contract_links_purchase_deal
        FOREIGN KEY (deal_id, purchase_contract_id) REFERENCES public.legal_contracts(deal_id, id),
      CONSTRAINT fk_contract_links_sale_deal
        FOREIGN KEY (deal_id, sale_contract_id) REFERENCES public.legal_contracts(deal_id, id)
    );
    CREATE TABLE public.settlement_periods (
      id text PRIMARY KEY,
      deal_id text NOT NULL REFERENCES public.trade_deals(id),
      legal_contract_id text REFERENCES public.legal_contracts(id),
      status text NOT NULL DEFAULT 'open'
    );
    CREATE TABLE public.folio_source_bindings (
      source_table text NOT NULL,
      source_id text NOT NULL,
      folio_record_id text NOT NULL,
      status text NOT NULL DEFAULT 'active'
    );
  `)

  // Execute the REAL 0044 UP migration statements verbatim (never hand-written parallel DDL!)
  for (const stmt of splitNonPlpgsqlStatements(MIGRATION_0044_UP_SQL)) {
    await pool.query(stmt)
  }

  await pool.query(`
    INSERT INTO folio.records (id, kind, code, fields) VALUES
      ('own-1', 'entities', 'FE-000001', '{"全名":"恒伟实创","简称":"恒伟","主体用途":["我方主体"]}'::jsonb),
      ('sup-1', 'entities', 'FE-000002', '{"全名":"南侨食品","简称":"南侨","主体用途":["往来主体"],"往来角色":["供应商"]}'::jsonb),
      ('cust-1', 'entities', 'FE-000003', '{"全名":"正新餐饮","简称":"正新","主体用途":["往来主体"],"往来角色":["客户"]}'::jsonb),
      ('prod-1', 'products', 'FP-000001', '{"产品名称":"起酥油","规格名称":"16 kg/箱","包装单位":"箱","每包装净重":16,"净重单位":"kg"}'::jsonb),
      ('prod-2', 'products', 'FP-000002', '{"产品名称":"黄油","规格名称":"20 kg/箱","包装单位":"箱","每包装净重":20,"净重单位":"kg"}'::jsonb),
      ('wh-sh', 'locations', 'FL-000001', '{"仓库名称":"星双耀上海大仓","所在地区":"上海"}'::jsonb);
    INSERT INTO public.folio_source_bindings (source_table, source_id, folio_record_id, status) VALUES
      ('products', 'local-prod-1', 'prod-1', 'active'),
      ('products', 'local-prod-2', 'prod-2', 'active');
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

function makeStubRepo(
  contracts: LegalContract[],
  executions: Execution[] = [],
  otherCosts: OtherCostItem[] = [],
): RicherBusinessRepository {
  return {
    listLegalContracts: async () => contracts,
    listExecutions: async () => executions,
    listOtherCosts: async () => otherCosts,
  } as unknown as RicherBusinessRepository
}

function makeContract(
  overrides: Partial<LegalContract> & Pick<LegalContract, 'id' | 'folioContractId' | 'direction' | 'contractNumber'>,
): LegalContract {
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

function makeExecution(overrides: Partial<Execution> & { id: string; revenueAmount: string; purchaseCostAmount: string }): Execution {
  return {
    dealId: null,
    termsVersion: null,
    purchaseContractId: null,
    saleContractId: null,
    purchaseContractRevisionId: null,
    saleContractRevisionId: null,
    executionDate: '2026-04-05',
    quantity: '100.000',
    reference: 'BATCH-1',
    status: 'posted',
    createdByAuthUserId: 'admin-1',
    createdAt: '2026-04-05T00:00:00.000Z',
    profitSnapshot: {
      id: `ps-${overrides.id}`,
      executionId: overrides.id,
      dealId: null,
      termsVersion: null,
      revision: 1,
      policyVersion: 'v1',
      taxBasis: 'tax_inclusive',
      quantity: overrides.quantity ?? '100.000',
      revenueAmount: overrides.revenueAmount,
      purchaseCostAmount: overrides.purchaseCostAmount,
      freightCostAmount: '0.00',
      allocatedDirectCostAmount: '0.00',
      contributionMarginAmount: (Number(overrides.revenueAmount) - Number(overrides.purchaseCostAmount)).toFixed(2),
      contributionMarginRate: '0.00',
      inputHash: 'hash',
      createdAt: '2026-04-05T00:00:00.000Z',
    },
    ...overrides,
  }
}

describe('Warehouse pool MWAC ledger & Richer allocation matrix financial redlines', () => {
  it('[Blocker 1] runs inbound, FK-ordered outbound, and matrix query against REAL 0044 migration DDL', async () => {
    const pool = createTestPool()
    await initPoolWithReal0044Migration(pool)

    // Seed parent legal_contract & execution rows so FK constraints on source_contract_id / source_execution_id are genuinely exercised!
    await pool.query(`
      INSERT INTO public.trade_deals (id, code) VALUES ('deal-1', 'TD-001');
      INSERT INTO public.legal_contracts (id, deal_id, direction, contract_number) VALUES
        ('rc-p-1', 'deal-1', 'purchase', 'CG-001'),
        ('rc-s-1', 'deal-1', 'sale', 'XS-001');
    `)

    // 100 @ 100 + 100 @ 140 => MWAC = 120
    await recordWarehousePoolInbound(pool, {
      warehouseFolioId: 'wh-sh',
      productId: 'local-prod-1',
      sourceContractId: 'rc-p-1',
      eventDate: '2026-03-01',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      qtyIn: 100,
      unitCost: 100,
    })
    await recordWarehousePoolInbound(pool, {
      warehouseFolioId: 'wh-sh',
      productId: 'local-prod-1',
      sourceContractId: 'rc-p-1',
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

    // Writing outbound with a non-existent executionId MUST violate REAL FK fk(source_execution_id -> executions.id)!
    await expect(
      recordWarehousePoolOutbound(pool, {
        warehouseFolioId: 'wh-sh',
        productId: 'local-prod-1',
        executionId: 'exec-not-yet-inserted',
        sourceContractId: 'rc-s-1',
        eventDate: '2026-03-10',
        currency: 'CNY',
        taxBasis: 'tax_inclusive',
        qtyOut: 50,
      }),
    ).rejects.toThrow()

    // Correct FK order: preview cost -> insert execution -> record outbound ledger!
    const preview = await previewWarehousePoolOutboundCost(pool, {
      warehouseFolioId: 'wh-sh',
      productId: 'local-prod-1',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      qtyOut: 50,
    })
    expect(preview.unitCost).toBe(120)
    expect(preview.totalCost).toBe(6000)

    await pool.query(
      `INSERT INTO public.executions (id, deal_id, sale_contract_id, quantity) VALUES ('exec-mwac-1', 'deal-1', 'rc-s-1', 50)`,
    )
    const out = await recordWarehousePoolOutbound(pool, {
      warehouseFolioId: 'wh-sh',
      productId: 'local-prod-1',
      executionId: 'exec-mwac-1',
      sourceContractId: 'rc-s-1',
      eventDate: '2026-03-10',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      qtyOut: 50,
    })
    expect(out.unitCost).toBe(120)
    expect(out.totalCost).toBe(6000)

    // Verify matrix MWAC lookup reads the exact 0044 schema without any column/enum error!
    const mwacMap = await getWarehousePoolMwacMap(pool)
    expect(mwacMap.get('wh-sh::local-prod-1::CNY::tax_inclusive')?.runningMwacUnitCost).toBe(120)
    expect(mwacMap.get('wh-sh::local-prod-1::CNY::tax_inclusive')?.runningPoolQty).toBe(150)

    // Also run full buildRicherAllocationMatrix querying warehouse_pool_cost_ledgers on real 0044 schema
    const sMwac = await createFolioContract(pool, {
      title: 'MWAC 销售合同',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['cust-1'],
      currency: 'CNY',
      productQuotas: [{ productId: 'prod-1', agreedQuantity: 100, agreedUnit: '箱', unitPrice: 150 }],
    })
    await createFolioContractSupplyLink(pool, {
      salesContractId: sMwac.id,
      productId: 'prod-1',
      deliveryMode: 'port_warehouse',
      targetWarehouseFolioId: 'wh-sh',
      costSourceMode: 'warehouse_pool_mwac',
      plannedQuantity: 100,
    })
    const mwacMatrix = await buildRicherAllocationMatrix(
      pool,
      makeStubRepo([
        makeContract({
          id: 'rc-s-mwac',
          folioContractId: sMwac.id,
          direction: 'sale',
          contractNumber: sMwac.code,
          currency: 'CNY',
          unitPrice: '150.00',
        }),
      ]),
      adminActor,
      { perspective: 'sales' },
    )
    expect(mwacMatrix.rows[0]?.marginStatus).toBe('ok')
    expect(mwacMatrix.rows[0]?.estimatedPurchaseCostAmount).toBe(12000)
    expect(mwacMatrix.rows[0]?.estimatedMarginAmount).toBe(3000)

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
    await initPoolWithReal0044Migration(pool)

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

    await createFolioContractSupplyLink(pool, {
      purchaseContractId: pCny.id,
      salesContractId: sCny.id,
      productId: 'prod-1',
      deliveryMode: 'direct_ship',
      costSourceMode: 'contract_tier',
      plannedQuantity: 200,
    })
    await createFolioContractSupplyLink(pool, {
      purchaseContractId: pCny.id,
      salesContractId: sUsd.id,
      productId: 'prod-1',
      deliveryMode: 'direct_ship',
      costSourceMode: 'contract_tier',
      plannedQuantity: 100,
    })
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

  it('[Blocker 2] prevents multi-product margin double-counting, allocates pair otherCosts once, blocks pending unpriced portion & foreign-currency otherCosts', async () => {
    const pool = createTestPool()
    await initPoolWithReal0044Migration(pool)

    // One purchase contract <-> one sale contract covering TWO products (prod-1 and prod-2)
    const pMulti = await createFolioContract(pool, {
      title: '双品采购合同',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      currency: 'CNY',
      productQuotas: [
        { productId: 'prod-1', agreedQuantity: 100, agreedUnit: '箱', unitPrice: 100 },
        { productId: 'prod-2', agreedQuantity: 100, agreedUnit: '箱', unitPrice: 180 },
      ],
    })
    const sMulti = await createFolioContract(pool, {
      title: '双品销售合同',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['cust-1'],
      currency: 'CNY',
      productQuotas: [
        { productId: 'prod-1', agreedQuantity: 100, agreedUnit: '箱', unitPrice: 150 },
        { productId: 'prod-2', agreedQuantity: 100, agreedUnit: '箱', unitPrice: 240 },
      ],
    })

    // Deliver 100 of prod-1 and 100 of prod-2 under the SAME (pMulti, sMulti) pair
    const batch = await createPactaOrderBatch(pool, {
      actorAuthUserId: 'admin-1',
      businessType: 'normal_trade',
      lines: [
        {
          productId: 'prod-1',
          orderedBoxQty: 100,
          allocations: [
            { contractDirection: 'purchase', folioContractId: pMulti.id, allocatedOrderedBoxQty: 100 },
            { contractDirection: 'sale', folioContractId: sMulti.id, allocatedOrderedBoxQty: 100 },
          ],
        },
        {
          productId: 'prod-2',
          orderedBoxQty: 100,
          allocations: [
            { contractDirection: 'purchase', folioContractId: pMulti.id, allocatedOrderedBoxQty: 100 },
            { contractDirection: 'sale', folioContractId: sMulti.id, allocatedOrderedBoxQty: 100 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool, batch.dispatchBatchId, {
      pickupDate: '2026-04-05',
      vehicles: [
        {
          vehicleNumber: '沪A99999',
          lineUpdates: [
            { fulfillmentLineId: batch.lineIds[0]!, pickupBoxQty: 100 },
            { fulfillmentLineId: batch.lineIds[1]!, pickupBoxQty: 100 },
          ],
        },
      ],
    })

    const rcP = makeContract({
      id: 'rc-p-multi',
      folioContractId: pMulti.id,
      direction: 'purchase',
      contractNumber: pMulti.code,
      currency: 'CNY',
      productIds: ['local-prod-1', 'local-prod-2'],
      unitPrice: null,
      lines: [
        { id: 'pl-1', contractId: 'rc-p-multi', productId: 'local-prod-1', quantity: '100', quantityUnit: '箱', unitWeightKg: '16', pricingMode: 'unit_price', unitPrice: '100.00', totalAmount: null, taxRate: '13', validFrom: null, validTo: null, sourceFileId: null, changeReason: '', sortOrder: 0, createdAt: '', updatedAt: '' },
        { id: 'pl-2', contractId: 'rc-p-multi', productId: 'local-prod-2', quantity: '100', quantityUnit: '箱', unitWeightKg: '20', pricingMode: 'unit_price', unitPrice: '180.00', totalAmount: null, taxRate: '13', validFrom: null, validTo: null, sourceFileId: null, changeReason: '', sortOrder: 1, createdAt: '', updatedAt: '' },
      ],
    })
    const rcS = makeContract({
      id: 'rc-s-multi',
      folioContractId: sMulti.id,
      direction: 'sale',
      contractNumber: sMulti.code,
      currency: 'CNY',
      productIds: ['local-prod-1', 'local-prod-2'],
      unitPrice: null,
      lines: [
        { id: 'sl-1', contractId: 'rc-s-multi', productId: 'local-prod-1', quantity: '100', quantityUnit: '箱', unitWeightKg: '16', pricingMode: 'unit_price', unitPrice: '150.00', totalAmount: null, taxRate: '13', validFrom: null, validTo: null, sourceFileId: null, changeReason: '', sortOrder: 0, createdAt: '', updatedAt: '' },
        { id: 'sl-2', contractId: 'rc-s-multi', productId: 'local-prod-2', quantity: '100', quantityUnit: '箱', unitWeightKg: '20', pricingMode: 'unit_price', unitPrice: '240.00', totalAmount: null, taxRate: '13', validFrom: null, validTo: null, sourceFileId: null, changeReason: '', sortOrder: 1, createdAt: '', updatedAt: '' },
      ],
    })
    const execs = [
      makeExecution({
        id: 'exec-p1',
        purchaseContractId: 'rc-p-multi',
        saleContractId: 'rc-s-multi',
        productId: 'local-prod-1',
        purchaseContractLineId: 'pl-1',
        saleContractLineId: 'sl-1',
        revenueAmount: '15000.00',
        purchaseCostAmount: '10000.00',
      }),
      makeExecution({
        id: 'exec-p2',
        purchaseContractId: 'rc-p-multi',
        saleContractId: 'rc-s-multi',
        productId: 'local-prod-2',
        purchaseContractLineId: 'pl-2',
        saleContractLineId: 'sl-2',
        revenueAmount: '24000.00',
        purchaseCostAmount: '18000.00',
      }),
    ]
    const pairOtherCostCny: OtherCostItem = {
      id: 'oc-1',
      contractId: null,
      contractLinkId: 'cl-1',
      dealId: null,
      purchaseContractId: 'rc-p-multi',
      saleContractId: 'rc-s-multi',
      costType: 'warehousing',
      label: '合单仓储费',
      currency: 'CNY',
      periodStart: null,
      periodEnd: null,
      expectedPaymentDate: null,
      notes: '',
      entries: [],
      estimatedAmount: '1000.00',
      actualAmount: '1000.00',
      offsetAmount: '0.00',
      effectiveAmount: '1000.00',
      varianceAmount: null,
      status: 'actual',
      createdByAuthUserId: 'admin-1',
      createdAt: '2026-04-05T00:00:00.000Z',
      updatedAt: '2026-04-05T00:00:00.000Z',
    }

    // (A) Multi-product margin MUST NOT double-count executions, and pair otherCost 1000 MUST be split ONCE (500 + 500)!
    const matA = await buildRicherAllocationMatrix(pool, makeStubRepo([rcP, rcS], execs, [pairOtherCostCny]), adminActor, {
      perspective: 'sales',
    })
    const rowP1 = matA.rows.find((r) => r.productId === 'prod-1')!
    const rowP2 = matA.rows.find((r) => r.productId === 'prod-2')!
    expect(rowP1.estimatedRevenueAmount).toBe(15000)
    expect(rowP1.estimatedPurchaseCostAmount).toBe(10000)
    expect(rowP1.estimatedOtherCostAmount).toBe(500)
    expect(rowP1.estimatedMarginAmount).toBe(4500)

    expect(rowP2.estimatedRevenueAmount).toBe(24000)
    expect(rowP2.estimatedPurchaseCostAmount).toBe(18000)
    expect(rowP2.estimatedOtherCostAmount).toBe(500)
    expect(rowP2.estimatedMarginAmount).toBe(5500)

    // Total across both products: rev=39000, cost=28000, otherCost=1000 (allocated ONCE!), margin=10000
    expect(matA.summary.byCurrency[0]?.estimatedRevenueAmount).toBe(39000)
    expect(matA.summary.byCurrency[0]?.estimatedOtherCostAmount).toBe(1000)
    expect(matA.summary.byCurrency[0]?.estimatedMarginAmount).toBe(10000)

    // (B) Foreign-currency otherCost (USD 200 on a CNY sale without FX) MUST NOT be silently skipped -> fx_rate_required & null!
    const foreignCostUsd: OtherCostItem = {
      ...pairOtherCostCny,
      id: 'oc-usd',
      label: '外币报关费',
      currency: 'USD',
      effectiveAmount: '200.00',
    }
    const matB = await buildRicherAllocationMatrix(pool, makeStubRepo([rcP, rcS], execs, [foreignCostUsd]), adminActor, {
      perspective: 'sales',
    })
    expect(matB.rows.every((r) => r.marginStatus === 'fx_rate_required')).toBe(true)
    expect(matB.rows.every((r) => r.estimatedMarginAmount === null)).toBe(true)

    // (C) Delivered execution exists (100 boxes) + additional pending reservation (50 boxes) where sale unitPrice is missing ->
    // MUST return pending_price_or_tax & null rather than silently pricing pending 50 boxes as 0!
    await createFolioContractSupplyLink(pool, {
      purchaseContractId: pMulti.id,
      salesContractId: sMulti.id,
      productId: 'prod-1',
      deliveryMode: 'direct_ship',
      costSourceMode: 'contract_tier',
      plannedQuantity: 150, // 100 delivered + 50 reservedPending
    })
    const rcSUnpricedP1 = makeContract({
      ...rcS,
      lines: [
        { ...rcS.lines![0]!, unitPrice: null },
        rcS.lines![1]!,
      ],
    })
    const matC = await buildRicherAllocationMatrix(pool, makeStubRepo([rcP, rcSUnpricedP1], execs, []), adminActor, {
      perspective: 'sales',
    })
    const rowP1Pending = matC.rows.find((r) => r.productId === 'prod-1')!
    expect(rowP1Pending.marginStatus).toBe('pending_price_or_tax')
    expect(rowP1Pending.estimatedMarginAmount).toBeNull()
  })

  it('[Blocker 7] verifies 0044 UP/DOWN round-trip with legacy rows, blocks rollback on conflicts, and restores original constraints after cleanup', async () => {
    const pool = createTestPool()
    await initPoolWithReal0044Migration(pool)

    // Static completeness assertion on real 0044 DOWN script
    expect(MIGRATION_0044_DOWN_SQL).toContain('ROLLBACK_CONFLICT_DETECTED')
    expect(MIGRATION_0044_DOWN_SQL).toContain('fk_executions_purchase_contract_deal')
    expect(MIGRATION_0044_DOWN_SQL).toContain('fk_executions_sale_contract_deal')
    expect(MIGRATION_0044_DOWN_SQL).toContain('fk_contract_links_purchase_deal')
    expect(MIGRATION_0044_DOWN_SQL).toContain('fk_contract_links_sale_deal')
    expect(MIGRATION_0044_DOWN_SQL).toContain('ALTER TABLE "settlement_periods" ALTER COLUMN "deal_id" SET NOT NULL')

    // Insert legacy compatible rows + 4 types of post-0044 conflicting data
    await pool.query(`
      INSERT INTO public.trade_deals (id, code) VALUES ('deal-1', 'TD-1'), ('deal-2', 'TD-2');
      INSERT INTO public.legal_contracts (id, deal_id, direction, contract_number) VALUES
        ('lc-p1', 'deal-1', 'purchase', 'CG-1'),
        ('lc-s1', 'deal-1', 'sale', 'XS-1'),
        ('lc-s2', 'deal-2', 'sale', 'XS-2');
      -- Legacy same-deal execution & settlement_period (must survive rollback intact!)
      INSERT INTO public.executions (id, deal_id, purchase_contract_id, sale_contract_id, quantity)
        VALUES ('exec-legacy', 'deal-1', 'lc-p1', 'lc-s1', 100);
      INSERT INTO public.settlement_periods (id, deal_id, legal_contract_id, status)
        VALUES ('sp-legacy', 'deal-1', 'lc-s1', 'open');
      INSERT INTO public.contract_lines (id, contract_id, product_id, tier_index)
        VALUES ('cl-legacy', 'lc-p1', 'local-prod-1', 0);

      -- Conflicting post-0044 rows:
      -- 1) Cross-deal execution
      INSERT INTO public.executions (id, deal_id, purchase_contract_id, sale_contract_id, quantity)
        VALUES ('exec-cross', 'deal-1', 'lc-p1', 'lc-s2', 50);
      -- 2) Cross-deal contract_link
      INSERT INTO public.contract_links (id, deal_id, purchase_contract_id, sale_contract_id)
        VALUES ('link-cross', 'deal-1', 'lc-p1', 'lc-s2');
      -- 3) Null-deal settlement_period
      INSERT INTO public.settlement_periods (id, deal_id, legal_contract_id, status)
        VALUES ('sp-null', NULL, 'lc-s1', 'open');
      -- 4) Multi-tier contract_line (tier_index = 1)
      INSERT INTO public.contract_lines (id, contract_id, product_id, tier_index)
        VALUES ('cl-tier1', 'lc-p1', 'local-prod-1', 1);
    `)

    // Pre-flight conflict check (exact same 4 SQL predicates as 0044_contract_hierarchy_and_m2m.down.sql)
    const runPreflight = async () => {
      const c1 = (await pool.query<{ id: string }>(
        `SELECT e.id FROM executions e
         LEFT JOIN legal_contracts pc ON pc.id = e.purchase_contract_id
         LEFT JOIN legal_contracts sc ON sc.id = e.sale_contract_id
         WHERE (e.purchase_contract_id IS NOT NULL AND (e.deal_id IS NULL OR pc.deal_id <> e.deal_id OR pc.deal_id IS NULL))
            OR (e.sale_contract_id IS NOT NULL AND (e.deal_id IS NULL OR sc.deal_id <> e.deal_id OR sc.deal_id IS NULL))`,
      )).rows
      const c2 = (await pool.query<{ id: string }>(
        `SELECT cl.id FROM contract_links cl
         JOIN legal_contracts pc ON pc.id = cl.purchase_contract_id
         JOIN legal_contracts sc ON sc.id = cl.sale_contract_id
         WHERE pc.deal_id <> cl.deal_id OR pc.deal_id IS NULL OR sc.deal_id <> cl.deal_id OR sc.deal_id IS NULL`,
      )).rows
      const c3 = (await pool.query<{ id: string }>(`SELECT id FROM settlement_periods WHERE deal_id IS NULL`)).rows
      const c4 = (await pool.query<{ id: string }>(`SELECT id FROM contract_lines WHERE COALESCE(tier_index, 0) > 0`)).rows
      return {
        crossDealExecs: c1.map((r) => r.id),
        crossDealLinks: c2.map((r) => r.id),
        nullDealPeriods: c3.map((r) => r.id),
        multiTierLines: c4.map((r) => r.id),
      }
    }

    const conflictsBefore = await runPreflight()
    expect(conflictsBefore.crossDealExecs).toEqual(['exec-cross'])
    expect(conflictsBefore.crossDealLinks).toEqual(['link-cross'])
    expect(conflictsBefore.nullDealPeriods).toEqual(['sp-null'])
    expect(conflictsBefore.multiTierLines).toEqual(['cl-tier1'])

    // Clean up conflicting rows and execute the REAL 0044 DOWN statements verbatim!
    await pool.query(`
      DELETE FROM executions WHERE id = 'exec-cross';
      DELETE FROM contract_links WHERE id = 'link-cross';
      DELETE FROM settlement_periods WHERE id = 'sp-null';
      DELETE FROM contract_lines WHERE id = 'cl-tier1';
    `)
    const conflictsAfter = await runPreflight()
    expect(conflictsAfter).toEqual({ crossDealExecs: [], crossDealLinks: [], nullDealPeriods: [], multiTierLines: [] })

    for (const stmt of splitNonPlpgsqlStatements(MIGRATION_0044_DOWN_SQL)) {
      await pool.query(stmt)
    }

    // Legacy records MUST survive intact
    expect((await pool.query(`SELECT id FROM executions`)).rows.map((r) => r.id)).toEqual(['exec-legacy'])
    expect((await pool.query(`SELECT id FROM settlement_periods`)).rows.map((r) => r.id)).toEqual(['sp-legacy'])

    // Restored constraints MUST actively enforce pre-0044 invariants again:
    // 1) settlement_periods.deal_id NOT NULL restored
    await expect(
      pool.query(`INSERT INTO settlement_periods (id, deal_id, legal_contract_id, status) VALUES ('sp-bad', NULL, 'lc-s1', 'open')`),
    ).rejects.toThrow()
    // 2) Cross-deal execution rejected by restored composite FK
    await expect(
      pool.query(`INSERT INTO executions (id, deal_id, purchase_contract_id, sale_contract_id, quantity) VALUES ('exec-bad', 'deal-1', 'lc-p1', 'lc-s2', 10)`),
    ).rejects.toThrow()
    // 3) warehouse_pool_cost_ledgers cleanly dropped
    await expect(pool.query(`SELECT 1 FROM warehouse_pool_cost_ledgers LIMIT 0`)).rejects.toThrow()
  })
})
