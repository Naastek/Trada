import { Router } from 'express'
import { z } from 'zod'
import { requireAuth, requireRole } from '../auth/permissions'
import { hashPassword } from '../auth/password'
import { createId } from '../../shared/ids'
import { logOperation } from '../operationLog/operationLogService'
import type { Queryable, Role, TransactionCapable } from '../../shared/types'
import { badRequest, HttpError, notFound } from '../../shared/errors'

const roleSchema = z.enum(['admin', 'planner', 'upstream_china', 'upstream_singapore', 'dashboard_viewer'])
const userStatusSchema = z.enum(['active', 'inactive'])
const createUserSchema = z.object({
  username: z.string().min(2),
  displayName: z.string().min(1),
  role: roleSchema,
  password: z.string().min(6),
})
const updateUserSchema = z.object({
  username: z.string().min(2),
  displayName: z.string().min(1),
  role: roleSchema,
  status: userStatusSchema,
})
const setPasswordSchema = z.object({
  password: z.string().min(6),
})

type UserListRow = {
  id: string
  username: string
  display_name: string
  role: Role
  status: string
  created_at: unknown
}

async function getUser(pool: Queryable, id: string) {
  const result = await pool.query<UserListRow>(
    `select id, username, display_name, role, status, created_at
     from users
     where id = $1`,
    [id],
  )
  return result.rows[0]
}

function handleUniqueUsername(error: unknown): never {
  if (
    error instanceof Error &&
    ('code' in error ? error.code === '23505' : error.message.toLowerCase().includes('unique'))
  ) {
    throw new HttpError(409, '用户名已存在')
  }
  throw error
}

function canConnect(pool: Queryable): pool is Queryable & TransactionCapable {
  return typeof (pool as Partial<TransactionCapable>).connect === 'function'
}

async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!canConnect(pool)) return work(pool)
  const client = await pool.connect()
  try {
    await client.query('begin')
    const result = await work(client)
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
}

export function createUserRoutes() {
  const router = Router()

  router.get('/users', requireAuth, requireRole('admin'), async (request, response, next) => {
    try {
      const result = await request.pool.query<UserListRow>(
        `select id, username, display_name, role, status, created_at
         from users
         order by username`,
      )
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })

  router.post('/users', requireAuth, requireRole('admin'), async (request, response, next) => {
    try {
      const input = createUserSchema.parse(request.body)
      const id = createId('USER')
      const passwordHash = await hashPassword(input.password)
      try {
        await request.pool.query(
          `insert into users (id, username, display_name, role, password_hash, status)
           values ($1, $2, $3, $4, $5, 'active')`,
          [id, input.username, input.displayName, input.role, passwordHash],
        )
      } catch (error) {
        handleUniqueUsername(error)
      }
      const row = {
        id,
        username: input.username,
        display_name: input.displayName,
        role: input.role,
        status: 'active',
      }
      await logOperation(request.pool, {
        userId: request.currentUser?.id,
        actionType: 'create',
        objectType: 'user',
        objectId: id,
        newValue: { ...row, password: '[redacted]' },
      })
      response.status(201).json({ row })
    } catch (error) {
      next(error)
    }
  })

  router.put('/users/:id', requireAuth, requireRole('admin'), async (request, response, next) => {
    try {
      const input = updateUserSchema.parse(request.body)
      const id = String(request.params.id)
      const oldValue = await getUser(request.pool, id)
      if (!oldValue) notFound('账号不存在')
      if (request.currentUser?.id === id && (input.status !== 'active' || input.role !== 'admin')) {
        badRequest('不能停用或降级当前账号')
      }

      try {
        await request.pool.query(
          `update users
           set username = $2,
               display_name = $3,
               role = $4,
               status = $5,
               updated_at = now()
           where id = $1`,
          [id, input.username, input.displayName, input.role, input.status],
        )
      } catch (error) {
        handleUniqueUsername(error)
      }

      const row = await getUser(request.pool, id)
      if (!row) notFound('账号不存在')
      await logOperation(request.pool, {
        userId: request.currentUser?.id,
        actionType: 'update',
        objectType: 'user',
        objectId: id,
        oldValue,
        newValue: row,
      })
      response.json({ row })
    } catch (error) {
      next(error)
    }
  })

  router.put('/users/:id/password', requireAuth, requireRole('admin'), async (request, response, next) => {
    try {
      const input = setPasswordSchema.parse(request.body)
      const id = String(request.params.id)
      const oldValue = await getUser(request.pool, id)
      if (!oldValue) notFound('账号不存在')

      await request.pool.query(
        `update users
         set password_hash = $2,
             updated_at = now()
         where id = $1`,
        [id, await hashPassword(input.password)],
      )
      const row = await getUser(request.pool, id)
      if (!row) notFound('账号不存在')
      await logOperation(request.pool, {
        userId: request.currentUser?.id,
        actionType: 'update_password',
        objectType: 'user',
        objectId: id,
        oldValue: { id, username: oldValue.username, password: '[redacted]' },
        newValue: { id, username: row.username, password: '[redacted]' },
      })
      response.json({ row })
    } catch (error) {
      next(error)
    }
  })

  router.delete('/users/:id', requireAuth, requireRole('admin'), async (request, response, next) => {
    try {
      const id = String(request.params.id)
      const oldValue = await getUser(request.pool, id)
      if (!oldValue) notFound('账号不存在')
      if (request.currentUser?.id === id) {
        badRequest('不能删除当前账号')
      }

      const row = await withTransaction(request.pool, async (client) => {
        await client.query('update demand_plans set created_by = null where created_by = $1', [id])
        await client.query('update calculation_runs set triggered_by = null where triggered_by = $1', [id])
        await client.query('update allocations set adjusted_by = null where adjusted_by = $1', [id])
        await client.query('update backup_files set created_by = null where created_by = $1', [id])
        await client.query('update restore_jobs set requested_by = null where requested_by = $1', [id])
        await client.query('update operation_logs set user_id = null where user_id = $1', [id])
        await client.query('delete from users where id = $1', [id])
        await logOperation(client, {
          userId: request.currentUser?.id,
          actionType: 'delete',
          objectType: 'user',
          objectId: id,
          newValue: { id, deleted: true },
        })
        return { id, deleted: true }
      })
      response.json({ row })
    } catch (error) {
      next(error)
    }
  })

  return router
}
