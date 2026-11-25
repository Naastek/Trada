import { openTradaSqlite } from '@trada/backend-kit/sqlite'

const DEFAULT_ACQUISITION_TIMEOUT_MS = 30_000
const DEFAULT_RETRY_INTERVAL_MS = 10

interface LockDatabase {
  exec(sql: string): void
  close(): void
}

export interface PlatformAdminOperationLock {
  runExclusive<T>(operation: () => Promise<T>): Promise<T>
  close(): void
}

export interface PlatformAdminOperationLockOptions {
  sqlitePath: string
  acquisitionTimeoutMs?: number
  retryIntervalMs?: number
  openDatabase?: (sqlitePath: string) => LockDatabase
  closeDatabase?: (database: LockDatabase) => void
}

export class PlatformAdminOperationLockTimeoutError extends Error {
  readonly code = 'PASSAUTH_ADMIN_OPERATION_LOCK_TIMEOUT'
  readonly retryable = true

  constructor() {
    super('管理员操作繁忙，请稍后重试')
    this.name = 'PlatformAdminOperationLockTimeoutError'
  }
}

export class PlatformAdminOperationLockReleaseError extends Error {
  readonly code = 'PASSAUTH_ADMIN_OPERATION_LOCK_RELEASE_FAILED'
  readonly committed = true
  readonly retryable = false
  readonly closeFailure: unknown

  constructor(releaseFailure: unknown, closeFailure?: unknown) {
    super('操作已完成，但全局操作锁释放失败；请勿重复操作，请联系管理员检查服务状态', {
      cause: releaseFailure,
    })
    this.name = 'PlatformAdminOperationLockReleaseError'
    Object.defineProperty(this, 'closeFailure', {
      configurable: false,
      enumerable: false,
      value: closeFailure,
      writable: false,
    })
  }
}

export class PlatformAdminOperationLockUnavailableError extends Error {
  readonly code = 'PASSAUTH_ADMIN_OPERATION_LOCK_UNAVAILABLE'
  readonly retryable = false

  constructor(cause?: unknown) {
    super('PassAuth 管理员操作锁暂不可用', { cause })
    this.name = 'PlatformAdminOperationLockUnavailableError'
  }
}

interface MemoryLockState {
  locked: boolean
  references: number
}

const inMemoryLockState: MemoryLockState = { locked: false, references: 0 }

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

async function waitForQueueTurn(previous: Promise<void>, deadline: number): Promise<void> {
  const remaining = deadline - Date.now()
  if (remaining <= 0) throw new PlatformAdminOperationLockTimeoutError()

  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      previous,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new PlatformAdminOperationLockTimeoutError()), remaining)
      }),
    ])
  } finally {
    if (timeout !== undefined) clearTimeout(timeout)
  }
}

function isSqliteBusy(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const candidate = error as { code?: unknown; errcode?: unknown; message?: unknown }
  return candidate.code === 'ERR_SQLITE_ERROR' && (
    candidate.errcode === 5 ||
    (typeof candidate.message === 'string' && /database (?:is )?(?:locked|busy)/i.test(candidate.message))
  )
}

function assertTimingOption(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number`)
  }
}

function emitReleaseFailure(stage: 'commit' | 'rollback', committed: boolean, closeFailed: boolean): void {
  try {
    console.error(JSON.stringify({
      event: 'passauth.admin_operation_lock_release_failed',
      category: 'operation_lock_release_failed',
      code: 'PASSAUTH_ADMIN_OPERATION_LOCK_RELEASE_FAILED',
      stage,
      committed,
      retryable: false,
      closeFailed,
    }))
  } catch {
    // Request semantics must not depend on external logging availability.
  }
}

export function platformAdminOperationLockPath(sqlitePath: string): string {
  return `${sqlitePath}.admin-operation-lock.sqlite`
}

export function createPlatformAdminOperationLock(
  options: PlatformAdminOperationLockOptions,
): PlatformAdminOperationLock {
  const acquisitionTimeoutMs = options.acquisitionTimeoutMs ?? DEFAULT_ACQUISITION_TIMEOUT_MS
  const retryIntervalMs = options.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS
  assertTimingOption('acquisitionTimeoutMs', acquisitionTimeoutMs)
  assertTimingOption('retryIntervalMs', retryIntervalMs)

  let closed = false

  if (options.sqlitePath === ':memory:') {
    inMemoryLockState.references += 1

    return {
      async runExclusive<T>(operation: () => Promise<T>): Promise<T> {
        if (closed) throw new PlatformAdminOperationLockUnavailableError()
        const deadline = Date.now() + acquisitionTimeoutMs

        while (inMemoryLockState.locked) {
          const remaining = deadline - Date.now()
          if (remaining <= 0) throw new PlatformAdminOperationLockTimeoutError()
          await sleep(Math.min(retryIntervalMs, remaining))
          if (closed) throw new PlatformAdminOperationLockUnavailableError()
        }

        inMemoryLockState.locked = true
        try {
          return await operation()
        } finally {
          inMemoryLockState.locked = false
        }
      },

      close() {
        if (closed) return
        closed = true
        inMemoryLockState.references = Math.max(0, inMemoryLockState.references - 1)
      },
    }
  }

  const openDatabase = options.openDatabase ?? ((sqlitePath: string) => openTradaSqlite(sqlitePath, { wal: false, busyTimeoutMs: 0 }))
  const closeDatabase = options.closeDatabase ?? ((database: LockDatabase) => database.close())
  const database = openDatabase(platformAdminOperationLockPath(options.sqlitePath))
  let physicallyClosed = false
  let tombstone: PlatformAdminOperationLockUnavailableError | null = null
  let localQueue = Promise.resolve()
  try {
    database.exec('pragma busy_timeout = 0')
  } catch (initializationFailure) {
    try {
      closeDatabase(database)
    } catch {
      // Preserve the initialization failure while still making a best-effort close.
    }
    throw initializationFailure
  }

  function assertAvailable(): void {
    if (closed || tombstone) {
      throw tombstone ?? new PlatformAdminOperationLockUnavailableError()
    }
  }

  function closePhysicalConnection(): unknown {
    if (physicallyClosed) return undefined
    try {
      closeDatabase(database)
      physicallyClosed = true
      return undefined
    } catch (error) {
      return error
    }
  }

  function poison(cause: unknown): unknown {
    tombstone ??= new PlatformAdminOperationLockUnavailableError(cause)
    return closePhysicalConnection()
  }

  async function acquire(deadline: number): Promise<void> {
    while (true) {
      assertAvailable()
      if (deadline - Date.now() <= 0) throw new PlatformAdminOperationLockTimeoutError()
      try {
        database.exec('begin immediate')
        return
      } catch (error) {
        if (!isSqliteBusy(error)) {
          poison(error)
          throw tombstone
        }

        const remaining = deadline - Date.now()
        if (remaining <= 0) throw new PlatformAdminOperationLockTimeoutError()
        await sleep(Math.min(retryIntervalMs, remaining))
      }
    }
  }

  return {
    async runExclusive<T>(operation: () => Promise<T>): Promise<T> {
      assertAvailable()
      const deadline = Date.now() + acquisitionTimeoutMs
      const previous = localQueue
      let releaseLocalTurn!: () => void
      let ownsLocalTurn = false
      let localTurnReleased = false
      const localTurn = new Promise<void>((resolve) => {
        releaseLocalTurn = resolve
      })
      const releaseLocalTurnOnce = () => {
        if (localTurnReleased) return
        localTurnReleased = true
        releaseLocalTurn()
      }
      localQueue = previous.then(() => localTurn)

      try {
        try {
          await waitForQueueTurn(previous, deadline)
          ownsLocalTurn = true
        } catch (error) {
          if (error instanceof PlatformAdminOperationLockTimeoutError) {
            void previous.then(releaseLocalTurnOnce)
          }
          throw error
        }
        assertAvailable()
        await acquire(deadline)

        let result: T
        try {
          result = await operation()
        } catch (operationError) {
          try {
            database.exec('rollback')
          } catch (releaseFailure) {
            const closeFailure = poison(releaseFailure)
            emitReleaseFailure('rollback', false, closeFailure !== undefined)
          }
          throw operationError
        }

        try {
          database.exec('commit')
        } catch (releaseFailure) {
          const closeFailure = poison(releaseFailure)
          emitReleaseFailure('commit', true, closeFailure !== undefined)
          throw new PlatformAdminOperationLockReleaseError(releaseFailure, closeFailure)
        }

        return result
      } finally {
        if (ownsLocalTurn) releaseLocalTurnOnce()
      }
    },

    close() {
      if (closed && physicallyClosed) return
      closed = true
      const closeFailure = closePhysicalConnection()
      if (closeFailure !== undefined) throw closeFailure
    },
  }
}
