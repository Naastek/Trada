import { createHash } from 'node:crypto'
import { dateOnly, stokaBusinessDate } from '../../shared/dates.js'
import { badRequest, HttpError, notFound } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import {
  enrichProductsWithCoreFolio,
  enrichWarehousesWithCoreFolio,
  isWarehouseCustomerLocation,
  listMatrixFolioWarehouses,
  XSY_PORT_WAREHOUSE_TYPE,
  type MatrixFolioWarehouseCandidate,
} from '../masterData/coreFolioCatalog.js'
import {
  assertCustomerProductBinding,
  assertProductActive,
  assertWarehouseActive,
} from '../masterData/masterDataService.js'
import { positiveNumeric12Scale3 } from '../shared/inputValidation.js'
import { resolveProductQuantity } from '../shared/productQuantity.js'
import {
  createCustomerPlan,
  deleteCustomerPlan,
  updateCustomerPlan,
} from './customerPlanService.js'

export type CustomerPlanMatrixPermissions = {
  canReadPlans: boolean
  canWritePlans: boolean
}

export type PlanMatrixMonthColumn = {
  key: string
  year: number
  month: number
  startDate: string
  endDate: string
}

export type PlanMatrixLockedMonth = {
  reason: 'multiple_plans' | 'hidden_warehouses'
  message: string
}

export type PlanMatrixCellDto = {
  boxQty: number
  qtyTon: string
}

export type PlanMatrixRowDto = {
  warehouseId: string
  warehouseCode: string
  warehouseName: string
  portName: string
  cellsByMonth: Record<string, PlanMatrixCellDto>
}

export type PlanMatrixProductDto = {
  productId: string
  productCode: string
  productName: string
  productFamily: string
  specification: string
  packageUnit: string
  boxWeightKg: string
  matrixVersion: string
  nonMonthlyPlanCount: number
  earliestHistoryMonth: string | null
  lockedMonths: Record<string, PlanMatrixLockedMonth>
  months: PlanMatrixMonthColumn[]
  rows: PlanMatrixRowDto[]
}

export type CustomerPlanMatrixResponse = {
  today: string
  currentMonth: string
  permissions: CustomerPlanMatrixPermissions
  customer: {
    id: string
    customerCode: string
    customerName: string
  }
  products: PlanMatrixProductDto[]
  availableWarehouses: MatrixFolioWarehouseCandidate[]
}

export type SaveCustomerPlanMatrixCellInput = {
  warehouseId?: unknown
  month?: unknown
  boxQty?: unknown
  qtyTon?: unknown
}

export type SaveCustomerPlanMatrixInput = {
  expectedVersion?: unknown
  months?: unknown
  cells?: unknown
}

const DEFAULT_MONTH_COUNT = 12
const MAX_MONTH_COLUMNS = 24
const MONTH_KEY_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/

export function parseMonthKey(value: unknown): PlanMatrixMonthColumn | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  const match = MONTH_KEY_PATTERN.exec(trimmed)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  if (year < 2000 || year > 2100) return null
  const startDate = `${match[1]}-${match[2]}-01`
  const endDate = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)
  return { key: trimmed, year, month, startDate, endDate }
}

export function addMonths(year: number, month: number, offset: number): PlanMatrixMonthColumn {
  const date = new Date(Date.UTC(year, month - 1 + offset, 1))
  const nextYear = date.getUTCFullYear()
  const nextMonth = date.getUTCMonth() + 1
  const key = `${nextYear}-${String(nextMonth).padStart(2, '0')}`
  const startDate = `${key}-01`
  const endDate = new Date(Date.UTC(nextYear, nextMonth, 0)).toISOString().slice(0, 10)
  return { key, year: nextYear, month: nextMonth, startDate, endDate }
}

export function buildConsecutiveMonths(startMonthKey: string, count: number): PlanMatrixMonthColumn[] {
  const parsed = parseMonthKey(startMonthKey)
  if (!parsed) return []
  const safeCount = Math.max(1, Math.min(MAX_MONTH_COLUMNS, count))
  const result: PlanMatrixMonthColumn[] = []
  for (let i = 0; i < safeCount; i += 1) {
    result.push(addMonths(parsed.year, parsed.month, i))
  }
  return result
}

export function fullMonthKeyForRange(startDate: string, endDate: string): string | null {
  const monthKey = startDate.slice(0, 7)
  const col = parseMonthKey(monthKey)
  if (!col) return null
  return startDate === col.startDate && endDate === col.endDate ? col.key : null
}

function buildProductMonths(currentMonth: string, activeMonthKeys: string[]): PlanMatrixMonthColumn[] {
  const current = parseMonthKey(currentMonth)
  if (!current) return []
  const futureKeys = activeMonthKeys.filter((key) => key >= currentMonth).sort()
  if (futureKeys.length === 0) {
    return buildConsecutiveMonths(currentMonth, DEFAULT_MONTH_COUNT)
  }
  const furthest = parseMonthKey(futureKeys[futureKeys.length - 1])
  if (!furthest) return buildConsecutiveMonths(currentMonth, DEFAULT_MONTH_COUNT)
  const spanCount = (furthest.year - current.year) * 12 + (furthest.month - current.month) + 1
  const count = Math.max(DEFAULT_MONTH_COUNT, Math.min(MAX_MONTH_COLUMNS, spanCount))
  return buildConsecutiveMonths(currentMonth, count)
}

type PlanVersionEntry = {
  planId: string
  monthKey: string
  totalBoxQty: number
  amplificationPct: string
  amplificationRevision: number
  status: string
  splits: Array<{ warehouseId: string; splitBoxQty: number }>
}

function computeProductMatrixVersion(params: {
  customerId: string
  productId: string
  packageUnit: string
  boxWeightKg: string
  plans: PlanVersionEntry[]
}): string {
  const normalizedWeight = positiveNumeric12Scale3(params.boxWeightKg, '产品每包装重量')
  const normalizedPlans = [...params.plans]
    .sort((a, b) => a.planId.localeCompare(b.planId))
    .map((plan) => ({
      id: plan.planId,
      month: plan.monthKey,
      boxQty: plan.totalBoxQty,
      ampPct: Number(plan.amplificationPct).toFixed(2),
      ampRev: plan.amplificationRevision,
      status: plan.status,
      splits: [...plan.splits]
        .sort((a, b) => a.warehouseId.localeCompare(b.warehouseId))
        .map((s) => [s.warehouseId, s.splitBoxQty]),
    }))

  const canonical = JSON.stringify({
    v: 1,
    customerId: params.customerId,
    productId: params.productId,
    packageUnit: params.packageUnit.trim() || '箱',
    boxWeightKg: normalizedWeight,
    plans: normalizedPlans,
  })
  return createHash('sha256').update(canonical).digest('hex').slice(0, 32)
}

export async function getCustomerPlanMatrix(
  pool: Queryable,
  customerId: string,
  permissions: CustomerPlanMatrixPermissions,
): Promise<CustomerPlanMatrixResponse> {
  const trimmedCustomerId = customerId.trim()
  if (!trimmedCustomerId) badRequest('请选择具体客户后再查看或录入客户计划矩阵')

  const customerResult = await pool.query<{
    id: string
    customer_code: string
    customer_name: string
  }>(
    'select id, customer_code, customer_name from customers where id = $1',
    [trimmedCustomerId],
  )
  const customerRow = customerResult.rows[0]
  if (!customerRow) notFound('客户不存在')

  const today = stokaBusinessDate()
  const currentMonth = today.slice(0, 7)

  const [
    rawProducts,
    rawWarehouses,
    folioCatalog,
    warehouseOrderResult,
    planResult,
  ] = await Promise.all([
    pool.query<{
      id: string
      product_code: string
      product_name: string
      product_family: string
      specification: string
      package_unit: string | null
      box_weight_kg: string
    }>(
      `select distinct p.id, p.product_code, p.product_name, p.product_family,
              p.specification, p.package_unit, p.box_weight_kg
       from product_customer_bindings pcb
       join products p on p.id = pcb.product_id
       where pcb.customer_id = $1
         and p.status = 'active'
         and p.box_weight_kg is not null
       order by p.product_code, p.id`,
      [trimmedCustomerId],
    ),
    pool.query<{
      id: string
      warehouse_code: string
      warehouse_name: string
      port_name: string
      region: string
      warehouse_type: string
      status: string
    }>(
      `select id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status
       from warehouses
       where status = 'active'
       order by warehouse_code, id`,
    ),
    listMatrixFolioWarehouses(pool),
    pool.query<{ product_id: string; warehouse_id: string; sort_order: number }>(
      `select product_id, warehouse_id, sort_order
       from inventory_matrix_warehouse_orders
       order by product_id, sort_order, warehouse_id`,
    ),
    pool.query<{
      plan_id: string
      product_id: string
      plan_start_date: unknown
      plan_end_date: unknown
      total_box_qty: number
      amplification_pct: string
      amplification_revision: number
      status: string
      warehouse_id: string | null
      split_box_qty: number | null
    }>(
      `select p.id as plan_id, p.product_id,
              to_char(p.plan_start_date, 'YYYY-MM-DD') as plan_start_date,
              to_char(p.plan_end_date, 'YYYY-MM-DD') as plan_end_date,
              p.total_box_qty, p.amplification_pct, p.amplification_revision, p.status,
              s.warehouse_id, s.split_box_qty
       from customer_plans p
       left join customer_plan_splits s on s.plan_id = p.id
       where p.customer_id = $1
         and p.status <> 'deleted'
       order by p.plan_start_date, p.created_at, p.id, s.warehouse_id`,
      [trimmedCustomerId],
    ),
  ])

  const enrichedProducts = await enrichProductsWithCoreFolio(
    pool,
    rawProducts.rows as unknown as Array<Record<string, unknown>>,
  ) as Array<{
    id: string
    product_code: string
    product_name: string
    product_family: string
    specification: string
    package_unit?: string | null
    box_weight_kg: string
  }>

  const allEnrichedWarehouses = (await enrichWarehousesWithCoreFolio(
    pool,
    rawWarehouses.rows as unknown as Array<Record<string, unknown>>,
  )) as Array<{
    id: string
    warehouse_code: string
    warehouse_name: string
    port_name: string
    region: string
    warehouse_type: string
    status: string
  }>
  const customerLocationFlags = await Promise.all(
    allEnrichedWarehouses.map((w) => isWarehouseCustomerLocation(pool, w.id)),
  )
  const enrichedWarehouses = allEnrichedWarehouses.filter((_, idx) => !customerLocationFlags[idx])

  const warehouseById = new Map(enrichedWarehouses.map((w) => [w.id, w]))
  const defaultXsyWarehouses = enrichedWarehouses.filter((w) => w.warehouse_type === XSY_PORT_WAREHOUSE_TYPE)
  const fallbackWarehouses = defaultXsyWarehouses.length > 0 ? defaultXsyWarehouses : enrichedWarehouses.slice(0, 6)

  const orderByProduct = new Map<string, string[]>()
  for (const row of warehouseOrderResult.rows) {
    if (!warehouseById.has(row.warehouse_id)) continue
    const list = orderByProduct.get(row.product_id) ?? []
    list.push(row.warehouse_id)
    orderByProduct.set(row.product_id, list)
  }

  // Group plans by product -> warehouse -> monthKey (boxQty sum)
  const boxesByProductWarehouseMonth = new Map<string, Map<string, Map<string, number>>>()
  const activeMonthsByProduct = new Map<string, Set<string>>()
  const earliestHistoryMonthByProduct = new Map<string, string>()
  const nonMonthlyPlansByProduct = new Map<string, Set<string>>()
  const planIdsByProductMonth = new Map<string, Map<string, Set<string>>>()
  const hiddenWarehouseMonthsByProduct = new Map<string, Set<string>>()
  const versionPlansByProduct = new Map<string, Map<string, PlanVersionEntry>>()

  for (const row of planResult.rows) {
    const startDate = dateOnly(row.plan_start_date)
    const endDate = dateOnly(row.plan_end_date)
    const monthKey = fullMonthKeyForRange(startDate, endDate)
    if (!monthKey) {
      if (endDate >= today) {
        const nonMonthly = nonMonthlyPlansByProduct.get(row.product_id) ?? new Set<string>()
        nonMonthly.add(row.plan_id)
        nonMonthlyPlansByProduct.set(row.product_id, nonMonthly)
      }
      continue
    }
    const isHistoricalMonth = monthKey < currentMonth
    if (isHistoricalMonth) {
      const prevEarliest = earliestHistoryMonthByProduct.get(row.product_id)
      if (!prevEarliest || monthKey < prevEarliest) {
        earliestHistoryMonthByProduct.set(row.product_id, monthKey)
      }
    } else {
      const monthSet = activeMonthsByProduct.get(row.product_id) ?? new Set<string>()
      monthSet.add(monthKey)
      activeMonthsByProduct.set(row.product_id, monthSet)

      const byMonthPlanIds = planIdsByProductMonth.get(row.product_id) ?? new Map<string, Set<string>>()
      const monthPlanIds = byMonthPlanIds.get(monthKey) ?? new Set<string>()
      monthPlanIds.add(row.plan_id)
      byMonthPlanIds.set(monthKey, monthPlanIds)
      planIdsByProductMonth.set(row.product_id, byMonthPlanIds)

      const productVersionPlans = versionPlansByProduct.get(row.product_id) ?? new Map<string, PlanVersionEntry>()
      let versionEntry = productVersionPlans.get(row.plan_id)
      if (!versionEntry) {
        versionEntry = {
          planId: row.plan_id,
          monthKey,
          totalBoxQty: Number(row.total_box_qty),
          amplificationPct: String(row.amplification_pct),
          amplificationRevision: Number(row.amplification_revision),
          status: row.status,
          splits: [],
        }
        productVersionPlans.set(row.plan_id, versionEntry)
        versionPlansByProduct.set(row.product_id, productVersionPlans)
      }
      if (row.warehouse_id) {
        const boxQty = Number(row.split_box_qty ?? 0)
        if (Number.isFinite(boxQty) && boxQty > 0) {
          versionEntry.splits.push({ warehouseId: row.warehouse_id, splitBoxQty: boxQty })
        }
      }
    }

    if (!row.warehouse_id) continue
    const boxQty = Number(row.split_box_qty ?? 0)
    if (!Number.isFinite(boxQty) || boxQty <= 0) continue

    if (!warehouseById.has(row.warehouse_id)) {
      if (!isHistoricalMonth) {
        // This month contains a split on an inactive or non-inventory warehouse; lock this month read-only!
        const hiddenMonths = hiddenWarehouseMonthsByProduct.get(row.product_id) ?? new Set<string>()
        hiddenMonths.add(monthKey)
        hiddenWarehouseMonthsByProduct.set(row.product_id, hiddenMonths)
      }
      continue
    }

    const byWarehouse = boxesByProductWarehouseMonth.get(row.product_id) ?? new Map<string, Map<string, number>>()
    const byMonth = byWarehouse.get(row.warehouse_id) ?? new Map<string, number>()
    byMonth.set(monthKey, (byMonth.get(monthKey) ?? 0) + boxQty)
    byWarehouse.set(row.warehouse_id, byMonth)
    boxesByProductWarehouseMonth.set(row.product_id, byWarehouse)
  }

  const products: PlanMatrixProductDto[] = enrichedProducts.map((product) => {
    const productMonths = buildProductMonths(
      currentMonth,
      [...(activeMonthsByProduct.get(product.id) ?? [])],
    )
    const byWarehouse = boxesByProductWarehouseMonth.get(product.id) ?? new Map<string, Map<string, number>>()
    const preferredOrder = orderByProduct.get(product.id) ?? []

    const lockedMonths: Record<string, PlanMatrixLockedMonth> = {}
    const byMonthPlanIds = planIdsByProductMonth.get(product.id)
    if (byMonthPlanIds) {
      for (const [monthKey, ids] of byMonthPlanIds.entries()) {
        if (ids.size > 1) {
          lockedMonths[monthKey] = {
            reason: 'multiple_plans',
            message: `${monthKey} 存在 ${ids.size} 条独立计划，为保护各自共享放大比例与达成率明细，已锁定只读`,
          }
        }
      }
    }
    const hiddenMonths = hiddenWarehouseMonthsByProduct.get(product.id)
    if (hiddenMonths) {
      for (const monthKey of hiddenMonths) {
        if (!lockedMonths[monthKey]) {
          lockedMonths[monthKey] = {
            reason: 'hidden_warehouses',
            message: `${monthKey} 包含已停用或非库存仓的历史分摊，已锁定只读以防覆盖`,
          }
        }
      }
    }

    const orderedWarehouseIds: string[] = []
    const seen = new Set<string>()
    const addWarehouseId = (id: string) => {
      if (seen.has(id) || !warehouseById.has(id)) return
      seen.add(id)
      orderedWarehouseIds.push(id)
    }

    for (const id of preferredOrder) {
      if (byWarehouse.has(id)) addWarehouseId(id)
    }
    for (const id of byWarehouse.keys()) {
      addWarehouseId(id)
    }
    if (orderedWarehouseIds.length === 0) {
      if (preferredOrder.length > 0) {
        preferredOrder.forEach(addWarehouseId)
      } else {
        fallbackWarehouses.forEach((w) => addWarehouseId(w.id))
      }
    }

    const productWeight = { id: product.id, box_weight_kg: product.box_weight_kg }
    const rows: PlanMatrixRowDto[] = orderedWarehouseIds.map((warehouseId) => {
      const warehouse = warehouseById.get(warehouseId)!
      const monthBoxes = byWarehouse.get(warehouseId) ?? new Map<string, number>()
      const cellsByMonth: Record<string, PlanMatrixCellDto> = {}
      for (const [monthKey, boxQty] of monthBoxes.entries()) {
        if (boxQty <= 0) continue
        const resolved = resolveProductQuantity(
          { boxQty },
          productWeight,
          '计划量',
          '计划箱数',
          { allowZero: false },
        )
        cellsByMonth[monthKey] = {
          boxQty: resolved.boxQty,
          qtyTon: resolved.qtyTon,
        }
      }
      return {
        warehouseId: warehouse.id,
        warehouseCode: warehouse.warehouse_code,
        warehouseName: warehouse.warehouse_name,
        portName: warehouse.port_name,
        cellsByMonth,
      }
    })

    const packageUnit = product.package_unit?.trim() || '箱'
    const matrixVersion = computeProductMatrixVersion({
      customerId: trimmedCustomerId,
      productId: product.id,
      packageUnit,
      boxWeightKg: String(product.box_weight_kg),
      plans: [...(versionPlansByProduct.get(product.id)?.values() ?? [])],
    })

    return {
      productId: product.id,
      productCode: product.product_code,
      productName: product.product_name,
      productFamily: product.product_family,
      specification: product.specification,
      packageUnit,
      boxWeightKg: String(product.box_weight_kg),
      matrixVersion,
      nonMonthlyPlanCount: nonMonthlyPlansByProduct.get(product.id)?.size ?? 0,
      earliestHistoryMonth: earliestHistoryMonthByProduct.get(product.id) ?? null,
      lockedMonths,
      months: productMonths,
      rows,
    }
  })

  return {
    today,
    currentMonth,
    permissions,
    customer: {
      id: customerRow.id,
      customerCode: customerRow.customer_code,
      customerName: customerRow.customer_name,
    },
    products,
    availableWarehouses: folioCatalog.warehouses,
  }
}

export async function saveCustomerPlanMatrix(
  client: Queryable,
  userId: string | undefined,
  customerId: string,
  productId: string,
  input: SaveCustomerPlanMatrixInput,
): Promise<{
  customerId: string
  productId: string
  savedMonths: string[]
  createdCount: number
  updatedCount: number
  deletedCount: number
}> {
  const trimmedCustomerId = customerId.trim()
  const trimmedProductId = productId.trim()
  if (!trimmedCustomerId) badRequest('缺少客户 ID')
  if (!trimmedProductId) badRequest('缺少产品 ID')

  if (typeof input.expectedVersion !== 'string' || !input.expectedVersion.trim()) {
    badRequest('缺少矩阵版本号（expectedVersion），请刷新后重试')
  }
  const expectedVersion = input.expectedVersion.trim()

  if (!Array.isArray(input.cells)) {
    badRequest('缺少矩阵单元格列表（cells 必须为数组）')
  }
  const rawCells = input.cells

  await assertProductActive(client, trimmedProductId)
  await assertCustomerProductBinding(client, trimmedCustomerId, trimmedProductId)

  const productResult = await client.query<{
    id: string
    box_weight_kg: string | null
    package_unit: string | null
  }>(
    "select id, box_weight_kg, package_unit from products where id = $1 and status = 'active' for share",
    [trimmedProductId],
  )
  const rawProduct = productResult.rows[0]
  if (!rawProduct) badRequest('产品已停用或不存在')
  const [enrichedProduct] = await enrichProductsWithCoreFolio(
    client,
    [rawProduct as unknown as Record<string, unknown>],
  ) as Array<{ id: string; box_weight_kg: string | null; package_unit?: string | null }>

  if (!enrichedProduct.box_weight_kg) {
    badRequest('当前产品单箱重量未配置，无法保存计划')
  }

  const today = stokaBusinessDate()
  const currentMonth = today.slice(0, 7)
  const currentMonthStart = `${currentMonth}-01`

  const rawMonths = Array.isArray(input.months) ? input.months : []
  if (rawMonths.length === 0) badRequest('请提供要保存的自然月列')
  if (rawMonths.length > MAX_MONTH_COLUMNS) badRequest(`单次最多保存 ${MAX_MONTH_COLUMNS} 个自然月`)

  const monthMap = new Map<string, PlanMatrixMonthColumn>()
  for (const item of rawMonths) {
    const parsed = parseMonthKey(item)
    if (!parsed) badRequest(`月份格式不正确：${String(item)}`)
    if (parsed.key < currentMonth) {
      badRequest(`历史过期月份（${parsed.key}）的计划基线已锁定，不允许修改`)
    }
    monthMap.set(parsed.key, parsed)
  }
  const sortedMonths = [...monthMap.values()].sort((a, b) => a.key.localeCompare(b.key))

  // Lock all active/non-deleted current & future plans for this (customer, product)
  // to verify optimistic concurrency version across ALL months (including originally empty ones)
  // and product packaging.
  const lockedPlansResult = await client.query<{
    id: string
    plan_start_date: unknown
    plan_end_date: unknown
    total_box_qty: number
    amplification_pct: string
    amplification_revision: number
    status: string
  }>(
    `select id,
            to_char(plan_start_date, 'YYYY-MM-DD') as plan_start_date,
            to_char(plan_end_date, 'YYYY-MM-DD') as plan_end_date,
            total_box_qty, amplification_pct, amplification_revision, status
     from customer_plans
     where customer_id = $1
       and product_id = $2
       and status <> 'deleted'
       and plan_end_date >= $3
     order by id asc
     for update`,
    [trimmedCustomerId, trimmedProductId, currentMonthStart],
  )

  const lockedPlanIds = lockedPlansResult.rows.map((p) => p.id)
  const existingSplitsByPlan = new Map<string, Array<{ warehouseId: string; splitBoxQty: number }>>()
  if (lockedPlanIds.length > 0) {
    const placeholders = lockedPlanIds.map((_, idx) => `$${idx + 1}`).join(', ')
    const splitsResult = await client.query<{
      plan_id: string
      warehouse_id: string
      split_box_qty: number
    }>(
      `select plan_id, warehouse_id, split_box_qty
       from customer_plan_splits
       where plan_id in (${placeholders})
       order by plan_id, warehouse_id`,
      lockedPlanIds,
    )
    for (const s of splitsResult.rows) {
      const boxQty = Number(s.split_box_qty)
      if (!Number.isFinite(boxQty) || boxQty <= 0) continue
      const list = existingSplitsByPlan.get(s.plan_id) ?? []
      list.push({ warehouseId: s.warehouse_id, splitBoxQty: boxQty })
      existingSplitsByPlan.set(s.plan_id, list)
    }
  }

  const versionEntries: PlanVersionEntry[] = []
  const existingMonthlyPlansByMonth = new Map<string, Array<{
    id: string
    totalBoxQty: number
    status: string
    splits: Array<{ warehouseId: string; splitBoxQty: number }>
  }>>()

  for (const plan of lockedPlansResult.rows) {
    const startDate = dateOnly(plan.plan_start_date)
    const endDate = dateOnly(plan.plan_end_date)
    const monthKey = fullMonthKeyForRange(startDate, endDate)
    if (!monthKey || monthKey < currentMonth) continue
    const splits = existingSplitsByPlan.get(plan.id) ?? []
    versionEntries.push({
      planId: plan.id,
      monthKey,
      totalBoxQty: Number(plan.total_box_qty),
      amplificationPct: String(plan.amplification_pct),
      amplificationRevision: Number(plan.amplification_revision),
      status: plan.status,
      splits,
    })
    const list = existingMonthlyPlansByMonth.get(monthKey) ?? []
    list.push({
      id: plan.id,
      totalBoxQty: Number(plan.total_box_qty),
      status: plan.status,
      splits,
    })
    existingMonthlyPlansByMonth.set(monthKey, list)
  }

  const currentVersion = computeProductMatrixVersion({
    customerId: trimmedCustomerId,
    productId: trimmedProductId,
    packageUnit: enrichedProduct.package_unit?.trim() || '箱',
    boxWeightKg: String(enrichedProduct.box_weight_kg),
    plans: versionEntries,
  })

  if (currentVersion !== expectedVersion) {
    throw new HttpError(
      409,
      '该产品计划已被其他人更新或包装规格已变更，请刷新后重试；本次未应用任何修改。',
      { code: 'STOKA_PLAN_MATRIX_CONFLICT' },
    )
  }

  // Guard every requested month against ambiguous multi-plan merges or hidden warehouse splits
  const activeWarehousesResult = await client.query<{ id: string }>(
    "select id from warehouses where status = 'active'",
  )
  const activeWarehouseIds = new Set(activeWarehousesResult.rows.map((w) => w.id))
  const customerLocationCache = new Map<string, boolean>()

  for (const monthCol of sortedMonths) {
    const existingPlans = existingMonthlyPlansByMonth.get(monthCol.key) ?? []
    if (existingPlans.length > 1) {
      badRequest(`${monthCol.key} 存在多条独立计划，为保护各自共享放大比例与达成率明细，暂不支持通过矩阵修改`)
    }
    for (const plan of existingPlans) {
      for (const split of plan.splits) {
        if (!activeWarehouseIds.has(split.warehouseId)) {
          badRequest(`${monthCol.key} 包含已停用仓库的历史分摊，已锁定只读以防覆盖`)
        }
        let isCustLoc = customerLocationCache.get(split.warehouseId)
        if (isCustLoc === undefined) {
          isCustLoc = await isWarehouseCustomerLocation(client, split.warehouseId)
          customerLocationCache.set(split.warehouseId, isCustLoc)
        }
        if (isCustLoc) {
          badRequest(`${monthCol.key} 包含非库存仓的历史分摊，已锁定只读以防覆盖`)
        }
      }
    }
  }

  const splitsByMonth = new Map<string, Map<string, number>>()
  const seenWarehouses = new Set<string>()

  for (const rawCell of rawCells) {
    if (!rawCell || typeof rawCell !== 'object' || Array.isArray(rawCell)) {
      badRequest('矩阵单元格格式不正确')
    }
    const cell = rawCell as SaveCustomerPlanMatrixCellInput
    const monthKey = typeof cell.month === 'string' ? cell.month.trim() : ''
    if (!monthMap.has(monthKey)) {
      badRequest(`单元格月份 ${monthKey || '(空)'} 不在本次保存范围内`)
    }
    const warehouseId = typeof cell.warehouseId === 'string' ? cell.warehouseId.trim() : ''
    if (!warehouseId) badRequest('缺少仓库 ID')

    if (!seenWarehouses.has(warehouseId)) {
      await assertWarehouseActive(client, warehouseId)
      if (await isWarehouseCustomerLocation(client, warehouseId)) {
        badRequest('客户地点不能作为计划港口大仓')
      }
      seenWarehouses.add(warehouseId)
    }

    const resolved = resolveProductQuantity(
      { boxQty: cell.boxQty, qtyTon: cell.qtyTon },
      { id: trimmedProductId, box_weight_kg: enrichedProduct.box_weight_kg },
      `${monthKey} 计划量`,
      `${monthKey} 计划箱数`,
      { allowZero: true },
    )
    if (resolved.boxQty === 0) continue

    const monthSplits = splitsByMonth.get(monthKey) ?? new Map<string, number>()
    if (monthSplits.has(warehouseId)) {
      badRequest(`${monthKey} 同一仓库不能重复提交`)
    }
    monthSplits.set(warehouseId, resolved.boxQty)
    splitsByMonth.set(monthKey, monthSplits)
  }

  let createdCount = 0
  let updatedCount = 0
  let deletedCount = 0

  for (const monthCol of sortedMonths) {
    const existingPlans = existingMonthlyPlansByMonth.get(monthCol.key) ?? []
    const monthSplits = splitsByMonth.get(monthCol.key)
    const splits = monthSplits
      ? [...monthSplits.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([warehouseId, splitBoxQty]) => ({ warehouseId, splitBoxQty }))
      : []

    if (splits.length === 0) {
      if (existingPlans.length === 1) {
        await deleteCustomerPlan(client, userId, existingPlans[0].id)
        deletedCount += 1
      }
      continue
    }

    const totalBoxQty = splits.reduce((sum, item) => sum + item.splitBoxQty, 0)
    if (existingPlans.length === 0) {
      await createCustomerPlan(client, userId, {
        customerId: trimmedCustomerId,
        productId: trimmedProductId,
        planStartDate: monthCol.startDate,
        planEndDate: monthCol.endDate,
        totalBoxQty,
        source: 'manual',
        status: 'active',
        splits,
      })
      createdCount += 1
    } else {
      const primary = existingPlans[0]
      const currentSplitsSorted = [...primary.splits].sort((a, b) => a.warehouseId.localeCompare(b.warehouseId))
      const unchanged =
        primary.totalBoxQty === totalBoxQty
        && primary.status === 'active'
        && currentSplitsSorted.length === splits.length
        && splits.every(
          (s, idx) =>
            currentSplitsSorted[idx].warehouseId === s.warehouseId
            && currentSplitsSorted[idx].splitBoxQty === s.splitBoxQty,
        )

      if (!unchanged) {
        await updateCustomerPlan(client, userId, primary.id, {
          customerId: trimmedCustomerId,
          productId: trimmedProductId,
          planStartDate: monthCol.startDate,
          planEndDate: monthCol.endDate,
          totalBoxQty,
          status: 'active',
          splits,
        })
        updatedCount += 1
      }
    }
  }

  return {
    customerId: trimmedCustomerId,
    productId: trimmedProductId,
    savedMonths: sortedMonths.map((m) => m.key),
    createdCount,
    updatedCount,
    deletedCount,
  }
}
