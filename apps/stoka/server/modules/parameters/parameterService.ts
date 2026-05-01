import type { Queryable } from '../../shared/types'
import { logOperation } from '../operationLog/operationLogService'

export async function getParameterNumber(pool: Queryable, key: string, fallback: number): Promise<number> {
  const result = await pool.query<{ value_json: unknown }>('select value_json from parameters where key = $1', [key])
  if (!result.rows[0]) return fallback
  return Number(result.rows[0].value_json)
}

export async function listParameters(pool: Queryable) {
  const result = await pool.query('select * from parameters order by category, key')
  return result.rows
}

export async function updateParameter(
  pool: Queryable,
  userId: string | undefined,
  key: string,
  value: unknown,
) {
  const old = await pool.query('select * from parameters where key = $1', [key])
  const result = await pool.query(
    `update parameters set value_json = $2, updated_at = now() where key = $1 returning *`,
    [key, JSON.stringify(value)],
  )
  await logOperation(pool, {
    userId,
    actionType: 'update',
    objectType: 'parameter',
    objectId: key,
    oldValue: old.rows[0] ?? null,
    newValue: result.rows[0] ?? null,
  })
  return result.rows[0]
}

