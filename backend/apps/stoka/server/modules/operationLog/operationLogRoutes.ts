import { badRequest, forbidden, notFound } from '../../shared/errors.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import {
  assertCanAccessCustomer,
  getCustomerScope,
  requireAuth,
  requirePermission,
} from '../auth/permissions.js'

const drilldownTables = {
  customer_plan: 'customer_plans',
  customer_order: 'actual_pickups',
} as const

type DrilldownObjectType = keyof typeof drilldownTables
type CustomerScopeResolver = typeof getCustomerScope

type OperationLogRouteOptions = {
  resolveCustomerScope?: CustomerScopeResolver
}

function isDrilldownObjectType(value: string): value is DrilldownObjectType {
  return Object.hasOwn(drilldownTables, value)
}

function restrictedCustomerFeedOwnershipJoin(customerIds: string[]) {
  const placeholders = customerIds.map((_, index) => `$${index + 1}`).join(', ')
  return {
    join: `join (
      select 'customer' as object_type, customer.id as object_id
      from customers customer
      where customer.id in (${placeholders})
      union
      select 'customer_plan' as object_type, plan.id as object_id
      from customer_plans plan
      where plan.customer_id in (${placeholders})
      union
      select 'customer_order' as object_type, customer_order.id as object_id
      from actual_pickups customer_order
      where customer_order.customer_id in (${placeholders})
      union
      select 'customer_plan_split_template' as object_type, template.id as object_id
      from customer_plan_split_templates template
      where template.customer_id in (${placeholders})
      union
      select 'product_customer_binding' as object_type, binding.id as object_id
      from product_customer_bindings binding
      where binding.customer_id in (${placeholders})
    ) owned_object
      on owned_object.object_type = l.object_type
     and owned_object.object_id = l.object_id`,
    params: customerIds,
  }
}

async function assertCanAccessDrilldownObject(
  pool: Parameters<typeof getCustomerScope>[0],
  user: Parameters<typeof getCustomerScope>[1],
  objectType: DrilldownObjectType,
  objectId: string,
  resolveCustomerScope: CustomerScopeResolver,
) {
  const scope = await resolveCustomerScope(pool, user)
  const table = drilldownTables[objectType]
  const result = await pool.query<{ customer_id: string }>(
    `select customer_id from ${table} where id = $1`,
    [objectId],
  )
  const customerId = result.rows[0]?.customer_id
  if (scope.restricted && (!customerId || !scope.customerIds.includes(customerId))) {
    forbidden('无权访问该客户数据')
  }
  if (!customerId) {
    notFound('操作日志对象不存在')
  }
  await assertCanAccessCustomer(pool, user, customerId)
}

export function createOperationLogRoutes(options: OperationLogRouteOptions = {}) {
  const router = createMutationAwareRouter()
  const resolveCustomerScope = options.resolveCustomerScope ?? getCustomerScope

  router.get('/operation-logs', requireAuth, requirePermission('system.operation_logs.read'), async (request, response, next) => {
    try {
      const hasObjectType = request.query.objectType !== undefined
      const hasObjectId = request.query.objectId !== undefined
      if (hasObjectType !== hasObjectId) {
        badRequest('objectType 和 objectId 必须同时提供')
      }

      const objectType = hasObjectType && typeof request.query.objectType === 'string'
        ? request.query.objectType.trim()
        : ''
      const objectId = hasObjectId && typeof request.query.objectId === 'string'
        ? request.query.objectId.trim()
        : ''
      if ((hasObjectType && (!objectType || objectType.length > 100)) || (hasObjectId && (!objectId || objectId.length > 200))) {
        badRequest('objectType 或 objectId 格式不正确')
      }
      if (hasObjectType) {
        if (!isDrilldownObjectType(objectType)) {
          badRequest('objectType 仅支持 customer_plan 或 customer_order')
        }
        if (!request.currentUser) {
          forbidden()
        }
        await assertCanAccessDrilldownObject(
          request.pool,
          request.currentUser,
          objectType,
          objectId,
          resolveCustomerScope,
        )
      }

      let filter = hasObjectType ? 'where l.object_type = $1 and l.object_id = $2' : ''
      let params = hasObjectType ? [objectType, objectId] : []
      let ownershipJoin = ''
      if (!hasObjectType) {
        if (!request.currentUser) {
          forbidden()
        }
        const scope = await resolveCustomerScope(request.pool, request.currentUser)
        if (scope.restricted) {
          if (scope.customerIds.length === 0) {
            filter = 'where false'
            params = []
          } else {
            const scopedFeed = restrictedCustomerFeedOwnershipJoin(scope.customerIds)
            ownershipJoin = scopedFeed.join
            params = scopedFeed.params
          }
        }
      }
      const result = await request.pool.query(
        `select l.*, u.username, u.display_name
         from operation_logs l
         ${ownershipJoin}
         left join users u on u.id = l.user_id
         ${filter}
         order by l.created_at desc
         limit 300`,
        params,
      )
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })

  return router
}
