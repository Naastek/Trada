import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type User } from '../../types'
import { SystemSettingsPage } from './SystemSettingsPage'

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
    { key: 'demand_consumption_lookback_days', value_json: 30, label: '消耗速率回看天数', category: 'inventory', updated_at: '2026-06-01T08:00:00.000Z' },
    { key: 'safety_stock_ratio', value_json: 10, label: '安全库存比例', category: 'inventory', updated_at: '2026-06-01T08:00:00.000Z' },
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
  currentUser = user,
  section,
}: {
  reload?: () => Promise<void>
  onRestoreCompleted?: () => Promise<void>
  canManageBackups?: boolean
  canManageParameters?: boolean
  currentUser?: User
  section?: string
} = {}) {
  if (section) window.history.replaceState(null, '', `?view=settings&section=${section}`)
  return render(
    <SystemSettingsPage
      data={data}
      reload={reload}
      user={currentUser}
      onUserPreferencesChange={vi.fn()}
      canManageBackups={canManageBackups}
      canManageParameters={canManageParameters}
      onRestoreCompleted={onRestoreCompleted}
    />,
  )
}

describe('SystemSettingsPage', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '?view=settings')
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

  it('shows one category at a time and preserves the URL and unsaved preference inputs', async () => {
    const actor = userEvent.setup()
    renderSettings()
    const nav = screen.getByRole('tablist', { name: '设置分类' })
    expect(within(nav).getAllByRole('tab').map((button) => button.textContent)).toEqual([
      '个人偏好', '业务规则', '飞书接入', '备份与恢复', '使用帮助',
    ])
    expect(screen.getByRole('heading', { name: '我的客户工作区' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '界面偏好' })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: '收起左侧导航' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '备份管理' })).not.toBeInTheDocument()
    expect(fetch).toHaveBeenCalledWith('/api/user-preferences/customer-directory', expect.anything())
    await actor.click(screen.getByRole('checkbox', { name: '我负责的客户：塔斯汀' }))
    window.history.replaceState(null, '', '?view=settings&section=preferences&keep=yes#anchor')
    await actor.click(within(nav).getByRole('tab', { name: '业务规则' }))
    expect(screen.getByRole('heading', { name: '业务参数' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '我的客户工作区' })).not.toBeInTheDocument()
    expect(window.location.search).toContain('section=parameters')
    expect(window.location.search).toContain('keep=yes')
    expect(window.location.hash).toBe('#anchor')
    await actor.click(within(nav).getByRole('tab', { name: '个人偏好' }))
    expect(screen.getByRole('checkbox', { name: '我负责的客户：塔斯汀' })).toBeChecked()
    expect(screen.queryByRole('heading', { name: '业务参数' })).not.toBeInTheDocument()
  })

  it.each(['parameters', 'backups', 'feishu', 'guide'])('restores the %s category after remount', (section) => {
    const view = renderSettings({ section })
    const labels: Record<string, string> = { parameters: '业务规则', backups: '备份与恢复', feishu: '飞书接入', guide: '使用帮助' }
    view.unmount()
    renderSettings()
    expect(screen.getByRole('tab', { name: labels[section] })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('heading', { name: '我的客户工作区' })).not.toBeInTheDocument()
  })

  it('restores categories on browser navigation', async () => {
    renderSettings()
    await act(async () => {
      window.history.replaceState(null, '', '?view=settings&section=guide')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(screen.getByRole('heading', { name: 'Stoka 操作指南' })).toBeVisible()
    expect(screen.getByRole('tab', { name: '使用帮助' })).toHaveAttribute('aria-selected', 'true')
  })

  it.each(['unknown', 'backups', 'parameters', 'admin'])('falls back from inaccessible or invalid section %s', (section) => {
    renderSettings({ section, canManageBackups: false, canManageParameters: false })
    expect(screen.getByRole('heading', { name: '我的客户工作区' })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '业务规则' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '备份与恢复' })).not.toBeInTheDocument()
    expect(window.location.search).toContain('section=preferences')
    expect(fetch).toHaveBeenCalledWith('/api/user-preferences/customer-directory', expect.anything())
  })

  it('normalizes invalid history entries even while the fallback tab is already selected', async () => {
    renderSettings({ canManageBackups: false, canManageParameters: false })
    for (const section of ['unknown', 'backups', 'parameters']) {
      await act(async () => {
        window.history.replaceState(null, '', `?view=settings&section=${section}&keep=yes#anchor`)
        window.dispatchEvent(new PopStateEvent('popstate'))
      })
      expect(screen.getByRole('tab', { name: '个人偏好' })).toHaveAttribute('aria-selected', 'true')
      expect(window.location.search).toBe('?view=settings&section=preferences&keep=yes')
      expect(window.location.hash).toBe('#anchor')
    }
  })

  it('maps the legacy admin section to business rules', () => {
    renderSettings({ section: 'admin' })
    expect(screen.getByRole('heading', { name: '业务参数' })).toBeInTheDocument()
    expect(window.location.search).toContain('section=parameters')
  })

  it('closes a Feishu editor on browser category navigation and returns without a stale dialog', async () => {
    const actor = userEvent.setup()
    renderSettings({ section: 'feishu' })
    await actor.click(await screen.findByRole('button', { name: '配置应用凭证' }))
    expect(await screen.findByRole('dialog', { name: '配置飞书应用凭证' })).toBeVisible()
    await act(async () => {
      window.history.replaceState(null, '', '?view=settings&section=preferences')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await actor.click(screen.getByRole('tab', { name: '飞书接入' }))
    expect(await screen.findByRole('button', { name: '配置应用凭证' })).toBeVisible()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(window.location.search).not.toContain('panel=')
  })

  it('cancels an unsubmitted restore confirmation when browser navigation leaves backups', async () => {
    const actor = userEvent.setup()
    renderSettings({ section: 'backups' })
    await actor.click(await screen.findByRole('button', { name: '恢复' }))
    expect(await screen.findByRole('dialog', { name: '确认恢复备份' })).toBeVisible()
    await act(async () => {
      window.history.replaceState(null, '', '?view=settings&section=preferences')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await actor.click(screen.getByRole('tab', { name: '备份与恢复' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/restore'))).toBe(false)
  })

  it('finishes an approved restore after switching categories', async () => {
    const actor = userEvent.setup()
    let complete!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { complete = resolve })
    vi.stubGlobal('fetch', vi.fn(async (url) => String(url).endsWith('/restore') ? pending : new Response(JSON.stringify({ rows: data.backups }), { status: 200 })))
    const onRestoreCompleted = vi.fn(async () => undefined)
    renderSettings({ section: 'backups', onRestoreCompleted })
    await actor.click(await screen.findByRole('button', { name: '恢复' }))
    const dialog = await screen.findByRole('dialog', { name: '确认恢复备份' })
    await actor.type(within(dialog).getByRole('textbox'), '确认恢复')
    await actor.click(within(dialog).getByRole('button', { name: '恢复备份' }))
    await actor.click(screen.getByRole('tab', { name: '个人偏好' }))
    await act(async () => { complete(new Response(JSON.stringify({ ok: true }), { status: 200 })) })
    await waitFor(() => expect(onRestoreCompleted).toHaveBeenCalledTimes(1))
  })

  it('stacks preference panels before their controls become cramped on common desktop and mobile widths', () => {
    expect(settingsResponsiveStyles).toMatch(/@media \(max-width: 1365px\)\s*\{\s*\.settings-dashboard-group__body--split\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/s)
    expect(settingsResponsiveStyles).toMatch(/\.settings-section--customer \.setting-row:not\(\.setting-row--stacked\)\s*\{[^}]*flex-direction:\s*column;/s)
    expect(settingsResponsiveStyles).toMatch(/\.settings-customer-preference-control\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\) auto;/s)
    expect(settingsResponsiveStyles).toMatch(/\.settings-customer-preference-control \.secondary-button\s*\{[^}]*white-space:\s*nowrap;/s)
    expect(settingsResponsiveStyles).toMatch(/\.settings-customer-filter-control\s*\{[^}]*flex-direction:\s*column;/s)
    expect(settingsResponsiveStyles).toMatch(/\.settings-customer-filter-option\s*\{[^}]*min-width:\s*0;[^}]*max-width:\s*100%;[^}]*white-space:\s*normal;/s)
  })

  it('wraps admin-only display sections in the shared PermissionGate without changing predicates', () => {
    expect(settingsSource).toMatch(/import \{[^}]*PermissionGate[^}]*\} from '@trada\/ui\/states'/s)
    expect(settingsSource).toContain('<PermissionGate allowed={canManageParameters}>')
    expect(settingsSource).toContain('<PermissionGate allowed={canManageBackups}>')

    renderSettings({ section: 'feishu', canManageBackups: false, canManageParameters: false })

    expect(screen.queryByRole('heading', { name: '业务参数' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '计划与订单飞书连接' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存连接' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/App ID/)).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '备份管理' })).not.toBeInTheDocument()
  })

  it('requires both inventory write permissions before enabling Feishu inventory source configuration', async () => {
    const currentUser: User = {
      ...user,
      modulePermissions: { effectivePermissionKeys: ['system.parameters.manage', 'entry.inventory.write'] },
    }
    renderSettings({ section: 'feishu', currentUser })

    expect(await screen.findByText('来源链接')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '配置来源链接' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '配置读取规则' })).not.toBeInTheDocument()
  })

  it('opens Feishu directly from section=feishu and keeps its editor location', async () => {
    const user = userEvent.setup()
    window.history.replaceState(null, '', '?view=settings&section=feishu')

    renderSettings()

    expect(document.getElementById('stoka-settings-feishu')).not.toBeNull()
    expect(await screen.findByRole('button', { name: '配置应用凭证' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '配置多维表格' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '配置计划列映射' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '试连接' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '配置应用凭证' }))
    expect(await screen.findByLabelText(/App ID/)).toBeInTheDocument()
    expect(screen.queryByText(/从飞书开放平台/)).not.toBeInTheDocument()
    expect(screen.getByText('请使用 Stoka 专用飞书应用')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '飞书凭证说明' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent('密钥留空保留原值')
    await user.keyboard('{Escape}')
    expect(screen.getByLabelText(/App Secret/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '配置多维表格' }))
    expect(await screen.findByLabelText(/飞书表格链接/)).toBeInTheDocument()
    expect(screen.getByLabelText(/计划表 ID/)).toBeInTheDocument()
    expect(screen.getByLabelText(/订单表 ID/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '配置计划列映射' }))
    expect(await screen.findByText(/未读取到飞书计划表列/)).toBeInTheDocument()
    expect(screen.queryByLabelText('客户')).not.toBeInTheDocument()
  })

  it('keeps shipment timing defaults out of system settings because they live on the shipment page', async () => {
    renderSettings({ section: 'parameters', canManageBackups: false })

    expect(screen.queryByText('船期默认天数')).not.toBeInTheDocument()
    expect(screen.queryByText('可能延迟到港天数')).not.toBeInTheDocument()
    expect(screen.queryByText('计划安全库存放大比例')).not.toBeInTheDocument()
    expect(screen.queryByText('安全库存比例')).not.toBeInTheDocument()
    expect(screen.getByText('消耗速率回看天数')).toBeInTheDocument()
    expect(screen.queryByText(/优先使用实际出库量/)).not.toBeInTheDocument()
    expect(screen.getByText('天 · 1–365')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '消耗速率回看天数说明' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent('优先使用实际出库量')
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

    renderSettings({ reload, section: 'backups' })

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

    renderSettings({ section: 'backups' })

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
    renderSettings({ reload, onRestoreCompleted, section: 'backups' })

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
    renderSettings({ onRestoreCompleted, section: 'backups' })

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
    const view = renderSettings({ reload, section: 'backups' })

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

  it('hides retired plan reserve settings and preserves other parameter validation', async () => {
    const user = userEvent.setup()
    const planningParameter = data.parameters.find((row) => row.key === 'safety_stock_ratio')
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

    renderSettings({ reload, canManageBackups: false, section: 'parameters' })

    expect(screen.queryByLabelText('计划安全库存放大比例 当前值')).not.toBeInTheDocument()
    const input = screen.getByLabelText('消耗速率回看天数 当前值')
    await user.clear(input)
    await user.type(input, '   ')
    await user.click(within(input.closest('tr') as HTMLElement).getByRole('button', { name: '保存' }))

    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([, init]) => String(init?.method ?? 'GET').toUpperCase() === 'PATCH')).toHaveLength(0)
    })
    expect(reload).not.toHaveBeenCalled()
    expect(input).toHaveValue('30')
    await waitFor(() => expect(toastMessages).toContain('「消耗速率回看天数」不能为空，已保留原值'))
  })
})
