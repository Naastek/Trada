import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AppShell, SidebarPreviewAction, ReadOnlyPreviewBanner, ReadOnlyPreviewDialog } from '../../src/shell'
import { Page, Panel } from '../../src/surfaces'
import manifest from '../../../foundation/shared/src/app-manifest.json'
import '../../src/styles.css'

// Synthetic presentation fixture only. No authentication, API, database or persistence.
const params = new URLSearchParams(location.search)
const app = params.get('app') ?? 'seal'
const entry = manifest.apps.find((item) => item.key === app && item.runtimeEnabled)
if (!entry?.frontend) throw new Error('Unknown runtime frontend')
const workspace = entry.frontend.workspace.split('/').at(-1)
const styles = import.meta.glob('../../../../frontend/apps/*/src/{App,styles}.css')
const cssName = ['formdesk', 'stoka', 'seal', 'expenses'].includes(app) ? 'App' : 'styles'
await styles[`../../../../frontend/apps/${workspace}/src/${cssName}.css`]?.()
const accounts = [{ accountId: 'fixture-target', username: 'example', displayName: '示例用户' }]
function Fixture() {
  const state = params.get('state') ?? 'normal'
  const [open, setOpen] = useState(['loading', 'empty', 'error'].includes(state))
  const [selected, setSelected] = useState('')
  const [active, setActive] = useState(['active', 'expired', 'exit-error'].includes(state))
  const [collapsed, setCollapsed] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [error, setError] = useState(state === 'error' ? '暂时无法加载用户，请重试' : '')
  const trigger = <SidebarPreviewAction onOpen={() => setOpen(true)} />
  return <AppShell brand={{ title: entry!.label, subtitle: '隔离组件验收' }} collapsed={collapsed} onToggleCollapsed={() => setCollapsed(!collapsed)}
    nav={<button className="nav-item" type="button">工作台</button>} appSwitchOptions={[]} version="0.0.0"
    footer={<><div><strong>示例管理员</strong><span>管理员</span></div>{trigger}</>}
    mobile={{ menuOpen, onToggleMenu: () => setMenuOpen(!menuOpen), menu: trigger }}
    statusBanner={active ? <ReadOnlyPreviewBanner targetName="示例用户" actorName="示例管理员" expiresAt="2099-01-01T10:15:00Z" expired={state === 'expired'}
      error={state === 'exit-error' ? '退出失败，请重试' : undefined} onExit={() => { setActive(false); setSelected('') }} /> : null}
    overlay={<ReadOnlyPreviewDialog open={open} onClose={() => setOpen(false)} accounts={state === 'empty' ? [] : accounts} selectedAccountId={selected}
      onSelectAccount={setSelected} loading={state === 'loading'} error={error} onStart={() => { setError(''); setActive(true); setOpen(false); setMenuOpen(false) }} />}>
    <Page title="示例工作台"><Panel title="内容范围">{active ? '私人内容不可查看' : '选择侧栏用户旁的只读模拟入口'}</Panel></Page>
  </AppShell>
}
createRoot(document.getElementById('root')!).render(<Fixture />)
