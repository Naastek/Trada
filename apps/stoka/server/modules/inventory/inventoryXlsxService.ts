import ExcelJS from 'exceljs'
import { badRequest, badRequestWithDetails } from '../../shared/errors'
import type { Queryable, TransactionCapable } from '../../shared/types'
import { logOperation } from '../operationLog/operationLogService'
import { upsertInventory } from './inventoryService'

const headers = ['仓库名称', '产品名称', 'SKU 名称', '当前库存余量', '余量日期', '备注'] as const
const importSource = 'xlsx_import'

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
    skuName: string
    quantityTon: string | null
    balanceDate: string | null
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

function dateText(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (value instanceof Date) {
    if (Number.isNaN(value.valueOf())) return null
    return value.toISOString().slice(0, 10)
  }
  const text = String(value).trim()
  if (!text) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const parsed = new Date(`${text}T00:00:00.000Z`)
    if (Number.isNaN(parsed.valueOf())) return null
    const normalized = parsed.toISOString().slice(0, 10)
    return normalized === text ? normalized : null
  }
  const parsed = new Date(`${text}T00:00:00.000Z`)
  if (!Number.isNaN(parsed.valueOf())) return parsed.toISOString().slice(0, 10)
  return null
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

function quantityValue(cell: ExcelJS.Cell): number | null | 'invalid' {
  const raw = cell.value
  if (raw === undefined || raw === null || raw === '') return null
  const text = cellText(cell)
  if (!text) return null
  const parsed = Number(text)
  if (!Number.isFinite(parsed) || parsed < 0) return 'invalid'
  return parsed
}

function systemKey(warehouseName: string, skuName: string): string {
  return `${warehouseName.trim()}\u0000${skuName.trim()}`
}

function masterLookupKey(warehouseName: string, productName: string, skuName: string): string {
  return `${warehouseName.trim()}\u0000${productName.trim()}\u0000${skuName.trim()}`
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
  for (const row of await getMasterRows(pool)) {
    sheet.addRow([
      row.warehouse_name,
      row.product_name,
      row.product_code,
      row.on_hand_qty_ton ?? '',
      dateText(row.balance_date) ?? '',
      '',
    ])
  }
  sheet.columns.forEach((column) => {
    column.width = 18
  })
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
  const mastersByFullKey = new Map(masterRows.map((row) => [
    masterLookupKey(row.warehouse_name, row.product_name, row.product_code),
    row,
  ]))
  const masterKeys = new Set(masterRows.map((row) => systemKey(row.warehouse_name, row.product_code)))
  const headerMap = new Map<HeaderName, number>()
  const unknownHeaders: string[] = []
  sheet.getRow(1).eachCell((cell, columnNumber) => {
    const text = cellText(cell)
    if (!text) return
    if ((headers as readonly string[]).includes(text)) {
      headerMap.set(text as HeaderName, columnNumber)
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
    const skuName = cellText(row.getCell(headerMap.get('SKU 名称') ?? 3))
    const quantity = quantityValue(row.getCell(headerMap.get('当前库存余量') ?? 4))
    const balanceDate = dateText(row.getCell(headerMap.get('余量日期') ?? 5).value)
    const remark = cellText(row.getCell(headerMap.get('备注') ?? 6))

    if (!warehouseName && !productName && !skuName && quantity === null && !balanceDate && !remark) {
      continue
    }
    totalRows += 1

    const rowKey = systemKey(warehouseName, skuName)
    const master = mastersByFullKey.get(masterLookupKey(warehouseName, productName, skuName))
    if (!master) {
      errors.push({ rowNumber, message: '仓库、产品或 SKU 名称不属于系统启用主数据' })
      continue
    }
    if (seenTemplateKeys.has(rowKey)) {
      errors.push({ rowNumber, message: '同一个仓库和 SKU 在模板中重复出现' })
      continue
    }
    seenTemplateKeys.add(rowKey)

    if (quantity === 'invalid') {
      errors.push({ rowNumber, message: '当前库存余量必须是大于等于 0 的数字' })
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
      message: `库存模板缺少 ${missingSystemRows} 个系统仓库和 SKU 组合，请从当前模板完整上传`,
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
        skuName: row.master.product_code,
        quantityTon: row.quantityTon === null ? null : row.quantityTon.toFixed(3),
        balanceDate: row.balanceDate,
        remark: row.remark,
      })),
  }
}

export async function confirmInventoryImport(pool: Queryable, userId: string | undefined, buffer: Buffer) {
  const parsed = await parseWorkbook(pool, buffer)
  if (parsed.errors.length) {
    badRequestWithDetails('库存模板存在错误', { summary: parsed.summary, errors: parsed.errors })
  }

  const updatedRows = parsed.parsedRows.filter((row) => row.quantityTon !== null)
  await withTransaction(pool, async (client) => {
    for (const row of updatedRows) {
      const payload = await upsertInventory(client, userId, {
        id: row.master.inventory_id ?? undefined,
        warehouseId: row.master.warehouse_id,
        productId: row.master.product_id,
        onHandQtyTon: row.quantityTon,
        allocatedQtyTon: row.master.allocated_qty_ton ?? 0,
        frozenQtyTon: row.master.frozen_qty_ton ?? 0,
        safetyStockQtyTon: row.master.safety_stock_qty_ton ?? 0,
        expiryDate: dateText(row.master.expiry_date),
        balanceDate: row.balanceDate,
        updateSource: importSource,
        status: row.master.status ?? 'normal',
      })
      await logOperation(client, {
        userId,
        actionType: 'inventory_xlsx_import',
        objectType: 'inventory',
        objectId: payload.id,
        oldValue: row.master.inventory_id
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
      skuName: row.master.product_code,
      quantityTon: row.quantityTon?.toFixed(3) ?? null,
      balanceDate: row.balanceDate,
      remark: row.remark,
    })),
  }
}
