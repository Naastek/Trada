import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type User } from '../../types'
import { SystemSettingsPage } from './SystemSettingsPage'

const settingsStyles = readFileSync(resolve(__dirname, '../../styles/status-config.css'), 'utf8')
const settingsResponsiveStyles = readFileSync(resolve(__dirname, '../../styles/settings-responsive.css'), 'utf8')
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
      key: 'arrival_delay_days',
      value_json: 2,
      label: '可能延迟到港天数',
      category: 'time',
      updated_at: '2026-06-01T08:00:00.000Z',
    },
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
  onRestoreCompleted = vi.fn(async () => undefined),
  canManageBackups = true,
  canManageParameters = true,
}: {
  reload?: () => Promise<void>
  onRestoreCompleted?: () => Promise<void>
  canManageBackups?: boolean
  canManageParameters?: boolean
} = {}) {
  return render(
    <SystemSettingsPage
      data={data}
      reload={reload}
      user={user}
      onUserPreferencesChange={vi.fn()}
      sidebarCollapsed={false}
      onSidebarCollapsedChange={vi.fn()}
      canManageBackups={canManageBackups}
      canManageParameters={canManageParameters}
      onRestoreCompleted={onRestoreCompleted}
    />,
  )
}

describe('SystemSettingsPage', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (input) => {
      if (String(input) === '/api/backups') {
        return new Response(JSON.stringify({ rows: data.backups }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))
  })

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
    expect(screen.getByRole('heading', { name: '连接飞书多维表格' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '备份管理' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Stoka 操作指南' })).toBeInTheDocument()

    const layout = container.querySelector('.app-settings-layout')
    expect(layout).toHaveClass('app-settings-layout--dashboard')
    expect(Array.from(layout?.children ?? []).map((node) => (node as HTMLElement).dataset.settingsSection)).toEqual([
      'preferences',
      'admin',
      'feishu',
      'guide',
    ])
    expect(container.querySelector('#stoka-settings-feishu')).toBeInTheDocument()
    expect(container.querySelector('[data-settings-section="preferences"] .settings-dashboard-group')).toBeInTheDocument()
    expect(container.querySelector('[data-settings-section="admin"] .settings-dashboard-group')).toBeInTheDocument()
    expect(settingsSource).toContain('<Section className="settings-dashboard-group" title="个人偏好">')
    expect(settingsSource).toContain('<Section className="settings-dashboard-group" title="管理员维护">')
    expect(settingsStyles).toMatch(/\.app-settings-layout--dashboard\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/s)
  })

  it('stacks preference panels before their controls become cramped on common desktop and mobile widths', () => {
    expect(settingsResponsiveStyles).toMatch(/@media \(max-width: 1365px\)\s*\{\s*\.settings-dashboard-group__body--split\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/s)
    expect(settingsResponsiveStyles).toMatch(/\.settings-section--customer \.setting-row:not\(\.setting-row--stacked\)\s*\{[^}]*flex-direction:\s*column;/s)
    expect(settingsResponsiveStyles).toMatch(/\.settings-customer-preference-control\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\) auto;/s)
    expect(settingsResponsiveStyles).toMatch(/\.settings-customer-preference-control \.secondary-button\s*\{[^}]*white-space:\s*nowrap;/s)
    expect(settingsResponsiveStyles).toMatch(/\.settings-customer-filter-control\s*\{[^}]*flex-direction:\s*column;/s)
    expect(settingsResponsiveStyles).toMatch(/\.settings-customer-filter-option\s*\{[^}]*min-width:\s*0;[^}]*max-width:\s*100%;[^}]*white-space:\s*normal;/s)
    expect(settingsResponsiveStyles).toMatch(/\.plan-model-floating > \.plan-model-floating__trigger\s*\{[^}]*height:\s*42px;[^}]*min-height:\s*42px;/s)
  })

  it('wraps admin-only display sections in the shared PermissionGate without changing predicates', () => {
    expect(settingsSource).toMatch(/import \{[^}]*PermissionGate[^}]*\} from '@trada\/ui\/states'/s)
    expect(settingsSource).toContain('<PermissionGate allowed={canManageParameters}>')
    expect(settingsSource).toContain('<PermissionGate allowed={canManageBackups}>')

    renderSettings({ canManageBackups: false, canManageParameters: false })

    expect(screen.queryByRole('heading', { name: '业务参数' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '连接飞书多维表格' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存连接' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/App ID/)).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '备份管理' })).not.toBeInTheDocument()
  })

  it('documents Feishu connection fields and scrolls to them from section=feishu', async () => {
    const user = userEvent.setup()
    const scrollIntoView = vi.fn()
    HTMLElement.prototype.scrollIntoView = scrollIntoView
    window.history.replaceState(null, '', '?view=settings&section=feishu')

    renderSettings()

    expect(document.getElementById('stoka-settings-feishu')).not.toBeNull()
    expect(scrollIntoView).toHaveBeenCalled()
    expect(await screen.findByRole('button', { name: '配置应用凭证' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '配置多维表格' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '配置计划列映射' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '试连接' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '配置应用凭证' }))
    expect(await screen.findByLabelText(/App ID/)).toBeInTheDocument()
    expect(screen.getByText(/从「凭证与基础信息」复制/)).toBeInTheDocument()
    expect(screen.getByLabelText(/App Secret/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '配置多维表格' }))
    expect(await screen.findByLabelText(/飞书表格链接/)).toBeInTheDocument()
    expect(screen.getByLabelText(/计划表 ID/)).toBeInTheDocument()
    expect(screen.getByLabelText(/订单表 ID/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '配置计划列映射' }))
    expect(await screen.findByText(/不要手工填写列名/)).toBeInTheDocument()
    expect(screen.queryByLabelText(/计划列 · 客户/)).not.toBeInTheDocument()
  })

  it('keeps shipment timing defaults out of system settings because they live on the shipment page', () => {
    renderSettings({ canManageBackups: false })

    expect(screen.queryByText('船期默认天数')).not.toBeInTheDocument()
    expect(screen.queryByText('可能延迟到港天数')).not.toBeInTheDocument()
    expect(screen.getByText('计划安全库存放大比例')).toBeInTheDocument()
  })

  it('uses the shared app file control for backup imports', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(
      String(input) === '/api/backups' ? { rows: data.backups } : { ok: true },
    ), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)

    renderSettings({ reload })

    const fileInput = screen.getByLabelText('备份文件')
    expect(fileInput).toHaveClass('sr-only')
    expect(screen.getByText('选择、拖拽或粘贴文件')).toBeInTheDocument()

    await user.upload(fileInput, new File(['{}'], 'stoka-backup.json', { type: 'application/json' }))
    expect(within(fileInput.closest('.file-input-field') as HTMLElement).getByText('stoka-backup.json')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '导入备份' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/backups/import', expect.objectContaining({ method: 'POST' }))
    })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('offers restore only for completed backups and explains failed or running rows', async () => {
    const rows = [
      data.backups[0],
      {
        ...data.backups[0],
        id: 'BACKUP-FAILED',
        file_name: 'failed-backup.json',
        status: 'failed',
        message: '校验失败：备份内容不完整',
      },
      {
        ...data.backups[0],
        id: 'BACKUP-RUNNING',
        file_name: 'running-backup.json',
        status: 'running',
        completed_at: null,
        message: '仍在生成中',
      },
    ]
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ rows }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })))

    renderSettings()

    const failedFile = await screen.findByText('failed-backup.json')
    const failedRow = failedFile.closest('tr') as HTMLElement
    const runningRow = screen.getByText('running-backup.json').closest('tr') as HTMLElement

    expect(screen.getAllByRole('button', { name: '恢复' })).toHaveLength(1)
    expect(within(failedRow).queryByRole('button', { name: '恢复' })).not.toBeInTheDocument()
    expect(within(failedRow).getByText('校验失败：备份内容不完整')).toBeInTheDocument()
    expect(within(runningRow).queryByRole('button', { name: '恢复' })).not.toBeInTheDocument()
    expect(within(runningRow).getByText('仍在生成中')).toBeInTheDocument()
  })

  it('requires the parent to complete ordered logout after a successful restore without showing fake success', async () => {
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    const onRestoreCompleted = vi.fn(async () => undefined)
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/backups/BACKUP-001/restore' && init?.method === 'POST') {
        return new Response(JSON.stringify({ row: { id: 'RESTORE-001', status: 'completed' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ rows: data.backups }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))
    renderSettings({ reload, onRestoreCompleted })

    await screen.findByText('stoka-backup.json')
    await user.click(screen.getByRole('button', { name: '恢复' }))
    const dialog = await screen.findByRole('dialog', { name: '确认恢复备份' })
    await user.type(within(dialog).getByRole('textbox'), '确认恢复')
    await user.click(within(dialog).getByRole('button', { name: '恢复备份' }))

    await waitFor(() => expect(onRestoreCompleted).toHaveBeenCalledTimes(1))
    expect(reload).not.toHaveBeenCalled()
    expect(screen.queryByText('已从备份恢复')).not.toBeInTheDocument()
  })

  it('keeps the current session and reports the API error when restore fails', async () => {
    const user = userEvent.setup()
    const onRestoreCompleted = vi.fn(async () => undefined)
    const toastMessages: string[] = []
    const onToast = ((event: CustomEvent<{ message: string }>) => {
      toastMessages.push(event.detail.message)
    }) as EventListener
    window.addEventListener('stoka:toast', onToast)
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/backups/BACKUP-001/restore' && init?.method === 'POST') {
        return new Response(JSON.stringify({ message: '恢复事务已回滚' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ rows: data.backups }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))
    renderSettings({ onRestoreCompleted })

    await screen.findByText('stoka-backup.json')
    await user.click(screen.getByRole('button', { name: '恢复' }))
    const dialog = await screen.findByRole('dialog', { name: '确认恢复备份' })
    await user.type(within(dialog).getByRole('textbox'), '确认恢复')
    await user.click(within(dialog).getByRole('button', { name: '恢复备份' }))

    await waitFor(() => expect(toastMessages).toContain('恢复事务已回滚'))
    expect(onRestoreCompleted).not.toHaveBeenCalled()
    expect(screen.queryByText('已从备份恢复')).not.toBeInTheDocument()
    window.removeEventListener('stoka:toast', onToast)
  })

  it.each([
    ['create', '/api/backups', '正在创建备份...'],
    ['import', '/api/backups/import', '正在导入备份...'],
    ['restore', '/api/backups/BACKUP-001/restore', '正在恢复备份...'],
  ] as const)('locks all backup writes and does not continue the %s refresh chain after unmount', async (scenario, mutationPath, progressMessage) => {
    const user = userEvent.setup()
    let resolveMutation!: (response: Response) => void
    const pendingMutation = new Promise<Response>((resolve) => {
      resolveMutation = resolve
    })
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path === '/api/backups' && init?.method !== 'POST') {
        return new Response(JSON.stringify({ rows: data.backups }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (path === mutationPath && init?.method === 'POST') {
        return pendingMutation
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)
    const view = renderSettings({ reload })

    await screen.findByText('stoka-backup.json')
    await user.upload(
      screen.getByLabelText('备份文件'),
      new File(['{}'], 'stoka-backup.json', { type: 'application/json' }),
    )
    if (scenario === 'create') {
      await user.click(screen.getByRole('button', { name: '立即备份' }))
    } else if (scenario === 'import') {
      await user.click(screen.getByRole('button', { name: '导入备份' }))
    } else {
      await user.click(screen.getByRole('button', { name: '恢复' }))
      const dialog = await screen.findByRole('dialog', { name: '确认恢复备份' })
      await user.type(within(dialog).getByRole('textbox'), '确认恢复')
      await user.click(within(dialog).getByRole('button', { name: '恢复备份' }))
    }

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(mutationPath, expect.objectContaining({ method: 'POST' }))
    })
    expect(screen.getByRole('button', { name: '立即备份' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '导入备份' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '恢复' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent(progressMessage)
    view.unmount()

    await act(async () => {
      resolveMutation(new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(fetchMock.mock.calls.filter(([input, init]) => String(input) === '/api/backups' && init?.method !== 'POST')).toHaveLength(1)
    expect(reload).not.toHaveBeenCalled()
  })

  it('rejects blank parameter edits before PATCH and restores the prior planning value', async () => {
    const user = userEvent.setup()
    const planningParameter = data.parameters.find((row) => row.key === 'planning_buffer_pct')
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({ row: planningParameter }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)
    const toastMessages: string[] = []
    window.addEventListener('stoka:toast', ((event: CustomEvent<{ message: string }>) => {
      toastMessages.push(event.detail.message)
    }) as EventListener)

    renderSettings({ reload, canManageBackups: false })

    const input = screen.getByLabelText('计划安全库存放大比例 当前值')
    expect(input).toHaveAttribute('min', '100')
    expect(input).toHaveAttribute('max', '9999.99')
    expect(input).toHaveAttribute('step', '0.01')
    await user.clear(input)
    await user.type(input, '   ')
    await user.click(within(input.closest('tr') as HTMLElement).getByRole('button', { name: '保存' }))

    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([, init]) => String(init?.method ?? 'GET').toUpperCase() === 'PATCH')).toHaveLength(0)
    })
    expect(reload).not.toHaveBeenCalled()
    expect(input).toHaveValue('120')
    await waitFor(() => expect(toastMessages).toContain('「计划安全库存放大比例」不能为空，已保留原值'))
  })
})
