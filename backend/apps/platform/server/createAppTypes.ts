import type { CapabilityAdminClient } from './capabilityAdminClient.js'
import type express from 'express'
import type { FeishuIdentityStore } from '@trada/feishu-identity/store'
import type { ReadOnlyPreviewContext } from '@trada/shared/moduleAccess'

import type { PlatformRepository } from './db/repository.js'
import type { ModuleAdminClient, ModuleConnectionDiagnosticsProvider } from './moduleAdminClient.js'
import type { LoginRateLimiter } from './auth/loginRateLimiter.js'

export type TrustProxyConfig = boolean | number | string | string[]

export interface AuthenticatedRequest extends express.Request {
  currentAccount?: ReturnType<PlatformRepository['getAccountBySessionToken']>
  sessionToken?: string
  trustedSession?: boolean
  readonlyPreview?: ReadOnlyPreviewContext
}

export interface CreateAppOptions {
  capabilityAdminClient?: CapabilityAdminClient
  feishuIdentity?: FeishuIdentityStore
  /** Opaque, raw-body Feishu event ingress. Business routing remains in its package. */
  feishuIngress?: express.Router
  internalToken?: string
  sessionCookieName?: string
  sessionCookiePath?: string
  secureSessionCookie?: boolean
  moduleAdminClient?: ModuleAdminClient | null
  moduleConnectionDiagnostics?: ModuleConnectionDiagnosticsProvider
  loginRateLimiter?: LoginRateLimiter
  loginIpRateLimiter?: LoginRateLimiter
  loginAccountRateLimiter?: LoginRateLimiter
  trustProxy?: TrustProxyConfig
  allowedMutationOrigins?: string[]
  onlinePresenceTtlMs?: number
  onlinePresenceLeaveGraceMs?: number
  onlinePresenceNow?: () => number
}
