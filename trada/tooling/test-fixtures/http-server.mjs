import { createServer, Server } from 'node:http'

// Each test file owns its registry. Existing IPv4 servers keep their original
// owner; Express functions receive a private listener and explicit cleanup.
export function createTestServerRegistry() {
  const byApp = new WeakMap()
  const entries = new Set()

  function listen(app) {
    if (app instanceof Server) {
      const address = app.address()
      if (!address || typeof address === 'string' || address.address !== '127.0.0.1') {
        return Promise.reject(new Error('Existing test servers must already listen on 127.0.0.1'))
      }
      return Promise.resolve(app)
    }
    if (typeof app !== 'function') return Promise.reject(new TypeError('Expected an HTTP request listener or an owned IPv4 server'))
    const existing = byApp.get(app)
    if (existing?.closing) return Promise.reject(new Error('Test HTTP server is closing'))
    if (existing) return existing.startup
    const server = createServer(app)
    const entry = { app, server, startup: undefined, closing: undefined }
    entries.add(entry)
    byApp.set(app, entry)
    entry.startup = new Promise((resolve, reject) => {
      const fail = error => {
        server.off('listening', ready)
        server.off('error', fail)
        entries.delete(entry)
        byApp.delete(app)
        reject(error)
      }
      const ready = () => { server.off('error', fail); resolve(server) }
      server.once('error', fail)
      server.once('listening', ready)
      try { server.listen(0, '127.0.0.1') } catch (error) { fail(error) }
    })
    return entry.startup
  }

  function close(entry) {
    if (entry.closing) return entry.closing
    entry.closing = (async () => {
      try { await entry.startup } catch { return }
      if (entry.server.listening) {
        await new Promise((resolve, reject) => entry.server.close(error => {
          if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error)
          else resolve()
        }))
      }
      entries.delete(entry)
      byApp.delete(entry.app)
    })().finally(() => { entry.closing = undefined })
    return entry.closing
  }

  async function closeAll() {
    const results = await Promise.allSettled([...entries].map(close))
    const errors = results.filter(result => result.status === 'rejected').map(result => result.reason)
    if (errors.length) throw new AggregateError(errors, 'Failed to close test HTTP servers')
  }
  return { listen, closeAll }
}
