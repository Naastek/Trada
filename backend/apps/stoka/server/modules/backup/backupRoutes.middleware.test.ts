import { EventEmitter, once } from 'node:events'
import { request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import type { NextFunction, Request, Response } from 'express'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'

import { createApp } from '../../createApp'
import { rejectMutatingRoutesDuringRestore } from './backupRoutes'
import type { RestoreMaintenanceBarrier } from './restoreMaintenanceBarrier'
import { createAuthRoutes } from '../auth/authRoutes'
import { createUserPreferencesRoutes } from '../userPreferences/userPreferencesRoutes'
import {
  completeMutationRequest,
  createMutationAwareRouter,
} from '../../shared/mutationHandlerCompletion'
import type { Queryable, TransactionCapable } from '../../shared/types'
import { createTestPool } from '../../../tests/fixtures/testDb'
import { createListeningTestServer } from '../../../tests/fixtures/testApp'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, reject, resolve }
}

function slowWriterPool(pool: Queryable) {
  const connectable = pool as TransactionCapable
  const handlerStarted = deferred()
  const finishHandler = deferred()
  let firstHandlerConnection = true
  const wrapped: TransactionCapable = {
    query: pool.query.bind(pool),
    async connect() {
      if (firstHandlerConnection) {
        firstHandlerConnection = false
        handlerStarted.resolve()
        await finishHandler.promise
      }
      return connectable.connect()
    },
  }
  return { finishHandler, handlerStarted, pool: wrapped }
}

async function startSlowWriterRequest(input: {
  barrier: RestoreMaintenanceBarrier
  pool: Queryable
}) {
  const app = express()
  app.use(express.json())
  app.use((request, _response, next) => {
    request.pool = input.pool
    request.currentUser = {
      id: 'USER-ADMIN',
      username: 'admin',
      displayName: 'Admin',
      role: 'admin',
    }
    next()
  })
  app.use(rejectMutatingRoutesDuringRestore(input.barrier))
  app.use('/api', createUserPreferencesRoutes())
  app.use((_error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    void _next
    if (!response.headersSent) response.status(500).json({ message: 'failed' })
  })

  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address() as AddressInfo
  const client = httpRequest({
    host: '127.0.0.1',
    port: address.port,
    method: 'PUT',
    path: '/api/user-preferences/default-plan-model',
    headers: { 'content-type': 'application/json' },
  })
  client.on('error', () => undefined)
  client.end(JSON.stringify({ planModel: 'daily_linear' }))
  return { client, server }
}

describe('restore writer middleware', () => {
  it.each([
    { path: '/unknown', headers: {} },
    { path: '/internal/unknown', headers: { 'x-trada-internal-token': 'test-internal-token' } },
  ])('releases the writer lease for an unmatched mutation at $path', async ({ headers, path }) => {
    const release = vi.fn(async () => undefined)
    const barrier: RestoreMaintenanceBarrier = {
      tryEnterWriter: vi.fn(async () => ({ provesNoLiveRestore: true, release })),
      enterMaintenance: vi.fn(async () => ({
        provesNoLiveRestore: true,
        release: vi.fn(async () => undefined),
      })),
    }
    const pool = {
      query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
    }
    const app = createApp({
      internalPlatformToken: 'test-internal-token',
      platformAuthMode: 'off',
      pool,
      restoreMaintenanceBarrier: barrier,
      useMemorySession: true,
    })

    const server = await createListeningTestServer(app)
    await request(server).post(path).set(headers).send({}).expect(404)

    await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1))
  })

  it.each(['finish', 'close'] as const)(
    'ignores response %s and releases only after the mutation handler completion signal',
    async (eventName) => {
      const release = vi.fn(async () => undefined)
      const barrier: RestoreMaintenanceBarrier = {
        tryEnterWriter: vi.fn(async () => ({ provesNoLiveRestore: true, release })),
        enterMaintenance: vi.fn(async () => ({
          provesNoLiveRestore: true,
          release: vi.fn(async () => undefined),
        })),
      }
      const events = new EventEmitter()
      const response = events as unknown as Response
      const next = vi.fn() as unknown as NextFunction
      const middleware = rejectMutatingRoutesDuringRestore(barrier)
      const request = {
        method: 'POST',
        path: '/api/products',
        pool: {
          query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
        },
      } as unknown as Request

      await middleware(
        request,
        response,
        next,
      )

      expect(next).toHaveBeenCalledWith()
      expect(release).not.toHaveBeenCalled()
      events.emit(eventName)
      events.emit(eventName === 'finish' ? 'close' : 'finish')
      await Promise.resolve()
      expect(release).not.toHaveBeenCalled()

      await completeMutationRequest(request)
      await completeMutationRequest(request)
      expect(release).toHaveBeenCalledTimes(1)
    },
  )

  it('keeps the restore endpoint outside the ordinary writer path', async () => {
    const barrier: RestoreMaintenanceBarrier = {
      tryEnterWriter: vi.fn(async () => null),
      enterMaintenance: vi.fn(async () => ({
        provesNoLiveRestore: true,
        release: vi.fn(async () => undefined),
      })),
    }
    const next = vi.fn() as unknown as NextFunction

    await rejectMutatingRoutesDuringRestore(barrier)(
      { method: 'POST', path: '/api/backups/BACKUP-1/restore' } as Request,
      new EventEmitter() as unknown as Response,
      next,
    )

    expect(barrier.tryEnterWriter).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledWith()
  })

  it('releases the shared writer lease when interrupted-restore recovery fails', async () => {
    const recoveryError = new Error('simulated recovery failure')
    const release = vi.fn(async () => undefined)
    const barrier: RestoreMaintenanceBarrier = {
      tryEnterWriter: vi.fn(async () => ({ provesNoLiveRestore: true, release })),
      enterMaintenance: vi.fn(async () => ({
        provesNoLiveRestore: true,
        release: vi.fn(async () => undefined),
      })),
    }
    const next = vi.fn() as unknown as NextFunction

    await rejectMutatingRoutesDuringRestore(barrier)(
      {
        method: 'PATCH',
        path: '/api/parameters/test',
        pool: { query: vi.fn(async () => { throw recoveryError }) },
      } as unknown as Request,
      new EventEmitter() as unknown as Response,
      next,
    )

    expect(release).toHaveBeenCalledTimes(1)
    expect(next).toHaveBeenCalledWith(recoveryError)
  })

  it('returns a stable sanitized P1 failure when recovery and admission lease release both fail', async () => {
    const recoveryError = Object.assign(
      new Error('secret /private/recovery failed'),
      { code: 'EIO' },
    )
    const releaseError = Object.assign(
      new Error('secret /private/release failed'),
      { code: 'ECONNRESET' },
    )
    const release = vi.fn(async () => { throw releaseError })
    const barrier: RestoreMaintenanceBarrier = {
      tryEnterWriter: vi.fn(async () => ({ provesNoLiveRestore: true, release })),
      enterMaintenance: vi.fn(async () => ({
        provesNoLiveRestore: true,
        release: vi.fn(async () => undefined),
      })),
    }
    const queries: Array<{ text: string; values?: unknown[] }> = []
    let recoveryAttempted = false
    const pool = {
      query: vi.fn(async (text: string, values?: unknown[]) => {
        const normalized = text.replace(/\s+/g, ' ').trim()
        queries.push({ text: normalized, values })
        if (!recoveryAttempted && normalized.startsWith('select 1 from restore_jobs')) {
          recoveryAttempted = true
          throw recoveryError
        }
        return { rows: [], rowCount: 0 }
      }),
    }
    const next = vi.fn() as unknown as NextFunction
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await rejectMutatingRoutesDuringRestore(barrier)(
        {
          currentUser: { id: 'USER-1' },
          method: 'POST',
          path: '/api/products',
          pool,
        } as unknown as Request,
        new EventEmitter() as unknown as Response,
        next,
      )

      expect(release).toHaveBeenCalledTimes(1)
      expect(next).toHaveBeenCalledWith(expect.objectContaining({
        status: 503,
        message: '普通写请求准入失败且共享锁状态不确定，请联系管理员检查后再试',
        details: {
          code: 'STOKA_WRITER_ADMISSION_RELEASE_FAILED',
          committed: false,
          retryable: false,
        },
      }))
      expect(JSON.stringify(queries)).toContain('普通写请求准入失败且恢复共享锁释放失败')
      expect(JSON.stringify(queries)).toContain('ordinary_writer_admission_release_failed')
      expect(JSON.stringify(queries)).toContain('pre_handler_restore_recovery')
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain('/private/recovery')
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain('/private/release')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('fails closed on a persisted running job when the fallback lease cannot prove cross-process exclusion', async () => {
    const release = vi.fn(async () => undefined)
    const barrier: RestoreMaintenanceBarrier = {
      tryEnterWriter: vi.fn(async () => ({ provesNoLiveRestore: false, release })),
      enterMaintenance: vi.fn(async () => ({
        provesNoLiveRestore: false,
        release: vi.fn(async () => undefined),
      })),
    }
    const next = vi.fn() as unknown as NextFunction

    await rejectMutatingRoutesDuringRestore(barrier)(
      {
        method: 'DELETE',
        path: '/api/products/test',
        pool: {
          query: vi.fn(async () => ({ rows: [{ '?column?': 1 }], rowCount: 1 })),
        },
      } as unknown as Request,
      new EventEmitter() as unknown as Response,
      next,
    )

    expect(release).toHaveBeenCalledTimes(1)
    expect(next).toHaveBeenCalledWith(expect.objectContaining({
      status: 503,
      message: '系统正在恢复备份，请稍后再试',
    }))
  })

  it('persists P1 evidence and never raw-logs a post-response writer lease release failure', async () => {
    const releaseError = Object.assign(
      new Error('secret /private/writer-lease release failed'),
      { code: 'EIO' },
    )
    const release = vi.fn(async () => { throw releaseError })
    const barrier: RestoreMaintenanceBarrier = {
      tryEnterWriter: vi.fn(async () => ({ provesNoLiveRestore: true, release })),
      enterMaintenance: vi.fn(async () => ({
        provesNoLiveRestore: true,
        release: vi.fn(async () => undefined),
      })),
    }
    const queries: Array<{ text: string; values?: unknown[] }> = []
    const pool = {
      query: vi.fn(async (text: string, values?: unknown[]) => {
        queries.push({ text: text.replace(/\s+/g, ' ').trim(), values })
        return { rows: [], rowCount: 0 }
      }),
    }
    const events = new EventEmitter()
    const request = {
      method: 'POST',
      path: '/api/products',
      pool,
      currentUser: { id: 'USER-1' },
    } as unknown as Request
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await rejectMutatingRoutesDuringRestore(barrier)(
        request,
        events as unknown as Response,
        vi.fn() as unknown as NextFunction,
      )

      events.emit('finish')
      await completeMutationRequest(request)
      await vi.waitFor(() => {
        expect(JSON.stringify(queries)).toContain('ordinary_writer_outer_lease_release_failed')
      })
      expect(JSON.stringify(queries)).toContain('普通写请求已完成但恢复共享锁释放失败')
      expect(consoleError.mock.calls.flat()).not.toContain(releaseError)
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain('/private/writer-lease')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('keeps a real slow writer lease after client abort until its async mutation handler completes', async () => {
    const database = await createTestPool(true)
    const slow = slowWriterPool(database)
    const writerReleased = deferred()
    const release = vi.fn(async () => writerReleased.resolve())
    const barrier: RestoreMaintenanceBarrier = {
      async tryEnterWriter() {
        return { provesNoLiveRestore: true, release }
      },
      async enterMaintenance() {
        await writerReleased.promise
        return { provesNoLiveRestore: true, release: async () => undefined }
      },
    }
    const { client, server } = await startSlowWriterRequest({ barrier, pool: slow.pool })
    try {
      await slow.handlerStarted.promise
      const clientClosed = new Promise<void>((resolve) => client.once('close', () => resolve()))
      client.destroy()
      await clientClosed
      await new Promise<void>((resolve) => setImmediate(resolve))

      const maintenance = barrier.enterMaintenance()
      let maintenanceEntered = false
      void maintenance.then(() => { maintenanceEntered = true })
      await new Promise<void>((resolve) => setImmediate(resolve))

      expect(release).not.toHaveBeenCalled()
      expect(maintenanceEntered).toBe(false)

      slow.finishHandler.resolve()
      await expect(maintenance).resolves.toMatchObject({ provesNoLiveRestore: true })
      expect(release).toHaveBeenCalledTimes(1)
    } finally {
      slow.finishHandler.resolve()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('persists sanitized P1 and audit evidence when an aborted real handler later fails lease release', async () => {
    const database = await createTestPool(true)
    const slow = slowWriterPool(database)
    const releaseError = Object.assign(
      new Error('secret /private/slow-writer release failed'),
      { code: 'EIO' },
    )
    const release = vi.fn(async () => { throw releaseError })
    const barrier: RestoreMaintenanceBarrier = {
      async tryEnterWriter() {
        return { provesNoLiveRestore: true, release }
      },
      async enterMaintenance() {
        throw new Error('not used')
      },
    }
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { client, server } = await startSlowWriterRequest({ barrier, pool: slow.pool })
    try {
      await slow.handlerStarted.promise
      const clientClosed = new Promise<void>((resolve) => client.once('close', () => resolve()))
      client.destroy()
      await clientClosed
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(release).not.toHaveBeenCalled()

      slow.finishHandler.resolve()
      await vi.waitFor(async () => {
        expect(await database.query(
          `select reason from alerts
           where alert_type = 'backup_failure'
             and reason = '普通写请求已完成但恢复共享锁释放失败'`,
        )).toMatchObject({ rows: [{ reason: '普通写请求已完成但恢复共享锁释放失败' }] })
      })
      expect(await database.query(
        `select action_type from operation_logs
         where action_type = 'ordinary_writer_outer_lease_release_failed'`,
      )).toMatchObject({ rows: [{ action_type: 'ordinary_writer_outer_lease_release_failed' }] })
      expect(release).toHaveBeenCalledTimes(1)
      expect(consoleError.mock.calls.flat()).not.toContain(releaseError)
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain('/private/slow-writer')
    } finally {
      slow.finishHandler.resolve()
      consoleError.mockRestore()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('does not let an error response fallback release before the rejected handler promise settles', async () => {
    const tail = deferred()
    const handlerStarted = deferred()
    const release = vi.fn(async () => undefined)
    const barrier: RestoreMaintenanceBarrier = {
      async tryEnterWriter() {
        return { provesNoLiveRestore: true, release }
      },
      async enterMaintenance() {
        throw new Error('not used')
      },
    }
    const app = express()
    app.use((request, _response, next) => {
      request.pool = {
        query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
      }
      next()
    })
    app.use(rejectMutatingRoutesDuringRestore(barrier))
    const router = createMutationAwareRouter()
    router.post('/slow-error', async (_request, _response, next) => {
      handlerStarted.resolve()
      next(new Error('simulated downstream failure'))
      await tail.promise
    })
    app.use(router)
    app.use(async (_error: unknown, request: Request, response: Response, next: NextFunction) => {
      void next
      response.status(500).end()
      await completeMutationRequest(request)
    })

    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address() as AddressInfo
    const responseEnded = deferred()
    const client = httpRequest({
      host: '127.0.0.1',
      port: address.port,
      method: 'POST',
      path: '/slow-error',
    }, (response) => {
      response.resume()
      response.once('end', () => responseEnded.resolve())
    })
    client.end()
    try {
      await handlerStarted.promise
      await responseEnded.promise
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(release).not.toHaveBeenCalled()

      tail.resolve()
      await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1))
    } finally {
      tail.resolve()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('keeps the writer lease until callback-style session destruction has completed', async () => {
    const destroyStarted = deferred()
    let finishDestroy: ((error?: unknown) => void) | undefined
    const release = vi.fn(async () => undefined)
    const barrier: RestoreMaintenanceBarrier = {
      tryEnterWriter: vi.fn(async () => ({ provesNoLiveRestore: true, release })),
      enterMaintenance: vi.fn(async () => ({
        provesNoLiveRestore: true,
        release: vi.fn(async () => undefined),
      })),
    }
    const app = express()
    app.use((req, _response, next) => {
      req.pool = { query: vi.fn(async () => ({ rows: [], rowCount: 0 })) }
      Object.defineProperty(req, 'session', {
        configurable: true,
        value: {
          destroy(callback: (error?: unknown) => void) {
            finishDestroy = callback
            destroyStarted.resolve()
          },
        },
      })
      next()
    })
    app.use(rejectMutatingRoutesDuringRestore(barrier))
    app.use('/api', createAuthRoutes('test-secret', 'off'))

    const server = await createListeningTestServer(app)
    const responsePromise = request(server).post('/api/auth/logout').send({}).then((response) => response)
    await destroyStarted.promise
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(release).not.toHaveBeenCalled()

    finishDestroy?.()
    await expect(responsePromise).resolves.toMatchObject({ status: 200, body: { ok: true } })
    await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1))
  })

})
