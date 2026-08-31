import express from 'express'
import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'

import { createTestServerRegistry } from './testServer'

describe('FormDesk test server registry', () => {
  const servers = createTestServerRegistry()

  afterEach(async () => {
    await servers.closeAll()
  })

  it('reuses a loopback server for one FormDesk test app and closes it before cleanup', async () => {
    const app = express().get('/health', (_request, response) => response.json({ ok: true }))
    const [server, repeatedServer] = await Promise.all([servers.listen(app), servers.listen(app)])

    expect(repeatedServer).toBe(server)
    expect(server.address()).toMatchObject({ address: '127.0.0.1' })
    await request(server).get('/health').expect(200, { ok: true })

    await servers.closeAll()
    expect(server.listening).toBe(false)
  })

  it('waits for a pending loopback startup before closing the server', async () => {
    const app = express().get('/health', (_request, response) => response.json({ ok: true }))
    const startup = servers.listen(app)

    await servers.closeAll()

    const server = await startup
    expect(server.listening).toBe(false)
  })
})
