import { parseDateOnly } from '../../shared/dates.js'
import { HttpError, badRequest } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import { distributeBoxesByRatio, resolveProductQuantity } from '../shared/productQuantity.js'
import { positiveNumeric12Scale3 } from '../shared/inputValidation.js'
import { packageQuantityLabel, productPackageUnit } from '../shared/productPackaging.js'
import {
  type MappingIssue,
  type OrderFieldMapping,
  type PlanFieldMapping,
  normalizeFieldLabel,
  usesManualQuantityUnit,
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

type TemplateLine = {
  warehouseId: string
  splitRatioPct: string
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

function normalizedIdentity(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, '')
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

function matchIdentity<T extends MasterIdentity>(value: string, rows: T[], label: string): T {
  const text = normalizedIdentity(value)
  if (!text) throw new Error(`缺少${label}`)
  const exactMatches = rows.filter((row) => [row.id, row.code, row.name].map(normalizedIdentity).includes(text))
  if (exactMatches.length === 1) return exactMatches[0]
  if (exactMatches.length > 1) throw new Error(`${label}“${value.trim()}”匹配到多条主数据，请改用编码`)

  if (label.includes('仓')) {
    const pinyinMap: Record<string, string> = {
      'shanghai': '02-sh',
      'chongqing': '03-cq',
      'wuhan': '04-wh',
      'tianjin': '05-txg',
      'xingang': '05-txg',
      'qingdao': '06-qd',
      'dalian': '09-dl',
      'xiamen': '01-xm',
      'shekou': '07-gzhp',
      'huangpu': '07-gzhp',
      'guangzhou': '07-gzhp',
    }
    const lower = text.toLowerCase()
    for (const [key, codePrefix] of Object.entries(pinyinMap)) {
      if (lower.includes(key)) {
        const found = rows.find((r) => r.code.toLowerCase().includes(codePrefix.toLowerCase()))
        if (found) return found
      }
    }
  }

  const prefixMatches = rows.filter((row) => {
    const rowName = normalizedIdentity(row.name)
    const rowCode = normalizedIdentity(row.code)
    return rowName.startsWith(text) || text.startsWith(rowName) || rowCode.startsWith(text) || text.startsWith(rowCode)
  })
  if (prefixMatches.length === 1) return prefixMatches[0]
  if (prefixMatches.length > 1) {
    throw new Error(`${label}“${value.trim()}”匹配到多条主数据，请改用编码或在设置中配置映射`)
  }

  throw new Error(`${label}“${value.trim()}”无法匹配 Stoka 主数据`)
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

function kilogramsToTons(value: unknown, quantityLabel: string): string {
  const normalizedKilograms = positiveNumeric12Scale3(value, quantityLabel)
  const [, fraction = ''] = normalizedKilograms.split('.')
  if (fraction !== '000') {
    badRequest(`${quantityLabel}必须为整千克，无法无损换算为吨`)
  }
  const kilograms = BigInt(normalizedKilograms.split('.')[0])
  const tons = kilograms / 1_000n
  const remainder = String(kilograms % 1_000n).padStart(3, '0')
  return `${tons}.${remainder}`
}

function resolveManualQuantity(
  quantityValue: unknown,
  unitValue: unknown,
  unitMapping: Record<string, string> | undefined,
  product: ProductMaster,
  totalLabel: string,
) {
  const quantityText = unwrapSingleFeishuValue(quantityValue, '数量')
  if (!quantityText) throw new Error('数量未填写')
  const unitText = unwrapSingleFeishuValue(unitValue, '单位')
  if (!unitText) throw new Error('单位未填写')
  const unit = unitMapping?.[unitText]
  if (!unit) throw new Error(`单位“${unitText}”尚未在设置中手动匹配`)
  const packageUnit = productPackageUnit(product)
  const packageLabel = packageQuantityLabel(totalLabel, product)
  if (unit === 'box') {
    if (packageUnit !== '箱') {
      throw new Error(`单位“${unitText}”只适用于包装单位为“箱”的产品；当前产品包装单位为“${packageUnit}”`)
    }
    return resolveProductQuantity({ boxQty: quantityText }, product, totalLabel, packageLabel)
  }
  if (unit.startsWith('package:')) {
    const mappedPackageUnit = unit.slice('package:'.length).normalize('NFKC').trim()
    if (!mappedPackageUnit || mappedPackageUnit !== packageUnit) {
      throw new Error(`单位“${unitText}”映射的包装单位“${mappedPackageUnit || '未填写'}”与产品包装单位“${packageUnit}”不一致`)
    }
    return resolveProductQuantity({ boxQty: quantityText }, product, totalLabel, packageLabel)
  }
  if (unit === 'kilogram') {
    return resolveProductQuantity(
      { qtyTon: kilogramsToTons(quantityText, '数量（千克）') },
      product,
      totalLabel,
      packageLabel,
    )
  }
  if (unit === 'ton') {
    return resolveProductQuantity({ qtyTon: quantityText }, product, totalLabel, packageLabel)
  }
  throw new Error(`单位“${unitText}”映射到不支持的单位“${unit}”`)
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

async function loadTemplateLines(
  pool: Queryable,
  customerId: string,
  templateName: string | null,
): Promise<{ templateName: string; lines: TemplateLine[] }> {
  const templates = await pool.query<{ id: string; template_name: string }>(
    `select id, template_name
     from customer_plan_split_templates
     where customer_id = $1
       and status = 'active'
     order by template_name, updated_at desc, id`,
    [customerId],
  )
  if (templates.rows.length === 0) {
    throw new Error('该客户没有可用的分摊模板，飞书计划无法拆到港口大仓')
  }
  const wanted = templateName?.trim() ?? ''
  const selected = wanted
    ? templates.rows.find((row) => row.template_name === wanted)
    : templates.rows.length === 1
      ? templates.rows[0]
      : templates.rows.find((row) => row.template_name === '默认模板') ?? null
  if (!selected) {
    throw new Error(wanted
      ? `分摊模板“${wanted}”不存在`
      : '该客户有多份分摊模板，请在飞书填写「分摊模板」列')
  }
  const lines = await pool.query<TemplateLine>(
    `select warehouse_id as "warehouseId", split_ratio_pct as "splitRatioPct"
     from customer_plan_split_template_lines
     where template_id = $1
     order by warehouse_id`,
    [selected.id],
  )
  if (lines.rows.length === 0) throw new Error(`分摊模板“${selected.template_name}”没有大仓比例`)
  return { templateName: selected.template_name, lines: lines.rows }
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
      const manualQuantityUnit = usesManualQuantityUnit(mapping)
      const customerText = manualQuantityUnit
        ? unwrapSingleFeishuValue(fieldValue(record.fields, mapping.customer), '客户')
        : unwrapFeishuText(fieldValue(record.fields, mapping.customer))
      const productText = manualQuantityUnit
        ? unwrapSingleFeishuValue(fieldValue(record.fields, mapping.product), '产品')
        : unwrapFeishuText(fieldValue(record.fields, mapping.product))

      let start: string | null = null
      let end: string | null = null
      const dateVal = mapping.planDate ? fieldValue(record.fields, mapping.planDate) : undefined
      if (dateVal !== undefined && dateVal !== null && dateVal !== '') {
        const monthRange = parsePlanMonthRange(dateVal)
        if (monthRange) {
          start = monthRange.start
          end = monthRange.end
        }
      }
      if (!start || !end) {
        const rawStart = mapping.planStartDate ? fieldValue(record.fields, mapping.planStartDate) : undefined
        const rawEnd = mapping.planEndDate ? fieldValue(record.fields, mapping.planEndDate) : undefined
        start = parseFeishuDate(rawStart)
        end = parseFeishuDate(rawEnd)
        if (start && !end) {
          const monthRange = parsePlanMonthRange(start)
          if (monthRange) end = monthRange.end
        }
      }
      if (!start) throw new Error('计划月份或开始日期无效')
      if (!end) throw new Error('计划结束日期无效')

      let customer: MasterIdentity | null = manualQuantityUnit
        ? matchExplicitMapping(customerText, mapping.customerMapping, customers, '客户')
        : null
      if (!customer) {
        const mappedCustomerId = mapping.customerMapping?.[customerText]
        if (mappedCustomerId) {
          customer = customers.find((c) => c.id === mappedCustomerId || c.code === mappedCustomerId || c.name === mappedCustomerId) ?? null
        }
        if (!customer) customer = matchIdentity(customerText, customers, '客户')
      }

      let product: ProductMaster | null = manualQuantityUnit
        ? matchExplicitMapping(productText, mapping.productMapping, products, '产品')
        : null
      if (!product) {
        const mappedProductId = mapping.productMapping?.[productText]
        if (mappedProductId) {
          product = products.find((p) => p.id === mappedProductId || p.code === mappedProductId || p.name === mappedProductId) ?? null
        }
        if (!product) product = matchIdentity(productText, products, '产品')
      }

      const qtyText = unwrapFeishuText(fieldValue(record.fields, mapping.totalQtyTon))
      const boxText = unwrapFeishuText(fieldValue(record.fields, mapping.totalBoxQty))
      if (!manualQuantityUnit && !qtyText && !boxText) throw new Error('计划总量（吨）未填写')
      if (!manualQuantityUnit && boxText && productPackageUnit(product) !== '箱') {
        throw new Error('旧计划箱数字段只适用于包装单位为“箱”的产品；请改用数量和单位列')
      }
      const quantity = manualQuantityUnit
        ? resolveManualQuantity(
            fieldValue(record.fields, mapping.quantity ?? ''),
            fieldValue(record.fields, mapping.unit ?? ''),
            mapping.unitMapping,
            product,
            '计划总量',
          )
        : resolveProductQuantity(
            { qtyTon: qtyText || undefined, boxQty: boxText || undefined },
            product,
            '计划总量',
            packageQuantityLabel('计划总量', product),
          )

      let splits: Array<{ warehouseId: string; splitBoxQty: number }> = []
      const warehouseVal = mapping.warehouse ? fieldValue(record.fields, mapping.warehouse) : undefined
      const warehouseText = warehouseVal !== undefined && warehouseVal !== null ? unwrapFeishuText(warehouseVal) : ''

      if (warehouseText) {
        const warehouse = manualQuantityUnit
          ? matchExplicitMapping(
              unwrapSingleFeishuValue(warehouseVal, '港口大仓'),
              mapping.warehouseMapping,
              warehouses,
              '港口大仓',
            )
          : matchIdentity(warehouseText, warehouses, '港口大仓')
        splits = [{ warehouseId: warehouse.id, splitBoxQty: quantity.boxQty }]
      } else {
        if (manualQuantityUnit) throw new Error('缺少港口大仓')
        const templateName = unwrapFeishuText(fieldValue(record.fields, mapping.templateName)) || null
        const template = await loadTemplateLines(pool, customer.id, templateName)
        const distributed = distributeBoxesByRatio(
          quantity.boxQty,
          template.lines.map((line) => ({ key: line.warehouseId, ratioPct: line.splitRatioPct })),
        ).filter((line) => line.boxes > 0)
        if (distributed.length === 0) throw new Error('分摊后没有任何大仓拆分')
        splits = distributed.map((line) => ({ warehouseId: line.key, splitBoxQty: line.boxes }))
      }

      drafts.push({
        recordId: record.recordId,
        customerId: customer.id,
        productId: product.id,
        planStartDate: start,
        planEndDate: end,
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
      const manualQuantityUnit = usesManualQuantityUnit(mapping)
      const customerText = manualQuantityUnit
        ? unwrapSingleFeishuValue(fieldValue(record.fields, mapping.customer), '客户')
        : unwrapFeishuText(fieldValue(record.fields, mapping.customer))
      const customer = manualQuantityUnit
        ? matchExplicitMapping(customerText, mapping.customerMapping, customers, '客户')
        : (() => {
            const mappedCustomerId = mapping.customerMapping?.[customerText]
            return mappedCustomerId
              ? customers.find((c) => c.id === mappedCustomerId || c.code === mappedCustomerId || c.name === mappedCustomerId) ?? matchIdentity(customerText, customers, '客户')
              : matchIdentity(customerText, customers, '客户')
          })()
      const productText = manualQuantityUnit
        ? unwrapSingleFeishuValue(fieldValue(record.fields, mapping.product), '产品')
        : unwrapFeishuText(fieldValue(record.fields, mapping.product))
      const product = manualQuantityUnit
        ? matchExplicitMapping(productText, mapping.productMapping, products, '产品')
        : (() => {
            const mappedProductId = mapping.productMapping?.[productText]
            return mappedProductId
              ? products.find((p) => p.id === mappedProductId || p.code === mappedProductId || p.name === mappedProductId) ?? matchIdentity(productText, products, '产品')
              : matchIdentity(productText, products, '产品')
          })()
      const warehouseValue = fieldValue(record.fields, mapping.warehouse)
      const warehouse = manualQuantityUnit
        ? matchExplicitMapping(unwrapSingleFeishuValue(warehouseValue, '港口大仓'), mapping.warehouseMapping, warehouses, '港口大仓')
        : matchIdentity(unwrapFeishuText(warehouseValue), warehouses, '港口大仓')
      const outboundDate = parseFeishuDate(fieldValue(record.fields, mapping.outboundDate))
      if (!outboundDate) throw new Error('出货日期无效')
      const qtyText = unwrapFeishuText(fieldValue(record.fields, mapping.qtyTon))
      const boxText = unwrapFeishuText(fieldValue(record.fields, mapping.boxQty))
      if (!manualQuantityUnit && !qtyText && !boxText) throw new Error('订单吨数未填写')
      if (!manualQuantityUnit && boxText && productPackageUnit(product) !== '箱') {
        throw new Error('旧订单箱数字段只适用于包装单位为“箱”的产品；请改用数量和单位列')
      }
      const quantity = manualQuantityUnit
        ? resolveManualQuantity(
            fieldValue(record.fields, mapping.quantity ?? ''),
            fieldValue(record.fields, mapping.unit ?? ''),
            mapping.unitMapping,
            product,
            '订单吨数',
          )
        : resolveProductQuantity(
            { qtyTon: qtyText || undefined, boxQty: boxText || undefined },
            product,
            '订单吨数',
            packageQuantityLabel('订单吨数', product),
          )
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
