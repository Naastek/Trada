import ExcelJS from 'exceljs'
import { createHash, randomBytes } from 'node:crypto'
import { badRequest, badRequestWithDetails, HttpError } from '../../shared/errors.js'
import { parseDateOnly } from '../../shared/dates.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { findLatestInventoryForPair, lockInventoryBucket, upsertInventory } from './inventoryService.js'
import { nonNegativeNumeric12Scale3Number } from '../shared/inputValidation.js'
import {
  getInventoryImportTemplate,
  inventoryImportTemplateRuleSnapshot,
  normalizeWarehouseSourceValue,
  type InventoryImportTemplate,
} from './inventoryImportTemplateService.js'

const headers = ['仓库名称', '产品名称', '当前库存余量', '余量日期', '备注'] as const
const productIdHeader = '产品系统ID'
const importSource = 'alignment'
const previewTokenTtlMs = 15 * 60 * 1_000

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
  sheetName?: string
  sourceWarehouseValue?: string
}

type RowError = {
  rowNumber: number
  message: string
  sheetName?: string
  sourceWarehouseValue?: string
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
    sheetName?: string
    sourceWarehouseValue?: string
  }>
  confirmationToken?: string
}

export type InventoryImportOptions = {
  templateId?: unknown
  balanceDate?: unknown
  confirmationToken?: unknown
}

export type InventoryWorkbookInspection = {
  sheets: Array<{
    sheetName: string
    rowCount: number
    columns: Array<{
      column: string
      header: string
      distinctValues: string[]
    }>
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

async function loadWorkbook(buffer: Buffer): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0])
  return workbook
}

export async function inspectInventoryWorkbook(
  buffer: Buffer,
  requestedDataStartRow: unknown = 2,
): Promise<InventoryWorkbookInspection> {
  const dataStartRow = typeof requestedDataStartRow === 'number'
    ? requestedDataStartRow
    : typeof requestedDataStartRow === 'string' && /^[1-9]\d*$/.test(requestedDataStartRow)
      ? Number(requestedDataStartRow)
      : Number.NaN
  if (!Number.isInteger(dataStartRow) || dataStartRow < 1 || dataStartRow > 1_048_576) {
    badRequest('数据起始行必须是 1-1048576 的整数')
  }
  const workbook = await loadWorkbook(buffer)
  if (workbook.worksheets.length === 0) badRequest('库存数据文件没有工作表')
  return {
    sheets: workbook.worksheets.map((sheet) => ({
      sheetName: sheet.name,
      rowCount: sheet.rowCount,
      columns: Array.from({ length: sheet.columnCount }, (_, columnIndex) => {
        const columnNumber = columnIndex + 1
        const distinctValues = new Set<string>()
        for (let rowNumber = dataStartRow; rowNumber <= sheet.rowCount; rowNumber += 1) {
          const value = cellText(sheet.getRow(rowNumber).getCell(columnNumber))
          if (value) distinctValues.add(value)
        }
        return {
          column: sheet.getColumn(columnNumber).letter,
          header: cellText(sheet.getRow(1).getCell(columnNumber)),
          distinctValues: [...distinctValues],
        }
      }),
    })),
  }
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

function scale3Millis(value: string | number | null | undefined): number {
  return Math.round(Number(value ?? 0) * 1_000)
}

function inventoryCommitmentMillis(master: Pick<MasterRow, 'allocated_qty_ton' | 'frozen_qty_ton'>): number {
  return scale3Millis(master.allocated_qty_ton) + scale3Millis(master.frozen_qty_ton)
}

function inventoryCommitmentError(
  quantityTon: number,
  master: Pick<MasterRow, 'allocated_qty_ton' | 'frozen_qty_ton'>,
): string | null {
  return scale3Millis(quantityTon) < inventoryCommitmentMillis(master)
    ? '当前库存余量不能小于已分配库存与冻结库存之和'
    : null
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
       where status = 'normal'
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

async function parseLegacyWorkbook(pool: Queryable, buffer: Buffer): Promise<{
  summary: ImportSummary
  errors: RowError[]
  parsedRows: ParsedRow[]
  template?: InventoryImportTemplate
}> {
  const workbook = await loadWorkbook(buffer)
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
    const commitmentError = inventoryCommitmentError(quantity, master)
    if (commitmentError) {
      errors.push({ rowNumber, message: commitmentError })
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

function isTotalWarehouseCell(cell: ExcelJS.Cell): boolean {
  const text = cellText(cell).normalize('NFKC').trim()
  return /^(?:合计|总计)\s*[:：]?$/.test(text)
}

function firstNonEmptyRowAtOrAfter(sheet: ExcelJS.Worksheet, dataStartRow: number): number | null {
  for (let rowNumber = dataStartRow; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber)
    for (let columnNumber = 1; columnNumber <= row.cellCount; columnNumber += 1) {
      if (cellText(row.getCell(columnNumber))) return rowNumber
    }
  }
  return null
}

function templateQuantityValue(cell: ExcelJS.Cell, unit: InventoryImportTemplate['quantityUnit']): ParsedQuantity {
  if (unit === 'ton') return quantityValue(cell)
  const text = cellText(cell)
  if (!text) return { value: null, error: null }
  const match = /^\+?(\d+)(?:\.(\d+))?$/.exec(text)
  if (!match) return { value: null, error: '当前库存余量数字格式不正确' }
  const fraction = match[2] ?? ''
  if (fraction && /[1-9]/.test(fraction)) {
    return { value: null, error: '公斤库存换算为吨后最多支持 3 位小数' }
  }
  const kilograms = BigInt(match[1])
  if (kilograms > 999_999_999_999n) {
    return { value: null, error: '当前库存余量不能超过 999999999.999 吨' }
  }
  const tonInteger = kilograms / 1_000n
  const tonFraction = String(kilograms % 1_000n).padStart(3, '0')
  return { value: Number(`${tonInteger}.${tonFraction}`), error: null }
}

function selectedTemplateImport(options: InventoryImportOptions): { templateId: string; balanceDate: string } | null {
  const hasTemplate = options.templateId !== undefined
  const hasBalanceDate = options.balanceDate !== undefined
  if (!hasTemplate && !hasBalanceDate) return null
  if (typeof options.templateId !== 'string' || !options.templateId.trim()) badRequest('请选择库存导入模板')
  if (typeof options.balanceDate !== 'string') badRequest('请选择本次库存更新日期')
  const balanceDate = parseDateOnly(options.balanceDate)
  if (!balanceDate) badRequest('库存更新日期必须是有效的 YYYY-MM-DD 日期')
  return { templateId: options.templateId.trim(), balanceDate }
}

function sha256(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex')
}

function canonicalJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJsonValue)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right, 'en'))
        .map(([key, child]) => [key, canonicalJsonValue(child)]),
    )
  }
  return value
}

function templateRuleDigest(template: InventoryImportTemplate): string {
  return sha256(JSON.stringify(canonicalJsonValue(inventoryImportTemplateRuleSnapshot(template))))
}

async function issuePreviewConfirmationToken(
  pool: Queryable,
  actorId: string | undefined,
  buffer: Buffer,
  template: InventoryImportTemplate,
  balanceDate: string,
): Promise<string> {
  if (!actorId) badRequest('无法绑定库存导入预览，请重新登录后再试')
  const token = randomBytes(32).toString('base64url')
  const expiresAt = new Date(Date.now() + previewTokenTtlMs)
  await withTransaction(pool, async (client) => {
    await client.query('delete from inventory_import_previews where expires_at <= now()')
    await client.query(
      `insert into inventory_import_previews
        (token_hash, actor_id, file_sha256, template_id, template_rule_digest, balance_date, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [
        sha256(token),
        actorId,
        sha256(buffer),
        template.id,
        templateRuleDigest(template),
        balanceDate,
        expiresAt,
      ],
    )
  })
  return token
}

async function consumePreviewConfirmationToken(
  client: Queryable,
  actorId: string | undefined,
  buffer: Buffer,
  template: InventoryImportTemplate,
  balanceDate: string,
  rawToken: unknown,
): Promise<void> {
  const token = typeof rawToken === 'string' ? rawToken.trim() : ''
  if (!actorId || !token) badRequest('请先完成库存导入预览，再使用本次预览确认')
  const consumed = await client.query<{ token_hash: string }>(
    `delete from inventory_import_previews
     where token_hash = $1
       and actor_id = $2
       and file_sha256 = $3
       and template_id = $4
       and template_rule_digest = $5
       and balance_date = $6
       and expires_at > now()
     returning token_hash`,
    [
      sha256(token),
      actorId,
      sha256(buffer),
      template.id,
      templateRuleDigest(template),
      balanceDate,
    ],
  )
  if (!consumed.rows[0]) badRequest('库存导入预览已失效或与本次确认不匹配，请重新预览')
}

async function parseTemplateWorkbook(
  pool: Queryable,
  buffer: Buffer,
  selection: { templateId: string; balanceDate: string },
): Promise<{
  summary: ImportSummary
  errors: RowError[]
  parsedRows: ParsedRow[]
  template: InventoryImportTemplate
}> {
  const [workbook, template, masterRows] = await Promise.all([
    loadWorkbook(buffer),
    getInventoryImportTemplate(pool, selection.templateId),
    getMasterRows(pool),
  ])
  const mastersBySystemKey = new Map(masterRows.map((row) => [systemKey(row.warehouse_id, row.product_id), row]))
  const errors: RowError[] = []
  const parsedRows: ParsedRow[] = []
  const seenKeys = new Set<string>()
  let totalRows = 0
  let skippedRows = 0
  let updateRows = 0
  let zeroRows = 0

  const mappedSheetNames = new Set(Object.keys(template.sheetProductMappings))
  const ignoredSheetNames = new Set(template.ignoredSheetNames)
  for (const sheet of workbook.worksheets) {
    if (mappedSheetNames.has(sheet.name) || ignoredSheetNames.has(sheet.name)) continue
    const firstDataRow = firstNonEmptyRowAtOrAfter(sheet, 1)
    if (firstDataRow !== null) {
      errors.push({
        sheetName: sheet.name,
        rowNumber: firstDataRow,
        message: '数据文件包含模板未配置的 Sheet',
      })
    }
  }

  for (const [sheetName, productId] of Object.entries(template.sheetProductMappings)) {
    const sheet = workbook.getWorksheet(sheetName)
    if (!sheet) {
      errors.push({ sheetName, rowNumber: 0, message: `数据文件缺少模板要求的 Sheet：${sheetName}` })
      continue
    }
    for (let rowNumber = template.dataStartRow; rowNumber <= sheet.rowCount; rowNumber += 1) {
      const row = sheet.getRow(rowNumber)
      if (template.totalRowPolicy === 'ignore' && isTotalWarehouseCell(row.getCell(template.warehouseColumn))) {
        skippedRows += 1
        continue
      }
      const sourceWarehouseValue = cellText(row.getCell(template.warehouseColumn))
      const quantityResult = templateQuantityValue(row.getCell(template.quantityColumn), template.quantityUnit)
      if (!sourceWarehouseValue && quantityResult.value === null && !quantityResult.error) continue
      totalRows += 1
      const errorContext = { sheetName, rowNumber, sourceWarehouseValue }
      const normalizedWarehouse = normalizeWarehouseSourceValue(sourceWarehouseValue)
      const warehouseId = normalizedWarehouse ? template.warehouseMappings[normalizedWarehouse] : undefined
      if (!warehouseId) {
        errors.push({ ...errorContext, message: '源仓库值未映射到系统仓库' })
        continue
      }
      const master = mastersBySystemKey.get(systemKey(warehouseId, productId))
      if (!master) {
        errors.push({ ...errorContext, message: '模板映射的仓库或产品不属于系统启用主数据' })
        continue
      }
      if (quantityResult.error) {
        errors.push({ ...errorContext, message: quantityResult.error })
        continue
      }
      if (quantityResult.value === null) {
        errors.push({ ...errorContext, message: '当前库存余量必填且必须是大于等于 0 的数字' })
        continue
      }
      const commitmentError = inventoryCommitmentError(quantityResult.value, master)
      if (commitmentError) {
        errors.push({ ...errorContext, message: commitmentError })
        continue
      }
      const rowKey = systemKey(warehouseId, productId)
      if (seenKeys.has(rowKey)) {
        errors.push({ ...errorContext, message: '同一个仓库和产品在数据文件中重复出现' })
        continue
      }
      seenKeys.add(rowKey)
      updateRows += 1
      if (quantityResult.value === 0) zeroRows += 1
      parsedRows.push({
        sheetName,
        rowNumber,
        sourceWarehouseValue,
        key: rowKey,
        master,
        quantityTon: quantityResult.value,
        balanceDate: selection.balanceDate,
        remark: '',
      })
    }
  }

  return {
    summary: {
      totalRows,
      updateRows,
      zeroRows,
      skippedRows,
      missingSystemRows: 0,
      errorRows: errors.length,
    },
    errors,
    parsedRows,
    template,
  }
}

async function parseWorkbook(
  pool: Queryable,
  buffer: Buffer,
  options: InventoryImportOptions = {},
): Promise<{
  summary: ImportSummary
  errors: RowError[]
  parsedRows: ParsedRow[]
  template?: InventoryImportTemplate
}> {
  const selection = selectedTemplateImport(options)
  return selection
    ? parseTemplateWorkbook(pool, buffer, selection)
    : parseLegacyWorkbook(pool, buffer)
}

export async function previewInventoryImport(
  pool: Queryable,
  userId: string | undefined,
  buffer: Buffer,
  options: InventoryImportOptions = {},
): Promise<InventoryImportPreview> {
  const parsed = await parseWorkbook(pool, buffer, options)
  const preview: InventoryImportPreview = {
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
        ...(row.sheetName ? { sheetName: row.sheetName } : {}),
        ...(row.sourceWarehouseValue !== undefined ? { sourceWarehouseValue: row.sourceWarehouseValue } : {}),
      })),
  }
  const selection = selectedTemplateImport(options)
  if (selection && parsed.template && parsed.errors.length === 0) {
    preview.confirmationToken = await issuePreviewConfirmationToken(
      pool,
      userId,
      buffer,
      parsed.template,
      selection.balanceDate,
    )
  }
  return preview
}

export async function confirmInventoryImport(
  pool: Queryable,
  userId: string | undefined,
  buffer: Buffer,
  options: InventoryImportOptions = {},
) {
  const parsed = await parseWorkbook(pool, buffer, options)
  if (parsed.errors.length) {
    badRequestWithDetails('库存数据文件存在错误', { summary: parsed.summary, errors: parsed.errors })
  }

  const updatedRows = parsed.parsedRows
    .filter((row) => row.quantityTon !== null)
    .sort((left, right) => left.master.warehouse_id.localeCompare(right.master.warehouse_id, 'en') ||
      left.master.product_id.localeCompare(right.master.product_id, 'en'))
  const templateAudit = parsed.template
    ? {
        templateId: parsed.template.id,
        templateName: parsed.template.name,
        ruleSnapshot: inventoryImportTemplateRuleSnapshot(parsed.template),
      }
    : {}
  await withTransaction(pool, async (client) => {
    const selection = selectedTemplateImport(options)
    if (selection && parsed.template) {
      await consumePreviewConfirmationToken(
        client,
        userId,
        buffer,
        parsed.template,
        selection.balanceDate,
        options.confirmationToken,
      )
    }
    for (const row of updatedRows) {
      await lockInventoryBucket(client, row.master.warehouse_id, row.master.product_id)
      const current = await findLatestInventoryForPair(client, row.master.warehouse_id, row.master.product_id)
      const commitmentError = inventoryCommitmentError(row.quantityTon ?? 0, {
        allocated_qty_ton: current?.allocated_qty_ton ?? row.master.allocated_qty_ton,
        frozen_qty_ton: current?.frozen_qty_ton ?? row.master.frozen_qty_ton,
      })
      if (commitmentError) badRequest(commitmentError)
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
          ...(row.sheetName ? { sourceSheet: row.sheetName } : {}),
          ...(row.sourceWarehouseValue !== undefined ? { sourceWarehouseValue: row.sourceWarehouseValue } : {}),
          ...templateAudit,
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
      ...(row.sheetName ? { sheetName: row.sheetName } : {}),
      ...(row.sourceWarehouseValue !== undefined ? { sourceWarehouseValue: row.sourceWarehouseValue } : {}),
    })),
  }
}
