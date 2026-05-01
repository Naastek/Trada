import { pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto'
import bcrypt from 'bcrypt'

const PASSWORD_ALGORITHM = 'pbkdf2_sha256'
const PASSWORD_ITERATIONS = 120_000
const PASSWORD_KEY_LENGTH = 32

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex')
  const hash = pbkdf2Sync(password, salt, PASSWORD_ITERATIONS, PASSWORD_KEY_LENGTH, 'sha256').toString('hex')

  return `${PASSWORD_ALGORITHM}$${PASSWORD_ITERATIONS}$${salt}$${hash}`
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (/^\$2[aby]\$/.test(storedHash)) {
    return bcrypt.compareSync(password, storedHash)
  }

  const [algorithm, iterationsRaw, salt, expectedHash] = storedHash.split('$')

  if (algorithm !== PASSWORD_ALGORITHM || !iterationsRaw || !salt || !expectedHash) {
    return false
  }

  const iterations = Number.parseInt(iterationsRaw, 10)

  if (!Number.isInteger(iterations) || iterations <= 0) {
    return false
  }

  const actual = pbkdf2Sync(password, salt, iterations, PASSWORD_KEY_LENGTH, 'sha256')
  const expected = Buffer.from(expectedHash, 'hex')

  return expected.length === actual.length && timingSafeEqual(actual, expected)
}
