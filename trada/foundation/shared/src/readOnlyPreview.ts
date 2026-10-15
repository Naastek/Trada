import type { ModuleKey } from './appManifest.js'

export const READ_ONLY_PREVIEW_COOKIE = 'passauth_readonly_preview'

/** Verified by PassAuth against the real login session, never constructed from request headers. */
export interface ReadOnlyPreviewContext {
  id: string
  actor: { accountId: string; username: string; displayName: string; isPlatformAdmin: true }
  target: { accountId: string; username: string; displayName: string }
  readOnly: true
  expiresAt: string
}

export interface PreviewReadAuthorization {
  /** This must be a business-app decision about this endpoint, not an HTTP-method inference. */
  sideEffectFree: boolean
  /** The real administrator must already be allowed to read the requested data. */
  actorCanRead: boolean
  targetCanRead: boolean
  containsCredentials: boolean
  /** Explicit app-owned exception for a query envelope with no business writes. Never inferred from a URL. */
  queryMethod?: 'POST'
}

/** A malformed preview envelope must never fall back to the actor's ordinary session. */
export function parseReadOnlyPreviewContext(value: unknown, effectiveAccountId: string, now = Date.now()): ReadOnlyPreviewContext {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ReadOnlyPreviewError('invalid_context', '模拟会话校验失败，请退出后重试')
  }
  const candidate = value as Partial<ReadOnlyPreviewContext>
  for (const account of [candidate.actor, candidate.target]) {
    if (!account || typeof account.accountId !== 'string' || !account.accountId.trim() ||
      typeof account.username !== 'string' || !account.username.trim() || typeof account.displayName !== 'string') {
      throw new ReadOnlyPreviewError('invalid_context', '模拟会话校验失败，请退出后重试')
    }
  }
  if (typeof candidate.id !== 'string' || !candidate.id.trim() || candidate.readOnly !== true ||
    candidate.actor?.isPlatformAdmin !== true || candidate.target?.accountId !== effectiveAccountId ||
    candidate.actor.accountId === candidate.target.accountId || typeof candidate.expiresAt !== 'string') {
    throw new ReadOnlyPreviewError('invalid_context', '模拟会话校验失败，请退出后重试')
  }
  if (!Number.isFinite(now) || !Number.isFinite(Date.parse(candidate.expiresAt)) || Date.parse(candidate.expiresAt) <= now) {
    throw new ReadOnlyPreviewError('expired', '只读模拟已到期，请退出模拟')
  }
  // Copy only the public identity fields, never retain unexpected credentials from a response.
  return {
    id: candidate.id, readOnly: true, expiresAt: candidate.expiresAt,
    actor: { accountId: candidate.actor.accountId, username: candidate.actor.username, displayName: candidate.actor.displayName, isPlatformAdmin: true },
    target: { accountId: candidate.target.accountId, username: candidate.target.username, displayName: candidate.target.displayName },
  }
}

export type PreviewRejection = 'invalid_context' | 'expired' | 'write_forbidden' | 'read_not_authorized'

export class ReadOnlyPreviewError extends Error {
  readonly status = 403
  constructor(readonly code: PreviewRejection, message: string) {
    super(message)
    this.name = 'ReadOnlyPreviewError'
  }
}

/**
 * Transport invariants only. Each app owns endpoint classification and data scope.
 * Missing authorization is deliberately denied, including for GET and HEAD.
 * This guard must run before an app provisions profiles, refreshes caches, or executes a handler.
 */
export function assertReadOnlyPreviewRequest(input: {
  context: ReadOnlyPreviewContext
  moduleKey: ModuleKey
  verifiedModuleKey: ModuleKey
  effectiveAccountId: string
  method: string
  read?: PreviewReadAuthorization
  now?: number
}): void {
  const { context, read } = input
  if (
    !context || context.readOnly !== true || !context.id ||
    context.actor?.isPlatformAdmin !== true || !context.actor.accountId ||
    !context.target?.accountId || context.actor.accountId === context.target.accountId ||
    context.target.accountId !== input.effectiveAccountId || input.moduleKey !== input.verifiedModuleKey
  ) {
    throw new ReadOnlyPreviewError('invalid_context', '模拟会话校验失败，请退出后重试')
  }
  const expiresAt = Date.parse(context.expiresAt)
  const now = input.now ?? Date.now()
  if (!Number.isFinite(expiresAt) || !Number.isFinite(now) || expiresAt <= now) {
    throw new ReadOnlyPreviewError('expired', '只读模拟已到期，请退出模拟')
  }
  if (input.method !== 'GET' && input.method !== 'HEAD' && !(input.method === 'POST' && read?.queryMethod === 'POST')) {
    throw new ReadOnlyPreviewError('write_forbidden', '只读模拟中不能修改数据，请先退出模拟')
  }
  if (!read || read.sideEffectFree !== true || read.actorCanRead !== true || read.targetCanRead !== true || read.containsCredentials !== false) {
    throw new ReadOnlyPreviewError('read_not_authorized', '此内容不在只读模拟的可查看范围内')
  }
}
