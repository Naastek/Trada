import { stokaBusinessDate } from '../../shared/dates.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { requireAuth, requirePermission } from '../auth/permissions.js'
import { getConsumptionRate } from './inventoryService.js'
import { getParameterNumber } from '../parameters/parameterService.js'
import { feishuInventoriesSql } from '../feishuSheets/feishuSourceSql.js'

export function createInventoryRoutes() {
  const router = createMutationAwareRouter()
  const readInventory = requirePermission('entry.inventory.read')
  router.get('/inventories', requireAuth, readInventory, async (request, response, next) => {
    try {
      const asOfDate = stokaBusinessDate()
      const result = await request.pool.query(
        `select i.id,
                i.warehouse_id,
                i.product_id,
                i.on_hand_qty_ton,
                to_char(i.balance_date, 'YYYY-MM-DD') as balance_date,
                i.update_source,
                i.update_time,
                i.status,
                i.created_at,
                i.updated_at,
                w.warehouse_name,
                p.product_name,
                fs.fields as folio_snapshot
         from ${feishuInventoriesSql(false)} i
         left join warehouses w on w.id = i.warehouse_id
         left join products p on p.id = i.product_id
         left join inventory_snapshots isnap on isnap.warehouse_id=i.warehouse_id and isnap.product_id=i.product_id
           and isnap.source_snapshot_id=i.source_snapshot_id and isnap.superseded_at is null
         left join folio_business_snapshots fs on fs.source_table='inventory_snapshots' and fs.source_record_id=isnap.id
         order by w.warehouse_code, p.product_code`,
      )
      const lookbackDays = await getParameterNumber(request.pool, 'demand_consumption_lookback_days', 30)
      const rows = []
      for (const row of result.rows) {
        const dailyConsumptionTon = await getConsumptionRate(
          request.pool,
          String(row.warehouse_id),
          String(row.product_id),
          lookbackDays,
          asOfDate,
        )
        const onHand = Number(row.on_hand_qty_ton ?? 0)
        rows.push({
          ...row,
          daily_consumption_ton: dailyConsumptionTon.toFixed(3),
          runway_days: dailyConsumptionTon > 0 ? (onHand / dailyConsumptionTon).toFixed(1) : null,
        })
      }
      response.json({ rows })
    } catch (error) {
      next(error)
    }
  })
  // Guard the whole retired namespace, before any upload parsing or mutation.
  for (const route of ['/inventories', '/inventories/{*path}', '/inventory-transit/import/{*path}', '/inventory-import-templates', '/inventory-import-templates/{*path}']) {
    router.all(route, requireAuth, requirePermission('entry.inventory.write'), (_request, response) => {
      response.status(410).json({ code: 'FEISHU_SOURCE_ONLY', message: '库存与在途仅从飞书表格同步，请在飞书修改后重新同步' })
    })
  }
  return router
}
