import { createHash } from 'node:crypto'
import { endOfIsoWeekNumber, getIsoWeek, parseDateOnly, stokaBusinessDate } from '../../shared/dates.js'
import { badRequest, forbidden, HttpError } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import { toFixedTon } from '../../shared/numbers.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { captureFolioBusinessSnapshot } from '../masterData/folioBusinessSnapshotService.js'
import {
  ALL_WAREHOUSE_GROUPS_SCOPE,
  enrichProductsWithCoreFolio,
  enrichWarehousesWithCoreFolio,
  isFolioRecordArchived,
  isWarehouseCustomerLocation,
  listMatrixFolioWarehouses,
  XSY_PORT_WAREHOUSE_TYPE,
  XSY_WAREHOUSE_GROUP_FALLBACK,
  type MatrixFolioWarehouseCandidate,
  type MatrixWarehouseGroup,
} from '../masterData/coreFolioCatalog.js'
import { assertProductActive, assertWarehouseActive } from '../masterData/masterDataService.js'
import { getPlanningProductScope, sortAndFilterPlanningProducts } from '../masterData/planningProductsService.js'
import { nonNegativeNumeric12Scale3 } from '../shared/inputValidation.js'
import { assertProductWeightConfigured } from '../shared/productPackaging.js'
import { lockInventoryBucket, upsertInventory } from './inventoryService.js'
import { activeInventoriesSql, activeShipmentSnapshotsSql } from './inventorySourceSql.js'
import { currentSnapshotId, lockWeeklySnapshot } from '../shipment/shipmentWeeklyScheduleService.js'
import { readShipmentSheetSources, shipmentDateText, type ShipmentSheetSource } from '../shipment/shipmentSnapshotDates.js'

export type MatrixPermissions = {
  canReadInventory: boolean
  canWriteInventory: boolean
  canReadShipments: boolean
  canWriteShipments: boolean
}

export type MatrixWeekColumn = {
  year: number
  week: number
  key: string
  availableDate: string
}

export type MatrixRowDto = {
  warehouseId: string
  warehouseCode: string
  warehouseName: string
  portName: string
  sortOrder: number
  onHandQtyTon?: string | null
  transitByWeek?: Record<string, string>
  delayByWeek?: Record<string, { lineId: string; delayDays: number; availableDate: string }>
}

export type MatrixProductDto = {
  productId: string
  productCode: string
  productName: string
  productFamily: string
  specification: string
  hasSavedOrder: boolean
  warehouseGroupId: string
  warehouseGroupName: string
  inventoryDate?: string | null
  transitDate?: string | null
  weeks?: MatrixWeekColumn[]
  rows: MatrixRowDto[]
}

export type InventoryMatrixResponse = {
  permissions: MatrixPermissions
  today: string
  snapshot: {
    id: string
    snapshotDate: string
    confirmedAt: string | null
    updatedByName: string | null
  } | null
  products: MatrixProductDto[]
  availableWarehouses: MatrixFolioWarehouseCandidate[]
  warehouseGroups: MatrixWarehouseGroup[]
  xsyGroupId: string | null
}

export type SaveMatrixInput = {
  expectedSnapshotId?: string | null
  warehouseGroupId?: unknown
  warehouseIds?: unknown
  inventoryDate?: unknown
  inventoryByWarehouse?: unknown
  transitDate?: unknown
  weeks?: unknown
  transitCells?: unknown
}

const DEFAULT_WEEK_COUNT = 12
const MAX_WEEK_COLUMNS = 53
const MAX_WAREHOUSE_ROWS = 100

export function weekColumnKey(year: number, week: number): string {
  return `${year}-W${String(week).padStart(2, '0')}`
}

export function isoWeeksInYear(year: number): number {
  return getIsoWeek(`${year}-12-28`).isoWeek
}

export function isoSundayForWeek(year: number, week: number): string | null {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return null
  if (!Number.isInteger(week) || week < 1 || week > 53) return null
  const sunday = endOfIsoWeekNumber(year, week)
  const actual = getIsoWeek(sunday)
  return actual.isoYear === year && actual.isoWeek === week ? sunday : null
}

export function nextIsoWeek(year: number, week: number): { year: number; week: number } {
  const maxWeek = isoWeeksInYear(year)
  if (week < maxWeek) return { year, week: week + 1 }
  return { year: year + 1, week: 1 }
}

export function buildConsecutiveWeeks(startYear: number, startWeek: number, count: number): MatrixWeekColumn[] {
  const result: MatrixWeekColumn[] = []
  let year = startYear
  let week = startWeek
  for (let i = 0; i < count; i += 1) {
    const availableDate = isoSundayForWeek(year, week)
    if (!availableDate) break
    result.push({ year, week, key: weekColumnKey(year, week), availableDate })
    const next = nextIsoWeek(year, week)
    year = next.year
    week = next.week
  }
  return result
}

function compareIsoWeek(a: { year: number; week: number }, b: { year: number; week: number }): number {
  return a.year - b.year || a.week - b.week
}

function spanWeeksForLines(
  lines: Array<{ schedule_year: number; schedule_week: number }>,
  today: string,
): MatrixWeekColumn[] {
  const currentIso = getIsoWeek(today)
  const currentWeek = { year: currentIso.isoYear, week: currentIso.isoWeek }
  const futureWeeks = lines
    .map((line) => ({ year: Number(line.schedule_year), week: Number(line.schedule_week) }))
    .filter((w) => compareIsoWeek(w, currentWeek) >= 0)
    .sort(compareIsoWeek)

  if (futureWeeks.length === 0) {
    return buildConsecutiveWeeks(currentWeek.year, currentWeek.week, DEFAULT_WEEK_COUNT)
  }
  const last = futureWeeks[futureWeeks.length - 1]
  const result: MatrixWeekColumn[] = []
  let cursor = { ...currentWeek }
  while (compareIsoWeek(cursor, last) <= 0 && result.length < MAX_WEEK_COLUMNS) {
    const availableDate = isoSundayForWeek(cursor.year, cursor.week)
    if (availableDate) {
      result.push({ year: cursor.year, week: cursor.week, key: weekColumnKey(cursor.year, cursor.week), availableDate })
    }
    cursor = nextIsoWeek(cursor.year, cursor.week)
  }
  while (result.length < DEFAULT_WEEK_COUNT && result.length < MAX_WEEK_COLUMNS) {
    const availableDate = isoSundayForWeek(cursor.year, cursor.week)
    if (!availableDate) break
    result.push({ year: cursor.year, week: cursor.week, key: weekColumnKey(cursor.year, cursor.week), availableDate })
    cursor = nextIsoWeek(cursor.year, cursor.week)
  }
  return result
}

function isoTimestamp(value: unknown): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString()
  const text = String(value)
  const parsed = new Date(text)
  return Number.isNaN(parsed.getTime()) ? text : parsed.toISOString()
}

function parseOptionalDateOnly(value: unknown, label: string, today: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    badRequest(`${label}必须是有效的 YYYY-MM-DD 日期`)
  }
  const normalized = parseDateOnly(value.trim())
  if (!normalized) badRequest(`${label}格式不正确`)
  if (normalized > today) badRequest(`${label}不能晚于当前业务日期（${today}）`)
  return normalized
}

export async function getInventoryMatrix(
  pool: Queryable,
  permissions: MatrixPermissions,
): Promise<InventoryMatrixResponse> {
  const today = stokaBusinessDate()
  const [
    rawProducts,
    planningScope,
    rawWarehouses,
    folioCatalog,
    snapshotResult,
    orderResult,
    inventoryResult,
    lineResult,
  ] = await Promise.all([
    pool.query<{
      id: string
      product_code: string
      product_name: string
      product_family: string
      specification: string
      warehouse_group_id: string | null
    }>(
      `select id, product_code, product_name, product_family, specification, warehouse_group_id
       from products
       where status = 'active' and box_weight_kg is not null
       order by product_code, id`,
    ),
    getPlanningProductScope(pool),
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
    pool.query<{
      id: string
      snapshot_date: unknown
      sheet_sources: unknown
      confirmed_at: unknown
      updated_by_name: string | null
    }>(
      `select s.id,
              to_char(s.snapshot_date, 'YYYY-MM-DD') as snapshot_date,
              s.sheet_sources,
              s.confirmed_at,
              u.display_name as updated_by_name
       from ${activeShipmentSnapshotsSql()} s
       left join users u on u.id = s.confirmed_by
       limit 1`,
    ),
    pool.query<{ product_id: string; warehouse_id: string; sort_order: number }>(
      `select product_id, warehouse_id, sort_order
       from inventory_matrix_warehouse_orders
       order by product_id, sort_order, warehouse_id`,
    ),
    permissions.canReadInventory
      ? pool.query<{
          warehouse_id: string
          product_id: string
          on_hand_qty_ton: string
          balance_date: unknown
        }>(
          `select warehouse_id, product_id, on_hand_qty_ton,
                  to_char(balance_date, 'YYYY-MM-DD') as balance_date
           from ${activeInventoriesSql(false)} i
           order by product_id, warehouse_id`,
        )
      : Promise.resolve({ rows: [] as Array<{ warehouse_id: string; product_id: string; on_hand_qty_ton: string; balance_date: unknown }> }),
    permissions.canReadShipments
      ? pool.query<{
          id: string
          product_id: string
          target_warehouse_id: string
          quantity_ton: string
          schedule_year: number
          schedule_week: number
          available_date: unknown
          delay_days: number
          row_number: number
        }>(
          `select l.id, l.product_id, l.target_warehouse_id, l.quantity_ton,
                  l.schedule_year, l.schedule_week,
                  (l.available_date + l.delay_days) as available_date,
                  l.delay_days, l.row_number
           from shipment_schedule_lines l
           join ${activeShipmentSnapshotsSql()} s on s.id = l.snapshot_id
           order by l.product_id, l.row_number, l.schedule_year, l.schedule_week, l.id`,
        )
      : Promise.resolve({
          rows: [] as Array<{
            id: string
            product_id: string
            target_warehouse_id: string
            quantity_ton: string
            schedule_year: number
            schedule_week: number
            available_date: unknown
            delay_days: number
            row_number: number
          }>,
        }),
  ])

  const { warehouses: availableWarehouses, groups: warehouseGroups, xsyGroupId } = folioCatalog
  const groupNameById = new Map(warehouseGroups.map((g) => [g.id, g.name]))
  const allowedWarehouseIds = new Set(
    availableWarehouses.map((w) => w.warehouseId).filter((id): id is string => Boolean(id)),
  )
  const enrichedProducts = await enrichProductsWithCoreFolio(pool, rawProducts.rows as unknown as Record<string, unknown>[]) as unknown as typeof rawProducts.rows
  const products = sortAndFilterPlanningProducts(enrichedProducts, planningScope)
  const warehouses = await enrichWarehousesWithCoreFolio(pool, rawWarehouses.rows as unknown as Record<string, unknown>[]) as unknown as typeof rawWarehouses.rows
  const currentIso = getIsoWeek(today)
  const currentWeek = { year: currentIso.isoYear, week: currentIso.isoWeek }
  const xsyWarehouses = warehouses.filter((w) => w.warehouse_type === XSY_PORT_WAREHOUSE_TYPE && allowedWarehouseIds.has(w.id))
  const warehouseById = new Map(warehouses.map((w) => [w.id, w]))

  const snapshotRow = snapshotResult.rows[0] ?? null
  const sheetSources = snapshotRow ? readShipmentSheetSources(snapshotRow.sheet_sources) : []
  const sourceByProduct = new Map(sheetSources.map((s) => [s.productId, s]))

  const ordersByProduct = new Map<string, string[]>()
  for (const row of orderResult.rows) {
    const wh = warehouseById.get(row.warehouse_id)
    if (!wh || !allowedWarehouseIds.has(wh.id)) continue
    const list = ordersByProduct.get(row.product_id) ?? []
    list.push(row.warehouse_id)
    ordersByProduct.set(row.product_id, list)
  }

  const invByProductWarehouse = new Map<string, { onHandQtyTon: string; balanceDate: string | null }>()
  const invWarehousesByProduct = new Map<string, Set<string>>()
  const invDateByProduct = new Map<string, string>()
  for (const row of inventoryResult.rows) {
    const balanceDate = shipmentDateText(row.balance_date)
    invByProductWarehouse.set(`${row.product_id}::${row.warehouse_id}`, {
      onHandQtyTon: toFixedTon(Number(row.on_hand_qty_ton)),
      balanceDate,
    })
    const set = invWarehousesByProduct.get(row.product_id) ?? new Set<string>()
    set.add(row.warehouse_id)
    invWarehousesByProduct.set(row.product_id, set)
    if (balanceDate) {
      const current = invDateByProduct.get(row.product_id)
      if (!current || balanceDate > current) invDateByProduct.set(row.product_id, balanceDate)
    }
  }

  const linesByProduct = new Map<string, typeof lineResult.rows>()
  const firstRowNumberByProductWarehouse = new Map<string, number>()
  for (const line of lineResult.rows) {
    const list = linesByProduct.get(line.product_id) ?? []
    list.push(line)
    linesByProduct.set(line.product_id, list)
    const key = `${line.product_id}::${line.target_warehouse_id}`
    const prev = firstRowNumberByProductWarehouse.get(key)
    if (prev === undefined || line.row_number < prev) {
      firstRowNumberByProductWarehouse.set(key, line.row_number)
    }
  }

  const productDtos: MatrixProductDto[] = products.map((product) => {
    const source = sourceByProduct.get(product.id)
    const savedOrder = ordersByProduct.get(product.id)
    const productLines = linesByProduct.get(product.id) ?? []
    const invWhSet = invWarehousesByProduct.get(product.id) ?? new Set<string>()
    const transitWhSet = new Set(productLines.map((l) => l.target_warehouse_id))

    let orderedWarehouseIds: string[]
    if (savedOrder && savedOrder.length > 0) {
      // Saved per-product order is authoritative so removed warehouses stay removed for this product.
      orderedWarehouseIds = [...savedOrder]
    } else if (invWhSet.size > 0 || transitWhSet.size > 0) {
      orderedWarehouseIds = [...new Set([...invWhSet, ...transitWhSet])]
        .filter((id) => allowedWarehouseIds.has(id))
        .sort((a, b) => {
          const rowA = firstRowNumberByProductWarehouse.get(`${product.id}::${a}`)
          const rowB = firstRowNumberByProductWarehouse.get(`${product.id}::${b}`)
          if (rowA !== undefined && rowB !== undefined && rowA !== rowB) return rowA - rowB
          if (rowA !== undefined && rowB === undefined) return -1
          if (rowA === undefined && rowB !== undefined) return 1
          return (warehouseById.get(a)?.warehouse_code ?? a).localeCompare(warehouseById.get(b)?.warehouse_code ?? b)
        })
    } else if (product.warehouse_group_id && product.warehouse_group_id !== ALL_WAREHOUSE_GROUPS_SCOPE) {
      orderedWarehouseIds = availableWarehouses
        .filter((w) => w.warehouseId && (w.groupId === product.warehouse_group_id || (product.warehouse_group_id === xsyGroupId && w.isXsy)))
        .map((w) => w.warehouseId!)
    } else {
      orderedWarehouseIds = xsyWarehouses.map((w) => w.id)
    }

    const allRowsAreXsy = orderedWarehouseIds.length > 0
      && orderedWarehouseIds.every((id) => warehouseById.get(id)?.warehouse_type === XSY_PORT_WAREHOUSE_TYPE)
    const explicitGroupId = product.warehouse_group_id?.trim() || null
    const resolvedWarehouseGroupId = explicitGroupId
      ?? (allRowsAreXsy ? (xsyGroupId ?? XSY_WAREHOUSE_GROUP_FALLBACK) : ALL_WAREHOUSE_GROUPS_SCOPE)
    const resolvedWarehouseGroupName = resolvedWarehouseGroupId === ALL_WAREHOUSE_GROUPS_SCOPE
      ? '全部非客户仓库'
      : (groupNameById.get(resolvedWarehouseGroupId) ?? (resolvedWarehouseGroupId === XSY_WAREHOUSE_GROUP_FALLBACK ? '星双耀集团' : '全部非客户仓库'))

    const transitDate = source?.transitDate ?? null
    const inventoryDate = source?.inventoryDate ?? invDateByProduct.get(product.id) ?? null
    const weeks = permissions.canReadShipments
      ? spanWeeksForLines(productLines, today)
      : undefined

    const rows: MatrixRowDto[] = orderedWarehouseIds.map((warehouseId, index) => {
      const wh = warehouseById.get(warehouseId)!
      const row: MatrixRowDto = {
        warehouseId,
        warehouseCode: wh.warehouse_code,
        warehouseName: wh.warehouse_name,
        portName: wh.port_name,
        sortOrder: index,
      }
      if (permissions.canReadInventory) {
        const inv = invByProductWarehouse.get(`${product.id}::${warehouseId}`)
        row.onHandQtyTon = inv ? inv.onHandQtyTon : null
      }
      if (permissions.canReadShipments) {
        const transitByWeek: Record<string, string> = {}
        const delayByWeek: Record<string, { lineId: string; delayDays: number; availableDate: string }> = {}
        for (const line of productLines) {
          if (line.target_warehouse_id !== warehouseId) continue
          const lineWeek = { year: Number(line.schedule_year), week: Number(line.schedule_week) }
          if (compareIsoWeek(lineWeek, currentWeek) < 0) continue
          const key = weekColumnKey(lineWeek.year, lineWeek.week)
          transitByWeek[key] = toFixedTon(Number(line.quantity_ton))
          delayByWeek[key] = {
            lineId: line.id,
            delayDays: Number(line.delay_days ?? 0),
            availableDate: shipmentDateText(line.available_date) ?? '',
          }
        }
        row.transitByWeek = transitByWeek
        row.delayByWeek = delayByWeek
      }
      return row
    })

    return {
      productId: product.id,
      productCode: product.product_code,
      productName: product.product_name,
      productFamily: product.product_family,
      specification: product.specification,
      hasSavedOrder: Boolean(savedOrder && savedOrder.length > 0),
      warehouseGroupId: resolvedWarehouseGroupId,
      warehouseGroupName: resolvedWarehouseGroupName,
      ...(permissions.canReadInventory ? { inventoryDate } : {}),
      ...(permissions.canReadShipments ? { transitDate, weeks } : {}),
      rows,
    }
  })

  return {
    permissions,
    today,
    snapshot: snapshotRow
      ? {
          id: snapshotRow.id,
          snapshotDate: shipmentDateText(snapshotRow.snapshot_date) ?? today,
          confirmedAt: isoTimestamp(snapshotRow.confirmed_at),
          updatedByName: snapshotRow.updated_by_name ?? null,
        }
      : null,
    products: productDtos,
    availableWarehouses,
    warehouseGroups,
    xsyGroupId,
  }
}

export async function saveProductInventoryMatrix(
  client: Queryable,
  actorId: string | undefined,
  productId: string,
  permissions: MatrixPermissions,
  input: SaveMatrixInput,
) {
  const today = stokaBusinessDate()
  const hasInventoryPayload = input.inventoryByWarehouse !== undefined || input.inventoryDate !== undefined
  const hasTransitPayload = input.transitCells !== undefined || input.transitDate !== undefined || input.weeks !== undefined

  if (hasInventoryPayload && !permissions.canWriteInventory) {
    forbidden('当前账号没有库存编辑权限')
  }
  if (hasTransitPayload && !permissions.canWriteShipments) {
    forbidden('当前账号没有在途船期编辑权限')
  }
  if (!permissions.canWriteInventory && !permissions.canWriteShipments) {
    forbidden('当前账号没有库存或船期编辑权限')
  }

  if (!Array.isArray(input.warehouseIds)) {
    badRequest('请提供有效的仓库行列表')
  }
  const warehouseIds = input.warehouseIds.map((id) => (typeof id === 'string' ? id.trim() : '')).filter(Boolean)
  if (warehouseIds.length !== input.warehouseIds.length || new Set(warehouseIds).size !== warehouseIds.length) {
    badRequest('仓库列表中存在空项或重复仓库')
  }
  if (warehouseIds.length === 0) {
    badRequest('请至少保留一个仓库')
  }
  if (warehouseIds.length > MAX_WAREHOUSE_ROWS) {
    badRequest(`单个产品的仓库数量不能超过 ${MAX_WAREHOUSE_ROWS} 个`)
  }

  const inventoryDate = hasInventoryPayload ? parseOptionalDateOnly(input.inventoryDate, '库存日期', today) : null
  const transitDate = hasTransitPayload ? parseOptionalDateOnly(input.transitDate, '船期更新日期', today) : null

  const inventoryValues = new Map<string, string>()
  if (hasInventoryPayload) {
    if (!input.inventoryByWarehouse || typeof input.inventoryByWarehouse !== 'object' || Array.isArray(input.inventoryByWarehouse)) {
      badRequest('库存明细格式不正确')
    }
    const record = input.inventoryByWarehouse as Record<string, unknown>
    for (const warehouseId of warehouseIds) {
      const raw = record[warehouseId]
      if (raw === undefined || raw === null || String(raw).trim() === '') {
        badRequest('矩阵中每个仓库的当前库存不能为空，无库存请填写 0')
      }
      inventoryValues.set(warehouseId, nonNegativeNumeric12Scale3(raw, '当前库存（吨）'))
    }
  }

  type NormalizedTransitCell = {
    warehouseId: string
    year: number
    week: number
    availableDate: string
    quantityTon: string
  }
  const normalizedTransitCells: NormalizedTransitCell[] = []
  let firstWeekYear: number | null = null
  if (hasTransitPayload) {
    if (input.weeks !== undefined) {
      if (!Array.isArray(input.weeks) || input.weeks.length > MAX_WEEK_COLUMNS) {
        badRequest('在途周数列格式不正确')
      }
      let prev: { year: number; week: number } | null = null
      for (const item of input.weeks) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) badRequest('在途周数列格式不正确')
        const year = Number((item as Record<string, unknown>).year)
        const week = Number((item as Record<string, unknown>).week)
        if (!isoSundayForWeek(year, week)) badRequest(`年度 ${year} 不存在第 ${week} 周`)
        if (prev) {
          const expected = nextIsoWeek(prev.year, prev.week)
          if (expected.year !== year || expected.week !== week) {
            badRequest('在途周数列必须从左到右连续递增（跨年时最后一周后接次年第 1 周）')
          }
        } else {
          firstWeekYear = year
        }
        prev = { year, week }
      }
    }
    if (!Array.isArray(input.transitCells)) {
      badRequest('在途船期明细格式不正确')
    }
    const warehouseSet = new Set(warehouseIds)
    const seenCell = new Set<string>()
    for (const rawCell of input.transitCells) {
      if (!rawCell || typeof rawCell !== 'object' || Array.isArray(rawCell)) {
        badRequest('在途船期单元格格式不正确')
      }
      const cell = rawCell as Record<string, unknown>
      const warehouseId = typeof cell.warehouseId === 'string' ? cell.warehouseId.trim() : ''
      if (!warehouseSet.has(warehouseId)) {
        badRequest('在途船期包含未在当前矩阵中的仓库')
      }
      const year = Number(cell.year)
      const week = Number(cell.week)
      const availableDate = isoSundayForWeek(year, week)
      if (!availableDate) {
        badRequest(`年度 ${year} 不存在第 ${week} 周`)
      }
      const rawQty = cell.quantityTon
      if (rawQty === undefined || rawQty === null || String(rawQty).trim() === '') continue
      const qty = nonNegativeNumeric12Scale3(rawQty, '到港吨数')
      if (Number(qty) === 0) continue
      const key = `${warehouseId}::${year}::${week}`
      if (seenCell.has(key)) {
        badRequest('同一仓库和周数不能重复填写到港量')
      }
      seenCell.add(key)
      const currentIso = getIsoWeek(today)
      const currentWeek = { year: currentIso.isoYear, week: currentIso.isoWeek }
      if (compareIsoWeek({ year, week }, currentWeek) < 0) {
        badRequest(`第 ${year} 年第 ${week} 周已过去，请仅录入本周及未来周的在途船期`)
      }
      if (transitDate && availableDate < transitDate) {
        badRequest(`第 ${year} 年第 ${week} 周的可入仓日期（${availableDate}）早于船期更新日期（${transitDate}），请清空过往周或调整船期更新日期`)
      }
      normalizedTransitCells.push({ warehouseId, year, week, availableDate, quantityTon: qty })
    }
  }

  // Acquire locks in canonical order matching existing inventory/shipment writers
  const existingInvResult = await client.query<{ warehouse_id: string; product_id: string }>(
    'select warehouse_id, product_id from inventories order by warehouse_id, product_id',
  )
  const activeWhResult = await client.query<{ id: string }>(
    "select id from warehouses where status = 'active' order by id",
  )
  const bucketKeys = new Set(existingInvResult.rows.map((r) => `${r.warehouse_id}|${r.product_id}`))
  for (const wh of activeWhResult.rows) bucketKeys.add(`${wh.id}|${productId}`)
  for (const whId of warehouseIds) bucketKeys.add(`${whId}|${productId}`)
  for (const key of [...bucketKeys].sort()) {
    const [whId, prodId] = key.split('|')
    await lockInventoryBucket(client, whId, prodId)
  }
  await lockWeeklySnapshot(client)

  // Lock & validate product
  const productRowResult = await client.query<{
    id: string
    product_name: string
    box_weight_kg: unknown
    status: string
  }>(
    "select id, product_name, box_weight_kg, status from products where id = $1 and status = 'active' for update",
    [productId],
  )
  const productRow = productRowResult.rows[0]
  if (!productRow) badRequest('产品不存在或已停用')
  assertProductWeightConfigured(productRow)
  await assertProductActive(client, productId)

  // Lock & validate every submitted warehouse is an active non-customer inventory warehouse
  const warehouseNameById = new Map<string, string>()
  for (const warehouseId of [...warehouseIds].sort()) {
    const whRes = await client.query<{ id: string; warehouse_name: string; warehouse_type: string; status: string }>(
      "select id, warehouse_name, warehouse_type, status from warehouses where id = $1 and status = 'active' for update",
      [warehouseId],
    )
    const wh = whRes.rows[0]
    if (!wh) badRequest('所选仓库不存在或已停用')
    if (await isWarehouseCustomerLocation(client, warehouseId)) {
      badRequest(`「${wh.warehouse_name}」是客户收货地点，不能加入库存与船期矩阵`)
    }
    if (await isFolioRecordArchived(client, warehouseId, 'warehouses')) {
      badRequest(`「${wh.warehouse_name}」已在 Folio 归档，不能保存`)
    }
    await assertWarehouseActive(client, warehouseId)
    warehouseNameById.set(wh.id, wh.warehouse_name)
  }

  // Persist optional product warehouse group association
  if (input.warehouseGroupId !== undefined) {
    const normalizedGroupId = typeof input.warehouseGroupId === 'string' && input.warehouseGroupId.trim()
      ? input.warehouseGroupId.trim()
      : null
    await client.query(
      'update products set warehouse_group_id = $2, updated_at = now() where id = $1',
      [productId, normalizedGroupId],
    )
  }

  // Optimistic concurrency check on current snapshot
  const currentSnap = await currentSnapshotId(client, true)
  const currentId = currentSnap?.id ?? null
  if (input.expectedSnapshotId !== undefined && input.expectedSnapshotId !== currentId) {
    throw new HttpError(409, '库存与船期已被其他人更新，请刷新后再保存')
  }

  // Persist per-product warehouse order
  await client.query('delete from inventory_matrix_warehouse_orders where product_id = $1', [productId])
  for (let index = 0; index < warehouseIds.length; index += 1) {
    await client.query(
      `insert into inventory_matrix_warehouse_orders (product_id, warehouse_id, sort_order, updated_by, updated_at)
       values ($1, $2, $3, $4, now())`,
      [productId, warehouseIds[index], index, actorId ?? null],
    )
  }

  // If neither inventory nor transit payload was submitted (order-only update), stop here cleanly.
  if (!hasInventoryPayload && !hasTransitPayload) {
    await logOperation(client, {
      userId: actorId,
      actionType: 'inventory_matrix_order',
      objectType: 'inventory',
      objectId: productId,
      newValue: { productId, productName: productRow.product_name, warehouseIds },
    })
    return { snapshotId: currentId, productId, warehouseCount: warehouseIds.length }
  }

  // Read existing sheet_sources and lines from current snapshot so other products are 100% preserved
  const existingSources = currentSnap ? readShipmentSheetSources(currentSnap.sheet_sources) : []
  const existingProductSource = existingSources.find((s) => s.productId === productId) ?? null
  const otherSources = existingSources.filter((s) => s.productId !== productId)

  const existingLinesResult = currentId
    ? await client.query<{
        product_id: string
        target_warehouse_id: string
        quantity_ton: string
        schedule_year: number
        schedule_week: number
        available_date: unknown
        delay_days: number
        sheet_name: string
        row_number: number
        column_name: string
      }>(
        `select product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week,
                to_char(available_date, 'YYYY-MM-DD') as available_date,
                delay_days, sheet_name, row_number, column_name
         from shipment_schedule_lines
         where snapshot_id = $1
         order by product_id, row_number, schedule_year, schedule_week, id`,
        [currentId],
      )
    : { rows: [] }

  const existingDelayByKey = new Map<string, number>()
  const otherProductLines = []
  const existingTargetProductLines = []
  for (const line of existingLinesResult.rows) {
    if (line.product_id === productId) {
      existingTargetProductLines.push(line)
      existingDelayByKey.set(
        `${line.target_warehouse_id}::${line.schedule_year}::${line.schedule_week}`,
        Number(line.delay_days ?? 0),
      )
    } else {
      otherProductLines.push(line)
    }
  }

  const resolvedInventoryDate = inventoryDate ?? existingProductSource?.inventoryDate ?? null
  const resolvedTransitDate = transitDate ?? existingProductSource?.transitDate ?? resolvedInventoryDate ?? today
  const resolvedScheduleYear = firstWeekYear
    ?? (normalizedTransitCells[0]?.year)
    ?? existingProductSource?.scheduleYear
    ?? Number(resolvedTransitDate.slice(0, 4))

  const nextProductSource: ShipmentSheetSource = {
    sheetName: productRow.product_name,
    productId: productRow.id,
    inventoryDate: resolvedInventoryDate,
    transitDate: resolvedTransitDate,
    scheduleYear: resolvedScheduleYear,
  }
  const nextSheetSources = [...otherSources, nextProductSource]
    .sort((a, b) => a.productId.localeCompare(b.productId, 'en'))
  const snapshotDate = nextSheetSources.map((s) => s.transitDate).sort()[0] ?? resolvedTransitDate
  const snapshotYear = Math.min(...nextSheetSources.map((s) => s.scheduleYear))

  // Rotate current snapshot
  if (currentId) {
    await client.query('update shipment_schedule_snapshots set is_current = false where id = $1', [currentId])
  }
  const newSnapshotId = createId('SHIPSNAP')
  const canonicalDigest = createHash('sha256')
    .update(JSON.stringify({
      productId,
      warehouseIds,
      inventoryDate: resolvedInventoryDate,
      transitDate: resolvedTransitDate,
      inventory: [...inventoryValues.entries()],
      transit: normalizedTransitCells,
    }))
    .digest('hex')

  await client.query(
    `insert into shipment_schedule_snapshots
      (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by, sheet_sources, source_document)
     values ($1, $2, $3, 'web_matrix', '网页矩阵录入', '{}'::jsonb, $4, true, $5, $6::jsonb, $7::jsonb)`,
    [
      newSnapshotId,
      snapshotDate,
      snapshotYear,
      canonicalDigest,
      actorId ?? null,
      JSON.stringify(nextSheetSources),
      JSON.stringify({
        kind: 'web_matrix',
        updatedProductId: productId,
        updatedProductName: productRow.product_name,
        updatedAt: new Date().toISOString(),
      }),
    ],
  )

  // Carry over all OTHER products' transit lines untouched (including delay_days)
  for (const line of otherProductLines) {
    const lineId = createId('SHIPLINE')
    await client.query(
      `insert into shipment_schedule_lines
        (id, snapshot_id, product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week, available_date, delay_days, sheet_name, row_number, column_name)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        lineId,
        newSnapshotId,
        line.product_id,
        line.target_warehouse_id,
        line.quantity_ton,
        line.schedule_year,
        line.schedule_week,
        shipmentDateText(line.available_date),
        line.delay_days,
        line.sheet_name,
        line.row_number,
        line.column_name,
      ],
    )
    await captureFolioBusinessSnapshot(client, {
      sourceTable: 'shipment_schedule_lines',
      sourceRecordId: lineId,
      actorId,
      productId: line.product_id,
      warehouseId: line.target_warehouse_id,
    })
  }

  // Write target product's transit lines
  const rowIndexByWarehouse = new Map(warehouseIds.map((id, idx) => [id, idx + 3]))
  let transitTotalMillis = 0
  let transitRowCount = 0
  if (hasTransitPayload) {
    for (const cell of normalizedTransitCells) {
      const lineId = createId('SHIPLINE')
      const preservedDelay = existingDelayByKey.get(`${cell.warehouseId}::${cell.year}::${cell.week}`) ?? 0
      await client.query(
        `insert into shipment_schedule_lines
          (id, snapshot_id, product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week, available_date, delay_days, sheet_name, row_number, column_name)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          lineId,
          newSnapshotId,
          productId,
          cell.warehouseId,
          cell.quantityTon,
          cell.year,
          cell.week,
          cell.availableDate,
          preservedDelay,
          productRow.product_name,
          rowIndexByWarehouse.get(cell.warehouseId) ?? 3,
          `W${cell.week}`,
        ],
      )
      await captureFolioBusinessSnapshot(client, {
        sourceTable: 'shipment_schedule_lines',
        sourceRecordId: lineId,
        actorId,
        productId,
        warehouseId: cell.warehouseId,
      })
      transitTotalMillis += Math.round(Number(cell.quantityTon) * 1000)
      transitRowCount += 1
    }
  } else {
    for (const line of existingTargetProductLines) {
      const lineId = createId('SHIPLINE')
      await client.query(
        `insert into shipment_schedule_lines
          (id, snapshot_id, product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week, available_date, delay_days, sheet_name, row_number, column_name)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          lineId,
          newSnapshotId,
          line.product_id,
          line.target_warehouse_id,
          line.quantity_ton,
          line.schedule_year,
          line.schedule_week,
          shipmentDateText(line.available_date),
          line.delay_days,
          line.sheet_name,
          rowIndexByWarehouse.get(line.target_warehouse_id) ?? line.row_number,
          line.column_name,
        ],
      )
      await captureFolioBusinessSnapshot(client, {
        sourceTable: 'shipment_schedule_lines',
        sourceRecordId: lineId,
        actorId,
        productId: line.product_id,
        warehouseId: line.target_warehouse_id,
      })
      transitTotalMillis += Math.round(Number(line.quantity_ton) * 1000)
      transitRowCount += 1
    }
  }

  // Advance ALL OTHER products' active inventories and snapshots to the new current snapshot
  if (currentId) {
    await client.query(
      `update inventories
       set source_snapshot_id = $1
       where status = 'normal'
         and source_snapshot_id = $2
         and product_id <> $3`,
      [newSnapshotId, currentId, productId],
    )
    await client.query(
      `update inventory_snapshots
       set source_snapshot_id = $1
       where superseded_at is null
         and source_snapshot_id = $2
         and product_id <> $3`,
      [newSnapshotId, currentId, productId],
    )
  }

  // Update target product's inventories
  let inventoryTotalMillis = 0
  if (hasInventoryPayload && resolvedInventoryDate) {
    const priorProductInv = await client.query<{ id: string; warehouse_id: string }>(
      "select id, warehouse_id from inventories where status = 'normal' and product_id = $1 order by id",
      [productId],
    )
    const priorIdByWarehouse = new Map(priorProductInv.rows.map((r) => [r.warehouse_id, r.id]))
    await client.query(
      "update inventories set status = 'retired', updated_at = now() where status = 'normal' and product_id = $1",
      [productId],
    )
    if (currentId) {
      await client.query(
        `update inventory_snapshots
         set superseded_at = now()
         where product_id = $1 and source_snapshot_id = $2 and superseded_at is null`,
        [productId, currentId],
      )
    }

    const presentSet = new Set(warehouseIds)
    for (const warehouseId of warehouseIds) {
      const qty = inventoryValues.get(warehouseId)!
      inventoryTotalMillis += Math.round(Number(qty) * 1000)
      await upsertInventory(client, actorId, {
        id: priorIdByWarehouse.get(warehouseId),
        warehouseId,
        productId,
        onHandQtyTon: qty,
        balanceDate: resolvedInventoryDate,
        updateSource: 'web_matrix',
        sourceSnapshotId: newSnapshotId,
        status: 'normal',
        snapshotReason: '网页矩阵录入',
      }, { skipOperationLog: true, assumeInventoryBucketLocked: true })
    }

    // Record explicit zero baselines for active warehouses omitted from this product's matrix
    for (const wh of activeWhResult.rows) {
      if (presentSet.has(wh.id)) continue
      await upsertInventory(client, actorId, {
        id: priorIdByWarehouse.get(wh.id),
        warehouseId: wh.id,
        productId,
        onHandQtyTon: 0,
        balanceDate: resolvedInventoryDate,
        updateSource: 'web_matrix_absent',
        sourceSnapshotId: newSnapshotId,
        status: 'normal',
        snapshotReason: '该产品库存矩阵未包含此仓库',
      }, { skipOperationLog: true, assumeInventoryBucketLocked: true })
    }
  } else if (currentId) {
    // Transit-only update (e.g. upstream_singapore): preserve target product's inventories untouched
    await client.query(
      `update inventories
       set source_snapshot_id = $1
       where status = 'normal'
         and source_snapshot_id = $2
         and product_id = $3`,
      [newSnapshotId, currentId, productId],
    )
    await client.query(
      `update inventory_snapshots
       set source_snapshot_id = $1
       where superseded_at is null
         and source_snapshot_id = $2
         and product_id = $3`,
      [newSnapshotId, currentId, productId],
    )
  }

  await logOperation(client, {
    userId: actorId,
    actionType: 'inventory_matrix_save',
    objectType: 'inventory',
    objectId: productId,
    newValue: {
      productId,
      productName: productRow.product_name,
      snapshotId: newSnapshotId,
      warehouseCount: warehouseIds.length,
      ...(hasInventoryPayload ? { balanceDate: resolvedInventoryDate, inventoryTotalTon: toFixedTon(inventoryTotalMillis / 1000) } : {}),
      ...(hasTransitPayload ? { transitDate: resolvedTransitDate, transitRows: transitRowCount, transitTotalTon: toFixedTon(transitTotalMillis / 1000) } : {}),
    },
  })

  return {
    snapshotId: newSnapshotId,
    productId,
    warehouseCount: warehouseIds.length,
    inventoryTotalTon: hasInventoryPayload ? toFixedTon(inventoryTotalMillis / 1000) : null,
    transitTotalTon: toFixedTon(transitTotalMillis / 1000),
    transitRows: transitRowCount,
  }
}
