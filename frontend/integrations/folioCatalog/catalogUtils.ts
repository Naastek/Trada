import { formatDateTime } from '@trada/ui/format'
import { folioApi, type Attachment, type Bootstrap, type Catalog, type CatalogField, type FolioRecord } from './api'
import {
  FOLIO_ROLE_FIELD,
  FOLIO_SUPPLIER_SUBTYPE_FIELD,
  applyEntityRoleLinkage,
  readEntityRoles,
  readEntitySupplierSubtypes,
  validateEntityUsageAndRoles,
} from './entityRoleRules'
import { canonicalFolioStatus, folioRecordStatus, sameFillValue, usesDerivedNetWeight } from './folioTable'

export type FolioDraft = Record<string, unknown>

export type FolioRowDraft = {
  record: FolioRecord
  fields: FolioDraft
  errors: Record<string, string>
  error?: string
  conflict?: FolioRecord | null
}

export type FolioEntityPresetFilter =
  | 'counterparty'
  | 'own'
  | 'customer'
  | 'supplier'
  | { usage?: string; role?: string; subRole?: string }

const DECIMAL = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/

export const SKU_PACKAGING_FIELDS = new Set(['每包装净含量', '计量单位', '包装单位', '每包装净重', '净重单位'])

export const emptyFor = (field: CatalogField): unknown =>
  field.type === 'attachment' || field.type === 'link' || field.type === 'multiSelect' ? [] : null

export const isUnifiedProduct = (catalog: Catalog): boolean =>
  catalog.key === 'products' && catalog.nameField === '产品全名'

export const isGeneratedSkuName = (catalog: Catalog, field: CatalogField): boolean =>
  catalog.key === 'skus' && field.name === '规格名称'

export function fieldLabel(catalog: Catalog | undefined, name: string): string {
  return catalog?.key === 'locations' && name === '仓库名称' ? '地点名称' : name
}

export function editorFieldLabel(catalog: Catalog, name: string): string {
  return isUnifiedProduct(catalog) && name === '计量单位' ? '净含量单位' : fieldLabel(catalog, name)
}

export function recordName(record: FolioRecord, catalog?: Catalog): string {
  const value = record.fields[catalog?.nameField ?? '']
  return typeof value === 'string' && value.trim() ? value : '未命名资料'
}

export function recordOptionLabel(
  record: FolioRecord,
  catalog: Catalog | undefined,
  catalogs: Catalog[],
  records: FolioRecord[],
): string {
  const name = recordName(record, catalog)
  if (record.kind === 'locations') {
    const groupCatalog = catalogs.find((item) => item.key === 'groups')
    const groupIds = record.fields['所属集团']
    const groupNames = Array.isArray(groupIds)
      ? groupIds.flatMap((id) => {
          const group = records.find((item) => item.kind === 'groups' && item.id === id)
          return group ? [recordName(group, groupCatalog)] : []
        })
      : []
    return [groupNames.join('、'), name, record.code ?? '待编号'].filter(Boolean).join(' · ')
  }
  if (catalog?.key !== 'skus') return name
  const productField = catalog.fields.find((field) => field.type === 'link' && field.target === 'products')
  const linkedProducts = productField ? record.fields[productField.name] : null
  const productId = Array.isArray(linkedProducts) && typeof linkedProducts[0] === 'string' ? linkedProducts[0] : null
  const product = productId ? records.find((item) => item.id === productId) : undefined
  const productCatalog = catalogs.find((item) => item.key === 'products')
  const productName = product ? recordName(product, productCatalog) : null
  return productName ? `${productName}，${name}` : name
}

export function linkOptionLabel(
  record: FolioRecord,
  catalog: Catalog | undefined,
  catalogs: Catalog[],
  records: FolioRecord[],
): string {
  const label = recordOptionLabel(record, catalog, catalogs, records)
  return (record.kind === 'groups' || record.kind === 'entities') && record.code ? `${label} · ${record.code}` : label
}

export function fieldText(value: unknown): string {
  return Array.isArray(value)
    ? value.length
      ? value.map(String).slice(0, 2).join('；') + (value.length > 2 ? ` 等 ${value.length} 项` : '')
      : '—'
    : value == null || value === ''
      ? '—'
      : String(value)
}

export function quantityWithUnit(quantity: unknown, unit: unknown): string {
  return quantity == null || quantity === ''
    ? '—'
    : `${fieldText(quantity)}${unit == null || unit === '' ? '' : ` ${fieldText(unit)}`}`
}

export function catalogFieldText(kind: string | undefined, field: string, value: unknown): string {
  return fieldText(kind === 'locations' && field === '资料状态' ? canonicalFolioStatus(value) : value)
}

export function isInactive(fields: FolioDraft): boolean {
  return canonicalFolioStatus(fields['资料状态']) === '归档'
}

export function editableFields(record: FolioRecord): FolioDraft {
  const fields = structuredClone(record.fields)
  fields['资料状态'] = folioRecordStatus(record)
  return fields
}

export function draftChanged(record: FolioRecord, draft: FolioDraft): boolean {
  const original = editableFields(record)
  return [...new Set([...Object.keys(original), ...Object.keys(draft)])].some(
    (key) => JSON.stringify(original[key]) !== JSON.stringify(draft[key]),
  )
}

export function changeDraftField(
  catalog: Catalog | undefined,
  current: FolioDraft,
  name: string,
  value: unknown,
): FolioDraft {
  const next = applyEntityRoleLinkage(catalog?.key, current, name, value)
  const contentChanged = name === '计量单位' || name === '每包装净含量'
  const deriveWeight =
    catalog &&
    contentChanged &&
    (usesDerivedNetWeight(catalog, current['计量单位']) || (name === '计量单位' && usesDerivedNetWeight(catalog, value)))
  return deriveWeight ? { ...next, 每包装净重: null, 净重单位: null } : next
}

export function normalizedFields(catalog: Catalog, draft: FolioDraft): {
  fields: Record<string, unknown>
  errors: Record<string, string>
} {
  const errors: Record<string, string> = {}
  const fields = Object.fromEntries(
    catalog.fields
      .filter((field) => !field.derived && !isGeneratedSkuName(catalog, field))
      .map((field) => {
        const value = draft[field.name]
        if (
          field.required &&
          (value == null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length))
        ) {
          errors[field.name] =
            `${field.type === 'attachment' ? '请上传' : ['link', 'multiSelect', 'select'].includes(field.type) ? '请选择' : '请填写'}${fieldLabel(catalog, field.name)}。`
        }
        if (field.type === 'attachment' || field.type === 'link' || field.type === 'multiSelect') {
          return [field.name, Array.isArray(value) ? value : []]
        }
        if (field.type === 'number') {
          const raw = String(value ?? '').trim()
          if (!raw) return [field.name, null]
          if (!DECIMAL.test(raw) || !Number.isFinite(Number(raw))) {
            errors[field.name] = '请输入有效数字。'
            return [field.name, null]
          }
          return [field.name, Number(raw)]
        }
        if (typeof value === 'string') return [field.name, value.trim() || null]
        return [field.name, value ?? null]
      }),
  )
  Object.assign(errors, validateEntityUsageAndRoles(catalog.key, fields))
  return { fields, errors }
}

export function matchesEntityPresetFilter(record: FolioRecord, presetFilter?: FolioEntityPresetFilter): boolean {
  if (!presetFilter || record.kind !== 'entities') return true
  const roles = readEntityRoles(record.fields)
  const subtypes = readEntitySupplierSubtypes(record.fields)
  if (typeof presetFilter === 'object') {
    const mappedUsageRole = presetFilter.usage === '我方主体' || presetFilter.usage === '我方' ? '我方' : null
    const mappedRole = presetFilter.role === '我方主体' ? '我方' : presetFilter.role === '物流商' ? '供应商' : presetFilter.role
    const mappedSubRole = presetFilter.subRole ?? (presetFilter.role === '物流商' ? '物流' : undefined)
    const usageOk = !mappedUsageRole || roles.includes(mappedUsageRole)
    const roleOk = !mappedRole || roles.includes(mappedRole)
    const subRoleOk = !mappedSubRole || subtypes.includes(mappedSubRole)
    return usageOk && roleOk && subRoleOk
  }
  if (presetFilter === 'own') return roles.includes('我方')
  if (presetFilter === 'customer') return roles.includes('客户')
  if (presetFilter === 'supplier') return roles.includes('供应商')
  return roles.includes('客户') || roles.includes('供应商')
}

export function applyInitialEntityRolePreset(
  fields: FolioDraft,
  options: {
    targetKey: string
    presetFilter?: FolioEntityPresetFilter
    role?: string | null
    usage?: string | null
    subRole?: string | null
  },
): FolioDraft {
  const { targetKey, presetFilter } = options
  if (targetKey === 'groups' && options.role) {
    const mapped = options.role === '我方主体' ? '我方' : options.role
    if (mapped === '我方' || mapped === '客户' || mapped === '供应商') {
      fields[FOLIO_ROLE_FIELD] = [mapped]
    }
    return fields
  }
  if (targetKey !== 'entities') return fields

  if (presetFilter) {
    if (typeof presetFilter === 'object') {
      const nextRoles: string[] = []
      if (presetFilter.usage === '我方主体' || presetFilter.usage === '我方') nextRoles.push('我方')
      if (presetFilter.role) {
        const mapped = presetFilter.role === '我方主体' ? '我方' : presetFilter.role === '物流商' ? '供应商' : presetFilter.role
        if (!nextRoles.includes(mapped)) nextRoles.push(mapped)
      }
      if (nextRoles.length > 0) fields[FOLIO_ROLE_FIELD] = nextRoles
      if (presetFilter.subRole) {
        fields[FOLIO_SUPPLIER_SUBTYPE_FIELD] = [presetFilter.subRole]
      } else if (presetFilter.role === '物流商') {
        fields[FOLIO_SUPPLIER_SUBTYPE_FIELD] = ['物流']
      } else if (nextRoles.includes('供应商')) {
        fields[FOLIO_SUPPLIER_SUBTYPE_FIELD] = ['货品']
      }
    } else if (presetFilter === 'own') {
      fields[FOLIO_ROLE_FIELD] = ['我方']
    } else if (presetFilter === 'customer') {
      fields[FOLIO_ROLE_FIELD] = ['客户']
    } else if (presetFilter === 'supplier') {
      fields[FOLIO_ROLE_FIELD] = ['供应商']
      fields[FOLIO_SUPPLIER_SUBTYPE_FIELD] = ['货品']
    }
    return fields
  }

  const nextRoles: string[] = []
  if (options.usage === '我方主体' || options.usage === '我方') nextRoles.push('我方')
  if (options.role) {
    const mapped = options.role === '我方主体' ? '我方' : options.role === '物流商' ? '供应商' : options.role
    if ((mapped === '我方' || mapped === '客户' || mapped === '供应商') && !nextRoles.includes(mapped)) {
      nextRoles.push(mapped)
    }
  }
  if (nextRoles.length > 0) fields[FOLIO_ROLE_FIELD] = nextRoles
  if (options.subRole) {
    fields[FOLIO_SUPPLIER_SUBTYPE_FIELD] = [options.subRole]
  } else if (options.role === '物流商') {
    fields[FOLIO_SUPPLIER_SUBTYPE_FIELD] = ['物流']
  } else if (nextRoles.includes('供应商')) {
    fields[FOLIO_SUPPLIER_SUBTYPE_FIELD] = ['货品']
  }
  return fields
}

export function referenceValue(
  field: CatalogField,
  value: unknown,
  catalogs: Catalog[],
  records: FolioRecord[],
): string {
  if (field.type === 'attachment') return Array.isArray(value) && value.length > 0 ? `${value.length} 个附件` : '—'
  if (field.type !== 'link' || !Array.isArray(value)) return fieldText(value)
  const target = catalogs.find((item) => item.key === field.target)
  const labels = value.map((id) => {
    const record = records.find((item) => item.id === id && item.kind === field.target)
    return record ? linkOptionLabel(record, target, catalogs, records) : '关联资料已失效'
  })
  return fieldText(labels)
}

export function resolveCatalogSortValue(
  record: FolioRecord,
  field: string,
  catalog: Catalog | undefined,
  catalogs: Catalog[],
  records: FolioRecord[],
  options?: { resolveSyncValue?: (record: FolioRecord) => string },
): unknown {
  if (field === 'code') return record.code ?? '待编号'
  if (field === 'sync' && options?.resolveSyncValue) return options.resolveSyncValue(record)
  if (field === 'product') return record.fields['所属产品']
  if (field === 'name' || field === catalog?.nameField) return recordOptionLabel(record, catalog, catalogs, records)
  if (field === 'net') return quantityWithUnit(record.fields['每包装净含量'], record.fields['计量单位'])
  if (field === 'pack') return record.fields['包装单位']
  if (field === 'weight') return quantityWithUnit(record.fields['每包装净重'], record.fields['净重单位'])
  if (field === 'status' || field === '资料状态') return folioRecordStatus(record)
  if (field === 'createdAt') return formatDateTime(record.createdAt, { timeZone: 'Asia/Shanghai', empty: '' })
  if (field === 'createdBy') return record.createdByDisplayName?.trim() || ''
  return record.fields[field]
}

export function resolveCatalogCellValue(
  record: FolioRecord,
  columnKey: string,
  catalog: Catalog | undefined,
  catalogs: Catalog[],
  records: FolioRecord[],
  options?: { resolveSyncValue?: (record: FolioRecord) => string },
): string {
  if (columnKey === 'code') return record.code ?? '待编号'
  if (record.kind === 'contracts') {
    if (columnKey === '合同名称') {
      return recordName(record, catalog)
    }
    if (columnKey === '合同到期日') {
      const eff = typeof record.fields['约定生效日'] === 'string' ? record.fields['约定生效日'] : ''
      const exp = typeof record.fields['合同到期日'] === 'string' ? record.fields['合同到期日'] : ''
      if (eff && exp) return `${eff} ~ ${exp}`
      return exp || eff || '—'
    }
    if (columnKey === '合同原件') {
      const files = record.fields['合同原件']
      return Array.isArray(files) && files.length > 0 ? `${files.length} 份` : '待补件'
    }
    if (columnKey === 'createdAt') return formatDateTime(record.createdAt, { timeZone: 'Asia/Shanghai' })
    if (columnKey === 'createdBy') return record.createdByDisplayName?.trim() || '—'
  }
  if (columnKey === 'sync' && options?.resolveSyncValue) {
    return options.resolveSyncValue(record)
  }
  if (columnKey === 'product') {
    return referenceValue(
      catalog?.fields.find((field) => field.name === '所属产品') ?? { name: '所属产品', type: 'link', target: 'products' },
      record.fields['所属产品'],
      catalogs,
      records,
    )
  }
  if (columnKey === 'name') return recordOptionLabel(record, catalog, catalogs, records)
  if (columnKey === 'net') return quantityWithUnit(record.fields['每包装净含量'], record.fields['计量单位'])
  if (columnKey === 'pack') return fieldText(record.fields['包装单位'])
  if (columnKey === 'weight') return quantityWithUnit(record.fields['每包装净重'], record.fields['净重单位'])
  if (columnKey === 'status' || columnKey === '资料状态') return folioRecordStatus(record)
  const field = catalog?.fields.find((item) => item.name === columnKey)
  if (!field || !catalog) return '—'
  if (record.kind === 'locations' && field.name === catalog.nameField) return recordName(record, catalog)
  return field.name === catalog.nameField
    ? recordOptionLabel(record, catalog, catalogs, records)
    : referenceValue(field, record.fields[field.name], catalogs, records)
}

export function buildWarehouseGroupTabs(boot: Bootstrap | null): Array<{ value: string; label: string }> {
  if (!boot) return []
  const groupCatalog = boot.catalogs.find((item) => item.key === 'groups')
  const groups = boot.records
    .filter((record) => record.kind === 'groups')
    .map((record) => ({ value: record.id, label: recordName(record, groupCatalog) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
  return [{ value: '', label: '全部地点' }, ...groups]
}

export function applySupplierSubtypeOptionsToBoot(boot: Bootstrap | null, options: string[]): Bootstrap | null {
  if (!boot) return boot
  return {
    ...boot,
    catalogs: boot.catalogs.map((cat) =>
      cat.key !== 'entities'
        ? cat
        : {
            ...cat,
            fields: cat.fields.map((f) => (f.name === FOLIO_SUPPLIER_SUBTYPE_FIELD ? { ...f, options } : f)),
          },
    ),
  }
}

export function filterEligibleStageFillRecords(
  targetRecords: readonly FolioRecord[],
  catalog: Catalog,
  field: CatalogField,
  context: {
    editingRow: boolean
    selectedId: string | null
    draft: FolioDraft
    parkedDrafts: Record<string, FolioRowDraft>
  },
): FolioRecord[] {
  return targetRecords.filter(
    (record) =>
      record.kind === catalog.key &&
      !record.readonlyFields.includes(field.name) &&
      !(
        (field.name === '净重单位' || field.name === '每包装净重') &&
        usesDerivedNetWeight(
          catalog,
          (record.id === context.selectedId && context.editingRow
            ? context.draft
            : context.parkedDrafts[record.id]?.fields ?? record.fields)['计量单位'],
        )
      ),
  )
}

export function applyStageFieldDrafts(
  current: Record<string, FolioRowDraft>,
  eligible: readonly FolioRecord[],
  catalog: Catalog,
  field: CatalogField,
  value: unknown,
  range: boolean,
  activeDraft: FolioRowDraft | null,
): Record<string, FolioRowDraft> {
  const next = { ...current }
  for (const record of eligible) {
    const previous =
      activeDraft?.record.id === record.id
        ? activeDraft
        : current[record.id] ?? { record, fields: editableFields(record), errors: {} }
    if (sameFillValue(field, previous.fields[field.name], value)) continue
    const fields = changeDraftField(catalog, previous.fields, field.name, value)
    const errors = { ...previous.errors }
    delete errors[field.name]
    if (range || draftChanged(previous.record, fields)) next[record.id] = { ...previous, fields, errors }
    else delete next[record.id]
  }
  return next
}

export async function downloadFolioAttachment(attachment: Attachment, onError: () => void): Promise<void> {
  let url: string | undefined
  try {
    const blob = await folioApi.download(attachment.fileToken)
    url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = attachment.name
    link.click()
  } catch {
    onError()
  } finally {
    if (url) URL.revokeObjectURL(url)
  }
}
