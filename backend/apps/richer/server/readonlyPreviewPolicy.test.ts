import { describe, expect, it } from 'vitest'
import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'

describe('richer preview private data and side-effect boundary', () => {
  it.each(["/input-drafts", "/input-drafts/private", "/input-drafts/private/attachments/private/preview", "/settings/api", "/future-unreviewed-route", "/unknown/credential"])('does not authorize %s', (path) => {
    expect(readonlyPreviewRead(path).actorCanRead).toBe(false)
    expect(readonlyPreviewRead('/api' + path).sideEffectFree).toBe(false)
  })

  it('authorizes /folio-contracts for read-only preview', () => {
    expect(readonlyPreviewRead('/folio-contracts')).toMatchObject({ actorCanRead: true, sideEffectFree: true })
    expect(readonlyPreviewRead('/api/folio-contracts')).toMatchObject({ actorCanRead: true, sideEffectFree: true })
  })
})
