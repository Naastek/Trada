import type { DatabaseSync } from 'node:sqlite'
import { canonicalTenantName } from './feishuCredentialVersions.js'
import type { FeishuIdentityLink } from './feishuIntegration.js'

interface IdentityAvailabilityHost {
  sharedProjectionReady: boolean
  sharedIdentityValidated: boolean
  connectionRow(connectionId: string): { app_id: string; tenant_key: string; enabled: number } | undefined
  identity(authUserId: string, connectionId: string): FeishuIdentityLink | null
  isAdminManagedIdentity(authUserId: string, connectionId: string): boolean
}

export function creationIdentity(db: DatabaseSync, authUserId: string, connectionId: string, host: IdentityAvailabilityHost) {
    const current = host.connectionRow(connectionId)
    if (!current) return null
    if (!canonicalTenantName(db, connectionId, current.app_id, current.tenant_key)) return host.identity(authUserId, connectionId)
    // A legacy local link remains visible for history, but a canonical App can
    // create new work only after a fresh typed shared proof was consumed.
    if (!host.sharedProjectionReady || !host.sharedIdentityValidated) return null
    const projection = db.prepare(`select tenant_key,app_id,user_id,status from expenses_shared_identity_projection
      where connection_id=? and auth_user_id=?`).get(connectionId, authUserId) as {
        tenant_key: string; app_id: string; user_id: string; status: string
      } | undefined
    const local = host.identity(authUserId, connectionId)
    return projection?.status === 'active' && projection.app_id === current.app_id &&
      projection.tenant_key === current.tenant_key && projection.user_id === local?.feishuUserId ? local : null
  }

export function selfBindingCapability(db: DatabaseSync, authUserId: string, connectionId: string, sharedEnabled: boolean, host: IdentityAvailabilityHost) {
    const connection = host.connectionRow(connectionId)
    if (!connection?.enabled) return { selfBindAllowed: false, reason: 'unavailable' as const }
    // The shared projection can hide a legacy row after revocation. Ownership remains
    // authoritative even then: a user must not replace an administrator's mapping.
    if (host.isAdminManagedIdentity(authUserId, connectionId)) return {
      selfBindAllowed: false, reason: 'admin_managed' as const,
      ...(sharedEnabled && canonicalTenantName(db, connectionId, connection.app_id, connection.tenant_key) ? { verifyOwnIdentityAllowed: true } : {}),
    }
    return { selfBindAllowed: true as const }
  }
