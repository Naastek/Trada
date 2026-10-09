/** Loopback-only acceptance; never loads index.ts, dotenv, or the legacy sync writer. */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { createReadModelFixture, createSyntheticProjectionConsumer } from './fixtures/readModel.js'
import { createConsumerRoutes } from '../server/consumerRoutes.js'
import { prepareProjectionService } from '../server/projectionService.js'
import { createReadModelService } from '../server/readModelService.js'
import { HttpError } from '../server/httpError.js'

async function main() {
  const fixture = createReadModelFixture()
  const app = express()
  const server = createServer(app)
  let projection: ReturnType<typeof prepareProjectionService> | undefined
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    console.log(JSON.stringify({ pid: process.pid, cwd: process.cwd(), origin, fixture: 'synthetic-only', temporaryDatabase: fixture.path }))
    const consumer = createSyntheticProjectionConsumer(origin)
    const localFetch: typeof fetch = async (input, init = {}) => {
      assert.equal(new URL(String(input)).origin, origin, 'Only this ephemeral loopback server may receive HTTP requests')
      return fetch(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(5000) })
    }
    projection = prepareProjectionService(fixture.path, fixture.repository, consumer.config, localFetch)
    const model = createReadModelService(fixture.repository, fixture.client, { mode: 'isolated', projection })
    app.use(express.json({ limit: '128kb' }))
    app.use('/internal/folio/projections', async (req, res, next) => {
      try {
        const response = await consumer.fetcher(`${origin}${req.originalUrl}`, {
          method: req.method,
          headers: { 'x-folio-service-token': req.get('x-folio-service-token') ?? '' },
          ...(req.method !== 'GET' ? { body: JSON.stringify(req.body) } : {}),
        })
        res.status(response.status).type('application/json').send(await response.text())
      } catch (error) { next(error) }
    })
    app.use('/internal/consumers', createConsumerRoutes(fixture.repository, projection, consumer.config, localFetch))
    // These routes exist only in this ephemeral synthetic acceptance process.
    app.post('/qa/collect', async (_req, res, next) => { try { res.json(await model.run()) } catch (error) { next(error) } })
    app.post('/qa/retry-projection', async (_req, res, next) => { try { res.json(await model.retryProjection()) } catch (error) { next(error) } })
    app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    void next
      res.status(error instanceof HttpError ? error.status : 500).json({ message: error instanceof Error ? error.message : 'Synthetic acceptance error' })
    })
    const collect = async () => {
      const response = await localFetch(`${origin}/qa/collect`, { method: 'POST' })
      assert.equal(response.status, 200)
      return await response.json() as Awaited<ReturnType<typeof model.run>>
    }
    const headers = { 'x-folio-service-token': consumer.config.formdesk.token, 'content-type': 'application/json' }
    assert.equal((await collect()).batch.status, 'published')
    assert.equal((await localFetch(`${origin}/internal/consumers/formdesk/catalog`)).status, 401)
    const response = await localFetch(`${origin}/internal/consumers/formdesk/catalog`, { headers })
    assert.equal(response.status, 200)
    const catalog = await response.json() as { records: Array<{ id: string; kind: string; availability: string }> }
    assert.equal(catalog.records.length, 5)
    const group = fixture.repository.findRecordByExternalId('groups', 'rec_group')!
    const binding = { sourceTable: 'customers', sourceRecordId: 'qa-customer', fields: { name: 'QA 集团' }, fieldBindings: { name: { recordId: group.id, fieldName: '集团名称' } }, recordVersions: { [group.id]: group.version } }
    const bind = await localFetch(`${origin}/internal/consumers/formdesk/bindings`, { method: 'POST', headers, body: JSON.stringify(binding) })
    assert.equal(bind.status, 201, await bind.text())
    console.log('PASS loopback consumer catalog/auth/binding: 5 records, stable source mapping')

    fixture.source.groups[0]!.fields['集团名称'] = 'QA HTTP 更新'
    assert.equal((await collect()).projection.status, 'succeeded')
    assert.equal(consumer.state.fields.name, 'QA HTTP 更新')
    assert.equal(consumer.state.fields.shortName, '业务简称不受管')
    const changed = consumer.requests.find(item => item.method === 'PUT')!
    assert.deepEqual(changed.body?.expected, { name: 'QA 集团' })
    assert.deepEqual(changed.body?.fields, { name: 'QA HTTP 更新' })
    console.log('PASS HTTP projection compare-and-swap: bound name updated; business field preserved')

    consumer.state.failRead = true
    fixture.source.groups[0]!.fields['集团名称'] = 'QA HTTP 重试'
    const failedProjection = await collect()
    assert.equal(failedProjection.batch.status, 'published')
    assert.equal(failedProjection.projection.status, 'failed')
    consumer.state.failRead = false
    consumer.state.loseNextReceipt = true
    const reads = fixture.requests.length
    const retry = await localFetch(`${origin}/qa/retry-projection`, { method: 'POST' })
    assert.equal(retry.status, 200)
    assert.equal((await retry.json() as { status: string }).status, 'succeeded')
    assert.equal(consumer.state.fields.name, 'QA HTTP 重试')
    assert.equal(fixture.requests.length, reads)
    console.log('PASS HTTP projection retry: published revision retained; lost receipt resolved by readback; no recollection')

    fixture.source.groups[0]!.fields['集团名称'] = ''
    const invalid = await localFetch(`${origin}/qa/collect`, { method: 'POST' })
    assert.equal(invalid.status, 422)
    assert.equal(model.status()?.status, 'failed')
    assert.equal(consumer.state.availability, 'archived')
    assert.equal(consumer.state.fields.name, 'QA HTTP 重试')
    fixture.source.groups[0]!.fields['集团名称'] = 'QA HTTP 重试'
    assert.equal((await collect()).projection.status, 'succeeded')
    assert.equal(consumer.state.availability, 'available')
    console.log('PASS rejected snapshot: fields retained; protective archival projected; valid recollection restores selection')

    fixture.source.groups = []
    fixture.source.entities[0]!.fields['所属集团'] = []
    fixture.source.locations[0]!.fields['所属集团'] = []
    assert.equal((await collect()).projection.status, 'succeeded')
    assert.equal(consumer.state.availability, 'archived')
    assert.equal(fixture.repository.getRecord('groups', group.id).availability, 'archived')
    assert.equal(fixture.repository.listSourceMappings()[0]!.recordId, group.id)
    assert.ok(fixture.requests.every(item => item.method === 'GET' || item.path === '/open-apis/auth/v3/tenant_access_token/internal' && item.method === 'POST'))
    console.log('PASS confirmed deletion: identity/history retained; consumer archived; Feishu business requests GET-only')
  } finally {
    try {
      if (server.listening) await new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeIdleConnections() })
    } finally {
      try { projection?.close() } finally { fixture.close() }
    }
    assert.equal(server.listening, false)
    assert.equal(existsSync(fixture.directory), false)
    console.log('CLEANUP verified: loopback listener closed; temporary SQLite directory removed')
  }
}
await main()
