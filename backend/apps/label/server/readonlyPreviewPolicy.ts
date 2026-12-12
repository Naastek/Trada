import { allowAllReadonlyPreviewReads } from '@trada/backend-kit/readonlyPreviewPolicy'

// Default-allow read-only queries under the target user's own handler permissions.
// Writes remain blocked by HTTP method.
export const readonlyPreviewRead = allowAllReadonlyPreviewReads
