import { stokaBusinessDate } from '../../shared/dates.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { sendConditionalJson } from '../../shared/conditionalJson.js'
import { requireAuth, requirePermission } from '../auth/permissions.js'
import { consumptionRateMapKey, getConsumptionRates } from './inventoryService.js'
import { getParameterNumber } from '../parameters/parameterService.js'
import { activeInventoriesSql } from './inventorySourceSql.js'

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
         from ${activeInventoriesSql(false)} i
         left join warehouses w on w.id = i.warehouse_id
         left join products p on p.id = i.product_id
         left join inventory_snapshots isnap on isnap.warehouse_id=i.warehouse_id and isnap.product_id=i.product_id
           and isnap.source_snapshot_id=i.source_snapshot_id and isnap.superseded_at is null
         left join folio_business_snapshots fs on fs.source_table='inventory_snapshots' and fs.source_record_id=isnap.id
         order by w.warehouse_code, p.product_code`,
      )
      const lookbackDays = await getParameterNumber(request.pool, 'demand_consumption_lookback_days', 30)
      const consumptionRates = await getConsumptionRates(
        request.pool,
        result.rows.map((row) => ({
          warehouseId: String(row.warehouse_id),
          productId: String(row.product_id),
        })),
        lookbackDays,
        asOfDate,
      )
      const rows = result.rows.map((row) => {
        const dailyConsumptionTon =
          consumptionRates.get(consumptionRateMapKey(String(row.warehouse_id), String(row.product_id))) ?? 0
        const onHand = Number(row.on_hand_qty_ton ?? 0)
        return {
          ...row,
          daily_consumption_ton: dailyConsumptionTon.toFixed(3),
          runway_days: dailyConsumptionTon > 0 ? (onHand / dailyConsumptionTon).toFixed(1) : null,
        }
      })
      sendConditionalJson(request, response, { rows }, { readonlyPreview: Boolean(request.currentUser?.readonlyPreview) })
    } catch (error) {
      next(error)
    }
  })
  // Guard the whole retired namespace, before any upload parsing or mutation.
  for (const route of ['/inventories', '/inventories/{*path}', '/inventory-transit/import/{*path}', '/inventory-import-templates', '/inventory-import-templates/{*path}']) {
    router.all(route, requireAuth, requirePermission('entry.inventory.write'), (_request, response) => {
      response.status(410).json({ code: 'WEB_MATRIX_ONLY', message: '请通过库存与船期网页矩阵维护，旧导入与单条写接口已停用' })
    })
  }
  return router
}
