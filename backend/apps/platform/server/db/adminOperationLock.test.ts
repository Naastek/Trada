import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createPlatformAdminOperationLock,
  PlatformAdminOperationLockReleaseError,
  PlatformAdminOperationLockTimeoutError,
  PlatformAdminOperationLockUnavailableError,
} from './adminOperationLock.js'
import { createRepository } from './repository.js'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

describe('platform admin operation lock', () => {
  let tempDir = ''

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'platform-admin-operation-lock-'))
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(tempDir, { recursive: true, force: true })
  })

  it('serializes independent SQLite connections without blocking the event loop', async () => {
    const sqlitePath = join(tempDir, 'platform.sqlite')
    const firstLock = createPlatformAdminOperationLock({ sqlitePath })
    const secondLock = createPlatformAdminOperationLock({ sqlitePath })
    const firstStarted = deferred()
    const releaseFirst = deferred()
    const order: string[] = []

    try {
      const first = firstLock.runExclusive(async () => {
        order.push('first:start')
        firstStarted.resolve()
        await releaseFirst.promise
        order.push('first:end')
      })
      await firstStarted.promise

      let secondSettled = false
      const second = secondLock.runExclusive(async () => {
        order.push('second')
      }).then(() => {
        secondSettled = true
      })

      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(secondSettled).toBe(false)
      releaseFirst.resolve()
      await Promise.all([first, second])
      expect(order).toEqual(['first:start', 'first:end', 'second'])
    } finally {
      releaseFirst.resolve()
      firstLock.close()
      secondLock.close()
    }
  })

  it('serializes concurrent operations that share one lock connection without tombstoning it', async () => {
    const lock = createPlatformAdminOperationLock({ sqlitePath: join(tempDir, 'platform.sqlite') })
    const firstStarted = deferred()
    const releaseFirst = deferred()
    let secondEntered = false
    let secondFailure: unknown

    try {
      const first = lock.runExclusive(async () => {
        firstStarted.resolve()
        await releaseFirst.promise
      })
      await firstStarted.promise
      const second = lock.runExclusive(async () => {
        secondEntered = true
      }).catch((error: unknown) => {
        secondFailure = error
      })

      await new Promise((resolve) => setTimeout(resolve, 25))
      expect(secondEntered).toBe(false)
      expect(secondFailure).toBeUndefined()
      releaseFirst.resolve()
      await Promise.all([first, second])
      expect(secondEntered).toBe(true)
      expect(secondFailure).toBeUndefined()
      await expect(lock.runExclusive(async () => 'still-available')).resolves.toBe('still-available')
    } finally {
      releaseFirst.resolve()
      try {
        lock.close()
      } catch {
        // A failing implementation can poison the connection before the RED assertion completes.
      }
    }
  })

  it('bounds local FIFO wait time and safely skips a timed-out entry', async () => {
    const lock = createPlatformAdminOperationLock({
      sqlitePath: join(tempDir, 'platform.sqlite'),
      acquisitionTimeoutMs: 25,
      retryIntervalMs: 2,
    })
    const firstStarted = deferred()
    const releaseFirst = deferred()
    let timedOutOperationEntered = false
    let first: Promise<void> | undefined

    try {
      first = lock.runExclusive(async () => {
        firstStarted.resolve()
        await releaseFirst.promise
      })
      await firstStarted.promise

      const timeoutOutcome = await Promise.race([
        lock.runExclusive(async () => {
          timedOutOperationEntered = true
        }).then(
          () => 'unexpected-success' as const,
          (error: unknown) => error,
        ),
        new Promise<'not-settled'>((resolve) => setTimeout(() => resolve('not-settled'), 75)),
      ])
      expect(timeoutOutcome).toBeInstanceOf(PlatformAdminOperationLockTimeoutError)
      expect(timedOutOperationEntered).toBe(false)

      releaseFirst.resolve()
      await first
      await expect(lock.runExclusive(async () => 'recovered')).resolves.toBe('recovered')
    } finally {
      releaseFirst.resolve()
      await first?.catch(() => undefined)
      lock.close()
    }
  })

  it('releases the lock after an operation failure so the next operation can continue', async () => {
    const lock = createPlatformAdminOperationLock({ sqlitePath: join(tempDir, 'platform.sqlite') })
    const operationFailure = new Error('expected-operation-failure')

    try {
      await expect(lock.runExclusive(async () => {
        throw operationFailure
      })).rejects.toBe(operationFailure)
      await expect(lock.runExclusive(async () => 'recovered')).resolves.toBe('recovered')
    } finally {
      lock.close()
    }
  })

  it('returns a stable retryable timeout when the global lock cannot be acquired', async () => {
    const sqlitePath = join(tempDir, 'platform.sqlite')
    const firstLock = createPlatformAdminOperationLock({ sqlitePath })
    const secondLock = createPlatformAdminOperationLock({
      sqlitePath,
      acquisitionTimeoutMs: 25,
      retryIntervalMs: 2,
    })
    const firstStarted = deferred()
    const releaseFirst = deferred()

    try {
      const first = firstLock.runExclusive(async () => {
        firstStarted.resolve()
        await releaseFirst.promise
      })
      await firstStarted.promise

      await expect(secondLock.runExclusive(async () => undefined)).rejects.toMatchObject({
        code: 'PASSAUTH_ADMIN_OPERATION_LOCK_TIMEOUT',
        retryable: true,
      })
      await expect(secondLock.runExclusive(async () => undefined)).rejects.toBeInstanceOf(
        PlatformAdminOperationLockTimeoutError,
      )

      releaseFirst.resolve()
      await first
      await expect(secondLock.runExclusive(async () => 'recovered')).resolves.toBe('recovered')
    } finally {
      releaseFirst.resolve()
      firstLock.close()
      secondLock.close()
    }
  })

  it('serializes :memory: repositories with a process-local lock', async () => {
    const firstLock = createPlatformAdminOperationLock({ sqlitePath: ':memory:' })
    const secondLock = createPlatformAdminOperationLock({ sqlitePath: ':memory:' })
    const firstStarted = deferred()
    const releaseFirst = deferred()
    let secondEntered = false

    try {
      const first = firstLock.runExclusive(async () => {
        firstStarted.resolve()
        await releaseFirst.promise
      })
      await firstStarted.promise
      const second = secondLock.runExclusive(async () => {
        secondEntered = true
      })

      await new Promise((resolve) => setTimeout(resolve, 25))
      expect(secondEntered).toBe(false)
      releaseFirst.resolve()
      await Promise.all([first, second])
      expect(secondEntered).toBe(true)
    } finally {
      releaseFirst.resolve()
      firstLock.close()
      secondLock.close()
    }
  })

  it('reports committed non-retryable semantics and sanitized evidence when release and close fail', async () => {
    const releaseFailure = new Error('credential=release-secret')
    const closeFailure = new Error('credential=close-secret')
    let closeAttempts = 0
    const database = {
      exec(sql: string) {
        if (sql === 'commit') throw releaseFailure
      },
      close() {
        closeAttempts += 1
        if (closeAttempts === 1) throw closeFailure
      },
    }
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const lock = createPlatformAdminOperationLock({
      sqlitePath: join(tempDir, 'platform.sqlite'),
      openDatabase: () => database,
    })

    const failure = await lock.runExclusive(async () => 'business-result').catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(PlatformAdminOperationLockReleaseError)
    expect(failure).toMatchObject({
      code: 'PASSAUTH_ADMIN_OPERATION_LOCK_RELEASE_FAILED',
      committed: true,
      retryable: false,
      closeFailure,
    })
    expect(JSON.stringify(failure)).not.toContain('release-secret')
    expect(JSON.stringify(failure)).not.toContain('close-secret')
    expect(JSON.parse(String(consoleError.mock.calls[0]?.[0]))).toEqual({
      event: 'passauth.admin_operation_lock_release_failed',
      category: 'operation_lock_release_failed',
      code: 'PASSAUTH_ADMIN_OPERATION_LOCK_RELEASE_FAILED',
      stage: 'commit',
      committed: true,
      retryable: false,
      closeFailed: true,
    })
    expect(String(consoleError.mock.calls[0]?.[0])).not.toContain('secret')
    await expect(lock.runExclusive(async () => undefined)).rejects.toBeInstanceOf(
      PlatformAdminOperationLockUnavailableError,
    )

    lock.close()
    expect(closeAttempts).toBe(2)
  })

  it('preserves the original operation error when rollback and close fail', async () => {
    const operationFailure = new Error('original-request-failure')
    const rollbackFailure = new Error('credential=rollback-secret')
    const closeFailure = new Error('credential=close-secret')
    let closeAttempts = 0
    const database = {
      exec(sql: string) {
        if (sql === 'rollback') throw rollbackFailure
      },
      close() {
        closeAttempts += 1
        if (closeAttempts === 1) throw closeFailure
      },
    }
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const lock = createPlatformAdminOperationLock({
      sqlitePath: join(tempDir, 'platform.sqlite'),
      openDatabase: () => database,
    })

    await expect(lock.runExclusive(async () => {
      throw operationFailure
    })).rejects.toBe(operationFailure)
    expect(JSON.parse(String(consoleError.mock.calls[0]?.[0]))).toMatchObject({
      event: 'passauth.admin_operation_lock_release_failed',
      stage: 'rollback',
      committed: false,
      retryable: false,
      closeFailed: true,
    })
    expect(String(consoleError.mock.calls[0]?.[0])).not.toContain('secret')

    lock.close()
    expect(closeAttempts).toBe(2)
  })

  it('closes the lock database when initialization fails', () => {
    const initializationFailure = new Error('credential=pragma-secret')
    let closeAttempts = 0

    expect(() => createPlatformAdminOperationLock({
      sqlitePath: join(tempDir, 'platform.sqlite'),
      openDatabase: () => ({
        exec() {
          throw initializationFailure
        },
        close() {
          closeAttempts += 1
        },
      }),
    })).toThrow(initializationFailure)
    expect(closeAttempts).toBe(1)
  })

  it('closes the main repository database when lock initialization fails', () => {
    const initializationFailure = new Error('credential=lock-open-secret')
    const closeDatabase = vi.fn((database: { close(): void }) => database.close())

    expect(() => createRepository({
      sqlitePath: join(tempDir, 'platform.sqlite'),
      closeDatabase,
      adminOperationLockOptions: {
        openDatabase: () => {
          throw initializationFailure
        },
      },
    })).toThrow(initializationFailure)
    expect(closeDatabase).toHaveBeenCalledOnce()
  })

  it('closes the main repository database while preserving a migration failure', () => {
    const sqlitePath = join(tempDir, 'malformed-platform.sqlite')
    const malformedDatabase = new DatabaseSync(sqlitePath)
    malformedDatabase.exec('create table permission_debug_sessions(unexpected_column text)')
    malformedDatabase.close()
    const closeDatabase = vi.fn((database: DatabaseSync) => database.close())

    let migrationFailure: unknown
    try {
      createRepository({ sqlitePath, closeDatabase })
    } catch (error) {
      migrationFailure = error
    }

    expect(migrationFailure).toBeInstanceOf(Error)
    expect(String((migrationFailure as Error).message)).toMatch(/username|column/i)
    expect(closeDatabase).toHaveBeenCalledOnce()
  })

  it('tombstones a normally closed lock', async () => {
    const lock = createPlatformAdminOperationLock({ sqlitePath: join(tempDir, 'platform.sqlite') })
    lock.close()

    await expect(lock.runExclusive(async () => undefined)).rejects.toMatchObject({
      code: 'PASSAUTH_ADMIN_OPERATION_LOCK_UNAVAILABLE',
      retryable: false,
    })
    expect(() => lock.close()).not.toThrow()
  })
})
