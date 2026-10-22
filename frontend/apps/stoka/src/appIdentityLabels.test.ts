import { describe, expect, it } from 'vitest'
import { permissionDebugAccountLabel, stokaRoleLabel } from './appIdentityLabels'

describe('Stoka identity display labels', () => {
  it('renders known effective roles and never exposes an unknown raw role id', () => {
    expect(stokaRoleLabel('admin')).toBe('管理员')
    expect(stokaRoleLabel('dashboard_viewer')).toBe('总览看板')
    expect(stokaRoleLabel('unrecognized')).toBe('角色待确认')
    expect(stokaRoleLabel(undefined)).toBe('角色待确认')
    expect(stokaRoleLabel('')).toBe('角色待确认')
    expect(stokaRoleLabel('planner')).toBe('计划员')
    expect(stokaRoleLabel('sales_assistant')).toBe('销售助理')
    expect(stokaRoleLabel('key_account')).toBe('KA')
    expect(stokaRoleLabel('upstream_china')).toBe('库存更新员')
    expect(stokaRoleLabel('upstream_singapore')).toBe('船期计划员')
  })

  it('uses the username only when the debug account has no display name', () => {
    expect(permissionDebugAccountLabel({ displayName: ' 模拟账号 ', username: 'demo' })).toBe('模拟账号')
    expect(permissionDebugAccountLabel({ displayName: '   ', username: 'demo' })).toBe('demo')
    expect(permissionDebugAccountLabel({ displayName: '\r\n', username: 'demo' })).toBe('demo')
    expect(permissionDebugAccountLabel({ displayName: '', username: '' })).toBe('')
  })
})
