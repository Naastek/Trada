// In-memory brute-force throttle for the PassAuth login endpoint. PassAuth is
// the single internet-facing authentication surface for the whole platform, so
// repeated failed attempts against a username/IP pair must be slowed down and
// eventually locked for a short cooldown. The limiter is intentionally
// dependency-free and per-process: one instance is created per app so tests stay
// isolated and a single production process keeps one shared counter.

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
