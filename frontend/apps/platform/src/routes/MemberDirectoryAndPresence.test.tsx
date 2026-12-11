// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAllSwrCaches } from '@trada/ui/sessionDataCache'
import type { AccountWithGrants, LoginRecord, OrgTreeAccount, RoleTemplate } from '../api'
import { AuditDiagnosticsView } from './AuditDiagnosticsView'
import { MemberDirectory } from './MemberDirectory'
import { OrgReportingView } from './OrgReportingView'
import { RoleTemplatesView } from './RoleTemplatesView'

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const sampleTemplate: RoleTemplate = {
  id: 'tpl-sales',
  name: '业务销售',
  description: '销售岗位',
  moduleKeys: ['pacta', 'folio'],
  moduleRoles: { pacta: 'dispatcher' },
  assignedAccountCount: 2,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const sampleAccounts: AccountWithGrants[] = [
  {
    id: 'acc-admin',
    username: 'admin',
    displayName: '系统主管',
    status: 'active',
    isPlatformAdmin: true,
    mustChangePassword: false,
    managerAccountId: null,
    roleTemplateId: null,
    inOrgTree: true,
    isOnline: true,
    feishuBound: true,
    lastLoginAt: '2026-12-01T02:00:00.000Z',
    lastActiveAt: '2026-12-11T04:00:00.000Z',
    lastLoginDevice: 'Mac · Chrome',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-12-11T04:00:00.000Z',
    grants: [],
  },
  {
    id: 'acc-early',
    username: 'earlybird',
    displayName: '凌晨同事',
    status: 'active',
    isPlatformAdmin: false,
    mustChangePassword: true,
    managerAccountId: 'acc-admin',
    roleTemplateId: 'tpl-sales',
    roleTemplateName: '业务销售',
    inOrgTree: true,
    isOnline: false,
    feishuBound: false,
    // 2026-12-10T16:30:00Z == 2026-12-11 00:30 Asia/Shanghai
    lastLoginAt: '2026-12-10T16:30:00.000Z',
    lastActiveAt: '2026-12-10T16:30:00.000Z',
    lastLoginDevice: 'Windows · Edge',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-10T16:30:00.000Z',
    grants: [
      { accountId: 'acc-early', moduleKey: 'pacta', enabled: true },
      { accountId: 'acc-early', moduleKey: 'folio', enabled: true },
    ],
  },
  {
    id: 'acc-never',
    username: 'newbie',
    displayName: '待入职新同事',
    status: 'active',
    isPlatformAdmin: false,
    mustChangePassword: true,
    managerAccountId: null,
    roleTemplateId: 'tpl-sales',
    roleTemplateName: '业务销售',
    inOrgTree: false,
    isOnline: true,
    feishuBound: false,
    lastLoginAt: null,
    lastActiveAt: null,
    lastLoginDevice: null,
    createdAt: '2026-12-11T00:00:00.000Z',
    updatedAt: '2026-12-11T00:00:00.000Z',
    grants: [
      { accountId: 'acc-never', moduleKey: 'pacta', enabled: true },
      { accountId: 'acc-never', moduleKey: 'folio', enabled: true },
    ],
  },
]

describe('PassAuth directory filters, sub-views status alignment, audit records, and 30s silent auto-refresh', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    clearAllSwrCaches()
    window.localStorage?.clear?.()
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({
        matches: false,
        media: '',
        onchange: null,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        dispatchEvent: () => false,
      }),
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    clearAllSwrCaches()
    window.localStorage?.clear?.()
  })

  it('shows 当前在线 badge, activity header filter menu, and Asia/Shanghai date filter matching 00:00-07:59 records', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/passauth/accounts')) return jsonResponse({ accounts: sampleAccounts })
      if (url.includes('/api/passauth/role-templates')) return jsonResponse({ templates: [sampleTemplate] })
      return jsonResponse({ ok: true })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(
      <MemberDirectory
        currentAccount={sampleAccounts[0]!}
        onCurrentAccountChange={() => {}}
      />,
    )

    expect(await screen.findByText('@admin')).toBeInTheDocument()
    // Online badge uses clean 当前在线 wording (no 在线 HH:mm)
    expect(screen.getAllByText('当前在线').length).toBeGreaterThanOrEqual(1)
    expect(screen.queryByText(/在线 \d{2}:\d{2}/)).not.toBeInTheDocument()

    // Open the 最后活跃 column status filter menu and filter by 当前在线
    const filterButton = screen.getByRole('button', { name: '最后活跃筛选' })
    await user.click(filterButton)
    const menu = await screen.findByRole('listbox', { name: '按最后活跃筛选' })
    await user.click(within(menu).getByRole('option', { name: /当前在线/ }))

    expect(screen.getByText('@admin')).toBeInTheDocument()
    expect(screen.queryByText('@earlybird')).not.toBeInTheDocument()

    // Reset filter chip to see all rows again
    await user.click(screen.getByRole('button', { name: '清除筛选' }))
    expect(await screen.findByText('@earlybird')).toBeInTheDocument()

    // Use DataTable's date filter (筛选 -> 添加条件 -> 最后活跃 等于 2026-12-11)
    await user.click(screen.getByRole('button', { name: /^筛选$/ }))
    await user.click(screen.getByRole('button', { name: '添加条件' }))
    const fieldSelect = screen.getByLabelText('筛选字段')
    await user.click(fieldSelect)
    await user.click(screen.getByRole('option', { name: '最后活跃' }))
    const dateInput = screen.getByLabelText('筛选值')
    fireEvent.change(dateInput, { target: { value: '2026-12-11' } })

    // 2026-12-10T16:30:00Z is 2026-12-11 00:30 in Asia/Shanghai -> MUST match 2026-12-11!
    await waitFor(() => {
      expect(screen.getByText('@earlybird')).toBeInTheDocument()
      expect(screen.getByText('@admin')).toBeInTheDocument()
      expect(screen.queryByText('@newbie')).not.toBeInTheDocument()
    })
  })

  it('silently refreshes MemberDirectory every 30s without closing or resetting an open member drawer', async () => {
    vi.useFakeTimers()
    let accountsFetchCount = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/passauth/accounts') && !url.includes('module-access-status') && !url.includes('trusted-devices')) {
        accountsFetchCount += 1
        return jsonResponse({
          accounts: sampleAccounts.map((acc) =>
            acc.id === 'acc-early' && accountsFetchCount >= 2 ? { ...acc, isOnline: true } : acc,
          ),
        })
      }
      if (url.includes('/api/passauth/role-templates')) return jsonResponse({ templates: [sampleTemplate] })
      return jsonResponse({ ok: true })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(
      <MemberDirectory
        currentAccount={sampleAccounts[0]!}
        initialAccountId="acc-early"
        initialDrawerTab="profile"
        onCurrentAccountChange={() => {}}
      />,
    )

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(accountsFetchCount).toBe(1)

    // User edits display name inside the open drawer
    const dialog = screen.getByRole('dialog')
    const displayNameInput = within(dialog).getByLabelText('显示名') as HTMLInputElement
    fireEvent.change(displayNameInput, { target: { value: '正在编辑中的姓名' } })
    expect(displayNameInput.value).toBe('正在编辑中的姓名')

    // Advance 30s -> triggers silent background refresh
    await act(async () => {
      vi.advanceTimersByTime(30_000)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(accountsFetchCount).toBe(2)
    // Drawer stays open and preserves unsaved draft without flashing loading
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect((within(screen.getByRole('dialog')).getByLabelText('显示名') as HTMLInputElement).value).toBe('正在编辑中的姓名')
  })

  it('renders 待改密 warning badge in RoleTemplatesView reconcile table and online dot + 待改密 in OrgReportingView', async () => {
    const user = userEvent.setup()
    const orgAccounts: OrgTreeAccount[] = sampleAccounts.map((acc) => ({
      ...acc,
      managerAccountId: acc.managerAccountId ?? null,
      roleTemplateId: acc.roleTemplateId ?? null,
      directSubordinateCount: acc.id === 'acc-admin' ? 1 : 0,
      totalSubordinateCount: acc.id === 'acc-admin' ? 1 : 0,
    }))
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/passauth/role-templates')) return jsonResponse({ templates: [sampleTemplate] })
      if (url.includes('/api/passauth/accounts')) return jsonResponse({ accounts: sampleAccounts })
      if (url.includes('/api/passauth/permission-catalogs')) return jsonResponse({ catalogs: [] })
      if (url.includes('/api/passauth/org-tree')) return jsonResponse({ accounts: orgAccounts, templates: [sampleTemplate] })
      return jsonResponse({ ok: true })
    })
    vi.stubGlobal('fetch', fetchMock)

    const { unmount } = render(<RoleTemplatesView onOpenMemberDrawer={() => {}} />)
    expect(await screen.findByText('业务销售')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /绑定成员对账/ }))

    const reconcileTable = await screen.findByRole('table', { name: '绑定成员对账' })
    expect(within(reconcileTable).getAllByText('待改密').length).toBe(2)
    expect(within(reconcileTable).queryByText('启用')).not.toBeInTheDocument()
    unmount()

    render(<OrgReportingView onOpenMemberDrawer={() => {}} />)
    expect(await screen.findByText('待入职新同事')).toBeInTheDocument()
    // Standalone pool and tree nodes both display online green dot and 待改密 badge
    expect(screen.getAllByLabelText('当前在线').length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText('待改密').length).toBeGreaterThanOrEqual(2)
  })

  it('displays 免密续期 badge, filter, and manual refresh button in AuditDiagnosticsView', async () => {
    const user = userEvent.setup()
    const initialRecords: LoginRecord[] = [
      {
        id: 'log-1',
        accountId: 'acc-admin',
        username: 'admin',
        displayName: '系统主管',
        action: 'trusted_session_resume',
        loggedInAt: '2026-12-11T01:00:00.000Z',
        userAgent: '',
        deviceName: 'Mac · Chrome',
      },
      {
        id: 'log-2',
        accountId: 'acc-early',
        username: 'earlybird',
        displayName: '凌晨同事',
        action: 'login_success',
        loggedInAt: '2026-12-10T16:30:00.000Z',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0) Edg/126.0',
      },
    ]
    let requestCount = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/passauth/login-records')) {
        requestCount += 1
        return jsonResponse({ records: initialRecords, total: initialRecords.length })
      }
      return jsonResponse({ connections: [] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<AuditDiagnosticsView />)
    expect(await screen.findByText('免密续期')).toBeInTheDocument()
    expect(screen.getByText('密码登录')).toBeInTheDocument()
    expect(screen.getByText('Mac · Chrome')).toBeInTheDocument()

    // Click explicit 刷新 button
    await user.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(requestCount).toBeGreaterThanOrEqual(2))
  })
})
