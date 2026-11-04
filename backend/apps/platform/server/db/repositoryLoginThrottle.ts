import type { DatabaseSync } from 'node:sqlite'
import { LOGIN_ATTEMPT_WINDOW_MS, LOGIN_LOCK_MS, LOGIN_MAX_ATTEMPTS } from '../auth/loginRateLimiter.js'
import type { PlatformRepository } from './repositoryModels.js'
import { hashThrottleKey } from './repositoryMapping.js'

export function createRepositoryLoginThrottle(db: DatabaseSync, runImmediateTransaction: <T>(work: () => T) => T): Pick<PlatformRepository, 'checkLoginThrottle' | 'recordLoginThrottleFailure' | 'resetLoginThrottle'> {
  return {
    checkLoginThrottle(scope, key) {
      const currentTime = Date.now()
      const row = db.prepare(
        `select locked_until
         from login_throttle_buckets
         where scope = ? and key_hash = ?`,
      ).get(scope, hashThrottleKey(key)) as { locked_until: string | null } | undefined

      const lockedUntil = row?.locked_until ? Date.parse(row.locked_until) : 0
      if (Number.isFinite(lockedUntil) && lockedUntil > currentTime) {
        return { allowed: false, retryAfterSeconds: Math.ceil((lockedUntil - currentTime) / 1000) }
      }
      return { allowed: true }
    },

    recordLoginThrottleFailure(scope, key) {
      runImmediateTransaction(() => {
        const currentTime = Date.now()
        const currentIso = new Date(currentTime).toISOString()
        const expiredBefore = new Date(currentTime - LOGIN_LOCK_MS).toISOString()
        db.prepare('delete from login_throttle_buckets where updated_at <= ?').run(expiredBefore)
        const keyHash = hashThrottleKey(key)
        const row = db.prepare(
          `select failure_count, window_started_at, locked_until
           from login_throttle_buckets
           where scope = ? and key_hash = ?`,
        ).get(scope, keyHash) as {
          failure_count: number
          window_started_at: string
          locked_until: string | null
        } | undefined
        const windowStartedAt = row ? Date.parse(row.window_started_at) : Number.NaN
        const lockedUntil = row?.locked_until ? Date.parse(row.locked_until) : 0

        if (
          !row ||
          !Number.isFinite(windowStartedAt) ||
          currentTime - windowStartedAt >= LOGIN_ATTEMPT_WINDOW_MS ||
          (Number.isFinite(lockedUntil) && lockedUntil > 0 && lockedUntil <= currentTime)
        ) {
          db.prepare(
            `insert into login_throttle_buckets (
               scope, key_hash, failure_count, window_started_at, locked_until, updated_at
             ) values (?, ?, 1, ?, null, ?)
             on conflict(scope, key_hash) do update set
               failure_count = 1,
               window_started_at = excluded.window_started_at,
               locked_until = null,
               updated_at = excluded.updated_at`,
          ).run(scope, keyHash, currentIso, currentIso)
          return
        }

        const failureCount = row.failure_count + 1
        const nextLockedUntil = failureCount >= LOGIN_MAX_ATTEMPTS
          ? new Date(currentTime + LOGIN_LOCK_MS).toISOString()
          : row.locked_until
        db.prepare(
          `update login_throttle_buckets
           set failure_count = ?, locked_until = ?, updated_at = ?
           where scope = ? and key_hash = ?`,
        ).run(failureCount, nextLockedUntil, currentIso, scope, keyHash)
      })
    },

    resetLoginThrottle(scope, key) {
      db.prepare('delete from login_throttle_buckets where scope = ? and key_hash = ?')
        .run(scope, hashThrottleKey(key))
    },

  }
}
