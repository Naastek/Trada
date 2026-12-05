import {
  FOLIO_CORE_SUPPLIER_SUBTYPES,
  FOLIO_ROLE_FIELD,
  FOLIO_ROLE_OPTIONS,
  FOLIO_SUPPLIER_SUBTYPE_FIELD,
  folioEntityRoles,
  folioEntitySupplierSubtypes,
  folioGroupRoles,
} from '@trada/core-db/folio-read'
import { HttpError } from './httpError.js'
import { CONTENT_UNITS, NET_WEIGHT_UNITS, normalizeContentUnit, normalizeNetWeightUnit, normalizeSkuPackaging } from './domain/skuPackaging.js'

export const RECORD_KINDS = ['groups', 'entities', 'memberships', 'products', 'skus', 'locations', 'contracts'] as const
export type RecordKind = (typeof RECORD_KINDS)[number]
export const ACTIVE_RECORD_KINDS = ['groups', 'entities', 'products', 'skus', 'locations', 'contracts'] as const
export type ActiveRecordKind = (typeof ACTIVE_RECORD_KINDS)[number]
export type FieldType = 'text' | 'number' | 'date' | 'select' | 'multiSelect' | 'link' | 'attachment'

export interface AttachmentValue { fileToken: string; name: string; size?: number; type?: string }
export type CatalogFields = Record<string, string | number | null | string[] | AttachmentValue[]>
export interface CatalogField { name: string; type: FieldType; required?: boolean; options?: readonly string[]; target?: RecordKind; single?: boolean; derived?: boolean }
export interface Catalog { key: RecordKind; label: string; nameField: string; fields: readonly CatalogField[] }

export function normalizeLifecycleStatus(value: unknown) {
  return value === '使用中' ? '正常' : value === '停用' ? '归档' : value
}

const status = ['正常', '归档'] as const
const text = (name: string, required = false): CatalogField => ({ name, type: 'text', ...(required ? { required: true } : {}) })
const date = (name: string, required = false): CatalogField => ({ name, type: 'date', ...(required ? { required: true } : {}) })
const select = (name: string, options: readonly string[], required = false): CatalogField => ({ name, type: 'select', options, ...(required ? { required: true } : {}) })
const multiSelect = (name: string, options: readonly string[], required = false): CatalogField => ({ name, type: 'multiSelect', options, ...(required ? { required: true } : {}) })
const link = (name: string, target: RecordKind, required = false, single = false): CatalogField => ({ name, type: 'link', target, ...(required ? { required: true } : {}), ...(single ? { single: true } : {}) })
const attachment = (name: string): CatalogField => ({ name, type: 'attachment' })

const groupingDimensions = new Map([
  ['groups', [FOLIO_ROLE_FIELD]],
  ['entities', [FOLIO_ROLE_FIELD, FOLIO_SUPPLIER_SUBTYPE_FIELD, '所属集团']],
  ['products', ['品牌', '包装单位', '计量单位']],
  ['locations', ['所属集团', '所在地区']],
  ['contracts', ['合同类型', '合同种类', '客户集团']],
])

export function catalogGroupingFields(kind: string, unifiedProducts?: boolean) {
  const dimensions = groupingDimensions.get(kind)
  if (!dimensions) throw new HttpError(404, '资料页不存在')
  const fields = catalogFor(kind, unifiedProducts).fields
  return [...dimensions.filter(name => fields.some(field => field.name === name)), '资料状态']
}

export const CONTRACT_KIND_OPTIONS = ['采购合同', '销售合同', '运输合同', '三方协议', '合作/其他协议'] as const
export const CONTRACT_NATURE_OPTIONS = ['正式合同', '框架合同', '补充协议', '报价单', '其他'] as const
export const CONTRACT_CURRENCY_OPTIONS = ['CNY', 'USD', 'HKD', 'EUR'] as const

export const CATALOGS: readonly Catalog[] = [
  { key: 'groups', label: '集团', nameField: '集团名称', fields: [text('集团名称', true), text('简称'), multiSelect(FOLIO_ROLE_FIELD, FOLIO_ROLE_OPTIONS), select('资料状态', status)] },
  { key: 'entities', label: '主体', nameField: '全名', fields: [text('全名', true), text('简称'), multiSelect(FOLIO_ROLE_FIELD, FOLIO_ROLE_OPTIONS), multiSelect(FOLIO_SUPPLIER_SUBTYPE_FIELD, FOLIO_CORE_SUPPLIER_SUBTYPES), link('所属集团', 'groups', false, true), text('税号'), text('登记地址'), attachment('营业执照'), attachment('其他资质'), select('资料状态', status)] },
  { key: 'products', label: '产品', nameField: '产品名称', fields: [text('产品名称', true), text('品牌'), select('资料状态', status)] },
  // 规格名称由包装事实生成；它不是另一个可编辑或同步冲突来源。
  { key: 'skus', label: '产品规格', nameField: '规格名称', fields: [link('所属产品', 'products', true, true), { name: '规格名称', type: 'text', derived: true }, { name: '每包装净含量', type: 'number' }, select('计量单位', CONTENT_UNITS), select('包装单位', ['箱', '桶', '瓶', '袋', '罐', '托盘', '车', '件']), { name: '每包装净重', type: 'number' }, select('净重单位', NET_WEIGHT_UNITS), select('资料状态', status)] },
  { key: 'locations', label: '仓库', nameField: '仓库名称', fields: [text('仓库名称', true), link('所属集团', 'groups', false, true), text('所在地区'), text('详细地址'), text('联系人'), text('联系电话'), select('资料状态', status)] },
  {
    key: 'contracts',
    label: '合同',
    nameField: '合同名称',
    fields: [
      text('合同名称', true),
      select('合同类型', CONTRACT_KIND_OPTIONS, true),
      select('合同种类', CONTRACT_NATURE_OPTIONS, true),
      link('我方主体', 'entities', true),
      link('签约相对方', 'entities', true),
      text('签约角色摘要'),
      link('客户集团', 'groups', false, true),
      link('涉及产品', 'products'),
      link('前序合同', 'contracts', false, true),
      date('签署日期'),
      date('约定生效日'),
      date('合同到期日'),
      select('币种', CONTRACT_CURRENCY_OPTIONS),
      { name: '合同约定金额', type: 'number' },
      attachment('合同原件'),
      text('备注'),
      select('资料状态', status),
    ],
  },
]

// Historical relationship records stay readable with their original schema and
// revision/attachment evidence, but have no daily maintenance or sync path.
const historicalMembershipCatalog: Catalog = { key: 'memberships', label: '集团主体关系（历史）', nameField: '关系类型', fields: [link('客户集团', 'groups', true, true), link('主体', 'entities', true, true), text('关系类型', true), date('有效起日'), date('有效止日'), attachment('依据附件'), select('资料状态', status)] }
const catalogByKind = new Map([...CATALOGS, historicalMembershipCatalog].map((catalog) => [catalog.key, catalog]))
export const PRODUCT_PACKAGING_FIELDS = ['包装单位', '每包装净含量', '计量单位', '每包装净重', '净重单位'] as const
export const unifiedProductCatalog: Catalog = {
  key: 'products',
  label: '产品',
  nameField: '产品全名',
  fields: [
    { name: '产品全名', type: 'text', derived: true },
    text('产品名称', true),
    text('品牌'),
    ...getCatalog('skus').fields.filter(field => field.name !== '所属产品'),
  ],
}
export const unifiedCatalogs = CATALOGS.filter(item => item.key !== 'skus').map(item => item.key === 'products' ? unifiedProductCatalog : item)

export function unifiedCatalogsWithOptions(supplierSubtypes?: readonly string[]): readonly Catalog[] {
  const effectiveSubtypes = supplierSubtypes && supplierSubtypes.length > 0
    ? [...new Set([...FOLIO_CORE_SUPPLIER_SUBTYPES, ...supplierSubtypes])]
    : [...FOLIO_CORE_SUPPLIER_SUBTYPES]
  return unifiedCatalogs.map((catalog) => {
    if (catalog.key !== 'entities') return catalog
    return {
      ...catalog,
      fields: catalog.fields.map((field) =>
        field.name === FOLIO_SUPPLIER_SUBTYPE_FIELD ? { ...field, options: effectiveSubtypes } : field,
      ),
    }
  })
}

export function catalogFor(kind: string, unifiedProducts?: boolean): Catalog {
  return kind === 'products' && unifiedProducts ? unifiedProductCatalog : getCatalog(kind)
}
export function isRecordKind(value: string): value is RecordKind { return (RECORD_KINDS as readonly string[]).includes(value) }
export function isActiveRecordKind(value: string): value is ActiveRecordKind { return (ACTIVE_RECORD_KINDS as readonly string[]).includes(value) }
export function getCatalog(kind: string): Catalog { const catalog = catalogByKind.get(kind as RecordKind); if (!catalog) throw new HttpError(404, '资料类别不存在'); return catalog }

function plainObject(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype }
function nonBlank(value: unknown): value is string { return typeof value === 'string' && value.trim().length > 0 }
function validDate(value: string) { if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false; const date = new Date(`${value}T00:00:00.000Z`); return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value }

export interface NormalizeFieldsOptions {
  supplierSubtypes?: readonly string[]
}

const LEGACY_GROUP_IGNORED_KEYS = new Set(['集团类型', '往来角色'])
const LEGACY_ENTITY_COMPAT_KEYS = new Set(['主体用途', '往来角色'])

function preprocessLegacyRoleInput(kind: RecordKind, rawInput: Record<string, unknown>): Record<string, unknown> {
  if (kind === 'groups') {
    const copy: Record<string, unknown> = { ...rawInput }
    const hasNewRoles = Object.prototype.hasOwnProperty.call(copy, FOLIO_ROLE_FIELD)
    const hasLegacyRoles = Object.prototype.hasOwnProperty.call(copy, '往来角色')
    if (!hasNewRoles && hasLegacyRoles) {
      copy[FOLIO_ROLE_FIELD] = folioGroupRoles(copy)
    } else if (hasNewRoles && Array.isArray(copy[FOLIO_ROLE_FIELD])) {
      copy[FOLIO_ROLE_FIELD] = (copy[FOLIO_ROLE_FIELD] as unknown[]).map((item) =>
        item === '我方主体' ? '我方' : item,
      )
    }
    delete copy['往来角色']
    delete copy['集团类型']
    return copy
  }
  if (kind === 'entities') {
    const copy: Record<string, unknown> = { ...rawInput }
    const hasNewRoles = Object.prototype.hasOwnProperty.call(copy, FOLIO_ROLE_FIELD)
    const hasLegacy = Object.prototype.hasOwnProperty.call(copy, '主体用途') || Object.prototype.hasOwnProperty.call(copy, '往来角色')
    if (!hasNewRoles && hasLegacy) {
      // Validate legacy tokens before translating so invalid values still produce a 400 error
      const legacyUsages = copy['主体用途']
      if (legacyUsages !== undefined && legacyUsages !== null) {
        if (!Array.isArray(legacyUsages) || legacyUsages.some((v) => typeof v !== 'string' || !['我方主体', '往来主体', '我方'].includes(v))) {
          throw new HttpError(400, '角色选项无效')
        }
      }
      const legacyRoles = copy['往来角色']
      if (legacyRoles !== undefined && legacyRoles !== null) {
        if (!Array.isArray(legacyRoles) || legacyRoles.some((v) => typeof v !== 'string' || !['客户', '供应商', '物流商'].includes(v))) {
          throw new HttpError(400, '角色选项无效')
        }
      }
      if (Array.isArray(legacyUsages) && legacyUsages.includes('往来主体') && (!Array.isArray(legacyRoles) || legacyRoles.length === 0)) {
        throw new HttpError(400, '已勾选往来主体，请至少选择一个角色（客户或供应商）')
      }
      copy[FOLIO_ROLE_FIELD] = folioEntityRoles(copy)
      if (!Object.prototype.hasOwnProperty.call(copy, FOLIO_SUPPLIER_SUBTYPE_FIELD)) {
        copy[FOLIO_SUPPLIER_SUBTYPE_FIELD] = folioEntitySupplierSubtypes(copy)
      }
    } else if (hasNewRoles && Array.isArray(copy[FOLIO_ROLE_FIELD])) {
      copy[FOLIO_ROLE_FIELD] = (copy[FOLIO_ROLE_FIELD] as unknown[]).map((item) =>
        item === '我方主体' ? '我方' : item,
      )
    }
    delete copy['主体用途']
    delete copy['往来角色']
    return copy
  }
  return rawInput
}

export function normalizeFields(
  kind: RecordKind,
  input: unknown,
  unifiedProducts?: boolean,
  preserveEmptyStatus = false,
  options?: NormalizeFieldsOptions,
): CatalogFields {
  if (!plainObject(input)) throw new HttpError(400, 'fields 必须是对象')
  const catalog = catalogFor(kind, unifiedProducts); const allowed = new Map(catalog.fields.map((field) => [field.name, field])); const normalized: CatalogFields = {}
  const hasPackaging = kind === 'skus' || catalog === unifiedProductCatalog
  for (const name of Object.keys(input)) {
    if (allowed.has(name)) continue
    if (kind === 'groups' && LEGACY_GROUP_IGNORED_KEYS.has(name)) continue
    if (kind === 'entities' && LEGACY_ENTITY_COMPAT_KEYS.has(name)) continue
    throw new HttpError(400, `不支持字段：${name}`)
  }
  const effectiveInput = preprocessLegacyRoleInput(kind, input)
  const allowedSupplierSubtypes = options?.supplierSubtypes && options.supplierSubtypes.length > 0
    ? [...new Set([...FOLIO_CORE_SUPPLIER_SUBTYPES, ...options.supplierSubtypes])]
    : [...FOLIO_CORE_SUPPLIER_SUBTYPES]

  for (const field of catalog.fields) {
    const source = field.name === '资料状态' ? normalizeLifecycleStatus(effectiveInput[field.name]) : effectiveInput[field.name]
    if (field.derived) continue
    if (field.name === '资料状态' && (source == null || typeof source === 'string' && !source.trim())) {
      normalized[field.name] = preserveEmptyStatus || kind === 'skus' || kind === 'memberships' ? null : '正常'
      continue
    }
    if (source === undefined || source === null) {
      if (field.required) throw new HttpError(400, `${field.name}为必填项`)
      normalized[field.name] = field.type === 'link' || field.type === 'multiSelect' || field.type === 'attachment' ? [] : null
      continue
    }
    if (field.type === 'text') { if (!nonBlank(source) && field.required) throw new HttpError(400, `${field.name}为必填项`); if (typeof source !== 'string' || source.trim().length > 2_000) throw new HttpError(400, `${field.name}格式无效`); normalized[field.name] = source.trim() || null; continue }
    if (field.type === 'number') { if (typeof source !== 'number' || !Number.isFinite(source) || source < 0) throw new HttpError(400, `${field.name}必须是非负数字`); normalized[field.name] = source; continue }
    if (field.type === 'date') { if (typeof source !== 'string' || !validDate(source)) throw new HttpError(400, `${field.name}必须是 YYYY-MM-DD 日期`); normalized[field.name] = source; continue }
    if (field.type === 'select') {
      if (hasPackaging && field.name === '计量单位') { normalized[field.name] = normalizeContentUnit(source); continue }
      if (hasPackaging && field.name === '净重单位') { normalized[field.name] = normalizeNetWeightUnit(source); continue }
      if (typeof source !== 'string' || !field.options?.includes(source)) throw new HttpError(400, `${field.name}选项无效`); normalized[field.name] = source; continue
    }
    if (field.type === 'multiSelect') {
      const validOptions = kind === 'entities' && field.name === FOLIO_SUPPLIER_SUBTYPE_FIELD
        ? allowedSupplierSubtypes
        : (field.options ?? [])
      if (!Array.isArray(source) || source.some((value) => typeof value !== 'string' || !validOptions.includes(value)) || new Set(source).size !== source.length) {
        throw new HttpError(400, `${field.name}选项无效`)
      }
      normalized[field.name] = [...source].sort((left, right) => left.localeCompare(right))
      continue
    }
    if (field.type === 'link') { if (!Array.isArray(source) || source.some((value) => !nonBlank(value)) || new Set(source).size !== source.length || (field.required && source.length === 0) || (field.single && source.length > 1)) throw new HttpError(400, `${field.name}关联无效`); normalized[field.name] = [...source].sort((left, right) => left.localeCompare(right)); continue }
    if (!Array.isArray(source) || source.some((value) => !plainObject(value) || !nonBlank(value.fileToken) || !nonBlank(value.name) || (value.size !== undefined && (typeof value.size !== 'number' || !Number.isFinite(value.size) || value.size < 0)) || (value.type !== undefined && typeof value.type !== 'string'))) throw new HttpError(400, `${field.name}附件无效`)
    normalized[field.name] = source.map((value) => ({ fileToken: String(value.fileToken), name: String(value.name), ...(typeof value.size === 'number' ? { size: value.size } : {}), ...(typeof value.type === 'string' ? { type: value.type } : {}) })).sort((left, right) => left.fileToken.localeCompare(right.fileToken))
  }
  if (kind === 'entities') {
    const roles = Array.isArray(normalized[FOLIO_ROLE_FIELD]) ? [...(normalized[FOLIO_ROLE_FIELD] as string[])] : []
    const subtypes = Array.isArray(normalized[FOLIO_SUPPLIER_SUBTYPE_FIELD]) ? [...(normalized[FOLIO_SUPPLIER_SUBTYPE_FIELD] as string[])] : []
    if (subtypes.length > 0 && !roles.includes('供应商')) {
      normalized[FOLIO_ROLE_FIELD] = [...roles, '供应商'].sort((left, right) => left.localeCompare(right))
    }
    const effectiveRoles = Array.isArray(normalized[FOLIO_ROLE_FIELD]) ? (normalized[FOLIO_ROLE_FIELD] as string[]) : []
    if (effectiveRoles.includes('供应商') && subtypes.length === 0) {
      throw new HttpError(400, '已勾选供应商，请至少选择一个供应商细分（如货品、物流、仓储）')
    }
    if (!effectiveRoles.includes('供应商')) {
      normalized[FOLIO_SUPPLIER_SUBTYPE_FIELD] = []
    }
  }
  if (hasPackaging) {
    const packaging = normalizeSkuPackaging({
      contentAmount: normalized['每包装净含量'], contentUnit: normalized['计量单位'], packageUnit: normalized['包装单位'],
      netWeightAmount: normalized['每包装净重'], netWeightUnit: normalized['净重单位'],
    })
    normalized['每包装净含量'] = packaging.contentAmount
    normalized['计量单位'] = packaging.contentUnit
    normalized['包装单位'] = packaging.packageUnit
    normalized['每包装净重'] = packaging.netWeightAmount
    normalized['净重单位'] = packaging.netWeightUnit
    normalized['规格名称'] = packaging.specification
    if (catalog === unifiedProductCatalog) {
      const spec = packaging.contentAmount === null
        ? ''
        : `${packaging.contentAmount}${packaging.contentUnit === 'kg' ? 'KG' : packaging.contentUnit}${packaging.packageUnit ? `/${packaging.packageUnit}` : ''}`
      normalized['产品全名'] = [normalized['产品名称'], spec].filter(Boolean).join(' ')
    }
  }
  if (kind === 'contracts') {
    const effective = normalized['约定生效日']
    const expiry = normalized['合同到期日']
    if (typeof effective === 'string' && typeof expiry === 'string' && expiry < effective) {
      throw new HttpError(400, '合同到期日不能早于约定生效日')
    }
    if (typeof normalized['合同约定金额'] === 'number' && !normalized['币种']) {
      normalized['币种'] = 'CNY'
    }
  }
  return normalized
}
