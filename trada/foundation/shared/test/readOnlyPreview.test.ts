// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { assertReadOnlyPreviewRequest, type ReadOnlyPreviewContext } from '../src/readOnlyPreview.ts'

const now = Date.parse('2026-10-15T10:00:00Z')
const context: ReadOnlyPreviewContext = {
  id: 'preview-fixture', readOnly: true, expiresAt: '2026-10-15T10:15:00Z',
  actor: { accountId: 'administrator', username: 'admin', displayName: '管理员', isPlatformAdmin: true },
  target: { accountId: 'target-user', username: 'target', displayName: '目标用户' },
}
const authorizedRead = { sideEffectFree: true, actorCanRead: true, targetCanRead: true, containsCredentials: false }
const input = { context, moduleKey: 'seal' as const, verifiedModuleKey: 'seal' as const, effectiveAccountId: 'target-user', method: 'GET', now }

describe('read-only user preview transport boundary', () => {
  it('allows only an explicitly classified POST query envelope, with both read scopes still required', () => {
    const read = { ...authorizedRead, queryMethod: 'POST' as const }
    expect(() => assertReadOnlyPreviewRequest({ ...input, method: 'POST', read })).not.toThrow()
    expect(() => assertReadOnlyPreviewRequest({ ...input, method: 'POST', read: { ...read, sideEffectFree: false } })).toThrow()
    expect(() => assertReadOnlyPreviewRequest({ ...input, method: 'POST', read: { ...read, actorCanRead: false } })).toThrow()
  })
  it.each(['GET', 'HEAD'])('allows %s only after both identities and the business read have been authorized', (method) => {
    expect(() => assertReadOnlyPreviewRequest({ ...input, method, read: authorizedRead })).not.toThrow()
    expect(input.context.actor.accountId).toBe('administrator')
    expect(input.context.target.accountId).toBe('target-user')
  })

  it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'CONNECT', 'get'])('blocks %s even if a caller marks the endpoint readable', (method) => {
    expect(() => assertReadOnlyPreviewRequest({ ...input, method, read: authorizedRead })).toThrow(expect.objectContaining({ status: 403, code: 'write_forbidden' }))
  })

  it.each(['GET', 'HEAD'])('denies unclassified %s endpoints, including future routes', (method) => {
    expect(() => assertReadOnlyPreviewRequest({ ...input, method })).toThrow(expect.objectContaining({ code: 'read_not_authorized' }))
  })

  it.each([
    { sideEffectFree: false },
    { actorCanRead: false },
    { targetCanRead: false },
    { containsCredentials: true },
  ])('does not let target impersonation bypass an independent boundary: %j', (boundary) => {
    expect(() => assertReadOnlyPreviewRequest({ ...input, read: { ...authorizedRead, ...boundary } })).toThrow(expect.objectContaining({ code: 'read_not_authorized' }))
  })

  it('rejects a target or module different from the verified response', () => {
    expect(() => assertReadOnlyPreviewRequest({ ...input, effectiveAccountId: 'another-user', read: authorizedRead })).toThrow(expect.objectContaining({ code: 'invalid_context' }))
    expect(() => assertReadOnlyPreviewRequest({ ...input, verifiedModuleKey: 'expenses', read: authorizedRead })).toThrow(expect.objectContaining({ code: 'invalid_context' }))
  })

  it('requires an explicit administrator assertion and read-only mode, including for legacy contexts', () => {
    for (const changed of [
      { ...context, readOnly: false },
      { ...context, readOnly: undefined },
      { ...context, actor: { ...context.actor, isPlatformAdmin: false } },
      { ...context, actor: { ...context.actor, isPlatformAdmin: undefined } },
      { ...context, id: '' },
      { ...context, target: { ...context.target, accountId: 'administrator' } },
    ]) {
      expect(() => assertReadOnlyPreviewRequest({ ...input, context: changed as ReadOnlyPreviewContext, read: authorizedRead })).toThrow(expect.objectContaining({ code: 'invalid_context' }))
    }
  })

  it.each(['2026-10-15T10:00:00Z', '2026-10-15T09:59:59Z', 'invalid'])('fails closed at expiry %s', (expiresAt) => {
    expect(() => assertReadOnlyPreviewRequest({ ...input, context: { ...context, expiresAt }, read: authorizedRead })).toThrow(expect.objectContaining({ code: 'expired' }))
  })
})
