/** Synthetic local HTTP/SQLite only. Never call fixture.close(), which deletes its database. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdir, readFile, rename } from 'node:fs/promises'
import { resolve, relative } from 'node:path'
import express from 'express'
import { createReadModelFixture } from '../../../../../backend/apps/folio/scripts/fixtures/readModel.ts'
import { createReadModelHttpService } from '../../../../../backend/apps/folio/server/readModelHttp.ts'
import { createApp } from '../../../../../backend/apps/folio/server/createApp.ts'
import { portFree, sha256 } from './runtime.mjs'

export async function startFolioFixture(run: any) {
  const fixture = createReadModelFixture()
  const app = express(), server = createServer(app)
  const resource: any = { kind: 'synthetic-folio-http', pid: process.pid, closed: false, dataPreserved: false }
  const close = run.own(resource, async (record: any) => {
    if (server.listening) await new Promise<void>((resolveClose, reject) => { server.close(error => error ? reject(error) : resolveClose()); server.closeAllConnections() })
    fixture.repository.close()
    const destination = resolve(run.output, 'data', 'folio-fixture')
    await mkdir(resolve(run.output, 'data'), { recursive: true })
    try { await rename(fixture.directory, destination); record.retainedDirectory = relative(run.output, destination) }
    catch (error: any) {
      // Cross-device output must never cause data deletion. Keep the original closed database.
      if (error.code !== 'EXDEV') throw error
      record.retainedDirectory = fixture.directory
      record.retentionNote = 'Output is on another filesystem; original synthetic database retained in its temporary directory.'
    }
    const database = resolve(run.output, record.retainedDirectory, 'folio.sqlite')
    record.databaseSha256 = sha256(await readFile(database)); record.dataPreserved = true
    if (record.port) { record.portReleased = await portFree(record.port); assert.equal(record.portReleased, true) }
  })
  try {
    for (let index = 2; index <= 60; index++) fixture.source.groups.push({ record_id: `rec_group_${index}`, fields: {
      编号: `QA-G${String(index).padStart(2, '0')}`, 集团名称: `QA ${index === 30 ? '长名称的只读资料与特殊字符 A&B ' : ''}集团 ${index}`,
      集团类型: '集团', 往来角色: ['客户'], 资料状态: index === 4 ? '停用' : '使用中',
    } })
    const readModel = createReadModelHttpService(fixture.repository, fixture.client)
    await readModel.run()
    const actor = { authUserId: 'qa-ds-reader', username: 'qa-ds-reader', displayName: 'QA 只读样例', isPlatformAdmin: false, canEdit: false }
    app.use((request, response, next) => {
      if (request.method !== 'GET') { response.status(405).json({ message: 'Synthetic pilot HTTP is read-only' }); return }
      next()
    })
    app.get(['/api/auth/me', '/trada/passauth/api/auth/me'], (_request, response) => response.json({ account: { ...actor, id: actor.authUserId, modules: ['folio', 'richer'], mustChangePassword: false } }))
    const folio = createApp(fixture.repository, { readModel, authOverride: actor })
    app.use('/trada/folio', folio); app.use(folio)
    server.listen(0, '127.0.0.1'); await once(server, 'listening')
    const address = server.address(); assert.ok(address && typeof address !== 'string')
    resource.port = address.port
    resource.authentication = 'Synthetic authOverride; no real PassAuth/RBAC proof'
    resource.syntheticTransportRequests = fixture.requests.map(({ path, method }) => ({ path, method }))
    await run.save()
    return { origin: `http://127.0.0.1:${address.port}`, close }
  } catch (error) { await close(); throw error }
}
