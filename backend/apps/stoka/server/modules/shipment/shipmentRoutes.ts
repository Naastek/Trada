import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { requireAuth, requirePermission } from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import { createXlsxUpload, requireUploadedXlsx } from '../shared/xlsxImportTransport.js'
import { listInventoryImportTemplates } from '../inventory/inventoryImportTemplateService.js'
import { listShipments } from './shipmentService.js'
import {
  confirmWeeklyShipmentSchedule,
  listWeeklyShipmentSchedule,
  listWeeklyShipmentSnapshots,
  previewWeeklyShipmentSchedule,
} from './shipmentWeeklyScheduleService.js'

export function createShipmentRoutes() {
  const router = createMutationAwareRouter()
  const upload = createXlsxUpload()
  const readShipments = [requireAuth, requirePermission('entry.shipments.read')]
  const writeShipments = [requireAuth, requirePermission('entry.shipments.write')]

  router.get('/shipments', ...readShipments, async (request, response, next) => {
    try {
      response.json({ rows: await listWeeklyShipmentSchedule(request.pool) })
    } catch (error) { next(error) }
  })
  router.get('/shipments/snapshots', ...readShipments, async (request, response, next) => {
    try {
      response.json({ rows: await listWeeklyShipmentSnapshots(request.pool) })
    } catch (error) { next(error) }
  })
  router.get('/shipments/legacy', ...readShipments, async (request, response, next) => {
    try {
      response.json({ rows: await listShipments(request.pool) })
    } catch (error) { next(error) }
  })
  router.get('/shipments/import/templates', ...writeShipments, async (request, response, next) => {
    try {
      response.json({ rows: await listInventoryImportTemplates(request.pool) })
    } catch (error) { next(error) }
  })
  router.post('/shipments/import/preview', ...writeShipments, upload.single('file'), async (request, response, next) => {
    try {
      const file = requireUploadedXlsx(request, response, '请上传每周在途快照文件')
      if (!file) return
      response.json(await previewWeeklyShipmentSchedule(request.pool, request.currentUser?.id, file, request.body ?? {}))
    } catch (error) { next(error) }
  })
  router.post('/shipments/import/confirm', ...writeShipments, upload.single('file'), async (request, response, next) => {
    try {
      const file = requireUploadedXlsx(request, response, '请上传每周在途快照文件')
      if (!file) return
      response.json(await withAutomaticCalculation(request, (client) => confirmWeeklyShipmentSchedule(client, request.currentUser?.id, file, {
        ...request.body,
        confirmationToken: request.get('X-Import-Preview-Token'),
      })))
    } catch (error) { next(error) }
  })
  router.all('/shipments', ...writeShipments, (_request, response) => {
    response.status(410).json({ message: '逐票船期录入已退役，请使用每周在途快照导入' })
  })
  router.all('/shipments/:id', ...writeShipments, (_request, response) => {
    response.status(410).json({ message: '逐票船期操作已退役，请使用每周在途快照导入' })
  })
  return router
}
