import type { NextFunction, Request, Response } from 'express'
import { forbidden, unauthorized } from '../../shared/errors.js'
import type { CurrentUser, Queryable, Role } from '../../shared/types.js'

export const CUSTOMER_OPERATION_ROLES: Role[] = ['admin', 'planner', 'sales_assistant', 'key_account']
export const WORKBENCH_READ_ROLES: Role[] = [
  'admin',
  'planner',
  'sales_assistant',
  'key_account',
  'dashboard_viewer',
]
export const REPLENISHMENT_RECOMMENDATION_READ_ROLES: Role[] = [
  ...WORKBENCH_READ_ROLES,
  'upstream_singapore',
]
export const INVENTORY_READ_ROLES: Role[] = [...WORKBENCH_READ_ROLES, 'upstream_china']
export const SHIPMENT_READ_ROLES: Role[] = [...WORKBENCH_READ_ROLES, 'upstream_singapore']
export const INVENTORY_WRITE_ROLES: Role[] = ['admin', 'sales_assistant', 'upstream_china']

declare module 'express-session' {
  interface SessionData {
    userId?: string
  }
}

declare global {
  namespace Express {
    interface Request {
      currentUser?: CurrentUser
      pool: Queryable
    }
  }
}

export async function loadCurrentUser(request: Request, _response: Response, next: NextFunction) {
  const userId = request.session.userId
  if (!userId) {
    next()
    return
  }
  const result = await request.pool.query<{
    id: string
    username: string
    display_name: string
    role: Role
  }>(
    `select id, username, display_name, role
     from users
     where id = $1 and status = 'active'`,
    [userId],
  )
  const row = result.rows[0]
  if (row) {
    request.currentUser = {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      role: row.role,
    }
  }
  next()
}

export function requireAuth(request: Request, _response: Response, next: NextFunction) {
  if (!request.currentUser) {
    unauthorized()
  }
  next()
}

export function requireRole(...roles: Role[]) {
  return (request: Request, _response: Response, next: NextFunction) => {
    if (!request.currentUser) {
      unauthorized()
    }
    if (!roles.includes(request.currentUser.role)) {
      forbidden()
    }
    next()
  }
}

export function canManageMasterData(user: CurrentUser): boolean {
  return user.role === 'admin' || user.role === 'planner'
}

export type CustomerScope = {
  restricted: boolean
  customerIds: string[]
}

export async function getCustomerScope(pool: Queryable, user: CurrentUser): Promise<CustomerScope> {
  if (user.role === 'admin') return { restricted: false, customerIds: [] }
  const result = await pool.query<{ customer_id: string }>(
    `select customer_id
     from user_customer_scopes
     where user_id = $1
     order by customer_id`,
    [user.id],
  )
  const customerIds = result.rows.map((row) => row.customer_id)
  return { restricted: customerIds.length > 0, customerIds }
}

export async function assertCanAccessCustomer(pool: Queryable, user: CurrentUser | undefined, customerId: string) {
  if (!user) unauthorized()
  const scope = await getCustomerScope(pool, user)
  if (scope.restricted && !scope.customerIds.includes(customerId)) {
    forbidden()
  }
}

export async function customerScopeQuery(
  pool: Queryable,
  user: CurrentUser | undefined,
  column: string,
  params: unknown[] = [],
): Promise<{ clause: string; params: unknown[] }> {
  if (!user) unauthorized()
  const scope = await getCustomerScope(pool, user)
  if (!scope.restricted) return { clause: 'true', params }
  if (scope.customerIds.length === 0) return { clause: 'false', params }
  const scopedParams = [...params, ...scope.customerIds]
  const placeholders = scope.customerIds.map((_, index) => `$${params.length + index + 1}`).join(', ')
  return { clause: `${column} in (${placeholders})`, params: scopedParams }
}
