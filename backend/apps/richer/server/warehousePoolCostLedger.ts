import { randomUUID } from 'node:crypto'
import { safeCoreTableExists } from '@trada/core-db/folio-read'
import type { Currency } from './domain.js'
import type { Queryable } from './postgresRepositoryHelpers.js'

export type WarehousePoolLedgerEventType =
  | 'inbound_stockpile'
  | 'outbound_consumption'
  | 'settlement_adjustment'

export interface WarehousePoolLedgerEntry {
  id: string
  warehouseFolioId: string
  productId: string
  eventType: WarehousePoolLedgerEventType
  sourceExecutionId: string | null
  sourceContractId: string | null
  occurredOn: string
  currency: Currency
  taxBasis: 'tax_inclusive' | 'tax_exclusive'
  quantity: number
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
  return safeCoreTableExists(queryable, 'public', 'warehouse_pool_cost_ledgers')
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
    occurred_on: string | Date
  }>(
    `select warehouse_folio_id, product_id, currency, tax_basis,
            running_pool_qty, running_mwac_unit_cost, occurred_on
     from public.warehouse_pool_cost_ledgers
     where ${conditions.join(' and ')}
     order by occurred_on desc, created_at desc, id desc
     limit 1`,
    values,
  )
  const row = rows[0]
  if (!row) return null
  const mwac = row.running_mwac_unit_cost != null ? Number(row.running_mwac_unit_cost) : null
  const qty = Number(row.running_pool_qty)
  const occurredIso =
    row.occurred_on instanceof Date ? row.occurred_on.toISOString().slice(0, 10) : String(row.occurred_on).slice(0, 10)
  return {
    warehouseFolioId: row.warehouse_folio_id,
    productId: row.product_id,
    currency: row.currency,
    taxBasis: row.tax_basis,
    runningPoolQty: Number.isFinite(qty) ? qty : 0,
    runningMwacUnitCost: mwac !== null && Number.isFinite(mwac) ? mwac : null,
    asOfDate: occurredIso,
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
    occurred_on: string | Date
    created_at: string | Date
    id: string
  }>(
    `select warehouse_folio_id, product_id, currency, tax_basis,
            running_pool_qty, running_mwac_unit_cost, occurred_on, created_at, id
     from public.warehouse_pool_cost_ledgers
     order by occurred_on desc, created_at desc, id desc`,
  )
  for (const row of rows) {
    const key = poolKey(row.warehouse_folio_id, row.product_id, row.currency, row.tax_basis)
    if (map.has(key)) continue
    const mwac = row.running_mwac_unit_cost != null ? Number(row.running_mwac_unit_cost) : null
    const qty = Number(row.running_pool_qty)
    const occurredIso =
      row.occurred_on instanceof Date ? row.occurred_on.toISOString().slice(0, 10) : String(row.occurred_on).slice(0, 10)
    const snap: WarehousePoolMwacSnapshot = {
      warehouseFolioId: row.warehouse_folio_id,
      productId: row.product_id,
      currency: row.currency,
      taxBasis: row.tax_basis,
      runningPoolQty: Number.isFinite(qty) ? qty : 0,
      runningMwacUnitCost: mwac !== null && Number.isFinite(mwac) ? mwac : null,
      asOfDate: occurredIso,
      missingReason: mwac === null ? '混放备库池缺少完整入库单价证据' : null,
    }
    map.set(key, snap)
    const looseKey = `${row.warehouse_folio_id}::${row.product_id}`
    if (!map.has(looseKey)) map.set(looseKey, snap)
  }
  return map
}

/**
 * Pure read-only preview of outbound MWAC cost BEFORE inserting the parent execution row,
 * so `recordWarehousePoolOutbound` can run AFTER `INSERT INTO executions` and satisfy FK constraints.
 */
export async function previewWarehousePoolOutboundCost(
  client: Queryable,
  input: {
    warehouseFolioId: string
    productId: string
    currency: Currency
    taxBasis: 'tax_inclusive' | 'tax_exclusive'
    qtyOut: number
  },
): Promise<{
  unitCost: number | null
  totalCost: number | null
  missingReason: string | null
}> {
  if (!(await ensureLedgerTableExists(client))) {
    return { unitCost: null, totalCost: null, missingReason: '备库加权成本台账未初始化' }
  }
  if (!Number.isFinite(input.qtyOut) || input.qtyOut <= 0) {
    return { unitCost: null, totalCost: null, missingReason: '出库数量必须大于 0' }
  }
  const prev = await getLatestWarehousePoolState(client, {
    warehouseFolioId: input.warehouseFolioId,
    productId: input.productId,
    currency: input.currency,
    taxBasis: input.taxBasis,
  })
  if (!prev) {
    return {
      unitCost: null,
      totalCost: null,
      missingReason: '该港口仓库与产品尚无备库采购入库成本记录（缺入库单价证据）',
    }
  }
  if (prev.runningMwacUnitCost === null) {
    return {
      unitCost: null,
      totalCost: null,
      missingReason: prev.missingReason ?? '混放备库池存在未定价入库记录（缺入库单价证据）',
    }
  }
  return {
    unitCost: prev.runningMwacUnitCost,
    totalCost: Number((input.qtyOut * prev.runningMwacUnitCost).toFixed(2)),
    missingReason: null,
  }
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

  if (input.executionId) {
    const existing = await client.query<{ id: string }>(
      `select id from public.warehouse_pool_cost_ledgers
       where source_execution_id = $1 and event_type = 'inbound_stockpile' limit 1`,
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
       id, warehouse_folio_id, product_id, currency, tax_basis, event_type,
       source_contract_id, source_execution_id, quantity, unit_cost, total_cost,
       running_pool_qty, running_mwac_unit_cost, occurred_on
     ) values($1,$2,$3,$4,$5,'inbound_stockpile',$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      id,
      input.warehouseFolioId,
      input.productId,
      input.currency,
      input.taxBasis,
      input.sourceContractId ?? null,
      input.executionId ?? null,
      input.qtyIn.toFixed(3),
      input.unitCost !== null ? input.unitCost.toFixed(6) : null,
      totalCost !== null ? totalCost.toFixed(2) : null,
      nextQty.toFixed(3),
      nextMwac !== null ? nextMwac.toFixed(6) : null,
      input.eventDate,
    ],
  )

  return {
    id,
    warehouseFolioId: input.warehouseFolioId,
    productId: input.productId,
    eventType: 'inbound_stockpile',
    sourceExecutionId: input.executionId ?? null,
    sourceContractId: input.sourceContractId ?? null,
    occurredOn: input.eventDate,
    currency: input.currency,
    taxBasis: input.taxBasis,
    quantity: input.qtyIn,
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

  if (input.executionId) {
    const existing = await client.query<{ unit_cost: string | number | null; total_cost: string | number | null }>(
      `select unit_cost, total_cost from public.warehouse_pool_cost_ledgers
       where source_execution_id = $1 and event_type = 'outbound_consumption' limit 1`,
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
       id, warehouse_folio_id, product_id, currency, tax_basis, event_type,
       source_contract_id, source_execution_id, quantity, unit_cost, total_cost,
       running_pool_qty, running_mwac_unit_cost, occurred_on
     ) values($1,$2,$3,$4,$5,'outbound_consumption',$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      id,
      input.warehouseFolioId,
      input.productId,
      input.currency,
      input.taxBasis,
      input.sourceContractId ?? null,
      input.executionId ?? null,
      (-input.qtyOut).toFixed(3),
      unitCost.toFixed(6),
      totalCost.toFixed(2),
      nextQty.toFixed(3),
      unitCost.toFixed(6),
      input.eventDate,
    ],
  )

  return {
    entry: {
      id,
      warehouseFolioId: input.warehouseFolioId,
      productId: input.productId,
      eventType: 'outbound_consumption',
      sourceExecutionId: input.executionId ?? null,
      sourceContractId: input.sourceContractId ?? null,
      occurredOn: input.eventDate,
      currency: input.currency,
      taxBasis: input.taxBasis,
      quantity: -input.qtyOut,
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

export interface WarehousePoolOutboundReplayUpdate {
  ledgerId: string
  executionId: string
  unitCost: number
  totalCost: string
  quantity: string
}

export async function updateWarehousePoolOutboundConsumption(
  client: Queryable,
  input: {
    ledgerId: string
    newQtyOut: number
    newTotalCost?: string
    isExecutionLocked?: (executionId: string) => Promise<boolean>
  },
): Promise<WarehousePoolOutboundReplayUpdate[]> {
  if (!(await ensureLedgerTableExists(client))) return []
  if (!Number.isFinite(input.newQtyOut) || input.newQtyOut <= 0) return []

  const currentRes = await client.query<{
    id: string
    warehouse_folio_id: string
    product_id: string
    currency: Currency
    tax_basis: 'tax_inclusive' | 'tax_exclusive'
  }>(
    `select id, warehouse_folio_id, product_id, currency, tax_basis
     from public.warehouse_pool_cost_ledgers
     where id = $1
     limit 1`,
    [input.ledgerId],
  )
  const targetRow = currentRes.rows[0]
  if (!targetRow) return []

  // Update the target outbound row's quantity first, then replay the entire pool chronologically
  await client.query(
    `update public.warehouse_pool_cost_ledgers
     set quantity = $2
     where id = $1`,
    [input.ledgerId, (-input.newQtyOut).toFixed(3)],
  )

  const poolRows = (
    await client.query<{
      id: string
      event_type: WarehousePoolLedgerEventType
      source_execution_id: string | null
      quantity: string | number
      unit_cost: string | number | null
      total_cost: string | number | null
      running_pool_qty: string | number
      running_mwac_unit_cost: string | number | null
      occurred_on: string | Date
      created_at: string | Date
    }>(
      `select id, event_type, source_execution_id, quantity, unit_cost, total_cost,
              running_pool_qty, running_mwac_unit_cost, occurred_on, created_at
       from public.warehouse_pool_cost_ledgers
       where warehouse_folio_id = $1
         and product_id = $2
         and currency = $3
         and tax_basis = $4
       order by occurred_on asc, created_at asc, id asc`,
      [targetRow.warehouse_folio_id, targetRow.product_id, targetRow.currency, targetRow.tax_basis],
    )
  ).rows

  let runningQty = 0
  let runningMwac: number | null = null
  let seenTarget = false
  const downstreamUpdates: WarehousePoolOutboundReplayUpdate[] = []

  const numEqual = (a: string | number | null | undefined, b: number | null, digits: number): boolean => {
    if (a === null || a === undefined) return b === null
    if (b === null) return false
    return Number(a).toFixed(digits) === b.toFixed(digits)
  }

  for (const row of poolRows) {
    const isTarget = row.id === input.ledgerId
    if (isTarget) seenTarget = true

    if (row.event_type === 'inbound_stockpile') {
      const qtyIn = Number(row.quantity)
      const unitCost =
        row.unit_cost !== null && row.unit_cost !== undefined && Number.isFinite(Number(row.unit_cost))
          ? Number(row.unit_cost)
          : null
      const prevQty = runningQty
      const nextQty = Number((prevQty + qtyIn).toFixed(3))
      let nextMwac: number | null = null
      if (unitCost !== null) {
        if (prevQty <= 0) {
          nextMwac = Number(unitCost.toFixed(6))
        } else if (runningMwac !== null) {
          const weightedTotal = prevQty * runningMwac + qtyIn * unitCost
          nextMwac = nextQty > 0 ? Number((weightedTotal / nextQty).toFixed(6)) : null
        } else {
          nextMwac = null
        }
      } else {
        nextMwac = null
      }

      if (
        !numEqual(row.running_pool_qty, nextQty, 3) ||
        !numEqual(row.running_mwac_unit_cost, nextMwac, 6)
      ) {
        await client.query(
          `update public.warehouse_pool_cost_ledgers
           set running_pool_qty = $2,
               running_mwac_unit_cost = $3
           where id = $1`,
          [row.id, nextQty.toFixed(3), nextMwac !== null ? nextMwac.toFixed(6) : null],
        )
      }

      runningQty = nextQty
      runningMwac = nextMwac
      continue
    }

    if (row.event_type === 'outbound_consumption') {
      const qtyOut = isTarget ? input.newQtyOut : Math.abs(Number(row.quantity))
      const nextQty = Number(Math.max(0, runningQty - qtyOut).toFixed(3))
      let shouldRecalcCost = isTarget
      if (!isTarget && seenTarget) {
        const locked =
          row.source_execution_id && input.isExecutionLocked
            ? await input.isExecutionLocked(row.source_execution_id)
            : false
        shouldRecalcCost = !locked
      }

      if (shouldRecalcCost) {
        const nextUnitCost = runningMwac
        const nextTotalCost =
          nextUnitCost !== null ? Number((qtyOut * nextUnitCost).toFixed(2)) : null
        const costChanged =
          !numEqual(row.unit_cost, nextUnitCost, 6) ||
          !numEqual(row.total_cost, nextTotalCost, 2)
        const stateChanged =
          isTarget ||
          costChanged ||
          !numEqual(row.running_pool_qty, nextQty, 3) ||
          !numEqual(row.running_mwac_unit_cost, runningMwac, 6)
        if (stateChanged) {
          await client.query(
            `update public.warehouse_pool_cost_ledgers
             set quantity = $2,
                 unit_cost = $3,
                 total_cost = $4,
                 running_pool_qty = $5,
                 running_mwac_unit_cost = $6
             where id = $1`,
            [
              row.id,
              (-qtyOut).toFixed(3),
              nextUnitCost !== null ? nextUnitCost.toFixed(6) : null,
              nextTotalCost !== null ? nextTotalCost.toFixed(2) : null,
              nextQty.toFixed(3),
              runningMwac !== null ? runningMwac.toFixed(6) : null,
            ],
          )
        }
        if (!isTarget && costChanged && row.source_execution_id && nextUnitCost !== null && nextTotalCost !== null) {
          downstreamUpdates.push({
            ledgerId: row.id,
            executionId: row.source_execution_id,
            unitCost: nextUnitCost,
            totalCost: nextTotalCost.toFixed(2),
            quantity: qtyOut.toFixed(3),
          })
        }
      } else if (
        !numEqual(row.running_pool_qty, nextQty, 3) ||
        !numEqual(row.running_mwac_unit_cost, runningMwac, 6)
      ) {
        await client.query(
          `update public.warehouse_pool_cost_ledgers
           set running_pool_qty = $2,
               running_mwac_unit_cost = $3
           where id = $1`,
          [row.id, nextQty.toFixed(3), runningMwac !== null ? runningMwac.toFixed(6) : null],
        )
      }

      runningQty = nextQty
      continue
    }

    // Other adjustment events: preserve quantity delta and propagate running pool state
    const delta = Number(row.quantity)
    const nextQty = Number(Math.max(0, runningQty + (Number.isFinite(delta) ? delta : 0)).toFixed(3))
    if (
      !numEqual(row.running_pool_qty, nextQty, 3) ||
      !numEqual(row.running_mwac_unit_cost, runningMwac, 6)
    ) {
      await client.query(
        `update public.warehouse_pool_cost_ledgers
         set running_pool_qty = $2,
             running_mwac_unit_cost = $3
         where id = $1`,
        [row.id, nextQty.toFixed(3), runningMwac !== null ? runningMwac.toFixed(6) : null],
      )
    }
    runningQty = nextQty
  }

  return downstreamUpdates
}
