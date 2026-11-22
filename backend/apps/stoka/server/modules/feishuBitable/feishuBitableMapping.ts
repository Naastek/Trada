import { isDeepStrictEqual } from 'node:util'
import { warehouseNumber, type FolioNumberResolver } from './feishuBitableFolio.js'
import { assertWarehouseActive } from '../masterData/warehouseMasterDataService.js'
import type { FeishuBitableClient } from './feishuBitableClient.js'
import { dateOnly, parseDateOnly } from '../../shared/dates.js'
import { HttpError, badRequest } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import { resolveProductQuantity } from '../shared/productQuantity.js'
import { productPackageUnit, productWeightFromMeasure } from '../shared/productPackaging.js'
import {
  FOLIO_SYNC_FIELDS,
  PLAN_WEIGHT_FIELDS,
  ORDER_FOLIO_LINK_FIELDS,
  isOrderFolioLink,
  orderLinkField,
  usesFolioNumber,
  type FeishuBitableField,
  type FeishuBitableRecord,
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
  status?: string
  availability?: string
}

export type MappedPlanDraft = {
  weightUpdate?: { archived: boolean; previous: unknown }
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
  arrivalDate: string | null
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
    if (row.value !== undefined) return unwrapFeishuText(row.value)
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

function matchSource<T extends MasterIdentity>(
  value: string,
  dimension: keyof typeof FOLIO_SYNC_FIELDS,
  mapping: PlanFieldMapping | OrderFieldMapping,
  rows: T[],
  label: string,
  folio?: FolioNumberResolver,
  allowArchived = false,
): T {
  if (!usesFolioNumber(dimension, mapping[dimension], 'arrivalDate' in mapping)) {
    return matchExplicitMapping(value, mapping[`${dimension}Mapping`], rows, label)
  }
  if (!folio) throw new Error('Folio 目录连接尚未配置')
  const id = folio(dimension, value, allowArchived)
  const row = rows.find(item => item.id === id)
  if (!row) throw new Error(`${label}编号“${value}”对应的 Stoka 资料不存在或已停用`)
  return row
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

export async function resolvePlanWeightFields(
  client: FeishuBitableClient, app: string, table: string, mapping: PlanFieldMapping,
  fields?: Awaited<ReturnType<FeishuBitableClient['listFields']>>,
) {
  if (!PLAN_WEIGHT_FIELDS.some(key => mapping[key])) return undefined
  if (!PLAN_WEIGHT_FIELDS.every(key => mapping[key])) badRequest('请完整配置计划净重及关联产品字段')
  const planFields = fields ?? await client.listFields(app, table)
  const weight = planFields.find(field => field.fieldId === mapping.netWeight && field.type === '2')
  const link = planFields.find(field => field.fieldId === mapping.productLink && ['18', '21'].includes(field.type))
  if (!weight || !link?.table_id || link.table_id === table) badRequest('计划净重数字列或产品关联列已失效')
  const productFields = await client.listFields(app, link.table_id)
  const types = { folioCode: ['1', '1005'], folioStatus: ['1', '3', '20'], folioPackage: ['1', '3'], folioWeightUnit: ['1', '3'], folioWeight: ['2'] } as const
  const productFieldNames = Object.fromEntries(Object.entries(types).map(([key, allowed]) => {
    const replacement = key === 'folioWeight' ? '每包装净含量' : key === 'folioWeightUnit' ? '净含量单位' : undefined
    const matchesType = (type: string) => (allowed as readonly string[]).includes(type)
    const configured = productFields.find(item => item.fieldId === mapping[key as keyof typeof types] && matchesType(item.type))
    const nativeCode = key === 'folioCode' && (!configured || ['Folio编号', 'Folio编号（旧文本）'].includes(configured.fieldName))
      ? productFields.find(item => ['产品自动编号', 'Folio编号'].includes(item.fieldName) && item.type === '1005')
      : undefined
    const field = nativeCode ?? productFields.find(item => item.fieldName === replacement && matchesType(item.type)) ?? configured
    if (!field) badRequest(`关联产品字段缺失或类型不符（${key}）`)
    return [key, field.fieldName]
  })) as Record<keyof typeof types, string>
  if (new Set(Object.values(productFieldNames)).size !== Object.keys(types).length) badRequest('关联产品字段必须分别选择')
  return { weight: weight.fieldName, link: link.fieldName, productTable: link.table_id, ...productFieldNames }
}

export function feishuNumber(value: unknown): number | null {
  const text = unwrapFeishuText(value)
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null
  const number = Number(text)
  return Number.isFinite(number) ? number : null
}

export function samePlanSourceValues(original: FeishuBitableRecord, current: FeishuBitableRecord, mapping: PlanFieldMapping, link: string) {
  return [mapping.customer, mapping.product, mapping.planDate, mapping.warehouse, mapping.quantity, link]
    .every(field => isDeepStrictEqual(fieldValue(original.fields, field), fieldValue(current.fields, field)))
}

function linkedRecordId(value: unknown, tableId: string, label: string) {
  const ids = (Array.isArray(value) ? value : [value]).flatMap(item => {
    if (typeof item === 'string') return [item]
    if (!item || typeof item !== 'object') return []
    const row = item as { record_ids?: unknown[]; record_id?: unknown; id?: unknown; table_id?: unknown }
    if (row.table_id && row.table_id !== tableId) badRequest(`「${label}」关联记录指向其他表`)
    return Array.isArray(row.record_ids) ? row.record_ids : [row.record_id ?? row.id]
  })
  if (ids.length !== 1 || typeof ids[0] !== 'string' || !ids[0].trim()) badRequest(`「${label}」必须关联唯一一条记录`)
  return ids[0]
}

type PlanWeightContext = {
  fields: NonNullable<Awaited<ReturnType<typeof resolvePlanWeightFields>>>
  source: string
  getProduct: (recordId: string) => Promise<FeishuBitableRecord>
}

type ExistingPlan = {
  id: string; product_id: string; customer_id: string; plan_start_date: unknown
  plan_end_date: unknown; total_box_qty: number
}

export async function assertArchivedPlanUnchanged(pool: Queryable, source: string, draft: MappedPlanDraft, lock = false) {
  const result = await pool.query<ExistingPlan>(
    `select id, product_id, customer_id, plan_start_date, plan_end_date, total_box_qty
       from customer_plans where source = $1 and feishu_record_id = $2 and status <> 'deleted'${lock ? ' for update' : ''}`,
    [source, draft.recordId],
  )
  const plan = result.rows[0]
  if (result.rows.length !== 1 || plan.product_id !== draft.productId || plan.customer_id !== draft.customerId
    || dateOnly(plan.plan_start_date) !== draft.planStartDate || dateOnly(plan.plan_end_date) !== draft.planEndDate
    || Number(plan.total_box_qty) !== draft.totalBoxQty) badRequest('归档产品只允许更新既有计划的净重和吨数')
  const { rows: splits } = await pool.query<{ warehouse_id: string; split_box_qty: number }>(
    `select warehouse_id, split_box_qty from customer_plan_splits where plan_id = $1${lock ? ' for update' : ''}`, [plan.id],
  )
  if (!isDeepStrictEqual(splits.map(split => [split.warehouse_id, Number(split.split_box_qty)]),
    draft.splits.map(split => [split.warehouseId, split.splitBoxQty]))) badRequest('归档产品计划的仓库拆分不可更改')
  return plan.id
}

export async function mapPlanRecords(
  pool: Queryable,
  records: Array<{ recordId: string; fields: Record<string, unknown> }>,
  mapping: PlanFieldMapping,
  weightContext?: PlanWeightContext,
  folio?: FolioNumberResolver,
): Promise<{ drafts: MappedPlanDraft[]; issues: MappingIssue[] }> {
  const [customers, products, warehouses] = await Promise.all([
    loadCustomers(pool),
    weightContext ? pool.query<ProductMaster>(
      `select p.id, p.product_code as code, p.product_name as name, p.box_weight_kg, p.package_unit, p.status,
         a.availability from products p
       left join folio_source_availability a on a.source_table = 'products' and a.source_id = p.id`,
    ).then(result => result.rows) : loadProducts(pool),
    loadWarehouses(pool),
  ])
  const drafts: MappedPlanDraft[] = []
  const issues: MappingIssue[] = []

  const productRecords = new Map<string, FeishuBitableRecord>()
  for (const record of records) {
    try {
      const customerText = unwrapSingleFeishuValue(fieldValue(record.fields, mapping.customer), '客户')
      const productText = unwrapSingleFeishuValue(fieldValue(record.fields, mapping.product), '产品')
      const monthRange = parsePlanMonthRange(fieldValue(record.fields, mapping.planDate))
      if (!monthRange) throw new Error('计划月份无效')
      const customer = matchSource(customerText, 'customer', mapping, customers, '客户', folio)
      let product = matchSource(productText, 'product', mapping, products, '产品', folio, Boolean(weightContext))
      let weightUpdate: MappedPlanDraft['weightUpdate']
      if (weightContext) {
        const fields = weightContext.fields
        const productRecordId = linkedRecordId(fieldValue(record.fields, fields.link), fields.productTable, 'Folio 产品')
        let related = productRecords.get(productRecordId)
        if (!related) {
          related = await weightContext.getProduct(productRecordId)
          productRecords.set(productRecordId, related)
        }
        const code = unwrapSingleFeishuValue(related.fields[fields.folioCode], 'Folio 编号')
        const linkedProductMatches = mapping.product === FOLIO_SYNC_FIELDS.product
          ? code === productText || folio?.('product', code, true) === product.id
          : product.code === code || mapping.productMapping?.[code] === product.id
        if (!code || !linkedProductMatches) badRequest('关联 Folio 编号与已匹配的 Stoka SKU 不一致')
        const status = unwrapSingleFeishuValue(related.fields[fields.folioStatus], '产品状态')
        if (!['使用中', '正常', 'available', '归档', 'archived', '停用', 'inactive'].includes(status)) badRequest('关联产品状态无效')
        const weight = productWeightFromMeasure(
          unwrapSingleFeishuValue(related.fields[fields.folioWeight], fields.folioWeight),
          unwrapSingleFeishuValue(related.fields[fields.folioWeightUnit], fields.folioWeightUnit),
        )
        if (unwrapSingleFeishuValue(related.fields[fields.folioPackage], '包装单位') !== '箱' || !weight) badRequest('关联产品须配置可换算为千克的箱装净含量')
        product = { ...product, package_unit: '箱', box_weight_kg: weight }
        weightUpdate = { archived: ['归档', 'archived', '停用', 'inactive'].includes(status) || product.status !== 'active' || product.availability === 'archived',
          previous: feishuNumber(record.fields[fields.weight]) }
      }
      const warehouse = matchSource(
        unwrapSingleFeishuValue(fieldValue(record.fields, mapping.warehouse), '港口大仓'),
        'warehouse', mapping, warehouses, '港口大仓', folio,
      )
      if (mapping.warehouse === FOLIO_SYNC_FIELDS.warehouse) await assertWarehouseActive(pool, warehouse.id)
      const quantity = resolveBoxQuantity(fieldValue(record.fields, mapping.quantity), product, '计划总量', true)
      const splits = [{ warehouseId: warehouse.id, splitBoxQty: quantity.boxQty }]

      const draft: MappedPlanDraft = {
        ...(weightUpdate ? { weightUpdate } : {}),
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
      }
      if (weightContext && weightUpdate?.archived) await assertArchivedPlanUnchanged(pool, weightContext.source, draft)
      drafts.push(draft)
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

type OrderDimension = keyof typeof ORDER_FOLIO_LINK_FIELDS
type OrderSourceValue = { value: string; packageWeightKg?: string }
type OrderLinkReader = (record: FeishuBitableRecord, dimension: OrderDimension) => Promise<OrderSourceValue>

function orderLinkedTable(fields: FeishuBitableField[], name: string, sourceTable: string): string {
  const link = fields.find(field => field.fieldName === name && ['18', '21'].includes(field.type))
  if (!link?.table_id || link.table_id === sourceTable) badRequest(`「${name}」的关联表配置无效`)
  return link.table_id
}

export async function resolveOrderLinks(
  client: FeishuBitableClient, app: string, table: string, mapping: OrderFieldMapping,
  fields?: FeishuBitableField[],
): Promise<OrderLinkReader> {
  const dimensions = Object.keys(ORDER_FOLIO_LINK_FIELDS) as OrderDimension[]
  const linkedDimensions = dimensions.filter(dimension => isOrderFolioLink(dimension, mapping[dimension]))
  if (!linkedDimensions.length) {
    return async (record, dimension) => ({ value: orderSourceText(record, mapping, dimension) })
  }

  const orderFields = fields ?? await client.listFields(app, table)
  const fieldNames = orderFields.map(field => field.fieldName)
  const labels = {
    ...mapping,
    customer: orderLinkField('customer', mapping.customer, fieldNames),
    warehouse: orderLinkField('warehouse', mapping.warehouse, fieldNames),
  }
  const targets = new Map(linkedDimensions.map(dimension => [
    dimension, orderLinkedTable(orderFields, labels[dimension], table),
  ]))
  const contractTable = targets.get('customer')
  const groupTable = contractTable
    ? orderLinkedTable(await client.listFields(app, contractTable), '客户集团', contractTable)
    : undefined
  if (!client.getRecord) badRequest('当前飞书连接不支持读取订单关联记录')
  const getRecord = client.getRecord.bind(client)
  // Fetch each referenced row at most once, even when many orders use it.
  const recordCache = new Map<string, Promise<FeishuBitableRecord>>()
  async function readLink(source: FeishuBitableRecord, label: string, target: string) {
    const id = linkedRecordId(fieldValue(source.fields, label), target, label)
    const key = `${target}/${id}`
    let result = recordCache.get(key)
    if (!result) {
      result = getRecord(app, target, id)
      recordCache.set(key, result)
    }
    const record = await result
    if (record.recordId !== id) badRequest(`「${label}」关联记录不存在`)
    return record
  }

  return async (record, dimension) => {
    const label = labels[dimension]
    const target = targets.get(dimension)
    if (!target) return { value: orderSourceText(record, mapping, dimension) }

    let linked = await readLink(record, label, target)
    if (dimension === 'customer' && groupTable) {
      if (!unwrapSingleFeishuValue(fieldValue(linked.fields, '内部编号'), '内部编号')) badRequest('合同缺内部编号')
      linked = await readLink(linked, '客户集团', groupTable)
    }
    const rawStatus = fieldValue(linked.fields, '资料状态')
    const status = Array.isArray(rawStatus) && rawStatus.length === 0 ? '' : unwrapSingleFeishuValue(rawStatus, '资料状态')
    // During rollout, old blank/normal statuses still require explicit legacy availability.
    const available = status === '使用中' || (['', '正常'].includes(status) &&
      unwrapSingleFeishuValue(fieldValue(linked.fields, 'Folio状态'), 'Folio状态') === 'available')
    if (!available) {
      badRequest(`「${label}」关联的 Folio 资料不可用`)
    }
    if (dimension === 'warehouse' && unwrapSingleFeishuValue(fieldValue(linked.fields, '地点类型'), '地点类型') !== '发货仓库') {
      badRequest('发货仓必须关联「发货仓库」类型的地点')
    }
    const codeFields = dimension === 'warehouse'
      ? ['地点编号', '地点自动编号', '仓库编号', 'Folio编号']
      : dimension === 'customer' ? ['Folio编号', '集团自动编号'] : ['Folio编号', '产品自动编号']
    const codes = codeFields.map(name => unwrapSingleFeishuValue(fieldValue(linked.fields, name), name)).filter(Boolean)
    const [code] = codes
    if (dimension === 'warehouse' && codes.some(value => warehouseNumber(value) !== warehouseNumber(code))) {
      badRequest('发货仓的地点编号与其他编号列不一致')
    }
    if (!code) badRequest(`「${label}」关联的资料缺少 Folio 编号`)
    if (dimension !== 'product') return { value: code }
    const packageUnit = unwrapSingleFeishuValue(fieldValue(linked.fields, '包装单位'), '包装单位')
    const unitField = Object.hasOwn(linked.fields, '净含量单位') ? '净含量单位' : '净重单位'
    const amountField = unitField === '净含量单位' ? '每包装净含量' : '每包装净重'
    const weightUnit = unwrapSingleFeishuValue(fieldValue(linked.fields, unitField), unitField)
    const weight = unwrapSingleFeishuValue(fieldValue(linked.fields, amountField), amountField)
    if (packageUnit !== '箱') badRequest('订单订购箱数要求 Folio 产品的包装单位为箱')
    const packageWeightKg = productWeightFromMeasure(weight, weightUnit)
    if (!packageWeightKg) badRequest('Folio 产品的每包装净重无法换算为千克')
    return { value: code, packageWeightKg }
  }
}

const orderLabels = { customer: '客户', product: '产品', warehouse: '港口大仓' } as const

function orderSourceText(record: FeishuBitableRecord, mapping: OrderFieldMapping, dimension: OrderDimension) {
  return unwrapSingleFeishuValue(fieldValue(record.fields, mapping[dimension]), orderLabels[dimension])
}

export async function mapOrderRecords(
  pool: Queryable,
  records: Array<{ recordId: string; fields: Record<string, unknown> }>,
  mapping: OrderFieldMapping,
  folio?: FolioNumberResolver,
  readLink?: OrderLinkReader,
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
      const rawQuantity = fieldValue(record.fields, mapping.quantity)
      // Blank quantities are pending entry. Do not resolve links or create a fulfillment row yet.
      if (Array.isArray(rawQuantity) && rawQuantity.length === 0) continue
      const boxQty = unwrapSingleFeishuValue(rawQuantity, '箱数')
      if (!boxQty) continue
      const readValue = async (dimension: OrderDimension): Promise<OrderSourceValue> => {
        if (readLink) return readLink(record, dimension)
        if (isOrderFolioLink(dimension, mapping[dimension])) badRequest('订单关联读取尚未配置')
        return { value: orderSourceText(record, mapping, dimension) }
      }
      const customer = matchSource(
        (await readValue('customer')).value,
        'customer', mapping, customers, '客户', folio,
      )
      const productSource = await readValue('product')
      const product = matchSource(
        productSource.value,
        'product', mapping, products, '产品', folio,
      )
      const warehouse = matchSource(
        (await readValue('warehouse')).value,
        'warehouse', mapping, warehouses, '港口大仓', folio,
      )
      if (usesFolioNumber('warehouse', mapping.warehouse, true)) await assertWarehouseActive(pool, warehouse.id)
      const rawDate = fieldValue(record.fields, mapping.arrivalDate)
      const arrivalDate = parseFeishuDate(rawDate)
      if (!arrivalDate && rawDate != null && rawDate !== '') throw new Error('到货日期无效')
      if (productSource.packageWeightKg && Number(productSource.packageWeightKg) !== Number(product.box_weight_kg)) {
        badRequest('Folio 所选规格的每箱净重与 Stoka 产品配置不一致')
      }
      const quantity = resolveBoxQuantity(boxQty, product, '订单总量')
      const remark = unwrapFeishuText(fieldValue(record.fields, mapping.remark))
      drafts.push({
        recordId: record.recordId,
        customerId: customer.id,
        warehouseId: warehouse.id,
        productId: product.id,
        arrivalDate,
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
