import { Router } from 'express'
import { requireAuth, requireRole } from '../auth/permissions'
import {
  bindProductToCustomer,
  createCustomer,
  createCustomerDc,
  createCustomerDcWarehouseRoute,
  createProduct,
  createWarehouse,
  deleteCustomer,
  deleteCustomerDc,
  deleteCustomerDcWarehouseRoute,
  deleteProduct,
  deleteProductCustomerBinding,
  deleteWarehouse,
  hardDeleteProduct,
  updateCustomer,
  updateCustomerDc,
  updateCustomerDcWarehouseRoute,
  updateProduct,
  updateProductCustomerBinding,
  updateWarehouse,
} from './masterDataService'

export function createMasterDataRoutes() {
  const router = Router()
  const manage = [requireAuth, requireRole('admin', 'planner')]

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
      response.status(201).json({ row: await createProduct(request.pool, request.currentUser?.id, request.body) })
    } catch (error) {
      next(error)
    }
  })
  router.patch('/products/:id', ...manage, async (request, response, next) => {
    try {
      response.json({ row: await updateProduct(request.pool, request.currentUser?.id, String(request.params.id), request.body) })
    } catch (error) {
      next(error)
    }
  })
  router.delete('/products/:id', ...manage, async (request, response, next) => {
    try {
      response.json({ row: await deleteProduct(request.pool, request.currentUser?.id, String(request.params.id)) })
    } catch (error) {
      next(error)
    }
  })
  router.delete('/products/:id/hard', requireAuth, requireRole('admin'), async (request, response, next) => {
    try {
      response.json({ row: await hardDeleteProduct(request.pool, request.currentUser?.id, String(request.params.id)) })
    } catch (error) {
      next(error)
    }
  })

  router.get('/customers', requireAuth, async (request, response, next) => {
    try {
      const result = await request.pool.query('select * from customers order by customer_code')
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })
  router.post('/customers', ...manage, async (request, response, next) => {
    try {
      response.status(201).json({ row: await createCustomer(request.pool, request.currentUser?.id, request.body) })
    } catch (error) {
      next(error)
    }
  })
  router.patch('/customers/:id', ...manage, async (request, response, next) => {
    try {
      response.json({ row: await updateCustomer(request.pool, request.currentUser?.id, String(request.params.id), request.body) })
    } catch (error) {
      next(error)
    }
  })
  router.delete('/customers/:id', ...manage, async (request, response, next) => {
    try {
      response.json({ row: await deleteCustomer(request.pool, request.currentUser?.id, String(request.params.id)) })
    } catch (error) {
      next(error)
    }
  })

  router.get('/product-customer-bindings', requireAuth, async (request, response, next) => {
    try {
	      const result = await request.pool.query(
	        `select pcb.*
	         from product_customer_bindings pcb
	         join products p on p.id = pcb.product_id and p.status = 'active'
	         order by pcb.customer_id, pcb.product_id`,
	      )
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })
  router.post('/product-customer-bindings', ...manage, async (request, response, next) => {
    try {
      response.status(201).json({
        row: await bindProductToCustomer(
          request.pool,
          request.currentUser?.id,
          String(request.body.productId),
          String(request.body.customerId),
          request.body.status,
        ),
      })
    } catch (error) {
      next(error)
    }
  })
  router.patch('/product-customer-bindings/:id', ...manage, async (request, response, next) => {
    try {
      response.json({
        row: await updateProductCustomerBinding(request.pool, request.currentUser?.id, String(request.params.id), request.body),
      })
    } catch (error) {
      next(error)
    }
  })
  router.delete('/product-customer-bindings/:id', ...manage, async (request, response, next) => {
    try {
      response.json({
        row: await deleteProductCustomerBinding(request.pool, request.currentUser?.id, String(request.params.id)),
      })
    } catch (error) {
      next(error)
    }
  })

  router.get('/customer-dcs', requireAuth, async (request, response, next) => {
    try {
      const result = await request.pool.query(
        `select dc.*
         from customer_dcs dc
         order by dc.customer_id, dc.dc_code`,
      )
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })
  router.post('/customer-dcs', ...manage, async (request, response, next) => {
    try {
      response.status(201).json({ row: await createCustomerDc(request.pool, request.currentUser?.id, request.body) })
    } catch (error) {
      next(error)
    }
  })
  router.patch('/customer-dcs/:id', ...manage, async (request, response, next) => {
    try {
      response.json({
        row: await updateCustomerDc(request.pool, request.currentUser?.id, String(request.params.id), request.body),
      })
    } catch (error) {
      next(error)
    }
  })
  router.delete('/customer-dcs/:id', ...manage, async (request, response, next) => {
    try {
      response.json({
        row: await deleteCustomerDc(request.pool, request.currentUser?.id, String(request.params.id)),
      })
    } catch (error) {
      next(error)
    }
  })

  router.get('/customer-dc-warehouse-routes', requireAuth, async (request, response, next) => {
    try {
      const result = await request.pool.query(
        `select r.id,
                r.customer_id,
                r.dc_id,
                r.warehouse_id,
                r.transport_days,
                r.status,
                r.created_at,
                r.updated_at
         from customer_dc_warehouse_routes r
         order by r.customer_id, r.dc_id, r.updated_at desc`,
      )
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })
  router.post('/customer-dc-warehouse-routes', ...manage, async (request, response, next) => {
    try {
      response.status(201).json({
        row: await createCustomerDcWarehouseRoute(request.pool, request.currentUser?.id, request.body),
      })
    } catch (error) {
      next(error)
    }
  })
  router.patch('/customer-dc-warehouse-routes/:id', ...manage, async (request, response, next) => {
    try {
      response.json({
        row: await updateCustomerDcWarehouseRoute(
          request.pool,
          request.currentUser?.id,
          String(request.params.id),
          request.body,
        ),
      })
    } catch (error) {
      next(error)
    }
  })
  router.delete('/customer-dc-warehouse-routes/:id', ...manage, async (request, response, next) => {
    try {
      response.json({
        row: await deleteCustomerDcWarehouseRoute(request.pool, request.currentUser?.id, String(request.params.id)),
      })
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
      response.status(201).json({ row: await createWarehouse(request.pool, request.currentUser?.id, request.body) })
    } catch (error) {
      next(error)
    }
  })
  router.patch('/warehouses/:id', ...manage, async (request, response, next) => {
    try {
      response.json({ row: await updateWarehouse(request.pool, request.currentUser?.id, String(request.params.id), request.body) })
    } catch (error) {
      next(error)
    }
  })
  router.delete('/warehouses/:id', ...manage, async (request, response, next) => {
    try {
      response.json({ row: await deleteWarehouse(request.pool, request.currentUser?.id, String(request.params.id)) })
    } catch (error) {
      next(error)
    }
  })

  return router
}
