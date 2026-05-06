import { Router } from 'express'
import { badRequest } from '../../shared/errors'
import type { Queryable, TransactionCapable } from '../../shared/types'
import { requireAuth, requireRole } from '../auth/permissions'
import { calculateShipmentDates, createShipment, deleteShipment, updateShipment } from './shipmentService'

function canConnect(pool: Queryable): pool is Queryable & TransactionCapable {
  return typeof (pool as Partial<TransactionCapable>).connect === 'function'
}

async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!canConnect(pool)) {
    return work(pool)
  }
  const client = await pool.connect()
  try {
    await client.query('begin')
    const result = await work(client)
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
}

export function createShipmentRoutes() {
  const router = Router()
  router.get('/shipments', requireAuth, async (request, response, next) => {
    try {
      const result = await request.pool.query(
        `select s.*, p.product_name, w.warehouse_name
         from shipments s
         left join products p on p.id = s.product_id
         left join warehouses w on w.id = s.target_warehouse_id
         where s.status not in ('cancelled', 'deleted')
         order by s.eta nulls last, s.expected_available_date nulls last`,
      )
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      response.status(201).json({ row: await createShipment(request.pool, request.currentUser?.id, request.body) })
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments/calculate-dates', requireAuth, async (request, response, next) => {
    try {
      response.json(await calculateShipmentDates(request.pool, request.body ?? {}))
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments/bulk', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      const lines = Array.isArray(request.body?.lines) ? request.body.lines : []
      if (lines.length === 0) {
        badRequest('请至少填写一个产品和数量')
      }
      const rows = await withTransaction(request.pool, async (client) => {
        const created = []
        for (const line of lines) {
          created.push(
            await createShipment(client, request.currentUser?.id, {
              ...request.body,
              shipmentCode: '',
              productId: line.productId,
              quantityTon: line.quantityTon,
            }),
          )
        }
        return created
      })
      response.status(201).json({ rows })
    } catch (error) {
      next(error)
    }
  })
  router.patch('/shipments/:id', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      response.json({ row: await updateShipment(request.pool, request.currentUser?.id, String(request.params.id), request.body) })
    } catch (error) {
      next(error)
    }
  })
  router.delete('/shipments/:id', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      response.json({ row: await deleteShipment(request.pool, request.currentUser?.id, String(request.params.id)) })
    } catch (error) {
      next(error)
    }
  })
  return router
}
