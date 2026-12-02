export interface FolioRecordLike {
  kind: string
  availability: string
  fields: Record<string, unknown>
}

export const FOLIO_ROLE_FIELD = '角色'
export const FOLIO_SUPPLIER_SUBTYPE_FIELD = '供应商细分'
export const FOLIO_ROLE_OPTIONS = ['我方', '客户', '供应商'] as const
export type FolioRole = (typeof FOLIO_ROLE_OPTIONS)[number]
export const FOLIO_CORE_SUPPLIER_SUBTYPES = ['货品', '物流', '仓储'] as const
export type FolioCoreSupplierSubtype = (typeof FOLIO_CORE_SUPPLIER_SUBTYPES)[number]

export function folioText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function folioPositiveNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

export function folioStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean)
    : []
}

function normalizePrimaryRoleToken(token: string): FolioRole | null {
  if (token === '我方' || token === '我方主体') return '我方'
  if (token === '客户') return '客户'
  if (token === '供应商' || token === '物流商') return '供应商'
  return null
}

/**
 * Returns normalized group roles (`['我方' | '客户' | '供应商']`),
 * supporting both the unified `角色` field and legacy `往来角色`.
 */
export function folioGroupRoles(fields: Record<string, unknown>): FolioRole[] {
  const raw = Array.isArray(fields[FOLIO_ROLE_FIELD])
    ? folioStringArray(fields[FOLIO_ROLE_FIELD])
    : folioStringArray(fields['往来角色'])
  const out = new Set<FolioRole>()
  for (const item of raw) {
    const normalized = normalizePrimaryRoleToken(item)
    if (normalized) out.add(normalized)
  }
  return [...out]
}

/**
 * Returns normalized entity primary roles (`['我方' | '客户' | '供应商']`),
 * supporting both the unified `角色` field and legacy `主体用途` + `往来角色`.
 */
export function folioEntityRoles(fields: Record<string, unknown>): FolioRole[] {
  const out = new Set<FolioRole>()
  if (Array.isArray(fields[FOLIO_ROLE_FIELD])) {
    for (const item of folioStringArray(fields[FOLIO_ROLE_FIELD])) {
      const normalized = normalizePrimaryRoleToken(item)
      if (normalized) out.add(normalized)
    }
    return [...out]
  }
  const usages = folioStringArray(fields['主体用途'])
  const legacyRoles = folioStringArray(fields['往来角色'])
  if (usages.includes('我方主体') || usages.includes('我方')) out.add('我方')
  for (const item of legacyRoles) {
    const normalized = normalizePrimaryRoleToken(item)
    if (normalized) out.add(normalized)
  }
  return [...out]
}

/**
 * Returns normalized entity supplier subtypes (e.g. `['货品', '物流', '仓储', ...custom]`),
 * supporting both the unified `供应商细分` field and legacy `往来角色` (`'供应商'` -> `'货品'`, `'物流商'` -> `'物流'`).
 */
export function folioEntitySupplierSubtypes(fields: Record<string, unknown>): string[] {
  const roles = folioEntityRoles(fields)
  if (!roles.includes('供应商')) return []
  if (Array.isArray(fields[FOLIO_SUPPLIER_SUBTYPE_FIELD])) {
    return [...new Set(folioStringArray(fields[FOLIO_SUPPLIER_SUBTYPE_FIELD]))]
  }
  const legacyRoles = folioStringArray(fields['往来角色'])
  const derived = new Set<string>()
  if (legacyRoles.includes('供应商')) derived.add('货品')
  if (legacyRoles.includes('物流商')) derived.add('物流')
  return [...derived]
}

export function isFolioRecordActive(record: Pick<FolioRecordLike, 'availability' | 'fields'>): boolean {
  return record.availability === 'available' && !['停用', '归档'].includes(folioText(record.fields['资料状态']))
}

export function isFolioOwnGroup(record: Pick<FolioRecordLike, 'kind' | 'fields'>): boolean {
  return record.kind === 'groups' && folioGroupRoles(record.fields).includes('我方')
}

export function isFolioCustomerGroup(record: Pick<FolioRecordLike, 'kind' | 'fields'>): boolean {
  return record.kind === 'groups' && folioGroupRoles(record.fields).includes('客户')
}

export function isFolioSupplierOnlyGroup(record: Pick<FolioRecordLike, 'kind' | 'fields'>): boolean {
  if (record.kind !== 'groups') return false
  const roles = folioGroupRoles(record.fields)
  return roles.includes('供应商') && !roles.includes('客户')
}

export function isFolioCustomerEntity(record: Pick<FolioRecordLike, 'kind' | 'fields'>): boolean {
  return record.kind === 'entities' && folioEntityRoles(record.fields).includes('客户')
}

export function isFolioOwnEntity(record: Pick<FolioRecordLike, 'kind' | 'fields'>): boolean {
  return record.kind === 'entities' && folioEntityRoles(record.fields).includes('我方')
}

export function isFolioCounterpartyEntity(record: Pick<FolioRecordLike, 'kind' | 'fields'>): boolean {
  if (record.kind !== 'entities') return false
  const roles = folioEntityRoles(record.fields)
  return roles.includes('客户') || roles.includes('供应商')
}

export function isFolioSupplierEntity(record: Pick<FolioRecordLike, 'kind' | 'fields'>): boolean {
  return record.kind === 'entities' && folioEntityRoles(record.fields).includes('供应商')
}

/**
 * Matches entities eligible as goods suppliers (purchase contracts, FormDesk/Pacta upstream companies, Label manufacturers):
 * must carry `'供应商'` role and either include `'货品'` subtype or have no subtypes recorded yet (legacy fallback).
 */
export function isFolioGoodsSupplierEntity(record: Pick<FolioRecordLike, 'kind' | 'fields'>): boolean {
  if (!isFolioSupplierEntity(record)) return false
  const subtypes = folioEntitySupplierSubtypes(record.fields)
  if (subtypes.length === 0) return true
  return subtypes.includes('货品')
}

/**
 * Matches entities eligible as logistics carriers (transport contracts, Pacta freight carriers, Richer `carrier` role):
 * must carry `'供应商'` role and `'物流'` supplier subtype (or legacy `往来角色` containing `'物流商'`).
 */
export function isFolioCarrierEntity(record: Pick<FolioRecordLike, 'kind' | 'fields'>): boolean {
  if (!isFolioSupplierEntity(record)) return false
  return folioEntitySupplierSubtypes(record.fields).includes('物流')
}

export function folioGroupName(fields: Record<string, unknown>): string {
  return folioText(fields['集团名称'])
}

export function folioEntityName(fields: Record<string, unknown>): string {
  return folioText(fields['全名'])
}

export function folioEntityShortName(fields: Record<string, unknown>): string {
  return folioText(fields['简称']) || folioEntityName(fields)
}

export function folioProductName(fields: Record<string, unknown>): string {
  return folioText(fields['产品全名'] ?? fields['产品名称'])
}

export function folioProductShortOrFullName(fields: Record<string, unknown>): string {
  return folioText(fields['产品名称'] ?? fields['产品全名'])
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function stripDuplicateProductSpecificationSuffix(
  name: string,
  specification?: string | null,
): string {
  const trimmedName = name.trim()
  const trimmedSpec = specification?.trim() ?? ''
  if (!trimmedName || !trimmedSpec) {
    return trimmedName
  }

  const normalizedSpec = trimmedSpec.normalize('NFKC').replace(/\s+/g, '')
  if (!normalizedSpec) {
    return trimmedName
  }

  const tokens = normalizedSpec.match(/\d+(?:\.\d+)?|[A-Za-z]+|./g) ?? []
  if (tokens.length === 0) {
    return trimmedName
  }

  const flexibleSpecPattern = tokens.map(escapeRegExp).join('\\s*')
  const suffixRegex = new RegExp(
    `(?:\\s+|[（(\\[【\\-_/])\\s*${flexibleSpecPattern}\\s*[）)\\]】]*$`,
    'i',
  )
  const stripped = trimmedName.replace(suffixRegex, '').trim()
  return stripped || trimmedName
}

export function folioProductDisplayName(
  fields: Record<string, unknown>,
  specification?: string | null,
): string {
  const raw = folioProductShortOrFullName(fields)
  if (!raw) return ''
  return stripDuplicateProductSpecificationSuffix(raw, specification ?? extractFolioProductSpecification(fields))
}

export function folioLocationName(fields: Record<string, unknown>): string {
  return folioText(fields['仓库名称'])
}

export function folioLocationRegion(fields: Record<string, unknown>): string {
  return folioText(fields['所在地区'])
}

export function folioLinkedGroupIds(fields: Record<string, unknown>): string[] {
  return folioStringArray(fields['所属集团'])
}

export function extractFolioProductSpecification(fields: Record<string, unknown>): string {
  const derived = folioText(fields['规格名称'])
  if (derived && derived !== '待完善规格') return derived

  const packageUnit = folioText(fields['包装单位'])
  const contentAmount = folioPositiveNumber(fields['每包装净含量'])
  const contentUnit = folioText(fields['计量单位'])
  if (contentAmount !== null && contentUnit) {
    return `${contentAmount} ${contentUnit}${packageUnit ? `/${packageUnit}` : ''}`
  }

  const netWeightAmount = folioPositiveNumber(fields['每包装净重'])
  const netWeightUnit = folioText(fields['净重单位'])
  if (netWeightAmount !== null && netWeightUnit) {
    return `${netWeightAmount} ${netWeightUnit}${packageUnit ? `/${packageUnit}` : ''}`
  }

  return folioText(fields['规格型号'] ?? fields['包装规格'])
}
