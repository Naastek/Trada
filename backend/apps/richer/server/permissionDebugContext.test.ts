import { describe, expect, it } from 'vitest'
import type { PermissionDebugContext } from '@trada/shared/moduleAccess'

import { permissionDebugAuditRow, runWithPermissionDebug } from './permissionDebugContext.js'

function context(): PermissionDebugContext {
  return {
    actor: { accountId: 'platform-admin', username: 'platform-admin', displayName: '平台管理员' },
    target: { accountId: 'target-user', username: 'target', displayName: '目标用户' },
    moduleKey: 'richer',
    expiresAt: '2026-10-22T12:00:00.000Z',
  }
}

describe('Richer permission debug audit attribution', () => {
  it('does not add an audit row outside a debug session', () => {
    expect(permissionDebugAuditRow('deal.updated', 'deal', 'D1', 'target-user')).toBeNull()
  })

  it('adds an explicit debug audit row attributed to the platform administrator', () => {
    const row = runWithPermissionDebug(context(), () => permissionDebugAuditRow('deal.updated', 'deal', 'D1', 'target-user'))
    expect(row).toEqual({
      action: 'permission_debug.deal.updated',
      actorAuthUserId: 'platform-admin',
      targetType: 'deal',
      targetId: 'D1',
      reason: 'onBehalfOf=target-user;target=target-user',
    })
  })
})
