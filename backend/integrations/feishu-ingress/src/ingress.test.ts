import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import express from 'express'
import { afterEach, describe, expect, it } from 'vitest'

import type { IngressRuntimeConfig } from './config.js'
import { createIngressController, type VerifiedApprovalDelivery } from './router.js'

const NOW_MS = 1_800_000_000_000
const TOKEN = 'test-only-internal-token'
const GH_KEY = 'test-only-guanghui-encrypt-key'
const SH_KEY = 'test-only-shanghai-encrypt-key'
const GH_TOKEN = 'test-only-guanghui-verification-token'
const SH_TOKEN = 'test-only-shanghai-verification-token'
const servers: Server[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

async function listen(app: express.Express): Promise<string> {
  const server = createServer(app)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() })
  })
  servers.push(server)
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing ephemeral listener')
  return `http://127.0.0.1:${address.port}`
}

interface TargetRow {
  connectionId: string
  appId: string
  tenantKey: string
  approvalCode: string
  mode: 'receive' | 'historical' | 'disabled'
  configRevision: string
}

interface TargetState {
  rows: TargetRow[]
  discoveryStatus: number
  discoveryDelayMs: number
  gets: number
  posts: Array<{ path: string; token: string | undefined; delivery: VerifiedApprovalDelivery }>
  onDelivery?: (delivery: VerifiedApprovalDelivery, response: express.Response) => void | Promise<void>
}

async function target(): Promise<{ origin: string; state: TargetState }> {
  const state: TargetState = { rows: [], discoveryStatus: 200, discoveryDelayMs: 0, gets: 0, posts: [] }
  const app = express()
  app.use(express.json())
  app.get('/internal/feishu/event-targets', async (req, res) => {
    state.gets += 1
    if (state.discoveryDelayMs) await new Promise((resolve) => setTimeout(resolve, state.discoveryDelayMs))
    if (req.header('x-trada-internal-token') !== TOKEN) { res.status(401).json({}); return }
    if (state.discoveryStatus !== 200) { res.status(state.discoveryStatus).json({}); return }
    res.json({ schemaVersion: 1, targets: state.rows })
  })
  app.post('/internal/feishu/verified-events/:connectionId', async (req, res) => {
    const delivery = req.body as VerifiedApprovalDelivery
    state.posts.push({ path: req.path, token: req.header('x-trada-internal-token'), delivery })
    if (req.header('x-trada-internal-token') !== TOKEN) { res.status(401).json({}); return }
    if (state.onDelivery) { await state.onDelivery(delivery, res); return }
    res.json({ durable: true, eventId: delivery.eventId, idempotencyKey: delivery.idempotencyKey, configRevision: delivery.configRevision })
  })
  return { origin: await listen(app), state }
}

function runtime(): IngressRuntimeConfig {
  return {
    internalToken: TOKEN,
    organizations: [
      { orgAlias: 'guanghui', appId: 'cli_guanghui', tenantKey: 'tenant-guanghui', verificationToken: GH_TOKEN, encryptKey: GH_KEY },
      { orgAlias: 'shanghai', appId: 'cli_shanghai', tenantKey: 'tenant-shanghai', verificationToken: SH_TOKEN, encryptKey: SH_KEY },
    ],
  }
}

function sealRow(): TargetRow {
  return { connectionId: 'seal-gh', appId: 'cli_guanghui', tenantKey: 'tenant-guanghui', approvalCode: 'seal-approval', mode: 'receive', configRevision: 'seal-rev-1' }
}
function expensesRow(): TargetRow {
  return { connectionId: 'expenses-sh', appId: 'cli_shanghai', tenantKey: 'tenant-shanghai', approvalCode: 'expenses-approval', mode: 'receive', configRevision: 'expenses-rev-1' }
}

async function fixture(options: { beforeJson?: boolean; ackTimeoutMs?: number; ttlMs?: number; deadlineMs?: number; nowMs?: number } = {}) {
  const seal = await target()
  const expenses = await target()
  seal.state.rows = [sealRow()]
  expenses.state.rows = [expensesRow()]
  const controller = createIngressController({
    config: runtime(), fixedOrigins: { seal: seal.origin, expenses: expenses.origin },
    nowMs: () => options.nowMs ?? NOW_MS, discoveryTtlMs: options.ttlMs ?? 5_000,
    ackTimeoutMs: options.ackTimeoutMs ?? 500,
    deliveryDeadlineMs: options.deadlineMs,
  })
  const app = express()
  if (!options.beforeJson) app.use('/api/passauth/integrations/feishu/events', controller.router)
  app.use(express.json({ limit: '1mb' }))
  if (options.beforeJson) app.use('/api/passauth/integrations/feishu/events', controller.router)
  return { origin: await listen(app), controller, seal, expenses }
}

function encrypt(payload: unknown, key: string): Buffer {
  const iv = randomBytes(16)
  const cipher = createCipheriv('aes-256-cbc', createHash('sha256').update(key).digest(), iv)
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()])
  return Buffer.from(JSON.stringify({ encrypt: Buffer.concat([iv, encrypted]).toString('base64') }))
}

function v2(overrides: { header?: Record<string, unknown>; event?: Record<string, unknown> } = {}) {
  return {
    schema: '2.0',
    header: { token: GH_TOKEN, app_id: 'cli_guanghui', tenant_key: 'tenant-guanghui', event_id: 'event-gh-001', event_type: 'approval_instance', ...overrides.header },
    event: { approval_code: 'seal-approval', instance_code: 'instance-gh-001', status: 'APPROVED', user_id: 'synthetic-user', ...overrides.event },
  }
}
function v1() {
  return {
    uuid: 'event-sh-001', token: SH_TOKEN, ts: String(NOW_MS / 1_000), type: 'event_callback',
    event: { app_id: 'cli_shanghai', tenant_key: 'tenant-shanghai', type: 'approval_instance', approval_code: 'expenses-approval', instance_code: 'instance-sh-001', status: 'PENDING' },
  }
}

async function post(origin: string, org: string, raw: Buffer, key: string, options: { unsigned?: boolean; nonce?: string; timestamp?: string } = {}) {
  const timestamp = options.timestamp ?? String(NOW_MS / 1_000)
  const nonce = options.nonce ?? 'nonce-12345678'
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (!options.unsigned) {
    headers['x-lark-request-timestamp'] = timestamp
    headers['x-lark-request-nonce'] = nonce
    headers['x-lark-signature'] = createHash('sha256').update(timestamp).update(nonce).update(key).update(raw).digest('hex')
  }
  const response = await fetch(`${origin}/api/passauth/integrations/feishu/events/${org}`, { method: 'POST', headers, body: raw.toString('utf8') })
  return { status: response.status, body: await response.json() as Record<string, unknown> }
}

async function until(predicate: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('Timed out waiting for local target')
}

describe('manifest-bound host ingress', () => {
  it('discovers both authenticated HTTP targets and accepts only matching durable receipt ACK', async () => {
    const { origin, seal, expenses } = await fixture()
    expect(await post(origin, 'guanghui', encrypt(v2(), GH_KEY), GH_KEY)).toEqual({ status: 200, body: { code: 0 } })
    expect(await post(origin, 'shanghai', encrypt(v1(), SH_KEY), SH_KEY, { nonce: 'nonce-87654321' })).toEqual({ status: 200, body: { code: 0 } })
    expect(seal.state.gets).toBe(1)
    expect(expenses.state.gets).toBe(1)
    expect(seal.state.posts).toHaveLength(1)
    expect(expenses.state.posts).toHaveLength(1)
    expect(seal.state.posts[0]).toMatchObject({ path: '/internal/feishu/verified-events/seal-gh', token: TOKEN })
    expect(seal.state.posts[0].delivery).toMatchObject({ orgAlias: 'guanghui', business: 'seal', approvalCode: 'seal-approval', configRevision: 'seal-rev-1' })
    expect(expenses.state.posts[0].delivery).toMatchObject({ orgAlias: 'shanghai', business: 'expenses', eventVersion: '1.0' })
  })

  it('fails closed for ambiguous discovery and wrong app or tenant', async () => {
    const { origin, seal, expenses } = await fixture()
    expenses.state.rows.push({ ...sealRow(), connectionId: 'expenses-duplicate', configRevision: 'duplicate' })
    expect((await post(origin, 'guanghui', encrypt(v2(), GH_KEY), GH_KEY)).status).toBe(422)
    expect(seal.state.posts).toHaveLength(0)
    expect(expenses.state.posts).toHaveLength(0)
    expect((await post(origin, 'guanghui', encrypt(v2({ header: { app_id: 'cli_wrong' } }), GH_KEY), GH_KEY)).status).toBe(401)
    expect((await post(origin, 'guanghui', encrypt(v2({ header: { tenant_key: 'tenant-wrong' } }), GH_KEY), GH_KEY)).status).toBe(401)
    expect((await post(origin, 'shanghai', encrypt(v2(), GH_KEY), GH_KEY)).status).toBe(401)
  })

  it('never routes an archived legacy target through canonical ingress', async () => {
    const { origin, seal } = await fixture()
    seal.state.rows = [{ ...sealRow(), mode: 'historical' }]
    expect((await post(origin, 'guanghui', encrypt(v2(), GH_KEY), GH_KEY)).status).toBe(422)
    expect(seal.state.posts).toHaveLength(0)
  })

  it('accepts a correctly signed short printable nonce and safe non-ten-digit seconds', async () => {
    const { origin, seal } = await fixture({ nowMs: 900_000_000_000 })
    const raw = encrypt(v2(), GH_KEY)
    expect((await post(origin, 'guanghui', raw, GH_KEY, { nonce: 'x', timestamp: '900000000' })).status).toBe(200)
    expect(seal.state.posts).toHaveLength(1)
    expect((await post(origin, 'guanghui', raw, GH_KEY, { nonce: '', timestamp: '900000000' })).status).toBe(401)
  })

  it('invalidates discovery after delivery error, then reselects on identical signed retry', async () => {
    const { origin, seal, expenses } = await fixture()
    seal.state.onDelivery = (_delivery, response) => { response.status(409).json({ code: 409 }) }
    const raw = encrypt(v2(), GH_KEY)
    expect((await post(origin, 'guanghui', raw, GH_KEY)).status).toBe(503)
    seal.state.rows = []
    expenses.state.rows.push({ ...sealRow(), connectionId: 'expenses-gh', configRevision: 'expenses-rev-2' })
    expect((await post(origin, 'guanghui', raw, GH_KEY)).status).toBe(200)
    expect(seal.state.gets).toBe(2)
    expect(expenses.state.gets).toBe(2)
    expect(seal.state.posts).toHaveLength(1)
    expect(expenses.state.posts).toHaveLength(1)
    expect(expenses.state.posts[0].delivery.configRevision).toBe('expenses-rev-2')
  })

  it('retries a stale route revision after the receiver rejects it', async () => {
    const { origin, seal } = await fixture()
    const raw = encrypt(v2(), GH_KEY)
    seal.state.onDelivery = (delivery, response) => {
      if (delivery.configRevision === 'seal-rev-1') { response.status(409).json({ code: 'STALE_CONFIG_REVISION' }); return }
      response.json({ durable: true, eventId: delivery.eventId, idempotencyKey: delivery.idempotencyKey, configRevision: delivery.configRevision })
    }
    expect((await post(origin, 'guanghui', raw, GH_KEY)).status).toBe(503)
    seal.state.rows = [{ ...sealRow(), configRevision: 'seal-rev-2' }]
    expect((await post(origin, 'guanghui', raw, GH_KEY)).status).toBe(200)
    expect(seal.state.gets).toBe(2)
    expect(seal.state.posts.map((post) => post.delivery.configRevision)).toEqual(['seal-rev-1', 'seal-rev-2'])
  })

  it('enforces one callback deadline across cold discovery and durable ACK', async () => {
    const { origin, seal, expenses } = await fixture({ deadlineMs: 300, ackTimeoutMs: 500 })
    seal.state.discoveryDelayMs = 140
    expenses.state.discoveryDelayMs = 140
    seal.state.onDelivery = async (delivery, response) => {
      await new Promise((resolve) => setTimeout(resolve, 220))
      response.json({ durable: true, eventId: delivery.eventId, idempotencyKey: delivery.idempotencyKey, configRevision: delivery.configRevision })
    }
    expect((await post(origin, 'guanghui', encrypt(v2(), GH_KEY), GH_KEY)).status).toBe(503)
  })

  it('answers encrypted challenge without healthy business discovery and rejects unsigned events', async () => {
    const { origin, seal, expenses } = await fixture()
    seal.state.discoveryStatus = 503
    expenses.state.discoveryStatus = 503
    const challenge = encrypt({ type: 'url_verification', token: GH_TOKEN, challenge: 'safe-challenge' }, GH_KEY)
    expect(await post(origin, 'guanghui', challenge, GH_KEY, { unsigned: true })).toEqual({ status: 200, body: { challenge: 'safe-challenge' } })
    expect(seal.state.gets).toBe(0)
    expect(expenses.state.gets).toBe(0)
    expect((await post(origin, 'guanghui', encrypt(v2(), GH_KEY), GH_KEY, { unsigned: true })).status).toBe(401)
    expect((await post(origin, 'guanghui', encrypt(v2(), GH_KEY), GH_KEY)).status).toBe(503)
  })

  it('must mount its raw-body router before host JSON middleware', async () => {
    const before = await fixture({ beforeJson: true })
    expect((await post(before.origin, 'guanghui', encrypt(v2(), GH_KEY), GH_KEY)).status).toBe(400)
    expect(before.seal.state.posts).toHaveLength(0)
    const after = await fixture()
    expect((await post(after.origin, 'guanghui', encrypt(v2(), GH_KEY), GH_KEY)).status).toBe(200)
  })

  it('rejects new requests while stopping but finishes an accepted request after durable ACK', async () => {
    const { origin, controller, seal } = await fixture()
    let release: (() => void) | undefined
    seal.state.onDelivery = (delivery, response) => new Promise<void>((resolve) => {
      release = () => {
        response.json({ durable: true, eventId: delivery.eventId, idempotencyKey: delivery.idempotencyKey, configRevision: delivery.configRevision })
        resolve()
      }
    })
    const first = post(origin, 'guanghui', encrypt(v2(), GH_KEY), GH_KEY)
    await until(() => seal.state.posts.length === 1)
    const drain = controller.stopAccepting()
    expect((await post(origin, 'guanghui', encrypt(v2({ header: { event_id: 'event-gh-002' } }), GH_KEY), GH_KEY)).status).toBe(503)
    release?.()
    expect((await first).status).toBe(200)
    await drain
    expect(seal.state.posts).toHaveLength(1)
  })
})
