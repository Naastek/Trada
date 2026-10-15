import type { PreviewReadAuthorization } from '@trada/shared/moduleAccess'

// App-owned allowlist. Existing handler permissions still enforce the target scope.
// Private data, credentials, unclassified routes and reads with business side effects stay denied.
export function readonlyPreviewRead(path: string): PreviewReadAuthorization {
  const classified = /^\/(?:bootstrap|catalog)$/.test(path.replace(/^\/api(?=\/|$)/, ''))
  return { sideEffectFree: classified, actorCanRead: classified, targetCanRead: true, containsCredentials: false }
}
