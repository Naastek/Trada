import { badRequest, notFound } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'

export type InventoryImportTemplateRules = {
  totalRowPolicy: 'ignore' | 'include'
  sheetProductMappings: Record<string, string>
  ignoredSheetNames: string[]
  warehouseColumn: string
  quantityColumn: string
  dataStartRow: number
  quantityUnit: 'ton' | 'kilogram'
  warehouseMappings: Record<string, string | null>
}

export type InventoryImportTemplate = InventoryImportTemplateRules & {
  id: string
  name: string
  isDefault: boolean
  createdAt: string | Date
  updatedAt: string | Date
}

type TemplateDbRow = {
  id: string
  name: string
  is_default: boolean
  total_row_policy: 'ignore' | 'include'
  sheet_product_mappings: Record<string, string> | string
  ignored_sheet_names: string[] | string
  warehouse_column: string
  quantity_column: string
  data_start_row: number
  quantity_unit: 'ton' | 'kilogram'
  warehouse_mappings: Record<string, string | null> | string
  created_at: string | Date
  updated_at: string | Date
}

function plainRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) badRequest(`${label}格式不正确`)
  return value as Record<string, unknown>
}

function jsonRecord<T>(value: T | string): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T
}

function excelColumn(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z]{1,3}$/.test(value.trim())) {
    badRequest(`${label}必须是有效的 Excel 列标识`)
  }
  const normalized = value.trim().toUpperCase()
  let index = 0
  for (const character of normalized) index = index * 26 + character.charCodeAt(0) - 64
  if (index < 1 || index > 16_384) badRequest(`${label}必须是有效的 Excel 列标识`)
  return normalized
}

export function normalizeWarehouseSourceValue(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((token) => token.trim().replace(/[\t ]+/g, ' ').toUpperCase())
    .filter(Boolean)
    .sort((left, right) => left.localeCompare(right, 'en'))
    .join('\n')
}

function templateFromRow(row: TemplateDbRow): InventoryImportTemplate {
  return {
    id: row.id,
    name: row.name,
    isDefault: row.is_default,
    totalRowPolicy: row.total_row_policy,
    sheetProductMappings: jsonRecord(row.sheet_product_mappings),
    ignoredSheetNames: jsonRecord(row.ignored_sheet_names),
    warehouseColumn: row.warehouse_column,
    quantityColumn: row.quantity_column,
    dataStartRow: Number(row.data_start_row),
    quantityUnit: row.quantity_unit,
    warehouseMappings: jsonRecord(row.warehouse_mappings),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function inventoryImportTemplateRuleSnapshot(template: InventoryImportTemplate): InventoryImportTemplateRules {
  return {
    totalRowPolicy: template.totalRowPolicy,
    sheetProductMappings: template.sheetProductMappings,
    ignoredSheetNames: [...template.ignoredSheetNames],
    warehouseColumn: template.warehouseColumn,
    quantityColumn: template.quantityColumn,
    dataStartRow: template.dataStartRow,
    quantityUnit: template.quantityUnit,
    warehouseMappings: template.warehouseMappings,
  }
}

export async function validateInventoryImportTemplateRules(pool: Queryable, input: unknown): Promise<InventoryImportTemplateRules> {
  const body = plainRecord(input, '库存导入模板')
  if (body.totalRowPolicy !== 'ignore' && body.totalRowPolicy !== 'include') {
    badRequest('合计行规则必须是 ignore 或 include')
  }
  if (body.quantityUnit !== 'ton' && body.quantityUnit !== 'kilogram') {
    badRequest('库存单位必须是 ton 或 kilogram')
  }
  const dataStartRow = Number(body.dataStartRow)
  if (!Number.isInteger(dataStartRow) || dataStartRow < 1 || dataStartRow > 1_048_576) {
    badRequest('数据起始行必须是有效的 Excel 行号')
  }
  const warehouseColumn = excelColumn(body.warehouseColumn, '仓库列')
  const quantityColumn = excelColumn(body.quantityColumn, '库存列')
  if (warehouseColumn === quantityColumn) badRequest('仓库列和库存列不能相同')

  const rawSheetMappings = plainRecord(body.sheetProductMappings, '工作表产品映射')
  const sheetProductMappings: Record<string, string> = {}
  for (const [sheetName, productId] of Object.entries(rawSheetMappings)) {
    if (!sheetName || typeof productId !== 'string' || !productId.trim()) {
      badRequest('每个工作表都必须精确映射到系统产品')
    }
    sheetProductMappings[sheetName] = productId.trim()
  }
  if (Object.keys(sheetProductMappings).length === 0) badRequest('至少配置一个工作表产品映射')

  const rawIgnoredSheetNames = body.ignoredSheetNames ?? []
  if (!Array.isArray(rawIgnoredSheetNames)) badRequest('忽略工作表名称必须是数组')
  const ignoredSheetNames: string[] = []
  const ignoredSheetNameSet = new Set<string>()
  for (const rawSheetName of rawIgnoredSheetNames) {
    if (typeof rawSheetName !== 'string' || !rawSheetName.trim()) {
      badRequest('忽略工作表名称不能为空')
    }
    const sheetName = rawSheetName.trim()
    if (ignoredSheetNameSet.has(sheetName)) badRequest('忽略工作表名称不能重复')
    if (sheetName in sheetProductMappings) badRequest('同一个工作表不能同时配置为产品工作表和忽略工作表')
    ignoredSheetNameSet.add(sheetName)
    ignoredSheetNames.push(sheetName)
  }
  ignoredSheetNames.sort((left, right) => left.localeCompare(right, 'zh-CN'))

  const rawWarehouseMappings = plainRecord(body.warehouseMappings, '仓库映射')
  const warehouseMappings: Record<string, string | null> = {}
  for (const [sourceValue, warehouseId] of Object.entries(rawWarehouseMappings)) {
    const normalized = normalizeWarehouseSourceValue(sourceValue)
    if (!normalized) badRequest('源仓库值不能为空')
    if (warehouseId !== null && (typeof warehouseId !== 'string' || !warehouseId.trim())) {
      badRequest('仓库映射目标必须是系统仓库或 null')
    }
    const target = warehouseId === null ? null : warehouseId.trim()
    if (normalized in warehouseMappings && warehouseMappings[normalized] !== target) {
      badRequest(`源仓库值 ${sourceValue} 归一化后存在冲突映射`)
    }
    warehouseMappings[normalized] = target
  }
  if (Object.keys(warehouseMappings).length === 0) badRequest('至少配置一个仓库映射')

  const [products, warehouses] = await Promise.all([
    pool.query<{ id: string }>("select id from products where status = 'active'"),
    pool.query<{ id: string }>("select id from warehouses where status = 'active'"),
  ])
  const productIds = new Set(products.rows.map((row) => row.id))
  const warehouseIds = new Set(warehouses.rows.map((row) => row.id))
  const unknownProducts = [...new Set(Object.values(sheetProductMappings))].filter((id) => !productIds.has(id))
  const unknownWarehouses = [...new Set(Object.values(warehouseMappings).filter((id): id is string => id !== null))]
    .filter((id) => !warehouseIds.has(id))
  if (unknownProducts.length || unknownWarehouses.length) {
    badRequest('模板映射包含未启用的系统主数据')
  }

  return {
    totalRowPolicy: body.totalRowPolicy,
    sheetProductMappings,
    ignoredSheetNames,
    warehouseColumn,
    quantityColumn,
    dataStartRow,
    quantityUnit: body.quantityUnit,
    warehouseMappings,
  }
}

async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>): Promise<T> {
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

export async function listInventoryImportTemplates(pool: Queryable): Promise<InventoryImportTemplate[]> {
  const result = await pool.query<TemplateDbRow>(
    `select id, name, is_default, total_row_policy, sheet_product_mappings, ignored_sheet_names,
            warehouse_column, quantity_column, data_start_row, quantity_unit,
            warehouse_mappings, created_at, updated_at
     from inventory_import_templates
     order by is_default desc, created_at desc, id`,
  )
  return result.rows.map(templateFromRow)
}

async function readInventoryImportTemplate(pool: Queryable, id: string): Promise<InventoryImportTemplate> {
  const result = await pool.query<TemplateDbRow>(
    `select id, name, is_default, total_row_policy, sheet_product_mappings, ignored_sheet_names,
            warehouse_column, quantity_column, data_start_row, quantity_unit,
            warehouse_mappings, created_at, updated_at
     from inventory_import_templates
     where id = $1`,
    [id],
  )
  if (!result.rows[0]) notFound('库存导入模板不存在')
  return templateFromRow(result.rows[0])
}

export async function getInventoryImportTemplate(pool: Queryable, id: string): Promise<InventoryImportTemplate> {
  const template = await readInventoryImportTemplate(pool, id)
  const sourceTargets = new Map<string, string | null>()
  for (const [source, target] of Object.entries(template.warehouseMappings)) {
    const normalized = normalizeWarehouseSourceValue(source)
    // Legacy rows remain listable for repair, but cannot be used for import
    // when two equivalent source names point to different destinations.
    if (sourceTargets.has(normalized) && sourceTargets.get(normalized) !== target) {
      badRequest('模板存在同名来源仓库的冲突映射，请在模板管理中修改规则并保存为新模板')
    }
    sourceTargets.set(normalized, target)
  }
  return template
}

export async function createInventoryImportTemplate(
  pool: Queryable,
  userId: string | undefined,
  input: unknown,
): Promise<InventoryImportTemplate> {
  const body = plainRecord(input, '库存导入模板')
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 100) badRequest('模板名称必填且不能超过 100 个字符')
  if (body.isDefault !== undefined && typeof body.isDefault !== 'boolean') badRequest('默认模板标记格式不正确')
  const rules = await validateInventoryImportTemplateRules(pool, body)
  const id = createId('INV-IMPORT-TPL')

  return withTransaction(pool, async (client) => {
    const duplicateName = await client.query<{ id: string }>(
      'select id from inventory_import_templates where name = $1 limit 1',
      [name],
    )
    if (duplicateName.rows[0]) badRequest('模板名称已存在，请换一个名称')
    if (body.isDefault === true) {
      await client.query('update inventory_import_templates set is_default = false, updated_at = now() where is_default = true')
    }
    let inserted
    try {
      inserted = await client.query<TemplateDbRow>(
      `insert into inventory_import_templates
        (id, name, is_default, total_row_policy, sheet_product_mappings, ignored_sheet_names, warehouse_column,
         quantity_column, data_start_row, quantity_unit, warehouse_mappings, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       returning id, name, is_default, total_row_policy, sheet_product_mappings, ignored_sheet_names,
                 warehouse_column, quantity_column, data_start_row, quantity_unit,
                 warehouse_mappings, created_at, updated_at`,
      [
        id,
        name,
        body.isDefault === true,
        rules.totalRowPolicy,
        JSON.stringify(rules.sheetProductMappings),
        JSON.stringify(rules.ignoredSheetNames),
        rules.warehouseColumn,
        rules.quantityColumn,
        rules.dataStartRow,
        rules.quantityUnit,
        JSON.stringify(rules.warehouseMappings),
        userId ?? null,
      ],
      )
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
        badRequest('模板名称已存在，请换一个名称')
      }
      throw error
    }
    const template = templateFromRow(inserted.rows[0])
    await logOperation(client, {
      userId,
      actionType: 'create_inventory_import_template',
      objectType: 'inventory_import_template',
      objectId: id,
      newValue: template,
    })
    return template
  })
}

export async function setDefaultInventoryImportTemplate(
  pool: Queryable,
  userId: string | undefined,
  id: string,
): Promise<InventoryImportTemplate> {
  return withTransaction(pool, async (client) => {
    const template = await getInventoryImportTemplate(client, id)
    await client.query('update inventory_import_templates set is_default = false, updated_at = now() where is_default = true')
    await client.query(
      'update inventory_import_templates set is_default = true, updated_at = now() where id = $1',
      [id],
    )
    const updated = await readInventoryImportTemplate(client, id)
    await logOperation(client, {
      userId,
      actionType: 'set_default_inventory_import_template',
      objectType: 'inventory_import_template',
      objectId: id,
      oldValue: { isDefault: template.isDefault },
      newValue: { isDefault: true },
    })
    return updated
  })
}

export async function deleteInventoryImportTemplate(
  pool: Queryable,
  userId: string | undefined,
  id: string,
): Promise<InventoryImportTemplate> {
  return withTransaction(pool, async (client) => {
    const template = await readInventoryImportTemplate(client, id)
    const remaining = await client.query<{ n: number }>(
      'select count(*)::int as n from inventory_import_templates',
    )
    if (Number(remaining.rows[0]?.n) <= 1) badRequest('至少保留一份库存导入模板')
    await client.query('delete from inventory_import_templates where id = $1', [id])
    if (template.isDefault) {
      const nextDefault = await client.query<{ id: string }>(
        `select id
         from inventory_import_templates
         order by created_at desc, id
         limit 1`,
      )
      if (nextDefault.rows[0]) {
        await client.query(
          'update inventory_import_templates set is_default = true, updated_at = now() where id = $1',
          [nextDefault.rows[0].id],
        )
      }
    }
    await logOperation(client, {
      userId,
      actionType: 'delete_inventory_import_template',
      objectType: 'inventory_import_template',
      objectId: id,
      oldValue: template,
    })
    return template
  })
}
