import { createReadonlyPreviewPolicy } from '@trada/backend-kit/readonlyPreviewPolicy'

// Default-allow read-only queries under the target user's own handler permissions.
// Only credential/OAuth rebinding endpoints stay denied; writes remain blocked by HTTP method.
export const readonlyPreviewRead = createReadonlyPreviewPolicy({
  blockedReadPaths: [
    /^\/(?:feishu\/connections\/[^/]+\/bind|integrations\/feishu\/[^/]+\/oauth\/callback|identity-connections\/[^/]+\/authorize)$/,
  ],
})
