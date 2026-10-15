import { currentSourceFingerprint } from '../calculation/calculationFreshness.js'
import { createHash } from 'node:crypto'
import type { Request } from 'express'
import { z } from 'zod'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { badRequest, HttpError, notFound } from '../../shared/errors.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import { assertCanAccessCustomer, getEffectivePermissionKeys, requireAuth, requirePermission, resolveCustomerIdFilter } from '../auth/permissions.js'
import { loadSupplyDemandDataset } from './supplyDemandDataset.js'
import { buildSupplyDemandPeriods, parseSupplyDemandQuery, supplyDemandBusinessDate } from './supplyDemandQuery.js'
import { SupplyDemandSessions, supplyDemandResponse } from './supplyDemandSession.js'
import type { SupplyDemandDataset, SupplyDemandPeriod, SupplyDemandQuery } from './supplyDemandTypes.js'
import { sendSupplyDemandExport } from './supplyDemandExport.js'
import { personalPlanViewIdentity } from '../customerPlan/personalPlanView.js'

type RouteOptions = {
  /** Dependency injection for tests only; production has no client-controlled date. */
  clock?: () => Date
  loader?: (pool: Queryable, query: SupplyDemandQuery, periods: SupplyDemandPeriod[], businessDate: string) => Promise<SupplyDemandDataset>
}

async function ownerKey(request: Request) {
  const user = request.currentUser!
  const scope = await resolveCustomerIdFilter(request.pool, user, undefined)
  const permissions = await getEffectivePermissionKeys(request.pool, user)
  return createHash('sha256').update(JSON.stringify([
    user.id, user.role, user.isPlatformAdmin === true, request.platformAuth?.sessionFingerprint ?? request.sessionID,
    scope ? [...scope].sort() : null, [...permissions].sort(), await currentSourceFingerprint(request.pool),
    personalPlanViewIdentity(), user.readonlyPreview?.id ?? null,
  ])).digest('hex')
}

async function readSnapshot<T>(pool: Queryable, work: (client: Queryable) => Promise<T>): Promise<T> {
  if (!isTransactionCapablePool(pool)) {
    // Only explicit transaction clients/test query adapters may enter here. Real application pools support connect.
    return work(pool)
  }
  const client = await pool.connect()
  try {
    await client.query('begin isolation level repeatable read read only')
    const value = await work(client)
    await client.query('commit')
    return value
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally { client.release() }
}

const detailSchema = z.object({ queryId: z.string().min(16).max(100), rowKey: z.string().min(1).max(300), periodKey: z.string().max(100).optional() }).strict()

export function createSupplyDemandTableRoutes(options: RouteOptions = {}) {
  const router = createMutationAwareRouter()
  const now = options.clock ?? (() => new Date())
  const sessions = new SupplyDemandSessions(() => now().getTime())
  router.use(requireAuth, requirePermission('workbench.full_matrix.read'))

  // POST is a read-only query envelope; it never invokes calculation, synchronization or business writes.
  router.post('/query', async (request, response, next) => {
    try {
      const owner = await ownerKey(request)
      const input = request.body ?? {}
      const existing = typeof input.queryId === 'string' ? sessions.get(input.queryId, owner) : null
      const query = parseSupplyDemandQuery(existing ? { ...existing.query, ...input } : input, supplyDemandBusinessDate(now()))
      const customers = await resolveCustomerIdFilter(request.pool, request.currentUser, query.customerIds.length ? query.customerIds : undefined)
      if (query.customerIds.length === 1) await assertCanAccessCustomer(request.pool, request.currentUser, query.customerIds[0])
      query.customerIds = customers ?? []
      let session = existing
      if (session) session = sessions.reuse(session, query, owner)
      else {
        const businessDate = supplyDemandBusinessDate(now())
        const periods = buildSupplyDemandPeriods(query)
        const dataset = await readSnapshot(request.pool, (client) => (options.loader ?? loadSupplyDemandDataset)(client, query, periods, businessDate))
        // A permission change or midnight during a slow read invalidates the result before exposure.
        if (request.destroyed && !request.complete) return
        if (owner !== await ownerKey(request)) throw new HttpError(403, '权限已改变，请刷新后重新查询')
        if (businessDate !== supplyDemandBusinessDate(now())) throw new HttpError(409, '已进入新的一天，请刷新后重新查询')
        session = sessions.create(dataset, query, owner)
      }
      response.setHeader('Cache-Control', 'no-store')
      response.json(supplyDemandResponse(session, session.id === existing?.id ? query.cursor : undefined))
    } catch (error) { next(error) }
  })

  router.get('/detail', async (request, response, next) => {
    try {
      const parsed = detailSchema.safeParse(request.query)
      if (!parsed.success) badRequest('明细查询参数不正确')
      const { queryId, rowKey, periodKey } = parsed.data
      const session = sessions.get(queryId, await ownerKey(request))
      const row = session.dataset.rows.find((candidate) => candidate.rowKey === rowKey)
      if (!row || !session.items.some((item) => item.rowKey === rowKey && (!periodKey || !item.periodKey || item.periodKey === periodKey))) notFound('当前结果中没有该组合')
      const period = periodKey ? session.dataset.periods.find((candidate) => candidate.key === periodKey) : null
      if (periodKey && !period) badRequest('明细日期段已失效')
      const from = period?.start ?? session.query.from; const to = period?.end ?? session.query.to
      const alerts = session.dataset.alerts.filter((alert) => alert.rowKey === rowKey && (
        alert.affectedDate ? alert.affectedDate >= from && alert.affectedDate <= to : !period
      ))
      const sources = session.dataset.sources.filter((source) => source.rowKey === rowKey).flatMap((source) => {
        if (source.kind === 'inventory') return [source]
        if (source.contributions) {
          const contributions = source.contributions.filter((point) => point.date >= from && point.date <= to)
          if (!contributions.length) return []
          return [{ ...source, contributions, qtyTon: Math.round(contributions.reduce((total, point) => total + point.qtyTon, 0) * 1000) / 1000 }]
        }
        return source.date && source.date >= from && source.date <= to ? [source] : []
      })
      // Preserve the event trail that explains a future window's opening balance,
      // including the D+1 replay before the business day. These quantities are
      // separate from observed-period demand and must not be added to it again.
      const openingSources = session.dataset.sources.filter((source) => source.rowKey === rowKey && source.kind !== 'inventory').flatMap((source) => {
        if (source.contributions) {
          const contributions = source.contributions.filter((point) => point.date < from)
          if (!contributions.length) return []
          return [{ ...source, contributions, qtyTon: Math.round(contributions.reduce((sum, point) => sum + point.qtyTon, 0) * 1000) / 1000 }]
        }
        return source.date && source.date < from ? [source] : []
      })
      response.setHeader('Cache-Control', 'no-store')
      response.json({ row, period: period ?? null, alerts, sources, openingSources, context: { warehouseId: row.warehouseId, productId: row.productId, from, to },
        readAt: session.dataset.readAt, expiresAt: new Date(session.expiresAt).toISOString() })
    } catch (error) { next(error) }
  })

  router.post('/export', async (request, response, next) => {
    try {
      const queryId = request.body?.queryId
      if (typeof queryId !== 'string' || queryId.length > 100) badRequest('请先查询表格再导出')
      const session = sessions.get(queryId, await ownerKey(request))
      await sendSupplyDemandExport(request, response, session)
    } catch (error) {
      if (response.headersSent) { response.destroy(error instanceof Error ? error : undefined); return }
      next(error)
    }
  })
  return router
}
