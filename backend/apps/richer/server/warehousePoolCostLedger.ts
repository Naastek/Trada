import { randomUUID } from 'node:crypto'
import type { Currency } from './domain.js'
import type { Queryable } from './postgresRepositoryHelpers.js'

export interface WarehousePoolLedgerEntry {
  id: string
  warehouseFolioId: string
  productId: string
  eventType: 'inbound_purchase' | 'outbound_sale' | 'cost_adjustment'
  executionId: string | null
  sourceContractId: string | null
  eventDate: string
  currency: Currency
  taxBasis: 'tax_inclusive' | 'tax_exclusive'
  qtyDelta: number
  unitCost: number | null
  totalCost: number | null
  runningPoolQty: number
  runningMwacUnitCost: number | null
  createdAt: string
}

export interface WarehousePoolMwacSnapshot {
  warehouseFolioId: string
  productId: string
  currency: Currency
  taxBasis: 'tax_inclusive' | 'tax_exclusive'
  runningPoolQty: number
  /** Null when pool has no inbound pricing evidence or contains unpriced inbound rows. NEVER silent 0. */
  runningMwacUnitCost: number | null
  asOfDate: string
  missingReason: string | null
}

function poolKey(warehouseFolioId: string, productId: string, currency: string, taxBasis: string): string {
  return `${warehouseFolioId}::${productId}::${currency}::${taxBasis}`
}

async function ensureLedgerTableExists(queryable: Queryable): Promise<boolean> {
  return queryable
    .query('select 1 from public.warehouse_pool_cost_ledgers limit 0')
    .then(() => true)
    .catch(() => false)
}

export async function getLatestWarehousePoolState(
  queryable: Queryable,
  params: {
    warehouseFolioId: string
    productId: string
    currency?: Currency | null
    taxBasis?: 'tax_inclusive' | 'tax_exclusive' | null
  },
): Promise<WarehousePoolMwacSnapshot | null> {
  if (!(await ensureLedgerTableExists(queryable))) return null
  const conditions = ['warehouse_folio_id = $1', 'product_id = $2']
  const values: unknown[] = [params.warehouseFolioId, params.productId]
  if (params.currency) {
    values.push(params.currency)
    conditions.push(`currency = $${values.length}`)
  }
  if (params.taxBasis) {
    values.push(params.taxBasis)
    conditions.push(`tax_basis = $${values.length}`)
  }
  const { rows } = await queryable.query<{
    warehouse_folio_id: string
    product_id: string
    currency: Currency
    tax_basis: 'tax_inclusive' | 'tax_exclusive'
    running_pool_qty: string | number
    running_mwac_unit_cost: string | number | null
    event_date: string
  }>(
    `select warehouse_folio_id, product_id, currency, tax_basis,
            running_pool_qty, running_mwac_unit_cost, event_date
     from public.warehouse_pool_cost_ledgers
     where ${conditions.join(' and ')}
     order by event_date desc, created_at desc, id desc
     limit 1`,
    values,
  )
  const row = rows[0]
  if (!row) return null
  const mwac = row.running_mwac_unit_cost != null ? Number(row.running_mwac_unit_cost) : null
  const qty = Number(row.running_pool_qty)
  return {
    warehouseFolioId: row.warehouse_folio_id,
    productId: row.product_id,
    currency: row.currency,
    taxBasis: row.tax_basis,
    runningPoolQty: Number.isFinite(qty) ? qty : 0,
    runningMwacUnitCost: mwac !== null && Number.isFinite(mwac) ? mwac : null,
    asOfDate: String(row.event_date).slice(0, 10),
    missingReason: mwac === null ? '混放备库池缺少完整入库单价证据' : null,
  }
}

export async function getWarehousePoolMwacMap(
  queryable: Queryable,
): Promise<Map<string, WarehousePoolMwacSnapshot>> {
  const map = new Map<string, WarehousePoolMwacSnapshot>()
  if (!(await ensureLedgerTableExists(queryable))) return map
  const { rows } = await queryable.query<{
    warehouse_folio_id: string
    product_id: string
    currency: Currency
    tax_basis: 'tax_inclusive' | 'tax_exclusive'
    running_pool_qty: string | number
    running_mwac_unit_cost: string | number | null
    event_date: string
    created_at: string
    id: string
  }>(
    `select warehouse_folio_id, product_id, currency, tax_basis,
            running_pool_qty, running_mwac_unit_cost, event_date, created_at, id
     from public.warehouse_pool_cost_ledgers
     order by event_date desc, created_at desc, id desc`,
  )
  for (const row of rows) {
    const key = poolKey(row.warehouse_folio_id, row.product_id, row.currency, row.tax_basis)
    if (map.has(key)) continue
    const mwac = row.running_mwac_unit_cost != null ? Number(row.running_mwac_unit_cost) : null
    const qty = Number(row.running_pool_qty)
    const snap: WarehousePoolMwacSnapshot = {
      warehouseFolioId: row.warehouse_folio_id,
      productId: row.product_id,
      currency: row.currency,
      taxBasis: row.tax_basis,
      runningPoolQty: Number.isFinite(qty) ? qty : 0,
      runningMwacUnitCost: mwac !== null && Number.isFinite(mwac) ? mwac : null,
      asOfDate: String(row.event_date).slice(0, 10),
      missingReason: mwac === null ? '混放备库池缺少完整入库单价证据' : null,
    }
    map.set(key, snap)
    // Also index by (warehouse, product) fallback when single currency/taxBasis exists
    const looseKey = `${row.warehouse_folio_id}::${row.product_id}`
    if (!map.has(looseKey)) map.set(looseKey, snap)
  }
  return map
}

export async function recordWarehousePoolInbound(
  client: Queryable,
  input: {
    warehouseFolioId: string
    productId: string
    executionId?: string | null
    sourceContractId?: string | null
    eventDate: string
    currency: Currency
    taxBasis: 'tax_inclusive' | 'tax_exclusive'
    qtyIn: number
    /** Null when inbound purchase contract is still unpriced -> marks pool MWAC as null instead of silent 0. */
    unitCost: number | null
  },
): Promise<WarehousePoolLedgerEntry | null> {
  if (!(await ensureLedgerTableExists(client))) return null
  if (!Number.isFinite(input.qtyIn) || input.qtyIn <= 0) return null

  // Idempotent guard per execution_id + inbound_purchase
  if (input.executionId) {
    const existing = await client.query<{ id: string }>(
      `select id from public.warehouse_pool_cost_ledgers
       where execution_id = $1 and event_type = 'inbound_purchase' limit 1`,
      [input.executionId],
    )
    if (existing.rows.length > 0) return null
  }

  const prev = await getLatestWarehousePoolState(client, {
    warehouseFolioId: input.warehouseFolioId,
    productId: input.productId,
    currency: input.currency,
    taxBasis: input.taxBasis,
  })

  const prevQty = prev?.runningPoolQty ?? 0
  const nextQty = Number((prevQty + input.qtyIn).toFixed(3))
  let nextMwac: number | null = null
  const totalCost =
    input.unitCost !== null && Number.isFinite(input.unitCost)
      ? Number((input.qtyIn * input.unitCost).toFixed(2))
      : null

  if (input.unitCost !== null && Number.isFinite(input.unitCost)) {
    if (prevQty <= 0) {
      nextMwac = Number(input.unitCost.toFixed(6))
    } else if (prev?.runningMwacUnitCost !== null && prev?.runningMwacUnitCost !== undefined) {
      const weightedTotal = prevQty * prev.runningMwacUnitCost + input.qtyIn * input.unitCost
      nextMwac = nextQty > 0 ? Number((weightedTotal / nextQty).toFixed(6)) : null
    } else {
      // Previous pool already lacked pricing evidence -> do NOT dilute with fake 0 cost
      nextMwac = null
    }
  } else {
    nextMwac = null
  }

  const id = randomUUID()
  await client.query(
    `insert into public.warehouse_pool_cost_ledgers(
       id, warehouse_folio_id, product_id, event_type,
       execution_id, source_contract_id, event_date,
       currency, tax_basis, qty_delta, unit_cost, total_cost,
       running_pool_qty, running_mwac_unit_cost
     ) values($1,$2,$3,'inbound_purchase',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      id,
      input.warehouseFolioId,
      input.productId,
      input.executionId ?? null,
      input.sourceContractId ?? null,
      input.eventDate,
      input.currency,
      input.taxBasis,
      input.qtyIn.toFixed(3),
      input.unitCost !== null ? input.unitCost.toFixed(6) : null,
      totalCost !== null ? totalCost.toFixed(2) : null,
      nextQty.toFixed(3),
      nextMwac !== null ? nextMwac.toFixed(6) : null,
    ],
  )

  return {
    id,
    warehouseFolioId: input.warehouseFolioId,
    productId: input.productId,
    eventType: 'inbound_purchase',
    executionId: input.executionId ?? null,
    sourceContractId: input.sourceContractId ?? null,
    eventDate: input.eventDate,
    currency: input.currency,
    taxBasis: input.taxBasis,
    qtyDelta: input.qtyIn,
    unitCost: input.unitCost,
    totalCost,
    runningPoolQty: nextQty,
    runningMwacUnitCost: nextMwac,
    createdAt: new Date().toISOString(),
  }
}

export async function recordWarehousePoolOutbound(
  client: Queryable,
  input: {
    warehouseFolioId: string
    productId: string
    executionId?: string | null
    sourceContractId?: string | null
    eventDate: string
    currency: Currency
    taxBasis: 'tax_inclusive' | 'tax_exclusive'
    qtyOut: number
  },
): Promise<{
  entry: WarehousePoolLedgerEntry | null
  unitCost: number | null
  totalCost: number | null
  missingReason: string | null
}> {
  if (!(await ensureLedgerTableExists(client))) {
    return { entry: null, unitCost: null, totalCost: null, missingReason: '备库加权成本台账未初始化' }
  }
  if (!Number.isFinite(input.qtyOut) || input.qtyOut <= 0) {
    return { entry: null, unitCost: null, totalCost: null, missingReason: '出库数量必须大于 0' }
  }

  const prev = await getLatestWarehousePoolState(client, {
    warehouseFolioId: input.warehouseFolioId,
    productId: input.productId,
    currency: input.currency,
    taxBasis: input.taxBasis,
  })
  if (!prev) {
    return {
      entry: null,
      unitCost: null,
      totalCost: null,
      missingReason: '该港口仓库与产品尚无备库采购入库成本记录（缺入库单价证据）',
    }
  }
  if (prev.runningMwacUnitCost === null) {
    return {
      entry: null,
      unitCost: null,
      totalCost: null,
      missingReason: prev.missingReason ?? '混放备库池存在未定价入库记录（缺入库单价证据）',
    }
  }

  // Idempotent check
  if (input.executionId) {
    const existing = await client.query<{ unit_cost: string | number | null; total_cost: string | number | null }>(
      `select unit_cost, total_cost from public.warehouse_pool_cost_ledgers
       where execution_id = $1 and event_type = 'outbound_sale' limit 1`,
      [input.executionId],
    )
    if (existing.rows.length > 0) {
      const uc = existing.rows[0]!.unit_cost != null ? Number(existing.rows[0]!.unit_cost) : null
      const tc = existing.rows[0]!.total_cost != null ? Number(existing.rows[0]!.total_cost) : null
      return { entry: null, unitCost: uc, totalCost: tc, missingReason: uc === null ? '缺入库单价证据' : null }
    }
  }

  const unitCost = prev.runningMwacUnitCost
  const totalCost = Number((input.qtyOut * unitCost).toFixed(2))
  const nextQty = Number(Math.max(0, prev.runningPoolQty - input.qtyOut).toFixed(3))
  const id = randomUUID()

  await client.query(
    `insert into public.warehouse_pool_cost_ledgers(
       id, warehouse_folio_id, product_id, event_type,
       execution_id, source_contract_id, event_date,
       currency, tax_basis, qty_delta, unit_cost, total_cost,
       running_pool_qty, running_mwac_unit_cost
     ) values($1,$2,$3,'outbound_sale',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      id,
      input.warehouseFolioId,
      input.productId,
      input.executionId ?? null,
      input.sourceContractId ?? null,
      input.eventDate,
      input.currency,
      input.taxBasis,
      (-input.qtyOut).toFixed(3),
      unitCost.toFixed(6),
      totalCost.toFixed(2),
      nextQty.toFixed(3),
      unitCost.toFixed(6),
    ],
  )

  return {
    entry: {
      id,
      warehouseFolioId: input.warehouseFolioId,
      productId: input.productId,
      eventType: 'outbound_sale',
      executionId: input.executionId ?? null,
      sourceContractId: input.sourceContractId ?? null,
      eventDate: input.eventDate,
      currency: input.currency,
      taxBasis: input.taxBasis,
      qtyDelta: -input.qtyOut,
      unitCost,
      totalCost,
      runningPoolQty: nextQty,
      runningMwacUnitCost: unitCost,
      createdAt: new Date().toISOString(),
    },
    unitCost,
    totalCost,
    missingReason: null,
  }
}
