import request from 'supertest'
import type { Server } from 'node:http'
import { once } from 'node:events'
import { afterEach, beforeEach, describe, it } from 'vitest'

import { createApp } from './createApp.js'

describe("资料中心 health-only service", () => {
  let server: Server

  beforeEach(async () => {
    server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
  })

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve())
      server.closeAllConnections()
    })
  })

  it('reports disabled runtime metadata without exposing a business API', async () => {
    await request(server).get('/api/health').expect(200, {
      status: 'ok',
      app: 'folio',
      runtimeEnabled: false,
    })
    await request(server).post('/api/business').expect(404)
    await request(server).get('/api/entities').expect(404)
    await request(server).post('/api/source-mappings').send({}).expect(404)
  })
})
