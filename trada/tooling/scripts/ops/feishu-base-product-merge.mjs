#!/usr/bin/env node
/**
 * Idempotent, reversible Trada Feishu Base (`GQKabbe12aCmFCsHCWec5Gopnve`)
 * migration, verification, and rollback helper for merging `Folio｜产品规格`
 * into `Folio｜产品` and preserving downstream `Stoka｜计划`, `Stoka｜订单履约明细`,
 * and `Richer｜合同资料` associations.
 *
 * Read-only by default (`capture-baseline`, `check`, `verify`); mutations
 * require explicit `--confirm` (`apply --confirm`, `rollback --confirm`) and
 * should run only inside the coordinated cutover window led by #54.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const TRADA_BASE_TOKEN = 'GQKabbe12aCmFCsHCWec5Gopnve'

export const TRADA_TABLES = {
  products: 'tblKrRP0eYxPCpx7',
  skus: 'tbliHHRsyqexBu5B',
  plans: 'tbluZpw6fUD1VNZc',
  orders: 'tbl11c8iL0s9VkWM',
  contracts: 'tblB6Pom6a3K1hI0',
}

export const CONTENT_UNIT_OPTIONS = [
  { name: 'kg', hue: 'Green', lightness: 'Lighter' },
  { name: 'g', hue: 'Turquoise', lightness: 'Lighter' },
  { name: 'MT', hue: 'Green', lightness: 'Lighter' },
  { name: 'mL', hue: 'Blue', lightness: 'Lighter' },
  { name: 'L', hue: 'Gray', lightness: 'Lighter' },
]

export const PACKAGE_UNIT_OPTIONS = [
  { name: '箱', hue: 'Green', lightness: 'Lighter' },
  { name: '桶', hue: 'Orange', lightness: 'Lighter' },
  { name: '瓶', hue: 'Blue', lightness: 'Lighter' },
  { name: '袋', hue: 'Carmine', lightness: 'Lighter' },
  { name: '罐', hue: 'Gray', lightness: 'Lighter' },
  { name: '托盘', hue: 'Orange', lightness: 'Lighter' },
  { name: '车', hue: 'Yellow', lightness: 'Lighter' },
  { name: '件', hue: 'Wathet', lightness: 'Lighter' },
]

export const NET_WEIGHT_UNIT_OPTIONS = [
  { name: 'g', hue: 'Turquoise', lightness: 'Lighter' },
  { name: 'kg', hue: 'Green', lightness: 'Lighter' },
  { name: 'MT', hue: 'Green', lightness: 'Lighter' },
]

export const PRODUCT_STATUS_OPTIONS = [
  { name: '使用中', hue: 'Gray', lightness: 'Lighter' },
  { name: '停用', hue: 'Turquoise', lightness: 'Lighter' },
  { name: '正常', hue: 'Blue', lightness: 'Lighter' },
  { name: '归档', hue: 'Red', lightness: 'Lighter' },
]

export const MERGED_PRODUCT_FIELD_SPECS = [
  { name: '产品全名', type: 'text', compatibleRawTypes: [1] },
  { name: '规格名称', type: 'text', compatibleRawTypes: [1] },
  { name: '每包装净含量', type: 'number', compatibleRawTypes: [2], style: { type: 'plain', precision: 3 } },
  { name: '计量单位', type: 'select', compatibleRawTypes: [3], multiple: false, options: CONTENT_UNIT_OPTIONS },
  { name: '包装单位', type: 'select', compatibleRawTypes: [3], multiple: false, options: PACKAGE_UNIT_OPTIONS },
  { name: '每包装净重', type: 'number', compatibleRawTypes: [2], style: { type: 'plain', precision: 3 } },
  { name: '净重单位', type: 'select', compatibleRawTypes: [3], multiple: false, options: NET_WEIGHT_UNIT_OPTIONS },
  { name: '原规格描述', type: 'text', compatibleRawTypes: [1] },
  { name: '原代码及来源线索', type: 'text', compatibleRawTypes: [1] },
  { name: '规格与换算依据', type: 'text', compatibleRawTypes: [1] },
]

export const UNIFIED_PRIMARY_LINK_NAME_EXPRESSION = 'IF(ISBLANK([产品全名]),[产品名称],[产品全名])'
export const LEGACY_PRIMARY_LINK_NAME_EXPRESSION = '[产品名称]'

export const UNIFIED_PLAN_NET_WEIGHT_EXPRESSION =
  'IF(AND([Folio 产品].COUNTA()=1,[Folio 产品].[Folio状态].ARRAYJOIN("")="available",[Folio 产品].[包装单位].ARRAYJOIN("")="箱",[Folio 产品].[净重单位].ARRAYJOIN("")="kg",[Folio 产品].[每包装净重].SUM()>0),[Folio 产品].[每包装净重].SUM(),"")'

export const LEGACY_PLAN_NET_WEIGHT_EXPRESSION =
  'IF(AND([Folio 产品].COUNTA()=1,[Folio 产品].[Folio状态].ARRAYJOIN("")="available",[Folio 产品].[产品规格].COUNTA()=1,[Folio 产品].[产品规格].[Folio状态].ARRAYJOIN("")="available",[Folio 产品].[产品规格].[包装单位].ARRAYJOIN("")="箱",[Folio 产品].[产品规格].[净重单位].ARRAYJOIN("")="kg",[Folio 产品].[产品规格].[每包装净重].SUM()>0),[Folio 产品].[产品规格].[每包装净重].SUM(),"")'

export const SYNC_PRODUCT_EXPRESSION =
  'IF(AND([Folio 产品].COUNTA()=1,[Folio 产品].[Folio状态].ARRAYJOIN("")="available"),[Folio 产品].[产品名称].ARRAYJOIN(""),"")'

export const SYNC_PRODUCT_CODE_EXPRESSION =
  'IF(AND([Folio 产品].COUNTA()=1,[Folio 产品].[Folio状态].ARRAYJOIN("")="available"),[Folio 产品].[Folio编号].ARRAYJOIN(""),"")'

const FEISHU_OPTION_COLOR_BY_HUE = {
  Blue: 0,
  Orange: 1,
  Wathet: 2,
  Yellow: 3,
  Turquoise: 4,
  Carmine: 5,
  Red: 6,
  Green: 7,
  Purple: 8,
  Lime: 9,
  Gray: 10,
}

export function unwrapCellText(value) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    const parts = value.map((item) => {
      if (typeof item === 'string') return item
      if (item && typeof item === 'object' && typeof item.text === 'string') return item.text
      return unwrapCellText(item) ?? ''
    }).filter((item) => item !== '')
    return parts.length ? parts.join('') : null
  }
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text
    if (typeof value.name === 'string') return value.name
  }
  return String(value)
}

export function unwrapSelectValue(value) {
  if (value === undefined || value === null) return null
  if (Array.isArray(value)) {
    if (value.length === 0) return null
    if (value.length > 1) throw new Error(`单选字段存在多值: ${JSON.stringify(value)}`)
    return unwrapCellText(value[0])
  }
  return unwrapCellText(value)
}

export function unwrapNumberValue(value) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const text = unwrapCellText(value)
  if (text === null || text.trim() === '') return null
  const num = Number(text)
  return Number.isFinite(num) ? num : null
}

export function extractLinkIds(value) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) return []
  const ids = []
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) ids.push(item.trim())
    else if (item && typeof item === 'object') {
      if (typeof item.id === 'string' && item.id.trim()) ids.push(item.id.trim())
      else if (Array.isArray(item.record_ids)) {
        for (const id of item.record_ids) if (typeof id === 'string' && id.trim()) ids.push(id.trim())
      }
    }
  }
  return [...new Set(ids)]
}

export function formatProductFullName(productName, packaging = {}) {
  const name = String(productName ?? '').trim()
  if (!name) return ''
  const contentAmount = packaging?.contentAmount ?? null
  const contentUnit = packaging?.contentUnit ?? null
  const packageUnit = packaging?.packageUnit ?? null
  if (contentAmount !== null && contentAmount !== undefined && contentUnit) {
    const unit = contentUnit === 'kg' ? 'KG' : String(contentUnit)
    const spec = `${contentAmount}${unit}${packageUnit ? `/${packageUnit}` : ''}`
    return `${name} ${spec}`
  }
  const fallbackSpec = String(packaging?.specification ?? '').trim()
  if (!fallbackSpec || fallbackSpec === '待完善规格') return name
  return `${name} ${fallbackSpec.replace(/\s+kg\b/i, 'KG').replace(/\s+/g, '')}`
}

export function indexCatalogOverrides(catalogInput) {
  const byProductId = new Map()
  if (!catalogInput) return byProductId
  const records = Array.isArray(catalogInput.records)
    ? catalogInput.records
    : Array.isArray(catalogInput.products)
      ? catalogInput.products
      : []
  for (const record of records) {
    if (!record || typeof record !== 'object') continue
    if (record.kind && record.kind !== 'products') continue
    if (typeof record.id !== 'string' || !record.id.trim()) continue
    byProductId.set(record.id.trim(), record)
  }
  return byProductId
}

export function pairProductsAndSkus(productRecords, skuRecords, catalogInput = null) {
  if (!Array.isArray(productRecords) || productRecords.length === 0) {
    throw new Error('Folio｜产品记录为空，无法建立配对基线')
  }
  if (!Array.isArray(skuRecords) || skuRecords.length === 0) {
    throw new Error('Folio｜产品规格记录为空，无法建立配对基线')
  }

  const skuByRecordId = new Map()
  for (const sku of skuRecords) {
    if (!sku?.record_id) throw new Error('Folio｜产品规格存在缺少 record_id 的记录')
    if (skuByRecordId.has(sku.record_id)) throw new Error(`Folio｜产品规格 record_id 重复: ${sku.record_id}`)
    skuByRecordId.set(sku.record_id, sku)
  }

  const productByRecordId = new Map()
  for (const product of productRecords) {
    if (!product?.record_id) throw new Error('Folio｜产品存在缺少 record_id 的记录')
    if (productByRecordId.has(product.record_id)) throw new Error(`Folio｜产品 record_id 重复: ${product.record_id}`)
    productByRecordId.set(product.record_id, product)
  }

  const catalogByProductId = indexCatalogOverrides(catalogInput)
  const claimedSkus = new Set()
  const pairs = []

  for (const product of productRecords) {
    const prodFields = product.fields ?? product
    const folioProductId = unwrapCellText(prodFields['Folio ID'])
    const folioProductCode = unwrapCellText(prodFields['Folio编号'])
    const productName = unwrapCellText(prodFields['产品名称'])
    const folioStatus = unwrapCellText(prodFields['Folio状态']) ?? 'available'
    if (!folioProductId || !productName) {
      throw new Error(`产品记录 ${product.record_id} 缺少 Folio ID 或产品名称`)
    }

    const linkedSkuIds = extractLinkIds(prodFields['产品规格'])
    if (linkedSkuIds.length !== 1) {
      throw new Error(`产品 ${folioProductCode ?? productName} (${product.record_id}) 关联规格数量为 ${linkedSkuIds.length}，非预期 1:1 结构`)
    }
    const skuRecordId = linkedSkuIds[0]
    const sku = skuByRecordId.get(skuRecordId)
    if (!sku) {
      throw new Error(`产品 ${folioProductCode ?? productName} 指向不存在的规格记录 ${skuRecordId}`)
    }
    if (claimedSkus.has(skuRecordId)) {
      throw new Error(`规格记录 ${skuRecordId} 被多个产品重复引用`)
    }
    claimedSkus.add(skuRecordId)

    const skuFields = sku.fields ?? sku
    const backProductIds = extractLinkIds(skuFields['所属产品'])
    if (backProductIds.length !== 1 || backProductIds[0] !== product.record_id) {
      throw new Error(`规格 ${skuRecordId} 所属产品反向关联不一致: ${JSON.stringify(backProductIds)}`)
    }

    const override = catalogByProductId.get(folioProductId)
    const overrideFields = override?.fields && typeof override.fields === 'object' ? override.fields : override
    const contentAmount = unwrapNumberValue(overrideFields?.['每包装净含量'] ?? skuFields['每包装净含量'])
    const contentUnit = unwrapSelectValue(overrideFields?.['计量单位'] ?? skuFields['计量单位'])
    const packageUnit = unwrapSelectValue(overrideFields?.['包装单位'] ?? skuFields['包装单位'])
    const netWeightAmount = unwrapNumberValue(overrideFields?.['每包装净重'] ?? skuFields['每包装净重'])
    const netWeightUnit = unwrapSelectValue(overrideFields?.['净重单位'] ?? skuFields['净重单位'])
    const specName = unwrapCellText(overrideFields?.['规格名称']) ?? unwrapCellText(skuFields['规格名称']) ?? '待完善规格'
    const fullName = unwrapCellText(overrideFields?.['产品全名']) ?? formatProductFullName(productName, {
      contentAmount,
      contentUnit,
      packageUnit,
      specification: specName,
    })
    const rawLifecycle = unwrapSelectValue(overrideFields?.['资料状态'] ?? prodFields['资料状态'])
    const targetLifecycle = folioStatus === 'archived'
      ? '归档'
      : (rawLifecycle === '正常' || rawLifecycle === '归档' ? rawLifecycle : '正常')

    pairs.push({
      productRecordId: product.record_id,
      skuRecordId,
      folioProductId,
      folioProductCode,
      folioSkuId: unwrapCellText(skuFields['Folio ID']),
      folioSkuCode: unwrapCellText(skuFields['Folio编号']),
      folioStatus,
      productName,
      mergedFields: {
        产品全名: fullName,
        规格名称: specName,
        每包装净含量: contentAmount,
        计量单位: contentUnit,
        包装单位: packageUnit,
        每包装净重: netWeightAmount,
        净重单位: netWeightUnit,
        原规格描述: unwrapCellText(skuFields['原规格描述']),
        原代码及来源线索: unwrapCellText(skuFields['原代码及来源线索']),
        规格与换算依据: unwrapCellText(skuFields['规格与换算依据']),
        资料状态: targetLifecycle,
      },
    })
  }

  const unclaimedSkus = skuRecords.filter((sku) => !claimedSkus.has(sku.record_id))
  if (unclaimedSkus.length > 0) {
    throw new Error(`存在未被任何产品引用的孤立规格记录: ${unclaimedSkus.map((s) => s.record_id).join(', ')}`)
  }

  return pairs
}

function normalizeRecordFields(record) {
  return record?.fields && typeof record.fields === 'object' ? record.fields : record
}

export function buildBaselineSummary(baseline) {
  const productsTable = baseline?.tables?.[TRADA_TABLES.products]
  const skusTable = baseline?.tables?.[TRADA_TABLES.skus]
  const plansTable = baseline?.tables?.[TRADA_TABLES.plans]
  const ordersTable = baseline?.tables?.[TRADA_TABLES.orders]
  const contractsTable = baseline?.tables?.[TRADA_TABLES.contracts]
  if (!productsTable || !skusTable || !plansTable || !ordersTable || !contractsTable) {
    throw new Error('基线文件缺少必要的 Trada 数据基座表快照')
  }

  const pairs = pairProductsAndSkus(productsTable.records, skusTable.records)
  const archivedCount = pairs.filter((pair) => pair.folioStatus === 'archived').length
  const missingPackageUnitCount = pairs.filter((pair) => pair.mergedFields['包装单位'] === null).length

  let plansTotalBoxes = 0
  let plansTotalTonsMilli = 0
  const plansByProduct = {}
  const plansByCustomer = {}
  const planSnapshot = []

  for (const row of plansTable.records) {
    const fields = normalizeRecordFields(row)
    const boxes = unwrapNumberValue(fields['数量']) ?? 0
    const tonsStr = unwrapCellText(fields['计划重量（吨）']) ?? '0'
    const tons = Number(tonsStr)
    if (!Number.isFinite(tons)) {
      throw new Error(`计划 ${row.record_id} 计划重量（吨）无效: ${tonsStr}`)
    }
    const syncProduct = unwrapCellText(fields['同步产品']) ?? ''
    const syncCustomer = unwrapCellText(fields['同步客户']) ?? ''
    const syncWarehouse = unwrapCellText(fields['同步仓库']) ?? ''
    const coeff = unwrapCellText(fields['规格转化系数'])
    const refNetWeight = unwrapCellText(fields['Folio 参考净重（kg/箱）'])
    const unitNetWeight = unwrapCellText(fields['每箱净重（kg）'])
    const linkedProducts = extractLinkIds(fields['Folio 产品'])
    const linkedCustomers = extractLinkIds(fields['客户'])
    const linkedWarehouses = extractLinkIds(fields['Folio 仓库'])

    plansTotalBoxes += boxes
    plansTotalTonsMilli += Math.round(tons * 1000)
    plansByProduct[syncProduct] = (plansByProduct[syncProduct] ?? 0) + 1
    plansByCustomer[syncCustomer] = (plansByCustomer[syncCustomer] ?? 0) + 1

    planSnapshot.push({
      recordId: row.record_id,
      planId: unwrapCellText(fields['计划 ID']),
      legacyRecordId: unwrapCellText(fields['原飞书记录 ID']),
      date: unwrapCellText(fields['日期']),
      boxes,
      tons: Number((Math.round(tons * 1000) / 1000).toFixed(3)),
      coeff,
      refNetWeight,
      unitNetWeight,
      syncProduct,
      syncCustomer,
      syncWarehouse,
      linkedProducts,
      linkedCustomers,
      linkedWarehouses,
    })
  }

  return {
    baseToken: baseline.base_token ?? TRADA_BASE_TOKEN,
    productsCount: productsTable.records.length,
    skusCount: skusTable.records.length,
    pairedCount: pairs.length,
    archivedCount,
    missingPackageUnitCount,
    plansCount: plansTable.records.length,
    plansTotalBoxes,
    plansTotalTons: Number((plansTotalTonsMilli / 1000).toFixed(3)),
    plansByProduct,
    plansByCustomer,
    planSnapshot,
    ordersCount: ordersTable.records.length,
    contractsCount: contractsTable.records.length,
    pairs,
  }
}

function fieldByName(fields, name) {
  return fields.find((f) => (f.field_name ?? f.name) === name)
}

function rawFieldType(field) {
  return field?.type
}

function normalizedSelectOptions(field) {
  return (field?.property?.options ?? field?.options ?? []).map((opt) => opt.name)
}

function buildSelectUpdatePayload(existingField, requiredOptions) {
  const existing = existingField?.property?.options ?? existingField?.options ?? []
  const byName = new Map(existing.map((opt) => [opt.name, opt]))
  const missing = requiredOptions.filter((opt) => !byName.has(opt.name))
  if (missing.length === 0) return null
  const merged = [
    ...existing.map((opt) => {
      const hue = opt.hue ?? Object.entries(FEISHU_OPTION_COLOR_BY_HUE).find(([, c]) => c === opt.color)?.[0] ?? 'Blue'
      return { name: opt.name, hue, lightness: opt.lightness ?? 'Lighter' }
    }),
    ...missing.map((opt) => ({ name: opt.name, hue: opt.hue ?? 'Blue', lightness: opt.lightness ?? 'Lighter' })),
  ]
  return {
    name: existingField.field_name ?? existingField.name,
    type: 'select',
    multiple: Boolean(existingField?.property?.multiple ?? existingField?.multiple ?? false),
    options: merged,
  }
}

function sameValue(left, right) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
}

function normalizeComparableCell(fieldName, rawValue) {
  if (['每包装净含量', '每包装净重'].includes(fieldName)) return unwrapNumberValue(rawValue)
  if (['计量单位', '包装单位', '净重单位', '资料状态'].includes(fieldName)) return unwrapSelectValue(rawValue)
  return unwrapCellText(rawValue)
}

export function buildMigrationOperations(liveState, baseline, options = {}) {
  const summary = buildBaselineSummary(baseline)
  const catalogInput = options.catalog ?? null

  const liveProductsTable = liveState?.tables?.[TRADA_TABLES.products]
  const liveSkusTable = liveState?.tables?.[TRADA_TABLES.skus]
  const livePlansTable = liveState?.tables?.[TRADA_TABLES.plans]
  const liveOrdersTable = liveState?.tables?.[TRADA_TABLES.orders]
  const liveContractsTable = liveState?.tables?.[TRADA_TABLES.contracts]
  if (!liveProductsTable || !liveSkusTable || !livePlansTable || !liveOrdersTable || !liveContractsTable) {
    throw new Error('实时基座快照缺少必要的表')
  }

  // Re-verify 1:1 pairing against live tables before proposing any patch.
  const pairs = pairProductsAndSkus(liveProductsTable.records, liveSkusTable.records, catalogInput)

  const operations = []

  // 1. Ensure `资料状态` on `Folio｜产品` includes `正常` and `归档`.
  const statusField = fieldByName(liveProductsTable.fields, '资料状态')
  if (!statusField) throw new Error('Folio｜产品缺少「资料状态」字段')
  const statusUpdate = buildSelectUpdatePayload(statusField, PRODUCT_STATUS_OPTIONS)
  if (statusUpdate) {
    operations.push({
      kind: 'field_update',
      tableId: TRADA_TABLES.products,
      fieldId: statusField.field_id ?? statusField.id,
      fieldName: '资料状态',
      payload: statusUpdate,
    })
  }

  // 2. Ensure merged packaging + display fields exist on `Folio｜产品`.
  const missingProductFields = []
  for (const spec of MERGED_PRODUCT_FIELD_SPECS) {
    const existing = fieldByName(liveProductsTable.fields, spec.name)
    if (existing) {
      const actualType = rawFieldType(existing)
      if (!spec.compatibleRawTypes.includes(actualType) && actualType !== spec.type) {
        throw new Error(`Folio｜产品现有字段「${spec.name}」类型不兼容 (${actualType})`)
      }
      if (spec.type === 'select') {
        const missingOpts = buildSelectUpdatePayload(existing, spec.options)
        if (missingOpts) {
          operations.push({
            kind: 'field_update',
            tableId: TRADA_TABLES.products,
            fieldId: existing.field_id ?? existing.id,
            fieldName: spec.name,
            payload: missingOpts,
          })
        }
      }
      continue
    }
    const def = { name: spec.name, type: spec.type }
    if (spec.style) def.style = spec.style
    if (spec.type === 'select') {
      def.multiple = spec.multiple ?? false
      def.options = spec.options
    }
    missingProductFields.push(def)
  }
  if (missingProductFields.length > 0) {
    operations.push({
      kind: 'field_create',
      tableId: TRADA_TABLES.products,
      fields: missingProductFields,
    })
  }

  // 3. Backfill merged fields on `Folio｜产品` records (idempotent delta).
  const liveProductsById = new Map(liveProductsTable.records.map((r) => [r.record_id, normalizeRecordFields(r)]))
  for (const pair of pairs) {
    const current = liveProductsById.get(pair.productRecordId) ?? {}
    const patch = {}
    for (const [fieldName, targetValue] of Object.entries(pair.mergedFields)) {
      if (fieldName === '资料状态' && targetValue === '正常') {
        const curStatus = unwrapSelectValue(current['资料状态'])
        if (curStatus === '正常' || curStatus === '使用中') continue
      }
      const currentValue = normalizeComparableCell(fieldName, current[fieldName])
      if (!sameValue(currentValue, targetValue)) {
        patch[fieldName] = targetValue
      }
    }
    if (Object.keys(patch).length > 0) {
      operations.push({
        kind: 'record_update',
        tableId: TRADA_TABLES.products,
        recordId: pair.productRecordId,
        folioProductCode: pair.folioProductCode,
        fields: patch,
      })
    }
  }

  // 4. Update `Folio｜产品.关联名称` (primary display field) to `[产品全名]` fallback `[产品名称]`.
  const linkNameField = fieldByName(liveProductsTable.fields, '关联名称')
  if (!linkNameField) throw new Error('Folio｜产品缺少主键「关联名称」字段')
  const currentLinkExpr = linkNameField.expression ?? linkNameField.property?.formula_expression ?? ''
  if (!currentLinkExpr.includes('产品全名') && !currentLinkExpr.includes(fieldByName(liveProductsTable.fields, '产品全名')?.field_id ?? '__missing__')) {
    operations.push({
      kind: 'field_update',
      tableId: TRADA_TABLES.products,
      fieldId: linkNameField.field_id ?? linkNameField.id,
      fieldName: '关联名称',
      isFormula: true,
      payload: {
        name: '关联名称',
        type: 'formula',
        expression: UNIFIED_PRIMARY_LINK_NAME_EXPRESSION,
      },
    })
  }

  // 5. Update `Stoka｜计划` formulas (`Folio 参考净重（kg/箱）` & `同步产品编号`).
  const planRefNetWeightField = fieldByName(livePlansTable.fields, 'Folio 参考净重（kg/箱）')
  if (!planRefNetWeightField) throw new Error('Stoka｜计划缺少「Folio 参考净重（kg/箱）」字段')
  const currentPlanFormula = planRefNetWeightField.expression ?? planRefNetWeightField.property?.formula_expression ?? ''
  const skuLinkFieldId = fieldByName(liveProductsTable.fields, '产品规格')?.field_id ?? 'fldXcz4768'
  if (currentPlanFormula.includes('产品规格') || currentPlanFormula.includes(skuLinkFieldId)) {
    operations.push({
      kind: 'field_update',
      tableId: TRADA_TABLES.plans,
      fieldId: planRefNetWeightField.field_id ?? planRefNetWeightField.id,
      fieldName: 'Folio 参考净重（kg/箱）',
      isFormula: true,
      payload: {
        name: 'Folio 参考净重（kg/箱）',
        type: 'formula',
        expression: UNIFIED_PLAN_NET_WEIGHT_EXPRESSION,
      },
    })
  }

  const planSyncCodeField = fieldByName(livePlansTable.fields, '同步产品编号')
  if (!planSyncCodeField) {
    operations.push({
      kind: 'field_create',
      tableId: TRADA_TABLES.plans,
      isFormula: true,
      fields: [{
        name: '同步产品编号',
        type: 'formula',
        expression: SYNC_PRODUCT_CODE_EXPRESSION,
      }],
    })
  }

  // 6. Ensure `Stoka｜订单履约明细` has `Folio 产品` link + `同步产品` + `同步产品编号` + `Folio 参考净重（kg/箱）`.
  const orderLinkProductField = fieldByName(liveOrdersTable.fields, 'Folio 产品')
  if (!orderLinkProductField) {
    operations.push({
      kind: 'field_create',
      tableId: TRADA_TABLES.orders,
      fields: [{
        name: 'Folio 产品',
        type: 'link',
        link_table: TRADA_TABLES.products,
        bidirectional: false,
      }],
    })
  } else {
    const linkedTable = orderLinkProductField.link_table ?? orderLinkProductField.property?.table_id
    if (linkedTable !== TRADA_TABLES.products) {
      throw new Error(`Stoka｜订单履约明细「Folio 产品」关联目标异常: ${linkedTable}`)
    }
  }

  const missingOrderFormulas = []
  if (!fieldByName(liveOrdersTable.fields, '同步产品')) {
    missingOrderFormulas.push({ name: '同步产品', type: 'formula', expression: SYNC_PRODUCT_EXPRESSION })
  }
  if (!fieldByName(liveOrdersTable.fields, '同步产品编号')) {
    missingOrderFormulas.push({ name: '同步产品编号', type: 'formula', expression: SYNC_PRODUCT_CODE_EXPRESSION })
  }
  if (!fieldByName(liveOrdersTable.fields, 'Folio 参考净重（kg/箱）')) {
    missingOrderFormulas.push({ name: 'Folio 参考净重（kg/箱）', type: 'formula', expression: UNIFIED_PLAN_NET_WEIGHT_EXPRESSION })
  }
  if (missingOrderFormulas.length > 0) {
    operations.push({
      kind: 'field_create',
      tableId: TRADA_TABLES.orders,
      isFormula: true,
      fields: missingOrderFormulas,
    })
  }

  // 7. Verify `Richer｜合同资料.涉及产品` still links to `Folio｜产品`.
  const contractProductField = fieldByName(liveContractsTable.fields, '涉及产品')
  const contractLinkTarget = contractProductField?.link_table ?? contractProductField?.property?.table_id
  if (!contractProductField || contractLinkTarget !== TRADA_TABLES.products) {
    throw new Error(`Richer｜合同资料「涉及产品」未关联到 Folio｜产品 (${contractLinkTarget})`)
  }

  return {
    summary,
    pairs,
    operations,
  }
}

export function buildRollbackOperations(liveState, baseline) {
  const liveProductsTable = liveState?.tables?.[TRADA_TABLES.products]
  const livePlansTable = liveState?.tables?.[TRADA_TABLES.plans]
  const baselineProductsTable = baseline?.tables?.[TRADA_TABLES.products]
  const baselinePlansTable = baseline?.tables?.[TRADA_TABLES.plans]
  if (!liveProductsTable || !livePlansTable || !baselineProductsTable || !baselinePlansTable) {
    throw new Error('回滚检查缺少 Folio｜产品 或 Stoka｜计划 数据')
  }

  const ops = []
  const liveLinkName = fieldByName(liveProductsTable.fields, '关联名称')
  const liveLinkExpr = liveLinkName?.expression ?? liveLinkName?.property?.formula_expression ?? ''
  if (liveLinkName && (liveLinkExpr.includes('产品全名') || (liveLinkExpr !== LEGACY_PRIMARY_LINK_NAME_EXPRESSION && !liveLinkExpr.includes('fldQTZR2d5')))) {
    ops.push({
      kind: 'field_update',
      tableId: TRADA_TABLES.products,
      fieldId: liveLinkName.field_id ?? liveLinkName.id,
      fieldName: '关联名称',
      isFormula: true,
      payload: {
        name: '关联名称',
        type: 'formula',
        expression: LEGACY_PRIMARY_LINK_NAME_EXPRESSION,
      },
    })
  }

  const livePlanFormulaField = fieldByName(livePlansTable.fields, 'Folio 参考净重（kg/箱）')
  const livePlanExpr = livePlanFormulaField?.expression ?? livePlanFormulaField?.property?.formula_expression ?? ''
  if (livePlanFormulaField && !livePlanExpr.includes('产品规格') && !livePlanExpr.includes('fldXcz4768')) {
    ops.push({
      kind: 'field_update',
      tableId: TRADA_TABLES.plans,
      fieldId: livePlanFormulaField.field_id ?? livePlanFormulaField.id,
      fieldName: 'Folio 参考净重（kg/箱）',
      isFormula: true,
      payload: {
        name: 'Folio 参考净重（kg/箱）',
        type: 'formula',
        expression: LEGACY_PLAN_NET_WEIGHT_EXPRESSION,
      },
    })
  }

  return ops
}

export function verifyMigratedBase(liveState, baseline, options = {}) {
  const baselineSummary = buildBaselineSummary(baseline)
  const errors = []

  const productsTable = liveState?.tables?.[TRADA_TABLES.products]
  const plansTable = liveState?.tables?.[TRADA_TABLES.plans]
  const ordersTable = liveState?.tables?.[TRADA_TABLES.orders]
  const contractsTable = liveState?.tables?.[TRADA_TABLES.contracts]
  if (!productsTable || !plansTable || !ordersTable || !contractsTable) {
    return { ok: false, errors: ['实时基座缺少目标表'], summary: baselineSummary }
  }

  const expectedByProductId = new Map(
    pairProductsAndSkus(
      baseline.tables[TRADA_TABLES.products].records,
      baseline.tables[TRADA_TABLES.skus].records,
      options.catalog ?? null,
    ).map((p) => [p.productRecordId, p]),
  )

  // Verify Folio｜产品 schema & records
  const statusField = fieldByName(productsTable.fields, '资料状态')
  const statusOpts = normalizedSelectOptions(statusField)
  if (!statusOpts.includes('归档') || !statusOpts.includes('正常')) {
    errors.push(`Folio｜产品「资料状态」缺少选项 正常/归档: ${JSON.stringify(statusOpts)}`)
  }
  for (const spec of MERGED_PRODUCT_FIELD_SPECS) {
    const fld = fieldByName(productsTable.fields, spec.name)
    if (!fld) errors.push(`Folio｜产品缺少合并字段: ${spec.name}`)
  }
  const linkNameField = fieldByName(productsTable.fields, '关联名称')
  const fullNameField = fieldByName(productsTable.fields, '产品全名')
  const linkNameExpr = linkNameField?.expression ?? linkNameField?.property?.formula_expression ?? ''
  if (!linkNameExpr.includes('产品全名') && !(fullNameField?.field_id && linkNameExpr.includes(fullNameField.field_id))) {
    errors.push('Folio｜产品主键「关联名称」尚未指向「产品全名」')
  }

  if (productsTable.records.length !== baselineSummary.productsCount) {
    errors.push(`Folio｜产品记录数变化: 预期 ${baselineSummary.productsCount}，实际 ${productsTable.records.length}`)
  }
  const productCodeByRecordId = new Map()
  for (const row of productsTable.records) {
    const fields = normalizeRecordFields(row)
    const exp = expectedByProductId.get(row.record_id)
    if (!exp) {
      errors.push(`Folio｜产品出现未知记录: ${row.record_id}`)
      continue
    }
    productCodeByRecordId.set(row.record_id, exp.folioProductCode)
    if (unwrapCellText(fields['Folio ID']) !== exp.folioProductId) {
      errors.push(`产品 ${row.record_id} Folio ID 变化`)
    }
    if (unwrapCellText(fields['Folio编号']) !== exp.folioProductCode) {
      errors.push(`产品 ${row.record_id} Folio编号 变化`)
    }
    if (unwrapCellText(fields['产品名称']) !== exp.productName) {
      errors.push(`产品 ${row.record_id} 产品名称变化`)
    }
    for (const [k, v] of Object.entries(exp.mergedFields)) {
      if (k === '资料状态') {
        const actualStatus = unwrapSelectValue(fields['资料状态'])
        if (exp.folioStatus === 'archived' && actualStatus !== '归档') {
          errors.push(`已归档产品 ${exp.folioProductCode} 资料状态应为「归档」，实际为 ${actualStatus}`)
        }
        continue
      }
      const actual = normalizeComparableCell(k, fields[k])
      if (!sameValue(actual, v)) {
        errors.push(`产品 ${exp.folioProductCode} 字段「${k}」不一致: 预期 ${JSON.stringify(v)}，实际 ${JSON.stringify(actual)}`)
      }
    }
    const linkNameVal = unwrapCellText(fields['关联名称'])
    if (linkNameVal !== exp.mergedFields['产品全名']) {
      errors.push(`产品 ${exp.folioProductCode} 「关联名称」显示未联动更新: 预期 ${exp.mergedFields['产品全名']}，实际 ${linkNameVal}`)
    }
  }

  // Verify Stoka｜计划 formulas & all 42 rows
  const planFormulaField = fieldByName(plansTable.fields, 'Folio 参考净重（kg/箱）')
  const planFormulaExpr = planFormulaField?.expression ?? planFormulaField?.property?.formula_expression ?? ''
  if (!planFormulaField || planFormulaExpr.includes('产品规格') || planFormulaExpr.includes('fldXcz4768')) {
    errors.push('Stoka｜计划「Folio 参考净重（kg/箱）」仍引用旧「产品规格」表')
  }
  if (!fieldByName(plansTable.fields, '同步产品编号')) {
    errors.push('Stoka｜计划缺少「同步产品编号」字段')
  }

  if (plansTable.records.length !== baselineSummary.plansCount) {
    errors.push(`Stoka｜计划记录数变化: 预期 ${baselineSummary.plansCount}，实际 ${plansTable.records.length}`)
  }

  const livePlansById = new Map(plansTable.records.map((r) => [r.record_id, normalizeRecordFields(r)]))
  let totalBoxes = 0
  let totalTonsMilli = 0
  for (const snap of baselineSummary.planSnapshot) {
    const live = livePlansById.get(snap.recordId)
    if (!live) {
      errors.push(`Stoka｜计划缺失记录 ${snap.recordId} (${snap.planId})`)
      continue
    }
    const boxes = unwrapNumberValue(live['数量']) ?? 0
    const tons = Number(unwrapCellText(live['计划重量（吨）']) ?? 'NaN')
    totalBoxes += boxes
    if (Number.isFinite(tons)) totalTonsMilli += Math.round(tons * 1000)

    if (boxes !== snap.boxes) errors.push(`计划 ${snap.planId} 箱数变化: ${snap.boxes} -> ${boxes}`)
    if (!Number.isFinite(tons) || Math.round(tons * 1000) !== Math.round(snap.tons * 1000)) {
      errors.push(`计划 ${snap.planId} 重量变化: ${snap.tons} -> ${tons}`)
    }
    if (unwrapCellText(live['规格转化系数']) !== snap.coeff) {
      errors.push(`计划 ${snap.planId} 规格转化系数变化`)
    }
    if (unwrapCellText(live['Folio 参考净重（kg/箱）']) !== snap.refNetWeight) {
      errors.push(`计划 ${snap.planId} Folio 参考净重变化: ${snap.refNetWeight} -> ${unwrapCellText(live['Folio 参考净重（kg/箱）'])}`)
    }
    if (unwrapCellText(live['每箱净重（kg）']) !== snap.unitNetWeight) {
      errors.push(`计划 ${snap.planId} 每箱净重变化`)
    }
    if (unwrapCellText(live['同步产品']) !== snap.syncProduct) {
      errors.push(`计划 ${snap.planId} 同步产品变化: ${snap.syncProduct} -> ${unwrapCellText(live['同步产品'])}`)
    }
    if (!sameValue(extractLinkIds(live['Folio 产品']), snap.linkedProducts)) {
      errors.push(`计划 ${snap.planId} Folio 产品关联变化`)
    }
    const expectedCode = productCodeByRecordId.get(snap.linkedProducts[0])
    if (unwrapCellText(live['同步产品编号']) !== expectedCode) {
      errors.push(`计划 ${snap.planId} 同步产品编号不一致: 预期 ${expectedCode}，实际 ${unwrapCellText(live['同步产品编号'])}`)
    }
  }

  if (totalBoxes !== baselineSummary.plansTotalBoxes) {
    errors.push(`Stoka｜计划总箱数不一致: 预期 ${baselineSummary.plansTotalBoxes}，实际 ${totalBoxes}`)
  }
  const actualTotalTons = Number((totalTonsMilli / 1000).toFixed(3))
  if (actualTotalTons !== baselineSummary.plansTotalTons) {
    errors.push(`Stoka｜计划总重量(吨)不一致: 预期 ${baselineSummary.plansTotalTons}，实际 ${actualTotalTons}`)
  }

  // Verify Stoka｜订单履约明细 schema
  const orderLinkField = fieldByName(ordersTable.fields, 'Folio 产品')
  const orderLinkTarget = orderLinkField?.link_table ?? orderLinkField?.property?.table_id
  if (!orderLinkField || orderLinkTarget !== TRADA_TABLES.products) {
    errors.push('Stoka｜订单履约明细缺少指向 Folio｜产品 的「Folio 产品」关联列')
  }
  for (const name of ['同步产品', '同步产品编号', 'Folio 参考净重（kg/箱）']) {
    if (!fieldByName(ordersTable.fields, name)) {
      errors.push(`Stoka｜订单履约明细缺少「${name}」公式列`)
    }
  }

  // Verify Richer｜合同资料 link
  const contractLinkField = fieldByName(contractsTable.fields, '涉及产品')
  const contractLinkTarget = contractLinkField?.link_table ?? contractLinkField?.property?.table_id
  if (!contractLinkField || contractLinkTarget !== TRADA_TABLES.products) {
    errors.push('Richer｜合同资料「涉及产品」未指向 Folio｜产品')
  }

  return {
    ok: errors.length === 0,
    errors,
    verified: {
      products: productsTable.records.length,
      plans: plansTable.records.length,
      plansTotalBoxes: totalBoxes,
      plansTotalTons: actualTotalTons,
      orders: ordersTable.records.length,
      contracts: contractsTable.records.length,
    },
  }
}

export function buildUpdatedFolioFeishuConfig(currentConfig, liveProductFields, options = {}) {
  const next = structuredClone(currentConfig)
  if (!next?.tables?.products?.fields) {
    throw new Error('Folio 飞书配置缺少 tables.products.fields')
  }
  const fieldsByName = new Map(liveProductFields.map((f) => [f.field_name ?? f.name, f.field_id ?? f.id]))
  const requiredProductFields = [
    '产品名称',
    '产品全名',
    '规格名称',
    '每包装净含量',
    '计量单位',
    '包装单位',
    '每包装净重',
    '净重单位',
    '品牌',
    '资料状态',
    'Folio ID',
    'Folio编号',
    'Folio版本',
    'Folio状态',
  ]
  for (const name of requiredProductFields) {
    const id = fieldsByName.get(name)
    if (!id) throw new Error(`Folio｜产品 缺少字段「${name}」，无法更新飞书配置`)
    next.tables.products.fields[name] = id
  }
  const codeFieldId = fieldsByName.get('编号')
  if (codeFieldId) next.tables.products.codeFieldId = codeFieldId
  if (options.dropSkus) {
    delete next.tables.skus
  }
  return next
}

export function buildStokaProductCodeMapping(pairs, existingMappingByName) {
  const byName = new Map(pairs.map((p) => [p.productName, p.folioProductCode]))
  const result = {}
  for (const [label, localProductId] of Object.entries(existingMappingByName ?? {})) {
    const code = byName.get(label)
    if (!code) {
      throw new Error(`现有 Stoka 产品映射「${label}」在 Folio 产品基线中无对应记录`)
    }
    result[code] = localProductId
  }
  return result
}

// --- Live Feishu CLI adapter (only invoked by CLI commands, never by unit tests) ---

function parseLarkCliJson(output) {
  const index = output.indexOf('{')
  if (index < 0) throw new Error(`lark-cli 返回非 JSON 输出: ${output}`)
  const parsed = JSON.parse(output.slice(index))
  if (parsed.ok === false) {
    throw new Error(`lark-cli 错误: ${parsed.error?.message ?? JSON.stringify(parsed)}`)
  }
  return parsed.data ?? parsed
}

function runLarkCli(args) {
  const out = execFileSync('lark-cli', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  return parseLarkCliJson(out)
}

const SELECT_CELL_FIELDS = new Set(['计量单位', '包装单位', '净重单位', '资料状态'])

export function encodeRecordCellPatch(fields) {
  const encoded = {}
  for (const [name, value] of Object.entries(fields ?? {})) {
    if (SELECT_CELL_FIELDS.has(name)) {
      encoded[name] = value === null || value === undefined ? null : [String(value)]
    } else {
      encoded[name] = value === undefined ? null : value
    }
  }
  return encoded
}

export function fetchLiveBaseSnapshot(baseToken = TRADA_BASE_TOKEN) {
  const scratchDir = mkdtempSync('/tmp/feishu-base-snapshot-')
  try {
    const tables = {}
    for (const tableId of Object.values(TRADA_TABLES)) {
      const fieldRes = runLarkCli(['base', '+field-list', '--base-token', baseToken, '--table-id', tableId, '--as', 'user'])
      const rawFieldsRes = runLarkCli([
        'api', 'GET',
        `/open-apis/bitable/v1/apps/${baseToken}/tables/${tableId}/fields`,
        '--params', JSON.stringify({ page_size: 100 }),
        '--as', 'user',
      ])
      const rawById = new Map((rawFieldsRes.items ?? []).map((item) => [item.field_id, item]))
      const fields = (fieldRes.fields ?? []).map((f) => {
        const raw = rawById.get(f.id)
        return {
          ...f,
          field_id: f.id,
          field_name: f.name,
          raw_type: raw?.type,
          property: raw?.property ?? null,
          is_primary: raw?.is_primary ?? false,
        }
      })
      const viewsRes = runLarkCli(['base', '+view-list', '--base-token', baseToken, '--table-id', tableId, '--as', 'user'])
      const ndjsonPath = join(scratchDir, `${tableId}.ndjson`)
      runLarkCli([
        'base', '+record-list',
        '--base-token', baseToken,
        '--table-id', tableId,
        '--limit', '2000',
        '--output', ndjsonPath,
        '--overwrite',
        '--as', 'user',
      ])
      const records = existsSync(ndjsonPath)
        ? readFileSync(ndjsonPath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
        : []
      tables[tableId] = {
        fields,
        views: viewsRes.views ?? [],
        records,
      }
    }
    return { base_token: baseToken, tables }
  } finally {
    rmSync(scratchDir, { recursive: true, force: true })
  }
}

function executeOperations(baseToken, operations) {
  for (const op of operations) {
    if (op.kind === 'field_create') {
      const args = ['base', '+field-create', '--base-token', baseToken, '--table-id', op.tableId, '--json', JSON.stringify(op.fields), '--as', 'user']
      if (op.isFormula) args.push('--i-have-read-guide')
      runLarkCli(args)
    } else if (op.kind === 'field_update') {
      const args = ['base', '+field-update', '--base-token', baseToken, '--table-id', op.tableId, '--field-id', op.fieldId, '--json', JSON.stringify(op.payload), '--yes', '--as', 'user']
      if (op.isFormula) args.push('--i-have-read-guide')
      runLarkCli(args)
    } else if (op.kind === 'record_update') {
      runLarkCli([
        'base', '+record-upsert',
        '--base-token', baseToken,
        '--table-id', op.tableId,
        '--record-id', op.recordId,
        '--json', JSON.stringify(encodeRecordCellPatch(op.fields)),
        '--as', 'user',
      ])
    } else {
      throw new Error(`未知操作类型: ${op.kind}`)
    }
  }
}

function readJsonFile(filePath) {
  return JSON.parse(readFileSync(resolve(filePath), 'utf8'))
}

function writeJsonFile(filePath, data) {
  const abs = resolve(filePath)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, `${JSON.stringify(data, null, 2)}\n`)
}

function parseCliArgs(argv) {
  const [command, ...rest] = argv
  const opts = { command }
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]
    if (token === '--confirm') opts.confirm = true
    else if (token === '--drop-skus') opts.dropSkus = true
    else if (token.startsWith('--')) {
      const key = token.slice(2)
      const val = rest[++i]
      if (!val || val.startsWith('--')) throw new Error(`参数 ${token} 缺少取值`)
      opts[key] = val
    }
  }
  return opts
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2))
  const baseToken = opts['base-token'] ?? TRADA_BASE_TOKEN

  if (opts.command === 'capture-baseline') {
    if (!opts.out) throw new Error('capture-baseline 需要 --out <path>')
    const snapshot = fetchLiveBaseSnapshot(baseToken)
    const summary = buildBaselineSummary(snapshot)
    writeJsonFile(opts.out, snapshot)
    console.log(JSON.stringify({ ok: true, out: resolve(opts.out), summary }, null, 2))
    return
  }

  if (opts.command === 'check') {
    if (!opts.baseline) throw new Error('check 需要 --baseline <path>')
    const baseline = readJsonFile(opts.baseline)
    const catalog = opts.catalog ? readJsonFile(opts.catalog) : null
    const live = opts.live ? readJsonFile(opts.live) : fetchLiveBaseSnapshot(baseToken)
    const plan = buildMigrationOperations(live, baseline, { catalog })
    console.log(JSON.stringify({ ok: true, mode: 'dry-run', summary: plan.summary, operationCount: plan.operations.length, operations: plan.operations }, null, 2))
    return
  }

  if (opts.command === 'apply') {
    if (!opts.baseline) throw new Error('apply 需要 --baseline <path>')
    if (!opts.confirm) throw new Error('apply 为高风险写操作，必须显式传入 --confirm')
    const baseline = readJsonFile(opts.baseline)
    const catalog = opts.catalog ? readJsonFile(opts.catalog) : null
    const liveBefore = fetchLiveBaseSnapshot(baseToken)
    const plan = buildMigrationOperations(liveBefore, baseline, { catalog })
    executeOperations(baseToken, plan.operations)
    const liveAfter = fetchLiveBaseSnapshot(baseToken)
    const verification = verifyMigratedBase(liveAfter, baseline, { catalog })
    if (!verification.ok) {
      throw new Error(`迁移后核验失败: ${verification.errors.join('；')}`)
    }
    if (opts['folio-feishu-in'] && opts['folio-feishu-out']) {
      const currentFeishu = readJsonFile(opts['folio-feishu-in'])
      const updatedFeishu = buildUpdatedFolioFeishuConfig(currentFeishu, liveAfter.tables[TRADA_TABLES.products].fields, { dropSkus: Boolean(opts.dropSkus) })
      writeJsonFile(opts['folio-feishu-out'], updatedFeishu)
    }
    console.log(JSON.stringify({ ok: true, applied: plan.operations.length, verification }, null, 2))
    return
  }

  if (opts.command === 'verify') {
    if (!opts.baseline) throw new Error('verify 需要 --baseline <path>')
    const baseline = readJsonFile(opts.baseline)
    const catalog = opts.catalog ? readJsonFile(opts.catalog) : null
    const live = opts.live ? readJsonFile(opts.live) : fetchLiveBaseSnapshot(baseToken)
    const verification = verifyMigratedBase(live, baseline, { catalog })
    console.log(JSON.stringify(verification, null, 2))
    if (!verification.ok) process.exitCode = 1
    return
  }

  if (opts.command === 'rollback') {
    if (!opts.baseline) throw new Error('rollback 需要 --baseline <path>')
    if (!opts.confirm) throw new Error('rollback 为写操作，必须显式传入 --confirm')
    const baseline = readJsonFile(opts.baseline)
    const live = fetchLiveBaseSnapshot(baseToken)
    const ops = buildRollbackOperations(live, baseline)
    executeOperations(baseToken, ops)
    console.log(JSON.stringify({ ok: true, rolledBackOperations: ops.length, operations: ops }, null, 2))
    return
  }

  throw new Error('用法: feishu-base-product-merge.mjs <capture-baseline|check|apply|verify|rollback> [options]')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
