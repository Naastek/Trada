import { describe, expect, it } from 'vitest'
import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'

describe('seal readonly preview policy', () => {
  it.each(['/bootstrap', '/cases', '/assets', '/feishu/admin/configuration', '/identity-connections', '/future-read-route'])('authorizes read-only route %s', (path) => {
    expect(readonlyPreviewRead(path)).toMatchObject({ sideEffectFree: true, actorCanRead: true, targetCanRead: true, containsCredentials: false })
    expect(readonlyPreviewRead('/api' + path)).toMatchObject({ sideEffectFree: true, actorCanRead: true, targetCanRead: true, containsCredentials: false })
  })

  it.each(['/feishu/connections/any/bind', '/integrations/feishu/primary/oauth/callback', '/identity-connections/primary/authorize'])('denies OAuth rebinding route %s', (path) => {
    expect(readonlyPreviewRead(path)).toMatchObject({ sideEffectFree: false, actorCanRead: false, containsCredentials: true })
    expect(readonlyPreviewRead('/api' + path)).toMatchObject({ sideEffectFree: false, actorCanRead: false, containsCredentials: true })
  })
})
