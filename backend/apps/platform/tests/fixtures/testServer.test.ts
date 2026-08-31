import express from 'express'
import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'

import { createTestServerRegistry } from './testServer'

describe('Platform test server registry', () => {
  const servers = createTestServerRegistry()

  afterEach(async () => {
    await servers.closeAll()
  })

  it('reuses one listening loopback server per Express app and closes it deterministically', async () => {
    const firstApp = express().get('/health', (_request, response) => response.json({ ok: true }))
    const secondApp = express().get('/health', (_request, response) => response.json({ ok: true }))

    const [firstServer, repeatedServer, secondServer] = await Promise.all([
      servers.listen(firstApp),
      servers.listen(firstApp),
      servers.listen(secondApp),
    ])

    expect(repeatedServer).toBe(firstServer)
    expect(secondServer).not.toBe(firstServer)
    expect(firstServer.address()).toMatchObject({ address: '127.0.0.1' })

    await request(firstServer).get('/health').expect(200, { ok: true })
    await request(firstServer).get('/health').expect(200, { ok: true })
    expect(firstServer.listening).toBe(true)

    await servers.closeAll()
    expect(firstServer.listening).toBe(false)
    expect(secondServer.listening).toBe(false)
  })

  it('waits for pending loopback startup before closing the server', async () => {
    const app = express().get('/health', (_request, response) => response.json({ ok: true }))
    const startup = servers.listen(app)

    await servers.closeAll()

    const server = await startup
    expect(server.listening).toBe(false)
  })
})
