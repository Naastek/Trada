/** Real Stoka internal profile/role routes backed by isolated pg-mem (not PostgreSQL). */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import express from 'express'
import { newDb } from 'pg-mem'
import { schemaSql } from '../../../../../backend/apps/stoka/server/db/schemaSql.ts'
import { createPlatformAdminRoutes } from '../../../../../backend/apps/stoka/server/modules/platformAdminRoutes.ts'
import { portFree } from '../acceptance/runtime.mjs'

export async function startStokaFixture(run: any) {
  const database = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
  database.public.none(schemaSql)
  const { Pool } = database.adapters.createPg()
  const pool = new Pool()
  const token = randomBytes(32).toString('base64url')
  const app = express()
  app.use(express.json())
  app.use((request, _response, next) => { request.pool = pool; next() })
  app.use('/internal', createPlatformAdminRoutes(token))
  const listener = createServer(app)
  const resource: any = { kind: 'stoka-internal-http-pg-mem', pid: process.pid, port: null,
    closed: false, dataPreserved: false, storage: 'in-memory pg-mem; evidence is HTTP and row checks, not database file' }
  const close = run.own(resource, async (record: any) => {
    if (listener.listening) await new Promise<void>((done, reject) => {
      listener.close(error => error ? reject(error) : done()); listener.closeAllConnections()
    })
    await pool.end(); record.dataPreserved = false
    if (record.port) { record.portReleased = await portFree(record.port); assert.equal(record.portReleased, true) }
  })
  try {
    listener.listen(0, '127.0.0.1'); await once(listener, 'listening')
    const address = listener.address(); assert.ok(address && typeof address !== 'string')
    resource.port = address.port; await run.save()
    return { origin: `http://127.0.0.1:${address.port}`, baseUrl: `http://127.0.0.1:${address.port}/internal/platform`,
      token, pool, close }
  } catch (error) { await close(); throw error }
}
