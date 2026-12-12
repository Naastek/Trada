import express from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { etagMatchesHeader, sendConditionalJson } from './conditionalJson.js'

describe('@trada/backend-kit/conditionalJson', () => {
  it('matches strong, weak, multi-value, and wildcard If-None-Match headers', () => {
    expect(etagMatchesHeader(undefined, 'W/"abc"')).toBe(false)
    expect(etagMatchesHeader('W/"abc"', 'W/"abc"')).toBe(true)
    expect(etagMatchesHeader('"abc"', 'W/"abc"')).toBe(true)
    expect(etagMatchesHeader('"other", W/"abc"', 'W/"abc"')).toBe(true)
    expect(etagMatchesHeader('*', 'W/"abc"')).toBe(true)
    expect(etagMatchesHeader('W/"xyz"', 'W/"abc"')).toBe(false)
  })

  it('sends ETag, Vary: Cookie, private no-cache and returns 304 on match, supporting custom etag', async () => {
    const app = express()
    app.get('/items', (req, res) => {
      sendConditionalJson(req, res, { ok: true, count: 3 })
    })
    app.get('/custom', (req, res) => {
      sendConditionalJson(req, res, { ok: true }, { etag: 'W/"custom-v1"' })
    })

    const first = await request(app).get('/items').expect(200)
    expect(first.headers['cache-control']).toBe('private, no-cache')
    expect(first.headers.vary).toContain('Cookie')
    expect(first.headers.etag).toMatch(/^W\/"/)
    expect(first.body).toEqual({ ok: true, count: 3 })

    await request(app).get('/items').set('If-None-Match', first.headers.etag!).expect(304)

    const customFirst = await request(app).get('/custom').expect(200)
    expect(customFirst.headers.etag).toBe('W/"custom-v1"')
    await request(app).get('/custom').set('If-None-Match', '"custom-v1"').expect(304)
  })

  it('disables caching with no-store and strips ETag during readonlyPreview or existing no-store', async () => {
    const app = express()
    app.get('/preview', (req, res) => {
      res.setHeader('ETag', 'W/"stale"')
      sendConditionalJson(req, res, { ok: true }, { readonlyPreview: { id: 'p1' } })
    })
    app.get('/nostore', (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      sendConditionalJson(req, res, { secret: 1 })
    })

    const previewRes = await request(app).get('/preview').set('If-None-Match', '*').expect(200)
    expect(previewRes.headers.etag).toBeUndefined()
    expect(previewRes.headers['cache-control']).toBe('no-store')
    expect(previewRes.body).toEqual({ ok: true })

    const noStoreRes = await request(app).get('/nostore').set('If-None-Match', '*').expect(200)
    expect(noStoreRes.headers.etag).toBeUndefined()
    expect(noStoreRes.headers['cache-control']).toBe('no-store')
  })
})
