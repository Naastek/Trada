import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { FileInput } from '@trada/ui/form'
import { SidebarUserMenu, SidebarUserMenuAction } from '../../src/userMenu'
import { PendingCountBadge } from '@trada/ui/pendingCount'
import manifest from '../../../foundation/shared/src/app-manifest.json'
import '@trada/ui/motion.css'
import '@trada/ui/styles.css'
import '@trada/ui/styles/pendingCount.css'

const app = new URLSearchParams(location.search).get('app') ?? 'folio'
const entry = manifest.apps.find((item) => item.key === app && item.runtimeEnabled)
if (!entry?.frontend) throw new Error(`Unknown runtime frontend: ${app}`)
const workspace = entry.frontend.workspace.split('/').at(-1)
const styles = import.meta.glob('../../../../frontend/apps/*/src/{App,styles}.css')
const cssName = ['formdesk', 'stoka', 'seal', 'expenses'].includes(app) ? 'App' : 'styles'
const loadStyle = styles[`../../../../frontend/apps/${workspace}/src/${cssName}.css`]
if (!loadStyle) throw new Error(`Missing stylesheet: ${app}`)
await loadStyle()

function Example() {
  const [file, setFile] = useState<File | null>(null)
  return <main data-catalog-app={app} style={{ width: 'min(620px, calc(100% - 28px))', margin: '14px auto', display: 'grid', gap: 12 }}>
    <section className="panel">
      <h1 style={{ fontSize: 14, margin: '0 0 12px' }}>共享控件示例</h1>
      <FileInput label="示例附件" placeholder="选择示例文件" file={file} onFileSelect={setFile} accept=".pdf,.png,.jpg,.jpeg,.xlsx,.csv"
        description="支持选择、拖拽和粘贴。这是一段用于窄屏换行验收的较长说明，所有文件仅在本页面内使用。"
        formats={['PDF', 'PNG', 'JPG', 'JPEG', 'XLSX', 'CSV']} />
    </section>
    <section className="panel">
      <FileInput label="已选择附件" placeholder="选择附件" file={new File(['example'], '仅供验收的示例附件文件名很长需要保持完整可读.pdf', { type: 'application/pdf' })}
        formats={['PDF', 'PNG', 'JPG', 'JPEG', 'XLSX', 'CSV']} disabled />
    </section>
    <aside style={{ background: 'var(--color-sidebar-bg)', padding: 8, width: 'min(224px, 100%)', borderRadius: 8 }}>
      <SidebarUserMenu userIdentity={{ displayName: '示例用户', username: 'sample-long-username', role: '普通用户', note: '用于核对菜单内较长的备注显示' }}>
        <SidebarUserMenuAction icon={null} label="示例操作" />
      </SidebarUserMenu>
    </aside>
    <section className="panel"><span>待处理事项</span><PendingCountBadge count={99} /></section>
  </main>
}

createRoot(document.getElementById('root')!).render(<Example />)
