export const ENTITY_COUNTERPARTY_USAGE = '往来主体'
export const ENTITY_COUNTERPARTY_ROLE_REQUIRED_ERROR =
  '已勾选往来主体，请至少选择一个往来角色（客户、供应商或物流商）。'

export function applyEntityRoleLinkage(
  catalogKey: string | undefined,
  current: Record<string, unknown>,
  fieldName: string,
  value: unknown,
): Record<string, unknown> {
  if (catalogKey !== 'entities' || fieldName !== '往来角色') {
    return { ...current, [fieldName]: value }
  }
  const roles = Array.isArray(value) ? value.map(String).filter(Boolean) : []
  if (roles.length === 0) {
    return { ...current, [fieldName]: value }
  }
  const usages = Array.isArray(current['主体用途']) ? current['主体用途'].map(String).filter(Boolean) : []
  const nextUsages = usages.includes(ENTITY_COUNTERPARTY_USAGE)
    ? usages
    : [...usages, ENTITY_COUNTERPARTY_USAGE]
  return {
    ...current,
    [fieldName]: value,
    主体用途: nextUsages,
  }
}

export function validateEntityUsageAndRoles(
  catalogKey: string | undefined,
  fields: Record<string, unknown>,
): Record<string, string> {
  if (catalogKey !== 'entities') return {}
  const usages = Array.isArray(fields['主体用途']) ? fields['主体用途'].map(String).filter(Boolean) : []
  const roles = Array.isArray(fields['往来角色']) ? fields['往来角色'].map(String).filter(Boolean) : []
  if (usages.includes(ENTITY_COUNTERPARTY_USAGE) && roles.length === 0) {
    return { 往来角色: ENTITY_COUNTERPARTY_ROLE_REQUIRED_ERROR }
  }
  return {}
}

export function isEntityRoleRequired(
  catalogKey: string | undefined,
  fieldName: string,
  draft: Record<string, unknown>,
): boolean {
  if (catalogKey !== 'entities' || fieldName !== '往来角色') return false
  const usages = Array.isArray(draft['主体用途']) ? draft['主体用途'].map(String) : []
  return usages.includes(ENTITY_COUNTERPARTY_USAGE)
}

export function entityFieldDescription(
  catalogKey: string | undefined,
  fieldName: string,
): string | undefined {
  if (catalogKey !== 'entities') return undefined
  if (fieldName === '主体用途') {
    return '我方主体 → 提货/送货抬头；往来主体 → 需配合下方标签使用'
  }
  if (fieldName === '往来角色') {
    return '供应商 → 上游公司；客户 → 客户；物流商 → 物流承运（勾选后自动补入往来主体）'
  }
  return undefined
}

export function shouldClearEntityRoleError(
  catalogKey: string | undefined,
  fieldName: string,
  value: unknown,
): boolean {
  if (catalogKey !== 'entities') return false
  if (fieldName === '往来角色') return true
  if (fieldName === '主体用途') {
    const usages = Array.isArray(value) ? value.map(String) : []
    return !usages.includes(ENTITY_COUNTERPARTY_USAGE)
  }
  return false
}
