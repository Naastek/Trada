import type { IngressOrganization } from './config.js'
import { IngressReject } from './provider.js'

export type BusinessApp = 'seal' | 'expenses'
export type TargetMode = 'receive' | 'historical' | 'disabled'

export interface DiscoveredTarget {
  business: BusinessApp
  origin: string
  connectionId: string
  appId: string
  tenantKey: string
  approvalCode: string
  mode: TargetMode
  configRevision: string
}

export type FixedOrigins = Readonly<Record<BusinessApp, string>>

const DISCOVERY_PATH = '/internal/feishu/event-targets'
const MAX_DISCOVERY_BYTES = 64 * 1024
const DISCOVERY_TIMEOUT_MS = 400

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}
function text(value: unknown, max = 256): string {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : ''
}

export function exactLoopbackOrigin(input: string): string {
  let url: URL
  try { url = new URL(input) } catch { throw new Error('Invalid fixed manifest origin') }
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
      !url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Fixed target origin must be exact HTTP loopback')
  }
  return url.origin
}

export async function readJsonLimited(response: Response, maxBytes: number): Promise<unknown> {
  if (!response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new Error('Internal response is not JSON')
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Internal response is empty')
  let size = 0
  const chunks: Buffer[] = []
  try {
    for (;;) {
      const result = await reader.read()
      if (result.done) break
      size += result.value.byteLength
      if (size > maxBytes) throw new Error('Internal response exceeds limit')
      chunks.push(Buffer.from(result.value))
    }
  } finally { reader.releaseLock() }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

function parseTargets(input: unknown, business: BusinessApp, origin: string): DiscoveredTarget[] {
  const envelope = object(input)
  if (!envelope || envelope.schemaVersion !== 1 || !Array.isArray(envelope.targets) || envelope.targets.length > 100) {
    throw new Error('Invalid discovery envelope')
  }
  const connections = new Set<string>()
  return envelope.targets.map((item: unknown) => {
    const row = object(item)
    const connectionId = text(row?.connectionId, 128)
    const appId = text(row?.appId)
    const tenantKey = text(row?.tenantKey)
    const approvalCode = text(row?.approvalCode)
    const configRevision = text(row?.configRevision, 128)
    const mode = row?.mode
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(connectionId) || !appId || !tenantKey || !approvalCode ||
        !configRevision || !['receive', 'historical', 'disabled'].includes(String(mode)) || connections.has(connectionId)) {
      throw new Error('Invalid discovery target')
    }
    connections.add(connectionId)
    return { business, origin, connectionId, appId, tenantKey, approvalCode, mode: mode as TargetMode, configRevision }
  })
}

export interface TargetDiscoveryOptions {
  origins: FixedOrigins
  internalToken: string
  fetchImpl?: typeof fetch
  ttlMs?: number
  nowMs?: () => number
}

/** A short-lived discovery cache. No approval code is loaded from the config file. */
export class TargetDiscovery {
  private readonly origins: FixedOrigins
  private readonly internalToken: string
  private readonly fetchImpl: typeof fetch
  private readonly ttlMs: number
  private readonly nowMs: () => number
  private cache: { targets: DiscoveredTarget[]; expiresAt: number } | null = null
  private loading: Promise<DiscoveredTarget[]> | null = null

  constructor(options: TargetDiscoveryOptions) {
    this.origins = {
      seal: exactLoopbackOrigin(options.origins.seal),
      expenses: exactLoopbackOrigin(options.origins.expenses),
    }
    this.internalToken = options.internalToken
    if (!this.internalToken) throw new Error('Internal token is required for target discovery')
    this.fetchImpl = options.fetchImpl ?? fetch
    this.ttlMs = options.ttlMs ?? 5_000
    this.nowMs = options.nowMs ?? Date.now
    if (!Number.isSafeInteger(this.ttlMs) || this.ttlMs < 1 || this.ttlMs > 30_000) {
      throw new Error('Discovery TTL must be within 1..30000 ms')
    }
  }

  invalidate() { this.cache = null }

  private async load(deadline?: AbortSignal): Promise<DiscoveredTarget[]> {
    const businessApps: BusinessApp[] = ['seal', 'expenses']
    const lists = await Promise.all(businessApps.map(async (business) => {
      const origin = this.origins[business]
      const response = await this.fetchImpl(`${origin}${DISCOVERY_PATH}`, {
        method: 'GET', redirect: 'error',
        signal: deadline ? AbortSignal.any([deadline, AbortSignal.timeout(DISCOVERY_TIMEOUT_MS)]) : AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
        headers: { 'x-trada-internal-token': this.internalToken },
      })
      if (response.status !== 200) throw new Error('Target discovery failed')
      return parseTargets(await readJsonLimited(response, MAX_DISCOVERY_BYTES), business, origin)
    }))
    return lists.flat()
  }

  async select(app: IngressOrganization, approvalCode: string, deadline?: AbortSignal): Promise<DiscoveredTarget> {
    const current = this.nowMs()
    let targets = this.cache && this.cache.expiresAt > current ? this.cache.targets : null
    if (!targets) {
      this.loading ??= this.load(deadline)
      try {
        targets = await this.loading
        this.cache = { targets, expiresAt: this.nowMs() + this.ttlMs }
      } catch {
        this.invalidate()
        throw new IngressReject(503)
      } finally { this.loading = null }
    }
    // Archived legacy revisions stay on their old public callback; only the
    // canonical receiving version is eligible for the new ingress.
    const matches = targets.filter((target) => target.appId === app.appId && target.tenantKey === app.tenantKey &&
      target.approvalCode === approvalCode && target.mode === 'receive')
    if (matches.length !== 1) throw new IngressReject(422)
    return matches[0]
  }
}
