import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Server } from 'node:http'

import express from 'express'
import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'

import { createApp } from '../../server/createApp.js'
import { createRepository, type PlatformRepository } from '../../server/db/repository.js'
import { hashPassword } from '../../server/auth/password.js'
import { createTestServerRegistry } from '../fixtures/testServer.js'
import { loadFeishuIngressFromEnvironment } from '../../../../integrations/feishu-ingress/src/index.js'
import { createIngressController, type VerifiedApprovalDelivery } from '../../../../integrations/feishu-ingress/src/router.js'

const servers = createTestServerRegistry()
const NOW = 1_800_000_000_000
const INTERNAL_TOKEN = 'synthetic-internal-token-at-least-32-bytes'
const ENCRYPT_KEY = 'synthetic-ingress-encrypt-key-at-least-32-bytes'
const VERIFY_TOKEN = 'synthetic-ingress-verification-token-at-least-32-bytes'
let directory = ''
let repository: PlatformRepository | undefined

afterEach(async () => {
  await servers.closeAll()
  repository?.close()
  repository = undefined
  if (directory) await rm(directory, { recursive: true, force: true })
  directory = ''
})

async function host(ingress?: express.Router): Promise<Server> {
  directory = await mkdtemp(join(tmpdir(), 'platform-feishu-ingress-'))
  repository = createRepository({ sqlitePath: join(directory, 'platform.sqlite') })
  repository.createAccount({ username: 'operator', passwordHash: hashPassword('synthetic-password'), status: 'active', isPlatformAdmin: false })
  return servers.listen(createApp(repository, { feishuIngress: ingress, internalToken: INTERNAL_TOKEN }))
}

function origin(server: Server): string {
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test listener')
  return `http://127.0.0.1:${address.port}`
}

function encrypted(payload: unknown): Buffer {
  const iv = randomBytes(16)
  const cipher = createCipheriv('aes-256-cbc', createHash('sha256').update(ENCRYPT_KEY).digest(), iv)
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()])
  return Buffer.from(JSON.stringify({ encrypt: Buffer.concat([iv, ciphertext]).toString('base64') }))
}

function signedHeaders(raw: Buffer) {
  const timestamp = String(Math.floor(NOW / 1000))
  const nonce = 'syntheticNonce01'
  const signature = createHash('sha256').update(timestamp).update(nonce).update(ENCRYPT_KEY).update(raw).digest('hex')
  return {
    'x-lark-request-timestamp': timestamp,
    'x-lark-request-nonce': nonce,
    'x-lark-signature': signature,
  }
}

describe('PassAuth Feishu ingress host', () => {
  it('does not mount without configuration and preserves the neighboring login route', async () => {
    expect(loadFeishuIngressFromEnvironment({})).toBeNull()
    expect(() => loadFeishuIngressFromEnvironment({ TRADA_FEISHU_INGRESS_CONFIG_PATH: '/nonexistent/ingress.json' })).toThrow()
    const server = await host()
    const absent = await request(server).post('/api/passauth/integrations/feishu/events/example').send({ encrypt: 'ignored' })
    expect([401, 404]).toContain(absent.status)
    const login = await request(server).post('/api/auth/login')
      .send({ username: 'operator', password: 'synthetic-password' }).expect(200)
    expect(login.body.account.username).toBe('operator')
  })

  it('delivers signed raw encrypted events through PassAuth and leaves JSON login functional', async () => {
    const deliveries: VerifiedApprovalDelivery[] = []
    const seal = express()
    seal.use(express.json())
    seal.get('/internal/feishu/event-targets', (req, res) => {
      if (req.header('x-trada-internal-token') !== INTERNAL_TOKEN) { res.sendStatus(401); return }
      res.json({ schemaVersion: 1, targets: [{
        connectionId: 'seal-main', appId: 'cli_hosttest', tenantKey: 'tenant-hosttest',
        approvalCode: 'approval-hosttest', mode: 'receive', configRevision: 'route-v1',
      }] })
    })
    seal.post('/internal/feishu/verified-events/:connectionId', (req, res) => {
      if (req.header('x-trada-internal-token') !== INTERNAL_TOKEN) { res.sendStatus(401); return }
      const delivery = req.body as VerifiedApprovalDelivery
      deliveries.push(delivery)
      res.json({ durable: true, eventId: delivery.eventId, idempotencyKey: delivery.idempotencyKey, configRevision: delivery.configRevision })
    })
    const expenses = express()
    expenses.get('/internal/feishu/event-targets', (_req, res) => res.json({ schemaVersion: 1, targets: [] }))
    const sealServer = await servers.listen(seal)
    const expensesServer = await servers.listen(expenses)
    const ingress = createIngressController({
      config: { internalToken: INTERNAL_TOKEN, organizations: [{
        orgAlias: 'example', appId: 'cli_hosttest', tenantKey: 'tenant-hosttest',
        verificationToken: VERIFY_TOKEN, encryptKey: ENCRYPT_KEY,
      }] },
      fixedOrigins: { seal: origin(sealServer), expenses: origin(expensesServer) }, nowMs: () => NOW,
    })
    const server = await host(ingress.router)

    const challenge = encrypted({ type: 'url_verification', token: VERIFY_TOKEN, challenge: 'challenge-hosttest' })
    const callbackUrl = `${origin(server)}/api/passauth/integrations/feishu/events/example`
    const challengeResponse = await fetch(callbackUrl, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: challenge.toString('utf8'),
    })
    expect(challengeResponse.status).toBe(200)
    expect(await challengeResponse.json()).toEqual({ challenge: 'challenge-hosttest' })
    const event = encrypted({
      schema: '2.0',
      header: { token: VERIFY_TOKEN, app_id: 'cli_hosttest', tenant_key: 'tenant-hosttest', event_type: 'approval_instance', event_id: 'event-hosttest-1' },
      event: { approval_code: 'approval-hosttest', instance_code: 'instance-hosttest-1', status: 'APPROVED' },
    })
    const eventResponse = await fetch(callbackUrl, {
      method: 'POST', headers: { 'content-type': 'application/json', ...signedHeaders(event) }, body: event.toString('utf8'),
    })
    expect(eventResponse.status).toBe(200)
    expect(await eventResponse.json()).toEqual({ code: 0 })
    expect(deliveries).toHaveLength(1)
    expect(deliveries[0]).toMatchObject({
      orgAlias: 'example', business: 'seal', connectionId: 'seal-main', configRevision: 'route-v1',
      eventId: 'event-hosttest-1', instanceCode: 'instance-hosttest-1',
    })
    await request(server).post('/api/auth/login')
      .send({ username: 'operator', password: 'synthetic-password' }).expect(200)
    await ingress.stopAccepting()
    const stoppedResponse = await fetch(callbackUrl, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: challenge.toString('utf8'),
    })
    expect(stoppedResponse.status).toBe(503)
  })
})
