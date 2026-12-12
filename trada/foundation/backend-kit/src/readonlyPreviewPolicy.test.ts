import { describe, expect, it } from 'vitest'
import {
  allowAllReadonlyPreviewReads,
  createReadonlyPreviewPolicy,
  isReadonlyPreviewBlockedMethod,
  normalizeReadonlyPreviewPath,
} from './readonlyPreviewPolicy.js'

describe('readonlyPreviewPolicy', () => {
  it('strips leading /api prefix without altering nested segments', () => {
    expect(normalizeReadonlyPreviewPath('/api/auth/switch-token')).toBe('/auth/switch-token')
    expect(normalizeReadonlyPreviewPath('/auth/switch-token')).toBe('/auth/switch-token')
    expect(normalizeReadonlyPreviewPath('/api')).toBe('')
    expect(normalizeReadonlyPreviewPath('/api-docs/list')).toBe('/api-docs/list')
  })

  it('blocks non-read HTTP methods unless explicitly allowed as POST query', () => {
    expect(isReadonlyPreviewBlockedMethod('GET')).toBe(false)
    expect(isReadonlyPreviewBlockedMethod('HEAD')).toBe(false)
    expect(isReadonlyPreviewBlockedMethod('get')).toBe(false)
    expect(isReadonlyPreviewBlockedMethod('POST')).toBe(true)
    expect(isReadonlyPreviewBlockedMethod('PUT')).toBe(true)
    expect(isReadonlyPreviewBlockedMethod('PATCH')).toBe(true)
    expect(isReadonlyPreviewBlockedMethod('DELETE')).toBe(true)
    expect(isReadonlyPreviewBlockedMethod(undefined)).toBe(true)
    expect(isReadonlyPreviewBlockedMethod('POST', { allowedQueryMethod: 'POST' })).toBe(false)
    expect(isReadonlyPreviewBlockedMethod('DELETE', { allowedQueryMethod: 'POST' })).toBe(true)
  })

  it('default-allows read-only paths when no denylist is configured', () => {
    expect(allowAllReadonlyPreviewReads('/bootstrap')).toEqual({
      sideEffectFree: true,
      actorCanRead: true,
      targetCanRead: true,
      containsCredentials: false,
    })
    expect(allowAllReadonlyPreviewReads('/api/bootstrap')).toEqual({
      sideEffectFree: true,
      actorCanRead: true,
      targetCanRead: true,
      containsCredentials: false,
    })
  })

  it('denies blocked credential/OAuth paths and honors POST query exceptions', () => {
    const policy = createReadonlyPreviewPolicy({
      blockedReadPaths: [/^\/auth\/switch-token$/, '/feishu/oauth/callback'],
      postQueryPaths: ['/inspection/supply-demand-table/query'],
    })

    expect(policy('/api/auth/switch-token')).toEqual({
      sideEffectFree: false,
      actorCanRead: false,
      targetCanRead: true,
      containsCredentials: true,
    })
    expect(policy('/feishu/oauth/callback')).toEqual({
      sideEffectFree: false,
      actorCanRead: false,
      targetCanRead: true,
      containsCredentials: true,
    })
    expect(policy('/api/inspection/supply-demand-table/query')).toEqual({
      sideEffectFree: true,
      actorCanRead: true,
      targetCanRead: true,
      containsCredentials: false,
      queryMethod: 'POST',
    })
    expect(policy('/api/orders')).toEqual({
      sideEffectFree: true,
      actorCanRead: true,
      targetCanRead: true,
      containsCredentials: false,
    })
  })

  it('never attaches queryMethod when a path is also blocked', () => {
    const policy = createReadonlyPreviewPolicy({
      blockedReadPaths: ['/sensitive/query'],
      postQueryPaths: ['/sensitive/query'],
    })
    expect(policy('/api/sensitive/query')).toEqual({
      sideEffectFree: false,
      actorCanRead: false,
      targetCanRead: true,
      containsCredentials: true,
    })
  })
})
