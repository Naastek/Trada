import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { FileText, FolderKanban, Layers, Receipt } from 'lucide-react'
import { AppShell, SidebarNavGroup } from '@trada/ui/shell'
import { Button } from '@trada/ui/controls'
import { Panel } from '@trada/ui/surfaces'
import { MicroStatus } from '@trada/ui/states'
import { WorkspaceTabsPage, type WorkspaceTab } from '@trada/ui/workspaceTabs'
import { ThemeProvider, type ThemePreset, type ThemeScheme } from '@trada/ui/theme'
import '@trada/ui/motion.css'
import '@trada/ui/styles.css'

const params = new URLSearchParams(location.search)
const initialTheme = (params.get('theme') as ThemePreset) || 'turquoise'
const initialScheme = (params.get('scheme') as ThemeScheme) || 'light'

const INITIAL_DOCS: WorkspaceTab<string>[] = [
  { value: 'ledger', label: '合同台账', pinned: true },
  { value: 'ct-018', label: 'SC-2026-018 · 盛华贸易', closable: true },
  { value: 'ct-024', label: 'SC-2026-024 · 远洋冷链', closable: true, dirty: true },
  { value: 'ct-031', label: 'SC-2026-031 · 恒泰化工', closable: true },
]

const SUB_TABS: WorkspaceTab<string>[] = [
  { value: 'overview', label: '履约总览' },
  { value: 'payment', label: '收付款排期' },
  { value: 'shipment', label: '发运与签收' },
  { value: 'docs', label: '附件与归档' },
]

function TabsLiveFixture() {
  const [collapsed, setCollapsed] = useState(false)
  const [theme, setTheme] = useState<ThemePreset>(initialTheme)
  const [scheme, setScheme] = useState<ThemeScheme>(initialScheme)
  const [docs, setDocs] = useState<WorkspaceTab<string>[]>(INITIAL_DOCS)
  const [activeDoc, setActiveDoc] = useState('ct-018')
  const [activeSub, setActiveSub] = useState('overview')

  const handleCloseDoc = (val: string) => {
    const next = docs.filter((d) => d.value !== val)
    setDocs(next)
    if (activeDoc === val && next.length > 0) setActiveDoc(next[0].value)
  }

  const handleAddDoc = () => {
    const num = docs.length + 1
    const val = `draft-${num}`
    setDocs([...docs, { value: val, label: `新草稿 #${num}`, closable: true, dirty: true }])
    setActiveDoc(val)
  }

  const currentDoc = docs.find((d) => d.value === activeDoc) ?? docs[0]

  return (
    <ThemeProvider theme={theme} scheme={scheme} onThemeChange={setTheme}>
      <AppShell
        appSwitchOptions={[
          { key: 'pacta', label: 'Pacta', description: '合同履约', href: '#pacta', current: true },
        ]}
        brand={{ name: 'Pacta', chineseName: '合同履约' }}
        collapsed={collapsed}
        footer={null}
        mobile={{ title: '合同履约台账' }}
        nav={(
          <>
            <SidebarNavGroup title="履约与合同">
              <button className="nav-item nav-item--active" type="button">
                <FileText size={16} />
                <span className="nav-label">合同履约台账</span>
              </button>
              <button className="nav-item" type="button">
                <Receipt size={16} />
                <span className="nav-label">收付款排期</span>
              </button>
              <button className="nav-item" type="button">
                <FolderKanban size={16} />
                <span className="nav-label">发运与签收</span>
              </button>
            </SidebarNavGroup>
            <SidebarNavGroup title="外观核验">
              <button
                className="nav-item"
                type="button"
                onClick={() => setScheme((s) => (s === 'dark' ? 'light' : 'dark'))}
              >
                <Layers size={16} />
                <span className="nav-label">{scheme === 'dark' ? '切至亮色模式' : '切至暗色模式'}</span>
              </button>
            </SidebarNavGroup>
          </>
        )}
        version="0.2.0"
        onToggleCollapsed={() => setCollapsed((c) => !c)}
      >
        <WorkspaceTabsPage
          actions={(
            <>
              <Button variant="secondary" onClick={() => setScheme((s) => (s === 'dark' ? 'light' : 'dark'))}>
                {scheme === 'dark' ? '暗色' : '亮色'}
              </Button>
              <Button variant="primary" onClick={handleAddDoc}>新建合同</Button>
            </>
          )}
          label="单据标签"
          options={docs}
          title="合同履约台账"
          value={activeDoc}
          variant="document"
          onAddTab={handleAddDoc}
          onChange={setActiveDoc}
          onCloseTab={handleCloseDoc}
        >
          <Panel
            title={`多单据标签栏（DocumentTabsBar） · 当前：${currentDoc.label}`}
            tools={<MicroStatus tone="ok">方案 07 · 阶梯微压浮雕（{theme} / {scheme}）</MicroStatus>}
          >
            <p style={{ margin: 0, color: 'var(--color-text-secondary)' }}>
              未激活标签轻微沉降于底面，激活标签微凸为暖白微压面板，无顶部黑条、无通栏灰底槽、无底部滑动细线。
            </p>
          </Panel>

          <div style={{ display: 'grid', gap: 8 }}>
            <div style={{ fontSize: 12, color: 'var(--color-text-muted)', paddingTop: 4 }}>
              同套风格在「页内子视图标签栏（WorkspaceTabsPage variant=&quot;default&quot;）」中的表现
            </div>
            <WorkspaceTabsPage
              label="子视图"
              options={SUB_TABS}
              title="子视图切换"
              value={activeSub}
              onChange={setActiveSub}
            >
              <Panel title={`当前子视图：${SUB_TABS.find((t) => t.value === activeSub)?.label ?? activeSub}`}>
                <p style={{ margin: 0, color: 'var(--color-text-secondary)' }}>
                  与多单据标签栏共享同一套「阶梯微压浮雕」材质分层与左右曲线切页动效。
                </p>
              </Panel>
            </WorkspaceTabsPage>
          </div>
        </WorkspaceTabsPage>
      </AppShell>
    </ThemeProvider>
  )
}

createRoot(document.getElementById('root')!).render(<TabsLiveFixture />)
