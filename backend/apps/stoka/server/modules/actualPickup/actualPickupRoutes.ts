import { badRequest, notFound } from '../../shared/errors.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { assertCanAccessCustomer, getCustomerScope, requireAuth, requirePermission } from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import { normalizeBulkIds, requireAllowedPatch } from '../shared/bulkInput.js'
import { createXlsxUpload, requireUploadedXlsx, sendXlsx } from '../shared/xlsxImportTransport.js'
import type { Queryable } from '../../shared/types.js'
import {
  createCustomerOrder,
  deleteCustomerOrder,
  deleteCustomerOrders,
  getActualPickupFeasibility,
  listActualPickups,
  lockPickupBuckets,
  updateCustomerOrder,
} from './actualPickupService.js'
import {
  confirmActualPickupImport,
  createActualPickupTemplateWorkbook,
  previewActualPickupImport,
} from './actualPickupXlsxService.js'

function queryCustomerId(value: unknown) {
  const customerId = String(value ?? '').trim()
  if (!customerId) badRequest('请选择客户')
  return customerId
}

async function scopedFilters(request: Parameters<typeof withAutomaticCalculation>[0]) {
  const filters: Record<string, unknown> = { ...request.query }
  if (filters.customerId) {
    await assertCanAccessCustomer(request.pool, request.currentUser, String(filters.customerId))
  }
  if (request.currentUser) {
    const scope = await getCustomerScope(request.pool, request.currentUser)
    if (scope.restricted) filters.customerIds = scope.customerIds
  }
  return filters
}

async function assertCurrentOrderCustomerScope(
  request: Parameters<typeof withAutomaticCalculation>[0],
  pool: Queryable,
  orderId: string,
) {
  const result = await pool.query<{ customer_id: string; warehouse_id: string; product_id: string }>(
    `select customer_id, warehouse_id, product_id
     from actual_pickups
     where id = $1 and status <> 'deleted'
     for update`,
    [orderId],
  )
  const current = result.rows[0]
  if (!current) notFound('客户订单不存在')
  await assertCanAccessCustomer(pool, request.currentUser, current.customer_id)
  return current
}

export function createActualPickupRoutes() {
  const router = createMutationAwareRouter()
  const upload = createXlsxUpload()
  const readOrders = requirePermission('entry.outbound_registration.read')
  const writeOrders = [requireAuth, requirePermission('entry.outbound_registration.write')]

  router.get('/customer-orders', requireAuth, readOrders, async (request, response, next) => {
    try {
      response.json({ rows: await listActualPickups(request.pool, await scopedFilters(request)) })
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-orders/feasibility', requireAuth, readOrders, async (request, response, next) => {
    try {
      await assertCanAccessCustomer(request.pool, request.currentUser, String(request.body?.customerId ?? ''))
      response.json(await getActualPickupFeasibility(request.pool, request.body ?? {}))
    } catch (error) {
      next(error)
    }
  })

  router.get('/customer-orders/template', ...writeOrders, async (request, response, next) => {
    try {
      const customerId = queryCustomerId(request.query.customerId)
      await assertCanAccessCustomer(request.pool, request.currentUser, customerId)
      const buffer = await createActualPickupTemplateWorkbook(request.pool, customerId)
      sendXlsx(response, buffer, `stoka-customer-order-template-${customerId}.xlsx`)
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-orders/import/preview', ...writeOrders, upload.single('file'), async (request, response, next) => {
    try {
      const file = requireUploadedXlsx(request, response, '请上传已填写客户订单数据文件')
      if (!file) return
      const customerId = queryCustomerId(request.query.customerId)
      await assertCanAccessCustomer(request.pool, request.currentUser, customerId)
      response.json(await previewActualPickupImport(request.pool, customerId, file))
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-orders/import/confirm', ...writeOrders, upload.single('file'), async (request, response, next) => {
    try {
      const file = requireUploadedXlsx(request, response, '请上传已填写客户订单数据文件')
      if (!file) return
      const customerId = queryCustomerId(request.query.customerId)
      response.json(await withAutomaticCalculation(
        request,
        async (client) => {
          await assertCanAccessCustomer(client, request.currentUser, customerId)
          return confirmActualPickupImport(
            client,
            request.currentUser?.id,
            customerId,
            file,
          )
        },
      ))
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-orders', ...writeOrders, async (request, response, next) => {
    try {
      response.status(201).json(await withAutomaticCalculation(request, async (client) => {
        await assertCanAccessCustomer(client, request.currentUser, String(request.body?.customerId ?? ''))
        return { row: await createCustomerOrder(client, request.currentUser?.id, request.body ?? {}) }
      }))
    } catch (error) {
      next(error)
    }
  })

  router.patch('/customer-orders/:id', ...writeOrders, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, async (client) => {
        await assertCurrentOrderCustomerScope(request, client, String(request.params.id))
        if (request.body?.customerId) {
          await assertCanAccessCustomer(client, request.currentUser, String(request.body.customerId))
        }
        return { row: await updateCustomerOrder(client, request.currentUser?.id, String(request.params.id), request.body ?? {}) }
      }))
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-orders/bulk-delete', ...writeOrders, async (request, response, next) => {
    try {
      const ids = normalizeBulkIds(request.body?.ids, '请选择要删除的客户订单')
      response.json(await withAutomaticCalculation(
        request,
        async (client) => {
          for (const id of ids) {
            await assertCurrentOrderCustomerScope(request, client, id)
          }
          return deleteCustomerOrders(client, request.currentUser?.id, ids)
        },
      ))
    } catch (error) {
      next(error)
    }
  })

  router.post('/customer-orders/bulk-update', ...writeOrders, async (request, response, next) => {
    try {
      const ids = normalizeBulkIds(request.body?.ids, '请选择要修改的客户订单')
      const patch = requireAllowedPatch(
        request.body?.patch,
        ['warehouseId', 'productId', 'outboundDate', 'qtyTon', 'boxQty', 'remark'],
        '请至少填写一项要修改的客户订单字段',
      )
      response.json(await withAutomaticCalculation(request, async (client) => {
        const currentRows = []
        for (const id of ids) {
          currentRows.push(await assertCurrentOrderCustomerScope(request, client, id))
        }
        await lockPickupBuckets(client, currentRows.map((current) => ({
          warehouseId: String(patch.warehouseId ?? current.warehouse_id),
          productId: String(patch.productId ?? current.product_id),
        })))
        const rows = []
        for (const id of ids) {
          rows.push(await updateCustomerOrder(client, request.currentUser?.id, id, patch))
        }
        return { updatedCount: rows.length, rows }
      }))
    } catch (error) {
      next(error)
    }
  })

  router.delete('/customer-orders/:id', ...writeOrders, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, async (client) => {
        await assertCurrentOrderCustomerScope(request, client, String(request.params.id))
        return { row: await deleteCustomerOrder(client, request.currentUser?.id, String(request.params.id)) }
      }))
    } catch (error) {
      next(error)
    }
  })

  return router
}
