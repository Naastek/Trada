import type { Queryable } from '../../shared/types.js'
import { createId } from '../../shared/ids.js'
import { mergePermissionDebugValue } from '../../shared/permissionDebug.js'

export async function logOperation(
  pool: Queryable,
  input: {
    userId?: string | null
    actionType: string
    objectType: string
    objectId: string
    oldValue?: unknown
    newValue?: unknown
    reason?: string
  },
): Promise<void> {
  await pool.query(
    `insert into operation_logs
      (id, user_id, action_type, object_type, object_id, old_value, new_value, reason)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      createId('LOG'),
      input.userId ?? null,
      input.actionType,
      input.objectType,
      input.objectId,
      JSON.stringify(input.oldValue ?? null),
      JSON.stringify(mergePermissionDebugValue(input.newValue)),
      input.reason ?? null,
    ],
  )
}
