import { describe, expect, it } from 'vitest'

import {
  allPactaPermissionKeys,
  computePactaOverridesForEffectiveKeys,
  defaultPactaPermissionKeysForRole,
  hasPactaPermission,
  pactaPagePermissionState,
  resolvePactaPermissionKeys,
} from './permissions.js'

describe('Pacta granular permissions', () => {
  it('maps legacy admin and dispatcher roles losslessly to default granular keys', () => {
    expect(defaultPactaPermissionKeysForRole('admin')).toEqual(allPactaPermissionKeys())
    expect(defaultPactaPermissionKeysForRole('dispatcher')).toEqual([
      'pacta.fulfillment.read',
      'pacta.fulfillment.write',
      'pacta.contracts.read',
      'pacta.contracts.write',
      'pacta.invoices.submit',
      'pacta.signature.manage',
    ])
  })

  it('computes exact allow/deny overrides for roleless effective permission sets', () => {
    const desired = [
      'pacta.contracts.read',
      'pacta.contracts.assign_owner',
      'pacta.customer_scope.all',
    ] as const
    const overrides = computePactaOverridesForEffectiveKeys('dispatcher', desired)
    expect(resolvePactaPermissionKeys('dispatcher', overrides)).toEqual([...desired])
  })

  it('evaluates assign_owner and customer_scope.all via permissionKeys regardless of legacy role', () => {
    const actor = {
      authUserId: 'user-1',
      username: 'liuxiaoyang',
      displayName: '刘晓阳',
      isPlatformAdmin: false,
      role: 'dispatcher' as const,
      customerGroupIds: [],
      phone: '',
      permissionKeys: ['pacta.contracts.read', 'pacta.contracts.assign_owner', 'pacta.customer_scope.all'] as const,
    }
    expect(hasPactaPermission({ ...actor, permissionKeys: [...actor.permissionKeys] }, 'pacta.contracts.assign_owner')).toBe(true)
    expect(hasPactaPermission({ ...actor, permissionKeys: [...actor.permissionKeys] }, 'pacta.customer_scope.all')).toBe(true)
    expect(hasPactaPermission({ ...actor, permissionKeys: [...actor.permissionKeys] }, 'pacta.admin.users')).toBe(false)
  })

  it('locks platform administrators to all Pacta permissions', () => {
    const state = pactaPagePermissionState({
      role: 'dispatcher',
      overrides: { allow: [], deny: ['pacta.fulfillment.write'] },
      targetIsPlatformAdmin: true,
    })
    expect(state.locked).toBe(true)
    expect(state.effectivePermissionKeys).toEqual(allPactaPermissionKeys())
  })
})
