// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { DerivedRoleModuleCard } from './businessPermissionStatus'
import { moduleDataScopeSummary } from './businessPermissionAccess'
import type { ModuleAccessStatus, PublicAccount } from '../api'

const access: ModuleAccessStatus = { moduleKey: 'folio', grantEnabled: true, profileLinked: true, localStatus: 'active', canOpen: true, blockingReason: null }
function show(options: { admin?: boolean; access?: ModuleAccessStatus | null; password?: boolean } = {}) {
  return render(<DerivedRoleModuleCard moduleKey="folio" moduleLabel="Folio" roleLabel="用户" isPlatformAdmin={options.admin ?? false} mustChangePassword={options.password ?? false} accessStatus={options.access === undefined ? access : options.access} />)
}
const row = (label: string) => within(screen.getByText(label).closest('div')!)
afterEach(cleanup)
describe('saved capability status', () => {
  it('shows granted editing and separate administrator restrictions without switches', () => {
    show()
    expect(row('新增、编辑共同资料').getByText('已具备权限')).toBeVisible()
    expect(row('新增、编辑联系人').getByText('已具备权限')).toBeVisible()
    expect(row('处理来源投影异常、重试投影').getByText('仅平台管理员')).toBeVisible()
    expect(screen.getByText('正式资料模式；只读模式禁止写入')).toBeVisible()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })
  it('shows admin capabilities when access is available', () => {
    show({ admin: true })
    expect(row('处理来源投影异常、重试投影').getByText('已具备权限')).toBeVisible()
  })
  it.each([false, true])('blocks all capabilities for an inaccessible account (admin=%s)', admin => {
    show({ admin, access: { ...access, canOpen: false, blockingReason: '共享账号已停用' } })
    expect(screen.queryByText('已具备权限')).not.toBeInTheDocument()
    expect(screen.getAllByText('当前不可使用')).toHaveLength(6)
  })
  it('does not invent status when status loading fails', () => {
    show({ access: null })
    expect(screen.getAllByText('状态待读取')).toHaveLength(7)
    expect(screen.queryByText('已具备权限')).not.toBeInTheDocument()
  })
  it('requires password change before any capability is used', () => {
    show({ password: true })
    expect(screen.getAllByText('当前不可使用')).toHaveLength(6)
  })
  it('keeps Buttercheck scope independent of Richer permissions', () => {
    expect(moduleDataScopeSummary({} as PublicAccount, 'buttercheck', null)).toBe('仅当前登录会话的核对任务，不跨会话共享')
  })
})
