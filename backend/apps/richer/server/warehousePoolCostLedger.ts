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
  isTarget?: boolean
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
  if (!Number.isFinite(input.newQtyOut) || input.newQtyOut < 0) return []

  const currentRes = await client.query<{
    id: string
    warehouse_folio_id: string
    product_id: string
    currency: Currency
    tax_basis: 'tax_inclusive' | 'tax_exclusive'
    source_execution_id: string | null
  }>(
    `select id, warehouse_folio_id, product_id, currency, tax_basis, source_execution_id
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

  return replayWarehousePoolFromTarget(client, {
    targetRow,
    targetLedgerId: input.ledgerId,
    targetOutboundQtyOverride: input.newQtyOut,
    isExecutionLocked: input.isExecutionLocked,
  })
}

export async function updateWarehousePoolInboundQuantity(
  client: Queryable,
  input: {
    ledgerId: string
    newQtyIn: number
    unitCost?: number | null
    isExecutionLocked?: (executionId: string) => Promise<boolean>
  },
): Promise<WarehousePoolOutboundReplayUpdate[]> {
  if (!(await ensureLedgerTableExists(client))) return []
  if (!Number.isFinite(input.newQtyIn) || input.newQtyIn < 0) return []

  const currentRes = await client.query<{
    id: string
    warehouse_folio_id: string
    product_id: string
    currency: Currency
    tax_basis: 'tax_inclusive' | 'tax_exclusive'
    source_execution_id: string | null
    unit_cost: string | number | null
  }>(
    `select id, warehouse_folio_id, product_id, currency, tax_basis, source_execution_id, unit_cost
     from public.warehouse_pool_cost_ledgers
     where id = $1
     limit 1`,
    [input.ledgerId],
  )
  const targetRow = currentRes.rows[0]
  if (!targetRow) return []

  const effectiveUnitCost =
    input.unitCost !== undefined
      ? input.unitCost
      : targetRow.unit_cost !== null && targetRow.unit_cost !== undefined && Number.isFinite(Number(targetRow.unit_cost))
        ? Number(targetRow.unit_cost)
        : null
  const nextTotalCost =
    effectiveUnitCost !== null && Number.isFinite(effectiveUnitCost)
      ? Number((input.newQtyIn * effectiveUnitCost).toFixed(2))
      : null

  await client.query(
    `update public.warehouse_pool_cost_ledgers
     set quantity = $2,
         unit_cost = $3,
         total_cost = $4
     where id = $1`,
    [
      input.ledgerId,
      input.newQtyIn.toFixed(3),
      effectiveUnitCost !== null ? effectiveUnitCost.toFixed(6) : null,
      nextTotalCost !== null ? nextTotalCost.toFixed(2) : null,
    ],
  )

  return replayWarehousePoolFromTarget(client, {
    targetRow,
    targetLedgerId: input.ledgerId,
    isExecutionLocked: input.isExecutionLocked,
  })
}

async function replayWarehousePoolFromTarget(
  client: Queryable,
  input: {
    targetRow: {
      id: string
      warehouse_folio_id: string
      product_id: string
      currency: Currency
      tax_basis: 'tax_inclusive' | 'tax_exclusive'
      source_execution_id: string | null
    }
    targetLedgerId: string
    targetOutboundQtyOverride?: number
    isExecutionLocked?: (executionId: string) => Promise<boolean>
  },
): Promise<WarehousePoolOutboundReplayUpdate[]> {
  const { targetRow } = input

  const poolRows = (
    await client.query<{
      id: string
      event_type: WarehousePoolLedgerEventType
      source_contract_id: string | null
      source_execution_id: string | null
      quantity: string | number
      unit_cost: string | number | null
      total_cost: string | number | null
      running_pool_qty: string | number
      running_mwac_unit_cost: string | number | null
      occurred_on: string | Date
      created_at: string | Date
    }>(
      `select id, event_type, source_contract_id, source_execution_id, quantity, unit_cost, total_cost,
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

  const isAutoTailSettlementAdjustment = (row: (typeof poolRows)[number]): boolean =>
    row.event_type === 'settlement_adjustment' &&
    Number(row.quantity) === 0 &&
    row.unit_cost === null &&
    row.total_cost === null &&
    row.source_contract_id === null

  const autoTailAdjustRows = poolRows.filter(isAutoTailSettlementAdjustment)
  const businessRows = poolRows.filter((row) => !isAutoTailSettlementAdjustment(row))

  let runningQty = 0
  let runningMwac: number | null = null
  let seenTarget = false
  let lastPersistedQty: number | null = null
  let lastPersistedMwac: number | null = null
  const downstreamUpdates: WarehousePoolOutboundReplayUpdate[] = []

  const numEqual = (a: string | number | null | undefined, b: number | null, digits: number): boolean => {
    if (a === null || a === undefined) return b === null
    if (b === null) return false
    return Number(a).toFixed(digits) === b.toFixed(digits)
  }

  const applyImmutableOutboundConservation = (
    prevQty: number,
    nextQty: number,
    qtyOut: number,
    row: { unit_cost: string | number | null; total_cost: string | number | null },
    currentMwac: number | null,
  ): number | null => {
    if (currentMwac === null) return null
    if (numEqual(row.unit_cost, currentMwac, 6)) return currentMwac
    const persistedTotalCost =
      row.total_cost !== null && row.total_cost !== undefined && Number.isFinite(Number(row.total_cost))
        ? Number(row.total_cost)
        : row.unit_cost !== null && row.unit_cost !== undefined && Number.isFinite(Number(row.unit_cost))
          ? Number((qtyOut * Number(row.unit_cost)).toFixed(2))
          : null
    if (persistedTotalCost === null) return null
    const remainingValue = prevQty * currentMwac - persistedTotalCost
    return nextQty > 0
      ? remainingValue >= 0
        ? Number((remainingValue / nextQty).toFixed(6))
        : 0
      : null
  }

  for (const row of businessRows) {
    const isTarget = row.id === input.targetLedgerId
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
          const weightedTotal: number = prevQty * runningMwac + qtyIn * unitCost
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
      lastPersistedQty = nextQty
      lastPersistedMwac = nextMwac
      continue
    }

    if (row.event_type === 'outbound_consumption') {
      const qtyOut =
        isTarget && input.targetOutboundQtyOverride !== undefined
          ? input.targetOutboundQtyOverride
          : Math.abs(Number(row.quantity))
      const prevQty = runningQty
      const nextQty = Number(Math.max(0, prevQty - qtyOut).toFixed(3))

      if (!seenTarget) {
        // Strictly prior to target row: preserve row verbatim (zero SQL writes) and conserve pool value in memory
        runningMwac = applyImmutableOutboundConservation(prevQty, nextQty, qtyOut, row, runningMwac)
        runningQty = nextQty
        lastPersistedQty = Number(row.running_pool_qty)
        lastPersistedMwac =
          row.running_mwac_unit_cost !== null && row.running_mwac_unit_cost !== undefined
            ? Number(row.running_mwac_unit_cost)
            : null
        continue
      }

      const locked =
        !isTarget && row.source_execution_id && input.isExecutionLocked
          ? await input.isExecutionLocked(row.source_execution_id)
          : false

      if (!locked) {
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
        if ((isTarget || costChanged) && row.source_execution_id && nextUnitCost !== null && nextTotalCost !== null) {
          downstreamUpdates.push({
            ledgerId: row.id,
            executionId: row.source_execution_id,
            unitCost: nextUnitCost,
            totalCost: nextTotalCost.toFixed(2),
            quantity: qtyOut.toFixed(3),
            ...(isTarget ? { isTarget: true } : {}),
          })
        }
        runningQty = nextQty
        lastPersistedQty = nextQty
        lastPersistedMwac = runningMwac
      } else {
        // Locked downstream outbound row MUST remain 100% immutable (zero fields updated).
        // Advance in-memory pool state with strict physical quantity & monetary value conservation.
        runningMwac = applyImmutableOutboundConservation(prevQty, nextQty, qtyOut, row, runningMwac)
        runningQty = nextQty
        lastPersistedQty = Number(row.running_pool_qty)
        lastPersistedMwac =
          row.running_mwac_unit_cost !== null && row.running_mwac_unit_cost !== undefined
            ? Number(row.running_mwac_unit_cost)
            : null
      }
      continue
    }

    // Non-auto adjustment events: preserve quantity delta and propagate running pool state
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
    lastPersistedQty = nextQty
    lastPersistedMwac = runningMwac
  }

  // Reconcile pool tail: if the final business row is an immutable locked row whose persisted snapshot
  // diverges from the true conserved pool state, materialize/update a pool-tail settlement_adjustment row;
  // otherwise remove any obsolete auto-generated pool-tail adjustment rows.
  const needsTailAdjustment =
    businessRows.length > 0 &&
    (!numEqual(lastPersistedQty, runningQty, 3) || !numEqual(lastPersistedMwac, runningMwac, 6))

  if (needsTailAdjustment) {
    const formatDateOnly = (v: string | Date): string =>
      v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)
    let maxOccurredOn = formatDateOnly(businessRows[0]!.occurred_on)
    let lastCreatedMs = 0
    for (const r of businessRows) {
      const occ = formatDateOnly(r.occurred_on)
      if (occ > maxOccurredOn) maxOccurredOn = occ
      const ts = r.created_at instanceof Date ? r.created_at.getTime() : Date.parse(String(r.created_at))
      if (Number.isFinite(ts) && ts > lastCreatedMs) lastCreatedMs = ts
    }
    const tailCreatedAt = new Date(Math.max(Date.now(), lastCreatedMs + 1)).toISOString()

    if (autoTailAdjustRows.length > 0) {
      const keepRow = autoTailAdjustRows[autoTailAdjustRows.length - 1]!
      const extraIds = autoTailAdjustRows.slice(0, -1).map((r) => r.id)
      if (extraIds.length > 0) {
        const ph = extraIds.map((_, i) => `$${i + 1}`).join(', ')
        await client.query(`delete from public.warehouse_pool_cost_ledgers where id in (${ph})`, extraIds)
      }
      await client.query(
        `update public.warehouse_pool_cost_ledgers
         set source_execution_id = $2,
             running_pool_qty = $3,
             running_mwac_unit_cost = $4,
             occurred_on = $5,
             created_at = $6
         where id = $1`,
        [
          keepRow.id,
          targetRow.source_execution_id ?? null,
          runningQty.toFixed(3),
          runningMwac !== null ? runningMwac.toFixed(6) : null,
          maxOccurredOn,
          tailCreatedAt,
        ],
      )
    } else {
      await client.query(
        `insert into public.warehouse_pool_cost_ledgers(
           id, warehouse_folio_id, product_id, currency, tax_basis, event_type,
           source_contract_id, source_execution_id, quantity, unit_cost, total_cost,
           running_pool_qty, running_mwac_unit_cost, occurred_on, created_at
         ) values($1,$2,$3,$4,$5,'settlement_adjustment',null,$6,'0.000',null,null,$7,$8,$9,$10)`,
        [
          randomUUID(),
          targetRow.warehouse_folio_id,
          targetRow.product_id,
          targetRow.currency,
          targetRow.tax_basis,
          targetRow.source_execution_id ?? null,
          runningQty.toFixed(3),
          runningMwac !== null ? runningMwac.toFixed(6) : null,
          maxOccurredOn,
          tailCreatedAt,
        ],
      )
    }
  } else if (autoTailAdjustRows.length > 0) {
    const staleIds = autoTailAdjustRows.map((r) => r.id)
    const ph = staleIds.map((_, i) => `$${i + 1}`).join(', ')
    await client.query(`delete from public.warehouse_pool_cost_ledgers where id in (${ph})`, staleIds)
  }

  return downstreamUpdates
}
