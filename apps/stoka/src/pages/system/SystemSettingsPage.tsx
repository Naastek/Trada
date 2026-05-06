import { useState } from 'react'
import { ThemeMode, AppData } from '../../types'
import { requestJson } from '../../api/client'
import { n } from '../../utils/format'
import { Page, Panel, DataTable, Message } from '../../components/Primitives'
import { Badge } from '../../components/Badge'
export function SystemSettingsPage({
  data,
  reload,
  theme,
  onThemeChange,
  sidebarCollapsed,
  onSidebarCollapsedChange,
  canManageBackups,
}: {
  data: AppData
  reload: () => Promise<void>
  theme: ThemeMode
  onThemeChange: (theme: ThemeMode) => void
  sidebarCollapsed: boolean
  onSidebarCollapsedChange: (collapsed: boolean) => void
  canManageBackups: boolean
}) {
  const themeOptions: Array<{ mode: ThemeMode; label: string }> = [
    { mode: 'sage', label: '松石绿' },
    { mode: 'blue', label: '海港蓝' },
    { mode: 'clay', label: '暖陶土' },
  ]

  return (
    <Page eyebrow="SYSTEM" title="系统设置">
      <div className="app-settings-layout">
        <Panel title="主题">
          <p className="muted setting-panel-copy">主题会按当前账号保存。</p>
          <div className="theme-choice-group" role="group" aria-label="主题">
            {themeOptions.map((option) => (
              <button
                key={option.mode}
                aria-pressed={theme === option.mode}
                className={theme === option.mode ? 'theme-choice theme-choice--active' : 'theme-choice'}
                type="button"
                onClick={() => onThemeChange(option.mode)}
              >
                <span aria-hidden="true" className={`theme-choice__swatch theme-choice__swatch--${option.mode}`} />
                <span>{option.label}</span>
              </button>
            ))}
          </div>
        </Panel>
        <Panel title="导航">
          <label className="setting-row setting-row--single">
            <span>
              <strong>左侧导航</strong>
              <small>会议投屏时可收起导航，扩大表格可视空间。</small>
            </span>
            <input
              type="checkbox"
              checked={sidebarCollapsed}
              onChange={(event) => onSidebarCollapsedChange(event.target.checked)}
            />
          </label>
        </Panel>
        {canManageBackups ? <BackupManagementPanels data={data} reload={reload} /> : null}
      </div>
    </Page>
  )
}

export function BackupManagementPanels({ data, reload }: { data: AppData; reload: () => Promise<void> }) {
  const [message, setMessage] = useState('')
  const [file, setFile] = useState<File | null>(null)

  async function createBackup() {
    setMessage('')
    try {
      await requestJson('/api/backups', { method: 'POST', body: JSON.stringify({}) })
      await reload()
      setMessage('备份已创建')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '备份失败')
    }
  }

  async function importBackup(event: React.FormEvent) {
    event.preventDefault()
    if (!file) return
    setMessage('')
    const body = new FormData()
    body.append('file', file)
    try {
      await requestJson('/api/backups/import', { method: 'POST', body })
      await reload()
      setFile(null)
      setMessage('备份已导入')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '导入失败')
    }
  }

  async function restoreBackup(id: string) {
    const confirmation = window.prompt('恢复会覆盖当前业务数据。请输入“确认恢复”继续。', '')
    if (confirmation !== '确认恢复') {
      setMessage('已取消恢复')
      return
    }
    setMessage('')
    try {
      await requestJson(`/api/backups/${id}/restore`, {
        method: 'POST',
        body: JSON.stringify({ confirmation }),
      })
      await reload()
      setMessage('已从备份恢复')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '恢复失败')
    }
  }

  return (
    <>
      <Panel title="备份管理" hint={<Message value={message} />}>
        <div className="toolbar">
          <button className="primary-button" onClick={() => void createBackup()}>立即备份</button>
          <form className="inline-upload" onSubmit={(event) => void importBackup(event)}>
            <input type="file" accept="application/json,.json" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
            <button className="secondary-button" disabled={!file}>导入备份</button>
          </form>
        </div>
      </Panel>
      <Panel title="备份文件">
        <DataTable rows={data.backups as unknown as Record<string, unknown>[]} columns={[
          { key: 'file', title: '文件', render: (row) => String(row.file_name) },
          { key: 'type', title: '类型', render: (row) => String(row.backup_type) },
          { key: 'size', title: '大小', render: (row) => `${Math.round(n(row.file_size_bytes) / 1024)} KB` },
          { key: 'status', title: '状态', render: (row) => <Badge value={String(row.status)} /> },
          { key: 'created', title: '创建时间', render: (row) => String(row.created_at).slice(0, 19).replace('T', ' ') },
          { key: 'action', title: '操作', render: (row) => <button className="secondary-button" onClick={() => void restoreBackup(String(row.id))}>恢复</button> },
        ]} />
      </Panel>
    </>
  )
}
