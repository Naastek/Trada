// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { DataType, newDb } from 'pg-mem'
import {
  assignPactaDispatchAndPickup,
  createPactaOrderBatch,
  getContractFulfillmentProgress,
  recordPactaReceipt,
} from '@trada/core-db/pacta-fulfillment'
import { ensurePactaCoreSchema } from '@trada/core-db/folio-master'
import { type Queryable as CoreDbQueryable } from '@trada/core-db/folio-read'
import type { Queryable } from '../../shared/types.js'
import { listActualPickups, listOrderCoverageOrders } from './actualPickupService.js'
import { getCustomerOrdersOverview, isPactaOrderSourceActive, loadPactaOrdersForStoka } from './pactaOrderReader.js'
import { listInvalidCustomerOrders } from '../calculation/readOnlyCalculation.js'
import { loadCycleOrderedBoxes } from '../customerPlan/customerPlanService.js'
import {
  filterOrdersAfterInventoryBalance,
  replayEffectiveInventoryBaseline,
  type DatedInventoryInput,
} from '../calculation/effectiveInventoryBaseline.js'

async function createIntegratedTestPool(): Promise<Queryable> {
  const db = newDb({ autoCreateForeignKeyIndices: true })
  db.public.registerFunction({
    name: 'to_char',
    args: [DataType.date, DataType.text],
    returns: DataType.text,
    implementation: (value: Date | string | null) => {
      if (value == null) return null
      if (value instanceof Date) return value.toISOString().slice(0, 10)
      return String(value).slice(0, 10)
    },
  })
  db.public.registerFunction({
    name: 'to_char',
    args: [DataType.timestamp, DataType.text],
    returns: DataType.text,
    implementation: (value: Date | string | null) => {
      if (value == null) return null
      if (value instanceof Date) return value.toISOString().slice(0, 10)
      return String(value).slice(0, 10)
    },
  })
  const adapter = db.adapters.createPg()
  const pool = new adapter.Pool() as unknown as Queryable

  // Minimal Folio + Stoka tables
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS folio;
    CREATE TABLE folio.records (
      id text PRIMARY KEY,
      kind text NOT NULL,
      code text,
      availability text NOT NULL DEFAULT 'available',
      fields jsonb NOT NULL DEFAULT '{}'::jsonb
    );
    CREATE TABLE folio.contracts (
      id text PRIMARY KEY,
      code text NOT NULL UNIQUE,
      title text NOT NULL,
      original_contract_number text,
      contract_kind text NOT NULL DEFAULT 'sale',
      document_nature text NOT NULL DEFAULT 'contract',
      status text NOT NULL DEFAULT 'active',
      deleted_at timestamptz,
      customer_group_id text,
      parent_contract_id text,
      effective_date date,
      expiry_date date,
      signed_date date,
      total_amount numeric(18, 2),
      currency text,
      party_roles_summary text,
      notes text,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE folio.files (
      id text PRIMARY KEY,
      file_name text NOT NULL,
      mime_type text NOT NULL,
      byte_size integer NOT NULL DEFAULT 0,
      sha256 text NOT NULL DEFAULT '',
      storage_key text NOT NULL DEFAULT '',
      owner_auth_user_id text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE folio.contract_files (
      contract_id text NOT NULL,
      file_id text NOT NULL,
      file_role text NOT NULL DEFAULT 'main',
      sort_order integer NOT NULL DEFAULT 0,
      PRIMARY KEY (contract_id, file_id)
    );
    CREATE TABLE folio.contract_parties (
      id text PRIMARY KEY,
      contract_id text NOT NULL,
      entity_id text NOT NULL,
      party_side text NOT NULL,
      role_label text,
      sort_order integer NOT NULL DEFAULT 0
    );
    CREATE TABLE folio.contract_products (
      id text UNIQUE,
      contract_id text NOT NULL,
      product_id text NOT NULL,
      sort_order integer NOT NULL DEFAULT 0,
      agreed_quantity numeric(18, 3),
      agreed_unit text,
      unit_weight_kg numeric(18, 4),
      agreed_qty_ton numeric(18, 3),
      quota_deduction_basis text NOT NULL DEFAULT 'auto_direction',
      PRIMARY KEY (contract_id, product_id)
    );

    CREATE TABLE customers (
      id text PRIMARY KEY,
      customer_code text NOT NULL,
      customer_name text NOT NULL
    );
    CREATE TABLE products (
      id text PRIMARY KEY,
      product_code text NOT NULL,
      product_name text NOT NULL,
      specification text,
      package_unit text DEFAULT '箱',
      box_weight_kg numeric(12, 4),
      status text NOT NULL DEFAULT 'active'
    );
    CREATE TABLE warehouses (
      id text PRIMARY KEY,
      warehouse_code text NOT NULL,
      warehouse_name text NOT NULL,
      status text NOT NULL DEFAULT 'active'
    );
    CREATE TABLE product_customer_bindings (
      id text PRIMARY KEY,
      customer_id text NOT NULL,
      product_id text NOT NULL
    );
    CREATE TABLE folio_source_bindings (
      id text PRIMARY KEY,
      source_table text NOT NULL,
      source_id text NOT NULL,
      folio_record_id text NOT NULL
    );
    CREATE TABLE customer_plans (
      id text PRIMARY KEY,
      customer_id text NOT NULL,
      product_id text NOT NULL,
      plan_start_date date NOT NULL,
      plan_end_date date NOT NULL,
      total_qty_ton numeric(12, 3) NOT NULL,
      total_box_qty integer NOT NULL,
      package_weight_kg numeric(12, 4),
      amplification_pct numeric(8, 2) NOT NULL DEFAULT 100,
      amplification_revision integer NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'active',
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE customer_plan_splits (
      id text PRIMARY KEY,
      plan_id text NOT NULL,
      customer_id text NOT NULL,
      warehouse_id text NOT NULL,
      product_id text NOT NULL,
      split_qty_ton numeric(12, 3) NOT NULL,
      split_box_qty integer NOT NULL
    );
    CREATE TABLE actual_pickups (
      id text PRIMARY KEY,
      customer_id text NOT NULL,
      warehouse_id text NOT NULL,
      product_id text NOT NULL,
      arrival_date date,
      qty_ton numeric(12, 3) NOT NULL,
      box_qty integer NOT NULL,
      status text NOT NULL DEFAULT 'posted',
      source text NOT NULL DEFAULT 'manual',
      remark text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE alerts (
      id text PRIMARY KEY,
      alert_type text NOT NULL,
      status text NOT NULL DEFAULT 'open',
      plan_model text NOT NULL DEFAULT 'iso_week_linear',
      customer_id text,
      warehouse_id text,
      product_id text,
      affected_date date,
      affected_qty_ton numeric(12, 3)
    );
    CREATE TABLE calculation_runs (
      id text PRIMARY KEY,
      created_at timestamptz NOT NULL DEFAULT now(),
      summary_json jsonb
    );
    CREATE TABLE parameters (
      key text PRIMARY KEY,
      value_json jsonb
    );
  `)

  await ensurePactaCoreSchema(pool)

  // Seed Folio records
  await pool.query(
    `INSERT INTO folio.records (id, kind, code, fields) VALUES
      ('FG-ZX', 'groups', 'FG-000001', '{"集团名称": "正新鸡排", "业务角色": ["客户"]}'::jsonb),
      ('FP-OIL', 'products', 'FP-000001', '{"产品名称": "紫维艺起酥油", "包装单位": "箱", "每包装净重": "16"}'::jsonb),
      ('FL-SH', 'locations', 'FL-000001', '{"地点名称": "星双耀上海仓"}'::jsonb),
      ('FL-DC', 'locations', 'FL-000002', '{"地点名称": "正新华东DC"}'::jsonb)`,
  )

  // Seed Stoka master data + bindings
  await pool.query(
    `INSERT INTO customers (id, customer_code, customer_name) VALUES ('CUST-ZX', 'ZX', '正新鸡排');
     INSERT INTO products (id, product_code, product_name, specification, package_unit, box_weight_kg, status)
       VALUES ('SKU-OIL', 'OIL-16', '紫维艺起酥油', '16 kg/箱', '箱', 16, 'active');
     INSERT INTO warehouses (id, warehouse_code, warehouse_name, status)
       VALUES ('WH-SH', 'SH', '星双耀上海仓', 'active');
     INSERT INTO product_customer_bindings (id, customer_id, product_id)
       VALUES ('PCB-1', 'CUST-ZX', 'SKU-OIL');
     INSERT INTO folio_source_bindings (id, source_table, source_id, folio_record_id) VALUES
       ('fsb-c', 'customers', 'CUST-ZX', 'FG-ZX'),
       ('fsb-p', 'products', 'SKU-OIL', 'FP-OIL'),
       ('fsb-w', 'warehouses', 'WH-SH', 'FL-SH');`,
  )

  // Seed Folio sale contract with price (must NEVER leak to Stoka!)
  await pool.query(
    `INSERT INTO folio.contracts (
       id, code, title, contract_kind, document_nature, status,
       customer_group_id, effective_date, expiry_date, total_amount, currency
     ) VALUES (
       'CON-1', 'FC-000001', '正新2026年11月起酥油销售合同 HT-2026-1101', 'sale', 'contract', 'active',
       'FG-ZX', '2026-11-01', '2026-11-30', 999999.99, 'CNY'
     );
     INSERT INTO folio.contract_products (
       id, contract_id, product_id, sort_order, agreed_quantity, agreed_unit, unit_weight_kg, agreed_qty_ton, quota_deduction_basis
     ) VALUES (
       'CP-1', 'CON-1', 'FP-OIL', 0, 5000, '箱', 16, 80.000, 'auto_direction'
     );`,
  )

  // Seed Stoka monthly plan (2026-11: 3000 boxes = 48.000 tons)
  await pool.query(
    `INSERT INTO customer_plans (
       id, customer_id, product_id, plan_start_date, plan_end_date,
       total_qty_ton, total_box_qty, package_weight_kg, status
     ) VALUES (
       'PLAN-NOV', 'CUST-ZX', 'SKU-OIL', '2026-11-01', '2026-11-30', 48.000, 3000, 16, 'active'
     );
     INSERT INTO customer_plan_splits (
       id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty
     ) VALUES (
       'SPLIT-NOV', 'PLAN-NOV', 'CUST-ZX', 'WH-SH', 'SKU-OIL', 48.000, 3000
     );`,
  )

  return pool
}

describe('Pacta order projection, zero-double-deduction, and overview', () => {
  it('separates pending_pickup vs picked_up across balance date D, isolates non-normal_trade, and strips prices/PII', async () => {
    const pool = await createIntegratedTestPool()

    // 1. Order A: picked_up on D=2026-11-10, arrives 2026-11-12 (1000 boxes = 16t).
    //    Must NOT deduct inventory after D=2026-11-10 even though arrivalDate=2026-11-12 > D!
    const batchA = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      customerGroupId: 'FG-ZX',
      shipFromWarehouseId: 'FL-SH',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'FL-DC',
      destinationCity: '上海',
      receiverName: '机密收货人',
      receiverPhone: '13800138000',
      receiverAddress: '秘密地址1号',
      orderDate: '2026-11-09',
      arrivalDate: '2026-11-12',
      lines: [
        {
          productId: 'FP-OIL',
          orderedBoxQty: 1000,
          allocations: [{ contractDirection: 'sale', folioContractId: 'CON-1', allocatedOrderedBoxQty: 1000 }],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool as unknown as CoreDbQueryable, batchA.dispatchBatchId, {
      pickupDate: '2026-11-10',
      shippingDate: '2026-11-10',
      arrivalDate: '2026-11-12',
      vehicles: [{ vehicleNumber: '沪A88888', driverIdCard: '310101199001011234', lineUpdates: [{ fulfillmentLineId: batchA.lineIds[0]! }] }],
    })

    // 2. Order B: pending_pickup (not yet picked up!) ordered on 2026-11-10 for arrival 2026-11-15 (500 boxes = 8t).
    //    Must deduct monthly plan AND deduct post-D inventory!
    await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      customerGroupId: 'FG-ZX',
      shipFromWarehouseId: 'FL-SH',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      orderDate: '2026-11-10',
      arrivalDate: '2026-11-15',
      lines: [
        {
          productId: 'FP-OIL',
          orderedBoxQty: 500,
          allocations: [{ contractDirection: 'sale', folioContractId: 'CON-1', allocatedOrderedBoxQty: 500 }],
        },
      ],
    })

    // 3. Order C: picked_up AFTER D (2026-11-11), received 999 boxes (1 box transit variance) out of 1000 outbound.
    //    Inventory must deduct 1000 boxes (16t) ONCE; transitioning to received must NOT double-deduct!
    const batchC = await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      customerGroupId: 'FG-ZX',
      shipFromWarehouseId: 'FL-SH',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      orderDate: '2026-11-11',
      arrivalDate: '2026-11-13',
      lines: [
        {
          productId: 'FP-OIL',
          orderedBoxQty: 1000,
          allocations: [{ contractDirection: 'sale', folioContractId: 'CON-1', allocatedOrderedBoxQty: 1000 }],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool as unknown as CoreDbQueryable, batchC.dispatchBatchId, {
      pickupDate: '2026-11-11',
      shippingDate: '2026-11-11',
      arrivalDate: '2026-11-13',
      vehicles: [{ vehicleNumber: '沪B66666', lineUpdates: [{ fulfillmentLineId: batchC.lineIds[0]! }] }],
    })
    await recordPactaReceipt(pool as unknown as CoreDbQueryable, batchC.lineIds[0]!, {
      receivedBoxQty: 999,
      actualReceivedDate: '2026-11-13',
      varianceReason: '破损1箱',
      returnDisposition: 'damaged_loss',
    })

    // 4. Non-normal_trade (stockpile) and factory-direct (supplier_factory) must be excluded!
    await createPactaOrderBatch(pool, {
      businessType: 'stockpile',
      customerGroupId: 'FG-ZX',
      shipFromWarehouseId: 'FL-SH',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      orderDate: '2026-11-11',
      arrivalDate: '2026-11-14',
      lines: [{ productId: 'FP-OIL', orderedBoxQty: 200 }],
    })
    await createPactaOrderBatch(pool, {
      businessType: 'normal_trade',
      customerGroupId: 'FG-ZX',
      shipFromWarehouseId: 'FL-SH',
      shipFromWarehouseKind: 'supplier_factory',
      orderDate: '2026-11-11',
      arrivalDate: '2026-11-14',
      lines: [{ productId: 'FP-OIL', orderedBoxQty: 300 }],
    })

    // Verify monthly plan deduction counts A(1000) + B(500) + C(1000) = 2500 boxes (excludes stockpile & factory-direct)
    const cycleBoxes = await loadCycleOrderedBoxes(pool, [
      {
        splitId: 'SPLIT-NOV',
        customerId: 'CUST-ZX',
        warehouseId: 'WH-SH',
        productId: 'SKU-OIL',
        planStartDate: '2026-11-01',
        planEndDate: '2026-11-30',
        splitBoxQty: 3000,
        amplificationPct: 100,
      },
    ])
    expect([...cycleBoxes.values()][0]).toBe(2499)

    // Verify inventory deduction after D=2026-11-10:
    // - Order A (picked_up on 11-10 = D, arrival 11-12): EXCLUDED!
    // - Order B (pending_pickup, arrival 11-15): INCLUDED (8t)!
    // - Order C (picked_up on 11-11 > D, received 999/1000): INCLUDED ONCE at physical outbound 16t!
    const coverageOrders = await listOrderCoverageOrders(pool, { today: '2026-11-10' })
    const inventories: DatedInventoryInput[] = [
      { id: 'INV-1', warehouseId: 'WH-SH', productId: 'SKU-OIL', balanceDate: '2026-11-10', onHandQtyTon: 50 },
    ]
    const postD = filterOrdersAfterInventoryBalance(coverageOrders, inventories, '2026-11-12')
    expect(postD.map((o) => o.quantityTon).sort((a, b) => a - b)).toEqual([8, 16])

    // Replay from D=2026-11-10 to runDate=2026-11-12: only Order C (picked_up 11-11) replays (50 - 16 = 34t)
    const replayed = replayEffectiveInventoryBaseline({
      runDate: '2026-11-12',
      inventories,
      shipments: [],
      historicalOrders: coverageOrders,
      historicalPlanDemands: [],
    })
    expect(replayed.inventories[0]?.projectedQtyTon).toBe(34)

    // Verify overview API response: contract qty, period buckets, plan progress, and strict price/PII isolation
    const overview = await getCustomerOrdersOverview(pool, {
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      today: '2026-11-12',
    })
    expect(overview.source).toBe('pacta')
    expect(overview.summary).toMatchObject({
      contractCount: 1,
      totalContractAgreedTon: '80.000',
      periodOrderedBoxQty: 2499,
      periodOrderedTon: '39.984',
      periodPendingPickupBoxQty: 500,
      periodPendingPickupTon: '8.000',
      periodPickedUpInTransitBoxQty: 1000,
      periodPickedUpInTransitTon: '16.000',
      periodReceivedBoxQty: 999,
      periodReceivedTon: '15.984',
      periodPlanTon: '48.000',
      orderCount: 3,
    })
    expect(overview.contractProgressRows).toHaveLength(1)
    expect(overview.contractProgressRows[0]).toMatchObject({
      agreedQtyTon: '80.000',
      periodVarianceBoxQty: 1,
      planFulfillmentPct: 83.3,
    })

    // Ensure ZERO price, amount, tax, profit, phone, address, or driver ID card fields leak
    const serialized = JSON.stringify(overview)
    expect(serialized).not.toContain('999999')
    expect(serialized).not.toContain('total_amount')
    expect(serialized).not.toContain('unitPrice')
    expect(serialized).not.toContain('13800138000')
    expect(serialized).not.toContain('秘密地址1号')
    expect(serialized).not.toContain('310101199001011234')

    // Verify listActualPickups also returns Pacta orders seamlessly
    const pickups = await listActualPickups(pool, {})
    expect(pickups).toHaveLength(3)
    expect(pickups.every((p) => p.source === 'pacta')).toBe(true)
  })

  it('keeps sale contract quota and Stoka customer plan aligned (both deduct 80) on outbound-basis sale contract with keep_open + damaged_loss', async () => {
    const pool = await createIntegratedTestPool()
    await pool.query(
      `UPDATE folio.contract_products SET quota_deduction_basis = 'outbound' WHERE contract_id = 'CON-1'`,
    )

    const batch = await createPactaOrderBatch(pool as unknown as CoreDbQueryable, {
      businessType: 'normal_trade',
      customerGroupId: 'FG-ZX',
      shipFromWarehouseId: 'FL-SH',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      orderDate: '2026-11-05',
      arrivalDate: '2026-11-12',
      lines: [
        {
          productId: 'FP-OIL',
          orderedBoxQty: 100,
          allocations: [
            { contractDirection: 'sale', folioContractId: 'CON-1', allocatedOrderedBoxQty: 100 },
          ],
        },
      ],
    })
    await assignPactaDispatchAndPickup(pool as unknown as CoreDbQueryable, batch.dispatchBatchId, {
      pickupDate: '2026-11-11',
      arrivalDate: '2026-11-12',
      vehicles: [{ vehicleNumber: '沪E12345', lineUpdates: [{ fulfillmentLineId: batch.lineIds[0]!, pickupBoxQty: 100 }] }],
    })
    await recordPactaReceipt(pool as unknown as CoreDbQueryable, batch.lineIds[0]!, {
      receivedBoxQty: 80,
      actualReceivedDate: '2026-11-12',
      varianceReason: '运输破损20箱',
      varianceDisposition: 'keep_open',
      returnDisposition: 'damaged_loss',
    })

    const contractProg = await getContractFulfillmentProgress(pool as unknown as CoreDbQueryable, 'CON-1')
    const cycleBoxes = await loadCycleOrderedBoxes(pool, [
      {
        splitId: 'SPLIT-ALIGN',
        customerId: 'CUST-ZX',
        warehouseId: 'WH-SH',
        productId: 'SKU-OIL',
        planStartDate: '2026-11-01',
        planEndDate: '2026-11-30',
        splitBoxQty: 500,
        amplificationPct: 100,
      },
    ])

    // Both sale contract fulfillment and Stoka customer plan deduct 80 boxes (releasing 20 for re-shipment)
    expect(contractProg!.productProgress[0]!.receivedBoxQty).toBe(80)
    expect(contractProg!.productProgress[0]!.remainingAvailableQty).toBe(4920)
    expect([...cycleBoxes.values()][0]).toBe(80)
  })

  it('[V2 Wave 1B] isPactaOrderSourceActive handles 4 states strictly (has batch / empty table / permission denied / query timeout) and never silently falls back to legacy actual_pickups on DB error', async () => {
    // 1. Has at least one dispatch batch -> true
    const poolWithBatch: Queryable = {
      query: async () => ({ rows: [{ exists_flag: 1 }], rowCount: 1 } as never),
    }
    expect(await isPactaOrderSourceActive(poolWithBatch)).toBe(true)

    // 2. Empty table (0 rows) -> false
    const poolEmptyTable: Queryable = {
      query: async () => ({ rows: [], rowCount: 0 } as never),
    }
    expect(await isPactaOrderSourceActive(poolEmptyTable)).toBe(false)

    // 2b. Missing table/schema (42P01 / 3F000 in isolated unit-test DB) -> false
    const poolMissingTable: Queryable = {
      query: async () => {
        throw Object.assign(new Error('relation "pacta.dispatch_batches" does not exist'), { code: '42P01' })
      },
    }
    expect(await isPactaOrderSourceActive(poolMissingTable)).toBe(false)

    const poolMissingSchema: Queryable = {
      query: async () => {
        throw Object.assign(new Error('schema "pacta" does not exist'), { code: '3F000' })
      },
    }
    expect(await isPactaOrderSourceActive(poolMissingSchema)).toBe(false)

    // 3. Permission denied (42501) -> MUST throw (never return false or fall back to actual_pickups!)
    const poolPermDenied: Queryable = {
      query: async () => {
        throw Object.assign(new Error('permission denied for schema pacta'), { code: '42501' })
      },
    }
    await expect(isPactaOrderSourceActive(poolPermDenied)).rejects.toThrow(/permission denied/)
    await expect(loadPactaOrdersForStoka(poolPermDenied)).rejects.toThrow(/permission denied/)
    await expect(getCustomerOrdersOverview(poolPermDenied)).rejects.toThrow(/permission denied/)

    // 4. Query timeout (57014) -> MUST throw (never return false or fall back to actual_pickups!)
    const poolTimeout: Queryable = {
      query: async () => {
        throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' })
      },
    }
    await expect(isPactaOrderSourceActive(poolTimeout)).rejects.toThrow(/statement timeout/)
    await expect(loadPactaOrdersForStoka(poolTimeout)).rejects.toThrow(/statement timeout/)
    await expect(getCustomerOrdersOverview(poolTimeout)).rejects.toThrow(/statement timeout/)
  })

  it('[V2 Wave 2B] readOnlyCalculation does not fall back to retired actual_pickups when Pacta is active and propagates DB errors', async () => {
    const queries: string[] = []
    const activePactaPool: Queryable = {
      query: async (sql: string) => {
        queries.push(sql)
        if (sql.includes('pacta.dispatch_batches')) {
          return { rows: [{ exists_flag: 1 }], rowCount: 1 } as never
        }
        throw new Error(`Unexpected fallback query: ${sql}`)
      },
    }
    expect(await listInvalidCustomerOrders(activePactaPool, '2026-11-10')).toEqual([])
    expect(queries.some((sql) => sql.includes('actual_pickups'))).toBe(false)

    const errorPool: Queryable = {
      query: async () => {
        throw Object.assign(new Error('permission denied for schema pacta'), { code: '42501' })
      },
    }
    await expect(listInvalidCustomerOrders(errorPool, '2026-11-10')).rejects.toThrow(/permission denied/)
  })
})
