import { describe, expect, it } from 'vitest'

import { isExplicitUnsupportedAdvisoryLockError } from './advisoryLocks.js'

describe('isExplicitUnsupportedAdvisoryLockError', () => {
  it('accepts PostgreSQL undefined-function errors by SQLSTATE', () => {
    expect(isExplicitUnsupportedAdvisoryLockError(Object.assign(new Error('undefined function'), {
      code: '42883',
    }))).toBe(true)
  })

  it.each([
    'function pg_advisory_xact_lock(integer,integer) does not exist',
    'function pg_try_advisory_xact_lock(integer,integer) does not exist',
    'function hashtext(text) does not exist',
  ])('accepts explicit pg-mem unsupported-function evidence for %s', (adapterError) => {
    expect(isExplicitUnsupportedAdvisoryLockError(Object.assign(new Error('pg-mem query failed'), {
      data: {
        error: adapterError,
        hint: 'pg-mem implements very few native functions.',
      },
    }))).toBe(true)
  })

  it.each([
    Object.assign(new Error('permission denied for function pg_advisory_xact_lock'), { code: '42501' }),
    Object.assign(new Error('connection terminated while executing pg_advisory_xact_lock'), { code: '57P01' }),
    new Error('function pg_advisory_xact_lock(integer,integer) does not exist'),
    Object.assign(new Error('adapter error'), {
      data: { error: 'function pg_advisory_xact_lock(integer,integer) does not exist' },
    }),
    Object.assign(new Error('adapter error'), {
      data: {
        error: 'function unrelated(text) does not exist',
        hint: 'pg-mem implements very few native functions.',
      },
    }),
  ])('fails closed for ambiguous or operational errors', (error) => {
    expect(isExplicitUnsupportedAdvisoryLockError(error)).toBe(false)
  })
})
