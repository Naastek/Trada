import ExcelJS from 'exceljs'
import { badRequest, badRequestWithDetails } from '../../shared/errors'
import { parseDateOnly } from '../../shared/dates'
import { toFixedTon } from '../../shared/numbers'
import type { Queryable, TransactionCapable } from '../../shared/types'
import { createCustomerOrder } from './actualPickupService'
import { logOperation } from '../operationLog/operationLogService'

const headers = ['仓库名称', 'SKU 编码', '出货日期', '订单吨数', '备注'] as const
const productIdHeader = '产品系统ID'
const importSource = 'xlsx_import'

type HeaderName = (typeof headers)[number]

type MasterRow = {
  customer_id: string
  customer_name: string
  warehouse_id: string
  warehouse_name: string
  product_id: string
  product_name: string
  product_code: string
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
  const value = cell.value
  if (value === undefined || value === null) return ''
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') return value.text.trim()
    if ('result' in value && value.result !== undefined && value.result !== null) return String(value.result).trim()
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('').trim()
    }
  }
  return String(value).trim()
}

function dateText(value: unknown): string | null {
  return parseDateOnly(value)
}

function quantityValue(cell: ExcelJS.Cell): number | null | 'invalid' {
  const raw = cell.value
  if (raw === undefined || raw === null || raw === '') return null
  const text = cellText(cell)
  if (!text) return null
  const parsed = Number(text)
  if (!Number.isFinite(parsed) || parsed <= 0) return 'invalid'
  return parsed
}

function masterKey(warehouseName: string, productCode: string) {
  return `${warehouseName.trim()}\u0000${productCode.trim()}`
}

function masterProductIdKey(warehouseName: string, productId: string) {
  return `${warehouseName.trim()}\u0000${productId.trim()}`
}

function rowKey(master: MasterRow, outboundDate: string) {
  return `${master.customer_id}\u0000${master.warehouse_id}\u0000${master.product_id}\u0000${outboundDate}`
}

async function getMasterRows(pool: Queryable, customerId: string): Promise<MasterRow[]> {
  const result = await pool.query<MasterRow>(
    `select c.id as customer_id,
            c.customer_name,
            w.id as warehouse_id,
            w.warehouse_name,
            p.id as product_id,
            p.product_name,
            p.product_code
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
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户订单')
  sheet.addRow([...headers])
  sheet.getRow(1).getCell(headers.length + 1).value = productIdHeader
  for (const row of await getMasterRows(pool, customerId)) {
    sheet.addRow([
      row.warehouse_name,
      row.product_code,
      '',
      '',
      '',
      row.product_id,
    ])
  }
  sheet.columns.forEach((column) => {
    column.width = 18
  })
  sheet.getColumn(3).width = 14
  sheet.getColumn(headers.length + 1).hidden = true
  sheet.getRow(1).font = { bold: true }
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

  const masterRows = await getMasterRows(pool, customerId)
  const masters = new Map<string, MasterRow>()
  const mastersByProductId = new Map<string, MasterRow>()
  const ambiguousKeys = new Set<string>()
  for (const row of masterRows) {
    const key = masterKey(row.warehouse_name, row.product_code)
    if (masters.has(key)) ambiguousKeys.add(key)
    masters.set(key, row)
    mastersByProductId.set(masterProductIdKey(row.warehouse_name, row.product_id), row)
  }
  const headerMap = new Map<HeaderName, number>()
  let productIdColumn: number | null = null
  const unknownHeaders: string[] = []
  sheet.getRow(1).eachCell((cell, columnNumber) => {
    const text = cellText(cell)
    if (!text) return
    if ((headers as readonly string[]).includes(text)) {
      headerMap.set(text as HeaderName, columnNumber)
    } else if (text === productIdHeader) {
      productIdColumn = columnNumber
    } else {
      unknownHeaders.push(text)
    }
  })

  const missingHeaders = headers.filter((header) => !headerMap.has(header))
  if (missingHeaders.length || unknownHeaders.length) {
    badRequestWithDetails('客户订单模板列名不正确', { missingHeaders, unknownHeaders })
  }

  const errors: RowError[] = []
  const parsedRows: ParsedRow[] = []
  const seen = new Set<string>()
  let totalRows = 0
  let skippedRows = 0

  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber)
    const warehouseName = cellText(row.getCell(headerMap.get('仓库名称') ?? 1))
    const productCode = cellText(row.getCell(headerMap.get('SKU 编码') ?? 2))
    const outboundDate = dateText(row.getCell(headerMap.get('出货日期') ?? 3).value)
    const qtyTon = quantityValue(row.getCell(headerMap.get('订单吨数') ?? 4))
    const remark = cellText(row.getCell(headerMap.get('备注') ?? 5))
    const productId = productIdColumn ? cellText(row.getCell(productIdColumn)) : ''

    if (!warehouseName && !productCode && !outboundDate && qtyTon === null && !remark) {
      continue
    }
    if ((warehouseName || productCode) && !outboundDate && qtyTon === null && !remark) {
      continue
    }
    totalRows += 1

    const lookupKey = masterKey(warehouseName, productCode)
    const masterById = productId ? mastersByProductId.get(masterProductIdKey(warehouseName, productId)) : null
    if (productId && !masterById) {
      errors.push({ rowNumber, message: '产品系统标识不属于当前客户可用主数据' })
      continue
    }
    if (masterById && productCode && masterById.product_code.trim() !== productCode.trim()) {
      errors.push({ rowNumber, message: '产品系统标识与 SKU 编码不匹配' })
      continue
    }
    const master = masterById ?? masters.get(lookupKey)
    if (!master) {
      errors.push({ rowNumber, message: '仓库或 SKU 编码不属于当前客户可用主数据' })
      continue
    }
    if (!masterById && ambiguousKeys.has(lookupKey)) {
      errors.push({ rowNumber, message: '当前客户存在重复 SKU 编码，请联系管理员修复 SKU 编码后再导入' })
      continue
    }
    if (!outboundDate) {
      errors.push({ rowNumber, message: '出货日期必填且格式必须正确' })
      continue
    }
    if (qtyTon === null) {
      skippedRows += 1
      continue
    }
    if (qtyTon === 'invalid') {
      errors.push({ rowNumber, message: '订单吨数必须是大于 0 的数字' })
      continue
    }

    const key = rowKey(master, outboundDate)
    if (seen.has(key)) {
      errors.push({ rowNumber, message: '同一客户、仓库、产品和出货日期在数据文件中重复出现' })
      continue
    }
    seen.add(key)
    parsedRows.push({ rowNumber, key, master, outboundDate, qtyTon, remark, overwriteCount: 0 })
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
