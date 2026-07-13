import { describe, expect, it, vi } from 'vitest'

import type { Queryable, TransactionCapable } from '../../shared/types'
import { createRestoreMaintenanceBarrier } from './restoreMaintenanceBarrier'

type Deferred = {
  promise: Promise<void>
  resolve: () => void
}

function deferred(): Deferred {
  let resolve!: () => void
  const promise = new Promise<void>((next) => {
    resolve = next
  })
  return { promise, resolve }
}

function createControllablePostgresBarrierPool() {
  let sharedHeld = false
  let exclusiveHeld = false
  const exclusiveWaiter = deferred()
  const maintenanceQueryStarted = deferred()
  const events: string[] = []

  const writerClient = {
    async query(text: string) {
      if (text.includes('pg_try_advisory_lock_shared')) {
        events.push('writer:try-shared')
        const acquired = !exclusiveHeld
        if (acquired) sharedHeld = true
        return { rows: [{ acquired }], rowCount: 1 }
      }
      if (text.includes('pg_advisory_unlock_shared')) {
        events.push('writer:unlock-shared')
        sharedHeld = false
        exclusiveWaiter.resolve()
        return { rows: [{ released: true }], rowCount: 1 }
      }
      throw new Error(`Unexpected writer query: ${text}`)
    },
    release: vi.fn(),
  }

  const maintenanceClient = {
    async query(text: string) {
      if (text.includes('pg_advisory_lock(')) {
        events.push('restore:wait-exclusive')
        maintenanceQueryStarted.resolve()
        if (sharedHeld) await exclusiveWaiter.promise
        exclusiveHeld = true
        events.push('restore:exclusive-acquired')
        return { rows: [{ acquired: true }], rowCount: 1 }
      }
      if (text.includes('pg_advisory_unlock(')) {
        events.push('restore:unlock-exclusive')
        exclusiveHeld = false
        return { rows: [{ released: true }], rowCount: 1 }
      }
      throw new Error(`Unexpected maintenance query: ${text}`)
    },
    release: vi.fn(),
  }

  const connect = vi.fn()
    .mockImplementationOnce(async () => writerClient)
    .mockImplementationOnce(async () => maintenanceClient)
    .mockImplementationOnce(async () => writerClient)

  return {
    events,
    maintenanceQueryStarted: maintenanceQueryStarted.promise,
    pool: {
      query: vi.fn(async () => { throw new Error('Unexpected pool query') }),
      connect,
    } as unknown as TransactionCapable,
  }
}

describe('restore maintenance barrier', () => {
  it('waits for an admitted writer and rejects a later writer after maintenance is announced', async () => {
    const controlled = createControllablePostgresBarrierPool()
    const barrier = createRestoreMaintenanceBarrier(controlled.pool)

    const admittedWriter = await barrier.tryEnterWriter()
    expect(admittedWriter).not.toBeNull()
    expect(admittedWriter?.provesNoLiveRestore).toBe(true)

    let maintenanceEntered = false
    const maintenancePromise = barrier.enterMaintenance().then((lease) => {
      maintenanceEntered = true
      return lease
    })
    await controlled.maintenanceQueryStarted
    await Promise.resolve()
    expect(maintenanceEntered).toBe(false)

    const laterWriter = await barrier.tryEnterWriter()
    if (laterWriter) await laterWriter.release()
    expect(laterWriter).toBeNull()

    await admittedWriter?.release()
    const maintenance = await maintenancePromise
    expect(maintenanceEntered).toBe(true)

    await expect(barrier.tryEnterWriter()).resolves.toBeNull()
    expect(controlled.events).toEqual([
      'writer:try-shared',
      'restore:wait-exclusive',
      'writer:unlock-shared',
      'restore:exclusive-acquired',
    ])

    await maintenance.release()
    const resumedWriter = await barrier.tryEnterWriter()
    expect(resumedWriter).not.toBeNull()
    await resumedWriter?.release()
  })

  it('uses a deterministic in-process writer drain when the pool cannot create connections', async () => {
    const pool: Queryable = {
      query: vi.fn(async () => ({ rows: [], rowCount: 0 })) as Queryable['query'],
    }
    const barrier = createRestoreMaintenanceBarrier(pool)
    const admittedWriter = await barrier.tryEnterWriter()
    expect(admittedWriter).not.toBeNull()
    expect(admittedWriter?.provesNoLiveRestore).toBe(false)

    let maintenanceEntered = false
    const maintenancePromise = barrier.enterMaintenance().then((lease) => {
      maintenanceEntered = true
      return lease
    })
    await Promise.resolve()
    expect(maintenanceEntered).toBe(false)
    await expect(barrier.tryEnterWriter()).resolves.toBeNull()

    await admittedWriter?.release()
    const maintenance = await maintenancePromise
    expect(maintenanceEntered).toBe(true)
    await maintenance.release()
  })

  it('does not treat a transaction client that exposes connect and release as a pool', async () => {
    const connect = vi.fn(async () => {
      throw new Error('A transaction client must not open a nested connection')
    })
    const client = {
      query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
      connect,
      release: vi.fn(),
    } as unknown as Queryable
    const barrier = createRestoreMaintenanceBarrier(client)

    const writer = await barrier.tryEnterWriter()

    expect(writer).not.toBeNull()
    expect(writer?.provesNoLiveRestore).toBe(false)
    expect(connect).not.toHaveBeenCalled()
    await writer?.release()
  })

  it('shares one PostgreSQL connection and advisory lock across concurrent writers in one process', async () => {
    const release = vi.fn()
    const query = vi.fn(async (text: string) => {
      if (text.includes('pg_try_advisory_lock_shared')) {
        return { rows: [{ acquired: true }], rowCount: 1 }
      }
      if (text.includes('pg_advisory_unlock_shared')) {
        return { rows: [{ released: true }], rowCount: 1 }
      }
      throw new Error(`Unexpected query: ${text}`)
    })
    const pool = {
      query: vi.fn(async () => { throw new Error('Unexpected pool query') }),
      connect: vi.fn(async () => ({ query, release })),
    } as unknown as TransactionCapable
    const barrier = createRestoreMaintenanceBarrier(pool)

    const first = await barrier.tryEnterWriter()
    const second = await barrier.tryEnterWriter()

    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(pool.connect).toHaveBeenCalledTimes(1)
    expect(query.mock.calls.filter(([text]) => String(text).includes('pg_try_advisory_lock_shared'))).toHaveLength(1)
    await first?.release()
    expect(query.mock.calls.some(([text]) => String(text).includes('pg_advisory_unlock_shared'))).toBe(false)
    await second?.release()
    expect(query.mock.calls.filter(([text]) => String(text).includes('pg_advisory_unlock_shared'))).toHaveLength(1)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['writer', 'unexpected'],
    ['maintenance', undefined],
  ] as const)('fails closed and poisons the connection for an indeterminate %s acquisition result', async (mode, result) => {
    const release = vi.fn()
    const client = {
      query: vi.fn(async (text: string) => {
        if (text.includes('pg_try_advisory_lock_shared')) {
          return { rows: [{ acquired: result }], rowCount: 1 }
        }
        if (text.includes('pg_advisory_lock(')) {
          return result === undefined
            ? { rows: [], rowCount: 0 }
            : { rows: [{ acquired: result }], rowCount: 1 }
        }
        throw new Error(`Unexpected query: ${text}`)
      }),
      release,
    }
    const pool = {
      query: vi.fn(async () => { throw new Error('Unexpected pool query') }),
      connect: vi.fn(async () => client),
    } as unknown as TransactionCapable
    const barrier = createRestoreMaintenanceBarrier(pool)

    if (mode === 'writer') {
      await expect(barrier.tryEnterWriter()).rejects.toThrow(/indeterminate/)
    } else {
      await expect(barrier.enterMaintenance()).rejects.toThrow(/indeterminate/)
    }
    expect(release).toHaveBeenCalledWith(expect.any(Error))
  })

  it.each([
    [
      'writer',
      Object.assign(new Error('permission denied for function pg_try_advisory_lock_shared'), {
        code: '42501',
      }),
    ],
    [
      'maintenance',
      Object.assign(new Error('connection terminated while executing pg_advisory_lock'), {
        code: '57P01',
      }),
    ],
    ['writer', new Error('unknown failure in pg_try_advisory_lock_shared')],
  ] as const)('fails closed for %s advisory-lock errors that are not unsupported functions', async (mode, error) => {
    const release = vi.fn()
    const client = {
      query: vi.fn(async () => { throw error }),
      release,
    }
    const pool = {
      query: vi.fn(async () => { throw new Error('Unexpected pool query') }),
      connect: vi.fn(async () => client),
    } as unknown as TransactionCapable
    const barrier = createRestoreMaintenanceBarrier(pool)

    const operation = mode === 'writer'
      ? () => barrier.tryEnterWriter()
      : () => barrier.enterMaintenance()
    await expect(operation()).rejects.toBe(error)
    expect(release).toHaveBeenCalledWith(error)
  })

  it.each([
    [
      'PostgreSQL undefined-function response',
      Object.assign(new Error('function pg_try_advisory_lock_shared(bigint) does not exist'), {
        code: '42883',
      }),
    ],
    [
      'pg-mem adapter response',
      Object.assign(new Error('pg-mem advisory lock function is unavailable'), {
        data: {
          error: 'function pg_try_advisory_lock_shared(integer) does not exist',
          hint: 'Please note that pg-mem implements very few native functions.',
        },
      }),
    ],
  ] as const)('uses the in-process barrier only for an explicit %s before any PostgreSQL lease exists', async (_label, error) => {
    const release = vi.fn()
    const pool = {
      query: vi.fn(async () => { throw new Error('Unexpected pool query') }),
      connect: vi.fn(async () => ({
        query: vi.fn(async () => { throw error }),
        release,
      })),
    } as unknown as TransactionCapable
    const barrier = createRestoreMaintenanceBarrier(pool)

    const lease = await barrier.tryEnterWriter()
    expect(lease?.provesNoLiveRestore).toBe(false)
    expect(release).toHaveBeenCalledWith()
    await lease?.release()
  })

  it('fails closed instead of mixing an established PostgreSQL writer lease with fallback maintenance', async () => {
    const unsupported = Object.assign(
      new Error('function pg_advisory_lock(bigint) does not exist'),
      { code: '42883' },
    )
    const writerRelease = vi.fn()
    const maintenanceRelease = vi.fn()
    const writerClient = {
      query: vi.fn(async (text: string) => {
        if (text.includes('pg_try_advisory_lock_shared')) {
          return { rows: [{ acquired: true }], rowCount: 1 }
        }
        if (text.includes('pg_advisory_unlock_shared')) {
          return { rows: [{ released: true }], rowCount: 1 }
        }
        throw new Error(`Unexpected writer query: ${text}`)
      }),
      release: writerRelease,
    }
    const maintenanceClient = {
      query: vi.fn(async () => { throw unsupported }),
      release: maintenanceRelease,
    }
    const pool = {
      query: vi.fn(async () => { throw new Error('Unexpected pool query') }),
      connect: vi.fn()
        .mockResolvedValueOnce(writerClient)
        .mockResolvedValueOnce(maintenanceClient),
    } as unknown as TransactionCapable
    const barrier = createRestoreMaintenanceBarrier(pool)
    const writer = await barrier.tryEnterWriter()

    await expect(barrier.enterMaintenance()).rejects.toBe(unsupported)
    expect(maintenanceRelease).toHaveBeenCalledWith(unsupported)
    await writer?.release()
  })

  it('waits for an in-flight first writer negotiation before maintenance can choose fallback mode', async () => {
    const writerAcquisition = deferred()
    const writerQueryStarted = deferred()
    const unsupported = Object.assign(
      new Error('function pg_advisory_lock(bigint) does not exist'),
      { code: '42883' },
    )
    const events: string[] = []
    const writerClient = {
      query: vi.fn(async (text: string) => {
        if (text.includes('pg_try_advisory_lock_shared')) {
          events.push('writer:query-started')
          writerQueryStarted.resolve()
          await writerAcquisition.promise
          return { rows: [{ acquired: true }], rowCount: 1 }
        }
        if (text.includes('pg_advisory_unlock_shared')) {
          return { rows: [{ released: true }], rowCount: 1 }
        }
        throw new Error(`Unexpected writer query: ${text}`)
      }),
      release: vi.fn(),
    }
    const maintenanceClient = {
      query: vi.fn(async () => {
        events.push('maintenance:query')
        throw unsupported
      }),
      release: vi.fn(),
    }
    const pool = {
      query: vi.fn(async () => { throw new Error('Unexpected pool query') }),
      connect: vi.fn()
        .mockResolvedValueOnce(writerClient)
        .mockResolvedValueOnce(maintenanceClient),
    } as unknown as TransactionCapable
    const barrier = createRestoreMaintenanceBarrier(pool)

    const writerPromise = barrier.tryEnterWriter()
    await writerQueryStarted.promise
    const maintenanceOutcome = barrier.enterMaintenance().then(
      (lease) => ({ status: 'fulfilled' as const, lease }),
      (error: unknown) => ({ status: 'rejected' as const, error }),
    )

    await new Promise((resolve) => setTimeout(resolve, 0))
    events.push('writer:resolve')
    writerAcquisition.resolve()

    const writer = await writerPromise
    const outcome = await maintenanceOutcome
    expect(outcome).toEqual({ status: 'rejected', error: unsupported })
    expect(events).toEqual([
      'writer:query-started',
      'writer:resolve',
      'maintenance:query',
    ])
    expect(maintenanceClient.release).toHaveBeenCalledWith(unsupported)
    await writer?.release()
  })

  it('clears the local maintenance gate after acquisition fails closed', async () => {
    const acquisitionError = Object.assign(new Error('permission denied for pg_advisory_lock'), {
      code: '42501',
    })
    const failedClient = {
      query: vi.fn(async () => { throw acquisitionError }),
      release: vi.fn(),
    }
    const writerClient = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [{ acquired: true }], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [{ released: true }], rowCount: 1 }),
      release: vi.fn(),
    }
    const pool = {
      query: vi.fn(async () => { throw new Error('Unexpected pool query') }),
      connect: vi.fn()
        .mockResolvedValueOnce(failedClient)
        .mockResolvedValueOnce(writerClient),
    } as unknown as TransactionCapable
    const barrier = createRestoreMaintenanceBarrier(pool)

    await expect(barrier.enterMaintenance()).rejects.toBe(acquisitionError)
    const writer = await barrier.tryEnterWriter()
    expect(writer).not.toBeNull()
    await writer?.release()
  })

  it('clears the local maintenance gate after release fails closed', async () => {
    const maintenanceClient = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [{ acquired: true }], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [{ released: 'unexpected' }], rowCount: 1 }),
      release: vi.fn(),
    }
    const writerClient = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [{ acquired: true }], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [{ released: true }], rowCount: 1 }),
      release: vi.fn(),
    }
    const pool = {
      query: vi.fn(async () => { throw new Error('Unexpected pool query') }),
      connect: vi.fn()
        .mockResolvedValueOnce(maintenanceClient)
        .mockResolvedValueOnce(writerClient),
    } as unknown as TransactionCapable
    const barrier = createRestoreMaintenanceBarrier(pool)
    const maintenance = await barrier.enterMaintenance()

    await expect(maintenance.release()).rejects.toThrow(/not released/)
    const writer = await barrier.tryEnterWriter()
    expect(writer).not.toBeNull()
    await writer?.release()
  })

  it('fails closed and poisons the connection when a held writer lock has an unknown release result', async () => {
    const release = vi.fn()
    const client = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [{ acquired: true }], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: 0 })
        .mockResolvedValueOnce({ rows: [{ released: 'unexpected' }], rowCount: 1 }),
      release,
    }
    const pool = {
      query: vi.fn(async () => { throw new Error('Unexpected pool query') }),
      connect: vi.fn(async () => client),
    } as unknown as TransactionCapable
    const barrier = createRestoreMaintenanceBarrier(pool)
    const lease = await barrier.tryEnterWriter()

    await expect(lease?.release()).rejects.toThrow(/not released/)
    expect(release).toHaveBeenCalledWith(expect.any(Error))
  })

  it.each(['not-acquired', 'successful-unlock'] as const)(
    'poisons and aggregates the writer client when %s healthy release fails',
    async (stage) => {
      const releaseFailure = new Error(`${stage} healthy release failed`)
      const poisonFailure = new Error(`${stage} poison release failed`)
      const releaseArguments: unknown[] = []
      const client = {
        query: vi.fn(async (text: string) => {
          if (text.includes('pg_try_advisory_lock_shared')) {
            return { rows: [{ acquired: stage === 'successful-unlock' }], rowCount: 1 }
          }
          if (text.includes('pg_advisory_unlock_shared')) {
            return { rows: [{ released: true }], rowCount: 1 }
          }
          throw new Error(`Unexpected writer query: ${text}`)
        }),
        release(error?: unknown) {
          releaseArguments.push(error)
          if (error === undefined) throw releaseFailure
          throw poisonFailure
        },
      }
      const pool = {
        query: vi.fn(async () => { throw new Error('Unexpected pool query') }),
        connect: vi.fn(async () => client),
      } as unknown as TransactionCapable
      const barrier = createRestoreMaintenanceBarrier(pool)

      const caught = stage === 'not-acquired'
        ? await barrier.tryEnterWriter().catch((error: unknown) => error)
        : await barrier.tryEnterWriter().then((lease) => lease?.release()).catch((error: unknown) => error)

      expect(caught).toBeInstanceOf(AggregateError)
      expect((caught as AggregateError).errors).toEqual([releaseFailure, poisonFailure])
      expect(releaseArguments).toEqual([undefined, releaseFailure])
    },
  )
})
