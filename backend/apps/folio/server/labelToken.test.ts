import { describe, expect, it } from 'vitest'
import { loadLabelToken } from './labelToken.js'

describe('Label service token', () => {
  it('keeps the Label route disabled when no token is configured', () => {
    expect(loadLabelToken({ NODE_ENV: 'staging' })).toBeUndefined()
  })
  it('rejects weak or placeholder credentials in staging', () => {
    expect(() => loadLabelToken({ NODE_ENV: 'staging', FOLIO_LABEL_TOKEN: 'example-label-token' })).toThrow()
    expect(() => loadLabelToken({ NODE_ENV: 'staging', FOLIO_LABEL_TOKEN: 'short' })).toThrow()
  })
  it('accepts a strong independent token in staging', () => {
    const token = '6be3126797a18e1c92e0a633bc1a77f25e77b976'
    expect(loadLabelToken({ NODE_ENV: 'staging', FOLIO_LABEL_TOKEN: token })).toBe(token)
  })
  it('rejects reuse of the generic internal-service credential', () => {
    const token = '6be3126797a18e1c92e0a633bc1a77f25e77b976'
    expect(() => loadLabelToken({ NODE_ENV: 'development', FOLIO_LABEL_TOKEN: token, TRADA_INTERNAL_TOKEN: token })).toThrow(/independent/)
  })
})
