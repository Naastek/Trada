import { createHash } from 'node:crypto'
import express, { type Request, type Response, type Router } from 'express'
import type { IngressRuntimeConfig } from './config.js'
import { TargetDiscovery, readJsonLimited, type FixedOrigins } from './discovery.js'
import { IngressReject, verifyProviderRequest, type JsonObject } from './provider.js'

const BODY_LIMIT = 256 * 1024
const ACK_LIMIT = 4 * 1024
const ACK_TIMEOUT_MS = 2_000
const DELIVERY_DEADLINE_MS = 2_500
const ACK_CACHE_SECONDS = 300

export interface VerifiedApprovalDelivery {
  schemaVersion: 1
  orgAlias: string
  business: 'seal' | 'expenses'
  appId: string
  tenantKey: string
  connectionId: string
  configRevision: string
  eventVersion: '1.0' | '2.0'
  eventId: string
  eventType: 'approval_instance'
  approvalCode: string
  instanceCode: string
  idempotencyKey: string
  event: JsonObject
}

export interface IngressController {
  router: Router
  /** Reject new requests with 503, then resolve after accepted requests finish. */
  stopAccepting(): Promise<void>
}

export interface IngressControllerOptions {
  config: IngressRuntimeConfig
  /** Production passes only origins derived from the checked-in app manifest. */
  fixedOrigins: FixedOrigins
  fetchImpl?: typeof fetch
  nowMs?: () => number
  discoveryTtlMs?: number
  ackTimeoutMs?: number
  /** For bounded synthetic tests; production uses the 2500 ms default. */
  deliveryDeadlineMs?: number
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/** Kept inside the integration package; the production export fixes origins via app manifest. */
export function createIngressController(options: IngressControllerOptions): IngressController {
  const byOrg = new Map(options.config.organizations.map((app) => [app.orgAlias, app]))
  if (byOrg.size !== options.config.organizations.length) throw new Error('Ingress organization aliases must be unique')
  const discovery = new TargetDiscovery({
    origins: options.fixedOrigins,
    internalToken: options.config.internalToken,
    fetchImpl: options.fetchImpl,
    ttlMs: options.discoveryTtlMs,
    nowMs: options.nowMs,
  })
  const fetchImpl = options.fetchImpl ?? fetch
  const nowMs = options.nowMs ?? Date.now
  const ackTimeoutMs = options.ackTimeoutMs ?? ACK_TIMEOUT_MS
  if (!Number.isSafeInteger(ackTimeoutMs) || ackTimeoutMs < 1 || ackTimeoutMs > 2_500) {
    throw new Error('Ingress ACK timeout must be within 1..2500 ms')
  }
  const deliveryDeadlineMs = options.deliveryDeadlineMs ?? DELIVERY_DEADLINE_MS
  if (!Number.isSafeInteger(deliveryDeadlineMs) || deliveryDeadlineMs < 1 || deliveryDeadlineMs > DELIVERY_DEADLINE_MS) {
    throw new Error('Ingress delivery deadline must be within 1..2500 ms')
  }
  const router = express.Router()
  const acknowledged = new Map<string, number>()
  const inFlight = new Set<string>()
  let stopping = false
  let activeRequests = 0
  const drainWaiters: Array<() => void> = []

  function finishRequest() {
    activeRequests -= 1
    if (stopping && activeRequests === 0) for (const resolve of drainWaiters.splice(0)) resolve()
  }

  router.post('/:org', express.raw({ type: 'application/json', limit: BODY_LIMIT }), async (request, response) => {
    if (stopping) { response.status(503).json({ code: 503 }); return }
    activeRequests += 1
    try {
      // One callback deadline spans discovery and durable delivery. Feishu's
      // total HTTP callback budget is 3 seconds; leave response margin.
      const deadline = AbortSignal.timeout(deliveryDeadlineMs)
      const app = byOrg.get(request.params.org)
      if (!app) throw new IngressReject(404)
      const raw = request.body
      if (!Buffer.isBuffer(raw) || raw.length === 0) throw new IngressReject(400)
      const headers = {
        'x-lark-request-timestamp': request.header('x-lark-request-timestamp'),
        'x-lark-request-nonce': request.header('x-lark-request-nonce'),
        'x-lark-signature': request.header('x-lark-signature'),
      }
      const parsed = verifyProviderRequest(raw, headers, app, Math.floor(nowMs() / 1_000))
      if (parsed.kind === 'challenge') { response.status(200).json({ challenge: parsed.challenge }); return }
      const event = parsed.value
      const target = await discovery.select(app, event.approvalCode, deadline)
      const idempotencyKey = createHash('sha256')
        .update(`${app.orgAlias}\0${app.appId}\0${event.eventId}`).digest('hex')
      const replayKey = `${app.orgAlias}\0${app.appId}\0${event.eventId}`
      const nowSeconds = Math.floor(nowMs() / 1_000)
      for (const [key, until] of acknowledged) if (until <= nowSeconds) acknowledged.delete(key)
      if (acknowledged.has(replayKey)) { response.status(200).json({ code: 0 }); return }
      if (inFlight.has(replayKey)) throw new IngressReject(503)
      inFlight.add(replayKey)
      try {
        const delivery: VerifiedApprovalDelivery = {
          schemaVersion: 1, orgAlias: app.orgAlias, business: target.business,
          appId: app.appId, tenantKey: app.tenantKey,
          connectionId: target.connectionId, configRevision: target.configRevision,
          eventVersion: event.eventVersion, eventId: event.eventId, eventType: event.eventType,
          approvalCode: event.approvalCode, instanceCode: event.instanceCode,
          idempotencyKey, event: event.event,
        }
        const endpoint = `${target.origin}/internal/feishu/verified-events/${encodeURIComponent(target.connectionId)}`
        const upstream = await fetchImpl(endpoint, {
          method: 'POST', redirect: 'error', signal: AbortSignal.any([deadline, AbortSignal.timeout(ackTimeoutMs)]),
          headers: { 'content-type': 'application/json', 'x-trada-internal-token': options.config.internalToken },
          body: JSON.stringify(delivery),
        })
        if (upstream.status !== 200) throw new IngressReject(503)
        const ack = object(await readJsonLimited(upstream, ACK_LIMIT))
        if (ack?.durable !== true || ack?.eventId !== event.eventId ||
            ack?.idempotencyKey !== idempotencyKey || ack?.configRevision !== target.configRevision) {
          throw new IngressReject(503)
        }
        acknowledged.set(replayKey, nowSeconds + ACK_CACHE_SECONDS)
        response.status(200).json({ code: 0 })
      } catch {
        discovery.invalidate() // Re-read changed config/owner on Feishu retry.
        throw new IngressReject(503)
      } finally { inFlight.delete(replayKey) }
    } catch (error) {
      response.status(error instanceof IngressReject ? error.status : 503).json({ code: error instanceof IngressReject ? error.status : 503 })
    } finally { finishRequest() }
  })
  router.use((error: unknown, _request: Request, response: Response, _next: express.NextFunction) => {
    const status = (error as { type?: string })?.type === 'entity.too.large' ? 413 : 400
    response.status(status).json({ code: status })
  })

  return {
    router,
    stopAccepting() {
      stopping = true
      if (activeRequests === 0) return Promise.resolve()
      return new Promise<void>((resolve) => drainWaiters.push(resolve))
    },
  }
}
