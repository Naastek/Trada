import { Router } from 'express'
import { requireAuth, requireRole } from '../auth/permissions'
import { deleteInventory, updateInventory, upsertInventory } from './inventoryService'

export function createInventoryRoutes() {
  const router = Router()
  router.get('/inventories', requireAuth, async (request, response, next) => {
    try {
      const result = await request.pool.query(
        `select i.id,
                i.warehouse_id,
                i.product_id,
                i.on_hand_qty_ton,
                i.available_qty_ton,
                i.allocated_qty_ton,
                i.safety_stock_qty_ton,
                i.expiry_date,
                i.update_source,
                i.update_time,
                i.status,
                i.created_at,
                i.updated_at,
                w.warehouse_name,
                p.product_name
         from inventories i
         left join warehouses w on w.id = i.warehouse_id
         left join products p on p.id = i.product_id
         order by w.warehouse_code, p.product_code`,
      )
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })
  router.post('/inventories', requireAuth, requireRole('admin', 'planner', 'upstream_china'), async (request, response, next) => {
    try {
      response.status(201).json({ row: await upsertInventory(request.pool, request.currentUser?.id, request.body) })
    } catch (error) {
      next(error)
    }
  })
  router.patch('/inventories/:id', requireAuth, requireRole('admin', 'planner', 'upstream_china'), async (request, response, next) => {
    try {
      response.json({ row: await updateInventory(request.pool, request.currentUser?.id, String(request.params.id), request.body) })
    } catch (error) {
      next(error)
    }
  })
  router.delete('/inventories/:id', requireAuth, requireRole('admin', 'planner', 'upstream_china'), async (request, response, next) => {
    try {
      response.json({ row: await deleteInventory(request.pool, request.currentUser?.id, String(request.params.id)) })
    } catch (error) {
      next(error)
    }
  })
  return router
}
