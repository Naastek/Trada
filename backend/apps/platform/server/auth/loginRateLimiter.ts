// Brute-force throttles for the PassAuth login endpoint. Production uses the
// repository-backed implementation so counters survive restarts and are shared
// across processes. The in-memory implementation remains available for focused
// unit tests and callers without a repository.

import type { PlatformRepository } from '../db/repository.js'

export const LOGIN_MAX_ATTEMPTS = 10
export const LOGIN_ATTEMPT_WINDOW_MS = 5 * 60 * 1000
export const LOGIN_LOCK_MS = 15 * 60 * 1000

interface AttemptRecord {
  count: number
  windowStartedAt: number
  lockedUntil: number | null
}

export interface LoginRateLimiter {
  check(key: string): { allowed: true } | { allowed: false; retryAfterSeconds: number }
  recordFailure(key: string): void
  reset(key: string): void
}

export function createRepositoryLoginRateLimiter(
  repository: PlatformRepository,
  scope: 'account' | 'ip' | 'ip-account',
): LoginRateLimiter {
  return {
    check(key) {
      return repository.checkLoginThrottle(scope, key)
    },
    recordFailure(key) {
      repository.recordLoginThrottleFailure(scope, key)
    },
    reset(key) {
      repository.resetLoginThrottle(scope, key)
    },
  }
}

export function createLoginRateLimiter(now: () => number = () => Date.now()): LoginRateLimiter {
  const attempts = new Map<string, AttemptRecord>()

  function prune(currentTime: number) {
    for (const [key, record] of attempts) {
      const expiresAt = record.lockedUntil ?? record.windowStartedAt + LOGIN_ATTEMPT_WINDOW_MS
      if (expiresAt <= currentTime) {
        attempts.delete(key)
      }
    }
  }

  return {
    check(key) {
      const currentTime = now()
      prune(currentTime)
      const record = attempts.get(key)

      if (record?.lockedUntil && record.lockedUntil > currentTime) {
        return { allowed: false, retryAfterSeconds: Math.ceil((record.lockedUntil - currentTime) / 1000) }
      }

      return { allowed: true }
    },

    recordFailure(key) {
      const currentTime = now()
      const record = attempts.get(key)

      if (!record || currentTime - record.windowStartedAt > LOGIN_ATTEMPT_WINDOW_MS) {
        attempts.set(key, { count: 1, windowStartedAt: currentTime, lockedUntil: null })
        return
      }

      record.count += 1

      if (record.count >= LOGIN_MAX_ATTEMPTS) {
        record.lockedUntil = currentTime + LOGIN_LOCK_MS
      }
    },

    reset(key) {
      attempts.delete(key)
    },
  }
}
