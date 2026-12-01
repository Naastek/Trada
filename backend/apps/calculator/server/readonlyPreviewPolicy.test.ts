import { describe, expect, it } from 'vitest'
import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'

describe('calculator readonly preview policy', () => {
  it.each(['/bootstrap', '/future-read-route'])('authorizes read-only route %s', (path) => {
    expect(readonlyPreviewRead(path)).toMatchObject({ sideEffectFree: true, actorCanRead: true, targetCanRead: true, containsCredentials: false })
    expect(readonlyPreviewRead('/api' + path)).toMatchObject({ sideEffectFree: true, actorCanRead: true, targetCanRead: true, containsCredentials: false })
  })
})
