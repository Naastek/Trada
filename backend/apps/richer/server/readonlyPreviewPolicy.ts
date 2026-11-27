import type { PreviewReadAuthorization } from '@trada/shared/moduleAccess'

// App-owned allowlist. Existing handler permissions still enforce the target scope.
// Private data, credentials, unclassified routes and reads with business side effects stay denied.
export function readonlyPreviewRead(path: string): PreviewReadAuthorization {
  const classified = /^\/(?:bootstrap|profiles|parties|customer-titles|customer-groups|business-portfolios|categories|own-entities|products|trade-deals(?:\/[^/]+(?:\/verified-profit-(?:declarations|review))?)?|executions|freight-orders|legal-contracts|folio-contracts|contract-links|other-costs|settlement-periods|documents(?:\/[^/]+\/download)?|reporting\/(?:summary|contributions)|fulfillment\/overview|finance-reminders\/settlements|audit)$/.test(path.replace(/^\/api(?=\/|$)/, ''))
  return { sideEffectFree: classified, actorCanRead: classified, targetCanRead: true, containsCredentials: false }
}
