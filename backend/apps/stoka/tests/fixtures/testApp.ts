import { createApp } from '../../server/createApp'
import { createTestPool } from './testDb'
import { afterEach } from 'vitest'
import http from 'node:http'

const openServers = new Set<http.Server>()

function listen(server: http.Server) {
  return new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
}

afterEach(async () => {
  const servers = [...openServers]
  openServers.clear()
  await Promise.all(servers.map((server) => new Promise<void>((resolve, reject) => {
    if (!server.listening) {
      resolve()
      return
    }
    server.close((error) => {
      if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') {
        reject(error)
        return
      }
      resolve()
    })
  })))
})

export async function createListeningTestServer(app: ReturnType<typeof createApp>) {
  const server = http.createServer(app)
  openServers.add(server)
  await listen(server)
  return server
}

export async function createSeededTestApp() {
  const pool = await createTestPool(true)
  const app = await createListeningTestServer(createApp({ pool, useMemorySession: true }))
  return { app, pool }
}
