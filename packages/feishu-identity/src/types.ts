/** Identity proof is separate from module grants, credentials and business settings. */
export type IdentityModule = 'seal' | 'expenses'
export interface IdentityConnection {
  module: IdentityModule
  connectionId: string
  appId: string
  tenantKey: string
  name: string
  enabled: boolean
}
export interface VerifiedIdentityProof extends IdentityConnection {
  idType: 'user_id'
  userId: string
  displayName: string
  verification: 'oauth-user-info'
}
export interface SharedIdentity {
  tenantKey: string
  authUserId: string
  userId: string
  displayName: string
  status: 'active' | 'revoked'
  version: number
}
export interface ConnectionIdentity {
  connectionId: string
  identity: SharedIdentity | null
}
export interface IdentityBridge {
  resolve(cookie: string, connections: IdentityConnection[]): Promise<ConnectionIdentity[]>
  record(cookie: string, proof: VerifiedIdentityProof): Promise<SharedIdentity>
  resolveEvent?(connection: IdentityConnection, userId: string): Promise<SharedIdentity | null>
}
export class SharedIdentityError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}
