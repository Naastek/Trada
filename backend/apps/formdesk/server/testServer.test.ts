import { once } from 'node:events'
import type { Server } from 'node:http'
import express from 'express'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createTestServerRegistry } from './testServer'

describe('FormDesk test server registry', () => {
  const servers = createTestServerRegistry()
  const openedServers: Server[] = []

  async function listen(app: express.Express) {
    const server = await servers.listen(app)
    openedServers.push(server)
    return server
  }

  afterEach(async () => {
    await servers.closeAll()
    for (const server of openedServers.splice(0)) {
      expect(server.listening).toBe(false)
      expect(server.address()).toBeNull()
    }
  })

  it('reuses a loopback server for one FormDesk test app and closes it before cleanup', async () => {
    const app = express().get('/health', (_request, response) => response.json({ ok: true }))
    const [server, repeatedServer] = await Promise.all([listen(app), listen(app)])

    expect(repeatedServer).toBe(server)
    expect(server.address()).toMatchObject({ address: '127.0.0.1' })
    await request(server).get('/health').expect(200, { ok: true })

    await servers.closeAll()
    expect(server.listening).toBe(false)
  })

  it('waits for a pending loopback startup before closing the server', async () => {
    const app = express().get('/health', (_request, response) => response.json({ ok: true }))
    const startup = listen(app)

    await servers.closeAll()

    const server = await startup
    expect(server.listening).toBe(false)
  })

  it('closes an unused Supertest request listener in afterEach', async () => {
    const server = await listen(express())
    // Constructing a request must not create another, unowned listener, even
    // when a test exits before awaiting the request.
    request(server).get('/never-sent')
    expect(server.listening).toBe(true)
  })

  it('keeps registries isolated and can reopen an app after cleanup', async () => {
    const otherServers = createTestServerRegistry()
    const app = express().get('/health', (_request, response) => response.json({ ok: true }))
    const first = await listen(app)
    const other = await otherServers.listen(app)
    try {
      expect(other.address()).not.toEqual(first.address())
      await servers.closeAll()
      expect(first.address()).toBeNull()
      await request(other).get('/health').expect(200, { ok: true })
      const reopened = await listen(app)
      expect(reopened).not.toBe(first)
      await request(reopened).get('/health').expect(200, { ok: true })
    } finally {
      await otherServers.closeAll()
    }
    expect(other.address()).toBeNull()
  })

  it('drains an active request and rejects reuse while closing', async () => {
    let receive!: (response: express.Response) => void
    const received = new Promise<express.Response>((resolve) => { receive = resolve })
    const app = express().get('/pending', (_request, response) => receive(response))
    const server = await listen(app)
    const response = request(server).get('/pending').expect(200, 'finished').then((result) => result)
    const pending = await received
    const closeEvent = once(server, 'close')
    const closing = servers.closeAll()
    try {
      await expect(servers.listen(app)).rejects.toThrow('closing')
    } finally {
      pending.end('finished')
      await response
      await closing
      await closeEvent
    }
    expect(server.address()).toBeNull()
  })

  it('shares an in-progress close operation between cleanup callers', async () => {
    const server = await listen(express())
    const originalClose = server.close.bind(server)
    let finishClose!: () => void
    let reportClosed!: () => void
    const closed = new Promise<void>((resolve) => { reportClosed = resolve })
    const close = vi.spyOn(server, 'close').mockImplementation((callback) => {
      originalClose((error) => {
        finishClose = () => callback?.(error)
        reportClosed()
      })
      return server
    })
    let callbackFinished = false
    const first = servers.closeAll()
    await closed
    // The OS has closed the listener, but its cleanup callback is deliberately
    // held. A second caller must still wait for that same callback.
    const second = servers.closeAll().then(() => callbackFinished)
    try {
      // A real listening event lets the second cleanup run without a sleep.
      await listen(express())
    } finally {
      callbackFinished = true
      finishClose()
      await first
      close.mockRestore()
    }
    expect(await second).toBe(true)
  })

  it('retains a failed close for retry while closing the other listeners', async () => {
    const failed = await listen(express())
    const other = await listen(express())
    const close = vi.spyOn(failed, 'close').mockImplementation(() => {
      throw new Error('synthetic-close-failure')
    })
    try {
      await expect(servers.closeAll()).rejects.toThrow()
    } finally {
      close.mockRestore()
    }

    try {
      await servers.closeAll()
      expect(failed.listening).toBe(false)
      expect(other.listening).toBe(false)
    } finally {
      // Keep the regression safe even when the registry loses ownership.
      if (failed.listening) await new Promise<void>((resolve, reject) => {
        failed.close((error) => error ? reject(error) : resolve())
      })
    }
  })
})
