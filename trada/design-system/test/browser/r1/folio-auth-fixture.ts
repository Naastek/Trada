/** Isolated Folio read-model HTTP/SQLite with real local PassAuth module verification. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdir, readFile, rename } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import express from 'express'
import { createReadModelFixture } from '../../../../../backend/apps/folio/scripts/fixtures/readModel.ts'
import { createReadModelHttpService } from '../../../../../backend/apps/folio/server/readModelHttp.ts'
import { createApp } from '../../../../../backend/apps/folio/server/createApp.ts'
import { portFree, sha256 } from '../acceptance/runtime.mjs'

export async function startAuthenticatedFolioFixture(run: any, backend: { origin: string }) {
  const passAuth = new URL(backend.origin)
  assert.equal(passAuth.protocol, 'http:', 'Fixture PassAuth must be local HTTP')
  assert.equal(passAuth.hostname, '127.0.0.1', 'Fixture PassAuth must listen on loopback')
  assert.equal(passAuth.pathname, '/', 'PassAuth origin must not include a path')
  assert.equal(passAuth.search, '', 'PassAuth origin must not include a query')
  assert.equal(passAuth.hash, '', 'PassAuth origin must not include a fragment')

  const fixture = createReadModelFixture()
  const app = express()
  const listener = createServer(app)
  const resource: any = {
    kind: 'synthetic-folio-http-sqlite', pid: process.pid, port: null,
    closed: false, dataPreserved: false, authentication: 'real-local-PassAuth',
    storage: 'isolated synthetic read-model SQLite; no external Feishu transport',
  }
  const close = run.own(resource, async (record: any) => {
    if (listener.listening) await new Promise<void>((done, reject) => {
      listener.close(error => error ? reject(error) : done())
      listener.closeAllConnections()
    })
    fixture.repository.close()
    const destination = resolve(run.output, 'data', 'folio-auth-fixture')
    await mkdir(resolve(run.output, 'data'), { recursive: true })
    try {
      await rename(fixture.directory, destination)
      record.retainedDirectory = relative(run.output, destination)
    } catch (error: any) {
      // Preserve the closed original database if the receipt lives on another filesystem.
      if (error.code !== 'EXDEV') throw error
      record.retainedDirectory = fixture.directory
      record.retentionNote = 'Output is on another filesystem; original SQLite retained in its temporary directory.'
    }
    record.databaseSha256 = sha256(await readFile(resolve(run.output, record.retainedDirectory, 'folio.sqlite')))
    record.dataPreserved = true
    if (record.port) {
      record.portReleased = await portFree(record.port)
      assert.equal(record.portReleased, true)
    }
  })

  try {
    for (let index = 2; index <= 60; index++) {
      fixture.source.groups.push({ record_id: `rec_group_${index}`, fields: {
        编号: `QA-G${String(index).padStart(2, '0')}`,
        集团名称: `QA ${index === 30 ? '长名称的只读资料与特殊字符 A&B ' : ''}集团 ${index}`,
        集团类型: '集团', 往来角色: ['客户'], 资料状态: index === 4 ? '停用' : '使用中',
      } })
    }
    const readModel = createReadModelHttpService(fixture.repository, fixture.client)
    await readModel.run()
    app.use((request, response, next) => {
      if (request.method !== 'GET') {
        response.status(405).json({ message: 'Synthetic pilot HTTP is read-only' })
        return
      }
      next()
    })
    const folio = createApp(fixture.repository, {
      readModel,
      platformAuthMode: 'required',
      // The verifier appends /internal/passauth/module-access/folio to this origin.
      platformAuthVerifyUrl: passAuth.origin,
      platformSessionCookieName: 'passauth_session',
    })
    app.use('/trada/folio', folio)
    app.use(folio)
    listener.listen(0, '127.0.0.1')
    await once(listener, 'listening')
    const address = listener.address()
    assert.ok(address && typeof address !== 'string')
    resource.port = address.port
    resource.syntheticTransportRequests = fixture.requests.map(({ path, method }) => ({ path, method }))
    await run.save()
    return { origin: `http://127.0.0.1:${address.port}`, close }
  } catch (error) {
    await close()
    throw error
  }
}
