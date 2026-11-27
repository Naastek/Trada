import type {
  FormDeskModulePermissions,
  FormDeskPermissionCatalogItem,
  FormDeskPermissionOverrides,
  UserRole,
} from '../shared/types.js'

export const FORMDESK_PERMISSION_CATALOG = [
  { key: 'formdesk.page.draft', label: '制单台', group: '页面' },
  { key: 'formdesk.page.customers', label: '往来主体', group: '页面' },
  { key: 'formdesk.page.serviceCompanies', label: '我方主体', group: '页面' },
  { key: 'formdesk.page.upstreamCompanies', label: '往来主体（上游，已合并）', group: '页面' },
  { key: 'formdesk.page.products', label: '产品', group: '页面' },
  { key: 'formdesk.page.contracts', label: '合同', group: '页面' },
  { key: 'formdesk.page.warehouses', label: '仓库', group: '页面' },
  { key: 'formdesk.page.signingPresets', label: '印章与签名', group: '页面' },
  { key: 'formdesk.page.settings', label: 'FormDesk 设置', group: '页面' },
  { key: 'formdesk.page.accounts', label: '偏好设置', group: '页面' },
  { key: 'formdesk.document.resolve', label: '解析单据预览', group: '制单' },
  { key: 'formdesk.document.exportPdf', label: '导出 PDF', group: '制单' },
  { key: 'formdesk.masterData.customers.read', label: '查看往来主体', group: '资料' },
  { key: 'formdesk.masterData.customers.write', label: '维护往来主体', group: '资料' },
  { key: 'formdesk.masterData.serviceCompanies.read', label: '查看我方主体', group: '资料' },
  { key: 'formdesk.masterData.serviceCompanies.write', label: '维护我方主体', group: '资料' },
  { key: 'formdesk.masterData.upstreamCompanies.read', label: '查看往来主体（上游，已合并）', group: '资料' },
  { key: 'formdesk.masterData.upstreamCompanies.write', label: '维护往来主体（上游，已合并）', group: '资料' },
  { key: 'formdesk.masterData.products.read', label: '查看产品', group: '资料' },
  { key: 'formdesk.masterData.products.write', label: '维护产品', group: '资料' },
  { key: 'formdesk.masterData.contracts.read', label: '查看合同', group: '资料' },
  { key: 'formdesk.masterData.contracts.write', label: '维护合同', group: '资料' },
  { key: 'formdesk.masterData.warehouses.read', label: '查看仓库', group: '资料' },
  { key: 'formdesk.masterData.warehouses.write', label: '维护仓库', group: '资料' },
  { key: 'formdesk.customerSettings.write', label: '维护客户自定义', group: '自定义' },
  { key: 'formdesk.productSettings.write', label: '维护产品自定义', group: '自定义' },
  { key: 'formdesk.warehouseSettings.write', label: '维护仓库自定义', group: '自定义' },
  { key: 'formdesk.customerAssignments.manage', label: '管理资料可见用户', group: '资料' },
  { key: 'formdesk.customers.scopeAll', label: '查看全部往来主体（不受范围限制）', group: '资料' },
  { key: 'formdesk.masterData.reconcileLegacy', label: '核对关联历史资料', group: '资料' },
  { key: 'formdesk.signingPresets.read', label: '查看印章与签名', group: '印章与签名' },
  { key: 'formdesk.signingPresets.write', label: '维护印章与签名', group: '印章与签名' },
  { key: 'formdesk.signingAssets.manageAll', label: '管理企业印章与成员签名', group: '印章与签名' },
  { key: 'formdesk.settings.view', label: '查看 FormDesk 设置', group: 'FormDesk 设置' },
  { key: 'formdesk.settings.exportData', label: '导出资料', group: 'FormDesk 设置' },
  { key: 'formdesk.account.view', label: '查看偏好设置', group: '偏好设置' },
  { key: 'formdesk.account.signature.write', label: '维护个人签名', group: '偏好设置' },
] as const satisfies readonly FormDeskPermissionCatalogItem[]

export type FormDeskPermissionKey = (typeof FORMDESK_PERMISSION_CATALOG)[number]['key']

const permissionKeySet = new Set<string>(FORMDESK_PERMISSION_CATALOG.map((item) => item.key))
const allPermissionKeys = FORMDESK_PERMISSION_CATALOG.map((item) => item.key)

const adminOnlyDefaultKeys = new Set<FormDeskPermissionKey>([
  'formdesk.customerAssignments.manage',
  'formdesk.customers.scopeAll',
  'formdesk.masterData.reconcileLegacy',
  'formdesk.signingAssets.manageAll',
])

const userPermissionKeys = allPermissionKeys.filter(
  (key) => !adminOnlyDefaultKeys.has(key),
)

export const FORMDESK_ROLE_DEFAULT_PERMISSION_KEYS: Record<UserRole, readonly FormDeskPermissionKey[]> = {
  admin: allPermissionKeys,
  user: userPermissionKeys,
}

export function isFormDeskPermissionKey(value: string): value is FormDeskPermissionKey {
  return permissionKeySet.has(value)
}

export function allFormDeskPermissionKeys(): FormDeskPermissionKey[] {
  return [...allPermissionKeys]
}

function orderPermissionKeys(keys: Iterable<string>): FormDeskPermissionKey[] {
  const keySet = new Set(keys)

  return allPermissionKeys.filter((key) => keySet.has(key))
}

export function computeFormDeskOverridesForEffectiveKeys(
  role: UserRole,
  desiredKeys: readonly string[],
): FormDeskPermissionOverrides {
  const defaultSet = new Set<string>(FORMDESK_ROLE_DEFAULT_PERMISSION_KEYS[role])
  const desiredSet = new Set<string>(orderPermissionKeys(desiredKeys))
  return {
    allow: orderPermissionKeys([...desiredSet].filter((key) => !defaultSet.has(key))),
    deny: orderPermissionKeys([...defaultSet].filter((key) => !desiredSet.has(key))),
  }
}

export function resolveFormDeskModulePermissions(
  role: UserRole,
  overrides: FormDeskPermissionOverrides,
  options: { locked?: boolean } = {},
): FormDeskModulePermissions {
  const locked = options.locked === true
  const defaultPermissionKeys = orderPermissionKeys(FORMDESK_ROLE_DEFAULT_PERMISSION_KEYS[role])
  const allow = orderPermissionKeys(overrides.allow)
  const deny = orderPermissionKeys(overrides.deny)
  const effectivePermissionKeys = locked
    ? allFormDeskPermissionKeys()
    : orderPermissionKeys(
        [...defaultPermissionKeys, ...allow].filter((key) => !deny.includes(key)),
      )

  return {
    mode: 'role-defaults-plus-overrides',
    role,
    locked,
    defaultPermissionKeys,
    overrides: { allow, deny },
    effectivePermissionKeys,
  }
}
