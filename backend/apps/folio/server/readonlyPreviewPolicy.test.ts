import { describe, expect, it } from 'vitest'
import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'

describe('folio preview private data and side-effect boundary', () => {
  it.each(["/attachments/private", "/tasks", "/tasks/counts", "/projection", "/sync/change-events", "/future-unreviewed-route", "/unknown/credential"])('does not authorize %s', (path) => {
    expect(readonlyPreviewRead(path).actorCanRead).toBe(false)
    expect(readonlyPreviewRead('/api' + path).sideEffectFree).toBe(false)
  })
})
