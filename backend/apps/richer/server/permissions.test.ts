import { describe, expect, it } from 'vitest'

import {
  computeRicherOverridesForEffectiveKeys,
  defaultRicherPermissionKeysForRole,
  hasRicherGlobalScope,
  normalizeRicherPermissionOverrides,
  resolveRicherPermissionKeys,
  richerPagePermissionState,
} from './permissions.js'

describe('Richer permissions', () => {
  it('keeps sales operational entry permissions without global governance permissions', () => {
    expect(defaultRicherPermissionKeysForRole('sales')).toEqual(expect.arrayContaining([
      'master_data.customer_groups.create',
      'master_data.parties.create',
      'master_data.products.create',
      'deals.manage',
      'contracts.manage',
      'executions.record',
      'freight.record',
      'documents.upload',
    ]))
    expect(defaultRicherPermissionKeysForRole('sales')).not.toEqual(expect.arrayContaining([
      'master_data.manage',
      'settlements.manage',
      'reporting.rebuild',
    ]))
  })

  it('resolves user allow and deny overrides deterministically', () => {
    expect(resolveRicherPermissionKeys('sales', {
      allow: ['settlements.manage'],
      deny: ['master_data.parties.create'],
    })).toEqual(expect.arrayContaining(['settlements.manage']))
    expect(resolveRicherPermissionKeys('sales', {
      allow: ['settlements.manage'],
      deny: ['master_data.parties.create'],
    })).not.toEqual(expect.arrayContaining(['master_data.parties.create']))
  })

  it('filters stale keys and makes deny win over duplicate allow values', () => {
    expect(normalizeRicherPermissionOverrides({
      allow: ['settlements.manage', 'unknown.permission', 'documents.upload'],
      deny: ['documents.upload'],
    })).toEqual({ allow: ['settlements.manage'], deny: ['documents.upload'] })
  })

  it('locks platform administrators to the complete permission set', () => {
    const state = richerPagePermissionState({
      role: 'sales',
      overrides: { allow: [], deny: ['contracts.manage'] },
      targetIsPlatformAdmin: true,
    })
    expect(state).toMatchObject({ role: 'admin', roleLabel: '管理员', locked: true, overrides: { allow: [], deny: [] } })
    expect(state.effectivePermissionKeys).toHaveLength(state.catalog.length)
  })

  it('supports read-only global visibility via data.scope.global without write permissions', () => {
    const overrides = computeRicherOverridesForEffectiveKeys('sales', ['data.scope.global'])
    const effective = resolveRicherPermissionKeys('sales', overrides)
    expect(effective).toEqual(['data.scope.global'])
    expect(hasRicherGlobalScope({
      authUserId: 'boss-1',
      username: 'liangpan',
      displayName: '梁潘',
      role: 'sales',
      isPlatformAdmin: false,
      permissionKeys: effective,
    })).toBe(true)
    expect(defaultRicherPermissionKeysForRole('finance')).toContain('data.scope.global')
    expect(defaultRicherPermissionKeysForRole('finance')).not.toContain('system.api_settings.manage')
    expect(defaultRicherPermissionKeysForRole('admin')).toContain('system.api_settings.manage')
  })
})
