import type { FeishuBitablePublicStatus } from '../feishuBitable'
import type { Product } from '../types'
import { kg, productPackageUnit } from '../utils/format'
import { productSpecification } from '../productSpecification'

export type BitablePreviewRow = {
  recordId: string
  sourceBoxQty: string
  customerId: string
  productId: string
  warehouseId: string
  qtyTon: string
  boxQty: number
  packageUnit?: string
  previousPackageWeightKg?: number | null
  packageWeightKg?: string
  planStartDate?: string
  planEndDate?: string
  arrivalDate?: string | null
}

export type BitablePreview = {
  table: 'plans' | 'orders'
  mode: string
  recordsRead: number
  validCount: number
  issues: Array<{ table: 'plans' | 'orders'; recordId?: string; message: string }>
  rows: BitablePreviewRow[]
  truncated: boolean
}

export type MappingDetectionTable = {
  tableId: string | null
  productField: string | null
  sourceProducts: string[]
  pendingProducts: Array<{ sourceValue: string; reason: 'unmapped' | 'target_unavailable' }>
  recordsRead: number | null
  error: string | null
}

export type MappingDetection = {
  tables: {
    plans: MappingDetectionTable
    orders: MappingDetectionTable
  }
}

export function stokaProductLabel(product: Product) {
  const specification = productSpecification(product)?.trim() || '未填规格说明'
  const packageUnit = productPackageUnit(product)
  const conversion = Number(product.box_weight_kg) > 0 ? `${kg(product.box_weight_kg)} kg/${packageUnit}` : '重量换算待配置'
  return `${product.product_name}（${product.product_code}，${specification}，${conversion}）`
}

export function isMappingDetection(value: unknown): value is MappingDetection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const tables = (value as { tables?: unknown }).tables
  if (!tables || typeof tables !== 'object' || Array.isArray(tables)) return false
  return ['plans', 'orders'].every((key) => {
    const table = (tables as Record<string, unknown>)[key]
    return Boolean(table && typeof table === 'object' && !Array.isArray(table)
      && Array.isArray((table as { sourceProducts?: unknown }).sourceProducts)
      && Array.isArray((table as { pendingProducts?: unknown }).pendingProducts))
  })
}

export function sourceProductsForCurrentMapping(
  table: MappingDetectionTable | undefined,
  tableId: string,
  productField: string,
) {
  if (!table || !mappingDetectionMatchesCurrentConfig(table, tableId, productField)) return []
  return table.sourceProducts
}

export function mappingDetectionMatchesCurrentConfig(
  table: MappingDetectionTable | undefined,
  tableId: string,
  productField: string,
) {
  return Boolean(table
    && table.tableId === (tableId || null)
    && table.productField === (productField || null))
}

export function pendingProductMappingsForCurrentDraft(
  sourceProducts: string[],
  mapping: Record<string, string>,
  products: Product[],
): Array<{ sourceValue: string; reason: 'unmapped' | 'target_unavailable' }> {
  const activeProductIds = new Set(products.filter((product) => product.status === 'active' && product.storage_state !== 'pending').map((product) => product.id))
  return sourceProducts.reduce<Array<{ sourceValue: string; reason: 'unmapped' | 'target_unavailable' }>>((pending, sourceValue) => {
    const targetId = mapping[sourceValue]?.trim()
    if (!targetId) pending.push({ sourceValue, reason: 'unmapped' })
    else if (!activeProductIds.has(targetId)) pending.push({ sourceValue, reason: 'target_unavailable' })
    return pending
  }, [])
}

export function fieldSelectOptions(fieldNames: string[]) {
  return fieldNames.map((name) => ({ value: name, label: name }))
}

export function mappingSelectValue(stored: string | undefined, fieldNames: string[]): string {
  const value = stored?.trim() ?? ''
  return fieldNames.includes(value) ? value : ''
}

export function displayFeishuTime(value: string | null, emptyLabel: string) {
  if (!value) return emptyLabel
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '时间未知'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date) + '，北京时间'
}

export function workspaceIssues(status: FeishuBitablePublicStatus) {
  const configuredTables = (['plans', 'orders'] as const).filter((table) => status.tables[table].configured)
  const issues = (status.lastSyncSummary?.mappingIssues ?? []).filter((issue) => status.tables[issue.table].configured)
  const missingFields = configuredTables.flatMap((table) => status.tables[table].missingFieldLabels ?? [])
  const incompleteMappings = configuredTables.filter((table) => !status.tables[table].fieldMappingComplete)
  const tableReadErrors = configuredTables.filter((table) => Boolean(status.tables[table].lastError))
  return {
    count: issues.length + missingFields.length + incompleteMappings.length + tableReadErrors.length + Number(Boolean(status.lastSyncError)) + Number(Boolean(status.lastProbeError)),
    label: issues.length || missingFields.length || incompleteMappings.length || tableReadErrors.length || status.lastSyncError || status.lastProbeError
      ? '需要处理'
      : '状态正常',
  }
}
