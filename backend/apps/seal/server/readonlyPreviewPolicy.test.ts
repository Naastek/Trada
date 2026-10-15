import { describe, expect, it } from 'vitest'
import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'

describe('seal preview private data and side-effect boundary', () => {
  it.each(["/feishu/connections/any/bind", "/integrations/feishu/primary/oauth/callback", "/feishu/admin/configuration", "/feishu/admin/connections/primary/approval-options", "/future-unreviewed-route", "/unknown/credential"])('does not authorize %s', (path) => {
    expect(readonlyPreviewRead(path).actorCanRead).toBe(false)
    expect(readonlyPreviewRead('/api' + path).sideEffectFree).toBe(false)
  })
})
