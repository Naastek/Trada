import { describe, expect, it } from 'vitest'
import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'

describe('stoka preview private data and side-effect boundary', () => {
  it.each(["/auth/switch-token", "/data-events", "/operation-logs", "/backups", "/plan-amplifications/publication", "/feishu-bitable/status", "/feishu-inventory/settings", "/future-unreviewed-route", "/unknown/credential"])('does not authorize %s', (path) => {
    expect(readonlyPreviewRead(path).actorCanRead).toBe(false)
    expect(readonlyPreviewRead('/api' + path).sideEffectFree).toBe(false)
  })
})
