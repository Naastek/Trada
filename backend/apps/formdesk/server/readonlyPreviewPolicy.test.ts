import { describe, expect, it } from 'vitest'
import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'

describe('formdesk readonly preview policy', () => {
  it.each(['/me', '/bootstrap', '/folio-catalog', '/pacta-sync/status', '/customer-assignments', '/future-read-route'])('authorizes read-only route %s', (path) => {
    expect(readonlyPreviewRead(path)).toMatchObject({ sideEffectFree: true, actorCanRead: true, targetCanRead: true, containsCredentials: false })
    expect(readonlyPreviewRead('/api' + path)).toMatchObject({ sideEffectFree: true, actorCanRead: true, targetCanRead: true, containsCredentials: false })
  })

  it('denies session switch-token route', () => {
    expect(readonlyPreviewRead('/auth/switch-token')).toMatchObject({ sideEffectFree: false, actorCanRead: false, containsCredentials: true })
    expect(readonlyPreviewRead('/api/auth/switch-token')).toMatchObject({ sideEffectFree: false, actorCanRead: false, containsCredentials: true })
  })
})
