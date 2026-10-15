import { describe, expect, it } from 'vitest'
import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'

describe('expenses preview private data and side-effect boundary', () => {
  it.each(["/batches", "/batches/private", "/batches/private/export.pdf", "/feishu/status", "/feishu/setup-status", "/feishu/receipt-account", "/feishu/inbox", "/future-unreviewed-route", "/unknown/credential"])('does not authorize %s', (path) => {
    expect(readonlyPreviewRead(path).actorCanRead).toBe(false)
    expect(readonlyPreviewRead('/api' + path).sideEffectFree).toBe(false)
  })
})
