import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import type { Queryable } from '../../shared/types.js'
import { requireAuth } from '../auth/permissions.js'

export type DataChangeReason = 'plan-amplification' | 'inventory-matrix' | 'customer-plan-matrix' | 'feishu-sync' | 'shipment-delay' | 'planning-products' | 'planning-customers'
type Change = { revision: string; reason: DataChangeReason }
type State = { current: Change; listeners: Set<(change: Change) => void> }
const states = new WeakMap<Queryable, State>()
function state(pool: Queryable): State {
  let value = states.get(pool)
  if (!value) {
    value = { current: { revision: randomUUID(), reason: 'inventory-matrix' }, listeners: new Set() }
    states.set(pool, value)
  }
  return value
}

// Call only after the source transaction has committed. No business records,
// counts, actor identities, or connector settings are sent to subscribers.
export function publishStokaDataChange(pool: Queryable, reason: DataChangeReason, revision?: string) {
  const current = state(pool)
  current.current = { revision: revision ?? randomUUID(), reason }
  for (const listener of current.listeners) listener(current.current)
}

export function createDataEventRoutes() {
  const router = Router()
  // These routes return their calculation response only after COMMIT. Restrict
  // invalidation to approved causes; previews/settings are excluded.
  router.use((request, response, next) => {
    const reason: DataChangeReason | null = request.method === 'POST' && request.path === '/plan-amplifications/publish'
      ? 'plan-amplification'
      : request.method === 'PUT' && /^\/inventory-matrix\/products\/[^/]+$/.test(request.path)
        ? 'inventory-matrix'
        : null
    if (reason) {
      const json = response.json.bind(response)
      response.json = (body: { updatedCount?: number; calculation?: { calculationRunId?: string } }) => {
        if (response.statusCode >= 200 && response.statusCode < 300 && body?.calculation?.calculationRunId
          && (reason !== 'plan-amplification' || (body.updatedCount ?? 0) > 0)) {
          publishStokaDataChange(request.pool, reason, body.calculation.calculationRunId)
        }
        return json(body)
      }
    }
    next()
  })
  router.get('/data-events', requireAuth, (request, response) => {
    response.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' })
    response.flushHeaders()
    const current = state(request.pool)
    const send = (event: string, change: Change) => response.write(`event: ${event}\ndata: ${JSON.stringify(change)}\n\n`)
    const listener = (change: Change) => { send('change', change) }
    current.listeners.add(listener)
    send('ready', current.current)
    // Transport keepalive only: no database/source read and no UI invalidation.
    const heartbeat = setInterval(() => response.write(': keepalive\n\n'), 25000)
    heartbeat.unref()
    response.on('close', () => { clearInterval(heartbeat); current.listeners.delete(listener) })
  })
  return router
}
