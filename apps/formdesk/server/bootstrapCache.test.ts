import { describe, expect, it } from 'vitest'

import { createBootstrapEtag } from './bootstrapCache'

describe('createBootstrapEtag', () => {
  it('is deterministic and changes when user scope or data version changes', () => {
    const base = createBootstrapEtag({ userId: 'user-1', dataVersion: 1 })

    expect(createBootstrapEtag({ userId: 'user-1', dataVersion: 1 })).toBe(base)
    expect(createBootstrapEtag({ userId: 'user-2', dataVersion: 1 })).not.toBe(base)
    expect(createBootstrapEtag({ userId: 'user-1', dataVersion: 2 })).not.toBe(base)
  })

  it('does not expose raw user ids', () => {
    const etag = createBootstrapEtag({ userId: 'sensitive-user-id', dataVersion: 12 })

    expect(etag).toMatch(/^"bootstrap-[a-f0-9]{64}"$/)
    expect(etag).not.toContain('sensitive-user-id')
  })
})
