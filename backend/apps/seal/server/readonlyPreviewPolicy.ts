import type { PreviewReadAuthorization } from '@trada/shared/moduleAccess'

const BLOCKED_PREVIEW_READ_PATH = /^\/(?:feishu\/connections\/[^/]+\/bind|integrations\/feishu\/[^/]+\/oauth\/callback|identity-connections\/[^/]+\/authorize)$/

// Default-allow read-only queries under the target user's own handler permissions.
// Only credential/OAuth rebinding endpoints stay denied; writes remain blocked by HTTP method.
export function readonlyPreviewRead(path: string): PreviewReadAuthorization {
  const normalized = path.replace(/^\/api(?=\/|$)/, '')
  const denied = BLOCKED_PREVIEW_READ_PATH.test(normalized)
  return { sideEffectFree: !denied, actorCanRead: !denied, targetCanRead: true, containsCredentials: denied }
}
