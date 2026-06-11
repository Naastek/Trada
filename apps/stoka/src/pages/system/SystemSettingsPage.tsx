import { useEffect, useMemo, useState } from 'react'
import { ThemeMode, AppData } from '../../types'
import { TRADA_THEME_OPTIONS } from '@trada/ui/theme'
import { patchJson, requestJson } from '../../api/client'
import { n, parameterLabel, valueText } from '../../utils/format'
import { Page, Panel, DataTable, Message } from '../../components/Primitives'
import { Badge } from '../../components/Badge'

const PARAMETER_CATEGORY_META: Record<string, { title: string; hint: string }> = {
  time: {
    title: '船期默认天数',
    hint: '新船期安排记录会带入这些默认天数，仍可在每条船期安排里单独调整。',
  },
  inventory: {
    title: '库存与计划',
    hint: '影响安全库存、计划放大比例和库存消耗速率判断。',
  },
  alert: {
    title: '预警阈值',
    hint: '影响缺口等级、库存见底和船期安排延误提示。',
  },
}

function parameterCategoryMeta(category: string) {
  return PARAMETER_CATEGORY_META[category] ?? {
    title: `${category} 参数`,
    hint: '业务计算读取的 Stoka 本地参数。',
  }
}

export function SystemSettingsPage({
  data,
  reload,
  theme,
  onThemeChange,
  sidebarCollapsed,
  onSidebarCollapsedChange,
  canManageBackups,
  canManageParameters,
}: {
  data: AppData
  reload: () => Promise<void>
  theme: ThemeMode
  onThemeChange: (theme: ThemeMode) => void
  sidebarCollapsed: boolean
  onSidebarCollapsedChange: (collapsed: boolean) => void
  canManageBackups: boolean
  canManageParameters: boolean
}) {
  return (
    <Page eyebrow="SYSTEM" title="系统设置" description="维护界面偏好、业务参数和备份恢复入口；账号和模块授权仍在 PassAuth 管理。">
      <div className="app-settings-layout">
        {canManageParameters ? <BusinessParameterSettings data={data} reload={reload} /> : null}
        <Panel title="界面偏好">
          <div className="settings-grid">
            <section className="setting-row setting-row--wide">
              <span>
                <strong>主题</strong>
                <small>主题会按当前账号保存。</small>
              </span>
              <div className="theme-choice-group" role="group" aria-label="主题">
                {TRADA_THEME_OPTIONS.map((option) => (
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
            </section>
            <label className="setting-row setting-row--wide">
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
          </div>
        </Panel>
        {canManageBackups ? <BackupManagementPanels data={data} reload={reload} /> : null}
      </div>
    </Page>
  )
}

function BusinessParameterSettings({ data, reload }: { data: AppData; reload: () => Promise<void> }) {
  const parameters = data.parameters
  const [values, setValues] = useState<Record<string, string>>({})
  const [message, setMessage] = useState('')

  useEffect(() => {
    setValues(Object.fromEntries(parameters.map((row) => [row.key, valueText(row.value_json)])))
  }, [parameters])

  const groupedParameters = useMemo(() => {
    const groups = new Map<string, typeof parameters>()

    for (const row of parameters) {
      const rows = groups.get(row.category) ?? []
      rows.push(row)
      groups.set(row.category, rows)
    }

    return Array.from(groups.entries()).sort(([categoryA], [categoryB]) => {
      const categoryOrder = ['time', 'inventory', 'alert']
      const indexA = categoryOrder.indexOf(categoryA)
      const indexB = categoryOrder.indexOf(categoryB)
      return (indexA === -1 ? categoryOrder.length : indexA) - (indexB === -1 ? categoryOrder.length : indexB)
    })
  }, [parameters])

  async function save(key: string) {
    setMessage('')
    try {
      const raw = values[key]
      const parsed = raw === 'true' ? true : raw === 'false' ? false : Number.isNaN(Number(raw)) ? raw : Number(raw)
      await patchJson(`/api/parameters/${key}`, { value: parsed })
      await reload()
      const row = parameters.find((item) => item.key === key)
      setMessage(`「${row ? parameterLabel(row as unknown as Record<string, unknown>) : key}」已更新`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  return (
    <Panel title="业务参数" hint={<Message value={message} />}>
      <div className="settings-parameter-stack">
        {groupedParameters.length === 0 ? (
          <p className="empty-inline">暂无可维护参数。</p>
        ) : (
          groupedParameters.map(([category, rows]) => {
            const meta = parameterCategoryMeta(category)

            return (
              <section className="settings-parameter-group" key={category}>
                <div className="settings-parameter-group__header">
                  <strong>{meta.title}</strong>
                  <span>{meta.hint}</span>
                </div>
                <DataTable
                  rows={rows as unknown as Record<string, unknown>[]}
                  columns={[
                    { key: 'label', title: '参数', render: (row) => parameterLabel(row) },
                    {
                      key: 'value',
                      title: '当前值',
                      render: (row) => (
                        <input
                          aria-label={`${parameterLabel(row)} 当前值`}
                          className="table-input settings-parameter-input"
                          value={values[String(row.key)] ?? ''}
                          onChange={(event) => setValues((prev) => ({ ...prev, [String(row.key)]: event.target.value }))}
                        />
                      ),
                    },
                    {
                      key: 'action',
                      title: '操作',
                      render: (row) => (
                        <button className="text-action" onClick={() => void save(String(row.key))} type="button">
                          保存
                        </button>
                      ),
                    },
                  ]}
                />
              </section>
            )
          })
        )}
      </div>
    </Panel>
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
    <Panel title="备份管理" hint={<Message value={message} />}>
      <div className="stack stack--compact">
        <div className="toolbar">
          <button className="primary-button" onClick={() => void createBackup()}>立即备份</button>
          <form className="inline-upload" onSubmit={(event) => void importBackup(event)}>
            <input type="file" accept="application/json,.json" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
            <button className="secondary-button" disabled={!file}>导入备份</button>
          </form>
        </div>
        <DataTable rows={data.backups as unknown as Record<string, unknown>[]} columns={[
          { key: 'file', title: '文件', render: (row) => String(row.file_name) },
          { key: 'type', title: '类型', render: (row) => String(row.backup_type) },
          { key: 'size', title: '大小', render: (row) => `${Math.round(n(row.file_size_bytes) / 1024)} KB` },
          { key: 'status', title: '状态', render: (row) => <Badge value={String(row.status)} /> },
          { key: 'created', title: '创建时间', render: (row) => String(row.created_at).slice(0, 19).replace('T', ' ') },
          { key: 'action', title: '操作', render: (row) => <button className="secondary-button" onClick={() => void restoreBackup(String(row.id))}>恢复</button> },
        ]} />
      </div>
    </Panel>
  )
}
