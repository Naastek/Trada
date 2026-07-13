import ExcelJS from 'exceljs'
import { badRequest, badRequestWithDetails, notFound } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'

const headers = ['模板名称', '仓库名称', '分摊比例%'] as const

type HeaderName = (typeof headers)[number]

type TemplateRow = {
  id: string
  customer_id: string
  template_name: string
  season_label: string | null
  status: string
  created_by: string | null
  created_at: unknown
  updated_at: unknown
  customer_name?: string
}

type TemplateLineRow = {
  id: string
  template_id: string
  customer_id: string
  warehouse_id: string
  split_ratio_pct: string
  warehouse_name?: string
}

type MasterCustomer = {
  id: string
  customer_name: string
  customer_code: string
}

type MasterWarehouse = {
  id: string
  warehouse_name: string
  warehouse_code: string
}

type ParsedLine = {
  rowNumber: number
  templateName: string
  customer: MasterCustomer
  warehouse: MasterWarehouse
  ratioBasisPoints: number
}

type RowError = {
  rowNumber: number
  message: string
}

type ImportSummary = {
  totalRows: number
  templateRows: number
  templateCount: number
  overwriteTemplates: number
  errorRows: number
}

export type PlanSplitTemplateImportPreview = {
  summary: ImportSummary
  errors: RowError[]
  rows: Array<{
    rowNumber: number
    templateName: string
    customerName: string
    warehouseName: string
    ratioPct: string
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
  if (typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') return value.text.trim()
    if ('result' in value && value.result !== undefined && value.result !== null) return String(value.result).trim()
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('').trim()
    }
  }
  return String(value).trim()
}

function numericCellValue(cell: ExcelJS.Cell): number | null {
  const value = cell.value
  if (typeof value === 'number') return value
  if (value && typeof value === 'object' && 'result' in value && typeof value.result === 'number') return value.result
  return null
}

function isPercentFormatted(cell: ExcelJS.Cell): boolean {
  return typeof cell.numFmt === 'string' && cell.numFmt.includes('%')
}

function numericRatioBasisPoints(value: number, percentFormatted: boolean): number | 'invalid' {
  if (!Number.isFinite(value) || value <= 0) return 'invalid'
  const scaled = value * (percentFormatted ? 10_000 : 100)
  const basisPoints = Math.round(scaled)
  if (!Number.isSafeInteger(basisPoints) || basisPoints > 999_999 || Math.abs(scaled - basisPoints) > 1e-7) {
    return 'invalid'
  }
  return basisPoints
}

function textRatioBasisPoints(value: string): number | 'invalid' {
  const text = value.replace(/%$/, '')
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text)
  if (!match) return 'invalid'
  const integer = match[1].replace(/^0+(?=\d)/, '')
  if (integer.length > 4) return 'invalid'
  const basisPoints = Number(integer) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  return basisPoints > 0 ? basisPoints : 'invalid'
}

function formatRatioBasisPoints(basisPoints: number): string {
  return `${Math.trunc(basisPoints / 100)}.${String(basisPoints % 100).padStart(2, '0')}`
}

function ratioValue(cell: ExcelJS.Cell): number | null | 'invalid' {
  const numericValue = numericCellValue(cell)
  if (numericValue !== null) {
    return numericRatioBasisPoints(numericValue, isPercentFormatted(cell))
  }

  const text = cellText(cell)
  if (!text) return null
  return textRatioBasisPoints(text)
}

function groupKey(customerId: string, templateName: string) {
  return `${customerId}\u0000${templateName.trim()}`
}

function templateDto(row: TemplateRow, lines: TemplateLineRow[]) {
  return {
    id: row.id,
    customerId: row.customer_id,
    customerName: row.customer_name,
    templateName: row.template_name,
    seasonLabel: row.season_label,
    status: row.status,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lines: lines.map((line) => ({
      id: line.id,
      templateId: line.template_id,
      customerId: line.customer_id,
      warehouseId: line.warehouse_id,
      warehouseName: line.warehouse_name,
      splitRatioPct: Number(line.split_ratio_pct).toFixed(2),
    })),
  }
}

async function getMasters(pool: Queryable, customerId?: string) {
  const [customers, warehouses] = await Promise.all([
    pool.query<MasterCustomer>(
      `select id, customer_name, customer_code
       from customers
       ${customerId ? 'where id = $1' : ''}
       order by customer_code`,
      customerId ? [customerId] : [],
    ),
    pool.query<MasterWarehouse>(
      `select id, warehouse_name, warehouse_code
       from warehouses
       where status = 'active'
       order by warehouse_code`,
    ),
  ])
  return { customers: customers.rows, warehouses: warehouses.rows }
}

async function getSelectedCustomer(pool: Queryable, customerId: string): Promise<MasterCustomer> {
  const { customers } = await getMasters(pool, customerId)
  const customer = customers[0]
  if (!customer) badRequest('请选择有效客户')
  return customer
}

export async function listCustomerPlanSplitTemplates(pool: Queryable, filters: Record<string, unknown> = {}) {
  const params: unknown[] = []
  const clauses = ["t.status = 'active'"]
  if (filters.customerId) {
    params.push(String(filters.customerId))
    clauses.push(`t.customer_id = $${params.length}`)
  }
  if (Array.isArray(filters.customerIds) && filters.customerIds.length > 0) {
    const customerIds = filters.customerIds.map((value) => String(value)).filter(Boolean)
    if (customerIds.length > 0) {
      const placeholders = customerIds.map((_, index) => `$${params.length + index + 1}`).join(', ')
      params.push(...customerIds)
      clauses.push(`t.customer_id in (${placeholders})`)
    }
  }
  const templates = await pool.query<TemplateRow>(
    `select t.*, c.customer_name
     from customer_plan_split_templates t
     join customers c on c.id = t.customer_id
     where ${clauses.join(' and ')}
     order by c.customer_code, t.template_name, t.season_label nulls first, t.updated_at desc`,
    params,
  )
  if (templates.rows.length === 0) return []
  const templateIds = templates.rows.map((row) => row.id)
  const lines = await pool.query<TemplateLineRow>(
    `select l.*, w.warehouse_name
     from customer_plan_split_template_lines l
     join warehouses w on w.id = l.warehouse_id
     where l.template_id in (${templateIds.map((_, index) => `$${index + 1}`).join(', ')})
     order by l.template_id, w.warehouse_code`,
    templateIds,
  )
  const byTemplate = new Map<string, TemplateLineRow[]>()
  for (const line of lines.rows) {
    const rows = byTemplate.get(line.template_id) ?? []
    rows.push(line)
    byTemplate.set(line.template_id, rows)
  }
  return templates.rows.map((row) => templateDto(row, byTemplate.get(row.id) ?? []))
}

export async function createCustomerPlanSplitTemplateWorkbook(pool: Queryable, customerId: string): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户计划分摊模板')
  sheet.addRow([...headers])
  const customer = await getSelectedCustomer(pool, customerId)
  const { warehouses } = await getMasters(pool, customerId)
  const templates = await pool.query<{ id: string; template_name: string }>(
    `select id, template_name
     from customer_plan_split_templates
     where customer_id = $1
       and status = 'active'
     order by template_name,
              case when season_label is null then 0 else 1 end,
              updated_at desc,
              id`,
    [customer.id],
  )
  const canonicalTemplateIds: string[] = []
  const seenTemplateNames = new Set<string>()
  for (const template of templates.rows) {
    if (seenTemplateNames.has(template.template_name)) continue
    seenTemplateNames.add(template.template_name)
    canonicalTemplateIds.push(template.id)
  }
  let existingRows: Array<{
    template_name: string
    warehouse_name: string
    split_ratio_pct: string
  }> = []
  if (canonicalTemplateIds.length > 0) {
    const result = await pool.query<{
      template_name: string
      warehouse_name: string
      split_ratio_pct: string
    }>(
      `select t.template_name, w.warehouse_name, l.split_ratio_pct
       from customer_plan_split_templates t
       join customer_plan_split_template_lines l on l.template_id = t.id
       join warehouses w on w.id = l.warehouse_id
       where t.id in (${canonicalTemplateIds.map((_, index) => `$${index + 1}`).join(', ')})
       order by t.template_name, w.warehouse_code`,
      canonicalTemplateIds,
    )
    existingRows = result.rows
  }
  if (existingRows.length > 0) {
    for (const row of existingRows) {
      sheet.addRow([row.template_name, row.warehouse_name, row.split_ratio_pct])
    }
  } else {
    for (const warehouse of warehouses) {
      sheet.addRow(['默认模板', warehouse.warehouse_name, ''])
    }
  }
  sheet.columns.forEach((column) => {
    column.width = 18
  })
  sheet.getRow(1).font = { bold: true }
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

async function existingTemplateCount(pool: Queryable, customerId: string, templateName: string) {
  const result = await pool.query<{ count: number }>(
    `select count(*)::int as count
     from customer_plan_split_templates
     where customer_id = $1
       and template_name = $2`,
    [customerId, templateName],
  )
  return Number(result.rows[0]?.count ?? 0)
}

async function parseWorkbook(pool: Queryable, customerId: string, buffer: Buffer): Promise<{
  summary: ImportSummary
  errors: RowError[]
  parsedLines: ParsedLine[]
}> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0])
  const sheet = workbook.worksheets[0]
  if (!sheet) badRequest('客户计划分摊模板没有工作表')

  const customer = await getSelectedCustomer(pool, customerId)
  const { warehouses } = await getMasters(pool)
  const warehouseByName = new Map(warehouses.map((row) => [row.warehouse_name.trim(), row]))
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
    badRequestWithDetails('客户计划分摊模板列名不正确', { missingHeaders, unknownHeaders })
  }

  const errors: RowError[] = []
  const parsedLines: ParsedLine[] = []
  let totalRows = 0
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber)
    const templateName = cellText(row.getCell(headerMap.get('模板名称') ?? 1))
    const warehouseName = cellText(row.getCell(headerMap.get('仓库名称') ?? 2))
    const ratioBasisPoints = ratioValue(row.getCell(headerMap.get('分摊比例%') ?? 3))

    if (!templateName && !warehouseName && ratioBasisPoints === null) {
      continue
    }
    totalRows += 1
    if (ratioBasisPoints === null) {
      errors.push({ rowNumber, message: '分摊比例必填' })
      continue
    }
    if (!templateName) {
      errors.push({ rowNumber, message: '模板名称必填' })
      continue
    }
    const warehouse = warehouseByName.get(warehouseName)
    if (!warehouse) {
      errors.push({ rowNumber, message: '仓库名称不属于系统启用大仓' })
      continue
    }
    if (ratioBasisPoints === 'invalid') {
      errors.push({ rowNumber, message: '分摊比例必须是大于 0 且最多 2 位小数的普通十进制数字' })
      continue
    }
    parsedLines.push({
      rowNumber,
      templateName,
      customer,
      warehouse,
      ratioBasisPoints,
    })
  }

  const seenWarehouseByGroup = new Map<string, Set<string>>()
  const groupTotals = new Map<string, { totalBasisPoints: number; rowNumber: number; customerId: string; templateName: string }>()
  for (const line of parsedLines) {
    const key = groupKey(line.customer.id, line.templateName)
    const seen = seenWarehouseByGroup.get(key) ?? new Set<string>()
    if (seen.has(line.warehouse.id)) {
      errors.push({ rowNumber: line.rowNumber, message: '同一个模板内同一仓库不能重复配置' })
    }
    seen.add(line.warehouse.id)
    seenWarehouseByGroup.set(key, seen)
    const group = groupTotals.get(key) ?? {
      totalBasisPoints: 0,
      rowNumber: line.rowNumber,
      customerId: line.customer.id,
      templateName: line.templateName,
    }
    group.totalBasisPoints += line.ratioBasisPoints
    groupTotals.set(key, group)
  }
  for (const group of groupTotals.values()) {
    if (group.totalBasisPoints !== 10_000) {
      errors.push({ rowNumber: group.rowNumber, message: `同一模板的大仓比例合计必须等于 100%，当前为 ${formatRatioBasisPoints(group.totalBasisPoints)}%` })
    }
  }

  let overwriteTemplates = 0
  for (const group of groupTotals.values()) {
    if (await existingTemplateCount(pool, group.customerId, group.templateName)) {
      overwriteTemplates += 1
    }
  }

  return {
    summary: {
      totalRows,
      templateRows: parsedLines.length,
      templateCount: groupTotals.size,
      overwriteTemplates,
      errorRows: errors.length,
    },
    errors,
    parsedLines,
  }
}

export async function previewCustomerPlanSplitTemplateImport(
  pool: Queryable,
  customerId: string,
  buffer: Buffer,
): Promise<PlanSplitTemplateImportPreview> {
  const parsed = await parseWorkbook(pool, customerId, buffer)
  return {
    summary: parsed.summary,
    errors: parsed.errors,
    rows: parsed.parsedLines.map((line) => ({
      rowNumber: line.rowNumber,
      templateName: line.templateName,
      customerName: line.customer.customer_name,
      warehouseName: line.warehouse.warehouse_name,
      ratioPct: formatRatioBasisPoints(line.ratioBasisPoints),
    })),
  }
}

export async function confirmCustomerPlanSplitTemplateImport(
  pool: Queryable,
  userId: string | undefined,
  customerId: string,
  buffer: Buffer,
) {
  const parsed = await parseWorkbook(pool, customerId, buffer)
  if (parsed.errors.length) {
    badRequestWithDetails('客户计划分摊模板存在错误', { summary: parsed.summary, errors: parsed.errors })
  }

  const byGroup = new Map<string, ParsedLine[]>()
  for (const line of parsed.parsedLines) {
    const key = groupKey(line.customer.id, line.templateName)
    byGroup.set(key, [...(byGroup.get(key) ?? []), line])
  }

  await withTransaction(pool, async (client) => {
    for (const lines of byGroup.values()) {
      const first = lines[0]
      const existing = await client.query<{ id: string }>(
        `select id
         from customer_plan_split_templates
         where customer_id = $1
           and template_name = $2
         order by season_label nulls first, updated_at desc, id
         for update`,
        [first.customer.id, first.templateName],
      )
      const templateId = existing.rows[0]?.id ?? createId('SPLIT-TPL')
      if (existing.rows.length > 1) {
        await client.query(
          'delete from customer_plan_split_templates where id = any($1) and id <> $2',
          [existing.rows.map((row) => row.id), templateId],
        )
      }
      if (existing.rows[0]) {
        await client.query(
          `update customer_plan_split_templates
           set template_name = $2,
               season_label = null,
               status = 'active',
               updated_at = now()
           where id = $1`,
          [templateId, first.templateName],
        )
        await client.query('delete from customer_plan_split_template_lines where template_id = $1', [templateId])
      } else {
        await client.query(
          `insert into customer_plan_split_templates
            (id, customer_id, template_name, season_label, status, created_by)
           values ($1, $2, $3, $4, 'active', $5)`,
          [templateId, first.customer.id, first.templateName, null, userId ?? null],
        )
      }
      for (const line of lines) {
        await client.query(
          `insert into customer_plan_split_template_lines
            (id, template_id, customer_id, warehouse_id, split_ratio_pct)
           values ($1, $2, $3, $4, $5)`,
          [createId('SPLIT-TPL-LINE'), templateId, line.customer.id, line.warehouse.id, formatRatioBasisPoints(line.ratioBasisPoints)],
        )
      }
      await logOperation(client, {
        userId,
        actionType: 'customer_plan_split_template_import',
        objectType: 'customer_plan_split_template',
        objectId: templateId,
        newValue: {
          templateId,
          customerId: first.customer.id,
          templateName: first.templateName,
          lineCount: lines.length,
        },
      })
    }
  })

  return {
    summary: parsed.summary,
    rows: parsed.parsedLines.map((line) => ({
      rowNumber: line.rowNumber,
      templateName: line.templateName,
      customerName: line.customer.customer_name,
      warehouseName: line.warehouse.warehouse_name,
      ratioPct: formatRatioBasisPoints(line.ratioBasisPoints),
    })),
  }
}

export async function deleteCustomerPlanSplitTemplate(pool: Queryable, userId: string | undefined, id: string) {
  return withTransaction(pool, async (client) => {
    const existing = await client.query<TemplateRow>(
      `select *
       from customer_plan_split_templates
       where id = $1
       for update`,
      [id],
    )
    const template = existing.rows[0]
    if (!template) notFound('分摊模板不存在')
    await client.query('delete from customer_plan_split_templates where id = $1', [id])
    await logOperation(client, {
      userId,
      actionType: 'delete',
      objectType: 'customer_plan_split_template',
      objectId: id,
      oldValue: {
        id,
        customerId: template.customer_id,
        templateName: template.template_name,
      },
      newValue: { id, deleted: true },
    })
    return { id, deleted: true }
  })
}
