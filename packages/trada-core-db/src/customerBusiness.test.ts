import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import type { Pool } from 'pg'
import { ensureCoreSchema, ensurePactaCoreSchema } from './sequences.js'
import {
  clearCoreSchemaCache,
  safeCoreTableColumns,
  safeCoreTableExists,
} from './businessCosts.js'
import { createFolioContract } from './contracts.js'
import { createFolioContractSupplyLink } from './supplyLinks.js'
import { createPactaOrderBatch } from './pacta.js'
import {
  computeContractAgreedTon,
  computeContractTaxInclusiveAmountFen,
  computeCustomerShareSummary,
  summarizePanoramaCosts,
} from './customerBusinessMath.js'
import {
  queryCustomerBusinessCosts,
  queryCustomerBusinessCustomers,
  queryCustomerBusinessOrders,
  queryCustomerBusinessWorkspace,
} from './customerBusiness.js'
import {
  queryCustomerBusinessLineage,
  queryCustomerBusinessLineageOptions,
} from './customerBusinessLineage.js'
import {
  ALL_CUSTOMERS_KEY,
  PENDING_ATTRIBUTION_BUCKET_KEY,
  STOCKPILE_PURCHASE_BUCKET_KEY,
  UNGROUPED_SUB_BUSINESS_ID,
} from './customerBusinessTypes.js'

describe('Customer Business Panorama math (Redline #1)', () => {
  it('excludes purchase contracts, pure frameworks, and override addendums while adding incremental addendums and ungrouped sales', () => {
    const result = computeCustomerShareSummary(
      [
        // Main sale contract in Deal A: 100 tons, 1000.00 CNY
        {
          folioContractId: 'sale-main',
          subBusinessId: 'deal-a',
          subBusinessName: '薯条业务',
          isVirtualSubBusiness: false,
          contractKind: 'sale',
          documentNature: 'formal',
          addendumMode: null,
          parentContractId: null,
          agreedTon: 100,
          isFrameworkUnlimited: false,
          currency: 'CNY',
          taxInclusiveAmountFen: 100_000n,
        },
        // Override addendum on sale-main: must NOT double-count onto parent
        {
          folioContractId: 'sale-override',
          subBusinessId: 'deal-a',
          subBusinessName: '薯条业务',
          isVirtualSubBusiness: false,
          contractKind: 'sale',
          documentNature: 'addendum',
          addendumMode: 'override',
          parentContractId: 'sale-main',
          agreedTon: 100,
          isFrameworkUnlimited: false,
          currency: 'CNY',
          taxInclusiveAmountFen: 100_000n,
        },
        // Incremental addendum on sale-main: MUST add +20 tons & +200.00 CNY
        {
          folioContractId: 'sale-inc',
          subBusinessId: 'deal-a',
          subBusinessName: '薯条业务',
          isVirtualSubBusiness: false,
          contractKind: 'sale',
          documentNature: 'addendum',
          addendumMode: 'incremental',
          parentContractId: 'sale-main',
          agreedTon: 20,
          isFrameworkUnlimited: false,
          currency: 'CNY',
          taxInclusiveAmountFen: 20_000n,
        },
        // Pure unlimited framework contract: excluded
        {
          folioContractId: 'sale-fw',
          subBusinessId: 'deal-a',
          subBusinessName: '薯条业务',
          isVirtualSubBusiness: false,
          contractKind: 'sale',
          documentNature: 'framework',
          addendumMode: null,
          parentContractId: null,
          agreedTon: null,
          isFrameworkUnlimited: true,
          currency: 'CNY',
          taxInclusiveAmountFen: null,
        },
        // Purchase contract in Deal A: NEVER enters sales denominator
        {
          folioContractId: 'buy-a',
          subBusinessId: 'deal-a',
          subBusinessName: '薯条业务',
          isVirtualSubBusiness: false,
          contractKind: 'purchase',
          documentNature: 'formal',
          addendumMode: null,
          parentContractId: null,
          agreedTon: 500,
          isFrameworkUnlimited: false,
          currency: 'CNY',
          taxInclusiveAmountFen: 999_999n,
        },
        // Ungrouped sale contract: 80 tons, USD 500.00 (multi-currency bar!)
        {
          folioContractId: 'sale-ungrouped',
          subBusinessId: UNGROUPED_SUB_BUSINESS_ID,
          subBusinessName: '未归组合同',
          isVirtualSubBusiness: true,
          contractKind: 'sale',
          documentNature: 'formal',
          addendumMode: null,
          parentContractId: null,
          agreedTon: 80,
          isFrameworkUnlimited: false,
          currency: 'USD',
          taxInclusiveAmountFen: 50_000n,
        },
        // Missing net weight & missing price sale contract in Deal B: must NOT coerce null to 0
        {
          folioContractId: 'sale-missing',
          subBusinessId: 'deal-b',
          subBusinessName: '起酥油业务',
          isVirtualSubBusiness: false,
          contractKind: 'sale',
          documentNature: 'formal',
          addendumMode: null,
          parentContractId: null,
          agreedTon: null,
          isFrameworkUnlimited: false,
          currency: null,
          taxInclusiveAmountFen: null,
        },
      ],
      [
        { id: 'deal-a', name: '薯条业务', isVirtual: false },
        { id: 'deal-b', name: '起酥油业务', isVirtual: false },
        { id: UNGROUPED_SUB_BUSINESS_ID, name: '未归组合同', isVirtual: true },
      ],
    )

    // Eligibility checks
    expect(result.eligibility.get('sale-override')?.included).toBe(false)
    expect(result.eligibility.get('sale-inc')?.included).toBe(true)
    expect(result.eligibility.get('sale-fw')?.included).toBe(false)
    expect(result.eligibility.get('buy-a')?.included).toBe(false)

    // Tonnage denominator: 100 + 20 (deal-a) + 80 (ungrouped) = 200 tons; missing = 1 (sale-missing)
    expect(result.shareSummary.tonnage.totalTon).toBe(200)
    expect(result.shareSummary.tonnage.coveredCount).toBe(3)
    expect(result.shareSummary.tonnage.missingCount).toBe(1)
    expect(result.bySubBusiness.get('deal-a')?.saleTon).toBe(120)
    expect(result.bySubBusiness.get('deal-a')?.saleTonSharePercent).toBe(60)
    expect(result.bySubBusiness.get(UNGROUPED_SUB_BUSINESS_ID)?.saleTon).toBe(80)
    expect(result.bySubBusiness.get(UNGROUPED_SUB_BUSINESS_ID)?.saleTonSharePercent).toBe(40)
    expect(result.bySubBusiness.get('deal-b')?.saleTon).toBeNull()
    expect(result.bySubBusiness.get('deal-b')?.saleTonSharePercent).toBeNull()

    // Multi-currency tax-inclusive bars: CNY 1200.00 (100% deal-a) and USD 500.00 (100% ungrouped), NEVER mixed!
    expect(result.shareSummary.currencies).toHaveLength(2)
    expect(result.shareSummary.currencies[0]).toEqual({
      currency: 'CNY',
      totalAmount: '1200.00',
      coveredCount: 2,
      segments: [{ subBusinessId: 'deal-a', name: '薯条业务', amount: '1200.00', sharePercent: 100, isVirtual: false }],
    })
    expect(result.shareSummary.currencies[1]).toEqual({
      currency: 'USD',
      totalAmount: '500.00',
      coveredCount: 1,
      segments: [
        { subBusinessId: UNGROUPED_SUB_BUSINESS_ID, name: '未归组合同', amount: '500.00', sharePercent: 100, isVirtual: true },
      ],
    })
    expect(result.shareSummary.amountMissingCount).toBe(1)
  })

  it('computes exact BigInt tax-inclusive amounts from tax-exclusive lines and refuses missing net weight without guessing', () => {
    const tonMissing = computeContractAgreedTon({
      folioContractId: 'c1',
      contractKind: 'sale',
      documentNature: 'formal',
      addendumMode: null,
      parentContractId: null,
      currency: 'CNY',
      totalAmount: 10000,
      taxBasis: 'tax_inclusive',
      taxRate: 13,
      lines: [
        {
          productId: 'p1',
          agreedQuantity: 500,
          agreedUnit: '箱',
          unitWeightKg: null,
          agreedQtyTon: null,
          pricingMode: 'unit_price',
          unitPrice: 20,
          lineTotalAmount: null,
          taxBasis: 'tax_inclusive',
          taxRate: 13,
          productMasterUnitWeightKg: null,
        },
      ],
    })
    expect(tonMissing.agreedTon).toBeNull()
    expect(tonMissing.tonMissingReason).toContain('缺净重')

    const amtTaxExcl = computeContractTaxInclusiveAmountFen({
      folioContractId: 'c2',
      contractKind: 'sale',
      documentNature: 'formal',
      addendumMode: null,
      parentContractId: null,
      currency: 'USD',
      totalAmount: null,
      taxBasis: 'tax_exclusive',
      taxRate: 13,
      lines: [
        {
          productId: 'p1',
          agreedQuantity: 100,
          agreedUnit: '吨',
          unitWeightKg: null,
          agreedQtyTon: 100,
          pricingMode: 'unit_price',
          unitPrice: '100.00',
          lineTotalAmount: null,
          taxBasis: 'tax_exclusive',
          taxRate: 13,
        },
      ],
    })
    // 100 * 100 * 1.13 = 11300.00 USD
    expect(amtTaxExcl.currency).toBe('USD')
    expect(amtTaxExcl.amountText).toBe('11300.00')
    expect(amtTaxExcl.amountFen).toBe(1_130_000n)
  })

  it('summarizes costs strictly by borneBy and ISO currency without mixing currencies', () => {
    const summary = summarizePanoramaCosts([
      { borneBy: 'company', currency: 'CNY', scopedAmount: '1200.50' },
      { borneBy: 'company', currency: 'CNY', scopedAmount: '300.25' },
      { borneBy: 'company', currency: 'USD', scopedAmount: '80.00' },
      { borneBy: 'customer', currency: 'CNY', scopedAmount: '500.00' },
      { borneBy: 'company', currency: 'CNY', scopedAmount: null },
    ])
    expect(summary).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '1500.75', itemCount: 2 },
      { borneBy: 'company', currency: 'USD', totalScopedAmount: '80.00', itemCount: 1 },
      { borneBy: 'customer', currency: 'CNY', totalScopedAmount: '500.00', itemCount: 1 },
    ])
  })
})

describe('Customer Business Panorama DB queries (4-source union, folio_source_bindings, scope & masking)', () => {
  async function createFixturePool() {
    const db = newDb()
    const { Pool: MemPool } = db.adapters.createPg()
    const pool = new MemPool() as unknown as Pool
    await ensureCoreSchema(pool)
    await ensurePactaCoreSchema(pool)

    await pool.query(`
      CREATE TABLE IF NOT EXISTS public.customer_groups (id text PRIMARY KEY, name text NOT NULL, status text DEFAULT 'active');
      CREATE TABLE IF NOT EXISTS public.parties (id text PRIMARY KEY, name text NOT NULL, customer_group_id text, status text DEFAULT 'active');
      CREATE TABLE IF NOT EXISTS public.own_entities (id text PRIMARY KEY, name text NOT NULL, short_name text, status text DEFAULT 'active');
      CREATE TABLE IF NOT EXISTS public.folio_source_bindings (
        id text PRIMARY KEY, source_table text NOT NULL, source_id text NOT NULL, folio_record_id text NOT NULL,
        field_bindings jsonb DEFAULT '{}'::jsonb, record_versions jsonb DEFAULT '{}'::jsonb, status text DEFAULT 'active'
      );
      CREATE TABLE IF NOT EXISTS public.trade_deals (
        id text PRIMARY KEY, code text NOT NULL, name text, trade_type text, customer_group_id text,
        owner_auth_user_id text NOT NULL, status text DEFAULT 'active', created_at timestamptz DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS public.legal_contracts (
        id text PRIMARY KEY, deal_id text, direction text NOT NULL, contract_number text NOT NULL,
        title text, status text DEFAULT 'effective', folio_contract_id text, party_id text, own_entity_id text,
        owner_auth_user_id text, currency text, quantity numeric(18,3), quantity_unit text, pricing_mode text DEFAULT 'unit_price',
        unit_price numeric(18,6), total_amount numeric(18,2), tax_basis text, tax_rate numeric(5,2), created_at timestamptz DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS public.executions (
        id text PRIMARY KEY, deal_id text, sale_contract_id text, purchase_contract_id text,
        pacta_fulfillment_line_id text, reference text DEFAULT '', execution_date date NOT NULL,
        quantity numeric(18,3) NOT NULL, received_quantity numeric(18,3), quantity_unit text,
        unit_weight_kg numeric(18,4), product_id text, frozen_sale_unit_price numeric(18,6),
        frozen_purchase_unit_price numeric(18,6), deleted_at timestamptz
      );
      CREATE TABLE IF NOT EXISTS public.other_cost_items (
        id text PRIMARY KEY, code text, deal_id text, contract_id text, cost_type text NOT NULL,
        label text NOT NULL, currency text NOT NULL DEFAULT 'CNY', allocation_scope text NOT NULL DEFAULT 'contract_only',
        borne_by text NOT NULL DEFAULT 'company', payee_party_id text, own_entity_id text,
        legacy_vehicle_group_id text, period_start date, period_end date, expected_payment_date date,
        notes text DEFAULT '', deleted_at timestamptz, created_at timestamptz DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS public.other_cost_entries (
        id text PRIMARY KEY, cost_item_id text NOT NULL, entry_type text NOT NULL, amount numeric(18,2) NOT NULL,
        idempotency_key text, reversal_of_entry_id text, created_at timestamptz DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS public.other_cost_contracts (
        id text PRIMARY KEY, cost_item_id text NOT NULL, legal_contract_id text, folio_contract_id text
      );
      CREATE TABLE IF NOT EXISTS public.other_cost_order_allocations (
        id text PRIMARY KEY, cost_item_id text NOT NULL, dispatch_batch_id text, fulfillment_line_id text,
        legacy_execution_id text, allocated_amount numeric(18,2) NOT NULL
      );

      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('fg-alpha', 'groups', 'FG-000001', '{"集团名称":"阿尔法集团","往来角色":["客户"]}'::jsonb),
        ('fg-beta', 'groups', 'FG-000002', '{"集团名称":"贝塔集团","往来角色":["客户"]}'::jsonb),
        ('fe-own', 'entities', 'FE-000001', '{"全名":"上海广荟食品有限公司","简称":"上海广荟","主体用途":["我方主体"]}'::jsonb),
        ('fe-alpha-sh', 'entities', 'FE-000002', '{"全名":"阿尔法上海食品有限公司","简称":"阿尔法上海","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["fg-alpha"]}'::jsonb),
        ('fe-beta-bj', 'entities', 'FE-000003', '{"全名":"贝塔北京餐饮有限公司","简称":"贝塔北京","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["fg-beta"]}'::jsonb),
        ('fe-sup', 'entities', 'FE-000004', '{"全名":"嘉吉原料供应有限公司","简称":"嘉吉","主体用途":["往来主体"],"往来角色":["供应商"],"供应商细分":["货品"]}'::jsonb),
        ('fp-oil', 'products', 'FP-000001', '{"产品名称":"起酥油","规格名称":"20kg/箱","包装单位":"箱","每包装净重":20,"净重单位":"kg"}'::jsonb),
        ('fl-wh', 'locations', 'FL-000001', '{"仓库名称":"星双耀上海大仓","所在地区":"上海"}'::jsonb),
        ('fl-dc', 'locations', 'FL-000002', '{"仓库名称":"阿尔法昆山仓","所在地区":"昆山"}'::jsonb);

      -- Distinct Richer local group IDs mapped strictly via folio_source_bindings (NOT equal UUIDs!)
      INSERT INTO public.customer_groups (id, name) VALUES
        ('rcg-alpha', '阿尔法集团（旧名）'),
        ('rcg-beta', '贝塔集团');
      INSERT INTO public.folio_source_bindings (id, source_table, source_id, folio_record_id) VALUES
        ('bind-g1', 'customer_groups', 'rcg-alpha', 'fg-alpha'),
        ('bind-g2', 'customer_groups', 'rcg-beta', 'fg-beta');

      INSERT INTO public.trade_deals (id, code, name, trade_type, customer_group_id, owner_auth_user_id, status) VALUES
        ('deal-alpha-1', 'DL-A-001', '薯条主供', '内贸', 'rcg-alpha', 'user-1', 'active'),
        ('deal-beta-1', 'DL-B-001', '华北烘焙', '内贸', 'rcg-beta', 'user-2', 'active'),
        ('deal-stock', 'DL-STK-001', '公共备货池', '进口', NULL, 'user-1', 'active');
    `)

    // Sale contract in Deal Alpha-1 (1000 boxes * 20kg = 20t, CNY 200,000 tax inclusive)
    const saleA = await createFolioContract(pool, {
      title: '阿尔法销售主合同',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 200000,
      productIds: ['fp-oil'],
      productQuotas: [
        {
          productId: 'fp-oil',
          agreedQuantity: 1000,
          agreedUnit: '箱',
          unitWeightKg: 20,
          unitPrice: 200,
          taxBasis: 'tax_inclusive',
        },
      ],
      actorAuthUserId: 'user-1',
    })

    // Sale contract in Deal Beta-1 (500 boxes = 10t, USD 15,000)
    const saleB = await createFolioContract(pool, {
      title: '贝塔销售合同',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-beta-bj'],
      customerGroupId: 'fg-beta',
      currency: 'USD',
      taxBasis: 'tax_inclusive',
      totalAmount: 15000,
      productIds: ['fp-oil'],
      productQuotas: [
        {
          productId: 'fp-oil',
          agreedQuantity: 500,
          agreedUnit: '箱',
          unitWeightKg: 20,
          unitPrice: 30,
          taxBasis: 'tax_inclusive',
        },
      ],
      actorAuthUserId: 'user-2',
    })

    // Shared purchase contract linked to BOTH saleA and saleB
    const buyShared = await createFolioContract(pool, {
      title: '共享采购大合同',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-sup'],
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 300000,
      productIds: ['fp-oil'],
      productQuotas: [
        { productId: 'fp-oil', agreedQuantity: 2000, agreedUnit: '箱', unitWeightKg: 20, unitPrice: 150, taxBasis: 'tax_inclusive' },
      ],
      actorAuthUserId: 'user-1',
    })

    // Pure stockpile purchase contract (no customer, no sale link)
    const buyStockpile = await createFolioContract(pool, {
      title: '敞口备货采购合同',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-sup'],
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 50000,
      productIds: ['fp-oil'],
      actorAuthUserId: 'user-1',
    })

    // Sale contract missing customer info -> pending attribution bucket
    const salePending = await createFolioContract(pool, {
      title: '待确认客户销售合同',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: [],
      customerGroupId: null,
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 10000,
      productIds: ['fp-oil'],
      actorAuthUserId: 'user-1',
    })

    await createFolioContractSupplyLink(pool, {
      purchaseContractId: buyShared.id,
      salesContractId: saleA.id,
      productId: 'fp-oil',
      deliveryMode: 'direct_ship',
      costSourceMode: 'contract_tier',
      plannedQuantity: 1000,
      actorAuthUserId: 'user-1',
    })
    await createFolioContractSupplyLink(pool, {
      purchaseContractId: buyShared.id,
      salesContractId: saleB.id,
      productId: 'fp-oil',
      deliveryMode: 'direct_ship',
      costSourceMode: 'contract_tier',
      plannedQuantity: 500,
      actorAuthUserId: 'user-1',
    })

    await pool.query(
      `INSERT INTO public.legal_contracts (id, deal_id, direction, contract_number, title, folio_contract_id, owner_auth_user_id, currency, tax_basis, total_amount) VALUES
        ('lc-sale-a', 'deal-alpha-1', 'sale', $1, '阿尔法销售主合同', $2, 'user-1', 'CNY', 'tax_inclusive', 200000),
        ('lc-sale-b', 'deal-beta-1', 'sale', $3, '贝塔销售合同', $4, 'user-2', 'USD', 'tax_inclusive', 15000),
        ('lc-buy-shared', NULL, 'purchase', $5, '共享采购大合同', $6, 'user-1', 'CNY', 'tax_inclusive', 300000),
        ('lc-buy-stock', 'deal-stock', 'purchase', $7, '敞口备货采购合同', $8, 'user-1', 'CNY', 'tax_inclusive', 50000),
        ('lc-sale-pending', NULL, 'sale', $9, '待确认客户销售合同', $10, 'user-1', 'CNY', 'tax_inclusive', 10000)`,
      [
        saleA.code, saleA.id,
        saleB.code, saleB.id,
        buyShared.code, buyShared.id,
        buyStockpile.code, buyStockpile.id,
        salePending.code, salePending.id,
      ],
    )

    const batchA = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-08-01',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          orderedBoxQty: 200,
          allocations: [{ contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 200 }],
        },
      ],
    })
    const batchB = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-beta',
      customerEntityId: 'fe-beta-bj',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-08-02',
      actorAuthUserId: 'user-2',
      lines: [
        {
          productId: 'fp-oil',
          orderedBoxQty: 100,
          allocations: [{ contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 100 }],
        },
      ],
    })

    // Legacy execution in Deal Alpha-1 (not linked to Pacta line)
    await pool.query(
      `INSERT INTO public.executions (id, deal_id, sale_contract_id, reference, execution_date, quantity, received_quantity, quantity_unit, unit_weight_kg, product_id, frozen_sale_unit_price)
       VALUES ('exec-legacy-a', 'deal-alpha-1', 'lc-sale-a', 'LEGACY-A-01', '2026-07-15', 100, 100, '箱', 20, 'fp-oil', 200)`,
    )

    // 4-source costs:
    // 1) Deal bundle cost (deal_id = deal-alpha-1, contract_id IS NULL): 1000 CNY
    // 2) Direct contract cost (contract_id = lc-sale-a): 500 CNY
    // 3) Multi-contract cost (other_cost_contracts -> saleA): 400 CNY
    // 4) Cross-group pooled freight allocated to batchA (600 CNY) + batchB (400 CNY) = 1000 CNY whole bill
    // 5) Legacy execution allocated cost (legacy_execution_id = exec-legacy-a): 250 CNY
    await pool.query(
      `INSERT INTO public.other_cost_items (id, code, deal_id, contract_id, cost_type, label, currency, allocation_scope, borne_by) VALUES
        ('cost-bundle', 'BC-000001', 'deal-alpha-1', NULL, 'warehousing', '归组统包仓储费', 'CNY', 'contract_only', 'company'),
        ('cost-direct', 'BC-000002', 'deal-alpha-1', 'lc-sale-a', 'sample', '单合同样品费', 'CNY', 'contract_only', 'company'),
        ('cost-multi', 'BC-000003', NULL, NULL, 'inspection', '多合同检验费', 'CNY', 'contract_only', 'customer'),
        ('cost-pooled', 'BC-000004', NULL, NULL, 'freight', '跨集团拼车运费', 'CNY', 'order_allocated', 'company'),
        ('cost-legacy-exec', 'BC-000005', NULL, NULL, 'handling', '历史执行装卸费', 'CNY', 'order_allocated', 'company')`,
    )
    await pool.query(
      `INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount) VALUES
        ('e1', 'cost-bundle', 'actual', 1000),
        ('e2', 'cost-direct', 'actual', 500),
        ('e3', 'cost-multi', 'estimate', 400),
        ('e4', 'cost-pooled', 'actual', 1000),
        ('e5', 'cost-legacy-exec', 'actual', 250)`,
    )
    await pool.query(
      `INSERT INTO public.other_cost_contracts (id, cost_item_id, legal_contract_id, folio_contract_id) VALUES
        ('occ-1', 'cost-multi', 'lc-sale-a', $1)`,
      [saleA.id],
    )
    await pool.query(
      `INSERT INTO public.other_cost_order_allocations (id, cost_item_id, dispatch_batch_id, fulfillment_line_id, legacy_execution_id, allocated_amount) VALUES
        ('oca-a', 'cost-pooled', $1, $2, NULL, 600),
        ('oca-b', 'cost-pooled', $3, $4, NULL, 400),
        ('oca-leg', 'cost-legacy-exec', NULL, NULL, 'exec-legacy-a', 250)`,
      [batchA.dispatchBatchId, batchA.lineIds[0], batchB.dispatchBatchId, batchB.lineIds[0]],
    )

    return { pool, saleA, saleB, buyShared, buyStockpile, salePending, batchA, batchB }
  }

  it('strictly returns empty results when Pacta restricted scope has empty allowedFolioGroupIds (Redline #2)', async () => {
    const { pool } = await createFixturePool()
    const emptyScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: [] }
    const dir = await queryCustomerBusinessCustomers(pool, emptyScope)
    expect(dir.customers).toEqual([])
    expect(dir.allSummary.totalContractCount).toBe(0)
    expect(dir.specialBuckets.stockpilePurchase.contractCount).toBe(0)
    expect(dir.specialBuckets.pendingAttribution.contractCount).toBe(0)

    const wsSpecific = await queryCustomerBusinessWorkspace(pool, emptyScope, { customerKey: 'group:fg-alpha' })
    expect(wsSpecific).toBeNull()

    const wsAll = await queryCustomerBusinessWorkspace(pool, emptyScope, { customerKey: '__all__' })
    expect(wsAll?.salesContracts).toEqual([])
    expect(wsAll?.purchaseContracts).toEqual([])
    expect(wsAll?.subBusinesses).toEqual([])

    const costs = await queryCustomerBusinessCosts(pool, emptyScope, { scopeKind: 'deal', scopeId: 'deal-alpha-1' })
    expect(costs).toBeNull()
  })

  it('bridges folio_source_bindings, places stockpile & pending contracts in special buckets, deduplicates 4-source costs, and masks cross-group pooled totals', async () => {
    const { pool, saleA, buyShared } = await createFixturePool()

    // 1. Global scope sees both customers + stockpile/shared purchase bucket (buyStockpile + buyShared) + pending attribution bucket
    const dirAll = await queryCustomerBusinessCustomers(pool, { mode: 'all' })
    expect(dirAll.customers.map((c) => c.recordId)).toEqual(['fg-alpha', 'fg-beta'])
    expect(dirAll.specialBuckets.stockpilePurchase.contractCount).toBe(2)
    expect(dirAll.specialBuckets.pendingAttribution.contractCount).toBe(1)

    const wsStock = await queryCustomerBusinessWorkspace(pool, { mode: 'all' }, { customerKey: STOCKPILE_PURCHASE_BUCKET_KEY })
    expect(wsStock.purchaseContracts.map((c) => c.title).sort()).toEqual(['共享采购大合同', '敞口备货采购合同'])

    const wsPending = await queryCustomerBusinessWorkspace(pool, { mode: 'all' }, { customerKey: PENDING_ATTRIBUTION_BUCKET_KEY })
    expect(wsPending.salesContracts).toHaveLength(1)
    expect(wsPending.salesContracts[0]?.title).toBe('待确认客户销售合同')

    // 2. Shared purchase contract under Alpha shows isSharedAcrossCustomers=true and only Alpha's sale link
    const wsAlphaAll = await queryCustomerBusinessWorkspace(pool, { mode: 'all' }, { customerKey: 'group:fg-alpha' })
    expect(wsAlphaAll.subBusinesses.some((s) => s.id === 'deal-alpha-1' && s.dealOnlyCostCount === 1 && s.costCount === 5)).toBe(true)
    const sharedPurchaseRow = wsAlphaAll.purchaseContracts.find((p) => p.folioContractId === buyShared.id)
    expect(sharedPurchaseRow?.isSharedAcrossCustomers).toBe(true)
    expect(sharedPurchaseRow?.linkedSaleContracts.map((l) => l.folioContractId)).toEqual([saleA.id])

    // 3. Deal-level 4-source union returns ALL 5 deduplicated costs (bundle + direct + multi + pooled line + legacy exec)
    const dealCostsGlobal = await queryCustomerBusinessCosts(pool, { mode: 'all' }, { scopeKind: 'deal', scopeId: 'deal-alpha-1' })
    expect(dealCostsGlobal).not.toBeNull()
    expect(dealCostsGlobal!.costs).toHaveLength(5)
    expect(new Set(dealCostsGlobal!.costs.map((c) => c.id)).size).toBe(5)
    expect(dealCostsGlobal!.costs.find((c) => c.id === 'cost-bundle')?.sourceScope).toBe('deal_bundle')
    // Pooled cost scopedAmount is 600.00 (NOT 1000.00!) so no double counting
    const pooledGlobal = dealCostsGlobal!.costs.find((c) => c.id === 'cost-pooled')!
    expect(pooledGlobal.isScopeTruncated).toBe(false)
    expect(pooledGlobal.effectiveAmount).toBe('1000.00')
    expect(pooledGlobal.scopedAmount).toBe('600.00')
    // Total company CNY = 1000 (bundle) + 500 (direct) + 600 (pooled share) + 250 (legacy exec) = 2350.00
    expect(dealCostsGlobal!.summaryByBorneAndCurrency).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '2350.00', itemCount: 4 },
      { borneBy: 'customer', currency: 'CNY', totalScopedAmount: '400.00', itemCount: 1 },
    ])

    // 4. Single-contract view excludes pure deal bundle (no guessed split) and reports dealBundleCostCount=1
    const contractCostsGlobal = await queryCustomerBusinessCosts(pool, { mode: 'all' }, { scopeKind: 'contract', scopeId: saleA.id })
    expect(contractCostsGlobal!.dealBundleCostCount).toBe(1)
    expect(contractCostsGlobal!.costs.map((c) => c.id).sort()).toEqual([
      'cost-direct',
      'cost-legacy-exec',
      'cost-multi',
      'cost-pooled',
    ])

    // 5. Restricted scope (only fg-alpha): cross-group pooled cost masks whole-bill effectiveAmount to null while keeping scopedAmount 600.00!
    const alphaScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: ['fg-alpha'] }
    const dealCostsRestricted = await queryCustomerBusinessCosts(pool, alphaScope, { scopeKind: 'deal', scopeId: 'deal-alpha-1' })
    const pooledRestricted = dealCostsRestricted!.costs.find((c) => c.id === 'cost-pooled')!
    expect(pooledRestricted.isScopeTruncated).toBe(true)
    expect(pooledRestricted.effectiveAmount).toBeNull()
    expect(pooledRestricted.scopedAmount).toBe('600.00')
    // And cannot see Beta's deal at all
    expect(await queryCustomerBusinessCosts(pool, alphaScope, { scopeKind: 'deal', scopeId: 'deal-beta-1' })).toBeNull()

    // 6. Orders merge native Pacta fulfillment line + legacy execution with exact BigInt contract amount
    const ordersAlpha = await queryCustomerBusinessOrders(pool, alphaScope, { scopeKind: 'deal', scopeId: 'deal-alpha-1' })
    expect(ordersAlpha!.orders).toHaveLength(2)
    // Native line: 200 boxes * 200 CNY = 40000.00; Legacy exec: 100 boxes * 200 CNY = 20000.00 -> total 60000.00 CNY
    expect(ordersAlpha!.summary.contractAmountsByCurrency).toEqual([{ currency: 'CNY', amount: '60000.00' }])

    // 7. Parity guarantee: Pacta restricted scope (fg-alpha) and Richer owner scope (user-1) covering the exact same deal return 100% identical numbers!
    const richerOwnerScope = { mode: 'owners' as const, visibleOwnerAuthUserIds: ['user-1'] }
    const pactaWs = await queryCustomerBusinessWorkspace(pool, alphaScope, { customerKey: 'group:fg-alpha' })
    const richerWs = await queryCustomerBusinessWorkspace(pool, richerOwnerScope, { customerKey: 'group:fg-alpha' })
    expect(pactaWs!.shareSummary).toEqual(richerWs!.shareSummary)
    expect(pactaWs!.subBusinesses.map((s) => ({ id: s.id, saleTon: s.saleTon, costCount: s.costCount, orderCount: s.orderCount }))).toEqual(
      richerWs!.subBusinesses.map((s) => ({ id: s.id, saleTon: s.saleTon, costCount: s.costCount, orderCount: s.orderCount })),
    )
  })

  it('[Blocker #1 Regression] blocks cross-group sale contract IDOR when a Group B sale contract is placed inside a Group A deal', async () => {
    const { pool, saleB } = await createFixturePool()
    // Mix Group B's sale contract directly into Group A's deal
    await pool.query(`UPDATE public.legal_contracts SET deal_id = 'deal-alpha-1' WHERE folio_contract_id = $1`, [saleB.id])

    const alphaScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: ['fg-alpha'] }
    const dir = await queryCustomerBusinessCustomers(pool, alphaScope)
    expect(dir.customers.map((c) => c.recordId)).toEqual(['fg-alpha'])

    const wsAlpha = await queryCustomerBusinessWorkspace(pool, alphaScope, { customerKey: 'group:fg-alpha' })
    expect(wsAlpha).not.toBeNull()
    expect(wsAlpha!.salesContracts.some((c) => c.folioContractId === saleB.id)).toBe(false)

    // Direct drawer access to Group B's contract must be denied (null)
    expect(await queryCustomerBusinessOrders(pool, alphaScope, { scopeKind: 'contract', scopeId: saleB.id })).toBeNull()
    expect(await queryCustomerBusinessCosts(pool, alphaScope, { scopeKind: 'contract', scopeId: saleB.id })).toBeNull()

    // Group A deal orders must NOT leak Group B's orders
    const dealOrders = await queryCustomerBusinessOrders(pool, alphaScope, { scopeKind: 'deal', scopeId: 'deal-alpha-1' })
    expect(dealOrders!.orders.every((o) => o.saleContractId !== saleB.id)).toBe(true)
  })

  it('[Blocker #2 Regression] prevents double-counting when an order-allocated cost or multi-contract shared cost is linked to 2 contracts', async () => {
    const { pool, saleA } = await createFixturePool()

    // Create a second sale contract B2 inside the same deal-alpha-1 (no orders under B2)
    const saleA2 = await createFolioContract(pool, {
      title: 'Alpha销售合同2',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 20000,
      productIds: ['fp-oil'],
      productQuotas: [
        { productId: 'fp-oil', agreedQuantity: 100, agreedUnit: '箱', unitWeightKg: 20, unitPrice: 200, taxBasis: 'tax_inclusive' },
      ],
      actorAuthUserId: 'user-1',
    })
    await pool.query(
      `INSERT INTO public.legal_contracts (id, deal_id, direction, own_entity_id, party_id, contract_number, title, folio_contract_id, currency, tax_basis, status, owner_auth_user_id)
       VALUES ('lc-sale-a2', 'deal-alpha-1', 'sale', 'oe-1', 'rp-alpha', 'SA-002', 'Alpha销售合同2', $1, 'CNY', 'tax_inclusive', 'effective', 'user-1')`,
      [saleA2.id],
    )

    // Case 2a: 250 CNY cost allocated 100% to saleA's legacy execution (0 to saleA2), while also linked in other_cost_contracts to BOTH saleA and saleA2
    await pool.query(`
      INSERT INTO public.other_cost_items (id, code, deal_id, contract_id, cost_type, label, currency, allocation_scope, borne_by) VALUES
        ('cost-alloc-both', 'BC-000201', 'deal-alpha-1', NULL, 'freight', '已按单分摊且挂双合同费用', 'CNY', 'order_allocated', 'company');
      INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount) VALUES
        ('ce-alloc-both', 'cost-alloc-both', 'actual', 250.00);
      INSERT INTO public.other_cost_contracts (id, cost_item_id, legal_contract_id, folio_contract_id) VALUES
        ('occ-ab-1', 'cost-alloc-both', 'lc-sale-a', $1),
        ('occ-ab-2', 'cost-alloc-both', 'lc-sale-a2', $2);
      INSERT INTO public.other_cost_order_allocations (id, cost_item_id, legacy_execution_id, allocated_amount) VALUES
        ('oca-ab-1', 'cost-alloc-both', 'exec-legacy-a', 250.00);
    `, [saleA.id, saleA2.id])

    // Case 2b: 300 CNY pure contract_only cost shared by saleA and saleA2 with NO order allocations
    await pool.query(`
      INSERT INTO public.other_cost_items (id, code, deal_id, contract_id, cost_type, label, currency, allocation_scope, borne_by) VALUES
        ('cost-shared-2c', 'BC-000202', 'deal-alpha-1', NULL, 'inspection', '双合同共享无拆分费', 'CNY', 'contract_only', 'company');
      INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount) VALUES
        ('ce-shared-2c', 'cost-shared-2c', 'actual', 300.00);
      INSERT INTO public.other_cost_contracts (id, cost_item_id, legal_contract_id, folio_contract_id) VALUES
        ('occ-s2-1', 'cost-shared-2c', 'lc-sale-a', $1),
        ('occ-s2-2', 'cost-shared-2c', 'lc-sale-a2', $2);
    `, [saleA.id, saleA2.id])

    const costsA = await queryCustomerBusinessCosts(pool, { mode: 'all' }, { scopeKind: 'contract', scopeId: saleA.id })
    const costsA2 = await queryCustomerBusinessCosts(pool, { mode: 'all' }, { scopeKind: 'contract', scopeId: saleA2.id })
    const costsDeal = await queryCustomerBusinessCosts(pool, { mode: 'all' }, { scopeKind: 'deal', scopeId: 'deal-alpha-1' })

    // 2a: saleA gets 250.00, saleA2 gets 0.00 (NEVER 250.00 again!)
    expect(costsA!.costs.find((c) => c.id === 'cost-alloc-both')?.scopedAmount).toBe('250.00')
    expect(costsA2!.costs.find((c) => c.id === 'cost-alloc-both')?.scopedAmount).toBe('0.00')

    // 2b: Single-contract view shows effectiveAmount=300.00 & scopedAmount=null (not summed per contract); deal view counts 300.00 once
    const sharedInA = costsA!.costs.find((c) => c.id === 'cost-shared-2c')!
    const sharedInA2 = costsA2!.costs.find((c) => c.id === 'cost-shared-2c')!
    const sharedInDeal = costsDeal!.costs.find((c) => c.id === 'cost-shared-2c')!
    expect(sharedInA.effectiveAmount).toBe('300.00')
    expect(sharedInA.scopedAmount).toBeNull()
    expect(sharedInA2.effectiveAmount).toBe('300.00')
    expect(sharedInA2.scopedAmount).toBeNull()
    expect(sharedInDeal.scopedAmount).toBe('300.00')
  })

  it('[Blocker #3 Regression] matches exact multi-tier contract_product_id unit price and never substitutes purchase price for missing sale price', async () => {
    const { pool } = await createFixturePool()

    // Multi-tier contract: same product fp-oil has Tier 0 = 200 CNY/box and Tier 1 = 300 CNY/box
    const saleTiered = await createFolioContract(pool, {
      title: '多档位销售合同',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 100000,
      productIds: ['fp-oil'],
      productQuotas: [
        { productId: 'fp-oil', tierIndex: 0, agreedQuantity: 200, agreedUnit: '箱', unitWeightKg: 20, unitPrice: 200, taxBasis: 'tax_inclusive' },
        { productId: 'fp-oil', tierIndex: 1, agreedQuantity: 200, agreedUnit: '箱', unitWeightKg: 20, unitPrice: 300, taxBasis: 'tax_inclusive' },
      ],
      actorAuthUserId: 'user-1',
    })
    const cpRows = (
      await pool.query(`SELECT id, tier_index FROM folio.contract_products WHERE contract_id = $1 ORDER BY tier_index ASC`, [
        saleTiered.id,
      ])
    ).rows
    const tier1Id = String(cpRows.find((r) => Number(r.tier_index) === 1)!.id)

    await pool.query(
      `INSERT INTO public.legal_contracts (id, deal_id, direction, own_entity_id, party_id, contract_number, title, folio_contract_id, currency, tax_basis, status, owner_auth_user_id)
       VALUES ('lc-tiered', 'deal-alpha-1', 'sale', 'oe-1', 'rp-alpha', 'SA-TIER', '多档位销售合同', $1, 'CNY', 'tax_inclusive', 'effective', 'user-1')`,
      [saleTiered.id],
    )

    // Batch 1: explicitly binds Tier 1 (300 CNY * 200 boxes = 60,000.00 CNY)
    const batchTier1 = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-04-12',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          orderedBoxQty: 200,
          allocations: [
            {
              contractDirection: 'sale',
              folioContractId: saleTiered.id,
              folioContractProductId: tier1Id,
              allocatedOrderedBoxQty: 200,
            },
          ],
        },
      ],
    })

    // Batch 2: no tier ID on an ambiguous multi-tier contract -> MUST return null instead of guessing Tier 0
    const batchAmbig = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-04-13',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          orderedBoxQty: 100,
          allocations: [
            {
              contractDirection: 'sale',
              folioContractId: saleTiered.id,
              allocatedOrderedBoxQty: 100,
            },
          ],
        },
      ],
    })

    const tieredOrders = await queryCustomerBusinessOrders(pool, { mode: 'all' }, { scopeKind: 'contract', scopeId: saleTiered.id })
    const o1 = tieredOrders!.orders.find((o) => o.fulfillmentLineId === batchTier1.lineIds[0])!
    const o2 = tieredOrders!.orders.find((o) => o.fulfillmentLineId === batchAmbig.lineIds[0])!
    expect(o1.orderContractAmount).toBe('60000.00')
    expect(o2.orderContractAmount).toBeNull()

    // Missing sale price with frozen_purchase_unit_price present -> MUST return null (NEVER substitute purchase price!)
    const saleNoPrice = await createFolioContract(pool, {
      title: '缺销售价合同',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      productIds: ['fp-oil'],
      actorAuthUserId: 'user-1',
    })
    await pool.query(
      `INSERT INTO public.legal_contracts (id, deal_id, direction, own_entity_id, party_id, contract_number, title, folio_contract_id, currency, tax_basis, status, owner_auth_user_id)
       VALUES ('lc-sale-noprice', 'deal-alpha-1', 'sale', 'oe-1', 'rp-alpha', 'SA-NP', '缺销售价合同', $1, 'CNY', 'tax_inclusive', 'effective', 'user-1');
       INSERT INTO public.executions (id, deal_id, sale_contract_id, purchase_contract_id, reference, execution_date, quantity, quantity_unit, product_id, frozen_sale_unit_price, frozen_purchase_unit_price)
       VALUES ('exec-no-sale-price', 'deal-alpha-1', 'lc-sale-noprice', 'lc-buy-shared', 'EX-NP', '2026-04-14', 50, '箱', 'fp-oil', NULL, 180.00);`,
      [saleNoPrice.id],
    )

    const npOrders = await queryCustomerBusinessOrders(pool, { mode: 'all' }, { scopeKind: 'contract', scopeId: saleNoPrice.id })
    const npRow = npOrders!.orders.find((o) => o.executionId === 'exec-no-sale-price')!
    expect(npRow.orderContractAmount).toBeNull()
  })

  it('[Blocker #4 Regression] excludes fixed-qty framework contracts & orphan override addendums, and refuses partial known+unknown lines without silent-zeroing', () => {
    // 1. Contract with line 1 = 5t and line 2 = null quantity must NOT silently treat line 2 as 0t
    const partialTon = computeContractAgreedTon({
      folioContractId: 'c-partial',
      contractKind: 'sale',
      documentNature: 'formal',
      addendumMode: null,
      parentContractId: null,
      currency: 'CNY',
      totalAmount: null,
      taxBasis: 'tax_inclusive',
      taxRate: 13,
      lines: [
        {
          productId: 'p1',
          agreedQuantity: 5,
          agreedUnit: '吨',
          unitWeightKg: null,
          agreedQtyTon: 5,
          pricingMode: 'unit_price',
          unitPrice: 1000,
          lineTotalAmount: null,
          taxBasis: 'tax_inclusive',
          taxRate: 13,
        },
        {
          productId: 'p2',
          agreedQuantity: null,
          agreedUnit: '箱',
          unitWeightKg: null,
          agreedQtyTon: null,
          pricingMode: 'unit_price',
          unitPrice: null,
          lineTotalAmount: null,
          taxBasis: 'tax_inclusive',
          taxRate: 13,
        },
      ],
    })
    expect(partialTon.agreedTon).toBeNull()
    expect(partialTon.tonMissingReason).toContain('部分产品行缺少')

    // 2. Fixed-qty framework without children + orphan override addendum (parent outside slice) + partial-null contract
    const share = computeCustomerShareSummary(
      [
        {
          folioContractId: 'fw-fixed',
          subBusinessId: 'deal-a',
          subBusinessName: '业务A',
          isVirtualSubBusiness: false,
          contractKind: 'sale',
          documentNature: 'framework',
          addendumMode: null,
          parentContractId: null,
          agreedTon: 500,
          isFrameworkUnlimited: false,
          currency: 'CNY',
          taxInclusiveAmountFen: 500_000n,
        },
        {
          folioContractId: 'orphan-override',
          subBusinessId: 'deal-a',
          subBusinessName: '业务A',
          isVirtualSubBusiness: false,
          contractKind: 'sale',
          documentNature: 'addendum',
          addendumMode: 'override',
          parentContractId: 'parent-in-other-customer',
          agreedTon: 80,
          isFrameworkUnlimited: false,
          currency: 'CNY',
          taxInclusiveAmountFen: 80_000n,
        },
        {
          folioContractId: 'c-partial',
          subBusinessId: 'deal-a',
          subBusinessName: '业务A',
          isVirtualSubBusiness: false,
          contractKind: 'sale',
          documentNature: 'formal',
          addendumMode: null,
          parentContractId: null,
          agreedTon: partialTon.agreedTon,
          isFrameworkUnlimited: false,
          currency: 'CNY',
          taxInclusiveAmountFen: null,
        },
      ],
      [{ id: 'deal-a', name: '业务A', isVirtual: false }],
    )
    expect(share.eligibility.get('fw-fixed')?.included).toBe(false)
    expect(share.eligibility.get('orphan-override')?.included).toBe(false)
    expect(share.eligibility.get('c-partial')?.included).toBe(true)
    expect(share.shareSummary.tonnage.totalTon).toBeNull()
    expect(share.shareSummary.tonnage.missingCount).toBe(1)

    // 3. Active incremental addendum whose parent contract is archived (not in active slice) MUST still be included in tonnage & amount denominator
    const archivedParentShare = computeCustomerShareSummary(
      [
        {
          folioContractId: 'inc-active-child',
          subBusinessId: 'deal-a',
          subBusinessName: '业务A',
          isVirtualSubBusiness: false,
          contractKind: 'sale',
          documentNature: 'addendum',
          addendumMode: 'incremental',
          parentContractId: 'archived-parent-not-in-active-list',
          agreedTon: 5,
          isFrameworkUnlimited: false,
          currency: 'CNY',
          taxInclusiveAmountFen: 50_000n,
        },
      ],
      [{ id: 'deal-a', name: '业务A', isVirtual: false }],
    )
    expect(archivedParentShare.eligibility.get('inc-active-child')?.included).toBe(true)
    expect(archivedParentShare.shareSummary.tonnage.totalTon).toBe(5)
    expect(archivedParentShare.shareSummary.currencies).toEqual([
      {
        currency: 'CNY',
        totalAmount: '500.00',
        coveredCount: 1,
        segments: [
          {
            subBusinessId: 'deal-a',
            name: '业务A',
            amount: '500.00',
            sharePercent: 100,
            isVirtual: false,
          },
        ],
      },
    ])
  })

  it('[Blocker #5 Regression] pushes SQL WHERE filters down for restricted scopes & executes bounded anchor-only SQL for orders/costs drawers', async () => {
    const { pool, saleA } = await createFixturePool()
    const executedSql: string[] = []
    const spyPool = {
      query: (text: string, params?: unknown[]) => {
        executedSql.push(String(text).replace(/\s+/g, ' ').trim())
        return pool.query(text, params)
      },
    } as unknown as Pool

    const assertNoUnboundedScans = (label: string) => {
      for (const sql of executedSql) {
        if (/FROM\s+public\.trade_deals\b/i.test(sql)) {
          expect(sql, `${label}: unbounded trade_deals scan`).toMatch(/\bWHERE\b/i)
        }
        if (/FROM\s+folio\.contracts\b/i.test(sql)) {
          expect(sql, `${label}: unbounded folio.contracts scan`).toMatch(/\b(id\s*=|id\s+IN\s*\(|customer_group_id\s+IN\s*\()/i)
        }
      }
    }

    // 1. Single-contract orders drawer
    executedSql.length = 0
    await queryCustomerBusinessOrders(spyPool, { mode: 'all' }, { scopeKind: 'contract', scopeId: saleA.id })
    assertNoUnboundedScans('contract orders drawer')

    // 2. Single-deal costs drawer
    executedSql.length = 0
    await queryCustomerBusinessCosts(spyPool, { mode: 'all' }, { scopeKind: 'deal', scopeId: 'deal-alpha-1' })
    assertNoUnboundedScans('deal costs drawer')

    // 3. Restricted customer_groups directory & workspace
    executedSql.length = 0
    const alphaScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: ['fg-alpha'] }
    await queryCustomerBusinessCustomers(spyPool, alphaScope)
    await queryCustomerBusinessWorkspace(spyPool, alphaScope, { customerKey: 'group:fg-alpha' })
    assertNoUnboundedScans('restricted customer_groups queries')
  })

  it('[Item #15] distinguishes verified supply evidence (fulfilled/supply_link/contract_link) and never fakes supply links for same-deal contracts', async () => {
    const { pool } = await createFixturePool()

    // Create a clean deal with 2 purchases (P1, P2) and 2 sales (S1, S2):
    // - P1 <-> S1 has active contract_supply_links (planned 60 吨) AND fulfilled allocation (20 吨)
    // - P1 <-> S2 has ONLY active contract_supply_links (planned 35 吨)
    // - P2 has NO supply link, NO contract link, NO co-fulfillment with S1 or S2 (only same deal_id)
    await pool.query(
      `INSERT INTO public.trade_deals (id, code, name, customer_group_id, owner_auth_user_id, status)
       VALUES ('deal-2x2', 'TD-2X2', '2采2销验证业务', 'rcg-alpha', 'user-1', 'active')`,
    )
    await pool.query(
      `INSERT INTO folio.records (id, kind, code, fields)
       VALUES ('loc-port-1', 'locations', 'FL-PORT1', $1::jsonb)`,
      [JSON.stringify({ 仓库名称: '洋山港口冷库' })],
    )

    const p1 = await createFolioContract(pool, {
      title: '2x2采购一',
      contractKind: 'purchase',
      documentNature: 'formal',
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-sup'],
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 100, agreedUnit: '吨', unitPrice: 10000, taxBasis: 'tax_inclusive' }],
      actorAuthUserId: 'user-1',
    })
    const p2 = await createFolioContract(pool, {
      title: '2x2采购二（同组无配货）',
      contractKind: 'purchase',
      documentNature: 'formal',
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-sup'],
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 80, agreedUnit: '吨', unitPrice: 9800, taxBasis: 'tax_inclusive' }],
      actorAuthUserId: 'user-1',
    })
    const s1 = await createFolioContract(pool, {
      title: '2x2销售一',
      contractKind: 'sale',
      documentNature: 'formal',
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 60, agreedUnit: '吨', unitPrice: 13000, taxBasis: 'tax_inclusive' }],
      actorAuthUserId: 'user-1',
    })
    const s2 = await createFolioContract(pool, {
      title: '2x2销售二',
      contractKind: 'sale',
      documentNature: 'formal',
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 40, agreedUnit: '吨', unitPrice: 13500, taxBasis: 'tax_inclusive' }],
      actorAuthUserId: 'user-1',
    })

    for (const [lid, c, dir] of [
      ['lc-2x2-p1', p1, 'purchase'],
      ['lc-2x2-p2', p2, 'purchase'],
      ['lc-2x2-s1', s1, 'sale'],
      ['lc-2x2-s2', s2, 'sale'],
    ] as const) {
      await pool.query(
        `INSERT INTO public.legal_contracts (id, deal_id, direction, contract_number, title, folio_contract_id, currency, tax_basis, owner_auth_user_id)
         VALUES ($1, 'deal-2x2', $2, $3, $4, $5, 'CNY', 'tax_inclusive', 'user-1')`,
        [lid, dir, c.code, c.title, c.id],
      )
    }

    await createFolioContractSupplyLink(pool, {
      purchaseContractId: p1.id,
      salesContractId: s1.id,
      productId: 'fp-oil',
      deliveryMode: 'port_warehouse',
      targetWarehouseFolioId: 'loc-port-1',
      costSourceMode: 'contract_tier',
      plannedQuantity: 60,
      plannedUnit: '吨',
      actorAuthUserId: 'user-1',
    })
    await createFolioContractSupplyLink(pool, {
      purchaseContractId: p1.id,
      salesContractId: s2.id,
      productId: 'fp-oil',
      deliveryMode: 'direct_ship',
      costSourceMode: 'contract_tier',
      plannedQuantity: 35,
      plannedUnit: '吨',
      actorAuthUserId: 'user-1',
    })

    // Fulfill 1 batch between P1 and S1 (1000 boxes * 20kg = 20 tons)
    await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-04-20',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 1000,
          orderedQtyTon: 20,
          allocations: [
            { contractDirection: 'purchase', folioContractId: p1.id, allocatedOrderedBoxQty: 1000, allocatedOrderedQtyTon: 20 },
            { contractDirection: 'sale', folioContractId: s1.id, allocatedOrderedBoxQty: 1000, allocatedOrderedQtyTon: 20 },
          ],
        },
      ],
    })

    const ws = await queryCustomerBusinessWorkspace(pool, { mode: 'all' }, { customerKey: 'group:fg-alpha' })
    expect(ws).not.toBeNull()

    const p1Row = ws!.purchaseContracts.find((c) => c.folioContractId === p1.id)!
    const p2Row = ws!.purchaseContracts.find((c) => c.folioContractId === p2.id)!

    // P2 shares deal-2x2 with S1 & S2, but has ZERO documentary supply evidence -> MUST NOT fake linkedSaleContracts!
    expect(p2Row.linkedSaleContracts).toEqual([])

    // P1 accurately distinguishes fulfilled (S1) vs supply_link reservation (S2) with planned quantities & warehouse
    const linkToS1 = p1Row.linkedSaleContracts.find((l) => l.folioContractId === s1.id)!
    const linkToS2 = p1Row.linkedSaleContracts.find((l) => l.folioContractId === s2.id)!
    expect(linkToS1.evidenceKind).toBe('fulfilled')
    expect(linkToS1.evidenceKinds).toEqual(['fulfilled', 'supply_link'])
    expect(linkToS1.fulfilledTon).toBe(20)
    expect(linkToS1.plannedQuantity).toBe(60)
    expect(linkToS1.plannedUnit).toBe('吨')
    expect(linkToS1.targetWarehouseName).toBe('洋山港口冷库')

    expect(linkToS2.evidenceKind).toBe('supply_link')
    expect(linkToS2.evidenceKinds).toEqual(['supply_link'])
    expect(linkToS2.fulfilledTon).toBeNull()
    expect(linkToS2.plannedQuantity).toBe(35)
    expect(linkToS2.plannedUnit).toBe('吨')
  })

  it('[Item #15] returns complete multi-contract order splits, cost allocation lines, and 4-ring lineage with strict cross-group IDOR isolation', async () => {
    const { pool, saleA, saleB, buyShared } = await createFixturePool()

    // Create a second purchase contract and a second Alpha sale contract + override & incremental addendums
    const buyExtra = await createFolioContract(pool, {
      title: '补充采购合同二',
      contractKind: 'purchase',
      documentNature: 'formal',
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-sup'],
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 100, agreedUnit: '吨', unitPrice: 10500, taxBasis: 'tax_inclusive' }],
      actorAuthUserId: 'user-1',
    })
    const saleA2 = await createFolioContract(pool, {
      title: '阿尔法二号销售合同',
      contractKind: 'sale',
      documentNature: 'formal',
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 50, agreedUnit: '吨', unitPrice: 14000, taxBasis: 'tax_inclusive' }],
      actorAuthUserId: 'user-1',
    })
    const saleAInc = await createFolioContract(pool, {
      title: '阿尔法增量补充协议',
      contractKind: 'sale',
      documentNature: 'addendum',
      addendumMode: 'incremental',
      parentContractId: saleA.id,
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 10, agreedUnit: '吨', unitPrice: 14000, taxBasis: 'tax_inclusive' }],
      actorAuthUserId: 'user-1',
    })
    const saleAOverride = await createFolioContract(pool, {
      title: '阿尔法覆盖补充协议',
      contractKind: 'sale',
      documentNature: 'addendum',
      addendumMode: 'override',
      parentContractId: saleA.id,
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 20, agreedUnit: '吨', unitPrice: 14500, taxBasis: 'tax_inclusive' }],
      actorAuthUserId: 'user-1',
    })

    for (const [lid, c, dir] of [
      ['lc-buy-extra', buyExtra, 'purchase'],
      ['lc-sale-a2', saleA2, 'sale'],
      ['lc-sale-a-inc', saleAInc, 'sale'],
      ['lc-sale-a-ov', saleAOverride, 'sale'],
    ] as const) {
      await pool.query(
        `INSERT INTO public.legal_contracts (id, deal_id, direction, contract_number, title, folio_contract_id, currency, tax_basis, owner_auth_user_id)
         VALUES ($1, 'deal-alpha-1', $2, $3, $4, $5, 'CNY', 'tax_inclusive', 'user-1')`,
        [lid, dir, c.code, c.title, c.id],
      )
    }

    // Create a multi-split fulfillment line: 2 purchases (buyShared + buyExtra) -> 3 sales (saleA + saleA2 + cross-group saleB)
    const multiBatch = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-04-22',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 1500,
          orderedQtyTon: 30,
          allocations: [
            { contractDirection: 'purchase', folioContractId: buyShared.id, allocatedOrderedBoxQty: 1000, allocatedOrderedQtyTon: 20 },
            { contractDirection: 'purchase', folioContractId: buyExtra.id, allocatedOrderedBoxQty: 500, allocatedOrderedQtyTon: 10 },
            { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 600, allocatedOrderedQtyTon: 12 },
            { contractDirection: 'sale', folioContractId: saleA2.id, allocatedOrderedBoxQty: 400, allocatedOrderedQtyTon: 8 },
            { contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 500, allocatedOrderedQtyTon: 10 },
          ],
        },
      ],
    })

    // 1. Global scope orders drawer: ALL 2 purchase splits & ALL 3 sale splits returned (never truncated to first!)
    const ordersGlobal = await queryCustomerBusinessOrders(pool, { mode: 'all' }, { scopeKind: 'contract', scopeId: saleA.id })
    const multiOrderGlobal = ordersGlobal!.orders.find((o) => o.dispatchBatchId === multiBatch.dispatchBatchId)!
    expect(multiOrderGlobal.purchaseAllocations.map((a) => a.folioContractId).sort()).toEqual([buyExtra.id, buyShared.id].sort())
    expect(multiOrderGlobal.saleAllocations.map((a) => a.folioContractId).sort()).toEqual([saleA.id, saleA2.id, saleB.id].sort())
    expect(multiOrderGlobal.maskedSaleAllocationCount).toBe(0)

    // 2. Restricted Alpha scope orders drawer: saleB is strictly masked (zero contract code/id/amount leak!)
    const alphaScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: ['fg-alpha'] }
    const ordersAlpha = await queryCustomerBusinessOrders(pool, alphaScope, { scopeKind: 'contract', scopeId: saleA.id })
    const multiOrderAlpha = ordersAlpha!.orders.find((o) => o.dispatchBatchId === multiBatch.dispatchBatchId)!
    expect(multiOrderAlpha.purchaseAllocations).toHaveLength(2)
    expect(multiOrderAlpha.saleAllocations.map((a) => a.folioContractId).sort()).toEqual([saleA.id, saleA2.id].sort())
    expect(multiOrderAlpha.saleAllocations.some((a) => a.folioContractId === saleB.id)).toBe(false)
    expect(multiOrderAlpha.maskedSaleAllocationCount).toBe(1)

    // 3. Costs drawer: allocationLines strictly include authorized lines & mask cross-group lines
    const costsAlpha = await queryCustomerBusinessCosts(pool, alphaScope, { scopeKind: 'deal', scopeId: 'deal-alpha-1' })
    const pooledCostAlpha = costsAlpha!.costs.find((c) => c.id === 'cost-pooled')!
    expect(pooledCostAlpha.isScopeTruncated).toBe(true)
    expect(pooledCostAlpha.effectiveAmount).toBeNull()
    expect(pooledCostAlpha.allocationLines).toHaveLength(1)
    expect(pooledCostAlpha.allocationLines[0]?.allocatedAmount).toBe('600.00')
    expect(pooledCostAlpha.maskedAllocationCount).toBe(1)

    // 4. 4-ring Lineage under restricted Alpha scope:
    // - Upstream buyShared masks out-of-scope Beta destination (outOfScopeDestinationCount >= 1, zero Beta code/name leak)
    // - Downstream saleA exposes incremental + override addendums
    // - Ring 4 attribution excludes override addendum & purchase contracts from 100% sales denominator
    const lineageAlpha = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'contract',
      anchorId: saleA.id,
      customerKey: 'group:fg-alpha',
      batchLimit: 1,
    })
    expect(lineageAlpha).not.toBeNull()
    const serializedAlpha = JSON.stringify(lineageAlpha)
    expect(serializedAlpha).not.toContain(saleB.code)
    expect(serializedAlpha).not.toContain('贝塔')

    expect(lineageAlpha!.fulfillmentHub.batches).toHaveLength(1)
    expect(lineageAlpha!.fulfillmentHub.totalBatchCount).toBeGreaterThanOrEqual(2)
    expect(lineageAlpha!.fulfillmentHub.hasMoreBatches).toBe(true)

    const buySharedNode = lineageAlpha!.upstreamPurchases.find((u) => u.folioContractId === buyShared.id)!
    expect(buySharedNode.evidenceKind).toBe('fulfilled')
    expect(buySharedNode.outOfScopeDestinationCount).toBeGreaterThanOrEqual(1)
    expect(buySharedNode.otherDestinations.some((d) => d.folioContractId === saleB.id)).toBe(false)

    const saleANode = lineageAlpha!.downstreamSales.find((s) => s.folioContractId === saleA.id)!
    expect(saleANode.relatedAddendums.find((a) => a.folioContractId === saleAInc.id)?.isIncludedInDenominator).toBe(true)
    expect(saleANode.relatedAddendums.find((a) => a.folioContractId === saleAOverride.id)?.isIncludedInDenominator).toBe(false)

    // Denominator for Alpha: saleA (20t) + saleA2 (50t) + saleAInc (10t) = 80t (override 20t & purchases excluded!)
    expect(lineageAlpha!.attribution.shareSummary.tonnage.totalTon).toBe(80)
    const alphaDealNode = lineageAlpha!.attribution.subBusinesses.find((sb) => sb.subBusinessId === 'deal-alpha-1')!
    expect(alphaDealNode.saleTon).toBe(80)
    expect(alphaDealNode.saleTonSharePercent).toBe(100)

    // Restricted actor cannot anchor on out-of-scope saleB
    const forbiddenLineage = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'contract',
      anchorId: saleB.id,
    })
    expect(forbiddenLineage).toBeNull()
  })

  it('blocks cross-group customerKey IDOR when pairing a visible contract with an unauthorized customerKey', async () => {
    const { pool, saleA } = await createFixturePool()
    const alphaScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: ['fg-alpha'] }
    const owner1Scope = { mode: 'owners' as const, visibleOwnerAuthUserIds: ['user-1'] }

    for (const badCustomerKey of ['group:fg-beta', 'fg-beta', 'entity:fe-beta-bj']) {
      const lineage = await queryCustomerBusinessLineage(pool, alphaScope, {
        anchorKind: 'contract',
        anchorId: saleA.id,
        customerKey: badCustomerKey,
      })
      expect(lineage).toBeNull()

      const orders = await queryCustomerBusinessOrders(pool, alphaScope, {
        scopeKind: 'contract',
        scopeId: saleA.id,
        customerKey: badCustomerKey,
      })
      expect(orders).toBeNull()

      const costs = await queryCustomerBusinessCosts(pool, alphaScope, {
        scopeKind: 'contract',
        scopeId: saleA.id,
        customerKey: badCustomerKey,
      })
      expect(costs).toBeNull()

      const ws = await queryCustomerBusinessWorkspace(pool, alphaScope, {
        customerKey: badCustomerKey,
      })
      expect(ws).toBeNull()
    }

    // Owners mode also refuses unauthorized group:fg-beta even when anchor saleA is owned by user-1
    const ownerLineage = await queryCustomerBusinessLineage(pool, owner1Scope, {
      anchorKind: 'contract',
      anchorId: saleA.id,
      customerKey: 'group:fg-beta',
    })
    expect(ownerLineage).toBeNull()

    const ownerOrders = await queryCustomerBusinessOrders(pool, owner1Scope, {
      scopeKind: 'contract',
      scopeId: saleA.id,
      customerKey: 'group:fg-beta',
    })
    expect(ownerOrders).toBeNull()
  })

  it('never fabricates 1:1 supplied tonnage on multi-purchase x multi-sale lines (including hidden peer allocations)', async () => {
    const { pool } = await createFixturePool()

    // Visible purchase A (10t on line) + Hidden/Beta purchase B (20t on line)
    const buyVis = await createFolioContract(pool, {
      title: '可见采购A-10吨',
      contractKind: 'purchase',
      documentNature: 'formal',
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-sup'],
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 100, agreedUnit: '吨', unitPrice: 10000, taxBasis: 'tax_inclusive' }],
      actorAuthUserId: 'user-1',
    })
    const buyHidden = await createFolioContract(pool, {
      title: '隐藏贝塔采购B-20吨',
      contractKind: 'purchase',
      documentNature: 'formal',
      customerGroupId: 'fg-beta',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-sup'],
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 100, agreedUnit: '吨', unitPrice: 10000, taxBasis: 'tax_inclusive' }],
      actorAuthUserId: 'user-2',
    })
    const saleX = await createFolioContract(pool, {
      title: '可见销售X-20吨',
      contractKind: 'sale',
      documentNature: 'formal',
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 100, agreedUnit: '吨', unitPrice: 14000, taxBasis: 'tax_inclusive' }],
      actorAuthUserId: 'user-1',
    })
    const saleY = await createFolioContract(pool, {
      title: '隐藏贝塔销售Y-10吨',
      contractKind: 'sale',
      documentNature: 'formal',
      customerGroupId: 'fg-beta',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-beta-bj'],
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 100, agreedUnit: '吨', unitPrice: 14000, taxBasis: 'tax_inclusive' }],
      actorAuthUserId: 'user-2',
    })

    await pool.query(
      `INSERT INTO public.legal_contracts (id, deal_id, direction, contract_number, title, folio_contract_id, currency, tax_basis, owner_auth_user_id) VALUES
        ('lc-buy-vis', 'deal-alpha-1', 'purchase', $1, $2, $3, 'CNY', 'tax_inclusive', 'user-1'),
        ('lc-buy-hid', 'deal-beta-1', 'purchase', $4, $5, $6, 'CNY', 'tax_inclusive', 'user-2'),
        ('lc-sale-x', 'deal-alpha-1', 'sale', $7, $8, $9, 'CNY', 'tax_inclusive', 'user-1'),
        ('lc-sale-y', 'deal-beta-1', 'sale', $10, $11, $12, 'CNY', 'tax_inclusive', 'user-2')`,
      [buyVis.code, buyVis.title, buyVis.id, buyHidden.code, buyHidden.title, buyHidden.id, saleX.code, saleX.title, saleX.id, saleY.code, saleY.title, saleY.id],
    )

    // Ambiguous 2-purchase x 2-sale line without paired_allocation_id:
    // Visible side only sees buyVis(10t) and saleX(20t), while DB has buyHidden(20t) and saleY(10t) on the same line!
    await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-04-25',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 1500,
          orderedQtyTon: 30,
          allocations: [
            { contractDirection: 'purchase', folioContractId: buyVis.id, allocatedOrderedBoxQty: 500, allocatedOrderedQtyTon: 10 },
            { contractDirection: 'purchase', folioContractId: buyHidden.id, allocatedOrderedBoxQty: 1000, allocatedOrderedQtyTon: 20 },
            { contractDirection: 'sale', folioContractId: saleX.id, allocatedOrderedBoxQty: 1000, allocatedOrderedQtyTon: 20 },
            { contractDirection: 'sale', folioContractId: saleY.id, allocatedOrderedBoxQty: 500, allocatedOrderedQtyTon: 10 },
          ],
        },
      ],
    })

    // Under restricted Alpha scope (sees only buyVis=10t and saleX=20t): MUST NOT fabricate 20t supplied by 10t buyVis!
    const alphaScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: ['fg-alpha'] }
    const wsAlpha = await queryCustomerBusinessWorkspace(pool, alphaScope, { customerKey: 'group:fg-alpha' })
    const buyVisRow = wsAlpha!.purchaseContracts.find((c) => c.folioContractId === buyVis.id)!
    const linkToSaleX = buyVisRow.linkedSaleContracts.find((l) => l.folioContractId === saleX.id)!
    expect(linkToSaleX.evidenceKind).toBe('fulfilled')
    expect(linkToSaleX.fulfilledTon).toBeNull()

    const lineageAlpha = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'contract',
      anchorId: saleX.id,
      customerKey: 'group:fg-alpha',
    })
    const buyVisNode = lineageAlpha!.upstreamPurchases.find((u) => u.folioContractId === buyVis.id)!
    expect(buyVisNode.evidenceKind).toBe('fulfilled')
    expect(buyVisNode.linkedFulfilledTon).toBeNull()
    expect(buyVisNode.otherDestinations.find((d) => d.folioContractId === saleX.id)?.fulfilledTon).toBeNull()

    // Unambiguous N-purchase x 1-sale line: buySolo1(10t) + buyHidden(20t) -> saleSolo(30t) => buySolo1 supplied exactly 10t
    const buySolo1 = await createFolioContract(pool, {
      title: '多采一销采购1-10吨',
      contractKind: 'purchase',
      documentNature: 'formal',
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-sup'],
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 100, agreedUnit: '吨', unitPrice: 10000, taxBasis: 'tax_inclusive' }],
      actorAuthUserId: 'user-1',
    })
    const saleSolo = await createFolioContract(pool, {
      title: '多采一销销售-30吨',
      contractKind: 'sale',
      documentNature: 'formal',
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 100, agreedUnit: '吨', unitPrice: 14000, taxBasis: 'tax_inclusive' }],
      actorAuthUserId: 'user-1',
    })
    await pool.query(
      `INSERT INTO public.legal_contracts (id, deal_id, direction, contract_number, title, folio_contract_id, currency, tax_basis, owner_auth_user_id) VALUES
        ('lc-buy-solo1', 'deal-alpha-1', 'purchase', $1, $2, $3, 'CNY', 'tax_inclusive', 'user-1'),
        ('lc-sale-solo', 'deal-alpha-1', 'sale', $4, $5, $6, 'CNY', 'tax_inclusive', 'user-1')`,
      [buySolo1.code, buySolo1.title, buySolo1.id, saleSolo.code, saleSolo.title, saleSolo.id],
    )
    await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-04-26',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 1500,
          orderedQtyTon: 30,
          allocations: [
            { contractDirection: 'purchase', folioContractId: buySolo1.id, allocatedOrderedBoxQty: 500, allocatedOrderedQtyTon: 10 },
            { contractDirection: 'purchase', folioContractId: buyHidden.id, allocatedOrderedBoxQty: 1000, allocatedOrderedQtyTon: 20 },
            { contractDirection: 'sale', folioContractId: saleSolo.id, allocatedOrderedBoxQty: 1500, allocatedOrderedQtyTon: 30 },
          ],
        },
      ],
    })
    const wsSolo = await queryCustomerBusinessWorkspace(pool, alphaScope, { customerKey: 'group:fg-alpha' })
    const buySoloRow = wsSolo!.purchaseContracts.find((c) => c.folioContractId === buySolo1.id)!
    expect(buySoloRow.linkedSaleContracts.find((l) => l.folioContractId === saleSolo.id)?.fulfilledTon).toBe(10)
  })

  it('sums ALL matching in-scope allocations on a fulfillment line for deal-level order queries (and returns null on missing price or mixed currencies)', async () => {
    const { pool, saleA, saleB, buyShared } = await createFixturePool()

    // Second sale contract in deal-alpha-1: 14,000 CNY/ton (8t => 112,000.00 CNY)
    const saleA2 = await createFolioContract(pool, {
      title: '阿尔法销售二期合同',
      contractKind: 'sale',
      documentNature: 'formal',
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 50, agreedUnit: '吨', unitPrice: 14000, taxBasis: 'tax_inclusive' }],
      actorAuthUserId: 'user-1',
    })
    // Unpriced sale contract in deal-alpha-1
    const saleAUnpriced = await createFolioContract(pool, {
      title: '阿尔法待定价销售合同',
      contractKind: 'sale',
      documentNature: 'formal',
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 20, agreedUnit: '吨', taxBasis: 'tax_inclusive' }],
      actorAuthUserId: 'user-1',
    })
    // USD sale contract in deal-alpha-1 (to test mixed currency guard)
    const saleAUsd = await createFolioContract(pool, {
      title: '阿尔法美元销售合同',
      contractKind: 'sale',
      documentNature: 'formal',
      customerGroupId: 'fg-alpha',
      currency: 'USD',
      taxBasis: 'tax_inclusive',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 20, agreedUnit: '吨', unitPrice: 2000, taxBasis: 'tax_inclusive' }],
      actorAuthUserId: 'user-1',
    })

    for (const [lid, c] of [
      ['lc-sale-a2-sum', saleA2],
      ['lc-sale-a-unpriced', saleAUnpriced],
      ['lc-sale-a-usd', saleAUsd],
    ] as const) {
      await pool.query(
        `INSERT INTO public.legal_contracts (id, deal_id, direction, contract_number, title, folio_contract_id, currency, tax_basis, owner_auth_user_id)
         VALUES ($1, 'deal-alpha-1', 'sale', $2, $3, $4, $5, 'tax_inclusive', 'user-1')`,
        [lid, c.code, c.title, c.id, c.currency ?? 'CNY'],
      )
    }

    // Batch 1: saleA (600 boxes * 200 = 120,000 CNY, 12t) + saleA2 (400 boxes, 8t * 14,000 = 112,000 CNY) + out-of-deal saleB (10t)
    const batchSum = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-04-27',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 1500,
          orderedQtyTon: 30,
          allocations: [
            { contractDirection: 'purchase', folioContractId: buyShared.id, allocatedOrderedBoxQty: 1500, allocatedOrderedQtyTon: 30 },
            { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 600, allocatedOrderedQtyTon: 12 },
            { contractDirection: 'sale', folioContractId: saleA2.id, allocatedOrderedBoxQty: 400, allocatedOrderedQtyTon: 8 },
            { contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 500, allocatedOrderedQtyTon: 10 },
          ],
        },
      ],
    })

    // Batch 2: saleA (120,000 CNY) + saleAUnpriced (missing price) => top-level amount MUST be null
    const batchMissingPrice = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-04-28',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 800,
          orderedQtyTon: 16,
          allocations: [
            { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 600, allocatedOrderedQtyTon: 12 },
            { contractDirection: 'sale', folioContractId: saleAUnpriced.id, allocatedOrderedBoxQty: 200, allocatedOrderedQtyTon: 4 },
          ],
        },
      ],
    })

    // Batch 3: saleA (CNY) + saleAUsd (USD) => mixed currency, top-level amount & currency MUST be null
    const batchMixedCurrency = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-04-29',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 800,
          orderedQtyTon: 16,
          allocations: [
            { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 600, allocatedOrderedQtyTon: 12 },
            { contractDirection: 'sale', folioContractId: saleAUsd.id, allocatedOrderedBoxQty: 200, allocatedOrderedQtyTon: 4 },
          ],
        },
      ],
    })

    const alphaScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: ['fg-alpha'] }
    const dealOrders = await queryCustomerBusinessOrders(pool, alphaScope, {
      scopeKind: 'deal',
      scopeId: 'deal-alpha-1',
      customerKey: 'group:fg-alpha',
    })
    expect(dealOrders).not.toBeNull()

    const rowSum = dealOrders!.orders.find((o) => o.dispatchBatchId === batchSum.dispatchBatchId)!
    expect(rowSum.orderedBoxQty).toBe(1000)
    expect(rowSum.orderedQtyTon).toBe(20)
    expect(rowSum.currency).toBe('CNY')
    expect(rowSum.orderContractAmount).toBe('232000.00')
    expect(rowSum.saleAllocations).toHaveLength(2)
    expect(rowSum.maskedSaleAllocationCount).toBe(1)

    const rowMissing = dealOrders!.orders.find((o) => o.dispatchBatchId === batchMissingPrice.dispatchBatchId)!
    expect(rowMissing.orderedBoxQty).toBe(800)
    expect(rowMissing.orderedQtyTon).toBe(16)
    expect(rowMissing.orderContractAmount).toBeNull()

    const rowMixed = dealOrders!.orders.find((o) => o.dispatchBatchId === batchMixedCurrency.dispatchBatchId)!
    expect(rowMixed.orderedBoxQty).toBe(800)
    expect(rowMixed.orderedQtyTon).toBe(16)
    expect(rowMixed.currency).toBeNull()
    expect(rowMixed.orderContractAmount).toBeNull()
  })

  it('preserves multi-customer slicing, deduplicated 3-way purchase union, ungrouped sales, null fidelity, and 100% denominator with in-request indexes', async () => {
    const { pool, saleA, buyShared } = await createFixturePool()

    // Second product for product filter test (must not change customer 100% sales denominator)
    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('fp-butter', 'products', 'FP-000002', '{"产品名称":"黄油","规格名称":"25kg/箱","包装单位":"箱","每包装净重":25,"净重单位":"kg"}'::jsonb);
      INSERT INTO public.trade_deals (id, code, name, trade_type, customer_group_id, owner_auth_user_id, status) VALUES
        ('deal-shared-ab', 'DL-SH-001', '跨客户共享子业务', '内贸', 'rcg-alpha', 'user-1', 'active');
    `)

    // Multi-customer deal: contains both Alpha sale (CNY, 10t) and Beta sale (USD, 5t)
    const saleSharedA = await createFolioContract(pool, {
      title: '跨客户共享-阿尔法销售',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 100000,
      productIds: ['fp-butter'],
      productQuotas: [
        { productId: 'fp-butter', agreedQuantity: 400, agreedUnit: '箱', unitWeightKg: 25, unitPrice: 250, taxBasis: 'tax_inclusive' },
      ],
      actorAuthUserId: 'user-1',
    })
    const saleSharedB = await createFolioContract(pool, {
      title: '跨客户共享-贝塔销售',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-beta-bj'],
      customerGroupId: 'fg-beta',
      currency: 'USD',
      taxBasis: 'tax_inclusive',
      totalAmount: 8000,
      productIds: ['fp-butter'],
      productQuotas: [
        { productId: 'fp-butter', agreedQuantity: 200, agreedUnit: '箱', unitWeightKg: 25, unitPrice: 40, taxBasis: 'tax_inclusive' },
      ],
      actorAuthUserId: 'user-2',
    })
    // Ungrouped sale for Alpha with USD + missing tonnage (null must never become 0)
    const saleUngroupedUsd = await createFolioContract(pool, {
      title: '阿尔法未归组美金散单',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      customerGroupId: 'fg-alpha',
      currency: 'USD',
      taxBasis: 'tax_inclusive',
      totalAmount: 12000,
      productIds: ['fp-oil'],
      actorAuthUserId: 'user-1',
    })
    // Purchase matching Alpha via ALL THREE paths simultaneously (direct customer + same deal + linked sale) -> must be counted ONCE
    const purchaseMultiPath = await createFolioContract(pool, {
      title: '三路同命配套采购',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-sup'],
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 60000,
      productIds: ['fp-butter'],
      actorAuthUserId: 'user-1',
    })
    // Purchase linked ONLY via supply link (different deal = stockpile) -> must still appear in Alpha's companion purchases
    const purchaseLinkedOnly = await createFolioContract(pool, {
      title: '仅预占关联配套采购',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-sup'],
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 30000,
      productIds: ['fp-oil'],
      actorAuthUserId: 'user-1',
    })

    await pool.query(
      `INSERT INTO public.legal_contracts (id, deal_id, direction, contract_number, title, folio_contract_id, owner_auth_user_id, status) VALUES
        ('lc-sh-a', 'deal-shared-ab', 'sale', 'SO-SH-A', '跨客户共享-阿尔法销售', $1, 'user-1', 'effective'),
        ('lc-sh-b', 'deal-shared-ab', 'sale', 'SO-SH-B', '跨客户共享-贝塔销售', $2, 'user-2', 'effective'),
        ('lc-p-multi', 'deal-shared-ab', 'purchase', 'PO-MULTI', '三路同命配套采购', $3, 'user-1', 'effective'),
        ('lc-p-link', 'deal-stock', 'purchase', 'PO-LINK', '仅预占关联配套采购', $4, 'user-1', 'effective')`,
      [saleSharedA.id, saleSharedB.id, purchaseMultiPath.id, purchaseLinkedOnly.id],
    )
    await createFolioContractSupplyLink(pool, {
      purchaseContractId: purchaseMultiPath.id,
      salesContractId: saleSharedA.id,
      productId: 'fp-butter',
      actorAuthUserId: 'user-1',
    })
    await createFolioContractSupplyLink(pool, {
      purchaseContractId: purchaseLinkedOnly.id,
      salesContractId: saleA.id,
      productId: 'fp-oil',
      actorAuthUserId: 'user-1',
    })

    // 1. Directory for Alpha-scoped user: Beta is pruned; multi-path purchase deduplicated; USD + CNY kept separate
    const alphaDir = await queryCustomerBusinessCustomers(pool, {
      mode: 'customer_groups',
      allowedFolioGroupIds: ['fg-alpha'],
    })
    expect(alphaDir.customers.map((c) => c.key)).toEqual(['group:fg-alpha'])
    const alphaEntry = alphaDir.customers[0]!
    expect(alphaEntry.saleContractCount).toBe(3) // saleA (20t, CNY 200k) + saleSharedA (10t, CNY 100k) + saleUngroupedUsd (null t, USD 12k)
    expect(alphaEntry.purchaseContractCount).toBe(3) // buyShared + purchaseMultiPath (counted once!) + purchaseLinkedOnly
    expect(alphaEntry.saleTotalTon).toBe(30)
    expect(alphaEntry.saleMissingTonCount).toBe(1)
    expect(alphaEntry.saleAmountsByCurrency).toEqual([
      { currency: 'CNY', amount: '300000.00' },
      { currency: 'USD', amount: '12000.00' },
    ])

    // 2. Workspace with product filter (fp-butter only): 100% sales denominator MUST remain full customer (30t, CNY 300k + USD 12k)
    const filteredWs = await queryCustomerBusinessWorkspace(
      pool,
      { mode: 'all' },
      { customerKey: 'group:fg-alpha', productId: 'fp-butter' },
    )
    expect(filteredWs).not.toBeNull()
    expect(filteredWs!.shareSummary.tonnage.totalTon).toBe(30)
    expect(filteredWs!.shareSummary.tonnage.missingCount).toBe(1)
    expect(filteredWs!.shareSummary.currencies.map((c) => [c.currency, c.totalAmount])).toEqual([
      ['CNY', '300000.00'],
      ['USD', '12000.00'],
    ])
    // Multi-customer deal is flagged as sliced across customers
    const sharedSb = filteredWs!.subBusinesses.find((sb) => sb.id === 'deal-shared-ab')!
    expect(sharedSb.isSlicedAcrossCustomers).toBe(true)
    expect(sharedSb.saleContractCount).toBe(1)
    expect(sharedSb.purchaseContractCount).toBe(1)
    // Ungrouped virtual sub-business preserves null tonnage (never 0)
    const ungroupedSb = filteredWs!.subBusinesses.find((sb) => sb.id === UNGROUPED_SUB_BUSINESS_ID)!
    expect(ungroupedSb.isVirtual).toBe(true)
    expect(ungroupedSb.saleTon).toBeNull()
    expect(ungroupedSb.saleTonMissingCount).toBe(1)
    // Filtered contract list only contains fp-butter contracts, and purchaseMultiPath appears once
    expect(filteredWs!.salesContracts.map((c) => c.folioContractId)).toEqual([saleSharedA.id])
    expect(filteredWs!.purchaseContracts.map((c) => c.folioContractId)).toEqual([purchaseMultiPath.id])

    // Unfiltered Alpha workspace contains all 3 companion purchases with zero duplicates
    const fullAlphaWs = await queryCustomerBusinessWorkspace(
      pool,
      { mode: 'customer_groups', allowedFolioGroupIds: ['fg-alpha'] },
      { customerKey: 'group:fg-alpha' },
    )
    expect(fullAlphaWs).not.toBeNull()
    const purchaseIds = fullAlphaWs!.purchaseContracts.map((c) => c.folioContractId)
    expect(new Set(purchaseIds).size).toBe(purchaseIds.length)
    expect(purchaseIds).toEqual(expect.arrayContaining([buyShared.id, purchaseMultiPath.id, purchaseLinkedOnly.id]))
    expect(purchaseIds).toHaveLength(3)

    // 3. Empty scope still strictly rejects
    const emptyWs = await queryCustomerBusinessWorkspace(
      pool,
      { mode: 'customer_groups', allowedFolioGroupIds: [] },
      { customerKey: 'group:fg-alpha' },
    )
    expect(emptyWs).toBeNull()
  })

  it('[Item #17] supports batch-anchored 4-ring lineage with strict scope isolation and cascading lineage-options filtering', async () => {
    const { pool, saleA, saleB, buyShared, batchA, batchB } = await createFixturePool()

    // 1. Admin batch anchor on warehouse-dispatched batchA: Ring 1 warehouse_pool -> Ring 2 batchA -> Ring 3 saleA -> Ring 4 deal-alpha-1 & fg-alpha
    const adminBatchLineage = await queryCustomerBusinessLineage(
      pool,
      { mode: 'all' },
      { anchorKind: 'batch', anchorId: batchA.dispatchBatchId },
    )
    expect(adminBatchLineage).not.toBeNull()
    expect(adminBatchLineage!.anchor.anchorKind).toBe('batch')
    expect(adminBatchLineage!.anchor.anchorId).toBe(batchA.dispatchBatchId)
    expect(adminBatchLineage!.anchor.dispatchBatchId).toBe(batchA.dispatchBatchId)
    expect(adminBatchLineage!.fulfillmentHub.batches).toHaveLength(1)
    expect(adminBatchLineage!.fulfillmentHub.batches[0]?.isAnchor).toBe(true)
    expect(adminBatchLineage!.fulfillmentHub.batches[0]?.dispatchBatchId).toBe(batchA.dispatchBatchId)
    expect(adminBatchLineage!.upstreamPurchases.map((u) => u.kind)).toEqual(['warehouse_pool'])
    expect(adminBatchLineage!.downstreamSales.map((s) => s.folioContractId)).toEqual([saleA.id])
    expect(adminBatchLineage!.attribution.customerKey).toBe('group:fg-alpha')
    expect(adminBatchLineage!.attribution.subBusinesses.map((sb) => sb.subBusinessId)).toEqual(['deal-alpha-1'])
    // Batch-focused lineage must NOT dump unrelated supplyPlans or other batches
    expect(adminBatchLineage!.fulfillmentHub.supplyPlans).toEqual([])
    expect(adminBatchLineage!.edges.some((e) => e.fromNodeId === 'warehouse:fl-wh')).toBe(true)
    expect(adminBatchLineage!.edges.some((e) => e.toNodeId === `sale:${saleA.id}`)).toBe(true)

    // 2. Scope isolation on batch anchor: Alpha-scoped user can read batchA, CANNOT read Beta-only batchB
    const alphaScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: ['fg-alpha'] }
    const alphaBatchA = await queryCustomerBusinessLineage(
      pool,
      alphaScope,
      { anchorKind: 'batch', anchorId: batchA.dispatchBatchId },
    )
    expect(alphaBatchA).not.toBeNull()
    expect(alphaBatchA!.attribution.customerKey).toBe('group:fg-alpha')

    const alphaBatchB = await queryCustomerBusinessLineage(
      pool,
      alphaScope,
      { anchorKind: 'batch', anchorId: batchB.dispatchBatchId },
    )
    expect(alphaBatchB).toBeNull()

    // Alpha-scoped user passing unauthorized customerKey with visible batchA MUST also return null
    const alphaCrossCust = await queryCustomerBusinessLineage(
      pool,
      alphaScope,
      { anchorKind: 'batch', anchorId: batchA.dispatchBatchId, customerKey: 'group:fg-beta' },
    )
    expect(alphaCrossCust).toBeNull()

    // Cross-group mixed batch: Alpha user sees only Alpha's sale allocation, Beta sale is masked
    const mixedBatch = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-04-25',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 500,
          orderedQtyTon: 10,
          allocations: [
            { contractDirection: 'purchase', folioContractId: buyShared.id, allocatedOrderedBoxQty: 500, allocatedOrderedQtyTon: 10 },
            { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 300, allocatedOrderedQtyTon: 6 },
            { contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 200, allocatedOrderedQtyTon: 4 },
          ],
        },
      ],
    })
    const alphaMixed = await queryCustomerBusinessLineage(
      pool,
      alphaScope,
      { anchorKind: 'batch', anchorId: mixedBatch.dispatchBatchId },
    )
    expect(alphaMixed).not.toBeNull()
    expect(alphaMixed!.upstreamPurchases.map((u) => u.folioContractId)).toEqual([buyShared.id])
    expect(alphaMixed!.downstreamSales.map((s) => s.folioContractId)).toEqual([saleA.id])
    expect(alphaMixed!.fulfillmentHub.batches[0]?.maskedSaleAllocationCount).toBe(1)
    expect(alphaMixed!.edges.some((e) => e.fromNodeId === `purchase:${buyShared.id}`)).toBe(true)

    // 3. Cascading lineage-options query & unauthorized pruning
    const adminAllOptions = await queryCustomerBusinessLineageOptions(pool, { mode: 'all' })
    expect(adminAllOptions.customers.map((c) => c.key)).toEqual(
      expect.arrayContaining(['group:fg-alpha', 'group:fg-beta']),
    )
    expect(adminAllOptions.deals.map((d) => d.id)).toEqual(expect.arrayContaining(['deal-alpha-1', 'deal-beta-1']))
    expect(adminAllOptions.batches.map((b) => b.batchId)).toEqual(
      expect.arrayContaining([batchA.dispatchBatchId, batchB.dispatchBatchId, mixedBatch.dispatchBatchId]),
    )
    expect(adminAllOptions.defaultAnchor).not.toBeNull()

    // Filter by customerKey = group:fg-alpha -> narrows deals, contracts, batches cleanly
    const alphaFilterOptions = await queryCustomerBusinessLineageOptions(pool, { mode: 'all' }, {
      customerKey: 'group:fg-alpha',
    })
    expect(alphaFilterOptions.deals.map((d) => d.id)).toEqual(['deal-alpha-1'])
    expect(alphaFilterOptions.contracts.some((c) => c.folioContractId === saleB.id)).toBe(false)
    expect(alphaFilterOptions.batches.some((b) => b.batchId === batchB.dispatchBatchId)).toBe(false)
    expect(alphaFilterOptions.batches.some((b) => b.batchId === batchA.dispatchBatchId)).toBe(true)

    // Filter by contractId = saleA.id -> narrows batches to those touching saleA
    const saleAOptions = await queryCustomerBusinessLineageOptions(pool, { mode: 'all' }, {
      customerKey: 'group:fg-alpha',
      dealId: 'deal-alpha-1',
      contractId: saleA.id,
    })
    expect(saleAOptions.batches.map((b) => b.batchId).sort()).toEqual(
      [batchA.dispatchBatchId, mixedBatch.dispatchBatchId].sort(),
    )

    // Alpha-scoped user: Beta customer/deal/contract/batch MUST be completely pruned even when queried directly!
    const alphaScopedOptions = await queryCustomerBusinessLineageOptions(pool, alphaScope)
    expect(alphaScopedOptions.customers.map((c) => c.key)).toEqual(['group:fg-alpha'])
    expect(alphaScopedOptions.deals.map((d) => d.id)).toEqual(['deal-alpha-1'])
    expect(alphaScopedOptions.contracts.some((c) => c.folioContractId === saleB.id)).toBe(false)
    expect(alphaScopedOptions.batches.some((b) => b.batchId === batchB.dispatchBatchId)).toBe(false)
    // On mixedBatch (Alpha 6t visible, Beta 4t hidden), saleB contract number must NOT leak AND quantityTon must match visible 6t (never 10t whole-truck!)
    const mixedOpt = alphaScopedOptions.batches.find((b) => b.batchId === mixedBatch.dispatchBatchId)!
    expect(mixedOpt.saleContractNumbers).not.toContain(saleB.code)
    expect(mixedOpt.quantityTon).toBe(6)
    expect(alphaMixed!.fulfillmentHub.batches[0]?.orderedQtyTon).toBe(6)

    // Admin has Alpha + Beta scope: filtering by customerKey=group:fg-alpha finds mixedBatch,
    // and BOTH dropdown quantityTon and batch-anchored canvas report admin's full visible 10t (100% consistent!)
    const adminMixedOpt = adminAllOptions.batches.find((b) => b.batchId === mixedBatch.dispatchBatchId)!
    expect(adminMixedOpt.quantityTon).toBe(10)
    const adminAlphaMixedOpt = alphaFilterOptions.batches.find((b) => b.batchId === mixedBatch.dispatchBatchId)!
    expect(adminAlphaMixedOpt.quantityTon).toBe(10)
    const adminAlphaMixedCanvas = await queryCustomerBusinessLineage(
      pool,
      { mode: 'all' },
      { anchorKind: 'batch', anchorId: mixedBatch.dispatchBatchId, customerKey: 'group:fg-alpha' },
    )
    expect(adminAlphaMixedCanvas!.fulfillmentHub.batches[0]?.orderedQtyTon).toBe(10)

    // Cross-customer batch where visible Alpha allocation lacks tonnage while whole-line ordered_qty_ton=10t (includes hidden Beta 4t):
    // BOTH dropdown quantityTon AND batch canvas orderedQtyTon MUST be null (NEVER fall back to whole-line 10t!)
    const truncatedUnweighedBatch = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-04-26',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 500,
          orderedQtyTon: 10,
          allocations: [
            { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 300, allocatedOrderedQtyTon: 6 },
            { contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 200, allocatedOrderedQtyTon: 4 },
          ],
        },
      ],
    })
    await pool.query(
      `UPDATE pacta.contract_allocations
       SET allocated_ordered_qty_ton = NULL, allocated_pickup_qty_ton = NULL, allocated_received_qty_ton = NULL
       WHERE fulfillment_line_id = $1 AND folio_contract_id = $2`,
      [truncatedUnweighedBatch.lineIds[0], saleA.id],
    )
    const truncatedOptions = await queryCustomerBusinessLineageOptions(pool, alphaScope)
    const truncatedOpt = truncatedOptions.batches.find((b) => b.batchId === truncatedUnweighedBatch.dispatchBatchId)!
    expect(truncatedOpt.quantityTon).toBeNull()
    const truncatedCanvas = await queryCustomerBusinessLineage(
      pool,
      alphaScope,
      { anchorKind: 'batch', anchorId: truncatedUnweighedBatch.dispatchBatchId },
    )
    expect(truncatedCanvas!.fulfillmentHub.batches[0]?.orderedQtyTon).toBeNull()

    // Alpha-scoped user requesting unauthorized customerKey=group:fg-beta -> returns empty deals/contracts/batches
    const alphaProbeBeta = await queryCustomerBusinessLineageOptions(pool, alphaScope, {
      customerKey: 'group:fg-beta',
    })
    expect(alphaProbeBeta.customers.map((c) => c.key)).toEqual(['group:fg-alpha'])
    expect(alphaProbeBeta.deals).toEqual([])
    expect(alphaProbeBeta.contracts).toEqual([])
    expect(alphaProbeBeta.batches).toEqual([])
    expect(alphaProbeBeta.defaultAnchor).toBeNull()
  })

  it('[Item #22] resolves shipToWarehouseName, redacts cross-group masked-sale delivery warehouses, and supports customer-level anchor with full sub-business switcher', async () => {
    const { pool, saleA, saleB, buyShared, batchA, batchB } = await createFixturePool()

    // Add a second sub-business (deal-alpha-2) and sale contract under fg-alpha, plus a Beta-only warehouse location
    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('fl-beta-secret', 'locations', 'FL-000099', '{"仓库名称":"贝塔北京密云专仓","所在地区":"北京"}'::jsonb);
      INSERT INTO public.trade_deals (id, code, name, trade_type, customer_group_id, owner_auth_user_id, status) VALUES
        ('deal-alpha-2', 'DL-A-002', '阿尔法烘焙专线', '内贸', 'rcg-alpha', 'user-1', 'active');
    `)
    const saleA2 = await createFolioContract(pool, {
      title: '阿尔法烘焙12月销售单',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 100000,
      productIds: ['fp-oil'],
      productQuotas: [
        {
          productId: 'fp-oil',
          agreedQuantity: 500,
          agreedUnit: '箱',
          unitWeightKg: 20,
          unitPrice: 200,
          taxBasis: 'tax_inclusive',
        },
      ],
      actorAuthUserId: 'user-1',
    })
    await pool.query(
      `INSERT INTO public.legal_contracts (id, deal_id, direction, contract_number, title, folio_contract_id, owner_auth_user_id, currency)
       VALUES ('lc-sale-a2', 'deal-alpha-2', 'sale', $1, $2, $3, 'user-1', 'CNY')`,
      [saleA2.code, saleA2.title, saleA2.id],
    )

    // Batch with raw ship_to_warehouse_raw (no ship_to_location_id) for Alpha deal-2
    const rawWhBatch = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToWarehouseRaw: '阿尔法松江冷链中转仓',
      orderDate: '2026-04-28',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 250,
          orderedQtyTon: 5,
          allocations: [
            { contractDirection: 'purchase', folioContractId: buyShared.id, allocatedOrderedBoxQty: 250, allocatedOrderedQtyTon: 5 },
            { contractDirection: 'sale', folioContractId: saleA2.id, allocatedOrderedBoxQty: 250, allocatedOrderedQtyTon: 5 },
          ],
        },
      ],
    })

    // Cross-group batch using shared purchase buyShared (visible to Alpha via buyShared) but selling ONLY to Beta (hidden from Alpha!)
    const betaOnlyViaSharedBuy = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-beta',
      customerEntityId: 'fe-beta-bj',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-beta-secret',
      orderDate: '2026-04-29',
      actorAuthUserId: 'user-2',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 150,
          orderedQtyTon: 3,
          allocations: [
            { contractDirection: 'purchase', folioContractId: buyShared.id, allocatedOrderedBoxQty: 150, allocatedOrderedQtyTon: 3 },
            { contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 150, allocatedOrderedQtyTon: 3 },
          ],
        },
      ],
    })

    // 1. Customer-level anchor ('customer', 'group:fg-alpha') aggregates BOTH sub-businesses & resolves shipToWarehouseName
    const alphaScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: ['fg-alpha'] }
    const customerLineage = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'customer',
      anchorId: 'group:fg-alpha',
      batchLimit: 20,
    })
    expect(customerLineage).not.toBeNull()
    expect(customerLineage!.anchor.anchorKind).toBe('customer')
    expect(customerLineage!.anchor.anchorId).toBe('group:fg-alpha')
    expect(customerLineage!.downstreamSales.map((s) => s.folioContractId)).toEqual(
      expect.arrayContaining([saleA.id, saleA2.id]),
    )
    expect(customerLineage!.attribution.subBusinesses.map((sb) => sb.subBusinessId)).toEqual([
      'deal-alpha-1',
      'deal-alpha-2',
    ])
    const sb1 = customerLineage!.attribution.subBusinesses.find((sb) => sb.subBusinessId === 'deal-alpha-1')!
    const sb2 = customerLineage!.attribution.subBusinesses.find((sb) => sb.subBusinessId === 'deal-alpha-2')!
    // 20t + 10t = 30t -> 66.7% and 33.3%
    expect(sb1.saleTon).toBe(20)
    expect(sb2.saleTon).toBe(10)
    expect(sb1.saleTonSharePercent).toBeCloseTo(66.7, 1)
    expect(sb2.saleTonSharePercent).toBeCloseTo(33.3, 1)

    // Verify shipToWarehouseName from location_id (fl-dc -> 阿尔法昆山仓) AND ship_to_warehouse_raw fallback (阿尔法松江冷链中转仓)
    const batchANode = customerLineage!.fulfillmentHub.batches.find((b) => b.dispatchBatchId === batchA.dispatchBatchId)
    const rawWhNode = customerLineage!.fulfillmentHub.batches.find((b) => b.dispatchBatchId === rawWhBatch.dispatchBatchId)
    expect(batchANode?.shipToWarehouseName).toBe('阿尔法昆山仓')
    expect(rawWhNode?.shipToWarehouseName).toBe('阿尔法松江冷链中转仓')

    // 2. Single-deal anchor STILL returns ALL visible sub-businesses of the customer so top attribution switcher is complete!
    const singleDealLineage = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'deal',
      anchorId: 'deal-alpha-2',
    })
    expect(singleDealLineage).not.toBeNull()
    expect(singleDealLineage!.attribution.subBusinesses.map((sb) => sb.subBusinessId)).toEqual([
      'deal-alpha-1',
      'deal-alpha-2',
    ])

    // 3. Cross-group redaction redline: Alpha actor viewing shared purchase contract buyShared sees betaOnlyViaSharedBuy
    //    with 0 visible sales & 1 masked sale -> shipToWarehouseName MUST be null (NEVER "贝塔北京密云专仓"!)
    const sharedBuyLineageAlpha = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'contract',
      anchorId: buyShared.id,
      batchLimit: 20,
    })
    expect(sharedBuyLineageAlpha).not.toBeNull()
    const redactedBatchNode = sharedBuyLineageAlpha!.fulfillmentHub.batches.find(
      (b) => b.dispatchBatchId === betaOnlyViaSharedBuy.dispatchBatchId,
    )
    expect(redactedBatchNode).toBeDefined()
    expect(redactedBatchNode!.saleAllocations).toHaveLength(0)
    expect(redactedBatchNode!.maskedSaleAllocationCount).toBe(1)
    expect(redactedBatchNode!.shipToWarehouseName).toBeNull()

    // Admin with full scope CAN see Beta's warehouse name on that same batch
    const sharedBuyLineageAdmin = await queryCustomerBusinessLineage(
      pool,
      { mode: 'all' },
      { anchorKind: 'contract', anchorId: buyShared.id, batchLimit: 20 },
    )
    const adminBetaBatchNode = sharedBuyLineageAdmin!.fulfillmentHub.batches.find(
      (b) => b.dispatchBatchId === betaOnlyViaSharedBuy.dispatchBatchId,
    )
    expect(adminBetaBatchNode?.shipToWarehouseName).toBe('贝塔北京密云专仓')

    // 4. lineage-options search by delivery warehouse:
    //    - Alpha can search own warehouse "阿尔法松江冷链中转仓" and find rawWhBatch
    const alphaSearchOwnWh = await queryCustomerBusinessLineageOptions(pool, alphaScope, {
      query: '松江冷链中转仓',
    })
    expect(alphaSearchOwnWh.batches.map((b) => b.batchId)).toContain(rawWhBatch.dispatchBatchId)
    expect(
      alphaSearchOwnWh.batches.find((b) => b.batchId === rawWhBatch.dispatchBatchId)?.shipToWarehouseName,
    ).toBe('阿尔法松江冷链中转仓')

    //    - Alpha searching Beta's secret warehouse "密云专仓" MUST NOT return betaOnlyViaSharedBuy or batchB!
    const alphaSearchSecretBetaWh = await queryCustomerBusinessLineageOptions(pool, alphaScope, {
      query: '密云专仓',
    })
    expect(alphaSearchSecretBetaWh.batches).toEqual([])
    const alphaAllOpts = await queryCustomerBusinessLineageOptions(pool, alphaScope)
    const alphaRedactedOpt = alphaAllOpts.batches.find((b) => b.batchId === betaOnlyViaSharedBuy.dispatchBatchId)
    if (alphaRedactedOpt) {
      expect(alphaRedactedOpt.shipToWarehouseName).toBeNull()
      expect(alphaRedactedOpt.summaryLabel).not.toContain('密云专仓')
    }

    // 5. Customer-level IDOR redline: Alpha actor requesting group:fg-beta or unknown customer MUST get null;
    //    requesting __all__ returns ONLY Alpha's scoped data (zero Beta leak), while empty scope gets null.
    const alphaProbeBetaCust = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'customer',
      anchorId: 'group:fg-beta',
    })
    expect(alphaProbeBetaCust).toBeNull()

    const alphaAllOverview = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'customer',
      anchorId: '__all__',
      batchLimit: 20,
    })
    expect(alphaAllOverview).not.toBeNull()
    expect(alphaAllOverview!.anchor.anchorId).toBe(ALL_CUSTOMERS_KEY)
    expect(JSON.stringify(alphaAllOverview)).not.toContain('贝塔')
    expect(alphaAllOverview!.downstreamSales.every((s) => s.customerKey === 'group:fg-alpha')).toBe(true)

    const emptyAllOverview = await queryCustomerBusinessLineage(
      pool,
      { mode: 'customer_groups', allowedFolioGroupIds: [] },
      { anchorKind: 'customer', anchorId: '__all_customers__' },
    )
    expect(emptyAllOverview).toBeNull()

    const adminProbeEmptyCust = await queryCustomerBusinessLineage(
      pool,
      { mode: 'all' },
      { anchorKind: 'customer', anchorId: 'group:fg-nonexistent' },
    )
    expect(adminProbeEmptyCust).toBeNull()
    expect(batchB.dispatchBatchId).toBeTruthy()
  })

  it('[Item #22 Blocker #1 Regression] includes purchase-only sub-business B in customer-level attribution and upstream purchases without polluting sales share', async () => {
    const { pool, saleA } = await createFixturePool()

    // Add sub-business B under fg-alpha that currently ONLY has an active purchase contract (zero sales contracts)
    await pool.query(`
      INSERT INTO public.trade_deals (id, code, name, trade_type, customer_group_id, owner_auth_user_id, status) VALUES
        ('deal-alpha-buy-only', 'DL-A-BUY', '阿尔法预采备货子业务', '内贸', 'rcg-alpha', 'user-1', 'active');
    `)
    const buyOnlyB = await createFolioContract(pool, {
      title: '阿尔法预采棕榈油采购单',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-sup'],
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 160000,
      productIds: ['fp-oil'],
      productQuotas: [
        {
          productId: 'fp-oil',
          agreedQuantity: 1000,
          agreedUnit: '箱',
          unitWeightKg: 20,
          unitPrice: 160,
          taxBasis: 'tax_inclusive',
        },
      ],
      actorAuthUserId: 'user-1',
    })
    await pool.query(
      `INSERT INTO public.legal_contracts (id, deal_id, direction, contract_number, title, folio_contract_id, owner_auth_user_id, currency)
       VALUES ('lc-buy-only-b', 'deal-alpha-buy-only', 'purchase', $1, $2, $3, 'user-1', 'CNY')`,
      [buyOnlyB.code, buyOnlyB.title, buyOnlyB.id],
    )

    const alphaScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: ['fg-alpha'] }

    // 1. Customer-level anchor MUST include BOTH deal-alpha-1 (sale) AND deal-alpha-buy-only (purchase-only),
    //    and Ring 1 upstreamPurchases MUST return buyOnlyB.
    const custLineage = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'customer',
      anchorId: 'group:fg-alpha',
      batchLimit: 20,
    })
    expect(custLineage).not.toBeNull()
    expect(custLineage!.attribution.subBusinesses.map((sb) => sb.subBusinessId)).toEqual([
      'deal-alpha-1',
      'deal-alpha-buy-only',
    ])
    const buyOnlySub = custLineage!.attribution.subBusinesses.find(
      (sb) => sb.subBusinessId === 'deal-alpha-buy-only',
    )!
    expect(buyOnlySub.saleContractCount).toBe(0)
    expect(buyOnlySub.purchaseContractCount).toBe(1)
    expect(buyOnlySub.saleTon).toBeNull()
    expect(buyOnlySub.saleTonSharePercent).toBeNull()
    expect(buyOnlySub.saleAmountsByCurrency).toEqual([])
    expect(custLineage!.upstreamPurchases.map((u) => u.folioContractId)).toContain(buyOnlyB.id)
    expect(custLineage!.downstreamSales.map((s) => s.folioContractId)).toContain(saleA.id)
    // Sales-only denominator remains strictly 20t from deal-alpha-1 (never polluted by purchase-only sub-business)
    expect(custLineage!.attribution.shareSummary.tonnage.totalTon).toBe(20)

    // 2. Single-deal anchor on deal-alpha-1 MUST also keep deal-alpha-buy-only in top attribution switcher
    const dealALineage = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'deal',
      anchorId: 'deal-alpha-1',
    })
    expect(dealALineage).not.toBeNull()
    expect(dealALineage!.attribution.subBusinesses.map((sb) => sb.subBusinessId)).toEqual([
      'deal-alpha-1',
      'deal-alpha-buy-only',
    ])

    // 3. Single-deal anchor on purchase-only deal-alpha-buy-only works identically
    const dealBLineage = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'deal',
      anchorId: 'deal-alpha-buy-only',
    })
    expect(dealBLineage).not.toBeNull()
    expect(dealBLineage!.attribution.subBusinesses.map((sb) => sb.subBusinessId)).toEqual([
      'deal-alpha-1',
      'deal-alpha-buy-only',
    ])
    expect(dealBLineage!.upstreamPurchases.map((u) => u.folioContractId)).toContain(buyOnlyB.id)
  })

  it('[Item #22 Blocker #2 Regression] prevents double-counting cross-sub-business unsplit costs at sub-business level while keeping customer total and order-allocated splits exact', async () => {
    const { pool, saleA, buyShared, batchA } = await createFixturePool()

    // Clear default fixture costs so exact amounts (300 / 100 / 120 + 80) are asserted cleanly
    await pool.query(`
      DELETE FROM public.other_cost_order_allocations;
      DELETE FROM public.other_cost_contracts;
      DELETE FROM public.other_cost_entries;
      DELETE FROM public.other_cost_items;
    `)

    // Create sub-business B (deal-alpha-2) with saleA2 & batchA2 under the same customer fg-alpha
    await pool.query(`
      INSERT INTO public.trade_deals (id, code, name, trade_type, customer_group_id, owner_auth_user_id, status) VALUES
        ('deal-alpha-2', 'DL-A-002', '阿尔法华南子业务', '内贸', 'rcg-alpha', 'user-1', 'active');
    `)
    const saleA2 = await createFolioContract(pool, {
      title: '阿尔法华南销售合同',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 100000,
      productIds: ['fp-oil'],
      productQuotas: [
        {
          productId: 'fp-oil',
          agreedQuantity: 500,
          agreedUnit: '箱',
          unitWeightKg: 20,
          unitPrice: 200,
          taxBasis: 'tax_inclusive',
        },
      ],
      actorAuthUserId: 'user-1',
    })
    await pool.query(
      `INSERT INTO public.legal_contracts (id, deal_id, direction, contract_number, title, folio_contract_id, owner_auth_user_id, currency)
       VALUES ('lc-sale-a2', 'deal-alpha-2', 'sale', $1, $2, $3, 'user-1', 'CNY')`,
      [saleA2.code, saleA2.title, saleA2.id],
    )
    const batchA2 = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-04-28',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 250,
          orderedQtyTon: 5,
          allocations: [
            { contractDirection: 'purchase', folioContractId: buyShared.id, allocatedOrderedBoxQty: 250, allocatedOrderedQtyTon: 5 },
            { contractDirection: 'sale', folioContractId: saleA2.id, allocatedOrderedBoxQty: 250, allocatedOrderedQtyTon: 5 },
          ],
        },
      ],
    })

    // 1) Unsplit 300 CNY cost shared across saleA (deal-alpha-1) and saleA2 (deal-alpha-2)
    await pool.query(
      `INSERT INTO public.other_cost_items (id, code, deal_id, contract_id, cost_type, label, currency, allocation_scope, borne_by)
       VALUES ('cost-shared-ab', 'BC-SHARE-300', NULL, NULL, 'inspection', '跨子业务共享未拆分费用', 'CNY', 'contract_only', 'company');
       INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount)
       VALUES ('ce-shared-ab', 'cost-shared-ab', 'actual', 300.00);
       INSERT INTO public.other_cost_contracts (id, cost_item_id, legal_contract_id, folio_contract_id) VALUES
         ('occ-shared-a', 'cost-shared-ab', 'lc-sale-a', $1),
         ('occ-shared-b', 'cost-shared-ab', 'lc-sale-a2', $2);`,
      [saleA.id, saleA2.id],
    )

    const alphaScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: ['fg-alpha'] }

    const custSharedOnly = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'customer',
      anchorId: 'group:fg-alpha',
      batchLimit: 20,
    })
    const dealASharedOnly = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'deal',
      anchorId: 'deal-alpha-1',
    })
    const dealBSharedOnly = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'deal',
      anchorId: 'deal-alpha-2',
    })

    // Customer-level total MUST count 300.00 once
    expect(custSharedOnly!.fulfillmentHub.costSummaryByBorneAndCurrency).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '300.00', itemCount: 1 },
    ])
    // Neither sub-business A nor sub-business B may double-count the unsplit 300.00 — 100% consistent with single-deal queries!
    const sbACust = custSharedOnly!.attribution.subBusinesses.find((sb) => sb.subBusinessId === 'deal-alpha-1')!
    const sbBCust = custSharedOnly!.attribution.subBusinesses.find((sb) => sb.subBusinessId === 'deal-alpha-2')!
    expect(sbACust.costSummaryByBorneAndCurrency).toEqual([])
    expect(sbBCust.costSummaryByBorneAndCurrency).toEqual([])
    expect(dealASharedOnly!.fulfillmentHub.costSummaryByBorneAndCurrency).toEqual([])
    expect(dealBSharedOnly!.fulfillmentHub.costSummaryByBorneAndCurrency).toEqual([])
    expect(
      dealASharedOnly!.attribution.subBusinesses.find((sb) => sb.subBusinessId === 'deal-alpha-1')!
        .costSummaryByBorneAndCurrency,
    ).toEqual([])
    expect(
      dealBSharedOnly!.attribution.subBusinesses.find((sb) => sb.subBusinessId === 'deal-alpha-2')!
        .costSummaryByBorneAndCurrency,
    ).toEqual([])

    // 2) Add a single-sub-business cost (100 CNY on saleA) and an explicitly order-allocated split cost (120 CNY to batchA + 80 CNY to batchA2)
    await pool.query(
      `INSERT INTO public.other_cost_items (id, code, deal_id, contract_id, cost_type, label, currency, allocation_scope, borne_by) VALUES
         ('cost-a-only', 'BC-A-100', 'deal-alpha-1', 'lc-sale-a', 'sample', '子业务A专属费', 'CNY', 'contract_only', 'company'),
         ('cost-split-ab', 'BC-SPLIT-200', NULL, NULL, 'freight', '按单拆分跨子业务运费', 'CNY', 'order_allocated', 'company');
       INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount) VALUES
         ('ce-a-only', 'cost-a-only', 'actual', 100.00),
         ('ce-split-ab', 'cost-split-ab', 'actual', 200.00);
       INSERT INTO public.other_cost_order_allocations (id, cost_item_id, dispatch_batch_id, fulfillment_line_id, allocated_amount) VALUES
         ('oca-split-a', 'cost-split-ab', $1, $2, 120.00),
         ('oca-split-b', 'cost-split-ab', $3, $4, 80.00);`,
      [batchA.dispatchBatchId, batchA.lineIds[0], batchA2.dispatchBatchId, batchA2.lineIds[0]],
    )

    const custFull = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'customer',
      anchorId: 'group:fg-alpha',
      batchLimit: 20,
    })
    const dealAFull = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'deal',
      anchorId: 'deal-alpha-1',
    })
    const dealBFull = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'deal',
      anchorId: 'deal-alpha-2',
    })

    // Customer total = 300 + 100 + 200 = 600.00 (3 items)
    expect(custFull!.fulfillmentHub.costSummaryByBorneAndCurrency).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '600.00', itemCount: 3 },
    ])
    // Sub-business A = 100 (own) + 120 (order-allocated) = 220.00 (unsplit 300 excluded)
    const sbAFull = custFull!.attribution.subBusinesses.find((sb) => sb.subBusinessId === 'deal-alpha-1')!
    const sbBFull = custFull!.attribution.subBusinesses.find((sb) => sb.subBusinessId === 'deal-alpha-2')!
    expect(sbAFull.costSummaryByBorneAndCurrency).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '220.00', itemCount: 2 },
    ])
    // Sub-business B = 80 (order-allocated) = 80.00 (unsplit 300 excluded)
    expect(sbBFull.costSummaryByBorneAndCurrency).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '80.00', itemCount: 1 },
    ])
    // Exact parity with single-deal queries
    expect(dealAFull!.fulfillmentHub.costSummaryByBorneAndCurrency).toEqual(sbAFull.costSummaryByBorneAndCurrency)
    expect(dealBFull!.fulfillmentHub.costSummaryByBorneAndCurrency).toEqual(sbBFull.costSummaryByBorneAndCurrency)
  })

  it('[Item #22 Exclusive Line Owner Regression] prevents double-counting cross-sub-business carpool fulfillment lines and prevents shared-purchase cross-bleed', async () => {
    const { pool, saleA } = await createFixturePool()

    // Clear default fixture costs so exact amounts (300 / 420 / 510) are asserted cleanly
    await pool.query(`
      DELETE FROM public.other_cost_order_allocations;
      DELETE FROM public.other_cost_contracts;
      DELETE FROM public.other_cost_entries;
      DELETE FROM public.other_cost_items;
    `)

    // Sub-business B (deal-alpha-2) with saleA2 under the same customer fg-alpha
    await pool.query(`
      INSERT INTO public.trade_deals (id, code, name, trade_type, customer_group_id, owner_auth_user_id, status) VALUES
        ('deal-alpha-2', 'DL-A-002', '阿尔法烘焙拼车子业务', '内贸', 'rcg-alpha', 'user-1', 'active');
    `)
    const saleA2 = await createFolioContract(pool, {
      title: '阿尔法子业务B销售合同',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 100000,
      productIds: ['fp-oil'],
      productQuotas: [
        {
          productId: 'fp-oil',
          agreedQuantity: 500,
          agreedUnit: '箱',
          unitWeightKg: 20,
          unitPrice: 200,
          taxBasis: 'tax_inclusive',
        },
      ],
      actorAuthUserId: 'user-1',
    })
    await pool.query(
      `INSERT INTO public.legal_contracts (id, deal_id, direction, contract_number, title, folio_contract_id, owner_auth_user_id, currency)
       VALUES ('lc-sale-a2', 'deal-alpha-2', 'sale', $1, $2, $3, 'user-1', 'CNY')`,
      [saleA2.code, saleA2.title, saleA2.id],
    )

    // Shared upstream purchase contract P placed in deal-alpha-1, supplying BOTH saleA (deal-alpha-1) and saleA2 (deal-alpha-2)
    const buyInDealA = await createFolioContract(pool, {
      title: '子业务A挂靠共享采购单',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-sup'],
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 300000,
      productIds: ['fp-oil'],
      productQuotas: [
        {
          productId: 'fp-oil',
          agreedQuantity: 2000,
          agreedUnit: '箱',
          unitWeightKg: 20,
          unitPrice: 150,
          taxBasis: 'tax_inclusive',
        },
      ],
      actorAuthUserId: 'user-1',
    })
    await pool.query(
      `INSERT INTO public.legal_contracts (id, deal_id, direction, contract_number, title, folio_contract_id, owner_auth_user_id, currency)
       VALUES ('lc-buy-in-a', 'deal-alpha-1', 'purchase', $1, $2, $3, 'user-1', 'CNY')`,
      [buyInDealA.code, buyInDealA.title, buyInDealA.id],
    )

    // 1) Carpool fulfillment line shared by saleA (deal-alpha-1) AND saleA2 (deal-alpha-2) with 300.00 CNY order_allocated cost
    const carpoolBatch = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-04-28',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 400,
          orderedQtyTon: 8,
          allocations: [
            { contractDirection: 'purchase', folioContractId: buyInDealA.id, allocatedOrderedBoxQty: 400, allocatedOrderedQtyTon: 8 },
            { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 250, allocatedOrderedQtyTon: 5 },
            { contractDirection: 'sale', folioContractId: saleA2.id, allocatedOrderedBoxQty: 150, allocatedOrderedQtyTon: 3 },
          ],
        },
      ],
    })
    await pool.query(
      `INSERT INTO public.other_cost_items (id, code, deal_id, contract_id, cost_type, label, currency, allocation_scope, borne_by)
       VALUES ('cost-carpool-300', 'BC-CARPOOL-300', NULL, NULL, 'freight', '跨子业务拼车运费', 'CNY', 'order_allocated', 'company');
       INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount)
       VALUES ('ce-carpool-300', 'cost-carpool-300', 'actual', 300.00);
       INSERT INTO public.other_cost_order_allocations (id, cost_item_id, dispatch_batch_id, fulfillment_line_id, allocated_amount)
       VALUES ('oca-carpool-300', 'cost-carpool-300', $1, $2, 300.00);`,
      [carpoolBatch.dispatchBatchId, carpoolBatch.lineIds[0]],
    )

    const alphaScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: ['fg-alpha'] }
    const step1 = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'customer',
      anchorId: 'group:fg-alpha',
      batchLimit: 20,
    })
    expect(step1).not.toBeNull()
    // Customer total = 300.00 once; neither sub-business A nor sub-business B double-counts the shared carpool line!
    expect(step1!.fulfillmentHub.costSummaryByBorneAndCurrency).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '300.00', itemCount: 1 },
    ])
    expect(
      step1!.attribution.subBusinesses.find((sb) => sb.subBusinessId === 'deal-alpha-1')!
        .costSummaryByBorneAndCurrency,
    ).toEqual([])
    expect(
      step1!.attribution.subBusinesses.find((sb) => sb.subBusinessId === 'deal-alpha-2')!
        .costSummaryByBorneAndCurrency,
    ).toEqual([])

    // 2) Add an exclusive fulfillment line for saleA (120.00 CNY) AND a separate truck from shared buyInDealA to saleA2 (0 cost yet)
    const exclusiveABatch = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-04-29',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 200,
          orderedQtyTon: 4,
          allocations: [
            { contractDirection: 'purchase', folioContractId: buyInDealA.id, allocatedOrderedBoxQty: 200, allocatedOrderedQtyTon: 4 },
            { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 200, allocatedOrderedQtyTon: 4 },
          ],
        },
      ],
    })
    const exclusiveBBatch = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-04-30',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 150,
          orderedQtyTon: 3,
          allocations: [
            { contractDirection: 'purchase', folioContractId: buyInDealA.id, allocatedOrderedBoxQty: 150, allocatedOrderedQtyTon: 3 },
            { contractDirection: 'sale', folioContractId: saleA2.id, allocatedOrderedBoxQty: 150, allocatedOrderedQtyTon: 3 },
          ],
        },
      ],
    })
    await pool.query(
      `INSERT INTO public.other_cost_items (id, code, deal_id, contract_id, cost_type, label, currency, allocation_scope, borne_by)
       VALUES ('cost-excl-a-120', 'BC-EXCL-A-120', NULL, NULL, 'freight', '子业务A独占车次运费', 'CNY', 'order_allocated', 'company');
       INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount)
       VALUES ('ce-excl-a-120', 'cost-excl-a-120', 'actual', 120.00);
       INSERT INTO public.other_cost_order_allocations (id, cost_item_id, dispatch_batch_id, fulfillment_line_id, allocated_amount)
       VALUES ('oca-excl-a-120', 'cost-excl-a-120', $1, $2, 120.00);`,
      [exclusiveABatch.dispatchBatchId, exclusiveABatch.lineIds[0]],
    )

    const step2 = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'customer',
      anchorId: 'group:fg-alpha',
      batchLimit: 20,
    })
    expect(step2).not.toBeNull()
    // Customer total = 300 + 120 = 420.00; sub-business A = 120.00; sub-business B = [] (zero bleed)
    expect(step2!.fulfillmentHub.costSummaryByBorneAndCurrency).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '420.00', itemCount: 2 },
    ])
    expect(
      step2!.attribution.subBusinesses.find((sb) => sb.subBusinessId === 'deal-alpha-1')!
        .costSummaryByBorneAndCurrency,
    ).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '120.00', itemCount: 1 },
    ])
    expect(
      step2!.attribution.subBusinesses.find((sb) => sb.subBusinessId === 'deal-alpha-2')!
        .costSummaryByBorneAndCurrency,
    ).toEqual([])

    // 3) Allocate 90.00 CNY to exclusiveBBatch (whose upstream purchase buyInDealA lives in deal-alpha-1, but downstream sale is exclusively saleA2 in deal-alpha-2):
    //    MUST attribute 90.00 strictly to deal-alpha-2 and NEVER cross-bleed into deal-alpha-1!
    await pool.query(
      `INSERT INTO public.other_cost_items (id, code, deal_id, contract_id, cost_type, label, currency, allocation_scope, borne_by)
       VALUES ('cost-excl-b-90', 'BC-EXCL-B-90', NULL, NULL, 'freight', '子业务B独占车次运费', 'CNY', 'order_allocated', 'company');
       INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount)
       VALUES ('ce-excl-b-90', 'cost-excl-b-90', 'actual', 90.00);
       INSERT INTO public.other_cost_order_allocations (id, cost_item_id, dispatch_batch_id, fulfillment_line_id, allocated_amount)
       VALUES ('oca-excl-b-90', 'cost-excl-b-90', $1, $2, 90.00);`,
      [exclusiveBBatch.dispatchBatchId, exclusiveBBatch.lineIds[0]],
    )

    const step3 = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'customer',
      anchorId: 'group:fg-alpha',
      batchLimit: 20,
    })
    expect(step3).not.toBeNull()
    expect(step3!.fulfillmentHub.costSummaryByBorneAndCurrency).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '510.00', itemCount: 3 },
    ])
    expect(
      step3!.attribution.subBusinesses.find((sb) => sb.subBusinessId === 'deal-alpha-1')!
        .costSummaryByBorneAndCurrency,
    ).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '120.00', itemCount: 1 },
    ])
    expect(
      step3!.attribution.subBusinesses.find((sb) => sb.subBusinessId === 'deal-alpha-2')!
        .costSummaryByBorneAndCurrency,
    ).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '90.00', itemCount: 1 },
    ])
  })

  it('[Plan A] supports ALL_CUSTOMERS_KEY true overview with strict scope & bundle-cost isolation, honest cross-customer attribution, and statusFilter', async () => {
    const { pool, saleA, saleB, buyShared } = await createFixturePool()

    // Create a stockpile-only purchase contract (0 downstream sales)
    const buyStockpileOnly = await createFolioContract(pool, {
      title: '纯备货棕榈油采购单',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-sup'],
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 90000,
      productIds: ['fp-oil'],
      actorAuthUserId: 'user-1',
    })

    // Create an archived sale contract under Alpha to verify statusFilter
    const saleAArchived = await createFolioContract(pool, {
      title: '阿尔法历史已归档销售单',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 50000,
      productIds: ['fp-oil'],
      actorAuthUserId: 'user-1',
    })
    await pool.query(`UPDATE folio.contracts SET status = 'archived' WHERE id = $1`, [saleAArchived.id])

    // Create a carpool dispatch batch serving BOTH Alpha (saleA) and Beta (saleB)
    const carpoolBatch = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-04-30',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 400,
          orderedQtyTon: 8,
          allocations: [
            { contractDirection: 'purchase', folioContractId: buyShared.id, allocatedOrderedBoxQty: 400, allocatedOrderedQtyTon: 8 },
            { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 250, allocatedOrderedQtyTon: 5 },
            { contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 150, allocatedOrderedQtyTon: 3 },
          ],
        },
      ],
    })

    // Create a multi-customer deal containing BOTH Alpha & Beta sales + a deal-level unsplit bundle cost
    await pool.query(`
      INSERT INTO public.trade_deals (id, code, name, trade_type, customer_group_id, owner_auth_user_id, status) VALUES
        ('deal-mixed-ab', 'DL-MIX-AB', '跨客户混装子业务', '内贸', 'rcg-alpha', 'user-1', 'active');
    `)
    const saleMixedA = await createFolioContract(pool, {
      title: '混装阿尔法销单',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 20000,
      productIds: ['fp-oil'],
      actorAuthUserId: 'user-1',
    })
    const saleMixedB = await createFolioContract(pool, {
      title: '混装贝塔销单',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-beta-bj'],
      customerGroupId: 'fg-beta',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 30000,
      productIds: ['fp-oil'],
      actorAuthUserId: 'user-2',
    })
    await pool.query(
      `INSERT INTO public.legal_contracts (id, deal_id, direction, contract_number, title, folio_contract_id, owner_auth_user_id, currency) VALUES
         ('lc-mix-a', 'deal-mixed-ab', 'sale', $1, $2, $3, 'user-1', 'CNY'),
         ('lc-mix-b', 'deal-mixed-ab', 'sale', $4, $5, $6, 'user-2', 'CNY');
       INSERT INTO public.other_cost_items (id, code, deal_id, contract_id, cost_type, label, currency, allocation_scope, borne_by)
       VALUES ('cost-mixed-deal-bundle', 'BC-MIX-999', 'deal-mixed-ab', NULL, 'warehousing', '跨客户整包仓储费', 'CNY', 'contract_only', 'company');
       INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount)
       VALUES ('ce-mixed-deal-bundle', 'cost-mixed-deal-bundle', 'actual', 999.00);`,
      [saleMixedA.code, saleMixedA.title, saleMixedA.id, saleMixedB.code, saleMixedB.title, saleMixedB.id],
    )

    const alphaScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: ['fg-alpha'] }
    const emptyScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: [] as string[] }

    // 1. queryCustomerBusinessLineageOptions returns ALL_CUSTOMERS_KEY as defaultAnchor when visible data exists, null when empty
    const adminOpts = await queryCustomerBusinessLineageOptions(pool, { mode: 'all' })
    expect(adminOpts.defaultAnchor).toEqual({
      anchorKind: 'customer',
      anchorId: ALL_CUSTOMERS_KEY,
      label: '全部客户',
      customerKey: ALL_CUSTOMERS_KEY,
    })
    const emptyOpts = await queryCustomerBusinessLineageOptions(pool, emptyScope)
    expect(emptyOpts.defaultAnchor).toBeNull()

    // 2. Global admin querying __all_customers__ (alias for ALL_CUSTOMERS_KEY) sees BOTH Alpha & Beta with customerDisplayName on downstreamSales
    const adminAll = await queryCustomerBusinessLineage(
      pool,
      { mode: 'all' },
      { anchorKind: 'customer', anchorId: '__all_customers__', batchLimit: 20, statusFilter: 'active' },
    )
    expect(adminAll).not.toBeNull()
    expect(adminAll!.anchor.anchorKind).toBe('customer')
    expect(adminAll!.anchor.anchorId).toBe(ALL_CUSTOMERS_KEY)
    expect(adminAll!.downstreamSales.some((s) => s.folioContractId === saleA.id && s.customerKey === 'group:fg-alpha' && s.customerDisplayName === '阿尔法集团')).toBe(true)
    expect(adminAll!.downstreamSales.some((s) => s.folioContractId === saleB.id && s.customerKey === 'group:fg-beta' && s.customerDisplayName === '贝塔集团')).toBe(true)
    // Active statusFilter excludes archived saleAArchived
    expect(adminAll!.downstreamSales.some((s) => s.folioContractId === saleAArchived.id)).toBe(false)

    // Archived statusFilter returns ONLY archived contracts
    const adminArchived = await queryCustomerBusinessLineage(
      pool,
      { mode: 'all' },
      { anchorKind: 'customer', anchorId: ALL_CUSTOMERS_KEY, batchLimit: 20, statusFilter: 'archived' },
    )
    expect(adminArchived).not.toBeNull()
    expect(adminArchived!.downstreamSales.map((s) => s.folioContractId)).toEqual([saleAArchived.id])

    // 3. Restricted Alpha scope querying ALL_CUSTOMERS_KEY: strictly isolated from Beta & unsplit mixed-deal bundle cost has scopedAmount === null!
    const alphaAll = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'customer',
      anchorId: '__all_customers__',
      batchLimit: 20,
      statusFilter: 'active',
    })
    expect(alphaAll).not.toBeNull()
    expect(JSON.stringify(alphaAll)).not.toContain('贝塔')
    expect(alphaAll!.downstreamSales.every((s) => s.customerKey === 'group:fg-alpha')).toBe(true)
    const mixedBundleForAlpha = alphaAll!.fulfillmentHub.costs.find((c) => c.id === 'cost-mixed-deal-bundle')
    expect(mixedBundleForAlpha).toBeDefined()
    expect(mixedBundleForAlpha!.isScopeTruncated).toBe(true)
    expect(mixedBundleForAlpha!.scopedAmount).toBeNull()
    expect(mixedBundleForAlpha!.effectiveAmount).toBeNull()
    expect(JSON.stringify(alphaAll!.fulfillmentHub.costs)).not.toContain('999.00')
    // Empty scope MUST return null
    expect(
      await queryCustomerBusinessLineage(pool, emptyScope, {
        anchorKind: 'customer',
        anchorId: '__all_customers__',
      }),
    ).toBeNull()

    // 4. Honest cross-customer attribution:
    //    - Shared purchase contract (buyShared) under admin -> attribution.customerKey === ALL_CUSTOMERS_KEY, involvedCustomers has BOTH Alpha & Beta
    const sharedPurchaseAdmin = await queryCustomerBusinessLineage(
      pool,
      { mode: 'all' },
      { anchorKind: 'contract', anchorId: buyShared.id, batchLimit: 20 },
    )
    expect(sharedPurchaseAdmin).not.toBeNull()
    expect(sharedPurchaseAdmin!.attribution.customerKey).toBe(ALL_CUSTOMERS_KEY)
    expect(sharedPurchaseAdmin!.attribution.involvedCustomers.map((c) => c.customerKey).sort()).toEqual([
      'group:fg-alpha',
      'group:fg-beta',
    ])

    //    - Carpool dispatch batch (carpoolBatch) under admin -> attribution.customerKey === ALL_CUSTOMERS_KEY, involvedCustomers has BOTH Alpha & Beta
    const carpoolAdmin = await queryCustomerBusinessLineage(
      pool,
      { mode: 'all' },
      { anchorKind: 'batch', anchorId: carpoolBatch.dispatchBatchId, batchLimit: 20 },
    )
    expect(carpoolAdmin).not.toBeNull()
    expect(carpoolAdmin!.attribution.customerKey).toBe(ALL_CUSTOMERS_KEY)
    expect(carpoolAdmin!.attribution.involvedCustomers.map((c) => c.customerKey).sort()).toEqual([
      'group:fg-alpha',
      'group:fg-beta',
    ])

    //    - Stockpile purchase with 0 downstream sales -> attribution.customerKey === ALL_CUSTOMERS_KEY, involvedCustomers === []
    const stockpileAdmin = await queryCustomerBusinessLineage(
      pool,
      { mode: 'all' },
      { anchorKind: 'contract', anchorId: buyStockpileOnly.id },
    )
    expect(stockpileAdmin).not.toBeNull()
    expect(stockpileAdmin!.attribution.customerKey).toBe(ALL_CUSTOMERS_KEY)
    expect(stockpileAdmin!.attribution.involvedCustomers).toEqual([])

    //    - Restricted Alpha scope viewing buyShared only sees Alpha (1 customer -> single-customer attribution, zero Beta leak)
    const sharedPurchaseAlpha = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'contract',
      anchorId: buyShared.id,
      batchLimit: 20,
    })
    expect(sharedPurchaseAlpha).not.toBeNull()
    expect(sharedPurchaseAlpha!.attribution.customerKey).toBe('group:fg-alpha')
    expect(sharedPurchaseAlpha!.attribution.involvedCustomers.map((c) => c.customerKey)).toEqual(['group:fg-alpha'])
  })

  it('[Plan A Verifier Blockers #1/#2/#3 Regression] redacts mixed-deal bundle effectiveAmount, detects archived unauthorized owner contracts under statusFilter=active, and blocks Beta-only legacy executions', async () => {
    const { pool } = await createFixturePool()

    // Clear default fixture costs & executions so exact empty summaries and zero leaks are asserted cleanly
    await pool.query(`
      DELETE FROM public.other_cost_order_allocations;
      DELETE FROM public.other_cost_contracts;
      DELETE FROM public.other_cost_entries;
      DELETE FROM public.other_cost_items;
      DELETE FROM public.executions;
    `)

    await pool.query(`
      INSERT INTO public.trade_deals (id, code, name, trade_type, customer_group_id, owner_auth_user_id, status) VALUES
        ('deal-mixed-ab', 'DL-MIX-V', '跨权限混合业务', '内贸', 'rcg-alpha', 'user-1', 'active');
    `)

    const saleMixedA = await createFolioContract(pool, {
      title: '混合业务阿尔法销单',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      customerGroupId: 'fg-alpha',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 20000,
      productIds: ['fp-oil'],
      actorAuthUserId: 'user-1',
    })
    const saleMixedB = await createFolioContract(pool, {
      title: '混合业务贝塔销单',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-beta-bj'],
      customerGroupId: 'fg-beta',
      currency: 'CNY',
      taxBasis: 'tax_inclusive',
      totalAmount: 30000,
      productIds: ['fp-oil'],
      actorAuthUserId: 'user-2',
    })

    await pool.query(
      `INSERT INTO public.legal_contracts (id, deal_id, direction, contract_number, title, folio_contract_id, owner_auth_user_id, currency) VALUES
         ('lc-mix-a', 'deal-mixed-ab', 'sale', $1, $2, $3, 'user-1', 'CNY'),
         ('lc-mix-b', 'deal-mixed-ab', 'sale', $4, $5, $6, 'user-2', 'CNY');
       INSERT INTO public.other_cost_items (id, code, deal_id, contract_id, cost_type, label, currency, allocation_scope, borne_by) VALUES
         ('cost-mixed-999', 'BC-MIX-999', 'deal-mixed-ab', NULL, 'warehousing', '混合业务整包仓储费', 'CNY', 'contract_only', 'company'),
         ('cost-direct-mix-a', 'BC-MIX-A-100', 'deal-mixed-ab', 'lc-mix-a', 'sample', '混合业务阿尔法直挂合同费', 'CNY', 'contract_only', 'company'),
         ('cost-direct-mix-b', 'BC-MIX-B-222', 'deal-mixed-ab', 'lc-mix-b', 'sample', '混合业务贝塔直挂合同费', 'CNY', 'contract_only', 'company');
       INSERT INTO public.other_cost_entries (id, cost_item_id, entry_type, amount) VALUES
         ('ce-mixed-999', 'cost-mixed-999', 'actual', 999.00),
         ('ce-direct-mix-a', 'cost-direct-mix-a', 'actual', 100.00),
         ('ce-direct-mix-b', 'cost-direct-mix-b', 'actual', 222.00);
       INSERT INTO public.executions (id, deal_id, sale_contract_id, purchase_contract_id, reference, execution_date, quantity, quantity_unit)
       VALUES ('ex-mixed-beta-only', 'deal-mixed-ab', 'lc-mix-b', NULL, 'BETA-LEGACY-777', '2026-04-29', 12.5, '吨');`,
      [saleMixedA.code, saleMixedA.title, saleMixedA.id, saleMixedB.code, saleMixedB.title, saleMixedB.id],
    )

    const alphaScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: ['fg-alpha'] }
    const owner1Scope = { mode: 'owners' as const, visibleOwnerAuthUserIds: ['user-1'] }

    // Blocker #1 + Direct-contract precision: Alpha customer_groups querying ALL_CUSTOMERS_KEY & group:fg-alpha:
    // - Pure deal bundle 999.00 has isScopeTruncated=true, scopedAmount=null, effectiveAmount=null
    // - Direct cost on visible Alpha contract lc-mix-a (100.00) stays untruncated and IS counted in summary
    // - Direct cost on hidden Beta contract lc-mix-b (222.00) is completely excluded (zero shell leak)
    const alphaCostsAll = await queryCustomerBusinessCosts(pool, alphaScope, {
      scopeKind: 'customer',
      scopeId: ALL_CUSTOMERS_KEY,
      statusFilter: 'active',
    })
    expect(alphaCostsAll).not.toBeNull()
    const alphaBundleRow = alphaCostsAll!.costs.find((c) => c.id === 'cost-mixed-999')
    expect(alphaBundleRow).toBeDefined()
    expect(alphaBundleRow!.isScopeTruncated).toBe(true)
    expect(alphaBundleRow!.scopedAmount).toBeNull()
    expect(alphaBundleRow!.effectiveAmount).toBeNull()
    expect(alphaBundleRow!.estimatedAmount).toBeNull()
    expect(alphaBundleRow!.actualAmount).toBeNull()
    expect(alphaBundleRow!.offsetAmount).toBeNull()
    const alphaDirectRow = alphaCostsAll!.costs.find((c) => c.id === 'cost-direct-mix-a')
    expect(alphaDirectRow).toBeDefined()
    expect(alphaDirectRow!.isScopeTruncated).toBe(false)
    expect(alphaDirectRow!.scopedAmount).toBe('100.00')
    expect(alphaDirectRow!.effectiveAmount).toBe('100.00')
    expect(alphaCostsAll!.costs.find((c) => c.id === 'cost-direct-mix-b')).toBeUndefined()
    expect(alphaCostsAll!.summaryByBorneAndCurrency).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '100.00', itemCount: 1 },
    ])
    expect(JSON.stringify(alphaCostsAll)).not.toContain('999.00')
    expect(JSON.stringify(alphaCostsAll)).not.toContain('222.00')

    const alphaCostsSingle = await queryCustomerBusinessCosts(pool, alphaScope, {
      scopeKind: 'customer',
      scopeId: 'group:fg-alpha',
      statusFilter: 'active',
    })
    expect(alphaCostsSingle).not.toBeNull()
    expect(alphaCostsSingle!.costs.find((c) => c.id === 'cost-direct-mix-a')?.scopedAmount).toBe('100.00')
    expect(alphaCostsSingle!.costs.find((c) => c.id === 'cost-direct-mix-a')?.isScopeTruncated).toBe(false)
    expect(alphaCostsSingle!.costs.find((c) => c.id === 'cost-direct-mix-b')).toBeUndefined()
    expect(alphaCostsSingle!.summaryByBorneAndCurrency).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '100.00', itemCount: 1 },
    ])

    const alphaLineageAll = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'customer',
      anchorId: ALL_CUSTOMERS_KEY,
      batchLimit: 20,
      statusFilter: 'active',
    })
    expect(alphaLineageAll).not.toBeNull()
    const alphaLineageBundle = alphaLineageAll!.fulfillmentHub.costs.find((c) => c.id === 'cost-mixed-999')
    expect(alphaLineageBundle).toBeDefined()
    expect(alphaLineageBundle!.isScopeTruncated).toBe(true)
    expect(alphaLineageBundle!.scopedAmount).toBeNull()
    expect(alphaLineageBundle!.effectiveAmount).toBeNull()
    expect(alphaLineageAll!.fulfillmentHub.costs.find((c) => c.id === 'cost-direct-mix-a')?.scopedAmount).toBe('100.00')
    expect(alphaLineageAll!.fulfillmentHub.costs.find((c) => c.id === 'cost-direct-mix-b')).toBeUndefined()
    expect(alphaLineageAll!.fulfillmentHub.costSummaryByBorneAndCurrency).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '100.00', itemCount: 1 },
    ])
    expect(JSON.stringify(alphaLineageAll!.fulfillmentHub.costs)).not.toContain('999.00')
    expect(JSON.stringify(alphaLineageAll!.fulfillmentHub.costs)).not.toContain('222.00')

    // Blocker #3: Beta-only legacy execution on deal-mixed-ab must NEVER leak to Alpha (all-customers, single-customer, or deal view),
    // while global admin querying ALL_CUSTOMERS_KEY CAN see it normally.
    const alphaOrdersAll = await queryCustomerBusinessOrders(pool, alphaScope, {
      scopeKind: 'customer',
      scopeId: ALL_CUSTOMERS_KEY,
      statusFilter: 'active',
    })
    const alphaOrdersSingle = await queryCustomerBusinessOrders(pool, alphaScope, {
      scopeKind: 'customer',
      scopeId: 'group:fg-alpha',
      statusFilter: 'active',
    })
    const alphaOrdersDeal = await queryCustomerBusinessOrders(pool, alphaScope, {
      scopeKind: 'deal',
      scopeId: 'deal-mixed-ab',
      statusFilter: 'active',
    })
    expect(JSON.stringify(alphaOrdersAll)).not.toContain('BETA-LEGACY-777')
    expect(JSON.stringify(alphaOrdersSingle)).not.toContain('BETA-LEGACY-777')
    expect(JSON.stringify(alphaOrdersDeal)).not.toContain('BETA-LEGACY-777')
    expect(JSON.stringify(alphaLineageAll!.fulfillmentHub.batches)).not.toContain('BETA-LEGACY-777')

    const adminLineageAll = await queryCustomerBusinessLineage(
      pool,
      { mode: 'all' },
      { anchorKind: 'customer', anchorId: ALL_CUSTOMERS_KEY, batchLimit: 20, statusFilter: 'active' },
    )
    expect(adminLineageAll).not.toBeNull()
    const betaLegacyBatch = adminLineageAll!.fulfillmentHub.batches.find((b) => b.batchCode === 'BETA-LEGACY-777')
    expect(betaLegacyBatch).toBeDefined()
    expect(betaLegacyBatch!.orderedQtyTon).toBe(12.5)

    // Blocker #2: Archive user-2's saleMixedB; user-1 (owners mode) with statusFilter='active' MUST still detect the unauthorized
    // archived contract on deal-mixed-ab -> 999.00 bundle has scopedAmount=null & effectiveAmount=null,
    // while user-1's own lc-mix-a direct cost (100.00) stays intact and Beta's 222.00 stays excluded!
    await pool.query(`UPDATE folio.contracts SET status = 'archived' WHERE id = $1`, [saleMixedB.id])

    const owner1CostsActive = await queryCustomerBusinessCosts(pool, owner1Scope, {
      scopeKind: 'customer',
      scopeId: ALL_CUSTOMERS_KEY,
      statusFilter: 'active',
    })
    expect(owner1CostsActive).not.toBeNull()
    const owner1BundleRow = owner1CostsActive!.costs.find((c) => c.id === 'cost-mixed-999')
    expect(owner1BundleRow).toBeDefined()
    expect(owner1BundleRow!.isScopeTruncated).toBe(true)
    expect(owner1BundleRow!.scopedAmount).toBeNull()
    expect(owner1BundleRow!.effectiveAmount).toBeNull()
    expect(owner1CostsActive!.costs.find((c) => c.id === 'cost-direct-mix-a')?.scopedAmount).toBe('100.00')
    expect(owner1CostsActive!.costs.find((c) => c.id === 'cost-direct-mix-b')).toBeUndefined()
    expect(owner1CostsActive!.summaryByBorneAndCurrency).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '100.00', itemCount: 1 },
    ])
    expect(JSON.stringify(owner1CostsActive)).not.toContain('999.00')
    expect(JSON.stringify(owner1CostsActive)).not.toContain('222.00')

    const owner1LineageActive = await queryCustomerBusinessLineage(pool, owner1Scope, {
      anchorKind: 'customer',
      anchorId: ALL_CUSTOMERS_KEY,
      batchLimit: 20,
      statusFilter: 'active',
    })
    expect(owner1LineageActive).not.toBeNull()
    expect(owner1LineageActive!.fulfillmentHub.costSummaryByBorneAndCurrency).toEqual([
      { borneBy: 'company', currency: 'CNY', totalScopedAmount: '100.00', itemCount: 1 },
    ])
    expect(JSON.stringify(owner1LineageActive!.fulfillmentHub.costs)).not.toContain('999.00')
    expect(JSON.stringify(owner1LineageActive!.fulfillmentHub.costs)).not.toContain('222.00')
  })

  it('[Item #24] eliminates repeated information_schema queries and bounds total SQL count on warm ALL_CUSTOMERS_KEY lineage queries', async () => {
    const { pool } = await createFixturePool()
    await pool.query(`
      CREATE TABLE IF NOT EXISTS public.contract_lines (
        id text PRIMARY KEY, contract_id text NOT NULL, product_id text NOT NULL,
        quantity numeric(18,3), quantity_unit text, unit_weight_kg numeric(18,4),
        pricing_mode text, unit_price numeric(18,6), total_amount numeric(18,2),
        tax_basis text, tax_rate numeric(5,2), sort_order integer DEFAULT 0, created_at timestamptz DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS public.contract_links (
        id text PRIMARY KEY, purchase_contract_id text NOT NULL, sale_contract_id text NOT NULL
      );
      CREATE TABLE IF NOT EXISTS public.richer_profiles (auth_user_id text PRIMARY KEY, display_name text);
      CREATE TABLE IF NOT EXISTS pacta.user_profiles (auth_user_id text PRIMARY KEY, display_name text);
    `)

    const saleA = await createFolioContract(pool, {
      title: '热点提速测试销售合同',
      contractKind: 'sale',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-alpha-sh'],
      customerGroupId: 'fg-alpha',
      productIds: ['fp-oil'],
      productQuotas: [{ productId: 'fp-oil', agreedQuantity: 100, agreedUnit: '吨', unitPrice: 10000 }],
      currency: 'CNY',
      actorAuthUserId: 'user-1',
    })
    await pool.query(
      `INSERT INTO public.trade_deals (id, code, name, customer_group_id, owner_auth_user_id)
       VALUES ('deal-perf-1', 'D-PERF-1', '性能回归业务', 'fg-alpha', 'user-1');
       INSERT INTO public.legal_contracts (id, deal_id, direction, contract_number, title, folio_contract_id, owner_auth_user_id)
       VALUES ('lc-perf-1', 'deal-perf-1', 'sale', $1, $2, $3, 'user-1');`,
      [saleA.code, saleA.title, saleA.id],
    )

    // Positive-only cache safety: false must NOT be cached across dynamic CREATE TABLE, and column Set copies stay isolated
    expect(await safeCoreTableExists(pool, 'public', 'temp_dynamic_probe_tbl')).toBe(false)
    await pool.query(`CREATE TABLE public.temp_dynamic_probe_tbl (id text PRIMARY KEY)`)
    expect(await safeCoreTableExists(pool, 'public', 'temp_dynamic_probe_tbl')).toBe(true)
    const cols1 = await safeCoreTableColumns(pool, 'public', 'temp_dynamic_probe_tbl')
    expect(cols1.has('id')).toBe(true)
    cols1.add('mutated_by_caller')
    const cols2 = await safeCoreTableColumns(pool, 'public', 'temp_dynamic_probe_tbl')
    expect(cols2.has('mutated_by_caller')).toBe(false)
    await pool.query(`ALTER TABLE public.temp_dynamic_probe_tbl ADD COLUMN extra_note text`)
    clearCoreSchemaCache(pool)
    const cols3 = await safeCoreTableColumns(pool, 'public', 'temp_dynamic_probe_tbl')
    expect(cols3.has('extra_note')).toBe(true)

    let totalQueryCount = 0
    let infoSchemaCount = 0
    const origQuery = pool.query.bind(pool)
    const countingPool = new Proxy(pool, {
      get(target, prop, receiver) {
        if (prop === 'query') {
          return (sql: unknown, params?: unknown[]) => {
            totalQueryCount += 1
            const text = typeof sql === 'string' ? sql : String((sql as { text?: unknown })?.text ?? '')
            if (/information_schema/i.test(text)) infoSchemaCount += 1
            return origQuery(sql as Parameters<Pool['query']>[0], params as never)
          }
        }
        return Reflect.get(target, prop, receiver)
      },
    }) as unknown as Pool

    // Warm up 1st query (populates WeakMap metadata cache on countingPool)
    const warmup = await queryCustomerBusinessLineage(
      countingPool,
      { mode: 'all' },
      { anchorKind: 'customer', anchorId: ALL_CUSTOMERS_KEY },
    )
    expect(warmup).not.toBeNull()

    // Measure 2nd (warm) query
    totalQueryCount = 0
    infoSchemaCount = 0
    const warmResult = await queryCustomerBusinessLineage(
      countingPool,
      { mode: 'all' },
      { anchorKind: 'customer', anchorId: ALL_CUSTOMERS_KEY },
    )
    expect(warmResult).not.toBeNull()
    expect(warmResult!.downstreamSales.some((s) => s.folioContractId === saleA.id)).toBe(true)
    expect(infoSchemaCount).toBe(0)
    expect(totalQueryCount).toBeLessThan(25)
  })

  it('[Item #25] derives 4 fulfillmentModes, loads whole-contract purchase progress & multi-vehicle driver info without driver_id_card, and strictly redacts receiver/driver PII on cross-group masked orders', async () => {
    const { pool, saleA, saleB, buyShared } = await createFixturePool()

    // Ensure Beta secret warehouse exists in folio.records
    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('fl-beta-secret-25', 'locations', 'FL-BETA-25', '{"仓库名称":"贝塔绝密冷库25","所在地区":"北京"}'::jsonb),
        ('fl-stockpile-wh-25', 'locations', 'FL-STK-25', '{"仓库名称":"合肥备库中转仓","所在地区":"合肥"}'::jsonb)
      ON CONFLICT (id) DO NOTHING
    `)

    // 1. Stockpile inbound batch (purchase-only, 0 sales -> stockpile_inbound), 2 vehicles on batch
    const stockpileBatch = await createPactaOrderBatch(pool, {
      businessType: 'stockpile',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'supplier_factory',
      shipToLocationId: 'fl-stockpile-wh-25',
      orderDate: '2026-05-01',
      pickupDate: '2026-05-02',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 500,
          orderedQtyTon: 10,
          allocations: [
            { contractDirection: 'purchase', folioContractId: buyShared.id, allocatedOrderedBoxQty: 500, allocatedOrderedQtyTon: 10 },
          ],
        },
      ],
    })
    await pool.query(
      `INSERT INTO pacta.vehicle_groups (id, code, dispatch_batch_id, vehicle_number, vehicle_type, driver_name, driver_phone, driver_id_card, created_at)
       VALUES
         ('vg-25-1', 'PV-250001', $1, '苏A11111', '17.5米挂车', '张师傅', '13811112222', '320101198001019999', '2026-05-01T08:00:00Z'),
         ('vg-25-2', 'PV-250002', $1, '苏A22222', '13米高栏', '李师傅', '13933334444', '320101198502028888', '2026-05-01T09:00:00Z')`,
      [stockpileBatch.dispatchBatchId],
    )
    // Assign the 2nd vehicle to the line -> must be promoted to vehicles[0] with isAssignedToLine = true
    await pool.query(
      `UPDATE pacta.dispatch_batches SET pickup_date = '2026-05-02' WHERE id = $1`,
      [stockpileBatch.dispatchBatchId],
    )
    await pool.query(
      `UPDATE pacta.fulfillment_lines
       SET vehicle_group_id = 'vg-25-2', pickup_box_qty = 500, pickup_qty_ton = 10, pickup_status = 'picked_up'
       WHERE id = $1`,
      [stockpileBatch.lineIds[0]],
    )

    // 2. Warehouse outbound batch (from xsy_port_warehouse, 0 purchase allocs, saleA -> warehouse_outbound) with variance
    const outboundBatch = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-dc',
      receivingCompanyName: '阿尔法华东物流中心',
      receiverName: '陈仓管',
      receiverPhone: '13700009999',
      receiverAddress: '上海市松江区物流大道88号',
      notes: '请提前两小时联系预约卸货',
      orderDate: '2026-05-03',
      shippingDate: '2026-05-04',
      arrivalDate: '2026-05-05',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 200,
          orderedQtyTon: 4,
          allocations: [
            { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 200, allocatedOrderedQtyTon: 4 },
          ],
        },
      ],
    })
    await pool.query(
      `INSERT INTO pacta.vehicle_groups (id, code, dispatch_batch_id, vehicle_number, vehicle_type, driver_name, driver_phone, driver_id_card)
       VALUES ('vg-25-out', 'PV-250003', $1, '皖S66968', '13米高栏', '王志强', '13966213409', '340101198803037777')`,
      [outboundBatch.dispatchBatchId],
    )
    await pool.query(
      `UPDATE pacta.fulfillment_lines
       SET vehicle_group_id = 'vg-25-out',
           pickup_box_qty = 200, pickup_qty_ton = 4, pickup_status = 'picked_up',
           received_box_qty = 195, received_qty_ton = 3.9,
           variance_box_qty = -5, variance_reason = '外箱破损退回5箱',
           receipt_status = 'received_with_variance'
       WHERE id = $1`,
      [outboundBatch.lineIds[0]],
    )

    // 3. Direct ship batch (supplier_factory + purchase + saleA -> direct_ship)
    const directBatch = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'supplier_factory',
      shipToLocationId: 'fl-dc',
      orderDate: '2026-05-06',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 300,
          orderedQtyTon: 6,
          allocations: [
            { contractDirection: 'purchase', folioContractId: buyShared.id, allocatedOrderedBoxQty: 300, allocatedOrderedQtyTon: 6 },
            { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 300, allocatedOrderedQtyTon: 6 },
          ],
        },
      ],
    })

    // 4. Transfer batch (businessType = 'transfer' -> transfer_or_sample)
    const transferBatch = await createPactaOrderBatch(pool, {
      businessType: 'transfer',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-stockpile-wh-25',
      orderDate: '2026-05-07',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 100,
          orderedQtyTon: 2,
          allocations: [
            { contractDirection: 'purchase', folioContractId: buyShared.id, allocatedOrderedBoxQty: 100, allocatedOrderedQtyTon: 2 },
          ],
        },
      ],
    })

    // 5. Cross-group Beta-only batch using buyShared (Alpha has 0 visible sales & 1 masked sale -> MUST redact warehouse, receiver & driver PII!)
    const betaMaskedBatch = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      customerGroupId: 'fg-beta',
      customerEntityId: 'fe-beta-bj',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'supplier_factory',
      shipToLocationId: 'fl-beta-secret-25',
      receivingCompanyName: '贝塔绝密收货公司',
      receiverName: '贝塔收货总监',
      receiverPhone: '13699998888',
      receiverAddress: '北京市密云区绝密库房1号',
      notes: '贝塔内部机密交接备注',
      orderDate: '2026-05-08',
      actorAuthUserId: 'user-2',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 150,
          orderedQtyTon: 3,
          allocations: [
            { contractDirection: 'purchase', folioContractId: buyShared.id, allocatedOrderedBoxQty: 150, allocatedOrderedQtyTon: 3 },
            { contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 150, allocatedOrderedQtyTon: 3 },
          ],
        },
      ],
    })
    await pool.query(
      `INSERT INTO pacta.vehicle_groups (id, code, dispatch_batch_id, vehicle_number, vehicle_type, driver_name, driver_phone, driver_id_card)
       VALUES ('vg-25-beta', 'PV-250099', $1, '京B88888', '冷链车', '贝塔专属司机', '13577776666', '110101199001016666')`,
      [betaMaskedBatch.dispatchBatchId],
    )
    await pool.query(
      `UPDATE pacta.fulfillment_lines SET vehicle_group_id = 'vg-25-beta' WHERE id = $1`,
      [betaMaskedBatch.lineIds[0]],
    )

    // Verify full-scope admin view
    const adminLineage = await queryCustomerBusinessLineage(
      pool,
      { mode: 'all' },
      { anchorKind: 'contract', anchorId: buyShared.id, batchLimit: 30 },
    )
    expect(adminLineage).not.toBeNull()
    // Security redline: ZERO driver_id_card values or key anywhere in payload!
    const adminJson = JSON.stringify(adminLineage)
    expect(adminJson).not.toContain('driver_id_card')
    expect(adminJson).not.toContain('driverIdCard')
    expect(adminJson).not.toContain('320101198001019999')
    expect(adminJson).not.toContain('320101198502028888')
    expect(adminJson).not.toContain('110101199001016666')

    // Verify whole-contract purchase progress fields exist on upstream purchase node
    const buyNode = adminLineage!.upstreamPurchases.find((u) => u.folioContractId === buyShared.id)!
    expect(buyNode.isFrameworkUnlimited).toBe(false)
    expect(buyNode.inTransitTon).toBeGreaterThanOrEqual(10)
    expect(typeof buyNode.pendingPickupTon).toBe('number')
    expect(typeof buyNode.receivedTon).toBe('number')

    // Verify fulfillment modes & assigned vehicle sorting
    const stkNode = adminLineage!.fulfillmentHub.batches.find((b) => b.dispatchBatchId === stockpileBatch.dispatchBatchId)!
    expect(stkNode.fulfillmentMode).toBe('stockpile_inbound')
    expect(stkNode.pickupDate).toBe('2026-05-02')
    expect(stkNode.pickupBoxQty).toBe(500)
    expect(stkNode.pickupStatus).toBe('picked_up')
    expect(stkNode.vehicles).toHaveLength(2)
    // Assigned vehicle vg-25-2 must be placed first!
    expect(stkNode.vehicles[0]).toMatchObject({
      id: 'vg-25-2',
      code: 'PV-250002',
      vehicleNumber: '苏A22222',
      driverName: '李师傅',
      driverPhone: '13933334444',
      isAssignedToLine: true,
    })
    expect(stkNode.vehicles[1]).toMatchObject({
      id: 'vg-25-1',
      vehicleNumber: '苏A11111',
      driverName: '张师傅',
      driverPhone: '13811112222',
      isAssignedToLine: false,
    })

    const directNode = adminLineage!.fulfillmentHub.batches.find((b) => b.dispatchBatchId === directBatch.dispatchBatchId)!
    expect(directNode.fulfillmentMode).toBe('direct_ship')

    const transferNode = adminLineage!.fulfillmentHub.batches.find((b) => b.dispatchBatchId === transferBatch.dispatchBatchId)!
    expect(transferNode.fulfillmentMode).toBe('transfer_or_sample')

    const adminBetaNode = adminLineage!.fulfillmentHub.batches.find((b) => b.dispatchBatchId === betaMaskedBatch.dispatchBatchId)!
    expect(adminBetaNode.shipToWarehouseName).toBe('贝塔绝密冷库25')
    expect(adminBetaNode.receivingCompanyName).toBe('贝塔绝密收货公司')
    expect(adminBetaNode.receiverPhone).toBe('13699998888')
    expect(adminBetaNode.vehicles[0]?.driverName).toBe('贝塔专属司机')
    expect(adminBetaNode.vehicles[0]?.driverPhone).toBe('13577776666')

    // Verify warehouse_outbound + variance + receiver fields on Alpha's own outboundBatch
    const alphaScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: ['fg-alpha'] }
    const alphaSaleLineage = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'contract',
      anchorId: saleA.id,
      batchLimit: 30,
    })
    const outNode = alphaSaleLineage!.fulfillmentHub.batches.find((b) => b.dispatchBatchId === outboundBatch.dispatchBatchId)!
    expect(outNode.fulfillmentMode).toBe('warehouse_outbound')
    expect(outNode.receivingCompanyName).toBe('阿尔法华东物流中心')
    expect(outNode.receiverName).toBe('陈仓管')
    expect(outNode.receiverPhone).toBe('13700009999')
    expect(outNode.receiverAddress).toBe('上海市松江区物流大道88号')
    expect(outNode.varianceBoxQty).toBe(-5)
    expect(outNode.varianceReason).toBe('外箱破损退回5箱')
    expect(outNode.vehicles[0]?.driverName).toBe('王志强')
    expect(outNode.vehicles[0]?.driverPhone).toBe('13966213409')

    // Verify cross-group redaction redline: Alpha viewing buyShared sees betaMaskedBatch with ALL downstream & driver PII redacted!
    const alphaBuyLineage = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'contract',
      anchorId: buyShared.id,
      batchLimit: 30,
    })
    const redactedBetaNode = alphaBuyLineage!.fulfillmentHub.batches.find(
      (b) => b.dispatchBatchId === betaMaskedBatch.dispatchBatchId,
    )!
    expect(redactedBetaNode).toBeDefined()
    expect(redactedBetaNode.saleAllocations).toHaveLength(0)
    expect(redactedBetaNode.maskedSaleAllocationCount).toBe(1)
    expect(redactedBetaNode.shipToWarehouseName).toBeNull()
    expect(redactedBetaNode.receivingCompanyName).toBeNull()
    expect(redactedBetaNode.receiverName).toBeNull()
    expect(redactedBetaNode.receiverPhone).toBeNull()
    expect(redactedBetaNode.receiverAddress).toBeNull()
    expect(redactedBetaNode.notes).toBeNull()
    expect(redactedBetaNode.vehicles[0]?.vehicleNumber).toBe('京B88888')
    expect(redactedBetaNode.vehicles[0]?.driverName).toBeNull()
    expect(redactedBetaNode.vehicles[0]?.driverPhone).toBeNull()
    const alphaJson = JSON.stringify(alphaBuyLineage)
    expect(alphaJson).not.toContain('贝塔绝密')
    expect(alphaJson).not.toContain('13699998888')
    expect(alphaJson).not.toContain('13577776666')
    expect(alphaJson).not.toContain('贝塔专属司机')
    expect(alphaJson).not.toContain('110101199001016666')
  })

  it('[Item #25 Follow-up #1] redacts external batch-header warehouse, receiver contacts, and driver PII on mixed-carpool batches for restricted customer_groups actors (canvas + options search)', async () => {
    const { pool, saleA, saleB, buyShared } = await createFixturePool()

    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('fl-alpha-mixed-wh', 'locations', 'FL-AMIX-1', '{"仓库名称":"阿尔法混装专属仓","所在地区":"昆山"}'::jsonb)
      ON CONFLICT (id) DO NOTHING
    `)

    // Alpha-headed mixed carpool batch with BOTH saleA (Alpha, 6t) and saleB (Beta, 4t) on the same line
    const mixedBatch = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'supplier_factory',
      shipToLocationId: 'fl-alpha-mixed-wh',
      receivingCompanyName: '阿尔法混装收货单位',
      receiverName: '阿尔法张主管',
      receiverPhone: '13800001111',
      receiverAddress: '昆山市阿尔法冷链园1号',
      notes: '阿尔法内部混装卸货备注',
      orderDate: '2026-05-12',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 500,
          orderedQtyTon: 10,
          allocations: [
            { contractDirection: 'purchase', folioContractId: buyShared.id, allocatedOrderedBoxQty: 500, allocatedOrderedQtyTon: 10 },
            { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 300, allocatedOrderedQtyTon: 6 },
            { contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 200, allocatedOrderedQtyTon: 4 },
          ],
        },
      ],
    })
    await pool.query(
      `INSERT INTO pacta.vehicle_groups (id, code, dispatch_batch_id, vehicle_number, vehicle_type, driver_name, driver_phone, driver_id_card)
       VALUES ('vg-mixed-25', 'PV-MIX-01', $1, '苏E99887', '17.5米挂车', '混装司机老李', '13900002222', '320583198201011234')`,
      [mixedBatch.dispatchBatchId],
    )
    await pool.query(
      `UPDATE pacta.fulfillment_lines
       SET vehicle_group_id = 'vg-mixed-25', variance_box_qty = -2, variance_reason = '阿尔法卸货破损2箱'
       WHERE id = $1`,
      [mixedBatch.lineIds[0]],
    )

    // Beta-scoped actor sees its own saleB allocation (1 visible, 1 masked Alpha sale),
    // but ALL Alpha batch-header delivery info & shared driver PII MUST be null!
    const betaScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: ['fg-beta'] }
    const betaMixedLineage = await queryCustomerBusinessLineage(pool, betaScope, {
      anchorKind: 'batch',
      anchorId: mixedBatch.dispatchBatchId,
    })
    expect(betaMixedLineage).not.toBeNull()
    const betaNode = betaMixedLineage!.fulfillmentHub.batches[0]!
    expect(betaNode.saleAllocations).toHaveLength(1)
    expect(betaNode.saleAllocations[0]?.folioContractId).toBe(saleB.id)
    expect(betaNode.maskedSaleAllocationCount).toBe(1)
    expect(betaNode.shipToWarehouseName).toBeNull()
    expect(betaNode.receivingCompanyName).toBeNull()
    expect(betaNode.receiverName).toBeNull()
    expect(betaNode.receiverPhone).toBeNull()
    expect(betaNode.receiverAddress).toBeNull()
    expect(betaNode.notes).toBeNull()
    expect(betaNode.varianceBoxQty).toBeNull()
    expect(betaNode.varianceReason).toBeNull()
    expect(betaNode.vehicles).toHaveLength(1)
    expect(betaNode.vehicles[0]?.vehicleNumber).toBe('苏E99887')
    expect(betaNode.vehicles[0]?.driverName).toBeNull()
    expect(betaNode.vehicles[0]?.driverPhone).toBeNull()

    const betaJson = JSON.stringify(betaMixedLineage)
    expect(betaJson).not.toContain('阿尔法混装')
    expect(betaJson).not.toContain('阿尔法张主管')
    expect(betaJson).not.toContain('13800001111')
    expect(betaJson).not.toContain('13900002222')
    expect(betaJson).not.toContain('混装司机老李')
    expect(betaJson).not.toContain('320583198201011234')

    // lineage-options search probing by Alpha warehouse name MUST return 0 batches for Beta!
    const betaProbeSearch = await queryCustomerBusinessLineageOptions(pool, betaScope, {
      query: '阿尔法混装专属仓',
    })
    expect(betaProbeSearch.batches).toEqual([])

    const betaAllOpts = await queryCustomerBusinessLineageOptions(pool, betaScope)
    const betaMixedOpt = betaAllOpts.batches.find((b) => b.batchId === mixedBatch.dispatchBatchId)
    expect(betaMixedOpt).toBeDefined()
    expect(betaMixedOpt!.shipToWarehouseName).toBeNull()
    expect(betaMixedOpt!.summaryLabel).not.toContain('阿尔法混装专属仓')

    // Admin with full scope sees complete warehouse, receiver, and driver details
    const adminMixedLineage = await queryCustomerBusinessLineage(
      pool,
      { mode: 'all' },
      { anchorKind: 'batch', anchorId: mixedBatch.dispatchBatchId },
    )
    const adminNode = adminMixedLineage!.fulfillmentHub.batches[0]!
    expect(adminNode.shipToWarehouseName).toBe('阿尔法混装专属仓')
    expect(adminNode.receivingCompanyName).toBe('阿尔法混装收货单位')
    expect(adminNode.receiverPhone).toBe('13800001111')
    expect(adminNode.vehicles[0]?.driverName).toBe('混装司机老李')
    expect(adminNode.vehicles[0]?.driverPhone).toBe('13900002222')
  })

  it('[Item #25 Follow-up #2] enforces owners-scope batch creator ownership and mixed-batch redaction in both canvas and lineage-options search', async () => {
    const { pool, saleB } = await createFixturePool()

    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('fl-owner1-wh', 'locations', 'FL-OWN-1', '{"仓库名称":"一号创建专属仓","所在地区":"苏州"}'::jsonb),
        ('fl-owner2-wh', 'locations', 'FL-OWN-2', '{"仓库名称":"二号自建正常仓","所在地区":"北京"}'::jsonb)
      ON CONFLICT (id) DO NOTHING
    `)

    // 1. Batch created by user-1 (external to owner2Scope) linked to user-2's saleB ->
    //    when viewed by owner2Scope, external creator's batch header & driver PII MUST be redacted!
    const foreignCreatedBatch = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-beta',
      customerEntityId: 'fe-beta-bj',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-owner1-wh',
      receivingCompanyName: '一号内部收货公司',
      receiverName: '一号联系人',
      receiverPhone: '13611110000',
      receiverAddress: '苏州市一号机密地址8号',
      notes: '一号建单内部备注',
      orderDate: '2026-05-15',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 100,
          orderedQtyTon: 2,
          allocations: [
            { contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 100, allocatedOrderedQtyTon: 2 },
          ],
        },
      ],
    })
    await pool.query(
      `INSERT INTO pacta.vehicle_groups (id, code, dispatch_batch_id, vehicle_number, vehicle_type, driver_name, driver_phone)
       VALUES ('vg-own-1', 'PV-OWN-01', $1, '苏B11122', '9.6米厢车', '一号司机', '13522220000')`,
      [foreignCreatedBatch.dispatchBatchId],
    )
    await pool.query(
      `UPDATE pacta.fulfillment_lines SET vehicle_group_id = 'vg-own-1' WHERE id = $1`,
      [foreignCreatedBatch.lineIds[0]],
    )

    // 2. Pure user-2-created batch (created_by_auth_user_id = 'user-2', only user-2's saleB, 0 masked allocations) ->
    //    when viewed by owner2Scope, MUST retain full receiver info & driver info and stay searchable!
    const ownCreatedBatch = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-beta',
      customerEntityId: 'fe-beta-bj',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-owner2-wh',
      receivingCompanyName: '二号自有收货公司',
      receiverName: '二号收货人',
      receiverPhone: '13733330000',
      receiverAddress: '北京市二号物流园2号',
      notes: '二号自建正常备注',
      orderDate: '2026-05-16',
      actorAuthUserId: 'user-2',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 150,
          orderedQtyTon: 3,
          allocations: [
            { contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 150, allocatedOrderedQtyTon: 3 },
          ],
        },
      ],
    })
    await pool.query(
      `INSERT INTO pacta.vehicle_groups (id, code, dispatch_batch_id, vehicle_number, vehicle_type, driver_name, driver_phone)
       VALUES ('vg-own-2', 'PV-OWN-02', $1, '京A55566', '13米高栏', '二号自有司机', '13744440000')`,
      [ownCreatedBatch.dispatchBatchId],
    )
    await pool.query(
      `UPDATE pacta.fulfillment_lines SET vehicle_group_id = 'vg-own-2' WHERE id = $1`,
      [ownCreatedBatch.lineIds[0]],
    )

    const owner2Scope = { mode: 'owners' as const, visibleOwnerAuthUserIds: ['user-2'] }
    const owner2Lineage = await queryCustomerBusinessLineage(pool, owner2Scope, {
      anchorKind: 'contract',
      anchorId: saleB.id,
      batchLimit: 30,
    })
    expect(owner2Lineage).not.toBeNull()

    // Foreign-created batch MUST be redacted
    const foreignNode = owner2Lineage!.fulfillmentHub.batches.find(
      (b) => b.dispatchBatchId === foreignCreatedBatch.dispatchBatchId,
    )!
    expect(foreignNode).toBeDefined()
    expect(foreignNode.shipToWarehouseName).toBeNull()
    expect(foreignNode.receivingCompanyName).toBeNull()
    expect(foreignNode.receiverName).toBeNull()
    expect(foreignNode.receiverPhone).toBeNull()
    expect(foreignNode.receiverAddress).toBeNull()
    expect(foreignNode.notes).toBeNull()
    expect(foreignNode.vehicles[0]?.vehicleNumber).toBe('苏B11122')
    expect(foreignNode.vehicles[0]?.driverName).toBeNull()
    expect(foreignNode.vehicles[0]?.driverPhone).toBeNull()

    // Own-created batch MUST preserve full receiver & driver details
    const ownNode = owner2Lineage!.fulfillmentHub.batches.find(
      (b) => b.dispatchBatchId === ownCreatedBatch.dispatchBatchId,
    )!
    expect(ownNode).toBeDefined()
    expect(ownNode.shipToWarehouseName).toBe('二号自建正常仓')
    expect(ownNode.receivingCompanyName).toBe('二号自有收货公司')
    expect(ownNode.receiverName).toBe('二号收货人')
    expect(ownNode.receiverPhone).toBe('13733330000')
    expect(ownNode.receiverAddress).toBe('北京市二号物流园2号')
    expect(ownNode.notes).toBe('二号自建正常备注')
    expect(ownNode.vehicles[0]?.driverName).toBe('二号自有司机')
    expect(ownNode.vehicles[0]?.driverPhone).toBe('13744440000')

    // lineage-options search: foreign creator's warehouse MUST NOT match; own warehouse MUST match!
    const probeForeignOpt = await queryCustomerBusinessLineageOptions(pool, owner2Scope, {
      query: '一号创建专属仓',
    })
    expect(probeForeignOpt.batches).toEqual([])

    const searchOwnOpt = await queryCustomerBusinessLineageOptions(pool, owner2Scope, {
      query: '二号自建正常仓',
    })
    expect(searchOwnOpt.batches.map((b) => b.batchId)).toEqual([ownCreatedBatch.dispatchBatchId])
    expect(searchOwnOpt.batches[0]?.shipToWarehouseName).toBe('二号自建正常仓')
  })

  it('[Item #25 Cross-Line #1] excludes external-line-only vehicle V2 and redacts shared header/driver PII across multi-line mixed batches under customer_groups scope', async () => {
    const { pool, saleA, saleB } = await createFixturePool()

    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('fl-crossline-cg-wh', 'locations', 'FL-CL-CG', '{"仓库名称":"跨行混装共享头仓","所在地区":"无锡"}'::jsonb)
      ON CONFLICT (id) DO NOTHING
    `)

    // Single dispatch_batch headed by Alpha with 2 SEPARATE fulfillment_lines:
    // - Line 1: ONLY Alpha saleA (0 masked allocs on Line 1 itself), bound to V1
    // - Line 2: ONLY Beta saleB (completely hidden from Alpha), bound to V2 (external driver PII!)
    const crossLineBatch = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-crossline-cg-wh',
      receivingCompanyName: '跨行混装共享收货公司',
      receiverName: '跨行混装收货主管',
      receiverPhone: '13855551111',
      receiverAddress: '无锡市跨行混装园区66号',
      notes: '跨行混装内部备注',
      orderDate: '2026-05-20',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 200,
          orderedQtyTon: 4,
          allocations: [
            { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 200, allocatedOrderedQtyTon: 4 },
          ],
        },
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 300,
          orderedQtyTon: 6,
          allocations: [
            { contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 300, allocatedOrderedQtyTon: 6 },
          ],
        },
      ],
    })
    await pool.query(
      `INSERT INTO pacta.vehicle_groups (id, code, dispatch_batch_id, vehicle_number, vehicle_type, driver_name, driver_phone, created_at)
       VALUES
         ('vg-cl-v1', 'PV-CL-01', $1, '苏B10001', '13米高栏', '阿尔法司机甲', '13866661111', '2026-05-20T08:00:00Z'),
         ('vg-cl-v2', 'PV-CL-02', $1, '京B20002', '17.5米挂车', '贝塔专属外部司机', '13977772222', '2026-05-20T09:00:00Z')`,
      [crossLineBatch.dispatchBatchId],
    )
    await pool.query(
      `UPDATE pacta.fulfillment_lines SET vehicle_group_id = 'vg-cl-v1' WHERE id = $1;
       UPDATE pacta.fulfillment_lines SET vehicle_group_id = 'vg-cl-v2' WHERE id = $2;`,
      [crossLineBatch.lineIds[0], crossLineBatch.lineIds[1]],
    )

    const alphaScope = { mode: 'customer_groups' as const, allowedFolioGroupIds: ['fg-alpha'] }
    const alphaLineage = await queryCustomerBusinessLineage(pool, alphaScope, {
      anchorKind: 'batch',
      anchorId: crossLineBatch.dispatchBatchId,
    })
    expect(alphaLineage).not.toBeNull()
    expect(alphaLineage!.fulfillmentHub.batches).toHaveLength(1)
    const line1Node = alphaLineage!.fulfillmentHub.batches[0]!
    expect(line1Node.fulfillmentLineId).toBe(crossLineBatch.lineIds[0])
    expect(line1Node.maskedSaleAllocationCount).toBe(0)

    // External-line-only V2 MUST be completely excluded from Line 1's vehicles list
    expect(line1Node.vehicles.map((v) => v.id)).toEqual(['vg-cl-v1'])
    expect(line1Node.vehicles[0]?.vehicleNumber).toBe('苏B10001')
    expect(line1Node.vehicles[0]?.driverName).toBeNull()
    expect(line1Node.vehicles[0]?.driverPhone).toBeNull()

    // Shared batch-header warehouse/receiver info MUST be null (100% consistent with lineage-options!)
    expect(line1Node.shipToWarehouseName).toBeNull()
    expect(line1Node.receivingCompanyName).toBeNull()
    expect(line1Node.receiverName).toBeNull()
    expect(line1Node.receiverPhone).toBeNull()
    expect(line1Node.receiverAddress).toBeNull()
    expect(line1Node.notes).toBeNull()

    const alphaJson = JSON.stringify(alphaLineage)
    expect(alphaJson).not.toContain('京B20002')
    expect(alphaJson).not.toContain('贝塔专属外部司机')
    expect(alphaJson).not.toContain('13977772222')
    expect(alphaJson).not.toContain('跨行混装共享头仓')
    expect(alphaJson).not.toContain('13855551111')

    // Directory & search options match canvas 100%
    const alphaOptProbe = await queryCustomerBusinessLineageOptions(pool, alphaScope, {
      query: '跨行混装共享头仓',
    })
    expect(alphaOptProbe.batches).toEqual([])
    const alphaAllOpts = await queryCustomerBusinessLineageOptions(pool, alphaScope)
    const alphaCrossOpt = alphaAllOpts.batches.find((b) => b.batchId === crossLineBatch.dispatchBatchId)
    expect(alphaCrossOpt).toBeDefined()
    expect(alphaCrossOpt!.shipToWarehouseName).toBeNull()
    expect(alphaCrossOpt!.summaryLabel).not.toContain('京B20002')
    expect(alphaCrossOpt!.summaryLabel).not.toContain('跨行混装共享头仓')

    // Admin with scope.mode === 'all' sees BOTH lines, BOTH vehicles, and full header/driver info
    const adminLineage = await queryCustomerBusinessLineage(
      pool,
      { mode: 'all' },
      { anchorKind: 'batch', anchorId: crossLineBatch.dispatchBatchId },
    )
    expect(adminLineage!.fulfillmentHub.batches).toHaveLength(2)
    const adminLine1 = adminLineage!.fulfillmentHub.batches.find(
      (b) => b.fulfillmentLineId === crossLineBatch.lineIds[0],
    )!
    expect(adminLine1.shipToWarehouseName).toBe('跨行混装共享头仓')
    expect(adminLine1.vehicles.map((v) => v.id)).toEqual(['vg-cl-v1', 'vg-cl-v2'])
    expect(adminLine1.vehicles[0]?.driverPhone).toBe('13866661111')
    expect(adminLine1.vehicles[1]?.driverPhone).toBe('13977772222')
  })

  it('[Item #25 Cross-Line #2] excludes external-line-only vehicle V2 and redacts shared header/driver PII across multi-line mixed batches under owners scope', async () => {
    const { pool, saleA, saleB } = await createFixturePool()

    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('fl-crossline-own-wh', 'locations', 'FL-CL-OWN', '{"仓库名称":"负责人跨行混装仓","所在地区":"杭州"}'::jsonb)
      ON CONFLICT (id) DO NOTHING
    `)

    // Single dispatch_batch created by user-1 with 2 lines:
    // - Line 1: user-1's saleA, bound to V1
    // - Line 2: user-2's saleB (hidden from user-1), bound to V2 (user-2 external driver PII!)
    const ownerCrossBatch = await createPactaOrderBatch(pool, {
      customerGroupId: 'fg-alpha',
      customerEntityId: 'fe-alpha-sh',
      shipFromWarehouseId: 'fl-wh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'fl-crossline-own-wh',
      receivingCompanyName: '负责人跨行混装收货公司',
      receiverName: '负责人跨行联系人',
      receiverPhone: '13588881111',
      receiverAddress: '杭州市滨江区跨行路99号',
      notes: '负责人跨行内部备注',
      orderDate: '2026-05-22',
      actorAuthUserId: 'user-1',
      lines: [
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 100,
          orderedQtyTon: 2,
          allocations: [
            { contractDirection: 'sale', folioContractId: saleA.id, allocatedOrderedBoxQty: 100, allocatedOrderedQtyTon: 2 },
          ],
        },
        {
          productId: 'fp-oil',
          packageUnit: '箱',
          unitWeightKg: 20,
          orderedBoxQty: 200,
          orderedQtyTon: 4,
          allocations: [
            { contractDirection: 'sale', folioContractId: saleB.id, allocatedOrderedBoxQty: 200, allocatedOrderedQtyTon: 4 },
          ],
        },
      ],
    })
    await pool.query(
      `INSERT INTO pacta.vehicle_groups (id, code, dispatch_batch_id, vehicle_number, vehicle_type, driver_name, driver_phone, created_at)
       VALUES
         ('vg-ocl-v1', 'PV-OCL-01', $1, '浙A30001', '9.6米厢车', '一号自有司机', '13611113333', '2026-05-22T08:00:00Z'),
         ('vg-ocl-v2', 'PV-OCL-02', $1, '京C40002', '13米高栏', '二号外部司机', '13722224444', '2026-05-22T09:00:00Z')`,
      [ownerCrossBatch.dispatchBatchId],
    )
    await pool.query(
      `UPDATE pacta.fulfillment_lines SET vehicle_group_id = 'vg-ocl-v1' WHERE id = $1;
       UPDATE pacta.fulfillment_lines SET vehicle_group_id = 'vg-ocl-v2' WHERE id = $2;`,
      [ownerCrossBatch.lineIds[0], ownerCrossBatch.lineIds[1]],
    )

    const owner1Scope = { mode: 'owners' as const, visibleOwnerAuthUserIds: ['user-1'] }
    const owner1Lineage = await queryCustomerBusinessLineage(pool, owner1Scope, {
      anchorKind: 'batch',
      anchorId: ownerCrossBatch.dispatchBatchId,
    })
    expect(owner1Lineage).not.toBeNull()
    expect(owner1Lineage!.fulfillmentHub.batches).toHaveLength(1)
    const ownLine1 = owner1Lineage!.fulfillmentHub.batches[0]!
    expect(ownLine1.fulfillmentLineId).toBe(ownerCrossBatch.lineIds[0])

    // External-line-only V2 MUST NOT appear, and shared batch-header & driver PII MUST be null
    expect(ownLine1.vehicles.map((v) => v.id)).toEqual(['vg-ocl-v1'])
    expect(ownLine1.vehicles[0]?.driverName).toBeNull()
    expect(ownLine1.vehicles[0]?.driverPhone).toBeNull()
    expect(ownLine1.shipToWarehouseName).toBeNull()
    expect(ownLine1.receivingCompanyName).toBeNull()
    expect(ownLine1.receiverName).toBeNull()
    expect(ownLine1.receiverPhone).toBeNull()
    expect(ownLine1.receiverAddress).toBeNull()
    expect(ownLine1.notes).toBeNull()

    const owner1Json = JSON.stringify(owner1Lineage)
    expect(owner1Json).not.toContain('京C40002')
    expect(owner1Json).not.toContain('二号外部司机')
    expect(owner1Json).not.toContain('13722224444')
    expect(owner1Json).not.toContain('负责人跨行混装仓')
    expect(owner1Json).not.toContain('13588881111')

    const owner1OptProbe = await queryCustomerBusinessLineageOptions(pool, owner1Scope, {
      query: '负责人跨行混装仓',
    })
    expect(owner1OptProbe.batches).toEqual([])
  })
})
