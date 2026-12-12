import { createReadonlyPreviewPolicy } from '@trada/backend-kit/readonlyPreviewPolicy'

// Default-allow read-only queries under the target user's own role/customer checks.
// Only session-credential endpoints stay denied; writes remain blocked by HTTP method.
export const readonlyPreviewRead = createReadonlyPreviewPolicy({
  blockedReadPaths: [/^\/auth\/switch-token$/],
  postQueryPaths: ['/inspection/supply-demand-table/query'],
})
