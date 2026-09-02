import { createServer, type Server } from 'node:http'

import type { Express } from 'express'

function closeServer(server: Server): Promise<void> {
  if (!server.listening) return Promise.resolve()

  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') {
        reject(error)
        return
      }
      resolve()
    })
  })
}

export interface TestServerRegistry {
  listen(app: Express): Promise<Server>
  closeAll(): Promise<void>
}

export function createTestServerRegistry(): TestServerRegistry {
  const startupByApp = new WeakMap<Express, Promise<Server>>()
  const servers = new Set<Server>()
  const appByServer = new Map<Server, Express>()

  return {
    listen(app) {
      const existing = startupByApp.get(app)
      if (existing) return existing

      const server = createServer(app)
      let resolveStartup!: (server: Server) => void
      let rejectStartup!: (error: Error) => void
      const startup = new Promise<Server>((resolve, reject) => {
        resolveStartup = resolve
        rejectStartup = reject
      })
      startupByApp.set(app, startup)

      const fail = (error: Error) => {
        server.off('listening', ready)
        server.off('error', fail)
        servers.delete(server)
        appByServer.delete(server)
        startupByApp.delete(app)
        rejectStartup(error)
      }
      const ready = () => {
        server.off('error', fail)
        resolveStartup(server)
      }

      servers.add(server)
      appByServer.set(server, app)
      server.once('error', fail)
      server.once('listening', ready)
      try {
        server.listen(0, '127.0.0.1')
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)))
      }

      return startup
    },

    async closeAll() {
      const closing = [...servers].map(async (server) => {
        const app = appByServer.get(server)
        const startup = app ? startupByApp.get(app) : undefined

        try {
          await startup
        } catch {
          // A failed startup already removed its registry entries in fail().
        }

        servers.delete(server)
        appByServer.delete(server)
        if (app) startupByApp.delete(app)
        await closeServer(server)
      })

      await Promise.all(closing)
    },
  }
}
