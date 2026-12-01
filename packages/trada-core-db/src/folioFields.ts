export interface FolioRecordLike {
  kind: string
  availability: string
  fields: Record<string, unknown>
}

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

export function isFolioRecordActive(record: Pick<FolioRecordLike, 'availability' | 'fields'>): boolean {
  return record.availability === 'available' && !['停用', '归档'].includes(folioText(record.fields['资料状态']))
}

export function isFolioCustomerGroup(record: Pick<FolioRecordLike, 'kind' | 'fields'>): boolean {
  return record.kind === 'groups' && folioStringArray(record.fields['往来角色']).includes('客户')
}

export function isFolioSupplierOnlyGroup(record: Pick<FolioRecordLike, 'kind' | 'fields'>): boolean {
  if (record.kind !== 'groups') return false
  const roles = folioStringArray(record.fields['往来角色'])
  return roles.includes('供应商') && !roles.includes('客户')
}

export function isFolioCustomerEntity(record: Pick<FolioRecordLike, 'kind' | 'fields'>): boolean {
  return (
    record.kind === 'entities' &&
    folioStringArray(record.fields['主体用途']).includes('往来主体') &&
    folioStringArray(record.fields['往来角色']).includes('客户')
  )
}

export function isFolioOwnEntity(record: Pick<FolioRecordLike, 'kind' | 'fields'>): boolean {
  return record.kind === 'entities' && folioStringArray(record.fields['主体用途']).includes('我方主体')
}

export function isFolioSupplierEntity(record: Pick<FolioRecordLike, 'kind' | 'fields'>): boolean {
  return record.kind === 'entities' && folioStringArray(record.fields['往来角色']).includes('供应商')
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
