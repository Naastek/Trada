import ExcelJS from 'exceljs'
import { badRequest, badRequestWithDetails } from '../../shared/errors'
import { createId } from '../../shared/ids'
import type { Queryable, TransactionCapable } from '../../shared/types'
import { logOperation } from '../operationLog/operationLogService'

const headers = ['模板名称', '季节', '客户名称', '仓库名称', '分摊比例%'] as const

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
  seasonLabel: string | null
  customer: MasterCustomer
  warehouse: MasterWarehouse
  ratioPct: number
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
    seasonLabel: string | null
    customerName: string
    warehouseName: string
    ratioPct: string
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
  if (typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') return value.text.trim()
    if ('result' in value && value.result !== undefined && value.result !== null) return String(value.result).trim()
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('').trim()
    }
  }
  return String(value).trim()
}

function ratioValue(cell: ExcelJS.Cell): number | null | 'invalid' {
  const text = cellText(cell).replace(/%$/, '').trim()
  if (!text) return null
  const parsed = Number(text)
  if (!Number.isFinite(parsed) || parsed <= 0) return 'invalid'
  return parsed
}

function groupKey(customerId: string, templateName: string, seasonLabel: string | null) {
  return `${customerId}\u0000${templateName.trim()}\u0000${seasonLabel ?? ''}`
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

async function getMasters(pool: Queryable) {
  const [customers, warehouses] = await Promise.all([
    pool.query<MasterCustomer>('select id, customer_name, customer_code from customers order by customer_code'),
    pool.query<MasterWarehouse>(
      `select id, warehouse_name, warehouse_code
       from warehouses
       where status = 'active'
       order by warehouse_code`,
    ),
  ])
  return { customers: customers.rows, warehouses: warehouses.rows }
}

export async function listCustomerPlanSplitTemplates(pool: Queryable, filters: Record<string, unknown> = {}) {
  const params: unknown[] = []
  const clauses = ["t.status = 'active'"]
  if (filters.customerId) {
    params.push(String(filters.customerId))
    clauses.push(`t.customer_id = $${params.length}`)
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

export async function createCustomerPlanSplitTemplateWorkbook(pool: Queryable): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户计划分摊模板')
  sheet.addRow([...headers])
  const { customers, warehouses } = await getMasters(pool)
  for (const customer of customers) {
    for (const warehouse of warehouses) {
      sheet.addRow(['默认模板', '', customer.customer_name, warehouse.warehouse_name, ''])
    }
  }
  sheet.columns.forEach((column) => {
    column.width = 18
  })
  sheet.getRow(1).font = { bold: true }
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

async function existingTemplateCount(pool: Queryable, customerId: string, templateName: string, seasonLabel: string | null) {
  const result = await pool.query<{ count: number }>(
    `select count(*)::int as count
     from customer_plan_split_templates
     where customer_id = $1
       and template_name = $2
       and coalesce(season_label, '') = coalesce($3, '')`,
    [customerId, templateName, seasonLabel],
  )
  return Number(result.rows[0]?.count ?? 0)
}

async function parseWorkbook(pool: Queryable, buffer: Buffer): Promise<{
  summary: ImportSummary
  errors: RowError[]
  parsedLines: ParsedLine[]
}> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0])
  const sheet = workbook.worksheets[0]
  if (!sheet) badRequest('客户计划分摊模板没有工作表')

  const { customers, warehouses } = await getMasters(pool)
  const customerByName = new Map(customers.map((row) => [row.customer_name.trim(), row]))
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
    const seasonLabelText = cellText(row.getCell(headerMap.get('季节') ?? 2))
    const customerName = cellText(row.getCell(headerMap.get('客户名称') ?? 3))
    const warehouseName = cellText(row.getCell(headerMap.get('仓库名称') ?? 4))
    const ratioPct = ratioValue(row.getCell(headerMap.get('分摊比例%') ?? 5))

    if (!templateName && !seasonLabelText && !customerName && !warehouseName && ratioPct === null) {
      continue
    }
    if (ratioPct === null) {
      continue
    }
    totalRows += 1
    if (!templateName) {
      errors.push({ rowNumber, message: '模板名称必填' })
      continue
    }
    const customer = customerByName.get(customerName)
    if (!customer) {
      errors.push({ rowNumber, message: '客户名称不属于系统客户' })
      continue
    }
    const warehouse = warehouseByName.get(warehouseName)
    if (!warehouse) {
      errors.push({ rowNumber, message: '仓库名称不属于系统启用大仓' })
      continue
    }
    if (ratioPct === 'invalid') {
      errors.push({ rowNumber, message: '分摊比例必须是大于 0 的数字' })
      continue
    }
    parsedLines.push({
      rowNumber,
      templateName,
      seasonLabel: seasonLabelText || null,
      customer,
      warehouse,
      ratioPct,
    })
  }

  const seenWarehouseByGroup = new Map<string, Set<string>>()
  const groupTotals = new Map<string, { total: number; rowNumber: number; customerId: string; templateName: string; seasonLabel: string | null }>()
  for (const line of parsedLines) {
    const key = groupKey(line.customer.id, line.templateName, line.seasonLabel)
    const seen = seenWarehouseByGroup.get(key) ?? new Set<string>()
    if (seen.has(line.warehouse.id)) {
      errors.push({ rowNumber: line.rowNumber, message: '同一个模板内同一仓库不能重复配置' })
    }
    seen.add(line.warehouse.id)
    seenWarehouseByGroup.set(key, seen)
    const group = groupTotals.get(key) ?? {
      total: 0,
      rowNumber: line.rowNumber,
      customerId: line.customer.id,
      templateName: line.templateName,
      seasonLabel: line.seasonLabel,
    }
    group.total += line.ratioPct
    groupTotals.set(key, group)
  }
  for (const group of groupTotals.values()) {
    if (Math.abs(group.total - 100) > 0.01) {
      errors.push({ rowNumber: group.rowNumber, message: `同一模板的大仓比例合计必须等于 100%，当前为 ${group.total.toFixed(2)}%` })
    }
  }

  let overwriteTemplates = 0
  for (const group of groupTotals.values()) {
    if (await existingTemplateCount(pool, group.customerId, group.templateName, group.seasonLabel)) {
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
  buffer: Buffer,
): Promise<PlanSplitTemplateImportPreview> {
  const parsed = await parseWorkbook(pool, buffer)
  return {
    summary: parsed.summary,
    errors: parsed.errors,
    rows: parsed.parsedLines.map((line) => ({
      rowNumber: line.rowNumber,
      templateName: line.templateName,
      seasonLabel: line.seasonLabel,
      customerName: line.customer.customer_name,
      warehouseName: line.warehouse.warehouse_name,
      ratioPct: line.ratioPct.toFixed(2),
    })),
  }
}

export async function confirmCustomerPlanSplitTemplateImport(
  pool: Queryable,
  userId: string | undefined,
  buffer: Buffer,
) {
  const parsed = await parseWorkbook(pool, buffer)
  if (parsed.errors.length) {
    badRequestWithDetails('客户计划分摊模板存在错误', { summary: parsed.summary, errors: parsed.errors })
  }

  const byGroup = new Map<string, ParsedLine[]>()
  for (const line of parsed.parsedLines) {
    const key = groupKey(line.customer.id, line.templateName, line.seasonLabel)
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
           and coalesce(season_label, '') = coalesce($3, '')
         order by updated_at desc, id`,
        [first.customer.id, first.templateName, first.seasonLabel],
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
               season_label = $3,
               status = 'active',
               updated_at = now()
           where id = $1`,
          [templateId, first.templateName, first.seasonLabel],
        )
        await client.query('delete from customer_plan_split_template_lines where template_id = $1', [templateId])
      } else {
        await client.query(
          `insert into customer_plan_split_templates
            (id, customer_id, template_name, season_label, status, created_by)
           values ($1, $2, $3, $4, 'active', $5)`,
          [templateId, first.customer.id, first.templateName, first.seasonLabel, userId ?? null],
        )
      }
      for (const line of lines) {
        await client.query(
          `insert into customer_plan_split_template_lines
            (id, template_id, customer_id, warehouse_id, split_ratio_pct)
           values ($1, $2, $3, $4, $5)`,
          [createId('SPLIT-TPL-LINE'), templateId, line.customer.id, line.warehouse.id, line.ratioPct.toFixed(2)],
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
          seasonLabel: first.seasonLabel,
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
      seasonLabel: line.seasonLabel,
      customerName: line.customer.customer_name,
      warehouseName: line.warehouse.warehouse_name,
      ratioPct: line.ratioPct.toFixed(2),
    })),
  }
}
