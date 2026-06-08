import { unauthorized } from '../../shared/errors.js'
import type { CurrentUser, Queryable, Role } from '../../shared/types.js'
import { verifyPassword } from './password.js'

export async function authenticateUser(
  pool: Queryable,
  username: string,
  password: string,
): Promise<CurrentUser> {
  const row = await findActiveUserByUsername(pool, username)

  if (!row) {
    unauthorized('账号或密码错误')
  }
  const ok = await verifyPassword(password, row.passwordHash)
  if (!ok) {
    unauthorized('账号或密码错误')
  }
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    role: row.role,
  }
}

export async function findActiveUserByUsername(
  pool: Queryable,
  username: string,
): Promise<(CurrentUser & { passwordHash: string }) | null> {
  const result = await pool.query<{
    id: string
    username: string
    display_name: string
    role: Role
    password_hash: string
  }>(
    `select id, username, display_name, role, password_hash
     from users
     where username = $1 and status = 'active'`,
    [username],
  )
  const row = result.rows[0]
  if (!row) {
    return null
  }
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    role: row.role,
  }
}

export async function findActiveUserByAuthUserId(
  pool: Queryable,
  authUserId: string,
): Promise<CurrentUser | null> {
  const normalizedAuthUserId = authUserId.trim()

  if (!normalizedAuthUserId) {
    return null
  }

  const result = await pool.query<{
    id: string
    username: string
    display_name: string
    role: Role
  }>(
    `select id, username, display_name, role
     from users
     where auth_user_id = $1 and status = 'active'`,
    [normalizedAuthUserId],
  )
  const row = result.rows[0]

  if (!row) {
    return null
  }

  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
  }
}
