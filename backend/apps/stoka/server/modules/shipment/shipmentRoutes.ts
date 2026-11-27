import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import { publishStokaDataChange } from '../dataEvents/dataEvents.js'
import { saveShipmentDelay } from './shipmentDelayService.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { sendConditionalJson } from '../../shared/conditionalJson.js'
import { requireAuth, requirePermission } from '../auth/permissions.js'
import { listWeeklyShipmentSchedule, listWeeklyShipmentSnapshots } from './shipmentWeeklyScheduleService.js'

export function createShipmentRoutes() {
  const router = createMutationAwareRouter()
  const readShipments = [requireAuth, requirePermission('entry.shipments.read')]
  router.get('/shipments', ...readShipments, async (request, response, next) => {
    try { sendConditionalJson(request, response, { rows: await listWeeklyShipmentSchedule(request.pool) }, { readonlyPreview: Boolean(request.currentUser?.readonlyPreview) }) } catch (error) { next(error) }
  })
  router.get('/shipments/snapshots', ...readShipments, async (request, response, next) => {
    try { response.json({ rows: await listWeeklyShipmentSnapshots(request.pool) }) } catch (error) { next(error) }
  })
  router.patch('/shipments/:id/delay', ...readShipments, requirePermission('entry.shipments.write'), async (request, response, next) => {
    try {
      const result = await withAutomaticCalculation(request, (client) =>
        saveShipmentDelay(client, request.currentUser!.id, String(request.params.id), request.body ?? {}))
      if (result.updatedCount > 0) publishStokaDataChange(request.pool, 'shipment-delay', result.calculation.calculationRunId)
      response.json(result)
    } catch (error) { next(error) }
  })
  for (const route of ['/shipments', '/shipments/{*path}']) {
    router.all(route, requireAuth, requirePermission('entry.shipments.write'), (_request, response) => {
      response.status(410).json({ code: 'WEB_MATRIX_ONLY', message: '请通过库存与船期网页矩阵维护，旧导入与单条写接口已停用' })
    })
  }
  return router
}
