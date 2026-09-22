import { badRequest, forbidden, notFound } from '../../shared/errors.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import type { Request } from 'express'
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

type OperationLogActorFilter =
  | { kind: 'user'; userId: string }
  | { kind: 'platform'; authUserId: string }
  | { kind: 'system' }

type OperationLogQueryContext = {
  filter: string
  ownershipJoin: string
  params: string[]
}

type OperationLogPagination = {
  page: number
  pageSize: number
  offset: number
}

function isDrilldownObjectType(value: string): value is DrilldownObjectType {
  return Object.hasOwn(drilldownTables, value)
}

function restrictedCustomerFeedOwnershipJoin(customerIds: string[]) {
  const placeholders = customerIds.map((_, index) => `$${index + 1}`).join(', ')
  return {
    join: `left join (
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

function ownManualSyncSummaryClause(placeholder: string) {
  return `l.user_id = ${placeholder}
    and l.action_type = 'feishu_manual_sync'
    and l.object_type in ('feishu_bitable', 'feishu_inventory')`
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

function parseActorFilter(value: unknown): OperationLogActorFilter | null {
  if (value === undefined) return null
  if (typeof value !== 'string') {
    badRequest('操作人筛选格式不正确')
  }

  const actorKey = value.trim()
  if (actorKey === 'system') return { kind: 'system' }
  if (actorKey.startsWith('user:')) {
    const userId = actorKey.slice('user:'.length)
    if (userId && userId.length <= 200) return { kind: 'user', userId }
  }
  if (actorKey.startsWith('platform:')) {
    const authUserId = actorKey.slice('platform:'.length)
    if (authUserId && authUserId.length <= 200) return { kind: 'platform', authUserId }
  }
  badRequest('操作人筛选格式不正确')
}

function parsePositiveIntegerQueryParam(value: unknown, field: 'page' | 'pageSize', defaultValue: number) {
  if (value === undefined) return defaultValue
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) {
    badRequest(`${field} 必须是正整数`)
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) {
    badRequest(`${field} 必须是正整数`)
  }
  return parsed
}

function parseOperationLogPagination(request: Request): OperationLogPagination {
  if (request.query.page === undefined && request.query.pageSize === undefined) {
    return { page: 1, pageSize: 300, offset: 0 }
  }

  const page = parsePositiveIntegerQueryParam(request.query.page, 'page', 1)
  const pageSize = parsePositiveIntegerQueryParam(request.query.pageSize, 'pageSize', 50)
  if (pageSize > 100) {
    badRequest('pageSize 最大为 100')
  }
  const offset = (page - 1) * pageSize
  if (!Number.isSafeInteger(offset)) {
    badRequest('page 必须是正整数')
  }
  return { page, pageSize, offset }
}

async function resolveOperationLogQueryContext(
  request: Request,
  resolveCustomerScope: CustomerScopeResolver,
): Promise<OperationLogQueryContext> {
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
        filter = `where ${ownManualSyncSummaryClause('$1')}`
        params = [request.currentUser.id]
      } else {
        const scopedFeed = restrictedCustomerFeedOwnershipJoin(scope.customerIds)
        ownershipJoin = scopedFeed.join
        const ownSummaryPlaceholder = `$${scopedFeed.params.length + 1}`
        filter = `where (owned_object.object_id is not null or (${ownManualSyncSummaryClause(ownSummaryPlaceholder)}))`
        params = [...scopedFeed.params, request.currentUser.id]
      }
    }
  }
  return { filter, params, ownershipJoin }
}

function withActorFilter(context: OperationLogQueryContext, actor: OperationLogActorFilter | null): OperationLogQueryContext {
  if (!actor) return context

  let clause: string
  let value: string | null = null
  const placeholder = `$${context.params.length + 1}`
  if (actor.kind === 'user') {
    clause = `l.user_id = ${placeholder}`
    value = actor.userId
  } else if (actor.kind === 'platform') {
    clause = `l.user_id is null
      and l.new_value -> 'platformActor' ->> 'actorAuthUserId' = ${placeholder}`
    value = actor.authUserId
  } else {
    clause = `l.user_id is null
      and (l.new_value -> 'platformActor' ->> 'actorAuthUserId' is null
        or l.new_value -> 'platformActor' ->> 'actorAuthUserId' = '')`
  }

  return {
    ...context,
    filter: context.filter ? `${context.filter} and ${clause}` : `where ${clause}`,
    params: value === null ? context.params : [...context.params, value],
  }
}

const actorKeySql = `case
  when l.user_id is not null then 'user:' || l.user_id
  when l.new_value -> 'platformActor' ->> 'actorAuthUserId' is not null
    and l.new_value -> 'platformActor' ->> 'actorAuthUserId' <> ''
    then 'platform:' || (l.new_value -> 'platformActor' ->> 'actorAuthUserId')
  else 'system'
end`

const actorKindSql = `case
  when l.user_id is not null then 'user'
  when l.new_value -> 'platformActor' ->> 'actorAuthUserId' is not null
    and l.new_value -> 'platformActor' ->> 'actorAuthUserId' <> '' then 'platform'
  else 'system'
end`

const actorLabelSql = `case
  when l.user_id is not null then case
    when u.display_name is not null and u.display_name <> ''
      and u.username is not null and u.username <> ''
      and u.display_name <> u.username
      then u.display_name || ' (@' || u.username || ')'
    else coalesce(u.display_name, u.username, '未知用户')
  end
  when l.new_value -> 'platformActor' ->> 'actorAuthUserId' is not null
    and l.new_value -> 'platformActor' ->> 'actorAuthUserId' <> '' then case
    when l.new_value -> 'platformActor' ->> 'actorDisplayName' is not null
      and l.new_value -> 'platformActor' ->> 'actorDisplayName' <> ''
      and l.new_value -> 'platformActor' ->> 'actorUsername' is not null
      and l.new_value -> 'platformActor' ->> 'actorUsername' <> ''
      and (l.new_value -> 'platformActor' ->> 'actorDisplayName') <> (l.new_value -> 'platformActor' ->> 'actorUsername')
      then (l.new_value -> 'platformActor' ->> 'actorDisplayName') || ' (@' || (l.new_value -> 'platformActor' ->> 'actorUsername') || ')'
    else coalesce(
      l.new_value -> 'platformActor' ->> 'actorDisplayName',
      l.new_value -> 'platformActor' ->> 'actorUsername',
      '未知用户'
    )
  end
  else '系统'
end`

export function createOperationLogRoutes(options: OperationLogRouteOptions = {}) {
  const router = createMutationAwareRouter()
  const resolveCustomerScope = options.resolveCustomerScope ?? getCustomerScope

  router.get('/operation-logs/actors', requireAuth, requirePermission('system.operation_logs.read'), async (request, response, next) => {
    try {
      const context = await resolveOperationLogQueryContext(request, resolveCustomerScope)
      const result = await request.pool.query(
        `select actor_key as key, actor_kind as kind, min(actor_label) as label
         from (
           select ${actorKeySql} as actor_key,
                  ${actorKindSql} as actor_kind,
                  ${actorLabelSql} as actor_label
           from operation_logs l
           ${context.ownershipJoin}
           left join users u on u.id = l.user_id
           ${context.filter}
         ) actor
         group by actor_key, actor_kind
         order by min(actor_label), actor_key`,
        context.params,
      )
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })

  router.get('/operation-logs', requireAuth, requirePermission('system.operation_logs.read'), async (request, response, next) => {
    try {
      const context = withActorFilter(
        await resolveOperationLogQueryContext(request, resolveCustomerScope),
        parseActorFilter(request.query.actor),
      )
      const pagination = parseOperationLogPagination(request)
      const countResult = await request.pool.query<{ total: number }>(
        `select count(*)::int as total
         from operation_logs l
         ${context.ownershipJoin}
         ${context.filter}`,
        context.params,
      )
      const result = await request.pool.query(
        `select l.*, u.username, u.display_name
         from operation_logs l
         ${context.ownershipJoin}
         left join users u on u.id = l.user_id
         ${context.filter}
         order by l.created_at desc, l.id desc
         limit $${context.params.length + 1}
         offset $${context.params.length + 2}`,
        [...context.params, pagination.pageSize, pagination.offset],
      )
      const total = countResult.rows[0]?.total ?? 0
      response.json({
        rows: result.rows,
        pagination: {
          page: pagination.page,
          pageSize: pagination.pageSize,
          total,
          totalPages: Math.ceil(total / pagination.pageSize),
        },
      })
    } catch (error) {
      next(error)
    }
  })

  return router
}
