import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { assertCanAccessCustomer, customerScopeQuery, requireAnyPermission, requireAuth, requirePermission } from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import {
  bindProductToCustomer,
  createGuidedCustomer,
  createCustomer,
  createProduct,
  createProductUnit,
  listProductUnits,
  createWarehouse,
  deleteCustomer,
  deleteProduct,
  deleteProductCustomerBinding,
  deleteWarehouse,
  hardDeleteProduct,
  replaceCustomerAcceptedProducts,
  updateCustomer,
  updateProduct,
  updateProductCustomerBinding,
  updateWarehouse,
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
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })
  router.get('/product-units', requireAuth, async (request, response, next) => {
    try { response.json({ rows: await listProductUnits(request.pool) }) } catch (error) { next(error) }
  })
  router.post('/product-units', ...manageMasterData, async (request, response, next) => {
    try {
      response.status(201).json(await withAutomaticCalculation(request, async (client) => ({
        row: await createProductUnit(client, request.currentUser?.id, request.body),
      })))
    } catch (error) { next(error) }
  })
  router.post('/products', ...manageMasterData, async (request, response, next) => {
    try {
      response.status(201).json(await withAutomaticCalculation(request, async (client) => ({
        row: await createProduct(client, request.currentUser?.id, request.body),
      })))
    } catch (error) {
      next(error)
    }
  })
  router.patch('/products/:id', ...manageMasterData, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, async (client) => ({
        row: await updateProduct(client, request.currentUser?.id, String(request.params.id), request.body),
      })))
    } catch (error) {
      next(error)
    }
  })
  router.delete('/products/:id', ...manageMasterData, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, async (client) => ({
        row: await deleteProduct(client, request.currentUser?.id, String(request.params.id)),
      })))
    } catch (error) {
      next(error)
    }
  })
  router.delete('/products/:id/hard', requireAuth, requirePermission('config.master_data.hard_delete'), async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, async (client) => ({
        row: await hardDeleteProduct(client, request.currentUser?.id, String(request.params.id)),
      })))
    } catch (error) {
      next(error)
    }
  })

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
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })
  router.post('/customers', ...manageCustomers, async (request, response, next) => {
    try {
      response.status(201).json(await withAutomaticCalculation(request, async (client) => ({
        row: await createCustomer(client, request.currentUser?.id, request.body),
      })))
    } catch (error) {
      next(error)
    }
  })
  router.post('/customers/guided', ...manageCustomers, async (request, response, next) => {
    try {
      response.status(201).json(await withAutomaticCalculation(request, async (client) => ({
        row: await createGuidedCustomer(client, request.currentUser?.id, request.body ?? {}),
      })))
    } catch (error) {
      next(error)
    }
  })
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
  router.patch('/customers/:id', ...manageCustomers, async (request, response, next) => {
    try {
      await assertCanAccessCustomer(request.pool, request.currentUser, String(request.params.id))
      response.json(await withAutomaticCalculation(request, async (client) => ({
        row: await updateCustomer(client, request.currentUser?.id, String(request.params.id), request.body),
      })))
    } catch (error) {
      next(error)
    }
  })
  router.delete('/customers/:id', ...manageCustomers, async (request, response, next) => {
    try {
      await assertCanAccessCustomer(request.pool, request.currentUser, String(request.params.id))
      response.json(await withAutomaticCalculation(request, async (client) => ({
        row: await deleteCustomer(client, request.currentUser?.id, String(request.params.id)),
      })))
    } catch (error) {
      next(error)
    }
  })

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
        response.json({ rows: [] })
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
      response.json({
        rows: result.rows.map((row: { customer_id: string; product_id: string }) => ({
          ...row,
          substitute_product_ids: substituteIdsByBinding.get(`${row.customer_id}::${row.product_id}`) ?? [],
        })),
      })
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
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })
  router.post('/warehouses', ...manageMasterData, async (request, response, next) => {
    try {
      response.status(201).json(await withAutomaticCalculation(request, async (client) => ({
        row: await createWarehouse(client, request.currentUser?.id, request.body),
      })))
    } catch (error) {
      next(error)
    }
  })
  router.patch('/warehouses/:id', ...manageMasterData, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, async (client) => ({
        row: await updateWarehouse(client, request.currentUser?.id, String(request.params.id), request.body),
      })))
    } catch (error) {
      next(error)
    }
  })
  router.delete('/warehouses/:id', ...manageMasterData, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, async (client) => ({
        row: await deleteWarehouse(client, request.currentUser?.id, String(request.params.id)),
      })))
    } catch (error) {
      next(error)
    }
  })

  return router
}
