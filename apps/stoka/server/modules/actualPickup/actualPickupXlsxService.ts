import ExcelJS from 'exceljs'
import { badRequest, badRequestWithDetails } from '../../shared/errors.js'
import { addDays, parseDateOnly } from '../../shared/dates.js'
import { toFixedTon } from '../../shared/numbers.js'
import { boxQtyToTon } from '../../shared/quantity.js'
import type { Queryable, TransactionCapable } from '../../shared/types.js'
import { createCustomerOrder } from './actualPickupService.js'
import { logOperation } from '../operationLog/operationLogService.js'

const headers = ['客户', '仓库名称', 'SKU 名称', '到货DC', '出库日期', '到货日期', '订单箱数', '订单吨数', '备注'] as const
const legacyProductCodeHeader = 'SKU 编码'
const legacyProductIdHeader = '产品系统ID'
const importSource = 'xlsx_import'
const templateRowsPerWarehouseSku = 14

type HeaderKey = 'customer' | 'warehouseName' | 'product' | 'arrivalDc' | 'outboundDate' | 'arrivalDate' | 'boxQty' | 'qtyTon' | 'remark'
type ProductColumnMode = 'name' | 'code'

type CustomerIdentity = {
  id: string
  customer_code: string
  customer_name: string
}

type MasterRow = {
  customer_id: string
  customer_code: string
  customer_name: string
  warehouse_id: string
  warehouse_name: string
  product_id: string
  product_name: string
  product_code: string
  box_conversion_rate: string
}

type ParsedRow = {
  rowNumber: number
  key: string
  master: MasterRow
  outboundDate: string
  qtyTon: number
  remark: string
  overwriteCount: number
}

type RowError = {
  rowNumber: number
  message: string
}

type ImportSummary = {
  totalRows: number
  importRows: number
  overwriteRows: number
  skippedRows: number
  errorRows: number
}

export type ActualPickupImportPreview = {
  summary: ImportSummary
  errors: RowError[]
  rows: Array<{
    rowNumber: number
    customerName: string
    warehouseName: string
    productName: string
    outboundDate: string
    qtyTon: string
    overwriteCount: number
    remark: string
  }>
}

function canConnect(pool: Queryable): pool is Queryable & TransactionCapable {
  return typeof (pool as Partial<TransactionCapable>).connect === 'function'
}

async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!canConnect(pool)) return work(pool)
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
  const value = resolvedCellValue(cell)
  if (value === undefined || value === null) return ''
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') return value.text.trim()
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('').trim()
    }
  }
  return String(value).trim()
}

function resolvedCellValue(cell: ExcelJS.Cell): unknown {
  const value = cell.value
  if (value && typeof value === 'object' && 'result' in value && value.result !== undefined && value.result !== null) {
    return value.result
  }
  return value
}

function excelSerialDate(value: number): string | null {
  if (!Number.isFinite(value) || value < 30_000 || value > 60_000) return null
  const timestamp = Math.round((value - 25_569) * 86_400_000)
  const parsed = new Date(timestamp)
  if (Number.isNaN(parsed.valueOf())) return null
  return parsed.toISOString().slice(0, 10)
}

function dateText(value: unknown): string | null {
  const parsed = parseDateOnly(value)
  if (parsed) return parsed
  if (typeof value === 'number') return excelSerialDate(value)
  return null
}

function dateValue(cell: ExcelJS.Cell | null): string | null {
  if (!cell) return null
  return dateText(resolvedCellValue(cell))
}

function quantityValue(cell: ExcelJS.Cell): number | null | 'invalid' {
  const raw = resolvedCellValue(cell)
  if (raw === undefined || raw === null || raw === '') return null
  const text = cellText(cell)
  if (!text) return null
  const parsed = Number(text)
  if (!Number.isFinite(parsed) || parsed <= 0) return 'invalid'
  return parsed
}

function boxQtyValue(cell: ExcelJS.Cell): number | null | 'invalid' {
  const value = quantityValue(cell)
  if (value === null || value === 'invalid') return value
  const rounded = Math.round(value)
  if (Math.abs(value - rounded) > 1e-6) return 'invalid'
  return rounded
}

function mergeRemarks(left: string, right: string) {
  if (!right) return left
  if (!left) return right
  const parts = [...left.split('；'), right].map((part) => part.trim()).filter(Boolean)
  return Array.from(new Set(parts)).join('；')
}

function masterKey(warehouseName: string, productText: string) {
  return `${warehouseName.trim()}\u0000${productText.trim()}`
}

function masterProductIdKey(warehouseName: string, productId: string) {
  return `${warehouseName.trim()}\u0000${productId.trim()}`
}

function rowKey(master: MasterRow, outboundDate: string) {
  return `${master.customer_id}\u0000${master.warehouse_id}\u0000${master.product_id}\u0000${outboundDate}`
}

function normalizedCustomerText(value: string) {
  return value.trim().replace(/\s+/g, '')
}

function customerIdentityValues(customer: CustomerIdentity) {
  return [customer.id, customer.customer_code, customer.customer_name].map(normalizedCustomerText).filter(Boolean)
}

function exactlyMatchesCustomer(text: string, customer: CustomerIdentity) {
  return customerIdentityValues(customer).includes(text)
}

function resolveCustomerText(value: string, customers: CustomerIdentity[]): CustomerIdentity | null {
  const text = normalizedCustomerText(value)
  if (!text) return null

  const exactMatches = customers.filter((customer) => exactlyMatchesCustomer(text, customer))
  if (exactMatches.length === 1) return exactMatches[0]
  if (exactMatches.length > 1) return null

  if (text.length < 2) return null
  const partialMatches = customers.filter((customer) => {
    const customerName = normalizedCustomerText(customer.customer_name)
    return customerName.includes(text) || text.includes(customerName)
  })
  return partialMatches.length === 1 ? partialMatches[0] : null
}

async function getCustomerIdentity(pool: Queryable, customerId: string): Promise<CustomerIdentity> {
  const result = await pool.query<CustomerIdentity>(
    `select id, customer_code, customer_name
     from customers
     where id = $1`,
    [customerId],
  )
  const customer = result.rows[0]
  if (!customer) badRequest('客户不存在')
  return customer
}

async function listCustomerIdentities(pool: Queryable): Promise<CustomerIdentity[]> {
  const result = await pool.query<CustomerIdentity>(
    `select id, customer_code, customer_name
     from customers
     order by customer_code`,
  )
  return result.rows
}

async function getMasterRows(pool: Queryable, customerId: string): Promise<MasterRow[]> {
  const result = await pool.query<MasterRow>(
    `select c.id as customer_id,
            c.customer_code,
            c.customer_name,
            w.id as warehouse_id,
            w.warehouse_name,
            p.id as product_id,
            p.product_name,
            p.product_code,
            p.box_conversion_rate
     from product_customer_bindings pcb
     join customers c on c.id = pcb.customer_id
     join products p on p.id = pcb.product_id and p.status = 'active'
     join warehouses w on true
     where w.status = 'active'
       and c.id = $1
     order by c.customer_code, w.warehouse_code, p.product_code`,
    [customerId],
  )
  return result.rows
}

export async function createActualPickupTemplateWorkbook(pool: Queryable, customerId: string): Promise<Buffer> {
  const customer = await getCustomerIdentity(pool, customerId)
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户订单')
  sheet.addRow([...headers])
  for (const row of await getMasterRows(pool, customerId)) {
    for (let index = 0; index < templateRowsPerWarehouseSku; index += 1) {
      const orderRow = sheet.addRow([
        customer.customer_name,
        row.warehouse_name,
        row.product_name,
        '',
        '',
        '',
        '',
        '',
        '',
      ])
      orderRow.getCell(5).value = { formula: `IF(F${orderRow.number}="","",F${orderRow.number}-1)` }
      orderRow.getCell(8).value = { formula: `IF(G${orderRow.number}="","",G${orderRow.number}/${Number(row.box_conversion_rate) || 1})` }
    }
  }
  sheet.columns.forEach((column) => {
    column.width = 18
  })
  sheet.getColumn(4).width = 14
  sheet.getColumn(5).numFmt = 'yyyy-mm-dd'
  sheet.getColumn(6).numFmt = 'yyyy-mm-dd'
  sheet.getColumn(7).numFmt = '0'
  sheet.getColumn(8).numFmt = '0.000'
  sheet.getRow(1).font = { bold: true }

  const instructions = workbook.addWorksheet('填写说明')
  instructions.addRows([
    ['字段', '说明'],
    ['客户', '系统会校验客户必须与上传页面当前选择的客户一致。'],
    ['SKU 名称', '使用模板预填的 SKU 名称，不需要填写 SKU 编码或系统 ID。'],
    ['到货DC', '仅作为线下录入参考，系统导入时不读取。'],
    ['到货日期', '一行代表一个到货日期；系统按到货日期减 1 天作为出库日期。'],
    ['出库日期', '模板内用于辅助检查，导入时由系统按到货日期重新计算。'],
    ['订单箱数', '辅助填写字段；订单吨数为空时，系统按 SKU 箱规换算吨数。'],
    ['订单吨数', '优先计算字段；填写后系统优先使用订单吨数。'],
    ['空行', '没有用到的预留行保持到货日期和订单吨数为空即可，上传时会自动跳过。'],
    ['覆盖规则', '确认上传时会按客户、仓库、SKU、出库日期覆盖同键旧订单。'],
  ])
  instructions.columns = [{ width: 14 }, { width: 76 }]
  instructions.getRow(1).font = { bold: true }

  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

async function getOverwriteCount(pool: Queryable, row: ParsedRow): Promise<number> {
  const result = await pool.query<{ count: number }>(
    `select count(*)::int as count
     from actual_pickups
     where customer_id = $1
       and warehouse_id = $2
       and product_id = $3
       and outbound_date = $4
       and status = 'posted'`,
    [row.master.customer_id, row.master.warehouse_id, row.master.product_id, row.outboundDate],
  )
  return Number(result.rows[0]?.count ?? 0)
}

async function parseWorkbook(pool: Queryable, customerId: string, buffer: Buffer): Promise<{
  summary: ImportSummary
  errors: RowError[]
  parsedRows: ParsedRow[]
}> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0])
  const sheet = workbook.worksheets[0]
  if (!sheet) badRequest('客户订单模板没有工作表')

  const selectedCustomer = await getCustomerIdentity(pool, customerId)
  const allCustomers = await listCustomerIdentities(pool)
  const masterRows = await getMasterRows(pool, customerId)
  const mastersByName = new Map<string, MasterRow>()
  const mastersByCode = new Map<string, MasterRow>()
  const mastersByProductId = new Map<string, MasterRow>()
  const ambiguousNameKeys = new Set<string>()
  const ambiguousCodeKeys = new Set<string>()
  for (const row of masterRows) {
    const nameKey = masterKey(row.warehouse_name, row.product_name)
    const codeKey = masterKey(row.warehouse_name, row.product_code)
    if (mastersByName.has(nameKey)) ambiguousNameKeys.add(nameKey)
    if (mastersByCode.has(codeKey)) ambiguousCodeKeys.add(codeKey)
    mastersByName.set(nameKey, row)
    mastersByCode.set(codeKey, row)
    mastersByProductId.set(masterProductIdKey(row.warehouse_name, row.product_id), row)
  }
  const headerMap = new Map<HeaderKey, number>()
  const productColumn = { mode: 'name' as ProductColumnMode }
  let productIdColumn: number | null = null
  const unknownHeaders: string[] = []
  sheet.getRow(1).eachCell((cell, columnNumber) => {
    const text = cellText(cell)
    if (!text) return
    if (text === '客户') {
      headerMap.set('customer', columnNumber)
    } else if (text === '仓库名称') {
      headerMap.set('warehouseName', columnNumber)
    } else if (text === 'SKU 名称') {
      headerMap.set('product', columnNumber)
      productColumn.mode = 'name'
    } else if (text === legacyProductCodeHeader && !headerMap.has('product')) {
      headerMap.set('product', columnNumber)
      productColumn.mode = 'code'
    } else if (text === legacyProductIdHeader) {
      productIdColumn = columnNumber
    } else if (text === '到货DC') {
      headerMap.set('arrivalDc', columnNumber)
    } else if (text === '出库日期' || text === '出货日期') {
      headerMap.set('outboundDate', columnNumber)
    } else if (text === '到货日期') {
      headerMap.set('arrivalDate', columnNumber)
    } else if (text === '订单箱数') {
      headerMap.set('boxQty', columnNumber)
    } else if (text === '订单吨数') {
      headerMap.set('qtyTon', columnNumber)
    } else if (text === '备注') {
      headerMap.set('remark', columnNumber)
    } else {
      unknownHeaders.push(text)
    }
  })

  const missingHeaders: string[] = []
  if (!headerMap.has('customer')) missingHeaders.push('客户')
  if (!headerMap.has('warehouseName')) missingHeaders.push('仓库名称')
  if (!headerMap.has('product')) missingHeaders.push('SKU 名称')
  if (!headerMap.has('arrivalDate') && !headerMap.has('outboundDate')) missingHeaders.push('到货日期')
  if (!headerMap.has('qtyTon') && !headerMap.has('boxQty')) missingHeaders.push('订单吨数')
  if (missingHeaders.length || unknownHeaders.length) {
    badRequestWithDetails('客户订单模板列名不正确', { missingHeaders, unknownHeaders })
  }

  const errors: RowError[] = []
  const parsedRows: ParsedRow[] = []
  const parsedRowsByKey = new Map<string, ParsedRow>()
  let totalRows = 0
  let skippedRows = 0

  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber)
    const customerText = cellText(row.getCell(headerMap.get('customer') ?? 1))
    const warehouseName = cellText(row.getCell(headerMap.get('warehouseName') ?? 1))
    const productText = cellText(row.getCell(headerMap.get('product') ?? 2))
    const arrivalDateColumn = headerMap.get('arrivalDate')
    const outboundDateColumn = headerMap.get('outboundDate')
    const qtyTonColumn = headerMap.get('qtyTon')
    const boxQtyColumn = headerMap.get('boxQty')
    const arrivalDate = arrivalDateColumn ? dateValue(row.getCell(arrivalDateColumn)) : null
    const explicitOutboundDate = outboundDateColumn ? dateValue(row.getCell(outboundDateColumn)) : null
    const outboundDate = arrivalDate ? addDays(arrivalDate, -1) : explicitOutboundDate
    const qtyTon = qtyTonColumn ? quantityValue(row.getCell(qtyTonColumn)) : null
    const boxQty = boxQtyColumn ? boxQtyValue(row.getCell(boxQtyColumn)) : null
    const remark = headerMap.has('remark') ? cellText(row.getCell(headerMap.get('remark') ?? 5)) : ''
    const productId = productIdColumn ? cellText(row.getCell(productIdColumn)) : ''
    const productColumnMode = productColumn.mode
    const productLabel = productColumnMode === 'code' ? 'SKU 编码' : 'SKU 名称'

    if (!customerText && !warehouseName && !productText && !outboundDate && qtyTon === null && boxQty === null && !remark) {
      continue
    }
    if ((customerText || warehouseName || productText) && !outboundDate && (qtyTon === null || qtyTon === 'invalid')) {
      skippedRows += 1
      continue
    }
    totalRows += 1

    if (!customerText) {
      errors.push({ rowNumber, message: '客户必填' })
      continue
    }
    const matchedCustomer = resolveCustomerText(customerText, allCustomers)
    if (matchedCustomer?.id !== selectedCustomer.id) {
      errors.push({ rowNumber, message: '客户与当前选择客户不匹配' })
      continue
    }

    const lookupKey = masterKey(warehouseName, productText)
    const masterById = productId ? mastersByProductId.get(masterProductIdKey(warehouseName, productId)) : null
    if (productId && !masterById) {
      errors.push({ rowNumber, message: '产品系统标识不属于当前客户可用主数据' })
      continue
    }
    if (
      masterById
      && productText
      && (productColumnMode === 'code' ? masterById.product_code.trim() : masterById.product_name.trim()) !== productText.trim()
    ) {
      errors.push({ rowNumber, message: `产品系统标识与 ${productLabel} 不匹配` })
      continue
    }
    const masterMap = productColumnMode === 'code' ? mastersByCode : mastersByName
    const ambiguousKeys = productColumnMode === 'code' ? ambiguousCodeKeys : ambiguousNameKeys
    const master = masterById ?? masterMap.get(lookupKey)
    if (!master) {
      errors.push({ rowNumber, message: `仓库或 ${productLabel} 不属于当前客户可用主数据` })
      continue
    }
    if (!masterById && ambiguousKeys.has(lookupKey)) {
      errors.push({ rowNumber, message: `当前客户存在重复 ${productLabel}，请联系管理员修复 ${productLabel} 后再导入` })
      continue
    }
    if (!outboundDate) {
      errors.push({ rowNumber, message: '出货日期必填且格式必须正确' })
      continue
    }
    if (qtyTon === null && boxQty === null) {
      skippedRows += 1
      continue
    }
    if (qtyTon === 'invalid' && (boxQty === null || boxQty === 'invalid')) {
      errors.push({ rowNumber, message: '订单吨数必须是大于 0 的数字' })
      continue
    }
    if (boxQty === 'invalid') {
      errors.push({ rowNumber, message: '订单箱数必须是大于 0 的整数' })
      continue
    }
    let resolvedQtyTon: number
    if (qtyTon !== null && qtyTon !== 'invalid') {
      resolvedQtyTon = qtyTon
    } else {
      if (boxQty === null) {
        skippedRows += 1
        continue
      }
      resolvedQtyTon = boxQtyToTon(boxQty, { id: master.product_id, box_conversion_rate: master.box_conversion_rate })
    }

    const key = rowKey(master, outboundDate)
    const existingRow = parsedRowsByKey.get(key)
    if (existingRow) {
      existingRow.qtyTon += resolvedQtyTon
      existingRow.remark = mergeRemarks(existingRow.remark, remark)
      continue
    }
    const parsedRow = { rowNumber, key, master, outboundDate, qtyTon: resolvedQtyTon, remark, overwriteCount: 0 }
    parsedRowsByKey.set(key, parsedRow)
    parsedRows.push(parsedRow)
  }

  for (const row of parsedRows) {
    row.overwriteCount = await getOverwriteCount(pool, row)
  }

  return {
    summary: {
      totalRows,
      importRows: parsedRows.length,
      overwriteRows: parsedRows.filter((row) => row.overwriteCount > 0).length,
      skippedRows,
      errorRows: errors.length,
    },
    errors,
    parsedRows,
  }
}

export async function previewActualPickupImport(pool: Queryable, customerId: string, buffer: Buffer): Promise<ActualPickupImportPreview> {
  const parsed = await parseWorkbook(pool, customerId, buffer)
  return {
    summary: parsed.summary,
    errors: parsed.errors,
    rows: parsed.parsedRows.map((row) => ({
      rowNumber: row.rowNumber,
      customerName: row.master.customer_name,
      warehouseName: row.master.warehouse_name,
      productName: row.master.product_name,
      outboundDate: row.outboundDate,
      qtyTon: toFixedTon(row.qtyTon),
      overwriteCount: row.overwriteCount,
      remark: row.remark,
    })),
  }
}

export async function confirmActualPickupImport(pool: Queryable, userId: string | undefined, customerId: string, buffer: Buffer) {
  const parsed = await parseWorkbook(pool, customerId, buffer)
  if (parsed.errors.length) {
    badRequestWithDetails('客户订单数据文件存在错误', { summary: parsed.summary, errors: parsed.errors })
  }

  await withTransaction(pool, async (client) => {
    for (const row of parsed.parsedRows) {
      const removed = await client.query(
        `delete from actual_pickups
         where customer_id = $1
           and warehouse_id = $2
           and product_id = $3
           and outbound_date = $4
           and status = 'posted'`,
        [row.master.customer_id, row.master.warehouse_id, row.master.product_id, row.outboundDate],
      )
      const pickup = await createCustomerOrder(client, userId, {
        customerId: row.master.customer_id,
        warehouseId: row.master.warehouse_id,
        productId: row.master.product_id,
        outboundDate: row.outboundDate,
        qtyTon: row.qtyTon,
        source: importSource,
        remark: row.remark,
      })
      await logOperation(client, {
        userId,
        actionType: 'customer_order_xlsx_import',
        objectType: 'customer_order',
        objectId: String(pickup.id),
        newValue: { ...pickup, sourceRow: row.rowNumber, overwrittenRows: removed.rowCount ?? 0 },
      })
    }
  })

  return {
    summary: parsed.summary,
    rows: parsed.parsedRows.map((row) => ({
      rowNumber: row.rowNumber,
      customerName: row.master.customer_name,
      warehouseName: row.master.warehouse_name,
      productName: row.master.product_name,
      outboundDate: row.outboundDate,
      qtyTon: toFixedTon(row.qtyTon),
      overwriteCount: row.overwriteCount,
      remark: row.remark,
    })),
  }
}
