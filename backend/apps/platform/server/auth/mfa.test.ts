import { describe, expect, it } from 'vitest'

import {
  decryptMfaSecret,
  encryptMfaSecret,
  hashRecoveryCode,
  totpCode,
  verifyTotpCode,
} from './mfa'

const RFC_6238_SHA1_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
const masterSecret = 'platform-session-secret-32-bytes-minimum'

describe('PassAuth TOTP primitives', () => {
  it('matches the RFC 6238 SHA-1 vector and rejects replayed counters', () => {
    expect(totpCode(RFC_6238_SHA1_SECRET, 59_000)).toBe('287082')
    const counter = verifyTotpCode(RFC_6238_SHA1_SECRET, '287082', 59_000)
    expect(counter).toBe(1)
    expect(verifyTotpCode(RFC_6238_SHA1_SECRET, '287082', 59_000, counter ?? -1)).toBeNull()
  })

  it('encrypts the TOTP secret with authenticated randomized ciphertext', () => {
    const first = encryptMfaSecret(RFC_6238_SHA1_SECRET, masterSecret)
    const second = encryptMfaSecret(RFC_6238_SHA1_SECRET, masterSecret)

    expect(first).not.toBe(second)
    expect(decryptMfaSecret(first, masterSecret)).toBe(RFC_6238_SHA1_SECRET)
    expect(() => decryptMfaSecret(`${first}tampered`, masterSecret)).toThrow()
  })

  it('hashes normalized recovery codes with the server secret', () => {
    expect(hashRecoveryCode('ABCD-EFGH-IJKL', masterSecret)).toBe(
      hashRecoveryCode('abcdefghijkl', masterSecret),
    )
    expect(hashRecoveryCode('ABCD-EFGH-IJKL', masterSecret)).not.toContain('ABCD')
  })
})
