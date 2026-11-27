import type { ContractRecord, CustomerRecord, SigningPresetKind, SigningPresetRecord, UserRecord } from "../shared/types"

export type MasterDataSettingsPanel =
  | 'customers'
  | 'upstreamCompanies'
  | 'serviceCompanies'
  | 'products'
  | 'contracts'
  | 'warehouses'

export type SettingsPanel = MasterDataSettingsPanel | 'signingPresets'

export type ViewKey = 'draft' | SettingsPanel | 'settings' | 'accounts' | 'preferences'

export type DocumentSide = 'pickup' | 'delivery'

export type FormDeskPagePermissionKey =
  | 'formdesk.page.draft'
  | 'formdesk.page.customers'
  | 'formdesk.page.serviceCompanies'
  | 'formdesk.page.upstreamCompanies'
  | 'formdesk.page.products'
  | 'formdesk.page.contracts'
  | 'formdesk.page.warehouses'
  | 'formdesk.page.signingPresets'
  | 'formdesk.page.settings'
  | 'formdesk.page.accounts'

export function displayDate(value: string | null | undefined, fallback = '/') {
  const normalized = value?.trim() ?? ''
  return normalized ? normalized.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$1/$2/$3') : fallback
}

export function formatCustomerName(customer: CustomerRecord | undefined): string {
  if (!customer) {
    return ''
  }

  return customer.shortName && customer.shortName !== customer.name
    ? `${customer.shortName}（${customer.name}）`
    : customer.name
}

function compareContractsByAddedDateDesc(a: ContractRecord, b: ContractRecord): number {
  const dateOrder = b.addedDate.localeCompare(a.addedDate)

  if (dateOrder !== 0) {
    return dateOrder
  }

  return a.contractNumber.localeCompare(b.contractNumber, 'zh-Hans-CN')
}

export function sortContractsByAddedDateDesc(contracts: ContractRecord[]): ContractRecord[] {
  return [...contracts].sort(compareContractsByAddedDateDesc)
}

export function sideLabel(side: DocumentSide): string {
  return side === 'pickup' ? '提货单' : '送货单'
}

export function signingKindLabel(kind: SigningPresetKind): string {
  return kind === 'signature' ? '签名' : '图章'
}

export function isSigningPresetVisibleForUser(preset: SigningPresetRecord, user: UserRecord): boolean {
  return preset.kind !== 'signature' || preset.userId === user.id
}

export const settingsPanelLabels: Record<SettingsPanel, string> = {
  customers: '往来主体',
  serviceCompanies: '我方主体',
  upstreamCompanies: '上游主体',
  products: '产品',
  contracts: '合同',
  warehouses: '仓库',
  signingPresets: '印章与签名',
}

export function formDeskEffectivePermissionKeys(user: UserRecord): string[] | null {
  const keys = user.modulePermissions?.effectivePermissionKeys
  return Array.isArray(keys) ? keys : null
}

export function canAccessFormDeskPermission(user: UserRecord, permissionKey: string): boolean {
  if (/^formdesk\.(?:page\.(?:settings|accounts|customers|serviceCompanies|upstreamCompanies|products|warehouses)|masterData\.(?:customers|serviceCompanies|upstreamCompanies|products|warehouses)\.read)$/.test(permissionKey)) return true
  const keys = formDeskEffectivePermissionKeys(user)
  if (!keys) return true

  return keys.includes(permissionKey)
}

function viewPermissionKey(view: ViewKey): FormDeskPagePermissionKey {
  if (view === 'draft') return 'formdesk.page.draft'
  if (view === 'settings') return 'formdesk.page.settings'
  if (view === 'preferences') return 'formdesk.page.accounts'
  if (view === 'accounts') return 'formdesk.page.accounts'
  return `formdesk.page.${view}` as FormDeskPagePermissionKey
}

export function canAccessFormDeskView(user: UserRecord, view: ViewKey): boolean {
  return canAccessFormDeskPermission(user, viewPermissionKey(view))
}
