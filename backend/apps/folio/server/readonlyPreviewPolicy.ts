import type { PreviewReadAuthorization } from '@trada/shared/moduleAccess'

// Default-allow read-only queries under the target user's own handler permissions.
// Writes remain blocked by HTTP method.
export function readonlyPreviewRead(path: string): PreviewReadAuthorization {
  void path
  return { sideEffectFree: true, actorCanRead: true, targetCanRead: true, containsCredentials: false }
}
