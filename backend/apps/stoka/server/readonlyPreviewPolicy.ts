import type { PreviewReadAuthorization } from '@trada/shared/moduleAccess'

const BLOCKED_PREVIEW_READ_PATH = /^\/auth\/switch-token$/

// Default-allow read-only queries under the target user's own role/customer checks.
// Only session-credential endpoints stay denied; writes remain blocked by HTTP method.
export function readonlyPreviewRead(requestPath: string): PreviewReadAuthorization {
  const path = requestPath.replace(/^\/api(?=\/|$)/, '')
  const denied = BLOCKED_PREVIEW_READ_PATH.test(path)
  const queryMethod = path === '/inspection/supply-demand-table/query' ? 'POST' as const : undefined
  return { sideEffectFree: !denied, actorCanRead: !denied, targetCanRead: true, containsCredentials: denied, ...(queryMethod ? { queryMethod } : {}) }
}
