import { Router } from 'express'
import { requireAuth, requireRole } from '../auth/permissions'
import { createDemand, createHistoricalForecastDemand, deleteDemand, listEffectiveDemandRows, updateDemand } from './demandService'

export function createDemandRoutes() {
  const router = Router()
  router.get('/demands', requireAuth, async (request, response, next) => {
    try {
      const result = await request.pool.query(
        `select d.*, c.customer_name, dc.dc_name, p.product_name
         from demand_plans d
         left join customers c on c.id = d.customer_id
         left join customer_dcs dc on dc.id = d.dc_id
         left join products p on p.id = d.product_id
         where d.status not in ('cancelled', 'deleted')
         order by d.demand_date`,
      )
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })
  router.get('/effective-demands', requireAuth, async (request, response, next) => {
    try {
      const rows = await listEffectiveDemandRows(request.pool, {
        customerId: request.query.customerId,
        dcId: request.query.dcId,
        productId: request.query.productId,
        date: request.query.date,
      })
      response.json({ rows })
    } catch (error) {
      next(error)
    }
  })
  router.post('/demands', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      const result = await createDemand(request.pool, request.currentUser?.id, request.body)
      response.status(201).json('rows' in result ? result : { row: result })
    } catch (error) {
      next(error)
    }
  })
  router.post('/historical-forecasts', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      response
        .status(201)
        .json({ row: await createHistoricalForecastDemand(request.pool, request.currentUser?.id, request.body) })
    } catch (error) {
      next(error)
    }
  })
  router.patch('/demands/:id', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      response.json({ row: await updateDemand(request.pool, request.currentUser?.id, String(request.params.id), request.body) })
    } catch (error) {
      next(error)
    }
  })
  router.delete('/demands/:id', requireAuth, requireRole('admin', 'planner'), async (request, response, next) => {
    try {
      response.json({ row: await deleteDemand(request.pool, request.currentUser?.id, String(request.params.id)) })
    } catch (error) {
      next(error)
    }
  })
  return router
}
