import express from 'express'
import { afterEach, describe, expect, it } from 'vitest'
import { createListeningTestServer } from '../../../tests/fixtures/testApp.js'
import { createDataEventRoutes, publishStokaDataChange } from './dataEvents.js'
import type { CurrentUser, Queryable } from '../../shared/types.js'

const aborters: AbortController[] = []
afterEach(() => { for (const controller of aborters.splice(0)) controller.abort() })
async function fixture() {
  const pool: Queryable = { query: async () => ({ rows: [], rowCount: 0 }) }
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => {
    req.pool = pool
    if (req.get('X-Test-User')) req.currentUser = { id: 'test-viewer', role: 'dashboard_viewer' } as CurrentUser
    next()
  })
  app.use('/api', createDataEventRoutes())
  app.post('/api/plan-amplifications/publish', (req, res) => res.status(req.body.httpStatus ?? 200).json(req.body))
  app.post('/api/feishu-bitable/sync', (req, res) => res.json(req.body))
  app.post('/api/feishu-inventory/confirm', (req, res) => res.json(req.body))
  app.post('/api/feishu-inventory/preview', (req, res) => res.json(req.body))
  const server = await createListeningTestServer(app)
  return { pool, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` }
}
async function connect(url: string) {
  const controller = new AbortController(); aborters.push(controller)
  const timeout = setTimeout(() => controller.abort(), 3000); timeout.unref()
  const response = await fetch(`${url}/api/data-events`, { headers: { 'X-Test-User': 'viewer' }, signal: controller.signal })
  expect(response.status).toBe(200)
  expect(response.headers.get('x-accel-buffering')).toBe('no')
  const reader = response.body!.getReader()
  const first = new TextDecoder().decode((await reader.read()).value)
  expect(first).toContain('event: ready')
  return { reader, controller }
}

describe('Stoka data change stream', () => {
  it('requires authentication and only sends opaque revisions', async () => {
    const { pool, url } = await fixture()
    expect((await fetch(`${url}/api/data-events`)).status).toBe(401)
    const { reader, controller } = await connect(url)
    publishStokaDataChange(pool, 'feishu-sync', 'committed-run')
    const text = new TextDecoder().decode((await reader.read()).value)
    expect(text).toBe('event: change\ndata: {"revision":"committed-run","reason":"feishu-sync"}\n\n')
    controller.abort()
  })
  it('ignores no-op amplification, errors and previews, then publishes either source commit', async () => {
    const { url } = await fixture()
    const { reader, controller } = await connect(url)
    const mutate = (path: string, method: string, body: unknown) => fetch(`${url}/api/${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    await mutate('plan-amplifications/publish', 'POST', { updatedCount: 0, calculation: { calculationRunId: 'ignored-noop' } })
    await mutate('plan-amplifications/publish', 'POST', { updatedCount: 1, httpStatus: 409, calculation: { calculationRunId: 'ignored-error' } })
    await mutate('feishu-inventory/preview', 'POST', { calculation: { calculationRunId: 'ignored-preview' } })
    await mutate('feishu-bitable/sync', 'POST', { calculation: { calculationRunId: 'bitable-commit' } })
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('"revision":"bitable-commit"')
    await mutate('feishu-inventory/confirm', 'POST', { calculation: { calculationRunId: 'sheets-commit' } })
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('"revision":"sheets-commit"')
    await mutate('plan-amplifications/publish', 'POST', { updatedCount: 1, calculation: { calculationRunId: 'plan-commit' } })
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('"reason":"plan-amplification"')
    controller.abort()
  })
})
