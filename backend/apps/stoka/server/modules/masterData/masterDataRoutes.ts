import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { sendConditionalJson } from '../../shared/conditionalJson.js'
import { HttpError } from '../../shared/errors.js'
import { assertCanAccessCustomer, customerScopeQuery, getEffectivePermissionKeys, requireAnyPermission, requireAuth, requirePermission } from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import { publishStokaDataChange } from '../dataEvents/dataEvents.js'
import {
  adoptCoreFolioRecord,
  enrichCustomersWithCoreFolio,
  enrichProductsWithCoreFolio,
  enrichWarehousesWithCoreFolio,
  listCoreFolioCatalog,
} from './coreFolioCatalog.js'
import {
  enrichProductsWithPlanningMeta,
  listPlanningProducts,
  savePlanningProducts,
} from './planningProductsService.js'
import {
  enrichCustomersWithPlanningMeta,
  listPlanningCustomers,
  savePlanningCustomers,
} from './planningCustomersService.js'
import {
  bindProductToCustomer,
  createProductUnit,
  listProductUnits,
  deleteProductCustomerBinding,
  replaceCustomerAcceptedProducts,
  updateProductBusinessSettings,
  updateProductCustomerBinding,
  updateWarehouseBusinessSettings,
} from './masterDataService.js'

export function createMasterDataRoutes() {
  const router = createMutationAwareRouter()
  const readCustomers = requireAnyPermission(
    'workbench.full_matrix.read',
    'entry.demands.read',
    'entry.outbound_registration.read',
    'config.customer_workbench.read',
  )
  const readCustomerOperations = requireAnyPermission(
    'entry.demands.read',
    'entry.outbound_registration.read',
    'config.customer_workbench.read',
  )
  const manageCustomers = [requireAuth, requirePermission('config.customer_workbench.write')]
  const manageMasterData = [requireAuth, requirePermission('config.master_data.write')]

  function localSettings(body: unknown, allowed: readonly string[]) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, '业务配置无效')
    const value = body as Record<string, unknown>
    if (Object.keys(value).some((key) => !allowed.includes(key))) throw new HttpError(400, '只能修改本地业务配置字段')
    if (Object.keys(value).length === 0) throw new HttpError(400, '请至少提供一项业务配置')
    return value
  }

  async function assertBindingCustomerScope(request: Parameters<typeof withAutomaticCalculation>[0], bindingId: string) {
    const result = await request.pool.query<{ customer_id: string }>(
      'select customer_id from product_customer_bindings where id = $1',
      [bindingId],
    )
    const customerId = result.rows[0]?.customer_id
    if (customerId) {
      await assertCanAccessCustomer(request.pool, request.currentUser, customerId)
    }
  }

  router.get('/products', requireAuth, async (request, response, next) => {
    try {
      const result = await request.pool.query(
        `select id, product_code, product_name, product_family, specification, specification_notes,
                package_unit, package_quantity, measure_unit, box_weight_kg,
                base_unit, box_conversion_rate, shelf_life_days, min_production_qty,
                status, created_at, updated_at, 'ready' as storage_state
         from products
         union all
         select id, product_code, product_name, product_family, specification, specification_notes,
                package_unit, package_quantity, measure_unit, null::numeric as box_weight_kg,
                'ton' as base_unit, null::numeric as box_conversion_rate, shelf_life_days, min_production_qty,
                status, created_at, updated_at, 'pending' as storage_state
         from pending_product_specifications where lifecycle = 'pending'
         order by product_code`,
      )
      const enriched = await enrichProductsWithCoreFolio(request.pool, result.rows as Record<string, unknown>[])
      const rows = await enrichProductsWithPlanningMeta(request.pool, enriched)
      sendConditionalJson(request, response, { rows }, { readonlyPreview: Boolean(request.currentUser?.readonlyPreview) })
    } catch (error) {
      next(error)
    }
  })
  const writePlanningProducts = [
    requireAuth,
    requireAnyPermission(
      'config.master_data.write',
      'system.parameters.manage',
      'entry.inventory.write',
      'entry.shipments.write',
      'entry.demands.write',
    ),
  ]
  const writePlanningCustomers = [
    requireAuth,
    requireAnyPermission(
      'config.customer_workbench.write',
      'config.master_data.write',
      'system.parameters.manage',
      'entry.demands.write',
    ),
  ]
  router.get('/planning-products', requireAuth, async (request, response, next) => {
    try {
      sendConditionalJson(request, response, await listPlanningProducts(request.pool), { readonlyPreview: Boolean(request.currentUser?.readonlyPreview) })
    } catch (error) {
      next(error)
    }
  })
  router.put('/planning-products', ...writePlanningProducts, async (request, response, next) => {
    try {
      const result = await withAutomaticCalculation(request, (client) =>
        savePlanningProducts(client, request.currentUser?.id, request.body),
      )
      publishStokaDataChange(request.pool, 'planning-products', result.calculation?.calculationRunId)
      response.json(result)
    } catch (error) {
      next(error)
    }
  })
  router.get('/product-units', requireAuth, async (request, response, next) => {
    try { sendConditionalJson(request, response, { rows: await listProductUnits(request.pool) }, { readonlyPreview: Boolean(request.currentUser?.readonlyPreview) }) } catch (error) { next(error) }
  })
  router.post('/product-units', ...manageMasterData, async (request, response, next) => {
    try {
      response.status(201).json(await withAutomaticCalculation(request, async (client) => ({
        row: await createProductUnit(client, request.currentUser?.id, request.body),
      })))
    } catch (error) { next(error) }
  })
  router.post('/products', ...manageMasterData, async (_request, _response, next) => { next(new HttpError(409, '共同资料已由 Folio 维护，请先在资料中心新增，再配置 Stoka 业务资料')) })
  router.patch('/products/:id/business-settings', ...manageMasterData, async (request, response, next) => {
    try {
      const settings = localSettings(request.body, ['productFamily', 'specificationNotes', 'shelfLifeDays', 'minProductionQty'])
      response.json(await withAutomaticCalculation(request, async client => ({ row: await updateProductBusinessSettings(client, request.currentUser?.id, String(request.params.id), settings) })))
    } catch (error) { next(error) }
  })
  router.patch('/products/:id', ...manageMasterData, async (_request, _response, next) => { next(new HttpError(409, '共同资料已由 Folio 维护，请在资料中心修改')) })
  router.delete('/products/:id', ...manageMasterData, async (_request, _response, next) => { next(new HttpError(409, '共同资料已由 Folio 维护，不能在 Stoka 删除')) })
  router.delete('/products/:id/hard', requireAuth, requirePermission('config.master_data.hard_delete'), async (_request, _response, next) => { next(new HttpError(409, '共同资料已由 Folio 维护，不能在 Stoka 删除')) })

  router.get('/customers', requireAuth, readCustomers, async (request, response, next) => {
    try {
      const scope = await customerScopeQuery(request.pool, request.currentUser, 'id')
      const result = await request.pool.query(
        `select *
         from customers
         where ${scope.clause}
         order by customer_code`,
        scope.params,
      )
      const enriched = await enrichCustomersWithCoreFolio(request.pool, result.rows as Record<string, unknown>[])
      const rows = await enrichCustomersWithPlanningMeta(request.pool, enriched)
      sendConditionalJson(request, response, { rows }, { readonlyPreview: Boolean(request.currentUser?.readonlyPreview) })
    } catch (error) {
      next(error)
    }
  })
  router.get('/planning-customers', requireAuth, async (request, response, next) => {
    try {
      sendConditionalJson(request, response, await listPlanningCustomers(request.pool), { readonlyPreview: Boolean(request.currentUser?.readonlyPreview) })
    } catch (error) {
      next(error)
    }
  })
  router.put('/planning-customers', ...writePlanningCustomers, async (request, response, next) => {
    try {
      const result = await withAutomaticCalculation(request, (client) =>
        savePlanningCustomers(client, request.currentUser?.id, request.body),
      )
      publishStokaDataChange(request.pool, 'planning-customers', result.calculation?.calculationRunId)
      response.json(result)
    } catch (error) {
      next(error)
    }
  })
  router.post('/customers', ...manageCustomers, async (_request, _response, next) => { next(new HttpError(409, '共同资料已由 Folio 维护，请先在资料中心新增，再配置 Stoka 业务资料')) })
  router.post('/customers/guided', ...manageCustomers, async (_request, _response, next) => { next(new HttpError(409, '共同资料已由 Folio 维护，请先在资料中心新增，再配置 Stoka 业务资料')) })
  router.put('/customers/:id/accepted-products', ...manageCustomers, async (request, response, next) => {
    try {
      await assertCanAccessCustomer(request.pool, request.currentUser, String(request.params.id))
      response.json(await withAutomaticCalculation(request, async (client) => ({
        row: await replaceCustomerAcceptedProducts(
          client,
          request.currentUser?.id,
          String(request.params.id),
          request.body ?? {},
        ),
      })))
    } catch (error) {
      next(error)
    }
  })
  router.patch('/customers/:id', ...manageCustomers, async (_request, _response, next) => { next(new HttpError(409, '共同资料已由 Folio 维护，请在资料中心修改')) })
  router.delete('/customers/:id', ...manageCustomers, async (_request, _response, next) => { next(new HttpError(409, '共同资料已由 Folio 维护，不能在 Stoka 删除')) })

  router.get('/product-customer-bindings', requireAuth, readCustomerOperations, async (request, response, next) => {
    try {
      const scope = await customerScopeQuery(request.pool, request.currentUser, 'pcb.customer_id')
      const result = await request.pool.query<{
        id: string
        product_id: string
        customer_id: string
        [key: string]: unknown
      }>(
        `select pcb.id, pcb.product_id, pcb.customer_id, pcb.created_at, pcb.updated_at
         from product_customer_bindings pcb
         join products p on p.id = pcb.product_id and p.status = 'active'
         where ${scope.clause}
         order by pcb.customer_id, pcb.product_id`,
        scope.params,
      )
      if (result.rows.length === 0) {
        sendConditionalJson(request, response, { rows: [] }, { readonlyPreview: Boolean(request.currentUser?.readonlyPreview) })
        return
      }
      const customerIds = [...new Set(result.rows.map((row: { customer_id: string }) => row.customer_id))]
      const placeholders = customerIds.map((_, index) => `$${index + 1}`).join(', ')
      const substitutions = await request.pool.query<{
        customer_id: string
        product_id: string
        substitute_product_id: string
      }>(
        `select customer_id, product_id, substitute_product_id
         from product_customer_substitutions
         where customer_id in (${placeholders})
         order by customer_id, product_id, substitution_priority, substitute_product_id`,
        customerIds,
      )
      const substituteIdsByBinding = new Map<string, string[]>()
      for (const substitution of substitutions.rows) {
        const key = `${substitution.customer_id}::${substitution.product_id}`
        substituteIdsByBinding.set(key, [
          ...(substituteIdsByBinding.get(key) ?? []),
          substitution.substitute_product_id,
        ])
      }
      sendConditionalJson(request, response, {
        rows: result.rows.map((row: { customer_id: string; product_id: string }) => ({
          ...row,
          substitute_product_ids: substituteIdsByBinding.get(`${row.customer_id}::${row.product_id}`) ?? [],
        })),
      }, { readonlyPreview: Boolean(request.currentUser?.readonlyPreview) })
    } catch (error) {
      next(error)
    }
  })
  router.post('/product-customer-bindings', ...manageCustomers, async (request, response, next) => {
    try {
      await assertCanAccessCustomer(request.pool, request.currentUser, String(request.body.customerId))
      response.status(201).json(await withAutomaticCalculation(request, async (client) => ({
        row: await bindProductToCustomer(
          client,
          request.currentUser?.id,
          String(request.body.productId),
          String(request.body.customerId),
          request.body ?? {},
        ),
      })))
    } catch (error) {
      next(error)
    }
  })
  router.patch('/product-customer-bindings/:id', ...manageCustomers, async (request, response, next) => {
    try {
      await assertBindingCustomerScope(request, String(request.params.id))
      response.json(await withAutomaticCalculation(request, async (client) => ({
        row: await updateProductCustomerBinding(client, request.currentUser?.id, String(request.params.id), request.body),
      })))
    } catch (error) {
      next(error)
    }
  })
  router.delete('/product-customer-bindings/:id', ...manageCustomers, async (request, response, next) => {
    try {
      await assertBindingCustomerScope(request, String(request.params.id))
      response.json(await withAutomaticCalculation(request, async (client) => ({
        row: await deleteProductCustomerBinding(client, request.currentUser?.id, String(request.params.id)),
      })))
    } catch (error) {
      next(error)
    }
  })

  router.get('/warehouses', requireAuth, async (request, response, next) => {
    try {
      const result = await request.pool.query('select * from warehouses order by warehouse_code')
      const rows = await enrichWarehousesWithCoreFolio(request.pool, result.rows as Record<string, unknown>[])
      sendConditionalJson(request, response, { rows }, { readonlyPreview: Boolean(request.currentUser?.readonlyPreview) })
    } catch (error) {
      next(error)
    }
  })
  router.post('/warehouses', ...manageMasterData, async (_request, _response, next) => { next(new HttpError(409, '共同资料已由 Folio 维护，请先在资料中心新增，再配置 Stoka 业务资料')) })
  router.patch('/warehouses/:id/business-settings', ...manageMasterData, async (request, response, next) => {
    try {
      const settings = localSettings(request.body, ['portName', 'warehouseType'])
      response.json(await withAutomaticCalculation(request, async client => ({ row: await updateWarehouseBusinessSettings(client, request.currentUser?.id, String(request.params.id), settings) })))
    } catch (error) { next(error) }
  })
  router.patch('/warehouses/:id', ...manageMasterData, async (_request, _response, next) => { next(new HttpError(409, '共同资料已由 Folio 维护，请在资料中心修改')) })
  router.delete('/warehouses/:id', ...manageMasterData, async (_request, _response, next) => { next(new HttpError(409, '共同资料已由 Folio 维护，不能在 Stoka 删除')) })

  router.get('/folio-catalog', requireAuth, async (request, response, next) => {
    try {
      response.json(await listCoreFolioCatalog(request.pool))
    } catch (error) {
      next(error)
    }
  })
  router.post('/folio-catalog/:resource/adopt', requireAuth, requireAnyPermission('config.master_data.write', 'config.customer_workbench.write'), async (request, response, next) => {
    try {
      const resource = String(request.params.resource)
      if (resource !== 'customers' && resource !== 'products' && resource !== 'warehouses') {
        throw new HttpError(400, '不支持的资料类别')
      }
      const allowedKey = resource === 'customers' ? 'config.customer_workbench.write' : 'config.master_data.write'
      const effectiveKeys = request.currentUser ? await getEffectivePermissionKeys(request.pool, request.currentUser) : []
      if (!effectiveKeys.includes(allowedKey) && !effectiveKeys.includes('config.master_data.write')) {
        throw new HttpError(403, '无权接入该类 Folio 共同资料')
      }
      const recordId = typeof request.body?.recordId === 'string' ? request.body.recordId.trim() : ''
      if (!recordId) throw new HttpError(400, '缺少 Folio 资料 ID')
      if (resource === 'customers') {
        await assertCanAccessCustomer(request.pool, request.currentUser, recordId)
      }
      response.status(201).json(await withAutomaticCalculation(request, async (client) => ({
        row: await adoptCoreFolioRecord(client, request.currentUser?.id, resource, recordId, request.body?.configuration ?? {}),
      })))
    } catch (error) {
      next(error)
    }
  })

  return router
}
