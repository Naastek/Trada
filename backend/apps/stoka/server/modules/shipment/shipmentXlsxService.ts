import ExcelJS from 'exceljs'
import { badRequest, badRequestWithDetails, HttpError } from '../../shared/errors.js'
import { parseDateOnly } from '../../shared/dates.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import { positiveNumeric12Scale3Number, supplyCycleDay } from '../shared/inputValidation.js'
import { createShipment, updateShipment } from './shipmentService.js'
import {
  confirmXsyShipmentImport,
  isXsyWorkbook,
  previewXsyShipmentImportResponse,
} from './shipmentXsyImportService.js'

const arrivalWeekHeader = '预计到港周数'
const etaPodHeader = 'ETA POD'
const headers = [
  '船期编号',
  '到港港口',
  '目标仓库',
  '产品名称',
  '数量吨',
  '预计到港日期',
  '可能延迟到港天数',
  '海关抽检查验天数',
  '清关时间天数',
  'CIQ 发证过程天数',
  '港口运输入仓天数',
  '备注',
] as const
const templateHeaders = [
  '船期编号',
  '到港港口',
  '目标仓库',
  '产品名称',
  '数量吨',
  '预计到港日期',
  arrivalWeekHeader,
  '可能延迟到港天数',
  '海关抽检查验天数',
  '清关时间天数',
  'CIQ 发证过程天数',
  '港口运输入仓天数',
  '备注',
] as const
const productIdHeader = '产品系统ID'
const optionSheetName = '船期安排选项'
const templateEditableRows = 200

type HeaderName = (typeof headers)[number] | typeof arrivalWeekHeader | typeof etaPodHeader

type ProductMaster = {
  id: string
  product_name: string
  product_code: string
}

type WarehouseMaster = {
  id: string
  warehouse_name: string
  warehouse_code: string
  port_name: string
}

type ShipmentMaster = {
  id: string
  shipment_code: string
  product_id: string
  product_code: string
  target_warehouse_id: string
  warehouse_name: string
  eta: string | Date | null
}

type ExistingShipmentRow = ShipmentMaster & {
  product_name: string
  quantity_ton: string
  origin: string | null
  destination_port: string
  arrival_delay_days: number
  customs_days: number
  customs_inspection_days: number
  ciq_days: number
  port_to_warehouse_days: number
  remark: string | null
}

type ParsedRow = {
  rowNumber: number
  existingId: string | null
  mode: 'create' | 'update'
  shipmentCode: string
  origin: string
  destinationPort: string
  product: ProductMaster
  warehouse: WarehouseMaster
  quantityTon: number
  eta: string
  arrivalDelayDays: number | null
  customsDays: number | null
  customsInspectionDays: number | null
  ciqDays: number | null
  portToWarehouseDays: number | null
  remark: string
}

type RowError = {
  rowNumber: number
  message: string
}

type ImportSummary = {
  totalRows: number
  importRows: number
  createRows: number
  updateRows: number
  skippedRows: number
  errorRows: number
}

export type ShipmentImportPreview = {
  summary: ImportSummary
  errors: RowError[]
  rows: Array<{
    rowNumber: number
    mode: 'create' | 'update'
    shipmentCode: string
    warehouseName: string
    productName: string
    eta: string
    quantityTon: string
  }>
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

function cellText(cell: ExcelJS.Cell): string {
  const value = cell.value
  if (value === undefined || value === null) return ''
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') return value.text.trim()
    if ('result' in value && value.result !== undefined && value.result !== null) return String(value.result).trim()
    if ('formula' in value) return ''
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('').trim()
    }
  }
  return String(value).trim()
}

function dateText(value: unknown): string | null {
  return parseDateOnly(value)
}

function optionalDate(cell: ExcelJS.Cell): string | null | 'invalid' {
  if (cell.value === undefined || cell.value === null || cell.value === '') return null
  return dateText(cell.value) ?? 'invalid'
}

function isoWeekStartDate(year: number): Date {
  const jan4 = new Date(Date.UTC(year, 0, 4))
  const day = jan4.getUTCDay() || 7
  jan4.setUTCDate(jan4.getUTCDate() - day + 1)
  return jan4
}

function addUtcDays(date: Date, days: number): Date {
  const next = new Date(date)
  next.setUTCDate(next.getUTCDate() + days)
  return next
}

function formatUtcDate(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function isoWeeksInYear(year: number): number {
  const start = isoWeekStartDate(year)
  const nextStart = isoWeekStartDate(year + 1)
  return Math.round((nextStart.getTime() - start.getTime()) / (7 * 24 * 60 * 60 * 1000))
}

function parseArrivalWeek(value: string): string | null {
  const match = value.trim().toUpperCase().match(/^(\d{4})W(\d{1,2})$/)
  if (!match) return null
  const year = Number(match[1])
  const week = Number(match[2])
  if (!Number.isInteger(year) || !Number.isInteger(week) || week < 1 || week > isoWeeksInYear(year)) return null
  return formatUtcDate(addUtcDays(isoWeekStartDate(year), (week - 1) * 7 + 6))
}

function optionalArrivalWeek(cell: ExcelJS.Cell): string | null | 'invalid' {
  const text = cellText(cell)
  if (!text) return null
  return parseArrivalWeek(text) ?? 'invalid'
}

type ParsedCellNumber = { value: number | null; error: string | null }

function positiveQuantity(cell: ExcelJS.Cell): ParsedCellNumber {
  const text = cellText(cell)
  if (!text) return { value: null, error: null }
  try {
    return { value: positiveNumeric12Scale3Number(text, '数量吨'), error: null }
  } catch (error) {
    return { value: null, error: error instanceof HttpError ? error.message : '数量吨必须是大于 0 的数字' }
  }
}

function nonNegativeInteger(cell: ExcelJS.Cell): ParsedCellNumber {
  const text = cellText(cell)
  if (!text) return { value: null, error: null }
  try {
    return { value: supplyCycleDay(text, '周期天数'), error: null }
  } catch (error) {
    return { value: null, error: error instanceof HttpError ? error.message : '周期天数必须是 0-365 的整数' }
  }
}

function shipmentDate(value: string | Date | null): string {
  return dateText(value) ?? ''
}

function productIdKey(productId: string) {
  return productId.trim()
}

function sheetRange(column: string, lastRow: number): string {
  return `'${optionSheetName}'!$${column}$2:$${column}$${lastRow}`
}

function portToWarehouseFormula(rowNumber: number, lastOptionRow: number): string {
  return `IFERROR(VLOOKUP(B${rowNumber},'${optionSheetName}'!$A$2:$B$${lastOptionRow},2,FALSE),"")`
}

function applyListValidation(cell: ExcelJS.Cell, formula: string) {
  cell.dataValidation = {
    type: 'list',
    allowBlank: true,
    formulae: [formula],
    showErrorMessage: true,
    errorStyle: 'error',
    errorTitle: '无效选项',
    error: '请从下拉列表选择',
  }
}

async function getMasters(pool: Queryable) {
  const [products, warehouses, shipments] = await Promise.all([
    pool.query<ProductMaster>(
      `select id, product_name, product_code
       from products
       where status = 'active'
       order by product_code`,
    ),
    pool.query<WarehouseMaster>(
      `select id, warehouse_name, warehouse_code, port_name
       from warehouses
       where status = 'active'
       order by warehouse_code`,
    ),
    pool.query<ExistingShipmentRow>(
      `select s.*,
              p.product_name,
              p.product_code,
              w.warehouse_name
       from shipments s
       join products p on p.id = s.product_id
       join warehouses w on w.id = s.target_warehouse_id
       where s.status not in ('cancelled', 'deleted')
       order by s.updated_at desc, s.id desc`,
    ),
  ])
  return {
    products: products.rows,
    warehouses: warehouses.rows,
    shipments: shipments.rows,
  }
}

export async function createShipmentTemplateWorkbook(pool: Queryable): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('船期安排')
  sheet.addRow([...templateHeaders])
  sheet.getRow(1).getCell(templateHeaders.length + 1).value = productIdHeader
  const { shipments, warehouses, products } = await getMasters(pool)
  const optionsSheet = workbook.addWorksheet(optionSheetName)
  optionsSheet.addRow(['到港港口', '目标仓库', '产品名称'])
  const maxOptionRows = Math.max(warehouses.length, products.length)
  for (let index = 0; index < maxOptionRows; index += 1) {
    const warehouse = warehouses[index]
    const product = products[index]
    optionsSheet.addRow([warehouse?.port_name ?? '', warehouse?.warehouse_name ?? '', product?.product_name ?? ''])
  }
  optionsSheet.columns.forEach((column) => {
    column.width = 18
  })
  optionsSheet.state = 'veryHidden'
  const lastWarehouseOptionRow = Math.max(2, warehouses.length + 1)
  const lastProductOptionRow = Math.max(2, products.length + 1)
  for (const row of shipments) {
    sheet.addRow([
      row.shipment_code,
      row.destination_port,
      row.warehouse_name,
      row.product_name,
      row.quantity_ton,
      shipmentDate(row.eta),
      '',
      row.arrival_delay_days,
      row.customs_inspection_days,
      row.customs_days,
      row.ciq_days,
      row.port_to_warehouse_days,
      row.remark ?? '',
      row.product_id,
    ])
  }
  const maxTemplateRow = Math.max(templateEditableRows, shipments.length + 1)
  for (let rowNumber = 2; rowNumber <= maxTemplateRow; rowNumber += 1) {
    const portCell = sheet.getCell(rowNumber, 2)
    const warehouseCell = sheet.getCell(rowNumber, 3)
    const productCell = sheet.getCell(rowNumber, 4)
    applyListValidation(portCell, sheetRange('A', lastWarehouseOptionRow))
    applyListValidation(warehouseCell, sheetRange('B', lastWarehouseOptionRow))
    applyListValidation(productCell, sheetRange('C', lastProductOptionRow))
    warehouseCell.value = {
      formula: portToWarehouseFormula(rowNumber, lastWarehouseOptionRow),
      result: rowNumber <= shipments.length + 1 ? String(sheet.getCell(rowNumber, 3).value ?? '') : '',
    }
  }
  sheet.columns.forEach((column) => {
    column.width = 18
  })
  sheet.getColumn(1).width = 22
  sheet.getColumn(7).width = 16
  sheet.getColumn(8).width = 18
  sheet.getColumn(10).width = 20
  sheet.getColumn(11).width = 20
  sheet.getColumn(12).width = 20
  sheet.getColumn(templateHeaders.length + 1).hidden = true
  sheet.getRow(1).font = { bold: true }
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

async function parseWorkbook(pool: Queryable, buffer: Buffer): Promise<{
  summary: ImportSummary
  errors: RowError[]
  parsedRows: ParsedRow[]
}> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0])
  const sheet = workbook.worksheets[0]
  if (!sheet) badRequest('船期安排模板没有工作表')

  const { products, warehouses, shipments } = await getMasters(pool)
  const productByName = new Map<string, ProductMaster>()
  const productById = new Map<string, ProductMaster>()
  const ambiguousProductNames = new Set<string>()
  for (const product of products) {
    const name = product.product_name.trim()
    if (productByName.has(name)) ambiguousProductNames.add(name)
    productByName.set(name, product)
    productById.set(productIdKey(product.id), product)
  }
  const warehouseByName = new Map(warehouses.map((row) => [row.warehouse_name.trim(), row]))
  const warehousesByPort = new Map<string, WarehouseMaster[]>()
  for (const warehouse of warehouses) {
    const port = warehouse.port_name.trim()
    warehousesByPort.set(port, [...(warehousesByPort.get(port) ?? []), warehouse])
  }
  const shipmentByCode = new Map(shipments.map((row) => [row.shipment_code.trim(), row]))

  const headerMap = new Map<HeaderName, number>()
  let productIdColumn: number | null = null
  const unknownHeaders: string[] = []
  sheet.getRow(1).eachCell((cell, columnNumber) => {
    const text = cellText(cell)
    if (!text) return
    if ((headers as readonly string[]).includes(text)) {
      headerMap.set(text as HeaderName, columnNumber)
    } else if (text === arrivalWeekHeader || text === etaPodHeader) {
      headerMap.set(text, columnNumber)
    } else if (text === productIdHeader) {
      productIdColumn = columnNumber
    } else {
      unknownHeaders.push(text)
    }
  })
  const missingHeaders = headers.filter((header) => {
    if (header === '预计到港日期' && headerMap.has(etaPodHeader)) return false
    return !headerMap.has(header)
  })
  if (missingHeaders.length || unknownHeaders.length) {
    badRequestWithDetails('船期安排模板列名不正确', { missingHeaders, unknownHeaders })
  }

  const errors: RowError[] = []
  const parsedRows: ParsedRow[] = []
  const seenShipmentCodes = new Set<string>()
  let totalRows = 0
  let skippedRows = 0

  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber)
    const shipmentCode = cellText(row.getCell(headerMap.get('船期编号') ?? 1))
    const origin = '印尼'
    const destinationPort = cellText(row.getCell(headerMap.get('到港港口') ?? 2))
    const targetWarehouseName = cellText(row.getCell(headerMap.get('目标仓库') ?? 3))
    const productName = cellText(row.getCell(headerMap.get('产品名称') ?? 4))
    const quantityTonResult = positiveQuantity(row.getCell(headerMap.get('数量吨') ?? 5))
    const quantityTon = quantityTonResult.value
    const etaColumn = headerMap.get('预计到港日期')
    const eta = etaColumn ? optionalDate(row.getCell(etaColumn)) : null
    const etaWeekColumn = headerMap.get(arrivalWeekHeader)
    const etaFromWeek = etaWeekColumn ? optionalArrivalWeek(row.getCell(etaWeekColumn)) : null
    const etaPodColumn = headerMap.get(etaPodHeader)
    const etaPod = etaPodColumn ? optionalDate(row.getCell(etaPodColumn)) : null
    const arrivalDelayDaysResult = nonNegativeInteger(row.getCell(headerMap.get('可能延迟到港天数') ?? 7))
    const customsInspectionDaysResult = nonNegativeInteger(row.getCell(headerMap.get('海关抽检查验天数') ?? 8))
    const customsDaysResult = nonNegativeInteger(row.getCell(headerMap.get('清关时间天数') ?? 9))
    const ciqDaysResult = nonNegativeInteger(row.getCell(headerMap.get('CIQ 发证过程天数') ?? 10))
    const portToWarehouseDaysResult = nonNegativeInteger(row.getCell(headerMap.get('港口运输入仓天数') ?? 11))
    const arrivalDelayDays = arrivalDelayDaysResult.value
    const customsInspectionDays = customsInspectionDaysResult.value
    const customsDays = customsDaysResult.value
    const ciqDays = ciqDaysResult.value
    const portToWarehouseDays = portToWarehouseDaysResult.value
    const remark = cellText(row.getCell(headerMap.get('备注') ?? 12))
    const productId = productIdColumn ? cellText(row.getCell(productIdColumn)) : ''

    if (
      !shipmentCode &&
      !destinationPort &&
      !targetWarehouseName &&
      !productName &&
      quantityTon === null &&
      eta === null &&
      etaFromWeek === null &&
      etaPod === null &&
      arrivalDelayDays === null &&
      customsDays === null &&
      customsInspectionDays === null &&
      ciqDays === null &&
      portToWarehouseDays === null &&
      !remark
    ) {
      skippedRows += 1
      continue
    }
    totalRows += 1

    const productByHiddenId = productId ? productById.get(productIdKey(productId)) : null
    if (productId && !productByHiddenId) {
      errors.push({ rowNumber, message: '产品系统标识不属于系统启用产品' })
      continue
    }
    if (productByHiddenId && productName && productByHiddenId.product_name.trim() !== productName.trim()) {
      errors.push({ rowNumber, message: '产品系统标识与产品名称不匹配' })
      continue
    }
    const product = productByHiddenId ?? productByName.get(productName)
    if (!product) {
      errors.push({ rowNumber, message: '产品名称不属于系统启用产品' })
      continue
    }
    if (!productByHiddenId && ambiguousProductNames.has(productName)) {
      errors.push({ rowNumber, message: '系统存在重复产品名称，请联系管理员修复产品名称后再导入' })
      continue
    }
    let warehouse: WarehouseMaster | undefined
    if (targetWarehouseName) {
      warehouse = warehouseByName.get(targetWarehouseName)
      if (!warehouse) {
        errors.push({ rowNumber, message: '目标仓库不属于系统启用仓库' })
        continue
      }
    } else if (destinationPort) {
      const warehousesForPort = warehousesByPort.get(destinationPort.trim()) ?? []
      if (warehousesForPort.length === 1) {
        warehouse = warehousesForPort[0]
      } else if (warehousesForPort.length > 1) {
        errors.push({ rowNumber, message: '到港港口匹配多个仓库，请填写目标仓库' })
        continue
      } else {
        errors.push({ rowNumber, message: '到港港口不属于系统启用仓库港口' })
        continue
      }
    } else {
      errors.push({ rowNumber, message: '请填写到港港口或目标仓库' })
      continue
    }
    if (destinationPort && destinationPort.trim() !== warehouse.port_name.trim()) {
      errors.push({ rowNumber, message: '到港港口与目标仓库不匹配' })
      continue
    }
    if (quantityTonResult.error || quantityTon === null) {
      errors.push({ rowNumber, message: quantityTonResult.error ?? '数量吨必须是大于 0 的数字' })
      continue
    }
    if (etaPod === 'invalid') {
      errors.push({ rowNumber, message: 'ETA POD 格式必须是有效日期' })
      continue
    }
    if (etaPod === null) {
      if (eta === 'invalid') {
        errors.push({ rowNumber, message: '预计到港日期格式必须正确' })
        continue
      }
      if (etaFromWeek === 'invalid') {
        errors.push({ rowNumber, message: '预计到港周数格式必须是 YYYYWww，例如 2026W30' })
        continue
      }
      if (etaWeekColumn) {
        if (eta === null && etaFromWeek === null) {
          errors.push({ rowNumber, message: '预计到港日期和预计到港周数必须二选一填写' })
          continue
        }
        if (eta !== null && etaFromWeek !== null) {
          errors.push({ rowNumber, message: '预计到港日期和预计到港周数只能填写一个' })
          continue
        }
      } else if (eta === null) {
        errors.push({ rowNumber, message: '预计到港日期必填且格式必须正确' })
        continue
      }
    }
    const resolvedEta = etaPod ?? eta ?? etaFromWeek
    if (!resolvedEta) {
      errors.push({ rowNumber, message: '预计到港日期必填且格式必须正确' })
      continue
    }
    const timingError = [
      arrivalDelayDaysResult,
      customsInspectionDaysResult,
      customsDaysResult,
      ciqDaysResult,
      portToWarehouseDaysResult,
    ].find((result) => result.error)?.error
    if (timingError) {
      errors.push({ rowNumber, message: timingError })
      continue
    }

    const existingByCode = shipmentCode ? shipmentByCode.get(shipmentCode) : null
    const existingId = existingByCode?.id ?? null
    if (shipmentCode) {
      if (seenShipmentCodes.has(shipmentCode)) {
        errors.push({ rowNumber, message: '船期编号在模板中重复出现' })
        continue
      }
      seenShipmentCodes.add(shipmentCode)
    }

    parsedRows.push({
      rowNumber,
      existingId,
      mode: existingId ? 'update' : 'create',
      shipmentCode,
      origin,
      destinationPort: destinationPort || warehouse.port_name,
      product,
      warehouse,
      quantityTon,
      eta: resolvedEta,
      arrivalDelayDays,
      customsDays,
      customsInspectionDays,
      ciqDays,
      portToWarehouseDays,
      remark,
    })
  }

  return {
    summary: {
      totalRows,
      importRows: parsedRows.length,
      createRows: parsedRows.filter((row) => row.mode === 'create').length,
      updateRows: parsedRows.filter((row) => row.mode === 'update').length,
      skippedRows,
      errorRows: errors.length,
    },
    errors,
    parsedRows,
  }
}

function payload(row: ParsedRow) {
  return {
    shipmentCode: row.shipmentCode,
    origin: row.origin,
    destinationPort: row.destinationPort,
    targetWarehouseId: row.warehouse.id,
    productId: row.product.id,
    quantityTon: row.quantityTon,
    eta: row.eta,
    arrivalDelayDays: row.arrivalDelayDays ?? undefined,
    customsDays: row.customsDays ?? undefined,
    customsInspectionDays: row.customsInspectionDays ?? undefined,
    ciqDays: row.ciqDays ?? undefined,
    portToWarehouseDays: row.portToWarehouseDays ?? undefined,
    remark: row.remark,
  }
}

function previewRow(row: ParsedRow) {
  return {
    rowNumber: row.rowNumber,
    mode: row.mode,
    shipmentCode: row.shipmentCode,
    warehouseName: row.warehouse.warehouse_name,
    productName: row.product.product_name,
    eta: row.eta,
    quantityTon: row.quantityTon.toFixed(3),
  }
}

export async function previewShipmentImport(
  pool: Queryable,
  buffer: Buffer,
  options: { scope?: unknown } = {},
): Promise<ShipmentImportPreview | Record<string, unknown>> {
  if (await isXsyWorkbook(buffer)) return previewXsyShipmentImportResponse(pool, buffer, options)
  const parsed = await parseWorkbook(pool, buffer)
  return {
    summary: parsed.summary,
    errors: parsed.errors,
    rows: parsed.parsedRows.map(previewRow),
  }
}

export async function confirmShipmentImport(
  pool: Queryable,
  userId: string | undefined,
  buffer: Buffer,
  options: { mappingRevision?: unknown; scope?: unknown } = {},
) {
  if (await isXsyWorkbook(buffer)) return confirmXsyShipmentImport(pool, userId, buffer, options)
  const parsed = await parseWorkbook(pool, buffer)
  if (parsed.errors.length) {
    badRequestWithDetails('船期安排数据文件存在错误', { summary: parsed.summary, errors: parsed.errors })
  }

  await withTransaction(pool, async (client) => {
    for (const row of parsed.parsedRows) {
      if (row.existingId) {
        await updateShipment(client, userId, row.existingId, payload(row))
      } else {
        await createShipment(client, userId, payload(row))
      }
    }
  })

  return {
    summary: parsed.summary,
    rows: parsed.parsedRows.map(previewRow),
  }
}
