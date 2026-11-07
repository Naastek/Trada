import type { BootstrapPayload,MasterDataVisibilityResource,SigningPresetRecord,UserRecord } from "../../../shared/types"
import { canAccessFormDeskPermission,canAccessFormDeskView,formDeskEffectivePermissionKeys,type MasterDataSettingsPanel } from "../../workspaceModel"
export function defaultWarehouseCustomerFilter(bootstrap: BootstrapPayload): string {
  if (isAdminUser(bootstrap.currentUser)) {
    return ''
  }

  const visibleCustomerIds = new Set(bootstrap.masterData.customers.map((customer) => customer.id))

  return (bootstrap.currentUser.customerIds ?? []).find((customerId) => visibleCustomerIds.has(customerId)) ?? ''
}
export function isAdminUser(user: UserRecord): boolean {
  return user.role === 'admin'
}
export function canManageSigningPreset(preset: SigningPresetRecord, user: UserRecord): boolean {
  if (!canWriteSigningPresetsForUser(user)) {
    return false
  }

  return preset.kind === 'signature' ? preset.userId === user.id : isAdminUser(user)
}

export function signingPresetDefaultScopeMatches(
  current: SigningPresetRecord,
  saved: SigningPresetRecord,
): boolean {
  if (current.kind !== saved.kind) {
    return false
  }

  return current.kind !== 'signature' || (current.userId ?? '') === (saved.userId ?? '')
}

const masterDataWritePermissionKeys: Record<MasterDataSettingsPanel, string> = {
  customers: 'formdesk.masterData.customers.write',
  serviceCompanies: 'formdesk.masterData.serviceCompanies.write',
  upstreamCompanies: 'formdesk.masterData.upstreamCompanies.write',
  products: 'formdesk.masterData.products.write',
  contracts: 'formdesk.masterData.contracts.write',
  warehouses: 'formdesk.masterData.warehouses.write',
}

export function canWriteMasterDataPanel(user: UserRecord, resource: MasterDataSettingsPanel): boolean {
  if (!formDeskEffectivePermissionKeys(user)) {
    return true
  }

  return Boolean(formDeskEffectivePermissionKeys(user)?.includes(`formdesk.page.${resource}`)) &&
    canAccessFormDeskPermission(user, masterDataWritePermissionKeys[resource])
}

export function canWriteLocalMasterDataSettings(user: UserRecord, resource: Exclude<MasterDataSettingsPanel, 'contracts' | 'serviceCompanies' | 'upstreamCompanies'>): boolean {
  if (!formDeskEffectivePermissionKeys(user)) {
    return true
  }

  const permission = resource === 'customers'
    ? 'formdesk.customerSettings.write'
    : resource === 'products'
      ? 'formdesk.productSettings.write'
      : 'formdesk.warehouseSettings.write'
  return Boolean(formDeskEffectivePermissionKeys(user)?.includes(`formdesk.page.${resource}`)) && canAccessFormDeskPermission(user, permission)
}

export function canManageVisibilityAssignmentsForUser(
  user: UserRecord,
  resource: 'customers' | MasterDataVisibilityResource,
): boolean {
  if (!formDeskEffectivePermissionKeys(user)) {
    return isAdminUser(user)
  }

  return Boolean(formDeskEffectivePermissionKeys(user)?.includes(`formdesk.page.${resource}`)) &&
    canAccessFormDeskPermission(user, 'formdesk.customerAssignments.manage')
}

export function canWriteSigningPresetsForUser(user: UserRecord): boolean {
  if (!formDeskEffectivePermissionKeys(user)) {
    return true
  }

  return canAccessFormDeskView(user, 'signingPresets') &&
    canAccessFormDeskPermission(user, 'formdesk.signingPresets.write')
}

