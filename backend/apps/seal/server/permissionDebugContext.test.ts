import { describe, expect, it } from 'vitest'
import type { PermissionDebugContext } from '@trada/shared/moduleAccess'

import { mergePermissionDebugDetail, runWithPermissionDebug } from './permissionDebugContext.js'

function context(): PermissionDebugContext {
  return {
    actor: { accountId: 'platform-admin', username: 'platform-admin', displayName: '平台管理员' },
    target: { accountId: 'target-user', username: 'target', displayName: '目标用户' },
    moduleKey: 'seal',
    expiresAt: '2026-10-22T12:00:00.000Z',
  }
}

describe('Seal permission debug audit attribution', () => {
  it('keeps the audit detail unchanged without a debug session', () => {
    expect(mergePermissionDebugDetail({ title: '合同' })).toEqual({ title: '合同' })
  })

  it('adds the real platform administrator to the audit detail', () => {
    const detail = runWithPermissionDebug(context(), () => mergePermissionDebugDetail({ title: '合同' }))
    expect(detail).toMatchObject({
      title: '合同',
      platformActor: { authUserId: 'platform-admin', targetAuthUserId: 'target-user' },
    })
  })
})
