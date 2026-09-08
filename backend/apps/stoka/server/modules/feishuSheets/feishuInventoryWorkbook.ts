import ExcelJS from 'exceljs'
import { createHash } from 'node:crypto'
import { getIsoWeek, parseDateOnly } from '../../shared/dates.js'
import {
  normalizeWarehouseSourceValue,
  type InventoryImportTemplate,
} from '../inventory/inventoryImportTemplateService.js'
import type { ShipmentSheetSource } from '../shipment/shipmentSnapshotDates.js'
import type { FeishuSheetsWorkbook } from './feishuSheetsClient.js'
import { nonNegativeNumeric12Scale3 } from '../shared/inputValidation.js'

type InspectionError = { message: string, rowNumber?: number, column?: string }
type InspectionSheet = {
  sheetId: string
  sheetName: string
  rowCount: number
  sourceWarehouses: string[]
  inventoryDate: string | null
  transitDate: string | null
  scheduleYear: number | null
  errors: InspectionError[]
}
type Inspection = {
  sourceUrl: string
  documentTitle: string
  readAt: string
  revision: number
  sheets: InspectionSheet[]
}

export type FeishuInventoryWorkbookInspection = Inspection

export type FeishuInventoryWorkbookError = {
  sheetName: string
  rowNumber: number
  dataType: 'mapping' | 'date' | 'source'
  message: string
}

export type PreparedFeishuInventoryWorkbook = {
  inspection: FeishuInventoryWorkbookInspection
  buffer: Buffer
  sheetSources: ShipmentSheetSource[]
  errors: FeishuInventoryWorkbookError[]
  transitControls: Array<{ sheetName: string; rowNumber: number; sourceTotalTon: string | null }>
}

type Diagnostic = InspectionError & { dataType: 'date' | 'source' }
type InspectedSheet = { public: InspectionSheet, diagnostics: Diagnostic[], transitControls: PreparedFeishuInventoryWorkbook['transitControls'] }

const metadataLabels = {
  inventoryDate: '库存日期',
  transitDate: '船期更新日期',
} as const

function todayInShanghai(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date())
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value
  return `${value('year')}-${value('month')}-${value('day')}`
}

function resolvedToday(today: string | undefined): string {
  return typeof today === 'string' && parseDateOnly(today) === today ? today : todayInShanghai()
}

function cellHasContent(value: unknown): boolean {
  return value !== null && value !== undefined && (typeof value !== 'string' || value.trim() !== '')
}

function cellAt(sheet: FeishuSheetsWorkbook['sheets'][number], rowNumber: number, columnNumber: number): unknown {
  const row = sheet.values[rowNumber - 1]
  return row && columnNumber <= row.length ? row[columnNumber - 1] : null
}

function normalizeMetadataLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const normalized = value.normalize('NFKC').trim().replace(/\s+/gu, '').replace(/[:：]+$/u, '')
  return normalized || null
}

function isTotalLabel(value: unknown): boolean {
  return typeof value === 'string' && /^(?:合计|总计)\s*[:：]?$/u.test(value.normalize('NFKC').trim())
}

function isFormulaErrorText(value: string): boolean {
  return /^#(?:REF!|VALUE!|DIV\/0!|NAME\?|N\/A|NUM!|NULL!)$/iu.test(value.trim())
}

function normalizedDate(year: number, month: number, day: number): string | null {
  const value = new Date(Date.UTC(year, month - 1, day))
  if (value.getUTCFullYear() !== year || value.getUTCMonth() !== month - 1 || value.getUTCDate() !== day) return null
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function serialDate(serial: number): string | null {
  if (!Number.isSafeInteger(serial)) return null
  const date = new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000)
  return Number.isNaN(date.valueOf()) ? null : normalizedDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate())
}

function parseMetadataDate(value: unknown, today: string): { date: string | null, message: string | null } {
  if (value === null || value === undefined || value === '') return { date: null, message: '日期值不能为空' }
  let parsed: string | null = null
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { date: null, message: '日期必须是有效的 Excel 日期序列号或日期文本' }
    if (!Number.isInteger(value)) return { date: null, message: '日期不能包含时间，请填写日期而不是日期时间' }
    parsed = serialDate(value)
  } else if (typeof value === 'string') {
    const text = value.normalize('NFKC').trim()
    if (isFormulaErrorText(text)) return { date: null, message: '日期公式返回错误，无法读取日期' }
    const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/u.exec(text)
      ?? /^(\d{4})年(\d{1,2})月(\d{1,2})日$/u.exec(text)
    parsed = match ? normalizedDate(Number(match[1]), Number(match[2]), Number(match[3])) : null
  } else {
    return { date: null, message: '日期必须是 YYYY-M-D、YYYY/M/D、中文年月日或 Excel 日期序列号' }
  }
  if (!parsed || parsed < '2000-01-01' || parsed > '2100-12-31') {
    return { date: null, message: '日期必须是 2000-2100 年之间的真实日期' }
  }
  if (parsed > today) return { date: null, message: '日期不能晚于今天（北京时间）' }
  return { date: parsed, message: null }
}

function rowHasBusinessDataAfterMetadata(sheet: FeishuSheetsWorkbook['sheets'][number], rowNumber: number): { column: string } | null {
  if (cellHasContent(cellAt(sheet, rowNumber, 2))) return { column: 'B' }
  if (cellHasContent(cellAt(sheet, rowNumber, 3))) return { column: 'C' }
  for (let column = 4; column <= sheet.columnCount; column += 1) {
    if (cellHasContent(cellAt(sheet, rowNumber, column))) return { column: columnName(column) }
  }
  return null
}

function columnName(index: number): string {
  let number = index
  let result = ''
  while (number > 0) {
    const remainder = (number - 1) % 26
    result = String.fromCharCode(65 + remainder) + result
    number = Math.floor((number - 1) / 26)
  }
  return result
}

function hasInvalidCellValue(value: unknown): boolean {
  return value !== null
    && typeof value !== 'string'
    && (typeof value !== 'number' || !Number.isFinite(value))
    && typeof value !== 'boolean'
}

function inspectSheet(sheet: FeishuSheetsWorkbook['sheets'][number], today: string, totalRowPolicy: InventoryImportTemplate['totalRowPolicy']): InspectedSheet {
  const diagnostics: Diagnostic[] = []
  const dates: Record<keyof typeof metadataLabels, string | null> = { inventoryDate: null, transitDate: null }
  const dateRows = new Set<number>()
  const labelsFound = new Map<string, number>()
  const sourceWarehouses = new Set<string>()
  let actualRowCount = 0

  for (let rowNumber = 1; rowNumber <= sheet.values.length; rowNumber += 1) {
    const row = sheet.values[rowNumber - 1] ?? []
    if (row.some(cellHasContent)) actualRowCount += 1
    for (let columnNumber = 1; columnNumber <= row.length; columnNumber += 1) {
      const value = row[columnNumber - 1]
      if (hasInvalidCellValue(value)) {
        diagnostics.push({ dataType: 'source', rowNumber, column: columnName(columnNumber), message: '飞书单元格包含不支持的对象或数组，不能伪造为文本读取' })
      }
    }
  }

  for (let rowNumber = 1; rowNumber <= sheet.values.length; rowNumber += 1) {
    const label = normalizeMetadataLabel(cellAt(sheet, rowNumber, 1))
    const key = label === metadataLabels.inventoryDate ? 'inventoryDate'
      : label === metadataLabels.transitDate ? 'transitDate' : null
    if (!key) continue
    dateRows.add(rowNumber)
    if (rowNumber <= 2) {
      diagnostics.push({ dataType: 'date', rowNumber, column: 'A', message: `${label}必须放在第 3 行及之后的数据尾部` })
      continue
    }
    if (labelsFound.has(key)) {
      diagnostics.push({ dataType: 'date', rowNumber, column: 'A', message: `${label}只能出现一次` })
      continue
    }
    labelsFound.set(key, rowNumber)
    for (let column = 3; column <= sheet.columnCount; column += 1) {
      if (cellHasContent(cellAt(sheet, rowNumber, column))) {
        diagnostics.push({ dataType: 'date', rowNumber, column: columnName(column), message: `${label}行只能在 B 列填写日期` })
      }
    }
    const parsed = parseMetadataDate(cellAt(sheet, rowNumber, 2), today)
    if (parsed.message) diagnostics.push({ dataType: 'date', rowNumber, column: 'B', message: `${label}${parsed.message}` })
    dates[key] = parsed.date
  }

  for (const [key, label] of Object.entries(metadataLabels) as Array<[keyof typeof metadataLabels, string]>) {
    if (!labelsFound.has(key)) {
      diagnostics.push({ dataType: 'date', column: 'A', message: `缺少${label}` })
    }
  }

  const firstMetadataRow = dateRows.size ? Math.min(...dateRows) : null
  const transitControls: PreparedFeishuInventoryWorkbook['transitControls'] = []
  // Only the terminal D-only row under the explicit transit heading is a
  // control. Ordinary incomplete warehouse rows remain domain-parser errors.
  if (firstMetadataRow !== null && normalizeMetadataLabel(cellAt(sheet, 1, 4)) === '在途') {
    let lastBusinessRow = 2
    for (let rowNumber = 3; rowNumber < firstMetadataRow; rowNumber += 1) {
      const row = sheet.values[rowNumber - 1] ?? []
      if (row.some((value, index) => index !== 3 && cellHasContent(value))) lastBusinessRow = rowNumber
    }
    for (let rowNumber = lastBusinessRow + 1; rowNumber < firstMetadataRow; rowNumber += 1) {
      const value = cellAt(sheet, rowNumber, 4)
      if (!cellHasContent(value)) continue
      let sourceTotalTon: string | null = null
      try { sourceTotalTon = nonNegativeNumeric12Scale3(value, '在途复核量') } catch (error) {
        diagnostics.push({ dataType: 'source', rowNumber, column: 'D', message: error instanceof Error ? error.message : '在途复核量无效' })
      }
      transitControls.push({ sheetName: sheet.title, rowNumber, sourceTotalTon })
    }
    if (transitControls.length > 1) diagnostics.push({ dataType: 'source', rowNumber: transitControls[1].rowNumber, column: 'D', message: '在途复核量只能有一行，请核对来源表尾部' })
  }
  if (firstMetadataRow !== null) {
    for (let rowNumber = firstMetadataRow + 1; rowNumber <= sheet.values.length; rowNumber += 1) {
      if (dateRows.has(rowNumber)) continue
      const business = rowHasBusinessDataAfterMetadata(sheet, rowNumber)
      if (business) {
        diagnostics.push({ dataType: 'date', rowNumber, column: business.column, message: '日期信息必须位于数据尾部，日期块后不能再出现仓库、库存或到港数量' })
      }
    }
  }

  for (let rowNumber = 3; rowNumber <= sheet.values.length; rowNumber += 1) {
    if (dateRows.has(rowNumber)) continue
    const warehouse = cellAt(sheet, rowNumber, 2)
    if (totalRowPolicy === 'ignore' && (isTotalLabel(warehouse) || isTotalLabel(cellAt(sheet, rowNumber, 1)))) continue
    const normalized = normalizeWarehouseSourceValue(warehouse)
    if (normalized) sourceWarehouses.add(normalized)
  }

  const transitDate = dates.transitDate
  return {
    public: {
      sheetId: sheet.sheetId,
      sheetName: sheet.title,
      rowCount: actualRowCount,
      sourceWarehouses: [...sourceWarehouses].sort((left, right) => left.localeCompare(right, 'en')),
      inventoryDate: dates.inventoryDate,
      transitDate,
      scheduleYear: transitDate ? getIsoWeek(transitDate).isoYear : null,
      errors: diagnostics.map((diagnostic) => ({
        message: diagnostic.message,
        ...(diagnostic.rowNumber === undefined ? {} : { rowNumber: diagnostic.rowNumber }),
        ...(diagnostic.column === undefined ? {} : { column: diagnostic.column }),
      })),
    },
    diagnostics,
    transitControls,
  }
}

function inspect(workbook: FeishuSheetsWorkbook, today: string, totalRowPolicy: InventoryImportTemplate['totalRowPolicy']): InspectedSheet[] {
  return workbook.sheets.map((sheet) => inspectSheet(sheet, today, totalRowPolicy))
}

export function inspectFeishuInventoryWorkbook(workbook: FeishuSheetsWorkbook, today?: string, totalRowPolicy: InventoryImportTemplate['totalRowPolicy'] = 'ignore'): FeishuInventoryWorkbookInspection {
  const readAt = new Date().toISOString()
  return {
    sourceUrl: workbook.sourceUrl,
    documentTitle: workbook.title,
    readAt,
    revision: workbook.revision,
    sheets: inspect(workbook, resolvedToday(today), totalRowPolicy).map((sheet) => sheet.public),
  }
}

function excelCellValue(value: unknown): string | number | boolean | null {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return null
}

async function buildExcelBuffer(
  workbook: FeishuSheetsWorkbook,
  metadataRows: Map<string, Set<number>>,
  ignoredSheets: Set<string>,
): Promise<{ buffer: Buffer, errors: FeishuInventoryWorkbookError[] }> {
  const excel = new ExcelJS.Workbook()
  const names = new Set<string>()
  const buildErrors: FeishuInventoryWorkbookError[] = []
  for (const sheet of workbook.sheets) {
    if (sheet.title.length > 31) {
      buildErrors.push({ sheetName: sheet.title, rowNumber: 0, dataType: 'source', message: '飞书工作表名称超过 Excel 支持的 31 个字符，不能无损生成导入视图' })
      continue
    }
    if (names.has(sheet.title)) {
      buildErrors.push({ sheetName: sheet.title, rowNumber: 0, dataType: 'source', message: '飞书工作表名称重复，不能无损生成导入视图' })
      continue
    }
    names.add(sheet.title)
    const output = excel.addWorksheet(sheet.title)
    const metadata = metadataRows.get(sheet.sheetId) ?? new Set<number>()
    for (let rowNumber = 1; rowNumber <= sheet.values.length; rowNumber += 1) {
      if (metadata.has(rowNumber)) continue
      const row = sheet.values[rowNumber - 1] ?? []
      for (let columnNumber = 1; columnNumber <= row.length; columnNumber += 1) {
        const value = row[columnNumber - 1]
        if (hasInvalidCellValue(value) && !ignoredSheets.has(sheet.title)) {
          // The caller already receives a source error. Never stringify a value
          // that the existing domain parser could mistake for source data.
          continue
        }
        output.getRow(rowNumber).getCell(columnNumber).value = excelCellValue(value)
      }
    }
  }
  return { buffer: Buffer.from(await excel.xlsx.writeBuffer()), errors: buildErrors }
}

function nonEmptySheet(sheet: FeishuSheetsWorkbook['sheets'][number]): boolean {
  return sheet.values.some((row) => row.some(cellHasContent))
}

export async function prepareFeishuInventoryWorkbook(
  workbook: FeishuSheetsWorkbook,
  template: InventoryImportTemplate,
  today?: string,
): Promise<PreparedFeishuInventoryWorkbook> {
  const inspected = inspect(workbook, resolvedToday(today), template.totalRowPolicy)
  const inspection: FeishuInventoryWorkbookInspection = {
    sourceUrl: workbook.sourceUrl,
    documentTitle: workbook.title,
    readAt: new Date().toISOString(),
    revision: workbook.revision,
    sheets: inspected.map((sheet) => sheet.public),
  }
  const errors: FeishuInventoryWorkbookError[] = []
  const ignoredSheets = new Set(template.ignoredSheetNames)
  const mappedProducts = new Map<string, string[]>()
  const duplicateProductIds = new Set<string>()
  const actualByName = new Map(workbook.sheets.map((sheet) => [sheet.title, sheet]))
  const metadataRows = new Map<string, Set<number>>()

  for (const [sheetName, productId] of Object.entries(template.sheetProductMappings)) {
    const names = mappedProducts.get(productId) ?? []
    names.push(sheetName)
    mappedProducts.set(productId, names)
  }
  for (const [productId, sheetNames] of mappedProducts) {
    if (sheetNames.length > 1) {
      duplicateProductIds.add(productId)
      for (const sheetName of sheetNames) {
        errors.push({ sheetName, rowNumber: 0, dataType: 'mapping', message: `产品 ${productId} 被多个工作表映射，不能确认来源日期` })
      }
    }
  }

  for (const [sheetName] of Object.entries(template.sheetProductMappings)) {
    if (ignoredSheets.has(sheetName)) {
      errors.push({ sheetName, rowNumber: 0, dataType: 'mapping', message: '同一个工作表不能同时映射产品和设为忽略' })
    }
    if (!actualByName.has(sheetName)) {
      errors.push({ sheetName, rowNumber: 0, dataType: 'mapping', message: '缺少模板要求的产品工作表' })
    }
  }

  const sources: ShipmentSheetSource[] = []
  const transitControls: PreparedFeishuInventoryWorkbook['transitControls'] = []
  for (const item of inspected) {
    const sheet = workbook.sheets.find((candidate) => candidate.sheetId === item.public.sheetId)
    if (!sheet) continue
    const rows = new Set<number>()
    for (let rowNumber = 1; rowNumber <= sheet.values.length; rowNumber += 1) {
      const label = normalizeMetadataLabel(cellAt(sheet, rowNumber, 1))
      if (label === metadataLabels.inventoryDate || label === metadataLabels.transitDate) rows.add(rowNumber)
      if (rowNumber >= 3 && template.totalRowPolicy === 'ignore'
        && (isTotalLabel(cellAt(sheet, rowNumber, 1)) || isTotalLabel(cellAt(sheet, rowNumber, 2)))) rows.add(rowNumber)
    }
    metadataRows.set(sheet.sheetId, rows)
    const productId = template.sheetProductMappings[sheet.title]
    const ignored = ignoredSheets.has(sheet.title)
    if (!productId && !ignored && nonEmptySheet(sheet)) {
      errors.push({ sheetName: sheet.title, rowNumber: 0, dataType: 'source', message: '存在模板未配置且未忽略的非空工作表，不能静默遗漏库存或在途事实' })
    }
    if (!productId || ignored) continue
    transitControls.push(...item.transitControls)
    for (const control of item.transitControls) rows.add(control.rowNumber)
    for (const diagnostic of item.diagnostics) {
      errors.push({
        sheetName: sheet.title,
        rowNumber: diagnostic.rowNumber ?? 0,
        dataType: diagnostic.dataType,
        message: diagnostic.message,
      })
    }
    if (
      !duplicateProductIds.has(productId)
      && !item.diagnostics.length
      && item.public.inventoryDate
      && item.public.transitDate
      && item.public.scheduleYear !== null
    ) {
      sources.push({
        sheetId: sheet.sheetId,
        sheetName: sheet.title,
        productId,
        inventoryDate: item.public.inventoryDate,
        transitDate: item.public.transitDate,
        scheduleYear: item.public.scheduleYear,
      })
    }
  }

  const built = await buildExcelBuffer(workbook, metadataRows, ignoredSheets)
  errors.push(...built.errors)
  return {
    inspection,
    buffer: built.buffer,
    sheetSources: sources.sort((left, right) => left.productId.localeCompare(right.productId, 'en')),
    transitControls,
    errors,
  }
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right, 'en'))
      .map(([key, child]) => [key, canonicalValue(child)]))
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return { type: 'non_finite_number', value: String(value) }
  if (value === undefined) return { type: 'undefined' }
  return value
}

export function feishuWorkbookDigest(workbook: FeishuSheetsWorkbook): string {
  const source = {
    spreadsheetToken: workbook.spreadsheetToken,
    revision: workbook.revision,
    sheets: [...workbook.sheets]
      .sort((left, right) => left.sheetId.localeCompare(right.sheetId, 'en'))
      .map((sheet) => ({
        sheetId: sheet.sheetId,
        title: sheet.title,
        hidden: sheet.hidden,
        rowCount: sheet.rowCount,
        columnCount: sheet.columnCount,
        values: canonicalValue(sheet.values),
      })),
  }
  return createHash('sha256').update(JSON.stringify(source)).digest('hex')
}
