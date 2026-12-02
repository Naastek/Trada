export const FOLIO_ROLE_FIELD = '角色'
export const FOLIO_SUPPLIER_SUBTYPE_FIELD = '供应商细分'
export const ENTITY_SUPPLIER_ROLE = '供应商'
export const ENTITY_SUPPLIER_SUBTYPE_REQUIRED_ERROR =
  '已勾选供应商，请至少选择一个供应商细分（如货品、物流、仓储）。'

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String).map((s) => s.trim()).filter(Boolean) : []
}

export function readGroupRoles(fields: Record<string, unknown> | null | undefined): string[] {
  if (!fields) return []
  const raw = Array.isArray(fields[FOLIO_ROLE_FIELD])
    ? readStringArray(fields[FOLIO_ROLE_FIELD])
    : readStringArray(fields['往来角色'])
  return [...new Set(raw.map((r) => (r === '我方主体' ? '我方' : r === '物流商' ? '供应商' : r)))]
}

export function readEntityRoles(fields: Record<string, unknown> | null | undefined): string[] {
  if (!fields) return []
  if (Array.isArray(fields[FOLIO_ROLE_FIELD])) {
    return [...new Set(readStringArray(fields[FOLIO_ROLE_FIELD]).map((r) => (r === '我方主体' ? '我方' : r === '物流商' ? '供应商' : r)))]
  }
  const out = new Set<string>()
  const usages = readStringArray(fields['主体用途'])
  const legacyRoles = readStringArray(fields['往来角色'])
  if (usages.includes('我方主体') || usages.includes('我方')) out.add('我方')
  if (legacyRoles.includes('客户')) out.add('客户')
  if (legacyRoles.includes('供应商') || legacyRoles.includes('物流商')) out.add('供应商')
  return [...out]
}

export function readEntitySupplierSubtypes(fields: Record<string, unknown> | null | undefined): string[] {
  if (!fields) return []
  const roles = readEntityRoles(fields)
  if (!roles.includes(ENTITY_SUPPLIER_ROLE)) return []
  if (Array.isArray(fields[FOLIO_SUPPLIER_SUBTYPE_FIELD])) {
    return [...new Set(readStringArray(fields[FOLIO_SUPPLIER_SUBTYPE_FIELD]))]
  }
  const legacyRoles = readStringArray(fields['往来角色'])
  const out = new Set<string>()
  if (legacyRoles.includes('供应商')) out.add('货品')
  if (legacyRoles.includes('物流商')) out.add('物流')
  return [...out]
}

export function isOwnEntityFields(fields: Record<string, unknown> | null | undefined): boolean {
  return readEntityRoles(fields).includes('我方')
}

export function shouldShowSupplierSubtypeField(
  catalogKey: string | undefined,
  draft: Record<string, unknown> | undefined,
): boolean {
  if (catalogKey !== 'entities') return false
  if (!draft) return true
  const roles = readStringArray(draft[FOLIO_ROLE_FIELD])
  return roles.includes(ENTITY_SUPPLIER_ROLE)
}

export function applyEntityRoleLinkage(
  catalogKey: string | undefined,
  current: Record<string, unknown>,
  fieldName: string,
  value: unknown,
): Record<string, unknown> {
  if (catalogKey !== 'entities') {
    return { ...current, [fieldName]: value }
  }
  if (fieldName === FOLIO_ROLE_FIELD) {
    const roles = readStringArray(value)
    if (!roles.includes(ENTITY_SUPPLIER_ROLE)) {
      return {
        ...current,
        [FOLIO_ROLE_FIELD]: value,
        [FOLIO_SUPPLIER_SUBTYPE_FIELD]: [],
      }
    }
    return { ...current, [FOLIO_ROLE_FIELD]: value }
  }
  if (fieldName === FOLIO_SUPPLIER_SUBTYPE_FIELD) {
    const subtypes = readStringArray(value)
    if (subtypes.length === 0) {
      return { ...current, [FOLIO_SUPPLIER_SUBTYPE_FIELD]: value }
    }
    const roles = readStringArray(current[FOLIO_ROLE_FIELD])
    const nextRoles = roles.includes(ENTITY_SUPPLIER_ROLE) ? roles : [...roles, ENTITY_SUPPLIER_ROLE]
    return {
      ...current,
      [FOLIO_ROLE_FIELD]: nextRoles,
      [FOLIO_SUPPLIER_SUBTYPE_FIELD]: value,
    }
  }
  return { ...current, [fieldName]: value }
}

export function validateEntityUsageAndRoles(
  catalogKey: string | undefined,
  fields: Record<string, unknown>,
): Record<string, string> {
  if (catalogKey !== 'entities') return {}
  const roles = readStringArray(fields[FOLIO_ROLE_FIELD])
  const subtypes = readStringArray(fields[FOLIO_SUPPLIER_SUBTYPE_FIELD])
  if (roles.includes(ENTITY_SUPPLIER_ROLE) && subtypes.length === 0) {
    return { [FOLIO_SUPPLIER_SUBTYPE_FIELD]: ENTITY_SUPPLIER_SUBTYPE_REQUIRED_ERROR }
  }
  return {}
}

export function isEntityRoleRequired(
  catalogKey: string | undefined,
  fieldName: string,
  draft: Record<string, unknown>,
): boolean {
  if (catalogKey !== 'entities' || fieldName !== FOLIO_SUPPLIER_SUBTYPE_FIELD) return false
  const roles = readStringArray(draft[FOLIO_ROLE_FIELD])
  return roles.includes(ENTITY_SUPPLIER_ROLE)
}

export function entityFieldDescription(
  catalogKey: string | undefined,
  fieldName: string,
): string | undefined {
  if (catalogKey === 'groups' && fieldName === FOLIO_ROLE_FIELD) {
    return '可多选：我方 → 内部集团；客户 → 客户集团与收货仓；供应商 → 供应商集团与港口库存仓'
  }
  if (catalogKey === 'entities') {
    if (fieldName === FOLIO_ROLE_FIELD) {
      return '可多选：我方 → 合同我方/单据抬头/印章；客户 → 客户主体；供应商 → 勾选后需选择供应商细分'
    }
    if (fieldName === FOLIO_SUPPLIER_SUBTYPE_FIELD) {
      return '可多选：货品 → 采购合同与上游工厂；物流 → 运输合同与运费承运商；仓储 → 仓储服务；业务人员可新增其他细分'
    }
  }
  return undefined
}

export function shouldClearEntityRoleError(
  catalogKey: string | undefined,
  fieldName: string,
  value: unknown,
): boolean {
  if (catalogKey !== 'entities') return false
  if (fieldName === FOLIO_SUPPLIER_SUBTYPE_FIELD) return true
  if (fieldName === FOLIO_ROLE_FIELD) {
    const roles = readStringArray(value)
    return !roles.includes(ENTITY_SUPPLIER_ROLE)
  }
  return false
}
