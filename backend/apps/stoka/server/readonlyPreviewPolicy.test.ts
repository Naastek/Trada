import { describe, expect, it } from 'vitest'
import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'

describe('stoka readonly preview policy', () => {
  it.each(['/me', '/data-events', '/operation-logs', '/backups', '/plan-amplifications/publication', '/feishu-inventory/settings', '/future-read-route'])('authorizes read-only route %s', (path) => {
    expect(readonlyPreviewRead(path)).toMatchObject({ sideEffectFree: true, actorCanRead: true, targetCanRead: true, containsCredentials: false })
    expect(readonlyPreviewRead('/api' + path)).toMatchObject({ sideEffectFree: true, actorCanRead: true, targetCanRead: true, containsCredentials: false })
  })

  it('authorizes supply-demand-table POST query envelope', () => {
    expect(readonlyPreviewRead('/inspection/supply-demand-table/query')).toMatchObject({ sideEffectFree: true, actorCanRead: true, targetCanRead: true, containsCredentials: false, queryMethod: 'POST' })
    expect(readonlyPreviewRead('/api/inspection/supply-demand-table/query')).toMatchObject({ sideEffectFree: true, actorCanRead: true, targetCanRead: true, containsCredentials: false, queryMethod: 'POST' })
  })

  it('denies session switch-token route', () => {
    expect(readonlyPreviewRead('/auth/switch-token')).toMatchObject({ sideEffectFree: false, actorCanRead: false, containsCredentials: true })
    expect(readonlyPreviewRead('/api/auth/switch-token')).toMatchObject({ sideEffectFree: false, actorCanRead: false, containsCredentials: true })
  })
})
