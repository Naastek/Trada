import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import express from 'express'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import request from 'supertest'
import { afterEach, expect, it } from 'vitest'

import { createRepository } from './repository.js'
import { createVersionRoutes } from './versionRoutes.js'
import { HttpError } from './httpError.js'

const httpServers = createTestServerRegistry()

const cleanups: Array<() => void> = []
afterEach(async () => {
  try { await httpServers.closeAll() } finally { cleanups.splice(0).reverse().forEach((cleanup) => cleanup()) }
})

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'folio-version-routes-'))
  const repository = createRepository(join(directory, 'folio.sqlite'))
  const initial = repository.createRecord({ kind: 'products', fields: { 产品名称: '旧名称', 品牌: '不应泄露' }, actorAuthUserId: 'test' })
  const current = repository.updateRecord({ kind: 'products', id: initial.id, expectedVersion: initial.version, fields: { 产品名称: '新名称', 品牌: '仍不应泄露', 资料状态: '使用中' }, actorAuthUserId: 'test' })
  const config = { richer: { baseUrl: 'http://127.0.0.1:8795', token: 'test-richer-only' } }
  const app = express()
  app.use('/internal/consumers', createVersionRoutes(repository, config))
  app.use((error: unknown, _request: express.Request, response: express.Response, next: express.NextFunction) => { void next; response.status(error instanceof HttpError ? error.status : 500).json({ message: error instanceof Error ? error.message : 'error' }) })
  cleanups.push(() => { repository.close(); rmSync(directory, { recursive: true, force: true }) })
  return { app, initial, current, config, repository }
}

it('returns the current immutable revision with current metadata and only the caller allowlist', async () => {
  const f = fixture()
  const result = await request(await httpServers.listen(f.app)).get(`/internal/consumers/richer/records/products/${f.current.id}/revisions/latest`).set('x-folio-service-token', f.config.richer.token).expect(200)
  expect(result.body.version).toBe(f.current.version)
  expect(result.body).toMatchObject({ recordId: f.current.id, kind: 'products', fields: { 产品名称: '新名称' }, metadataCompleteness: 'current', availability: 'available' })
  expect(result.body.fields).toMatchObject({ 品牌: '仍不应泄露' })
  expect(result.body).not.toHaveProperty('actorAuthUserId')
})

it('resolves an exact historical revision without borrowing current fields or metadata', async () => {
  const f = fixture()
  const result = await request(await httpServers.listen(f.app)).get(`/internal/consumers/richer/records/products/${f.initial.id}/revisions/${f.initial.version}`).set('x-folio-service-token', f.config.richer.token).expect(200)
  expect(result.body).toMatchObject({ recordId: f.initial.id, version: f.initial.version, fields: { 产品名称: '旧名称' }, code: null, availability: 'available', metadataCompleteness: 'full' })
  expect(result.body.fields).toMatchObject({ 品牌: '不应泄露' })
})

it('marks historical metadata absent from a legacy snapshot rather than reading current values', async () => {
  const f = fixture()
  const legacyRepository = {
    ...f.repository,
    listRecordRevisions: (kind: 'products', id: string) => f.repository.listRecordRevisions(kind, id).map((revision) => {
      const legacy = { ...revision }
      delete legacy.code
      delete legacy.availability
      return legacy
    }),
  }
  const app = express()
  app.use('/internal/consumers', createVersionRoutes(legacyRepository, f.config))
  app.use((error: unknown, _request: express.Request, response: express.Response, next: express.NextFunction) => { void next; response.status(error instanceof HttpError ? error.status : 500).json({ message: error instanceof Error ? error.message : 'error' }) })
  const result = await request(await httpServers.listen(app)).get(`/internal/consumers/richer/records/products/${f.initial.id}/revisions/${f.initial.version}`).set('x-folio-service-token', f.config.richer.token).expect(200)
  expect(result.body).toMatchObject({ code: null, availability: null, metadataCompleteness: 'legacy-partial' })
})

it('fails closed for unauthorized apps, invalid kinds, and absent exact versions', async () => {
  const denied = fixture()
  await request(await httpServers.listen(denied.app)).get(`/internal/consumers/richer/records/products/${denied.current.id}/revisions/latest`).expect(401)
  const f = fixture()
  const authorization = { 'x-folio-service-token': f.config.richer.token }
  await request(await httpServers.listen(f.app)).get(`/internal/consumers/richer/records/unknown/${f.current.id}/revisions/latest`).set(authorization).expect(404)
  await request(await httpServers.listen(f.app)).get(`/internal/consumers/richer/records/products/${f.current.id}/revisions/999`).set(authorization).expect(404)
})

it('keeps retired membership records outside the consumer catalog boundary', async () => {
  const f = fixture()
  const archivedRepository = { ...f.repository,
    listRecordRevisions: () => [{recordId:'legacy-membership',version:1,fields:{所属集团:['private-group']},externalId:null,source:'legacy',actorAuthUserId:'system',createdAt:'2020-01-01T00:00:00Z'}],
    getRecord: () => ({...f.current,id:'legacy-membership',kind:'memberships' as const,version:1}),
  }
  const app = express()
  app.use('/internal/consumers', createVersionRoutes(archivedRepository,f.config))
  app.use((error: unknown, _request: express.Request, response: express.Response, next: express.NextFunction) => { void next; response.status(error instanceof HttpError ? error.status : 500).json({message:'拒绝读取'}) })
  await request(await httpServers.listen(app)).get('/internal/consumers/richer/records/memberships/legacy-membership/revisions/1').set('x-folio-service-token',f.config.richer.token).expect(404)
})
