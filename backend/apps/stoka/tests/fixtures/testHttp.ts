import http, { type RequestListener } from 'node:http'

const openServers = new Set<http.Server>()
const pendingCloses = new Map<http.Server, Promise<void>>()

export function closeTestServer(server: http.Server): Promise<void> {
  const pending = pendingCloses.get(server)
  if (pending) return pending
  if (!server.listening) {
    openServers.delete(server)
    return Promise.resolve()
  }
  const closed = new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') reject(error)
      else resolve()
    })
  }).then(() => {
    openServers.delete(server)
  }, error => {
    if (!server.listening) openServers.delete(server)
    throw error
  }).finally(() => pendingCloses.delete(server))
  pendingCloses.set(server, closed)
  return closed
}

export async function cleanupTestServers() {
  const results = await Promise.allSettled([...openServers].map(closeTestServer))
  const failures = results.filter(result => result.status === 'rejected').map(result => result.reason)
  if (failures.length) throw new AggregateError(failures, 'Failed to close Stoka test servers')
}

export async function createListeningTestServer(app: RequestListener) {
  const server = http.createServer(app)
  openServers.add(server)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  return server
}
