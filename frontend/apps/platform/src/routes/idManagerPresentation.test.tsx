import { describe, expect, it } from 'vitest'
import type { AccountWithGrants, BusinessPermissions } from '../api'
import { MODULE_OPTIONS } from './accountPermissionModel'
import { ROLE_LABEL_PROJECTS, accountDisplayName, accountGrantRoleLabel, accountStatusLabel,
  connectionStatusLabel, currentProjectRoleLabelText, formatTemporaryCredential,
  platformDefaultRoleLabel, platformRoleLabel, projectDefaultRoleLabel, projectRoleLabelOverride,
  type RoleLabelProject, type RoleLabelSnapshots } from './idManagerPresentation'

const platform = ROLE_LABEL_PROJECTS[0]!
function project(key: string): RoleLabelProject {
  const result = ROLE_LABEL_PROJECTS.find((item) => item.key === key)
  if (!result) throw new Error(`Missing Platform project ${key}`)
  return result
}
function account(overrides: Partial<AccountWithGrants> = {}): AccountWithGrants {
  return {
    id: 'A-1', username: 'operator', displayName: '', status: 'active', isPlatformAdmin: false,
    mustChangePassword: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    grants: [{ accountId: 'A-1', moduleKey: 'formdesk', enabled: true, roleLabel: '  制单备注  ' },
      { accountId: 'A-1', moduleKey: 'formdesk', enabled: true, roleLabel: '后续重复备注' },
      { accountId: 'A-1', moduleKey: 'stoka', enabled: true }],
    ...overrides,
  }
}

describe('IdManager Platform presentation model', () => {
  it('uses actual Platform module configuration and keeps PassAuth first', () => {
    expect(platform).toEqual({ key: 'passauth', label: 'PassAuth', kind: 'platform' })
    expect(ROLE_LABEL_PROJECTS.map((item) => item.key)).toEqual(['passauth', ...MODULE_OPTIONS.map((item) => item.key)])
    expect(ROLE_LABEL_PROJECTS.slice(1).map((item) => item.label)).toEqual(MODULE_OPTIONS.map((item) => item.label))
  })

  it('retains empty and trimmed display-note overrides, including the first duplicate grant', () => {
    const standard = account({ platformRoleLabel: '  平台备注  ' })
    expect(accountDisplayName(standard)).toBe('operator')
    expect(accountDisplayName({ ...standard, displayName: '  张三  ' })).toBe('张三')
    expect(accountDisplayName({ ...standard, displayName: '  \r\n ' })).toBe('operator')
    expect(accountGrantRoleLabel(standard, 'formdesk')).toBe('制单备注')
    expect(projectRoleLabelOverride(standard, project('formdesk'))).toBe('制单备注')
    expect(projectRoleLabelOverride(standard, project('stoka'))).toBe('')
    expect(platformRoleLabel(standard)).toBe('平台备注')
    expect(projectRoleLabelOverride(standard, platform)).toBe('平台备注')
    expect(platformRoleLabel(account({ platformRoleLabel: ' \r\n ' }))).toBe('')
  })

  it('keeps cross-App actual-role fallback separate from optional remarks', () => {
    const standard = account()
    const snapshots: RoleLabelSnapshots = { 'A-1': { permissions: {
      formdesk: { ok: true, data: { profile: null, customers: [],
        pagePermissions: { role: 'user', roleLabel: '制单员' },
        rolePermissionDefaults: [{ role: 'user', label: '制单主管' }] } },
      stoka: { ok: false, error: { status: 503, message: '暂不可用', category: 'service' } },
    } as unknown as BusinessPermissions } }
    expect(projectDefaultRoleLabel(standard, platform, snapshots)).toBe('普通账号')
    expect(projectDefaultRoleLabel(standard, project('formdesk'), snapshots)).toBe('制单主管')
    expect(currentProjectRoleLabelText(standard, project('formdesk'), snapshots)).toBe('实际角色：制单主管')
    expect(projectDefaultRoleLabel(standard, project('stoka'), snapshots)).toBe('角色暂不可用')
    expect(projectDefaultRoleLabel(standard, project('richer'), snapshots)).toBe('角色暂不可用')
    expect(projectDefaultRoleLabel(standard, project('expenses'), snapshots)).toBe('普通用户')
    expect(projectDefaultRoleLabel(standard, project('stoka'), { 'A-1': { isLoading: true } })).toBe('正在读取角色')
    const admin = account({ isPlatformAdmin: true, platformRoleLabel: '备注' })
    expect(platformDefaultRoleLabel(admin)).toBe('平台管理员')
    expect(projectDefaultRoleLabel(admin, project('richer'), {})).toBe('平台管理员')
    expect(currentProjectRoleLabelText(admin, platform, {})).toBe('实际角色：平台管理员')
  })

  it('retains status fallback and credential line order with embedded CRLF', () => {
    expect(accountStatusLabel('active')).toBe('启用')
    expect(accountStatusLabel('disabled')).toBe('停用')
    expect(connectionStatusLabel('unconfigured')).toBe('未配置')
    expect(connectionStatusLabel('unauthorized')).toBe('认证失败')
    expect(connectionStatusLabel('other' as Parameters<typeof connectionStatusLabel>[0])).toBe('连接失败')
    expect(formatTemporaryCredential({ username: 'same', password: 'same' })).toBe('username: same\npassword: same')
    expect(formatTemporaryCredential({ username: 'a\r\nb', password: 'x\r\ny' }))
      .toBe('username: a\r\nb\npassword: x\r\ny')
  })
})
