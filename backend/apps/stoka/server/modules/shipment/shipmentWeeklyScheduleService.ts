import { feishuShipmentSnapshotsSql } from '../feishuSheets/feishuSourceSql.js'
import ExcelJS from 'exceljs'
import { createHash, randomBytes } from 'node:crypto'
import type { QueryResultRow } from 'pg'
import { endOfIsoWeekNumber, getIsoWeek, parseDateOnly } from '../../shared/dates.js'
import { badRequest, badRequestWithDetails } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import { toFixedTon } from '../../shared/numbers.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import { isExplicitUnsupportedAdvisoryLockError } from '../shared/advisoryLocks.js'
import { nonNegativeNumeric12Scale3 } from '../shared/inputValidation.js'
import { assertProductWeightConfigured } from '../shared/productPackaging.js'
import { logOperation } from '../operationLog/operationLogService.js'
import {
  getInventoryImportTemplate,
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

const previewTokenTtlMs = 15 * 60 * 1_000

type ImportOptions = { templateId?: unknown; snapshotDate?: unknown; scheduleYear?: unknown; confirmationToken?: unknown }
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

function sha256(value: Buffer | string) {
  return createHash('sha256').update(value).digest('hex')
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right, 'en')).map(([key, child]) => [key, canonical(child)]))
  }
  return value
}

function templateDigest(template: InventoryImportTemplate) {
  return sha256(JSON.stringify(canonical(inventoryImportTemplateRuleSnapshot(template))))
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
  const templateId = typeof options.templateId === 'string' ? options.templateId.trim() : ''
  const snapshotDateInput = typeof options.snapshotDate === 'string' ? options.snapshotDate.trim() : ''
  const snapshotDate = /^\d{4}-\d{2}-\d{2}$/.test(snapshotDateInput) ? parseDateOnly(snapshotDateInput) : null
  const scheduleYear = typeof options.scheduleYear === 'number'
    ? options.scheduleYear
    : typeof options.scheduleYear === 'string' && /^\d{4}$/.test(options.scheduleYear) ? Number(options.scheduleYear) : Number.NaN
  if (!templateId) badRequest('请选择库存导入模板')
  if (!snapshotDate) badRequest('快照日期必须是有效的 YYYY-MM-DD 日期')
  if (snapshotDate > chinaToday()) badRequest('快照日期不能晚于当前业务日期')
  if (!Number.isInteger(scheduleYear) || scheduleYear < 2000 || scheduleYear > 2100) {
    badRequest('船期年度必须是 2000-2100 的整数')
  }
  return { templateId, snapshotDate, scheduleYear }
}

async function lockAndRevalidateLineMasters(client: Queryable, rows: ParsedLine[]) {
  const productIds = [...new Set(rows.map((row) => row.productId))]
  const warehouseIds = [...new Set(rows.map((row) => row.warehouseId))]
  for (const productId of productIds) {
    const result = await client.query<{id: string; box_weight_kg: unknown}>("select id, box_weight_kg from products where id = $1 and status = 'active' for update", [productId])
    if (!result.rows[0]) badRequest('产品不存在或已停用，请重新预检船期文件')
    assertProductWeightConfigured(result.rows[0])
  }
  for (const warehouseId of warehouseIds) {
    const result = await client.query("select id from warehouses where id = $1 and status = 'active' for update", [warehouseId])
    if (!result.rows[0]) badRequest('港口仓库不存在或已停用，请重新预检船期文件')
  }
}

async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!isTransactionCapablePool(pool)) return work(pool)
  const client = await pool.connect()
  try {
    await client.query('begin')
    const result = await work(client)
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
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

export async function parseShipmentWorkbook(pool: Queryable, buffer: Buffer, options: ImportOptions, sheetSources?: ShipmentSheetSource[], templateOverride?: InventoryImportTemplate): Promise<ParsedShipmentWorkbook> {
  const selection = selectedOptions(options)
  const [template, products, warehouses] = await Promise.all([
    templateOverride ?? getInventoryImportTemplate(pool, selection.templateId),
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
    const source = sheetSources?.find((item) => item.sheetName === sheetName && item.productId === productId)
    if (sheetSources && !source) {
      errors.push({ sheetName, rowNumber: 0, column: '', message: '工作表来源日期不完整' })
      continue
    }
    let columnYear = source?.scheduleYear ?? selection.scheduleYear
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
      if (source && previousWeek === null && week === 1) {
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
      if (isTotalRow && (!templateOverride || template.totalRowPolicy === 'ignore')) continue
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
        if (weekColumn.availableDate < (source?.transitDate ?? selection.snapshotDate)) {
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
    sheetSources: sheetSources ?? Object.entries(template.sheetProductMappings).map(([sheetName, productId]) => ({ sheetName, productId, inventoryDate: null, transitDate: selection.snapshotDate, scheduleYear: selection.scheduleYear })),
    snapshotDate: selection.snapshotDate,
    scheduleYear: selection.scheduleYear,
    errors,
    rows,
    summary: { totalRows, arrivalRows: rows.length, zeroCells, totalQuantityTon: toFixedTon(totalQuantity), errorRows: errors.length, replacedRows: 0 },
  }
}

async function issuePreviewToken(pool: Queryable, actorId: string | undefined, buffer: Buffer, parsed: ParsedShipmentWorkbook) {
  if (!actorId) badRequest('无法绑定船期导入预检，请重新登录')
  const token = randomBytes(32).toString('base64url')
  await withTransaction(pool, async (client) => {
    await client.query('delete from shipment_schedule_previews where expires_at <= now()')
    const current = await currentSnapshotId(client)
    await client.query(
      `insert into shipment_schedule_previews
        (token_hash, actor_id, file_sha256, template_id, template_rule_digest, snapshot_date, schedule_year, current_snapshot_id, expires_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [sha256(token), actorId, sha256(buffer), parsed.template.id, templateDigest(parsed.template), parsed.snapshotDate, parsed.scheduleYear, current?.id ?? null, new Date(Date.now() + previewTokenTtlMs)],
    )
  })
  return token
}

async function snapshotLineCount(pool: Queryable, snapshotId: string | null) {
  if (!snapshotId) return 0
  const result = await pool.query<{ count: number | string }>(
    'select count(*)::int as count from shipment_schedule_lines where snapshot_id = $1',
    [snapshotId],
  )
  return Number(result.rows[0]?.count ?? 0)
}

export async function previewWeeklyShipmentSchedule(pool: Queryable, actorId: string | undefined, buffer: Buffer, options: ImportOptions) {
  const parsed = await parseShipmentWorkbook(pool, buffer, options)
  const current = await currentSnapshotId(pool)
  if (olderShipmentSources(parsed.sheetSources, current).length > 0) {
    parsed.errors.push({ sheetName: '', rowNumber: 0, column: '', message: '本次快照日期早于当前生效快照，不能回退预测' })
    parsed.summary.errorRows = parsed.errors.length
  }
  const response = {
    summary: { ...parsed.summary, replacedRows: await snapshotLineCount(pool, current?.id ?? null) },
    errors: parsed.errors,
    rows: parsed.rows,
    snapshotDate: parsed.snapshotDate,
    scheduleYear: parsed.scheduleYear,
    templateName: parsed.template.name,
  }
  return parsed.errors.length ? response : { ...response, confirmationToken: await issuePreviewToken(pool, actorId, buffer, parsed) }
}

async function consumePreviewToken(client: Queryable, actorId: string | undefined, buffer: Buffer, parsed: ParsedShipmentWorkbook, currentId: string | null, tokenInput: unknown) {
  const token = typeof tokenInput === 'string' ? tokenInput.trim() : ''
  if (!actorId || !token) badRequest('请先完成船期文件预检，再使用本次预检确认')
  const consumed = await client.query(
    `delete from shipment_schedule_previews
     where token_hash = $1 and actor_id = $2 and file_sha256 = $3 and template_id = $4
       and template_rule_digest = $5 and snapshot_date = $6 and schedule_year = $7
       and (current_snapshot_id = $8::text or (current_snapshot_id is null and $8::text is null))
       and expires_at > now()
     returning token_hash`,
    [sha256(token), actorId, sha256(buffer), parsed.template.id, templateDigest(parsed.template), parsed.snapshotDate, parsed.scheduleYear, currentId],
  )
  if (!consumed.rows[0]) badRequest('船期导入预检已失效或与本次确认不匹配，请重新预检')
}

export async function confirmWeeklyShipmentSchedule(pool: Queryable, actorId: string | undefined, buffer: Buffer, options: ImportOptions) {
  return withTransaction(pool, async (client) => {
    await lockWeeklySnapshot(client)
    const parsed = await parseShipmentWorkbook(client, buffer, options)
    if (parsed.errors.length) badRequestWithDetails('船期文件存在错误', { summary: parsed.summary, errors: parsed.errors })
    await lockAndRevalidateLineMasters(client, parsed.rows)
    const current = await currentSnapshotId(client, true)
    const currentId = current?.id ?? null
    if (olderShipmentSources(parsed.sheetSources, current).length > 0) {
      badRequest('本次快照日期早于当前生效快照，不能回退预测')
    }
    await consumePreviewToken(client, actorId, buffer, parsed, currentId, options.confirmationToken)
    const snapshotId = await persistShipmentWorkbook(client, actorId, parsed, currentId, { fileSha256: sha256(buffer) })
    return { snapshotId, importedRows: parsed.rows.length, totalQuantityTon: parsed.summary.totalQuantityTon }
  })
}

export async function listWeeklyShipmentSchedule(pool: Queryable) {
  const result = await queryDateText(
    pool,
    `select line.id, line.snapshot_id, line.product_id, line.target_warehouse_id, line.quantity_ton,
            line.schedule_year, line.schedule_week, line.available_date::text as available_date,
            product.product_name, warehouse.warehouse_name, snapshot.snapshot_date::text as snapshot_date, snapshot.sheet_sources
       from shipment_schedule_lines line
       join ${feishuShipmentSnapshotsSql()} snapshot on snapshot.id = line.snapshot_id and snapshot.is_current = true
       join products product on product.id = line.product_id
       join warehouses warehouse on warehouse.id = line.target_warehouse_id
      order by line.available_date, warehouse.warehouse_code, product.product_code, line.id`,
    `select line.id, line.snapshot_id, line.product_id, line.target_warehouse_id, line.quantity_ton,
            line.schedule_year, line.schedule_week, line.available_date,
            product.product_name, warehouse.warehouse_name, snapshot.snapshot_date, snapshot.sheet_sources
       from shipment_schedule_lines line
       join ${feishuShipmentSnapshotsSql()} snapshot on snapshot.id = line.snapshot_id and snapshot.is_current = true
       join products product on product.id = line.product_id
       join warehouses warehouse on warehouse.id = line.target_warehouse_id
      order by line.available_date, warehouse.warehouse_code, product.product_code, line.id`,
  )
  return result.rows.map((row) => ({
    ...row, available_date: dateText(row.available_date), snapshot_date: shipmentSnapshotProductDate(row as unknown as { snapshot_date: unknown; sheet_sources?: unknown }, String(row.product_id)),
    quantity_ton: toFixedTon(Number(row.quantity_ton)),
  }))
}

export async function listWeeklyShipmentSnapshots(pool: Queryable) {
  const result = await queryDateText(
    pool,
    `select snapshot.id, snapshot.snapshot_date::text as snapshot_date, snapshot.schedule_year, snapshot.template_id, snapshot.template_name,
            snapshot.file_sha256, snapshot.is_current, snapshot.confirmed_by, snapshot.confirmed_at, snapshot.sheet_sources,
            line.id as line_id, line.quantity_ton
       from ${feishuShipmentSnapshotsSql()} snapshot
       left join shipment_schedule_lines line on line.snapshot_id = snapshot.id
      order by snapshot.snapshot_date desc, snapshot.confirmed_at desc, snapshot.id desc`,
    `select snapshot.id, snapshot.snapshot_date, snapshot.schedule_year, snapshot.template_id, snapshot.template_name,
            snapshot.file_sha256, snapshot.is_current, snapshot.confirmed_by, snapshot.confirmed_at, snapshot.sheet_sources,
            line.id as line_id, line.quantity_ton
       from ${feishuShipmentSnapshotsSql()} snapshot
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
      await client.query(
        `insert into shipment_schedule_lines
          (id, snapshot_id, product_id, target_warehouse_id, quantity_ton, schedule_year, schedule_week, available_date, sheet_name, row_number, column_name)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [createId('SHIPLINE'), snapshotId, row.productId, row.warehouseId, row.quantityTon, row.scheduleYear, row.scheduleWeek, row.availableDate, row.sheetName, row.rowNumber, row.column],
      )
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
