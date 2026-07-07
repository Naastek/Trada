import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type User } from '../../types'
import { SystemSettingsPage } from './SystemSettingsPage'

const settingsStyles = readFileSync(resolve(__dirname, '../../styles/status-config.css'), 'utf8')
const settingsSource = readFileSync(resolve(__dirname, 'SystemSettingsPage.tsx'), 'utf8')

const user: User = {
  id: 'USER-001',
  username: 'planner',
  displayName: '计划员',
  role: 'admin',
}

const data: AppData = {
  ...emptyData,
  customers: [
    { id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀' },
  ],
  parameters: [
    {
      key: 'planning_buffer_pct',
      value_json: 120,
      label: '计划安全库存放大比例',
      category: 'inventory',
      updated_at: '2026-06-01T08:00:00.000Z',
    },
  ],
  backups: [
    {
      id: 'BACKUP-001',
      file_name: 'stoka-backup.json',
      file_size_bytes: '2048',
      backup_type: 'manual',
      status: 'completed',
      created_at: '2026-06-01T08:00:00.000Z',
      completed_at: '2026-06-01T08:00:02.000Z',
      message: null,
    },
  ],
}

function renderSettings({
  reload = vi.fn(async () => undefined),
  canManageBackups = true,
  canManageParameters = true,
}: {
  reload?: () => Promise<void>
  canManageBackups?: boolean
  canManageParameters?: boolean
} = {}) {
  return render(
    <SystemSettingsPage
      data={data}
      reload={reload}
      user={user}
      onUserPreferencesChange={vi.fn()}
      theme="sage"
      onThemeChange={vi.fn()}
      sidebarCollapsed={false}
      onSidebarCollapsedChange={vi.fn()}
      canManageBackups={canManageBackups}
      canManageParameters={canManageParameters}
    />,
  )
}

describe('SystemSettingsPage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('groups settings into preference admin and guide sections', () => {
    const { container } = renderSettings()

    expect(screen.getByRole('heading', { name: '个人偏好' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '管理员维护' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '帮助指南' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '客户偏好' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '界面偏好' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '业务参数' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '备份管理' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Stoka 操作指南' })).toBeInTheDocument()

    const layout = container.querySelector('.app-settings-layout')
    expect(layout).toHaveClass('app-settings-layout--dashboard')
    expect(Array.from(layout?.children ?? []).map((node) => (node as HTMLElement).dataset.settingsSection)).toEqual([
      'preferences',
      'admin',
      'guide',
    ])
    expect(container.querySelector('[data-settings-section="preferences"] .settings-dashboard-group')).toBeInTheDocument()
    expect(container.querySelector('[data-settings-section="admin"] .settings-dashboard-group')).toBeInTheDocument()
    expect(settingsSource).toContain('<Section className="settings-dashboard-group" title="个人偏好">')
    expect(settingsSource).toContain('<Section className="settings-dashboard-group" title="管理员维护">')
    expect(settingsStyles).toMatch(/\.app-settings-layout--dashboard\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/s)
  })

  it('wraps admin-only display sections in the shared PermissionGate without changing predicates', () => {
    expect(settingsSource).toContain("import { PermissionGate } from '@trada/ui/states'")
    expect(settingsSource).toContain('<PermissionGate allowed={canManageParameters}>')
    expect(settingsSource).toContain('<PermissionGate allowed={canManageBackups}>')

    renderSettings({ canManageBackups: false, canManageParameters: false })

    expect(screen.queryByRole('heading', { name: '业务参数' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '备份管理' })).not.toBeInTheDocument()
  })

  it('uses the shared app file control for backup imports', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)

    renderSettings({ reload })

    const fileInput = screen.getByLabelText('备份文件')
    expect(fileInput).toHaveClass('sr-only')
    expect(screen.getByText('选择文件')).toBeInTheDocument()

    await user.upload(fileInput, new File(['{}'], 'stoka-backup.json', { type: 'application/json' }))
    expect(within(fileInput.closest('label') as HTMLElement).getByText('stoka-backup.json')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '导入备份' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/backups/import', expect.objectContaining({ method: 'POST' }))
    })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('rejects blank parameter edits before PATCH and restores the prior planning value', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ row: data.parameters[0] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)
    const toastMessages: string[] = []
    window.addEventListener('stoka:toast', ((event: CustomEvent<{ message: string }>) => {
      toastMessages.push(event.detail.message)
    }) as EventListener)

    renderSettings({ reload })

    const input = screen.getByLabelText('计划安全库存放大比例 当前值')
    await user.clear(input)
    await user.type(input, '   ')
    await user.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => {
      expect(fetchMock).not.toHaveBeenCalled()
    })
    expect(reload).not.toHaveBeenCalled()
    expect(input).toHaveValue('120')
    await waitFor(() => expect(toastMessages).toContain('「计划安全库存放大比例」不能为空，已保留原值'))
  })
})
