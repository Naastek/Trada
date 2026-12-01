import { describe, expect, it } from 'vitest'
import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'

describe('expenses readonly preview policy', () => {
  it.each(['/batches', '/batches/sample', '/batches/sample/export.pdf', '/feishu/status', '/feishu/setup-status', '/feishu/receipt-account', '/feishu/inbox', '/rules/state', '/future-read-route'])('authorizes read-only route %s', (path) => {
    expect(readonlyPreviewRead(path)).toMatchObject({ sideEffectFree: true, actorCanRead: true, targetCanRead: true, containsCredentials: false })
    expect(readonlyPreviewRead('/api' + path)).toMatchObject({ sideEffectFree: true, actorCanRead: true, targetCanRead: true, containsCredentials: false })
  })

  it.each(['/feishu/oauth/authorize', '/feishu/oauth/callback'])('denies OAuth rebinding route %s', (path) => {
    expect(readonlyPreviewRead(path)).toMatchObject({ sideEffectFree: false, actorCanRead: false, containsCredentials: true })
    expect(readonlyPreviewRead('/api' + path)).toMatchObject({ sideEffectFree: false, actorCanRead: false, containsCredentials: true })
  })
})
