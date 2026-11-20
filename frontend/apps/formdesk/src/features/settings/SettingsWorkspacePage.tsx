import { PageActions } from '@trada/ui/layout'
import type { ReactNode } from 'react'
import { HelpTip, Page } from '@trada/ui/surfaces'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import type { UserRecord } from '../../../shared/types'
import { canAccessFormDeskView, type SettingsPanel } from '../../workspaceModel'

const counterpartyTabs = [
  { value: 'customers' as const, label: '客户' },
  { value: 'upstreamCompanies' as const, label: '上游（供应商）' },
]

export function SettingsWorkspacePage({ title, panel, user, onNavigate, actions, children }: {
  title: string
  panel: SettingsPanel
  user: UserRecord
  onNavigate?: (panel: SettingsPanel) => void
  actions?: ReactNode
  children: ReactNode
}) {
  if (!onNavigate || (panel !== 'customers' && panel !== 'upstreamCompanies')) {
    return <Page title={title} action={actions}>{children}</Page>
  }
  return <WorkspaceTabsPage title="往来主体" label="往来主体角色"
    options={counterpartyTabs.filter(tab => canAccessFormDeskView(user, tab.value))}
    value={panel} onChange={onNavigate}
    actions={<PageActions>{actions}<HelpTip label="如何设置往来角色" triggerText="角色设置" content="在 Folio 的主体资料中编辑客户、供应商标签，可同时选择两种角色。通过表格中的 Folio 入口打开对应主体；默认抬头在个人偏好设置；合同及业务操作范围保留原权限。" /></PageActions>}>
    {children}
  </WorkspaceTabsPage>
}
