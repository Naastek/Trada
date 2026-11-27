import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlatformModuleAccessError } from '@trada/shared/moduleAccess'

import { createApp } from './createApp.js'
import { createRepository } from './repository.js'

const httpServers = createTestServerRegistry()

const actor = { authUserId: 'user-1', username: 'tester', displayName: '测试员', isPlatformAdmin: false }
const template = {
  fields: [
    { id: 'title', kind: 'title', label: '标题', value: '样品', defaultValue: '样品' },
    { id: 'company', kind: 'company', label: '公司', value: '示例主体', defaultValue: '示例主体', sourceId: 'entity-1', sourceVersion: 2, defaultSourceId: 'entity-1', defaultSourceVersion: 2 },
  ],
  layout: { width: 80, height: 50, scale: 100, gap: 2, margin: 10, copies: 4, fillPage: true, landscape: false },
  expiry: { mode: 'duration', amount: 30, unit: 'days', date: '' },
}

describe('Label API', () => {
  const repositories: ReturnType<typeof createRepository>[] = []
  function repository() { const value = createRepository(':memory:'); repositories.push(value); return value }
  afterEach(async () => {
    try { await httpServers.closeAll() } finally { while (repositories.length) repositories.pop()?.close() }
  })

  it('keeps health public and protects business routes', async () => {
    const app = createApp(repository())
    const health = await request(await httpServers.listen(app)).get('/api/health').expect(200)
    expect(health.body).toEqual({ status: 'ok', app: 'label', runtimeEnabled: true })
    await request(await httpServers.listen(app)).get('/api/template').expect(401)
  })

  it('uses the PassAuth grant response rather than trusting request identity', async () => {
    const verifyPlatformAccess = vi.fn(async () => ({ accountId: 'verified-user', username: 'verified', displayName: '已验证', moduleKey: 'label' as const, isPlatformAdmin: false }))
    const app = createApp(repository(), { verifyPlatformAccess })
    const response = await request(await httpServers.listen(app)).get('/api/bootstrap').set('Cookie', 'passauth_session=opaque-session').expect(200)
    expect(verifyPlatformAccess).toHaveBeenCalledWith(expect.objectContaining({ moduleKey: 'label', sessionToken: 'opaque-session' }))
    expect(response.body.actor.authUserId).toBe('verified-user')
  })

  it('rejects an account without the Label grant', async () => {
    const verifyPlatformAccess = vi.fn(async () => { throw new PlatformModuleAccessError(403, '尚未开通 Label') })
    const app = createApp(repository(), { verifyPlatformAccess })
    await request(await httpServers.listen(app)).get('/api/template').set('Cookie', 'passauth_session=opaque-session').expect(403)
    expect(verifyPlatformAccess).toHaveBeenCalledOnce()
  })

  it('isolates templates by verified user, including administrators', async () => {
    const store = repository()
    const first = createApp(store, { authOverride: actor })
    await request(await httpServers.listen(first)).get('/api/template').expect(200, { template: null, version: 0 })
    const saved = await request(await httpServers.listen(first)).put('/api/template').send({ template, version: 0 })
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    expect(saved.body.version).toBe(1)
    expect(saved.body.template.fields[1].defaultSourceVersion).toBe(2)
    const other = createApp(store, { authOverride: { ...actor, authUserId: 'admin-1', isPlatformAdmin: true } })
    await request(await httpServers.listen(other)).get('/api/template').expect(200, { template: null, version: 0 })
    await request(await httpServers.listen(first)).get('/api/template').expect(200, saved.body)
  })

  it('keeps legacy templates byte-compatible when optional multi-label fields are absent', async () => {
    const app = createApp(repository(), { authOverride: actor })
    const saved = await request(await httpServers.listen(app)).put('/api/template').send({ template, version: 0 }).expect(200)
    expect(saved.body).toEqual({ template, version: 1 })
    expect(Object.keys(saved.body.template.layout)).toEqual(Object.keys(template.layout))
  })

  it('accepts the explicit same-content mode without additional labels', async () => {
    const app = createApp(repository(), { authOverride: actor })
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, contentMode: 'same' }, version: 0 }).expect(200)
  })

  it('saves distinct labels with independently validated Folio fields and expiry dates', async () => {
    const app = createApp(repository(), { authOverride: actor })
    const mixed = {
      ...template,
      contentMode: 'different',
      layout: { ...template.layout, columns: 2, rows: 4, border: 'dashed' },
      additionalLabels: [
        {
          id: 'second',
          fields: [
            { id: 'production', kind: 'productionDate', label: '生产日期', value: '2026-09-23', defaultValue: '' },
            { id: 'manufacturer', kind: 'manufacturer', label: '生产商', value: '示例工厂', defaultValue: '示例工厂', sourceId: 'manufacturer-1', sourceVersion: 3, defaultSourceId: 'manufacturer-1', defaultSourceVersion: 3 },
          ],
          expiry: { mode: 'date', amount: 1, unit: 'days', date: '2026-09-24' },
        },
        { id: 'third', fields: [{ id: 'custom', kind: 'custom', label: '备注', value: '冷藏', defaultValue: '' }], expiry: { mode: 'duration', amount: 7, unit: 'days', date: '' } },
      ],
    }
    const saved = await request(await httpServers.listen(app)).put('/api/template').send({ template: mixed, version: 0 }).expect(200)
    expect(saved.body.template).toEqual(mixed)
  })

  it('rejects stale writes and invalid payloads without changing the saved template', async () => {
    const app = createApp(repository(), { authOverride: actor })
    const saved = await request(await httpServers.listen(app)).put('/api/template').send({ template, version: 0 })
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, fields: [] }, version: 0 }).expect(409)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, layout: { ...template.layout, width: 19 } }, version: 1 }).expect(400)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, fields: [{ ...template.fields[0], value: 'x'.repeat(2001) }] }, version: 1 }).expect(400)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, fields: [template.fields[0], template.fields[0]] }, version: 1 }).expect(400)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, expiry: { mode: 'date', amount: 12, unit: 'days', date: '2026-02-30' } }, version: 1 }).expect(400)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, expiry: { ...template.expiry, amount: 0 } }, version: 1 }).expect(400)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, fields: [...template.fields, { ...template.fields[0], id: 'new-title' }] }, version: 1 }).expect(400)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, fields: [...template.fields, { id: 'date', kind: 'productionDate', label: '生产日期', value: '2026-09-23', defaultValue: '' }], expiry: { mode: 'date', amount: 12, unit: 'days', date: '2026-09-22' } }, version: 1 }).expect(400)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, contentMode: 'mixed' }, version: 1 }).expect(400)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, layout: { ...template.layout, columns: 2 } }, version: 1 }).expect(400)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, layout: { ...template.layout, columns: 2.5, rows: 2 } }, version: 1 }).expect(400)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, layout: { ...template.layout, columns: 10, rows: 10, gap: 20, margin: 30 } }, version: 1 }).expect(400)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, layout: { ...template.layout, border: 'groove' } }, version: 1 }).expect(400)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, additionalLabels: [{ id: 'second', fields: [], expiry: { mode: 'date', amount: 1, unit: 'days', date: '2026-02-30' } }] }, version: 1 }).expect(400)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, additionalLabels: [{ id: 'second', fields: [{ ...template.fields[0], sourceId: 'folio-1', sourceVersion: 1 }], expiry: template.expiry }] }, version: 1 }).expect(400)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, additionalLabels: [{ id: 'second', fields: [], expiry: template.expiry }, { id: 'second', fields: [], expiry: template.expiry }] }, version: 1 }).expect(400)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, additionalLabels: [{ id: '', fields: [], expiry: template.expiry }] }, version: 1 }).expect(400)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, additionalLabels: [{ id: 'nested', fields: [], layout: template.layout, expiry: template.expiry }] }, version: 1 }).expect(400)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, additionalLabels: Array.from({ length: 50 }, (_, index) => ({ id: `label-${index}`, fields: [], expiry: template.expiry })) }, version: 1 }).expect(400)
    const current = await request(await httpServers.listen(app)).get('/api/template').expect(200)
    expect(current.body).toEqual({ template, version: 1 })
  })

  it('reads the narrow Folio catalog using a server-side token', async () => {
    const catalog = { entities: [{ id: 'entity-1', version: 2, code: 'FOL-E-000001', name: '示例主体', usage: ['公司'] }], contacts: [{ id: 'contact-1', version: 1, name: '测试员', phone: '13800000000', entityId: 'entity-1', entityVersion: 2 }] }
    const fetcher = vi.fn(async () => new Response(JSON.stringify(catalog), { status: 200 }))
    const app = createApp(repository(), { authOverride: actor, folio: { baseUrl: 'http://127.0.0.1:8797', token: 'private-test-token', fetcher } })
    await request(await httpServers.listen(app)).get('/api/catalog').expect(200, catalog)
    const [url, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit]
    expect(url.pathname).toBe('/internal/label/catalog')
    expect(new Headers(init.headers).get('x-folio-service-token')).toBe('private-test-token')
  })

  it('rejects malformed Folio rows before returning them to the browser', async () => {
    const malformed = { entities: [{ id: 'e1', version: 1, name: null, usage: [] }], contacts: [] }
    const fetcher = vi.fn(async () => new Response(JSON.stringify(malformed), { status: 200 }))
    const app = createApp(repository(), { authOverride: actor, folio: { baseUrl: 'http://127.0.0.1:8797', token: 'private-test-token', fetcher } })
    await request(await httpServers.listen(app)).get('/api/catalog').expect(502, { message: 'Folio 资料格式无效' })
  })

  it('accepts the full 40-field, 2000-character Chinese template limit', async () => {
    const app = createApp(repository(), { authOverride: actor })
    const fields = Array.from({ length: 40 }, (_, index) => ({ id: `custom-${index}`, kind: 'custom', label: `字段${index}`, value: '中'.repeat(2000), defaultValue: '文'.repeat(2000) }))
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, fields }, version: 0 }).expect(200)
    await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, fields: [...fields, { ...fields[0], id: 'extra' }] }, version: 1 }).expect(400)
  })

it.each(['solid', 'dashed', 'dotted', 'double', 'none'])('persists %s borders, rounded corners and cutting marks', async border => {
  const app = createApp(repository(), { authOverride: actor })
  const updated = { ...template, layout: { ...template.layout, gap: 3, border, rounded: true, cropMarks: true } }
  await request(await httpServers.listen(app)).put('/api/template').send({ template: updated, version: 0 }).expect(200)
  const saved = await request(await httpServers.listen(app)).get('/api/template').expect(200)
  expect(saved.body.template).toEqual(updated)
})

it.each([{ rounded: 'yes' }, { cropMarks: 1 }, { cropMarks: true, gap: 2 }, { cropMarks: true, gap: 3, margin: 2 }])('rejects invalid cutting settings %j without saving', async patch => {
  const app = createApp(repository(), { authOverride: actor })
  await request(await httpServers.listen(app)).put('/api/template').send({ template: { ...template, layout: { ...template.layout, ...patch } }, version: 0 }).expect(400)
  expect((await request(await httpServers.listen(app)).get('/api/template')).body.template).toBeNull()
})

it('returns ETag and 304 Not Modified for /api/bootstrap and /api/template', async () => {
  const app = createApp(repository(), { authOverride: actor })
  const server = await httpServers.listen(app)
  const boot = await request(server).get('/api/bootstrap').expect(200)
  expect(typeof boot.headers.etag).toBe('string')
  await request(server).get('/api/bootstrap').set('If-None-Match', boot.headers.etag).expect(304)

  const tpl = await request(server).get('/api/template').expect(200)
  expect(typeof tpl.headers.etag).toBe('string')
  await request(server).get('/api/template').set('If-None-Match', tpl.headers.etag).expect(304)
})

})
