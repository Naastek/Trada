/**
 * Stable wire contract for the token-authenticated PassAuth module-access endpoint.
 *
 * This contract intentionally carries only shared identity and launch access. Module
 * profiles, local roles, permission sets, and session material remain owned by each
 * business application and must not be added here.
 */
import type { TradaModuleKeyDto } from './appManifest.generated.js'

export { TRADA_MODULE_KEY_DTOS, type TradaModuleKeyDto } from './appManifest.generated.js'

export type PlatformPermissionDebugAccountDto = {
  accountId: string
  username: string
  displayName: string
}

export type PlatformPermissionDebugContextDto = {
  actor: PlatformPermissionDebugAccountDto
  target: PlatformPermissionDebugAccountDto
  moduleKey: TradaModuleKeyDto
  expiresAt: string
}

export type PlatformModuleAccessDto = {
  accountId: string
  username: string
  displayName?: string
  roleLabel?: string
  isPlatformAdmin?: boolean
  moduleKey: TradaModuleKeyDto
  subordinateAccountIds?: string[]
  permissionDebug?: PlatformPermissionDebugContextDto
  readonlyPreview?: PlatformReadOnlyPreviewContextDto
}

export type PlatformReadOnlyPreviewContextDto = {
  id: string
  actor: PlatformPermissionDebugAccountDto & { isPlatformAdmin: true }
  target: PlatformPermissionDebugAccountDto
  readOnly: true
  expiresAt: string
}

export type PlatformModuleAccessResponseDto = {
  access: PlatformModuleAccessDto
}
