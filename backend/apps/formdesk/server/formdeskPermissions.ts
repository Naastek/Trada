import type {
  FormDeskModulePermissions,
  FormDeskPermissionCatalogItem,
  FormDeskPermissionOverrides,
  UserRole,
} from '../shared/types.js'

export const FORMDESK_PERMISSION_CATALOG = [
  { key: 'formdesk.page.draft', label: '制单台', group: '页面' },
  { key: 'formdesk.page.customers', label: '客户', group: '页面' },
  { key: 'formdesk.page.serviceCompanies', label: '主体', group: '页面' },
  { key: 'formdesk.page.upstreamCompanies', label: '上游', group: '页面' },
  { key: 'formdesk.page.products', label: '产品', group: '页面' },
  { key: 'formdesk.page.contracts', label: '合同', group: '页面' },
  { key: 'formdesk.page.warehouses', label: '仓库', group: '页面' },
  { key: 'formdesk.page.signingPresets', label: '签章', group: '页面' },
  { key: 'formdesk.page.settings', label: '设置', group: '页面' },
  { key: 'formdesk.page.accounts', label: '账号', group: '页面' },
  { key: 'formdesk.document.resolve', label: '解析单据预览', group: '制单' },
  { key: 'formdesk.document.exportPdf', label: '导出 PDF', group: '制单' },
  { key: 'formdesk.masterData.customers.read', label: '查看客户', group: '资料' },
  { key: 'formdesk.masterData.customers.write', label: '维护客户', group: '资料' },
  { key: 'formdesk.masterData.serviceCompanies.read', label: '查看主体', group: '资料' },
  { key: 'formdesk.masterData.serviceCompanies.write', label: '维护主体', group: '资料' },
  { key: 'formdesk.masterData.upstreamCompanies.read', label: '查看上游', group: '资料' },
  { key: 'formdesk.masterData.upstreamCompanies.write', label: '维护上游', group: '资料' },
  { key: 'formdesk.masterData.products.read', label: '查看产品', group: '资料' },
  { key: 'formdesk.masterData.products.write', label: '维护产品', group: '资料' },
  { key: 'formdesk.masterData.contracts.read', label: '查看合同', group: '资料' },
  { key: 'formdesk.masterData.contracts.write', label: '维护合同', group: '资料' },
  { key: 'formdesk.masterData.warehouses.read', label: '查看仓库', group: '资料' },
  { key: 'formdesk.masterData.warehouses.write', label: '维护仓库', group: '资料' },
  { key: 'formdesk.customerAssignments.manage', label: '管理客户负责用户', group: '资料' },
  { key: 'formdesk.signingPresets.read', label: '查看签章', group: '签章' },
  { key: 'formdesk.signingPresets.write', label: '维护签章', group: '签章' },
  { key: 'formdesk.settings.view', label: '查看设置', group: '设置' },
  { key: 'formdesk.settings.exportData', label: '导出资料', group: '设置' },
  { key: 'formdesk.account.view', label: '查看账号', group: '账号' },
  { key: 'formdesk.account.signature.write', label: '维护我的签名', group: '账号' },
] as const satisfies readonly FormDeskPermissionCatalogItem[]

export type FormDeskPermissionKey = (typeof FORMDESK_PERMISSION_CATALOG)[number]['key']

const permissionKeySet = new Set<string>(FORMDESK_PERMISSION_CATALOG.map((item) => item.key))
const allPermissionKeys = FORMDESK_PERMISSION_CATALOG.map((item) => item.key)

const userPermissionKeys = allPermissionKeys.filter(
  (key) => key !== 'formdesk.customerAssignments.manage',
)

const guestPermissionKeys: FormDeskPermissionKey[] = [
  'formdesk.page.draft',
  'formdesk.page.customers',
  'formdesk.page.serviceCompanies',
  'formdesk.page.upstreamCompanies',
  'formdesk.page.products',
  'formdesk.page.contracts',
  'formdesk.page.warehouses',
  'formdesk.page.signingPresets',
  'formdesk.page.settings',
  'formdesk.page.accounts',
  'formdesk.document.resolve',
  'formdesk.masterData.customers.read',
  'formdesk.masterData.serviceCompanies.read',
  'formdesk.masterData.upstreamCompanies.read',
  'formdesk.masterData.products.read',
  'formdesk.masterData.contracts.read',
  'formdesk.masterData.warehouses.read',
  'formdesk.signingPresets.read',
  'formdesk.settings.view',
  'formdesk.account.view',
]

export const FORMDESK_ROLE_DEFAULT_PERMISSION_KEYS: Record<UserRole, readonly FormDeskPermissionKey[]> = {
  admin: allPermissionKeys,
  user: userPermissionKeys,
  guest: guestPermissionKeys,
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
