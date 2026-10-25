import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { issueExpensesOauthState, verifyExpensesOauthState, type ExpensesOauthContext } from './feishuOauthState.js'

const secret = 'same-secret-used-by-two-apps'
const context: ExpensesOauthContext = {
  authUserId: 'auth-user', connectionId: 'primary', appId: 'cli_canonical', tenantKey: 'tenant-1',
  redirectUri: 'https://example.test/trada/expenses/api/feishu/oauth/callback', connectionRevision: 8,
}
const resolver = (expected = context) => (connectionId: string) => {
  expect(connectionId).toBe('primary')
  return { context: expected, appSecret: secret }
}

describe('Expenses OAuth state domain and credential scope', () => {
  it('accepts only the current Expenses issuer, module, app, redirect, connection revision, actor and purpose', () => {
    const state = issueExpensesOauthState(context, secret, 'verify-own-identity', true, 1_000_000)
    expect(verifyExpensesOauthState(state, resolver(), 1_000_100)).toEqual({
      connectionId: 'primary', popup: true, purpose: 'verify-own-identity',
    })
    for (const changed of [
      { ...context, appId: 'cli_other' }, { ...context, tenantKey: 'tenant-other' },
      { ...context, redirectUri: 'https://example.test/trada/seal/api/feishu/oauth/callback' },
      { ...context, connectionRevision: 9 }, { ...context, authUserId: 'other-auth-user' },
    ]) expect(() => verifyExpensesOauthState(state, resolver(changed), 1_000_100)).toThrow()
    expect(() => verifyExpensesOauthState(state, resolver(), 1_700_001)).toThrow()
  })

  it('rejects a Seal state before provider calls even with the same secret and connection ID', () => {
    const payload = Buffer.from(JSON.stringify({
      iss: 'trada/seal/feishu-oauth', module: 'seal', purpose: 'bind',
      ...context, credentialContext: 'not-expenses', popup: false, nonce: 'seal-nonce', exp: 1_500_000,
    })).toString('base64url')
    const sealSignature = createHmac('sha256', secret).update(payload).digest('base64url')
    expect(() => verifyExpensesOauthState(`${payload}.${sealSignature}`, resolver(), 1_000_100)).toThrow(/signature/)
    const expensesDomainSignature = createHmac('sha256', secret)
      .update('trada:expenses:feishu-oauth-state:v2\0').update(payload).digest('base64url')
    expect(() => verifyExpensesOauthState(`${payload}.${expensesDomainSignature}`, resolver(), 1_000_100)).toThrow(/context/)
  })
})
