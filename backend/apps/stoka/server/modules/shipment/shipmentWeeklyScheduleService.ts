import { activeShipmentSnapshotsSql } from '../inventory/inventorySourceSql.js'
import ExcelJS from 'exceljs'
import type { QueryResultRow } from 'pg'
import { endOfIsoWeekNumber, getIsoWeek, parseDateOnly } from '../../shared/dates.js'
import { badRequest } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import { toFixedTon } from '../../shared/numbers.js'
import type { Queryable } from '../../shared/types.js'
import { isExplicitUnsupportedAdvisoryLockError } from '../shared/advisoryLocks.js'
import { nonNegativeNumeric12Scale3 } from '../shared/inputValidation.js'
import { assertProductWeightConfigured } from '../shared/productPackaging.js'
import { assertProductActive, assertWarehouseActive } from '../masterData/masterDataService.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { captureFolioBusinessSnapshot, folioBusinessSnapshotFields } from '../masterData/folioBusinessSnapshotService.js'
import {
  inventoryImportTemplateRuleSnapshot,
  normalizeWarehouseSourceValue,
  type InventoryImportTemplate,
} from '../inventory/inventoryImportTemplateService.js'

import {
  olderShipmentSources,
  shipmentSnapshotDateRange,
  shipmentSnapshotProductDate,
  readShipmentSheetSources,
  type ShipmentSheetSource,
} from './shipmentSnapshotDates.js'

type ImportOptions = { snapshotDate?: unknown; scheduleYear?: unknown }
type ImportError = { sheetName: string; rowNumber: number; column: string; message: string }
type ParsedLine = {
  sheetName: string
  rowNumber: number
  column: string
  productId: string
  productName: string
  warehouseId: string
  warehouseName: string
  scheduleYear: number
  scheduleWeek: number
  availableDate: string
  quantityTon: string
}

export type ParsedShipmentWorkbook = {
  sheetSources: ShipmentSheetSource[]
  template: InventoryImportTemplate
  snapshotDate: string
  scheduleYear: number
  errors: ImportError[]
  rows: ParsedLine[]
  summary: { totalRows: number; arrivalRows: number; zeroCells: number; totalQuantityTon: string; errorRows: number; replacedRows: number }
}

function dateText(value: unknown) {
  if (!(value instanceof Date)) return String(value).slice(0, 10)
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(value)
  const part = (kind: Intl.DateTimeFormatPartTypes) => parts.find((candidate) => candidate.type === kind)?.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

function chinaToday() {
  return dateText(new Date())
}

function isPgMemDateTextCastError(error: unknown) {
  return error instanceof Error && /cannot cast type date to text/i.test(error.message)
}

async function queryDateText<T extends QueryResultRow = QueryResultRow>(pool: Queryable, castSql: string, rawSql: string, values?: unknown[]) {
  try {
    return await pool.query<T>(castSql, values)
  } catch (error) {
    if (!isPgMemDateTextCastError(error)) throw error
    return pool.query<T>(rawSql, values)
  }
}

function cellText(cell: ExcelJS.Cell): string {
  const value = cell.value
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') return value.text.trim()
    if ('result' in value && value.result !== undefined && value.result !== null) return String(value.result).trim()
  }
  return String(value).trim()
}

function isTotalLabel(value: string) {
  return /^(?:合计|总计|total)\s*[:：]?$/i.test(value.normalize('NFKC').trim())
}

function columnName(column: number) {
  let result = ''
  let value = column
  while (value > 0) {
    const remainder = (value - 1) % 26
    result = String.fromCharCode(65 + remainder) + result
    value = Math.floor((value - 1) / 26)
  }
  return result
}

function selectedOptions(options: ImportOptions) {
  const snapshotDateInput = typeof options.snapshotDate === 'string' ? options.snapshotDate.trim() : ''
  const snapshotDate = /^\d{4}-\d{2}-\d{2}$/.test(snapshotDateInput) ? parseDateOnly(snapshotDateInput) : null
  const scheduleYear = typeof options.scheduleYear === 'number'
    ? options.scheduleYear
    : typeof options.scheduleYear === 'string' && /^\d{4}$/.test(options.scheduleYear) ? Number(options.scheduleYear) : Number.NaN
  if (!snapshotDate) badRequest('快照日期必须是有效的 YYYY-MM-DD 日期')
  if (snapshotDate > chinaToday()) badRequest('快照日期不能晚于当前业务日期')
  if (!Number.isInteger(scheduleYear) || scheduleYear < 2000 || scheduleYear > 2100) {
    badRequest('船期年度必须是 2000-2100 的整数')
  }
  return { snapshotDate, scheduleYear }
}

async function lockAndRevalidateLineMasters(client: Queryable, rows: ParsedLine[]) {
  const productIds = [...new Set(rows.map((row) => row.productId))]
  const warehouseIds = [...new Set(rows.map((row) => row.warehouseId))]
  for (const productId of productIds) {
    const result = await client.query<{id: string; box_weight_kg: unknown}>("select id, box_weight_kg from products where id = $1 and status = 'active' for update", [productId])
    if (!result.rows[0]) badRequest('产品不存在或已停用，请重新读取飞书库存与在途')
    assertProductWeightConfigured(result.rows[0])
    await assertProductActive(client, productId)
  }
  for (const warehouseId of warehouseIds) {
    const result = await client.query("select id from warehouses where id = $1 and status = 'active' for update", [warehouseId])
    if (!result.rows[0]) badRequest('港口仓库不存在或已停用，请重新读取飞书库存与在途')
    await assertWarehouseActive(client, warehouseId)
  }
}

export async function lockWeeklySnapshot(client: Queryable) {
  try {
    await client.query("select pg_advisory_xact_lock(hashtext('stoka_shipment_schedule'), hashtext('current_snapshot'))")
  } catch (error) {
    if (isExplicitUnsupportedAdvisoryLockError(error)) return
    throw error
  }
}

export async function currentSnapshotId(pool: Queryable, forUpdate = false) {
  const suffix = ` where is_current = true${forUpdate ? ' for update' : ''}`
  const current = await queryDateText<{ id: string; snapshot_date: string | Date; sheet_sources: unknown }>(
    pool,
    `select id, snapshot_date::text as snapshot_date, sheet_sources from shipment_schedule_snapshots${suffix}`,
    `select id, snapshot_date, sheet_sources from shipment_schedule_snapshots${suffix}`,
  )
  return current.rows[0] ?? null
}

function isoSunday(year: number, week: number): string | null {
  if (!Number.isInteger(week) || week < 1 || week > 53) return null
  const sunday = endOfIsoWeekNumber(year, week)
  const actual = getIsoWeek(sunday)
  return actual.isoYear === year && actual.isoWeek === week ? sunday : null
}

function numericCell(cell: ExcelJS.Cell): { value: string | null; error: string | null } {
  const value = cell.value
  if (value === null || value === undefined || value === '') return { value: null, error: null }
  const source = typeof value === 'object' && value && 'result' in value ? value.result : value
  if (source === null || source === undefined || source === '') return { value: null, error: '到港吨数必须是数值，公式必须有有效计算结果' }
  try {
    return { value: nonNegativeNumeric12Scale3(source, '到港吨数'), error: null }
  } catch (error) {
    return { value: null, error: error instanceof Error ? error.message : '到港吨数格式不正确' }
  }
}

export async function parseShipmentWorkbook(
  pool: Queryable,
  buffer: Buffer,
  options: ImportOptions,
  sheetSources: ShipmentSheetSource[],
  template: InventoryImportTemplate,
): Promise<ParsedShipmentWorkbook> {
  const selection = selectedOptions(options)
  const [products, warehouses] = await Promise.all([
    pool.query<{ id: string; product_name: string; box_weight_kg: unknown }>("select id, product_name, box_weight_kg from products where status = 'active'"),
    pool.query<{ id: string; warehouse_name: string }>("select id, warehouse_name from warehouses where status = 'active'"),
  ])
  const productById = new Map(products.rows.map((row) => [row.id, row]))
  const warehouseById = new Map(warehouses.rows.map((row) => [row.id, row]))
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0])
  const errors: ImportError[] = []
  const rows: ParsedLine[] = []
  const expectedSheets = Object.keys(template.sheetProductMappings)
  const mappedSheetSet = new Set(expectedSheets)
  const ignoredSheetSet = new Set(template.ignoredSheetNames)
  let totalRows = 0
  let zeroCells = 0
  let totalQuantity = 0

  for (const sheetName of expectedSheets) {
    const worksheet = workbook.getWorksheet(sheetName)
    if (!worksheet) {
      errors.push({ sheetName, rowNumber: 0, column: '', message: '缺少模板要求的产品工作表，不能确认部分船期快照' })
      continue
    }
    const productId = template.sheetProductMappings[sheetName]
    const product = productById.get(productId)
    if (!product) {
      errors.push({ sheetName, rowNumber: 0, column: '', message: '工作表映射的产品不存在或已停用' })
      continue
    }
    try { assertProductWeightConfigured(product) } catch (error) {
      errors.push({ sheetName, rowNumber: 0, column: '', message: error instanceof Error ? error.message : '产品重量换算待配置' })
      continue
    }
    const weekColumns: Array<{ index: number; name: string; week: number; scheduleYear: number; availableDate: string }> = []
    const blankWeekHeaderColumns: Array<{ index: number; name: string }> = []
    const source = sheetSources.find((item) => item.sheetName === sheetName && item.productId === productId)
    if (!source) {
      errors.push({ sheetName, rowNumber: 0, column: '', message: '工作表来源日期不完整' })
      continue
    }
    let columnYear = source.scheduleYear
    let previousWeek: number | null = null
    for (let index = 4; index <= worksheet.columnCount; index += 1) {
      const raw = cellText(worksheet.getRow(2).getCell(index))
      if (!raw) {
        blankWeekHeaderColumns.push({ index, name: columnName(index) })
        continue
      }
      if (!/^(?:[1-9]|[1-4]\d|5[0-3])$/.test(raw)) {
        errors.push({ sheetName, rowNumber: 2, column: columnName(index), message: '第 2 行的周数表头只能填写 1-53 的自然周数' })
        continue
      }
      const week = Number(raw)
      // Sheets carry the report date rather than a manually selected year. A
      // report in its final ISO week can start directly with next year's W1.
      // Other earlier weeks retain their year and the stale-arrival guard.
      if (previousWeek === null && week === 1) {
        const sourceWeek = getIsoWeek(source.transitDate)
        const finalWeek = getIsoWeek(`${sourceWeek.isoYear}-12-28`).isoWeek
        if (sourceWeek.isoWeek === finalWeek) columnYear = sourceWeek.isoYear + 1
      }
      if (previousWeek !== null) {
        // December 28 is always in the final ISO week of its ISO year.
        const lastWeekOfYear = getIsoWeek(`${columnYear}-12-28`).isoWeek
        if (week === 1 && previousWeek === lastWeekOfYear) {
          columnYear += 1
        } else if (week !== previousWeek + 1) {
          errors.push({ sheetName, rowNumber: 2, column: columnName(index), message: '周数必须从左到右连续递增；跨年时最后一周后只能接第 1 周' })
          previousWeek = week
          continue
        }
      }
      const availableDate = isoSunday(columnYear, week)
      if (!availableDate) {
        errors.push({ sheetName, rowNumber: 2, column: columnName(index), message: `年度 ${columnYear} 不存在第 ${week} 周` })
        continue
      }
      weekColumns.push({ index, name: columnName(index), week, scheduleYear: columnYear, availableDate })
      previousWeek = week
    }
    let hasValidWarehouseRow = false
    const seenWarehouseRows = new Set<string>()
    for (let rowNumber = 3; rowNumber <= worksheet.rowCount; rowNumber += 1) {
      const row = worksheet.getRow(rowNumber)
      const sourceWarehouse = cellText(row.getCell(2))
      const isTotalRow = isTotalLabel(sourceWarehouse) || isTotalLabel(cellText(row.getCell(1)))
      if (isTotalRow && template.totalRowPolicy === 'ignore') continue
      const hasScheduleValue = Array.from({ length: Math.max(worksheet.columnCount - 3, 0) }, (_, index) => index + 4)
        .some((index) => cellText(row.getCell(index)) !== '')
      if (!sourceWarehouse) {
        if (hasScheduleValue) errors.push({ sheetName, rowNumber, column: 'B', message: '有到港量的行必须填写港口仓库' })
        continue
      }
      for (const header of blankWeekHeaderColumns) {
        if (cellText(row.getCell(header.index)) !== '') {
          errors.push({ sheetName, rowNumber, column: header.name, message: '第 2 行周数为空，不能填写该列到港量' })
        }
      }
      totalRows += 1
      const normalized = normalizeWarehouseSourceValue(sourceWarehouse)
      const warehouseId = template.warehouseMappings[normalized]
      const warehouse = warehouseId ? warehouseById.get(warehouseId) : undefined
      if (!warehouseId || !warehouse) {
        errors.push({ sheetName, rowNumber, column: 'B', message: '填写的港口仓库未映射到启用的港口仓库' })
        continue
      }
      hasValidWarehouseRow = true
      if (seenWarehouseRows.has(warehouseId)) {
        errors.push({ sheetName, rowNumber, column: 'B', message: '同一产品工作表内不能重复映射到同一个港口仓库' })
        continue
      }
      seenWarehouseRows.add(warehouseId)
      for (const weekColumn of weekColumns) {
        const numeric = numericCell(row.getCell(weekColumn.index))
        if (numeric.error) {
          errors.push({ sheetName, rowNumber, column: weekColumn.name, message: numeric.error })
          continue
        }
        if (!numeric.value) continue
        if (Number(numeric.value) === 0) {
          zeroCells += 1
          continue
        }
        if (weekColumn.availableDate < source.transitDate) {
          errors.push({ sheetName, rowNumber, column: weekColumn.name, message: '非零到港量不能早于本次快照日期' })
          continue
        }
        rows.push({
          sheetName,
          rowNumber,
          column: weekColumn.name,
          productId,
          productName: product.product_name,
          warehouseId,
          warehouseName: warehouse.warehouse_name,
          scheduleYear: weekColumn.scheduleYear,
          scheduleWeek: weekColumn.week,
          availableDate: weekColumn.availableDate,
          quantityTon: numeric.value,
        })
        totalQuantity += Number(numeric.value)
      }
    }
    if (!hasValidWarehouseRow) {
      errors.push({ sheetName, rowNumber: 0, column: 'B', message: '产品工作表至少需要一条已映射的港口仓库行' })
    }
  }
  for (const worksheet of workbook.worksheets) {
    if (mappedSheetSet.has(worksheet.name) || ignoredSheetSet.has(worksheet.name)) continue
    const nonEmpty = worksheet.rowCount > 0 && Array.from({ length: worksheet.rowCount }, (_, index) => index + 1)
      .some((rowNumber) => worksheet.getRow(rowNumber).cellCount > 0)
    if (nonEmpty) errors.push({ sheetName: worksheet.name, rowNumber: 0, column: '', message: '存在未配置且未忽略的非空工作表，不能静默遗漏船期事实' })
  }
  const duplicateKeys = new Set<string>()
  for (const row of rows) {
    const key = `${row.productId}\u0000${row.warehouseId}\u0000${row.scheduleYear}\u0000${row.scheduleWeek}`
    if (duplicateKeys.has(key)) errors.push({ sheetName: row.sheetName, rowNumber: row.rowNumber, column: row.column, message: '同一产品、仓库和周数只能出现一次' })
    duplicateKeys.add(key)
  }
  return {
    template,
    sheetSources,
    snapshotDate: selection.snapshotDate,
    scheduleYear: selection.scheduleYear,
    errors,
    rows,
    summary: { totalRows, arrivalRows: rows.length, zeroCells, totalQuantityTon: toFixedTon(totalQuantity), errorRows: errors.length, replacedRows: 0 },
  }
}

export async function listWeeklyShipmentSchedule(pool: Queryable) {
  const result = await queryDateText(
    pool,
    `select line.id, line.snapshot_id, line.product_id, line.target_warehouse_id, line.quantity_ton,
            line.schedule_year, line.schedule_week, line.delay_days, (line.available_date + line.delay_days)::text as available_date,
            product.product_name, warehouse.warehouse_name, snapshot.snapshot_date::text as snapshot_date, snapshot.sheet_sources
       from shipment_schedule_lines line
       join ${activeShipmentSnapshotsSql()} snapshot on snapshot.id = line.snapshot_id and snapshot.is_current = true
       join products product on product.id = line.product_id
       join warehouses warehouse on warehouse.id = line.target_warehouse_id
      order by line.available_date, warehouse.warehouse_code, product.product_code, line.id`,
    `select line.id, line.snapshot_id, line.product_id, line.target_warehouse_id, line.quantity_ton,
            line.schedule_year, line.schedule_week, line.delay_days, (line.available_date + line.delay_days) as available_date,
            product.product_name, warehouse.warehouse_name, snapshot.snapshot_date, snapshot.sheet_sources
       from shipment_schedule_lines line
       join ${activeShipmentSnapshotsSql()} snapshot on snapshot.id = line.snapshot_id and snapshot.is_current = true
       join products product on product.id = line.product_id
       join warehouses warehouse on warehouse.id = line.target_warehouse_id
      order by line.available_date, warehouse.warehouse_code, product.product_code, line.id`,
  )
  const snapshots = await folioBusinessSnapshotFields(pool, 'shipment_schedule_lines', result.rows.map((row) => String(row.id)))
  return result.rows.map((row) => {
    const folioSnapshot = snapshots.get(String(row.id))
    return ({
    ...row, available_date: dateText(row.available_date), snapshot_date: shipmentSnapshotProductDate(row as unknown as { snapshot_date: unknown; sheet_sources?: unknown }, String(row.product_id)),
    quantity_ton: toFixedTon(Number(row.quantity_ton)),
    product_name: folioSnapshot ? folioSnapshot.productName ?? '当时名称未记录' : row.product_name,
    warehouse_name: folioSnapshot ? folioSnapshot.warehouseName ?? '当时名称未记录' : row.warehouse_name,
    folio_snapshot: folioSnapshot ?? null,
  }) })
}

export async function listWeeklyShipmentSnapshots(pool: Queryable) {
  const result = await queryDateText(
    pool,
    `select snapshot.id, snapshot.snapshot_date::text as snapshot_date, snapshot.schedule_year, snapshot.template_id, snapshot.template_name,
            snapshot.file_sha256, snapshot.is_current, snapshot.confirmed_by, snapshot.confirmed_at, snapshot.sheet_sources,
            line.id as line_id, line.quantity_ton
       from ${activeShipmentSnapshotsSql()} snapshot
       left join shipment_schedule_lines line on line.snapshot_id = snapshot.id
      order by snapshot.snapshot_date desc, snapshot.confirmed_at desc, snapshot.id desc`,
    `select snapshot.id, snapshot.snapshot_date, snapshot.schedule_year, snapshot.template_id, snapshot.template_name,
            snapshot.file_sha256, snapshot.is_current, snapshot.confirmed_by, snapshot.confirmed_at, snapshot.sheet_sources,
            line.id as line_id, line.quantity_ton
       from ${activeShipmentSnapshotsSql()} snapshot
       left join shipment_schedule_lines line on line.snapshot_id = snapshot.id
      order by snapshot.snapshot_date desc, snapshot.confirmed_at desc, snapshot.id desc`,
  )
  const summaries = new Map<string, Record<string, unknown> & { line_count: number; total: number }>()
  for (const row of result.rows) {
    const id = String(row.id)
    const current = summaries.get(id) ?? { ...row, line_count: 0, total: 0 }
    if (row.line_id) {
      current.line_count += 1
      current.total += Number(row.quantity_ton)
    }
    summaries.set(id, current)
  }
  return [...summaries.values()].map((summary) => {
    const row: Record<string, unknown> = { ...summary }
    delete row.line_id
    delete row.quantity_ton
    const total = row.total
    delete row.total
    const snapshot = row as unknown as { snapshot_date: unknown; sheet_sources?: unknown }
    const dateRange = shipmentSnapshotDateRange(snapshot)
    return {
      ...row,
      snapshot_date: dateText(row.snapshot_date),
      snapshot_date_start: dateRange.start,
      snapshot_date_end: dateRange.end,
      source_count: readShipmentSheetSources(snapshot.sheet_sources).length,
      total_quantity_ton: toFixedTon(Number(total)),
    }
  })
}

export async function persistShipmentWorkbook(client: Queryable, actorId: string | undefined, parsed: ParsedShipmentWorkbook, currentId: string | null, provenance: {fileSha256: string; sourceDocument?: Record<string, unknown>; dateBaselineSnapshotId?: string | null}) {
    await lockAndRevalidateLineMasters(client, parsed.rows)
    const current = await currentSnapshotId(client, true)
    const dateBaseline = provenance.dateBaselineSnapshotId === undefined || current?.id === provenance.dateBaselineSnapshotId ? current : null
    if ((current?.id ?? null) !== currentId || olderShipmentSources(parsed.sheetSources, dateBaseline).length) badRequest('船期快照已变化或来源日期更早，请重新读取')
    if (currentId) await client.query('update shipment_schedule_snapshots set is_current = false where id = $1', [currentId])
    const snapshotId = createId('SHIPSNAP')
    await client.query(
      `insert into shipment_schedule_snapshots
        (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by, sheet_sources, source_document)
       values ($1,$2,$3,$4,$5,$6::jsonb,$7,true,$8,$9::jsonb,$10::jsonb)`,
      [snapshotId, parsed.snapshotDate, parsed.scheduleYear, parsed.template.id, parsed.template.name,
        JSON.stringify(inventoryImportTemplateRuleSnapshot(parsed.template)), provenance.fileSha256, actorId ?? null, JSON.stringify(parsed.sheetSources), JSON.stringify(provenance.sourceDocument ?? null)],
    )
    for (const row of parsed.rows) {
      const lineId = createId('SHIPLINE')
      await client.query(
        `insert into shipment_schedule_lines
          (id, snapshot_id, product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week, available_date, sheet_name, row_number, column_name)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [lineId, snapshotId, row.productId, row.warehouseId, row.quantityTon, row.scheduleYear, row.scheduleWeek, row.availableDate, row.sheetName, row.rowNumber, row.column],
      )
      await captureFolioBusinessSnapshot(client, { sourceTable: 'shipment_schedule_lines', sourceRecordId: lineId, actorId, productId: row.productId, warehouseId: row.warehouseId })
    }
    await logOperation(client, {
      userId: actorId,
      actionType: 'import_weekly_shipment_schedule',
      objectType: 'shipment_schedule_snapshot',
      objectId: snapshotId,
      newValue: { snapshotDate: parsed.snapshotDate, scheduleYear: parsed.scheduleYear, templateId: parsed.template.id, importedRows: parsed.rows.length, totalQuantityTon: parsed.summary.totalQuantityTon, replacedSnapshotId: currentId },
    })
    return snapshotId
}
