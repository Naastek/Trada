import type { PreviewReadAuthorization } from '@trada/shared/moduleAccess'

// Reviewed application reads; existing target role/customer checks still apply.
export function readonlyPreviewRead(requestPath: string): PreviewReadAuthorization {
  const path = requestPath.replace(/^\/api(?=\/|$)/, '')
  const classified = /^\/(?:me|bootstrap|folio-catalog|draft-customer-catalog|master-data\/(?:customers|upstreamCompanies|serviceCompanies|products|contracts|warehouses)|master-data-preferences|customer-header-preferences|signing-presets\/[^/]+\/image)$/.test(path)
  return { sideEffectFree: classified, actorCanRead: classified, targetCanRead: true, containsCredentials: false }
}
