import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { badRequest } from '../../shared/errors.js'
import { requireAllPermissions, requireAuth, requirePermission } from '../auth/permissions.js'
import { confirmInventoryTransitImport, previewInventoryTransitImport } from './inventoryTransitImportService.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import { normalizeBulkIds, requiredBulkRows } from '../shared/bulkInput.js'
import { createXlsxUpload, requireUploadedXlsx } from '../shared/xlsxImportTransport.js'
import { alignInventory, deleteInventories, deleteInventory, getConsumptionRate, updateInventory, upsertInventory } from './inventoryService.js'
import { correctInventoryEffectiveDates } from './inventoryEffectiveDateService.js'
import { getParameterNumber } from '../parameters/parameterService.js'
import {
  confirmInventoryImport,
  inspectInventoryWorkbook,
  previewInventoryImport,
} from './inventoryXlsxService.js'
import {
  createInventoryImportTemplate,
  deleteInventoryImportTemplate,
  listInventoryImportTemplates,
  setDefaultInventoryImportTemplate,
} from './inventoryImportTemplateService.js'

export function createInventoryRoutes() {
  const router = createMutationAwareRouter()
  const upload = createXlsxUpload()
  const readInventory = requirePermission('entry.inventory.read')
  const writeInventory = requirePermission('entry.inventory.write')
  const writeInventoryTransit = [requireAuth, requireAllPermissions('entry.inventory.write', 'entry.shipments.write')]

  router.get('/inventory-transit/import/templates', ...writeInventoryTransit, async (request, response, next) => {
    try { response.json({ rows: await listInventoryImportTemplates(request.pool) }) } catch (error) { next(error) }
  })
  router.post('/inventory-transit/import/preview', ...writeInventoryTransit, upload.single('file'), async (request, response, next) => {
    try {
      const file = requireUploadedXlsx(request, response, '请上传库存与在途明细文件')
      if (!file) return
      response.json(await previewInventoryTransitImport(request.pool, request.currentUser?.id, file, request.body ?? {}))
    } catch (error) { next(error) }
  })
  router.post('/inventory-transit/import/confirm', ...writeInventoryTransit, upload.single('file'), async (request, response, next) => {
    try {
      const file = requireUploadedXlsx(request, response, '请上传库存与在途明细文件')
      if (!file) return
      response.json(await withAutomaticCalculation(request, (client) => confirmInventoryTransitImport(client, request.currentUser?.id, file, {
        ...request.body, confirmationToken: request.get('X-Import-Preview-Token'),
      })))
    } catch (error) { next(error) }
  })

  router.get('/inventory-import-templates', requireAuth, writeInventory, async (request, response, next) => {
    try {
      response.json({ rows: await listInventoryImportTemplates(request.pool) })
    } catch (error) {
      next(error)
    }
  })
  router.post('/inventory-import-templates', requireAuth, writeInventory, async (request, response, next) => {
    try {
      response.status(201).json({
        row: await createInventoryImportTemplate(request.pool, request.currentUser?.id, request.body),
      })
    } catch (error) {
      next(error)
    }
  })
  router.post('/inventory-import-templates/:id/default', requireAuth, writeInventory, async (request, response, next) => {
    try {
      response.json({
        row: await setDefaultInventoryImportTemplate(
          request.pool,
          request.currentUser?.id,
          String(request.params.id),
        ),
      })
    } catch (error) {
      next(error)
    }
  })
  router.delete('/inventory-import-templates/:id', requireAuth, writeInventory, async (request, response, next) => {
    try {
      response.json({
        row: await deleteInventoryImportTemplate(
          request.pool,
          request.currentUser?.id,
          String(request.params.id),
        ),
      })
    } catch (error) {
      next(error)
    }
  })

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
                to_char(i.balance_date, 'YYYY-MM-DD') as balance_date,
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
  router.post('/inventories/import/inspect', requireAuth, writeInventory, upload.single('file'), async (request, response, next) => {
    try {
      const file = requireUploadedXlsx(request, response, '请上传库存数据文件')
      if (!file) return
      response.json(await inspectInventoryWorkbook(file, request.query.dataStartRow ?? 2))
    } catch (error) {
      next(error)
    }
  })
  router.post('/inventories/import/preview', requireAuth, writeInventory, upload.single('file'), async (request, response, next) => {
    try {
      const file = requireUploadedXlsx(request, response, '请上传已填写库存数据文件')
      if (!file) return
      response.json(await previewInventoryImport(request.pool, request.currentUser?.id, file, {
        templateId: request.query.templateId,
        balanceDate: request.query.balanceDate,
      }))
    } catch (error) {
      next(error)
    }
  })
  router.post('/inventories/import/confirm', requireAuth, writeInventory, upload.single('file'), async (request, response, next) => {
    try {
      const file = requireUploadedXlsx(request, response, '请上传已填写库存数据文件')
      if (!file) return
      response.json(await withAutomaticCalculation(
        request,
        (client) => confirmInventoryImport(client, request.currentUser?.id, file, {
          templateId: request.query.templateId,
          balanceDate: request.query.balanceDate,
          confirmationToken: request.get('X-Import-Preview-Token'),
        }),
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
  router.post('/inventories/bulk-align', requireAuth, writeInventory, async (request, response, next) => {
    try {
      const rows = requiredBulkRows(request.body?.rows, '请至少填写一条库存对齐记录')
      const reason = String(request.body?.reason ?? '').trim()
      if (!reason) badRequest('请填写库存对齐原因')
      const normalizedRows = rows.map((row) => ({
        id: row.id === undefined || row.id === null || row.id === '' ? undefined : String(row.id).trim(),
        warehouseId: String(row.warehouseId ?? '').trim(),
        productId: String(row.productId ?? '').trim(),
        onHandQtyTon: row.onHandQtyTon,
      })).sort((left, right) =>
        left.warehouseId.localeCompare(right.warehouseId)
        || left.productId.localeCompare(right.productId)
        || (left.id ?? '').localeCompare(right.id ?? ''),
      )
      const buckets = new Set<string>()
      for (const row of normalizedRows) {
        const bucket = `${row.warehouseId}\u0000${row.productId}`
        if (buckets.has(bucket)) {
          badRequest('批量库存对齐不能包含重复的仓库和产品组合')
        }
        buckets.add(bucket)
      }
      response.json(await withAutomaticCalculation(request, async (client) => {
        const alignedRows = []
        for (const row of normalizedRows) {
          alignedRows.push(await alignInventory(client, request.currentUser?.id, {
            ...row,
            balanceDate: request.body?.balanceDate,
            reason,
          }))
        }
        return { updatedCount: alignedRows.length, rows: alignedRows }
      }))
    } catch (error) {
      next(error)
    }
  })
  router.post('/inventories/bulk-effective-date', requireAuth, writeInventory, async (request, response, next) => {
    try {
      const ids = normalizeBulkIds(request.body?.ids, '请选择要修改库存有效日期的记录')
      response.json(await withAutomaticCalculation(request, async (client) => {
        const rows = await correctInventoryEffectiveDates(client, request.currentUser?.id, ids, {
          balanceDate: request.body?.balanceDate,
          reason: request.body?.reason,
          expectedRows: request.body?.expectedRows,
        })
        return { updatedCount: rows.length, rows }
      }))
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
  router.post('/inventories/bulk-delete', requireAuth, writeInventory, async (request, response, next) => {
    try {
      const ids = normalizeBulkIds(request.body?.ids, '请选择要删除的库存记录')
      response.json(await withAutomaticCalculation(request, async (client) => {
        const rows = await deleteInventories(client, request.currentUser?.id, ids)
        return { deletedCount: rows.length, rows }
      }))
    } catch (error) {
      next(error)
    }
  })
  return router
}
