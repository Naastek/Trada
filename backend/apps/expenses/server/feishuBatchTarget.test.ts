import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import type { ExpensesActor } from './auth.js'
import { parseExpensesOauthState } from './feishuBatchTarget.js'
import { HttpError } from './httpError.js'

const actor: ExpensesActor = {
  authUserId: 'account-1',
  username: 'account-1',
  displayName: '测试用户',
  isPlatformAdmin: false,
}
const secret = 'test-only-oauth-secret'
const appSecretFor = (connectionId: string) => {
  expect(connectionId).toBe('primary')
  return secret
}

function signedState(value: unknown) {
  const payload = Buffer.from(JSON.stringify(value)).toString('base64url')
  const signature = createHmac('sha256', secret).update(payload).digest('base64url')
  return `${payload}.${signature}`
}

describe('parseExpensesOauthState', () => {
  it.each([null, 'invalid', 42, true, [], [{ connectionId: 'primary' }]])(
    'rejects a signed non-object payload %j as invalid state',
    (value) => {
      expect(() => parseExpensesOauthState(signedState(value), actor, appSecretFor))
        .toThrowError(new HttpError(401, '飞书绑定状态无效'))
    },
  )

  it('accepts a signed state for the current actor', () => {
    const state = signedState({ authUserId: actor.authUserId, connectionId: 'primary', popup: true, exp: Date.now() + 60_000 })
    expect(parseExpensesOauthState(state, actor, appSecretFor)).toEqual({ connectionId: 'primary', popup: true })
  })

  it('rejects an incorrect signature', () => {
    const state = signedState({ authUserId: actor.authUserId, connectionId: 'primary', exp: Date.now() + 60_000 })
    expect(() => parseExpensesOauthState(`${state.slice(0, state.lastIndexOf('.'))}.invalid`, actor, appSecretFor))
      .toThrowError(new HttpError(401, '飞书绑定状态校验失败'))
  })

  it('rejects expired state', () => {
    const state = signedState({ authUserId: actor.authUserId, connectionId: 'primary', exp: Date.now() - 1 })
    expect(() => parseExpensesOauthState(state, actor, appSecretFor))
      .toThrowError(new HttpError(401, '飞书绑定已过期或与当前用户不匹配'))
  })

  it('rejects state issued for another actor', () => {
    const state = signedState({ authUserId: 'account-2', connectionId: 'primary', exp: Date.now() + 60_000 })
    expect(() => parseExpensesOauthState(state, actor, appSecretFor))
      .toThrowError(new HttpError(401, '飞书绑定已过期或与当前用户不匹配'))
  })
})
