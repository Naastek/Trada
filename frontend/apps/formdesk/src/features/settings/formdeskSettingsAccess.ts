import type { UserRecord } from '../../../shared/types'
import { canAccessFormDeskPermission } from '../../workspaceModel'

export function getFormDeskSettingsCapabilities(user: UserRecord) {
  const canManageCustomerAssignments = user.modulePermissions
    ? canAccessFormDeskPermission(user, 'formdesk.customerAssignments.manage')
    : user.role === 'admin'
  const canWriteProductSettings = user.modulePermissions
    ? canAccessFormDeskPermission(user, 'formdesk.productSettings.write')
    : user.role === 'admin'
  const effectiveKeys = user.modulePermissions?.effectivePermissionKeys
  const canExport = Array.isArray(effectiveKeys)
    ? effectiveKeys.includes('formdesk.page.settings') && effectiveKeys.includes('formdesk.settings.exportData')
    : user.role === 'admin'

  return { canManageCustomerAssignments, canWriteProductSettings, canExport }
}

export function canAccessFormDeskSettings(user: UserRecord): boolean {
  const { canManageCustomerAssignments, canWriteProductSettings, canExport } = getFormDeskSettingsCapabilities(user)
  return canManageCustomerAssignments || canWriteProductSettings || canExport
}
