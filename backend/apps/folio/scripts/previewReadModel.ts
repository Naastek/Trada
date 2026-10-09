/** Local synthetic preview; no dotenv, real Feishu transport, or production index. */
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { createReadModelFixture } from './fixtures/readModel.js'
import { createReadModelHttpService } from '../server/readModelHttp.js'
import { createApp } from '../server/createApp.js'

const port = Number(process.argv[2] ?? 15317)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid loopback port')
const fixture = createReadModelFixture()
const readModel = createReadModelHttpService(fixture.repository, fixture.client)
const app = express()
const server = createServer(app)
let closing = false
async function close() {
  if (closing) return
  closing = true
  if (server.listening) await new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeIdleConnections() })
  fixture.close()
  console.log('CLEANUP: preview listener and synthetic database removed')
}
try {
  await readModel.run()
  app.use('/trada/folio', createApp(fixture.repository, { readModel, authOverride: { authUserId: 'qa-read-model-admin', username: 'qa-read-model-admin', displayName: 'QA 演示账号', isPlatformAdmin: true, canEdit: true } }))
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  console.log(JSON.stringify({ pid: process.pid, port: (server.address() as AddressInfo).port, database: fixture.path, fixture: 'synthetic-only', mode: 'read-model-preview' }))
  process.once('SIGINT', () => { void close().catch(error => { console.error(error); process.exitCode = 1 }) })
  process.once('SIGTERM', () => { void close().catch(error => { console.error(error); process.exitCode = 1 }) })
} catch (error) { await close(); throw error }
