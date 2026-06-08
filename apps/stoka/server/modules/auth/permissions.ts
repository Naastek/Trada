import type { NextFunction, Request, Response } from 'express'
import { forbidden, unauthorized } from '../../shared/errors.js'
import type { CurrentUser, Queryable, Role } from '../../shared/types.js'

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

