import express from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { sendConditionalJson } from './conditionalJson.js'

describe('folio sendConditionalJson', () => {
  it('returns ETag + private no-cache + Vary: Cookie, replies 304 on matching If-None-Match, and refreshes 200 on payload change', async () => {
    let revision = 1
    const app = express()
    app.get('/api/sample', (req, res) => {
      sendConditionalJson(req, res, { revision, items: ['a', 'b'] })
    })

    const first = await request(app).get('/api/sample').expect(200)
    const etag = first.headers.etag
    expect(etag).toMatch(/^W\/"[A-Za-z0-9_-]+"$/)
    expect(first.headers['cache-control']).toBe('private, no-cache')
    expect(String(first.headers.vary ?? '').toLowerCase()).toContain('cookie')
    expect(first.body).toEqual({ revision: 1, items: ['a', 'b'] })

    const cached = await request(app).get('/api/sample').set('If-None-Match', etag).expect(304)
    expect(cached.headers.etag).toBe(etag)
    expect(cached.text).toBe('')

    revision = 2
    const updated = await request(app).get('/api/sample').set('If-None-Match', etag).expect(200)
    expect(updated.headers.etag).toBeTruthy()
    expect(updated.headers.etag).not.toBe(etag)
    expect(updated.body).toEqual({ revision: 2, items: ['a', 'b'] })
  })

  it('never caches or returns 304 in readonlyPreview or when Cache-Control is no-store', async () => {
    const app = express()
    app.get('/api/preview', (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      sendConditionalJson(req, res, { ok: true }, { readonlyPreview: true })
    })

    const first = await request(app).get('/api/preview').expect(200)
    expect(first.headers.etag).toBeUndefined()
    expect(first.headers['cache-control']).toBe('no-store')
    expect(first.body).toEqual({ ok: true })
  })
})
