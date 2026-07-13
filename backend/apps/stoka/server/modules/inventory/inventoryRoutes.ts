import type { Response } from 'express'
import multer from 'multer'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { requireAuth, requirePermission } from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import { alignInventory, deleteInventory, getConsumptionRate, updateInventory, upsertInventory } from './inventoryService.js'
import { getParameterNumber } from '../parameters/parameterService.js'
import {
  confirmInventoryImport,
  createInventoryTemplateWorkbook,
  previewInventoryImport,
} from './inventoryXlsxService.js'

function sendXlsx(response: Response, buffer: Buffer, filename: string) {
  response.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  response.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
  response.setHeader('Content-Length', String(buffer.length))
  response.end(buffer)
}

export function createInventoryRoutes() {
  const router = createMutationAwareRouter()
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } })
  const readInventory = requirePermission('entry.inventory.read')
  const writeInventory = requirePermission('entry.inventory.write')

  router.get('/inventories', requireAuth, readInventory, async (request, response, next) => {
    try {
      const result = await request.pool.query(
        `select i.id,
                i.warehouse_id,
                i.product_id,
                i.on_hand_qty_ton,
                i.available_qty_ton,
                i.allocated_qty_ton,
                i.frozen_qty_ton,
                i.safety_stock_qty_ton,
                i.expiry_date,
                i.balance_date,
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
      const lookbackDays = await getParameterNumber(request.pool, 'demand_consumption_lookback_days', 30)
      const rows = []
      for (const row of result.rows) {
        const dailyConsumptionTon = await getConsumptionRate(
          request.pool,
          String(row.warehouse_id),
          String(row.product_id),
          lookbackDays,
        )
        const onHand = Number(row.on_hand_qty_ton ?? 0)
        const safety = Number(row.safety_stock_qty_ton ?? 0)
        const frozen = Number(row.frozen_qty_ton ?? 0)
        rows.push({
          ...row,
          daily_consumption_ton: dailyConsumptionTon.toFixed(3),
          runway_days: dailyConsumptionTon > 0 ? ((onHand - safety - frozen) / dailyConsumptionTon).toFixed(1) : null,
        })
      }
      response.json({ rows })
    } catch (error) {
      next(error)
    }
  })
  router.get('/inventories/template', requireAuth, writeInventory, async (request, response, next) => {
    try {
      const buffer = await createInventoryTemplateWorkbook(request.pool)
      sendXlsx(response, buffer, 'stoka-inventory-template.xlsx')
    } catch (error) {
      next(error)
    }
  })
  router.post('/inventories/import/preview', requireAuth, writeInventory, upload.single('file'), async (request, response, next) => {
    try {
      if (!request.file?.buffer) {
        response.status(400).json({ message: '请上传已填写库存数据文件' })
        return
      }
      response.json(await previewInventoryImport(request.pool, request.file.buffer))
    } catch (error) {
      next(error)
    }
  })
  router.post('/inventories/import/confirm', requireAuth, writeInventory, upload.single('file'), async (request, response, next) => {
    try {
      if (!request.file?.buffer) {
        response.status(400).json({ message: '请上传已填写库存数据文件' })
        return
      }
      response.json(await withAutomaticCalculation(
        request,
        (client) => confirmInventoryImport(client, request.currentUser?.id, request.file!.buffer),
      ))
    } catch (error) {
      next(error)
    }
  })
  router.post('/inventories', requireAuth, writeInventory, async (request, response, next) => {
    try {
      response.status(201).json(await withAutomaticCalculation(request, async (client) => ({
        row: await upsertInventory(client, request.currentUser?.id, request.body),
      })))
    } catch (error) {
      next(error)
    }
  })
  router.post('/inventories/align', requireAuth, writeInventory, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, async (client) => ({
        row: await alignInventory(client, request.currentUser?.id, request.body),
      })))
    } catch (error) {
      next(error)
    }
  })
  router.patch('/inventories/:id', requireAuth, writeInventory, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, async (client) => ({
        row: await updateInventory(client, request.currentUser?.id, String(request.params.id), request.body),
      })))
    } catch (error) {
      next(error)
    }
  })
  router.delete('/inventories/:id', requireAuth, writeInventory, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, async (client) => ({
        row: await deleteInventory(client, request.currentUser?.id, String(request.params.id)),
      })))
    } catch (error) {
      next(error)
    }
  })
  return router
}
