import { badRequest } from '../../shared/errors.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { requireAllPermissions, requireAuth, requirePermission } from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import { createXlsxUpload, requireUploadedXlsx, sendXlsx } from '../shared/xlsxImportTransport.js'
import {
  calculateShipmentDates,
  createShipment,
  deleteShipment,
  deleteShipments,
  enterShipmentInventory,
  listShipments,
  notifyShipmentInventoryReminder,
  removeShipmentFromHistory,
  undoShipmentInventoryEntry,
  updateShipment,
} from './shipmentService.js'
import {
  confirmShipmentImport,
  createShipmentTemplateWorkbook,
  previewShipmentImport,
} from './shipmentXlsxService.js'
import { getXsyMappings, putXsyMappings, XSY_SOURCE_KEY } from './shipmentXsyImportService.js'

export function createShipmentRoutes() {
  const router = createMutationAwareRouter()
  const upload = createXlsxUpload()
  const readShipments = requirePermission('entry.shipments.read')
  const writeShipments = [requireAuth, requirePermission('entry.shipments.write')]
  const inventoryWrite = [requireAuth, requirePermission('entry.inventory.write')]
  const removeFromHistory = [requireAuth, requireAllPermissions('entry.shipments.read', 'entry.inventory.write')]

  router.get('/shipments', requireAuth, readShipments, async (request, response, next) => {
    try {
      response.json({ rows: await listShipments(request.pool) })
    } catch (error) {
      next(error)
    }
  })
  router.get('/shipments/template', ...writeShipments, async (request, response, next) => {
    try {
      const buffer = await createShipmentTemplateWorkbook(request.pool)
      sendXlsx(response, buffer, 'stoka-shipment-template.xlsx')
    } catch (error) {
      next(error)
    }
  })
  router.get('/shipments/import/mappings', ...writeShipments, async (request, response, next) => {
    try {
      if (String(request.query.sourceKey ?? '') !== XSY_SOURCE_KEY) {
        badRequest('暂只支持 XSY 船期导入映射')
      }
      response.json(await getXsyMappings(request.pool))
    } catch (error) {
      next(error)
    }
  })
  router.put('/shipments/import/mappings', ...writeShipments, async (request, response, next) => {
    try {
      response.json(await putXsyMappings(request.pool, request.currentUser?.id, request.body))
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments/import/preview', ...writeShipments, upload.single('file'), async (request, response, next) => {
    try {
      const file = requireUploadedXlsx(request, response, '请上传已填写船期安排数据文件')
      if (!file) return
      response.json(await previewShipmentImport(request.pool, file, { scope: request.body?.scope }))
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments/import/confirm', ...writeShipments, upload.single('file'), async (request, response, next) => {
    try {
      const file = requireUploadedXlsx(request, response, '请上传已填写船期安排数据文件')
      if (!file) return
      response.json(await withAutomaticCalculation(
        request,
        (client) => confirmShipmentImport(client, request.currentUser?.id, file, {
          mappingRevision: request.body?.mappingRevision,
          scope: request.body?.scope,
        }),
      ))
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments', ...writeShipments, async (request, response, next) => {
    try {
      response.status(201).json(await withAutomaticCalculation(request, async (client) => ({
        row: await createShipment(client, request.currentUser?.id, request.body),
      })))
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments/calculate-dates', requireAuth, readShipments, async (request, response, next) => {
    try {
      response.json(await calculateShipmentDates(request.pool, request.body ?? {}))
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments/bulk', ...writeShipments, async (request, response, next) => {
    try {
      const lines = Array.isArray(request.body?.lines) ? request.body.lines : []
      if (lines.length === 0) {
        badRequest('请至少填写一个产品和数量')
      }
      response.status(201).json(await withAutomaticCalculation(request, async (client) => {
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
        return { rows: created }
      }))
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments/bulk-delete', ...writeShipments, async (request, response, next) => {
    try {
      const ids = Array.isArray(request.body?.ids)
        ? request.body.ids.map((id: unknown) => String(id ?? '').trim()).filter(Boolean)
        : []
      if (!ids.length) badRequest('请选择要删除的船期安排记录')
      response.json(await withAutomaticCalculation(
        request,
        (client) => deleteShipments(client, request.currentUser?.id, ids),
      ))
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments/:id/inventory-reminder/notify', ...writeShipments, async (request, response, next) => {
    try {
      response.json({ row: await notifyShipmentInventoryReminder(request.pool, request.currentUser?.id, String(request.params.id)) })
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments/:id/enter-inventory', ...inventoryWrite, async (request, response, next) => {
    try {
      const shipmentId = String(request.params.id)
      response.json(await withAutomaticCalculation(
        request,
        (client) => enterShipmentInventory(client, request.currentUser?.id, shipmentId),
      ))
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments/:id/undo-inventory-entry', ...inventoryWrite, async (request, response, next) => {
    try {
      const shipmentId = String(request.params.id)
      response.json(await withAutomaticCalculation(
        request,
        (client) => undoShipmentInventoryEntry(client, request.currentUser?.id, shipmentId),
      ))
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments/:id/remove-from-history', ...removeFromHistory, async (request, response, next) => {
    try {
      const shipmentId = String(request.params.id)
      response.json(await withAutomaticCalculation(
        request,
        async (client) => ({ row: await removeShipmentFromHistory(client, request.currentUser?.id, shipmentId) }),
      ))
    } catch (error) {
      next(error)
    }
  })
  router.patch('/shipments/:id', ...writeShipments, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, async (client) => ({
        row: await updateShipment(client, request.currentUser?.id, String(request.params.id), request.body),
      })))
    } catch (error) {
      next(error)
    }
  })
  router.delete('/shipments/:id', ...writeShipments, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, async (client) => ({
        row: await deleteShipment(client, request.currentUser?.id, String(request.params.id)),
      })))
    } catch (error) {
      next(error)
    }
  })
  return router
}
