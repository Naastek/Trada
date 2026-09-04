import { parseDateOnly } from '../../shared/dates.js'
import { HttpError, badRequest } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import { resolveProductQuantity } from '../shared/productQuantity.js'
import { productPackageUnit } from '../shared/productPackaging.js'
import {
  type MappingIssue,
  type OrderFieldMapping,
  type PlanFieldMapping,
  normalizeFieldLabel,
} from './feishuBitableContract.js'

type MasterIdentity = {
  id: string
  code: string
  name: string
}

type ProductMaster = MasterIdentity & {
  box_weight_kg: string
  package_unit?: string
}

export type MappedPlanDraft = {
  recordId: string
  customerId: string
  productId: string
  planStartDate: string
  planEndDate: string
  totalQtyTon?: string
  totalBoxQty?: number
  packageUnit: string
  packageWeightKg: string
  splits: Array<{ warehouseId: string; splitQtyTon?: string; splitBoxQty: number }>
}

export type MappedOrderDraft = {
  recordId: string
  customerId: string
  warehouseId: string
  productId: string
  outboundDate: string
  qtyTon?: string
  boxQty?: number
  packageUnit: string
  packageWeightKg: string
  remark: string | null
}

export function unwrapFeishuText(value: unknown): string {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value).trim()
  }
  if (Array.isArray(value)) {
    return value.map((item) => unwrapFeishuText(item)).filter(Boolean).join('')
  }
  if (typeof value === 'object') {
    const row = value as Record<string, unknown>
    if (typeof row.text === 'string') return row.text.trim()
    if (typeof row.name === 'string') return row.name.trim()
    if (Array.isArray(row.text)) return unwrapFeishuText(row.text)
  }
  return String(value).trim()
}

function unwrapSingleFeishuValue(value: unknown, label: string): string {
  if (Array.isArray(value)) {
    if (value.length !== 1) badRequest(`${label}必须选择一个选项`)
    return unwrapFeishuText(value[0])
  }
  return unwrapFeishuText(value)
}

function fieldValue(fields: Record<string, unknown>, label: string): unknown {
  const expected = normalizeFieldLabel(label)
  if (!expected) return undefined
  if (Object.prototype.hasOwnProperty.call(fields, expected)) return fields[expected]
  for (const [key, value] of Object.entries(fields)) {
    if (normalizeFieldLabel(key) === expected) return value
  }
  return undefined
}

function shanghaiDate(value: Date): string | null {
  if (Number.isNaN(value.valueOf())) return null
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  const year = values.year
  const month = values.month
  const day = values.day
  return year && month && day ? `${year}-${month}-${day}` : null
}

export function parseFeishuDate(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'number' && Number.isFinite(value)) {
    const millis = value > 10_000_000_000 ? value : value * 1_000
    return shanghaiDate(new Date(millis))
  }
  const text = unwrapFeishuText(value)
  if (/^\d{13}$/.test(text)) {
    return shanghaiDate(new Date(Number(text)))
  }
  return parseDateOnly(text)
}

export function parsePlanMonthRange(value: unknown): { start: string; end: string } | null {
  if (value === undefined || value === null || value === '') return null
  const standardDate = parseFeishuDate(value)
  let year: number
  let month: number

  if (standardDate) {
    year = Number(standardDate.slice(0, 4))
    month = Number(standardDate.slice(5, 7))
  } else {
    const text = unwrapFeishuText(value)
    const match = /^(\d{4})[-/.年](\d{1,2})月?$/.exec(text) ?? /^(\d{4})(\d{2})$/.exec(text)
    if (!match) return null
    year = Number(match[1])
    month = Number(match[2])
  }

  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12 || year < 2000 || year > 2100) {
    return null
  }

  const start = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`
  const lastDayDate = new Date(Date.UTC(year, month, 0))
  const end = lastDayDate.toISOString().slice(0, 10)
  return { start, end }
}

function matchExplicitMapping<T extends MasterIdentity>(
  value: string,
  mapping: Record<string, string> | undefined,
  rows: T[],
  label: string,
): T {
  if (!value) throw new Error(`缺少${label}`)
  const targetId = mapping?.[value]
  if (!targetId) throw new Error(`${label}“${value}”尚未在设置中手动匹配`)
  const matched = rows.find((row) => row.id === targetId)
  if (!matched) throw new Error(`${label}映射目标“${targetId}”已失效，请在设置中重新选择`)
  return matched
}

function resolveBoxQuantity(quantityValue: unknown, product: ProductMaster, totalLabel: string, allowZero = false) {
  if (productPackageUnit(product) !== '箱') {
    throw new Error(`产品包装单位为“${productPackageUnit(product)}”，当前飞书只支持以箱数同步；请先维护为“箱”`)
  }
  const boxQty = unwrapSingleFeishuValue(quantityValue, '箱数')
  if (!boxQty) throw new Error('箱数未填写')
  return resolveProductQuantity({ boxQty }, product, totalLabel, `${totalLabel}箱数`, { allowZero })
}

async function loadCustomers(pool: Queryable): Promise<MasterIdentity[]> {
  const result = await pool.query<MasterIdentity>(
    'select id, customer_code as code, customer_name as name from customers',
  )
  return result.rows
}

async function loadProducts(pool: Queryable): Promise<ProductMaster[]> {
  const result = await pool.query<ProductMaster>(
    `select id, product_code as code, product_name as name, box_weight_kg, package_unit
     from products
     where status = 'active'`,
  )
  return result.rows
}

async function loadWarehouses(pool: Queryable): Promise<MasterIdentity[]> {
  const result = await pool.query<MasterIdentity>(
    `select id, warehouse_code as code, warehouse_name as name
     from warehouses
     where status = 'active'`,
  )
  return result.rows
}

function issue(table: MappingIssue['table'], recordId: string, message: string, field?: string): MappingIssue {
  return field ? { table, recordId, field, message } : { table, recordId, message }
}

export async function mapPlanRecords(
  pool: Queryable,
  records: Array<{ recordId: string; fields: Record<string, unknown> }>,
  mapping: PlanFieldMapping,
): Promise<{ drafts: MappedPlanDraft[]; issues: MappingIssue[] }> {
  const [customers, products, warehouses] = await Promise.all([
    loadCustomers(pool),
    loadProducts(pool),
    loadWarehouses(pool),
  ])
  const drafts: MappedPlanDraft[] = []
  const issues: MappingIssue[] = []

  for (const record of records) {
    try {
      const customerText = unwrapSingleFeishuValue(fieldValue(record.fields, mapping.customer), '客户')
      const productText = unwrapSingleFeishuValue(fieldValue(record.fields, mapping.product), '产品')
      const monthRange = parsePlanMonthRange(fieldValue(record.fields, mapping.planDate))
      if (!monthRange) throw new Error('计划月份无效')
      const customer = matchExplicitMapping(customerText, mapping.customerMapping, customers, '客户')
      const product = matchExplicitMapping(productText, mapping.productMapping, products, '产品')
      const warehouse = matchExplicitMapping(
        unwrapSingleFeishuValue(fieldValue(record.fields, mapping.warehouse), '港口大仓'),
        mapping.warehouseMapping,
        warehouses,
        '港口大仓',
      )
      const quantity = resolveBoxQuantity(fieldValue(record.fields, mapping.quantity), product, '计划总量', true)
      const splits = [{ warehouseId: warehouse.id, splitBoxQty: quantity.boxQty }]

      drafts.push({
        recordId: record.recordId,
        customerId: customer.id,
        productId: product.id,
        planStartDate: monthRange.start,
        planEndDate: monthRange.end,
        totalQtyTon: quantity.qtyTon,
        totalBoxQty: quantity.boxQty,
        packageUnit: productPackageUnit(product),
        packageWeightKg: String(product.box_weight_kg),
        splits,
      })
    } catch (error) {
      const message = error instanceof HttpError || error instanceof Error ? error.message : '计划记录无法映射'
      const planId = unwrapFeishuText(record.fields['计划 ID'] || record.fields['planId'] || '')
      const custName = unwrapFeishuText(fieldValue(record.fields, mapping.customer))
      const tag = [planId, custName].filter(Boolean).join(' ')
      issues.push(issue('plans', record.recordId, tag ? `${message}（${tag}）` : message))
    }
  }

  return { drafts, issues }
}

export async function mapOrderRecords(
  pool: Queryable,
  records: Array<{ recordId: string; fields: Record<string, unknown> }>,
  mapping: OrderFieldMapping,
): Promise<{ drafts: MappedOrderDraft[]; issues: MappingIssue[] }> {
  const [customers, products, warehouses] = await Promise.all([
    loadCustomers(pool),
    loadProducts(pool),
    loadWarehouses(pool),
  ])
  const drafts: MappedOrderDraft[] = []
  const issues: MappingIssue[] = []

  for (const record of records) {
    try {
      const customer = matchExplicitMapping(
        unwrapSingleFeishuValue(fieldValue(record.fields, mapping.customer), '客户'),
        mapping.customerMapping,
        customers,
        '客户',
      )
      const product = matchExplicitMapping(
        unwrapSingleFeishuValue(fieldValue(record.fields, mapping.product), '产品'),
        mapping.productMapping,
        products,
        '产品',
      )
      const warehouse = matchExplicitMapping(
        unwrapSingleFeishuValue(fieldValue(record.fields, mapping.warehouse), '港口大仓'),
        mapping.warehouseMapping,
        warehouses,
        '港口大仓',
      )
      const outboundDate = parseFeishuDate(fieldValue(record.fields, mapping.outboundDate))
      if (!outboundDate) throw new Error('出货日期无效')
      const quantity = resolveBoxQuantity(fieldValue(record.fields, mapping.quantity), product, '订单总量')
      const remark = unwrapFeishuText(fieldValue(record.fields, mapping.remark))
      drafts.push({
        recordId: record.recordId,
        customerId: customer.id,
        warehouseId: warehouse.id,
        productId: product.id,
        outboundDate,
        qtyTon: quantity.qtyTon,
        boxQty: quantity.boxQty,
        packageUnit: productPackageUnit(product),
        packageWeightKg: String(product.box_weight_kg),
        remark: remark || null,
      })
    } catch (error) {
      const message = error instanceof HttpError || error instanceof Error ? error.message : '订单记录无法映射'
      const orderId = unwrapFeishuText(record.fields['订单 ID'] || record.fields['orderId'] || '')
      const custName = unwrapFeishuText(fieldValue(record.fields, mapping.customer))
      const tag = [orderId, custName].filter(Boolean).join(' ')
      issues.push(issue('orders', record.recordId, tag ? `${message}（${tag}）` : message))
    }
  }

  return { drafts, issues }
}
