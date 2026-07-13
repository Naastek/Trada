import ExcelJS from 'exceljs'
import { badRequest, badRequestWithDetails, HttpError } from '../../shared/errors.js'
import { parseDateOnly } from '../../shared/dates.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { findLatestInventoryForPair, lockInventoryBucket, upsertInventory } from './inventoryService.js'
import { nonNegativeNumeric12Scale3Number } from '../shared/inputValidation.js'

const headers = ['仓库名称', '产品名称', '当前库存余量', '余量日期', '备注'] as const
const productIdHeader = '产品系统ID'
const importSource = 'alignment'

type HeaderName = (typeof headers)[number]

type MasterRow = {
  warehouse_id: string
  warehouse_name: string
  warehouse_code: string
  product_id: string
  product_name: string
  product_code: string
  inventory_id: string | null
  on_hand_qty_ton: string | null
  allocated_qty_ton: string | null
  frozen_qty_ton: string | null
  safety_stock_qty_ton: string | null
  expiry_date: string | Date | null
  balance_date: string | Date | null
  status: string | null
}

type WarehouseMaster = {
  id: string
  warehouse_name: string
  warehouse_code: string
}

type ProductMaster = {
  id: string
  product_name: string
  product_code: string
}

type InventoryMaster = {
  id: string
  warehouse_id: string
  product_id: string
  on_hand_qty_ton: string
  allocated_qty_ton: string
  frozen_qty_ton: string
  safety_stock_qty_ton: string
  expiry_date: string | Date | null
  balance_date: string | Date | null
  status: string
}

type ParsedRow = {
  rowNumber: number
  key: string
  master: MasterRow
  quantityTon: number | null
  balanceDate: string | null
  remark: string
}

type RowError = {
  rowNumber: number
  message: string
}

type ImportSummary = {
  totalRows: number
  updateRows: number
  zeroRows: number
  skippedRows: number
  missingSystemRows: number
  errorRows: number
}

export type InventoryImportPreview = {
  summary: ImportSummary
  errors: RowError[]
  rows: Array<{
    rowNumber: number
    warehouseName: string
    productName: string
    quantityTon: string | null
    balanceDate: string | null
    remark: string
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

function dateText(value: unknown): string | null {
  return parseDateOnly(value)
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

type ParsedQuantity = { value: number | null; error: string | null }

function quantityValue(cell: ExcelJS.Cell): ParsedQuantity {
  const raw = cell.value
  if (raw === undefined || raw === null || raw === '') return { value: null, error: null }
  const text = cellText(cell)
  if (!text) return { value: null, error: null }
  try {
    return { value: nonNegativeNumeric12Scale3Number(text, '当前库存余量'), error: null }
  } catch (error) {
    return {
      value: null,
      error: error instanceof HttpError ? error.message : '当前库存余量必须是大于等于 0 的数字',
    }
  }
}

function systemKey(warehouseId: string, productId: string): string {
  return `${warehouseId}\u0000${productId}`
}

function masterLookupKey(warehouseName: string, productName: string): string {
  return `${warehouseName.trim()}\u0000${productName.trim()}`
}

function masterProductIdLookupKey(warehouseName: string, productId: string): string {
  return `${warehouseName.trim()}\u0000${productId.trim()}`
}

async function getMasterRows(pool: Queryable): Promise<MasterRow[]> {
  const [warehouses, products, inventories] = await Promise.all([
    pool.query<WarehouseMaster>(
      `select id, warehouse_name, warehouse_code
       from warehouses
       where status = 'active'
       order by warehouse_code`,
    ),
    pool.query<ProductMaster>(
      `select id, product_name, product_code
       from products
       where status = 'active'
       order by product_code`,
    ),
    pool.query<InventoryMaster>(
      `select id,
              warehouse_id,
              product_id,
              on_hand_qty_ton,
              allocated_qty_ton,
              frozen_qty_ton,
              safety_stock_qty_ton,
              expiry_date,
              balance_date,
              status
       from inventories
       order by update_time desc, created_at desc, id desc`,
    ),
  ])
  const latestByPair = new Map<string, InventoryMaster>()
  for (const inventory of inventories.rows) {
    const key = `${inventory.warehouse_id}\u0000${inventory.product_id}`
    if (!latestByPair.has(key)) latestByPair.set(key, inventory)
  }
  return warehouses.rows.flatMap((warehouse) =>
    products.rows.map((product) => {
      const inventory = latestByPair.get(`${warehouse.id}\u0000${product.id}`)
      return {
        warehouse_id: warehouse.id,
        warehouse_name: warehouse.warehouse_name,
        warehouse_code: warehouse.warehouse_code,
        product_id: product.id,
        product_name: product.product_name,
        product_code: product.product_code,
        inventory_id: inventory?.id ?? null,
        on_hand_qty_ton: inventory?.on_hand_qty_ton ?? null,
        allocated_qty_ton: inventory?.allocated_qty_ton ?? null,
        frozen_qty_ton: inventory?.frozen_qty_ton ?? null,
        safety_stock_qty_ton: inventory?.safety_stock_qty_ton ?? null,
        expiry_date: inventory?.expiry_date ?? null,
        balance_date: inventory?.balance_date ?? null,
        status: inventory?.status ?? null,
      }
    }),
  )
}

export async function createInventoryTemplateWorkbook(pool: Queryable): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('当前库存')
  sheet.addRow([...headers])
  sheet.getRow(1).getCell(headers.length + 1).value = productIdHeader
  for (const row of await getMasterRows(pool)) {
    sheet.addRow([
      row.warehouse_name,
      row.product_name,
      row.on_hand_qty_ton ?? '',
      dateText(row.balance_date) ?? '',
      '',
      row.product_id,
    ])
  }
  sheet.columns.forEach((column) => {
    column.width = 18
  })
  sheet.getColumn(headers.length + 1).hidden = true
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
  if (!sheet) badRequest('库存模板没有工作表')

  const masterRows = await getMasterRows(pool)
  const mastersByFullKey = new Map<string, MasterRow>()
  const mastersByProductId = new Map<string, MasterRow>()
  const ambiguousKeys = new Set<string>()
  for (const row of masterRows) {
    const lookupKey = masterLookupKey(row.warehouse_name, row.product_name)
    if (mastersByFullKey.has(lookupKey)) ambiguousKeys.add(lookupKey)
    mastersByFullKey.set(lookupKey, row)
    mastersByProductId.set(masterProductIdLookupKey(row.warehouse_name, row.product_id), row)
  }
  const masterKeys = new Set(masterRows.map((row) => systemKey(row.warehouse_id, row.product_id)))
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
    badRequestWithDetails('库存模板列名不正确', { missingHeaders, unknownHeaders })
  }

  const errors: RowError[] = []
  const parsedRows: ParsedRow[] = []
  const seenTemplateKeys = new Set<string>()
  let totalRows = 0
  const skippedRows = 0
  let updateRows = 0
  let zeroRows = 0

  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber)
    const warehouseName = cellText(row.getCell(headerMap.get('仓库名称') ?? 1))
    const productName = cellText(row.getCell(headerMap.get('产品名称') ?? 2))
    const quantityResult = quantityValue(row.getCell(headerMap.get('当前库存余量') ?? 3))
    const quantity = quantityResult.value
    const balanceDate = dateText(row.getCell(headerMap.get('余量日期') ?? 4).value)
    const remark = cellText(row.getCell(headerMap.get('备注') ?? 5))
    const productId = productIdColumn ? cellText(row.getCell(productIdColumn)) : ''

    if (!warehouseName && !productName && quantity === null && !balanceDate && !remark) {
      continue
    }
    totalRows += 1

    const lookupKey = masterLookupKey(warehouseName, productName)
    const masterById = productId ? mastersByProductId.get(masterProductIdLookupKey(warehouseName, productId)) : null
    if (productId && !masterById) {
      errors.push({ rowNumber, message: '产品系统标识不属于系统启用主数据' })
      continue
    }
    if (masterById && productName && masterById.product_name.trim() !== productName.trim()) {
      errors.push({ rowNumber, message: '产品系统标识与产品名称不匹配' })
      continue
    }
    const master = masterById ?? mastersByFullKey.get(lookupKey)
    if (!master) {
      errors.push({ rowNumber, message: '仓库或产品名称不属于系统启用主数据' })
      continue
    }
    if (!masterById && ambiguousKeys.has(lookupKey)) {
      errors.push({ rowNumber, message: '系统存在重复产品名称，请联系管理员修复产品名称后再导入' })
      continue
    }
    const rowKey = systemKey(master.warehouse_id, master.product_id)
    if (seenTemplateKeys.has(rowKey)) {
      errors.push({ rowNumber, message: '同一个仓库和产品在模板中重复出现' })
      continue
    }
    seenTemplateKeys.add(rowKey)

    if (quantityResult.error) {
      errors.push({ rowNumber, message: quantityResult.error })
      continue
    }
    if (quantity === null) {
      errors.push({ rowNumber, message: '当前库存余量必填且必须是大于等于 0 的数字' })
      continue
    }
    if (!balanceDate) {
      errors.push({ rowNumber, message: '填写库存余量时余量日期必填且格式必须正确' })
      continue
    }

    updateRows += 1
    if (quantity === 0) zeroRows += 1
    parsedRows.push({ rowNumber, key: rowKey, master, quantityTon: quantity, balanceDate, remark })
  }

  const missingSystemRows = Math.max(0, masterKeys.size - seenTemplateKeys.size)
  if (missingSystemRows > 0) {
    errors.push({
      rowNumber: 1,
      message: `库存模板缺少 ${missingSystemRows} 个系统仓库和产品组合，请从当前模板完整上传`,
    })
  }

  return {
    summary: {
      totalRows,
      updateRows,
      zeroRows,
      skippedRows,
      missingSystemRows,
      errorRows: errors.length,
    },
    errors,
    parsedRows,
  }
}

export async function previewInventoryImport(pool: Queryable, buffer: Buffer): Promise<InventoryImportPreview> {
  const parsed = await parseWorkbook(pool, buffer)
  return {
    summary: parsed.summary,
    errors: parsed.errors,
    rows: parsed.parsedRows
      .filter((row) => row.quantityTon !== null)
      .map((row) => ({
        rowNumber: row.rowNumber,
        warehouseName: row.master.warehouse_name,
        productName: row.master.product_name,
        quantityTon: row.quantityTon === null ? null : row.quantityTon.toFixed(3),
        balanceDate: row.balanceDate,
        remark: row.remark,
      })),
  }
}

export async function confirmInventoryImport(pool: Queryable, userId: string | undefined, buffer: Buffer) {
  const parsed = await parseWorkbook(pool, buffer)
  if (parsed.errors.length) {
    badRequestWithDetails('库存数据文件存在错误', { summary: parsed.summary, errors: parsed.errors })
  }

  const updatedRows = parsed.parsedRows.filter((row) => row.quantityTon !== null)
  await withTransaction(pool, async (client) => {
    for (const row of updatedRows) {
      await lockInventoryBucket(client, row.master.warehouse_id, row.master.product_id)
      const current = await findLatestInventoryForPair(client, row.master.warehouse_id, row.master.product_id)
      const payload = await upsertInventory(client, userId, {
        id: current?.id ?? row.master.inventory_id ?? undefined,
        warehouseId: row.master.warehouse_id,
        productId: row.master.product_id,
        onHandQtyTon: row.quantityTon,
        allocatedQtyTon: current?.allocated_qty_ton ?? row.master.allocated_qty_ton ?? 0,
        frozenQtyTon: current?.frozen_qty_ton ?? row.master.frozen_qty_ton ?? 0,
        safetyStockQtyTon: current?.safety_stock_qty_ton ?? row.master.safety_stock_qty_ton ?? 0,
        expiryDate: dateText(current?.expiry_date ?? row.master.expiry_date),
        balanceDate: row.balanceDate,
        updateSource: importSource,
        status: current?.status ?? row.master.status ?? 'normal',
        snapshotReason: row.remark || null,
      }, { assumeInventoryBucketLocked: true })
      await logOperation(client, {
        userId,
        actionType: 'inventory_xlsx_import',
        objectType: 'inventory',
        objectId: payload.id,
        oldValue: current
          ? {
              id: current.id,
              onHandQtyTon: current.on_hand_qty_ton,
              balanceDate: dateText(current.balance_date),
            }
          : row.master.inventory_id
          ? {
              id: row.master.inventory_id,
              onHandQtyTon: row.master.on_hand_qty_ton,
              balanceDate: dateText(row.master.balance_date),
            }
          : null,
        newValue: {
          ...payload,
          balanceDate: row.balanceDate,
          remark: row.remark || null,
          sourceRow: row.rowNumber,
        },
      })
    }
  })

  return {
    summary: parsed.summary,
    rows: updatedRows.map((row) => ({
      rowNumber: row.rowNumber,
      warehouseName: row.master.warehouse_name,
      productName: row.master.product_name,
      quantityTon: row.quantityTon?.toFixed(3) ?? null,
      balanceDate: row.balanceDate,
      remark: row.remark,
    })),
  }
}
