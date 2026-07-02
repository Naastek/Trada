import { Router, type Response } from 'express'
import multer from 'multer'
import { badRequest } from '../../shared/errors.js'
import type { Queryable, TransactionCapable } from '../../shared/types.js'
import { INVENTORY_WRITE_ROLES, SHIPMENT_READ_ROLES, requireAuth, requireRole } from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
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

function sendXlsx(response: Response, buffer: Buffer, filename: string) {
  response.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  response.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
  response.setHeader('Content-Length', String(buffer.length))
  response.end(buffer)
}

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
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } })
  const readRoles = requireRole(...SHIPMENT_READ_ROLES)
  const manage = [requireAuth, requireRole('admin', 'sales_assistant', 'upstream_singapore')]
  const inventoryWrite = [requireAuth, requireRole(...INVENTORY_WRITE_ROLES)]
  const removeFromHistory = [requireAuth, requireRole(...INVENTORY_WRITE_ROLES.filter((role) => SHIPMENT_READ_ROLES.includes(role)))]

  router.get('/shipments', requireAuth, readRoles, async (request, response, next) => {
    try {
      response.json({ rows: await listShipments(request.pool) })
    } catch (error) {
      next(error)
    }
  })
  router.get('/shipments/template', ...manage, async (request, response, next) => {
    try {
      const buffer = await createShipmentTemplateWorkbook(request.pool)
      sendXlsx(response, buffer, 'stoka-shipment-template.xlsx')
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments/import/preview', ...manage, upload.single('file'), async (request, response, next) => {
    try {
      if (!request.file?.buffer) {
        response.status(400).json({ message: '请上传已填写船期安排数据文件' })
        return
      }
      response.json(await previewShipmentImport(request.pool, request.file.buffer))
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments/import/confirm', ...manage, upload.single('file'), async (request, response, next) => {
    try {
      if (!request.file?.buffer) {
        response.status(400).json({ message: '请上传已填写船期安排数据文件' })
        return
      }
      response.json(await withAutomaticCalculation(request, await confirmShipmentImport(request.pool, request.currentUser?.id, request.file.buffer)))
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments', ...manage, async (request, response, next) => {
    try {
      response.status(201).json(await withAutomaticCalculation(request, { row: await createShipment(request.pool, request.currentUser?.id, request.body) }))
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments/calculate-dates', requireAuth, readRoles, async (request, response, next) => {
    try {
      response.json(await calculateShipmentDates(request.pool, request.body ?? {}))
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments/bulk', ...manage, async (request, response, next) => {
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
      response.status(201).json(await withAutomaticCalculation(request, { rows }))
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments/bulk-delete', ...manage, async (request, response, next) => {
    try {
      const ids = Array.isArray(request.body?.ids)
        ? request.body.ids.map((id: unknown) => String(id ?? '').trim()).filter(Boolean)
        : []
      if (!ids.length) badRequest('请选择要删除的船期安排记录')
      response.json(await withAutomaticCalculation(request, await deleteShipments(request.pool, request.currentUser?.id, ids)))
    } catch (error) {
      next(error)
    }
  })
  router.post('/shipments/:id/inventory-reminder/notify', ...manage, async (request, response, next) => {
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
        await enterShipmentInventory(request.pool, request.currentUser?.id, shipmentId),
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
        await undoShipmentInventoryEntry(request.pool, request.currentUser?.id, shipmentId),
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
        { row: await removeShipmentFromHistory(request.pool, request.currentUser?.id, shipmentId) },
      ))
    } catch (error) {
      next(error)
    }
  })
  router.patch('/shipments/:id', ...manage, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, { row: await updateShipment(request.pool, request.currentUser?.id, String(request.params.id), request.body) }))
    } catch (error) {
      next(error)
    }
  })
  router.delete('/shipments/:id', ...manage, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, { row: await deleteShipment(request.pool, request.currentUser?.id, String(request.params.id)) }))
    } catch (error) {
      next(error)
    }
  })
  return router
}
