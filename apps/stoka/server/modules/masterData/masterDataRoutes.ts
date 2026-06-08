import { Router } from 'express'
import { assertCanAccessCustomer, customerScopeQuery, requireAuth, requireRole } from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import {
  bindProductToCustomer,
  createGuidedCustomer,
  createCustomer,
  createProduct,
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
  const router = Router()
  const manage = [requireAuth, requireRole('admin', 'planner')]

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
      const result = await request.pool.query('select * from products order by product_code')
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })
  router.post('/products', ...manage, async (request, response, next) => {
    try {
      response.status(201).json(await withAutomaticCalculation(request, { row: await createProduct(request.pool, request.currentUser?.id, request.body) }))
    } catch (error) {
      next(error)
    }
  })
  router.patch('/products/:id', ...manage, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, { row: await updateProduct(request.pool, request.currentUser?.id, String(request.params.id), request.body) }))
    } catch (error) {
      next(error)
    }
  })
  router.delete('/products/:id', ...manage, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, { row: await deleteProduct(request.pool, request.currentUser?.id, String(request.params.id)) }))
    } catch (error) {
      next(error)
    }
  })
  router.delete('/products/:id/hard', requireAuth, requireRole('admin'), async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, { row: await hardDeleteProduct(request.pool, request.currentUser?.id, String(request.params.id)) }))
    } catch (error) {
      next(error)
    }
  })

  router.get('/customers', requireAuth, async (request, response, next) => {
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
  router.post('/customers', ...manage, async (request, response, next) => {
    try {
      response.status(201).json(await withAutomaticCalculation(request, { row: await createCustomer(request.pool, request.currentUser?.id, request.body) }))
    } catch (error) {
      next(error)
    }
  })
  router.post('/customers/guided', ...manage, async (request, response, next) => {
    try {
      response.status(201).json(await withAutomaticCalculation(request, {
        row: await createGuidedCustomer(request.pool, request.currentUser?.id, request.body ?? {}),
      }))
    } catch (error) {
      next(error)
    }
  })
  router.put('/customers/:id/accepted-products', ...manage, async (request, response, next) => {
    try {
      await assertCanAccessCustomer(request.pool, request.currentUser, String(request.params.id))
      response.json(await withAutomaticCalculation(request, {
        row: await replaceCustomerAcceptedProducts(
          request.pool,
          request.currentUser?.id,
          String(request.params.id),
          (request.body ?? {}).productIds ?? (request.body ?? {}).acceptedProductIds,
        ),
      }))
    } catch (error) {
      next(error)
    }
  })
  router.patch('/customers/:id', ...manage, async (request, response, next) => {
    try {
      await assertCanAccessCustomer(request.pool, request.currentUser, String(request.params.id))
      response.json(await withAutomaticCalculation(request, { row: await updateCustomer(request.pool, request.currentUser?.id, String(request.params.id), request.body) }))
    } catch (error) {
      next(error)
    }
  })
  router.delete('/customers/:id', ...manage, async (request, response, next) => {
    try {
      await assertCanAccessCustomer(request.pool, request.currentUser, String(request.params.id))
      response.json(await withAutomaticCalculation(request, { row: await deleteCustomer(request.pool, request.currentUser?.id, String(request.params.id)) }))
    } catch (error) {
      next(error)
    }
  })

  router.get('/product-customer-bindings', requireAuth, async (request, response, next) => {
    try {
      const scope = await customerScopeQuery(request.pool, request.currentUser, 'pcb.customer_id')
      const result = await request.pool.query(
        `select pcb.*
         from product_customer_bindings pcb
         join products p on p.id = pcb.product_id and p.status = 'active'
         where ${scope.clause}
         order by pcb.customer_id, pcb.product_id`,
        scope.params,
      )
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })
  router.post('/product-customer-bindings', ...manage, async (request, response, next) => {
    try {
      await assertCanAccessCustomer(request.pool, request.currentUser, String(request.body.customerId))
      response.status(201).json(await withAutomaticCalculation(request, {
        row: await bindProductToCustomer(
          request.pool,
          request.currentUser?.id,
          String(request.body.productId),
          String(request.body.customerId),
          request.body.status,
        ),
      }))
    } catch (error) {
      next(error)
    }
  })
  router.patch('/product-customer-bindings/:id', ...manage, async (request, response, next) => {
    try {
      await assertBindingCustomerScope(request, String(request.params.id))
      response.json(await withAutomaticCalculation(request, {
        row: await updateProductCustomerBinding(request.pool, request.currentUser?.id, String(request.params.id), request.body),
      }))
    } catch (error) {
      next(error)
    }
  })
  router.delete('/product-customer-bindings/:id', ...manage, async (request, response, next) => {
    try {
      await assertBindingCustomerScope(request, String(request.params.id))
      response.json(await withAutomaticCalculation(request, {
        row: await deleteProductCustomerBinding(request.pool, request.currentUser?.id, String(request.params.id)),
      }))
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
  router.post('/warehouses', ...manage, async (request, response, next) => {
    try {
      response.status(201).json(await withAutomaticCalculation(request, { row: await createWarehouse(request.pool, request.currentUser?.id, request.body) }))
    } catch (error) {
      next(error)
    }
  })
  router.patch('/warehouses/:id', ...manage, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, { row: await updateWarehouse(request.pool, request.currentUser?.id, String(request.params.id), request.body) }))
    } catch (error) {
      next(error)
    }
  })
  router.delete('/warehouses/:id', ...manage, async (request, response, next) => {
    try {
      response.json(await withAutomaticCalculation(request, { row: await deleteWarehouse(request.pool, request.currentUser?.id, String(request.params.id)) }))
    } catch (error) {
      next(error)
    }
  })

  return router
}
