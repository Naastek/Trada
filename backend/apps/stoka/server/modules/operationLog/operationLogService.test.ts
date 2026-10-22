import { describe, expect, it } from 'vitest'
import type { PermissionDebugContext } from '@trada/shared/moduleAccess'

import type { Queryable } from '../../shared/types.js'
import { runWithPermissionDebug } from '../../shared/permissionDebug.js'
import { logOperation } from './operationLogService.js'

function context(): PermissionDebugContext {
  return {
    actor: { accountId: 'platform-admin', username: 'platform-admin', displayName: '平台管理员' },
    target: { accountId: 'target-user', username: 'target', displayName: '目标用户' },
    moduleKey: 'stoka',
    expiresAt: '2026-10-22T12:00:00.000Z',
  }
}

function capture() {
  const calls: unknown[][] = []
  const pool = { query: async (...args: unknown[]) => { calls.push(args); return { rows: [], rowCount: 1 } } } as unknown as Queryable
  return { calls, pool }
}

describe('operation log permission debug attribution', () => {
  it('keeps the business payload unchanged without a debug session', async () => {
    const { calls, pool } = capture()
    await logOperation(pool, { userId: 'target-user', actionType: 'plan.updated', objectType: 'plan', objectId: 'P1', newValue: { quantity: 10 } })
    expect(JSON.parse(String(calls[0][1][6]))).toEqual({ quantity: 10 })
  })

  it('records the real platform administrator beside the target business payload', async () => {
    const { calls, pool } = capture()
    await runWithPermissionDebug(context(), () => logOperation(pool, {
      userId: 'target-user', actionType: 'plan.updated', objectType: 'plan', objectId: 'P1', newValue: { quantity: 10 },
    }))
    expect(JSON.parse(String(calls[0][1][6]))).toMatchObject({
      quantity: 10,
      platformActor: {
        authUserId: 'platform-admin',
        username: 'platform-admin',
        displayName: '平台管理员',
        targetAuthUserId: 'target-user',
      },
    })
  })
})
