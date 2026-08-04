import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const TOTP_STEP_SECONDS = 30
const TOTP_DIGITS = 6
const MFA_KEY_CONTEXT = 'trada-passauth-mfa-v1'

function base32Encode(value: Uint8Array): string {
  let bits = 0
  let bitCount = 0
  let result = ''

  for (const byte of value) {
    bits = (bits << 8) | byte
    bitCount += 8
    while (bitCount >= 5) {
      result += BASE32_ALPHABET[(bits >>> (bitCount - 5)) & 31]
      bitCount -= 5
    }
  }

  if (bitCount > 0) {
    result += BASE32_ALPHABET[(bits << (5 - bitCount)) & 31]
  }
  return result
}

function base32Decode(value: string): Buffer {
  const normalized = value.toUpperCase().replaceAll('=', '').replaceAll(/\s+/g, '')
  let bits = 0
  let bitCount = 0
  const bytes: number[] = []

  for (const character of normalized) {
    const index = BASE32_ALPHABET.indexOf(character)
    if (index < 0) throw new Error('Invalid base32 value')
    bits = (bits << 5) | index
    bitCount += 5
    if (bitCount >= 8) {
      bytes.push((bits >>> (bitCount - 8)) & 255)
      bitCount -= 8
    }
  }
  return Buffer.from(bytes)
}

function derivedKey(masterSecret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', masterSecret, 'trada-passauth', MFA_KEY_CONTEXT, 32))
}

function normalizeRecoveryCode(code: string): string {
  return code.replaceAll(/[^a-z0-9]/gi, '').toUpperCase()
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20))
}

export function totpCode(secret: string, atMs = Date.now(), counterOverride?: number): string {
  const counter = counterOverride ?? Math.floor(atMs / 1000 / TOTP_STEP_SECONDS)
  const counterBuffer = Buffer.alloc(8)
  counterBuffer.writeBigUInt64BE(BigInt(counter))
  const digest = createHmac('sha1', base32Decode(secret)).update(counterBuffer).digest()
  const offset = digest[digest.length - 1] & 15
  const binary = ((digest[offset] & 127) << 24) |
    ((digest[offset + 1] & 255) << 16) |
    ((digest[offset + 2] & 255) << 8) |
    (digest[offset + 3] & 255)
  return String(binary % (10 ** TOTP_DIGITS)).padStart(TOTP_DIGITS, '0')
}

export function verifyTotpCode(
  secret: string,
  submittedCode: string,
  atMs = Date.now(),
  minimumCounter = -1,
): number | null {
  const normalizedCode = submittedCode.replaceAll(/\s+/g, '')
  if (!/^\d{6}$/.test(normalizedCode)) return null
  const submitted = Buffer.from(normalizedCode)
  const currentCounter = Math.floor(atMs / 1000 / TOTP_STEP_SECONDS)

  for (const counter of [currentCounter - 1, currentCounter, currentCounter + 1]) {
    if (counter <= minimumCounter || counter < 0) continue
    const expected = Buffer.from(totpCode(secret, atMs, counter))
    if (submitted.length === expected.length && timingSafeEqual(submitted, expected)) return counter
  }
  return null
}

export function encryptMfaSecret(secret: string, masterSecret: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', derivedKey(masterSecret), iv)
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`
}

export function decryptMfaSecret(value: string, masterSecret: string): string {
  const [version, ivValue, tagValue, ciphertextValue] = value.split('.')
  if (version !== 'v1' || !ivValue || !tagValue || !ciphertextValue) {
    throw new Error('Invalid encrypted MFA secret')
  }
  const decipher = createDecipheriv('aes-256-gcm', derivedKey(masterSecret), Buffer.from(ivValue, 'base64url'))
  decipher.setAuthTag(Buffer.from(tagValue, 'base64url'))
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextValue, 'base64url')),
    decipher.final(),
  ]).toString('utf8')
}

export function generateRecoveryCodes(count = 8): string[] {
  return Array.from({ length: count }, () => {
    const code = base32Encode(randomBytes(8))
    return `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`
  })
}

export function hashRecoveryCode(code: string, masterSecret: string): string {
  return createHmac('sha256', derivedKey(masterSecret))
    .update(`recovery:${normalizeRecoveryCode(code)}`)
    .digest('hex')
}

export function buildTotpUri(username: string, secret: string): string {
  const issuer = 'Trada PassAuth'
  const label = `${issuer}:${username}`
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  })
  return `otpauth://totp/${encodeURIComponent(label)}?${params.toString()}`
}
