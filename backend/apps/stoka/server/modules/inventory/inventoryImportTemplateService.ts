import { badRequest } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'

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

function plainRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) badRequest(`${label}格式不正确`)
  return value as Record<string, unknown>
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
