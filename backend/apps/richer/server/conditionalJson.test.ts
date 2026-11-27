import express from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { sendConditionalJson } from './conditionalJson.js'

describe('sendConditionalJson', () => {
  it('returns ETag + private no-cache + Vary: Cookie, replies 304 on matching If-None-Match, and refreshes 200 on payload change', async () => {
    let revision = 1
    const app = express()
    app.get('/api/sample', (req, res) => {
      sendConditionalJson(req, res, { revision, items: ['a', 'b'] })
    })

    const first = await request(app).get('/api/sample')
    expect(first.status).toBe(200)
    expect(first.headers['cache-control']).toBe('private, no-cache')
    expect(first.headers.vary).toContain('Cookie')
    expect(first.headers.etag).toMatch(/^W\/"[A-Za-z0-9_-]+"$/)
    expect(first.body).toEqual({ revision: 1, items: ['a', 'b'] })

    const second = await request(app).get('/api/sample').set('If-None-Match', first.headers.etag)
    expect(second.status).toBe(304)
    expect(second.text).toBe('')

    revision = 2
    const third = await request(app).get('/api/sample').set('If-None-Match', first.headers.etag)
    expect(third.status).toBe(200)
    expect(third.body).toEqual({ revision: 2, items: ['a', 'b'] })
    expect(third.headers.etag).not.toBe(first.headers.etag)
  })

  it('never caches or returns 304 in readonlyPreview or when Cache-Control is no-store', async () => {
    const app = express()
    app.get('/api/preview', (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      sendConditionalJson(req, res, { ok: true }, { readonlyPreview: true })
    })

    const first = await request(app).get('/api/preview').set('If-None-Match', '*')
    expect(first.status).toBe(200)
    expect(first.headers['cache-control']).toBe('no-store')
    expect(first.headers.etag).toBeUndefined()
  })
})
