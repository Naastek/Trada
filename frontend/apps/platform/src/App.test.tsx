// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getAppReleaseVersion, formatAppReleaseVersionLabel, formatTradaReleaseVersionLabel, TRADA_RELEASE_VERSION } from '@trada/shared/releaseVersions'
import { MODULE_KEYS } from '@trada/shared/moduleAccess'
import { TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { groupAppSwitchOptions, TRADA_APP_SWITCH_OPTIONS } from '@trada/ui/appSwitch'
import { App } from './App'
import { PASSAUTH_TOAST_EVENT } from './components/toastEvents'
import { safeNextPath } from './routes/loginNextPath'
import { render, openPermissionManagement, getAccountRow, getAccountSettingsButton, softwarePicker } from './App.testHelpers'
import { appStyles, loginSource } from '../tests/fixtures/App.testSources'
import { createPassAuthFixture } from './App.testFixture'

const { adminAccount, operatorAccount, jsonResponse, mockFetchForAdmin } = createPassAuthFixture()

describe('PassAuth UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    const localStorageStore = new Map<string, string>()
    const localStorageMock: Storage = {
      get length() {
        return localStorageStore.size
      },
      clear: vi.fn(() => localStorageStore.clear()),
      getItem: vi.fn((key: string) => localStorageStore.get(key) ?? null),
      key: vi.fn((index: number) => Array.from(localStorageStore.keys())[index] ?? null),
      removeItem: vi.fn((key: string) => {
        localStorageStore.delete(key)
      }),
      setItem: vi.fn((key: string, value: string) => {
        localStorageStore.set(key, value)
      }),
    }
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: localStorageMock,
    })
    window.history.replaceState(null, '', '/')
  })

  it.each(['admin', ' ADMIN ', '管理员', '平台管理员', 'platform_admin', '  '])('suppresses redundant platform sidebar remark %j without hiding account data', async (remark) => {
    const fetchMock = mockFetchForAdmin()
    const original = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === '/api/auth/me') return jsonResponse({ account: { ...adminAccount, platformRoleLabel: remark } })
      return original(input, init)
    })
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: /我的账号/i })
    const footer = container.querySelector('.sidebar-footer')
    expect(footer).toHaveTextContent('admin 管理员')
    expect(footer).not.toHaveTextContent('备注：')
    if (remark.trim()) expect(screen.getByText('显示备注')).toBeInTheDocument()
  })

  it('shows real identity once and shared read-only App access controls', async () => {
    const fetchMock = mockFetchForAdmin()
    const original = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === '/api/auth/me') return jsonResponse({ account: { ...adminAccount, platformRoleLabel: '运营负责人' } })
      return original(input, init)
    })
    const user = userEvent.setup()
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: /我的账号/i })

    const footer = container.querySelector('.sidebar-footer')!
    expect(footer).toHaveTextContent('admin 管理员 备注：运营负责人')
    await user.click(screen.getByRole('button', { name: '用户菜单' }))
    expect(within(screen.getByRole('menu', { name: '用户菜单' })).queryByText('运营负责人')).not.toBeInTheDocument()
    const folio = screen.getByRole('checkbox', { name: 'Folio 已开通' })
    expect(folio).toHaveAttribute('data-trada-checkbox', 'true')
    expect(folio).toHaveAttribute('aria-readonly', 'true')
    expect(folio).toBeChecked()
    expect(folio).not.toBeDisabled()
  })

  it('keeps summaries in account management without duplicating the personal account page', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    expect(screen.queryByRole('group', { name: '账号摘要' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /用户与权限/i }))
    const summary = await screen.findByRole('group', { name: '账号与访问摘要' })
    expect(summary).toBeInTheDocument()
    await waitFor(() => expect(within(summary).getByText(`${MODULE_KEYS.length + 2} 项`)).toBeInTheDocument())
    expect(within(summary).queryByText(`${MODULE_KEYS.length + 1} 项`)).not.toBeInTheDocument()
  })

  it('receives the App-owned toast event through the real workspace listener', async () => {
    mockFetchForAdmin()
    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    expect(document.querySelector('.trada-toast-viewport')).toHaveAttribute('aria-live', 'polite')

    act(() => {
      window.dispatchEvent(new CustomEvent(PASSAUTH_TOAST_EVENT, {
        detail: { message: 'PassAuth 真实事件通知', tone: 'success' },
      }))
    })

    expect(screen.getByText('PassAuth 真实事件通知')).toHaveClass('trada-toast--success')
  })

  it('uses a compact six-column account list and keeps grants in account details', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)

    const table = screen.getByRole('table', { name: /^账号$/i })
    const columns = table.querySelectorAll('colgroup col')
    const operatorRow = getAccountRow('operator')

    expect(table).toHaveClass('trada-data-table')
    expect(columns).toHaveLength(6)
    expect(columns[0]).toHaveClass('trada-data-table__column--identity')
    expect(columns[2]).toHaveClass('trada-data-table__column--status')
    expect(columns[4]).toHaveClass('trada-data-table__column--date')
    expect(columns[5]).toHaveClass('trada-data-table__column--wide-actions')
    expect(table).toHaveStyle({ '--trada-data-table-auto-min-width': '60rem' })
    expect(table).toHaveAttribute('data-sticky-first-col', 'true')
    expect(within(operatorRow).queryByRole('checkbox')).not.toBeInTheDocument()
    const resetPasswordAction = within(operatorRow).getByRole('button', { name: /重置 operator 密码/i })
    expect(resetPasswordAction).toHaveClass('text-action--danger')
    expect(resetPasswordAction.closest('.table-actions')).not.toBeNull()
    expect(within(operatorRow).getByRole('button', { name: /配置角色与权限.*operator/i })).toBeInTheDocument()
    expect(within(table).getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['显示名', '用户名', '状态', '账号类型', '更新时间', '操作'])
    await user.click(within(operatorRow).getByRole('button', { name: /配置角色与权限.*operator/i }))
    const detail = await screen.findByRole('dialog', { name: /账号设置.*operator/i })
    await user.click(within(detail).getByRole('tab', { name: 'App 开通' }))
    expect(within(detail).getAllByRole('checkbox').length).toBeGreaterThanOrEqual(MODULE_KEYS.length)
    expect(within(detail).getByRole('checkbox', { name: /Folio/ })).not.toBeChecked()
    expect(within(detail).getByRole('checkbox', { name: /Label/ })).not.toBeChecked()
    expect(appStyles).not.toContain('.table-action-button')
  })

  it('platform admin lands on their own account before opening permission management', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    expect(screen.getAllByText('管理员').length).toBeGreaterThan(0)
    expect(screen.getByText('显示名')).toBeInTheDocument()
    expect(screen.queryByText(/当前登录：admin/i)).not.toBeInTheDocument()
    const appSwitch = screen.getByRole('link', { name: '应用总览' })
    expect(appSwitch).toHaveAttribute('href', '/trada/passauth/?view=overview')
    expect(appSwitch).toHaveAttribute('aria-expanded', 'false')
    await user.hover(appSwitch)
    const switchMenu = await screen.findByRole('menu', { name: '应用总览' })
    expect(within(switchMenu).getByRole('menuitem', { name: /进入应用总览/i })).toHaveAttribute('href', '/trada/passauth/?view=overview')
    expect(within(switchMenu).getByRole('menuitem', { name: /FormDesk 制单/i })).toHaveAttribute('href', '/trada/formdesk/')
    expect(within(switchMenu).getByRole('menuitem', { name: /Stoka 计划/i })).toHaveAttribute('href', '/trada/stoka/')
    expect(within(switchMenu).getByRole('menuitem', { name: /PassAuth 账号中心/i })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByLabelText('Expenses 已开通')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /用户与权限/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /权限检查/i })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: /^账号$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /切换平台/i })).not.toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalledWith('/api/passauth/accounts', expect.anything())

    await user.click(screen.getByRole('button', { name: /用户与权限/i }))

    expect(await screen.findByRole('heading', { name: /用户与权限/i })).toBeInTheDocument()
    const table = screen.getByRole('table', { name: /^账号$/i })
    expect(table).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '账号类型' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '显示名' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '用户名' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '更新时间' })).toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '平台管理员' })).not.toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '操作' })).toBeInTheDocument()

    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows[0]).toHaveTextContent('admin')
    expect(rows[0]).toHaveTextContent('管理员')
    expect(rows[0]).toHaveTextContent('平台管理员')
    expect(rows.slice(1).every((row) => row.textContent?.includes('普通账号'))).toBe(true)

    const operatorRow = getAccountRow('operator')
    const disabledRow = getAccountRow('disabled-user')

    expect(within(operatorRow).queryByRole('checkbox')).not.toBeInTheDocument()
    expect(within(disabledRow).queryByRole('checkbox')).not.toBeInTheDocument()
    expect(within(table).queryByText(/已开通|未开通/)).not.toBeInTheDocument()

    const moduleAccessFilter = screen.getByRole('combobox', { name: '模块访问' })
    await user.click(moduleAccessFilter)
    await user.click(within(screen.getByRole('dialog', { name: '模块访问选择器' })).getByRole('option', { name: '已开通 Expenses' }))
    expect(getAccountRow('operator')).toBeInTheDocument()
    expect(screen.queryByText('disabled-user')).not.toBeInTheDocument()
    await user.click(moduleAccessFilter)
    await user.click(within(screen.getByRole('dialog', { name: '模块访问选择器' })).getByRole('option', { name: '全部模块' }))

    expect(operatorRow).not.toHaveAttribute('tabindex')
    expect(operatorRow).not.toHaveAttribute('aria-selected')
    await user.click(getAccountSettingsButton('operator'))
    const dialog = await screen.findByRole('dialog', { name: /账号设置.*运营账号.*operator/i })
    expect(within(dialog).getByLabelText(/^显示名$/i)).toHaveValue('运营账号')
    await user.click(within(dialog).getByRole('tab', { name: 'App 开通' }))
    expect(within(dialog).getByRole('checkbox', { name: /Expenses/ })).toBeChecked()
    expect(within(dialog).getByRole('checkbox', { name: /Stoka/ })).not.toBeChecked()

    await user.click(screen.getByRole('button', { name: /我的账号/i }))
    expect(screen.getByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: /^账号$/i })).not.toBeInTheDocument()
  })

  it('keeps the current page selected when the app reloads', async () => {
    window.history.replaceState(null, '', '/trada/account-center?view=permissions&filter=active#accounts')
    mockFetchForAdmin()

    render(<App />)

    expect(await screen.findByRole('button', { name: /用户与权限/i })).toHaveClass('nav-item--active')
    expect(await screen.findByRole('heading', { name: /用户与权限/i })).toBeInTheDocument()
    expect(window.location.search).toBe('?view=permissions&filter=active')
    expect(window.location.hash).toBe('#accounts')
  })

  it('falls back from an inaccessible refreshed page without losing other URL state', async () => {
    window.history.replaceState(null, '', '/trada/account-center?view=permissions&filter=mine#account')
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ account: operatorAccount })))

    render(<App />)

    await waitFor(() => expect(screen.getByRole('button', { name: /我的账号/i })).toHaveClass('nav-item--active'))
    expect(window.location.search).toBe('?view=account&filter=mine')
    expect(window.location.hash).toBe('#account')
  })

  it('renders compact sr-only Page headers for the three PassAuth sidebar views', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    const { container } = render(<App />)

    const accountHeader = await waitFor(() => {
      const header = container.querySelector('.account-dashboard > .workspace-header')
      expect(header).toBeInTheDocument()
      return header as HTMLElement
    })
    expect(accountHeader).toHaveClass('workspace-header--actionbar')
    expect(within(accountHeader).getByRole('heading', { name: '我的账号' })).toHaveClass('sr-only')
    expect(screen.queryByText('查看账号状态、模块访问和安全设置。')).not.toBeInTheDocument()
    expect(within(accountHeader).getByRole('button', { name: /管理所有账号/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /用户与权限/i }))
    const managerHeader = await waitFor(() => {
      const header = container.querySelector('.manager-screen > .workspace-header')
      expect(header).toBeInTheDocument()
      return header as HTMLElement
    })
    expect(managerHeader).toHaveClass('workspace-header--actionbar')
    expect(within(managerHeader).getByRole('heading', { name: '用户与权限' })).toHaveClass('sr-only')
    expect(screen.queryByText(/管理账号状态、模块访问和业务权限入口。/i)).not.toBeInTheDocument()
    expect(within(managerHeader).getByRole('button', { name: /新增账号/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /权限检查/i }))
    expect(await screen.findByRole('heading', { name: '权限检查' })).toHaveClass('sr-only')
    expect(container.querySelector('.permission-debug-screen > .workspace-header')).not.toBeInTheDocument()
    expect(screen.queryByText(/查看目标账号的模块入口和业务权限结果。/i)).not.toBeInTheDocument()
    expect(screen.queryByText('临时模拟')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /身份打开/ })).not.toBeInTheDocument()
  })

  it('keeps module-access background rules behind the panel help control', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    const helpText = '显示共享 App 开通开关。实际能否进入还取决于账号状态、密码修改要求和模块资料状态。'
    expect(screen.queryByText(helpText)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '平台开通状态说明' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent(helpText)
  })

  it('keeps diagnostics below the account table so filters and table stay the first workflow', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    await user.click(screen.getByRole('button', { name: /打开诊断/i }))

    const table = screen.getByRole('table', { name: /^账号$/i })
    const systemDiagnostics = await screen.findByRole('region', { name: /系统连接/i })
    const loginDiagnostics = await screen.findByRole('region', { name: /登录记录/i })

    expect(table.compareDocumentPosition(systemDiagnostics) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(systemDiagnostics.compareDocumentPosition(loginDiagnostics) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('locks the cached PassAuth workspace after 1 hour idle and blocks page actions', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })

    try {
      const fetchMock = mockFetchForAdmin()
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })

      render(<App />)

      expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
      expect(screen.queryByRole('dialog', { name: '登录已过期' })).not.toBeInTheDocument()

      await act(async () => undefined)
      act(() => {
        vi.advanceTimersByTime(60 * 60 * 1000 + 1)
      })

      const dialog = await screen.findByRole('dialog', { name: '登录已过期' })
      expect(dialog).toHaveTextContent('登录已失效，请重新登录后继续使用。')
      const reloginLink = within(dialog).getByRole('link', { name: '重新登录' })
      expect(reloginLink).toHaveAttribute(
        'href',
        '/trada/login?next=/trada/passauth/',
      )
      expect(document.activeElement).toBe(reloginLink)

      await user.tab()
      expect(dialog).toContainElement(document.activeElement as HTMLElement)

      await user.keyboard('{Escape}')
      expect(screen.getByRole('dialog', { name: '登录已过期' })).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: /用户与权限/i }))

      expect(screen.getByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
      expect(screen.queryByRole('heading', { name: /用户与权限/i })).not.toBeInTheDocument()
      expect(fetchMock).not.toHaveBeenCalledWith('/api/passauth/accounts', expect.anything())
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the login panel centered without reserving a top offset', () => {
    expect(appStyles).toContain('place-items: center;')
    expect(appStyles).toContain('min-height: 100dvh;')
    expect(appStyles).not.toContain('place-items: start center;')
    expect(appStyles).not.toContain('padding-top: 72px;')
  })

  it('keeps a stable login error row before and after validation errors', async () => {
    window.history.replaceState(null, '', TRADA_LOGIN_PATH)
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/trada/passauth/api/auth/me') {
        return jsonResponse({ account: null })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    const loginPanel = document.querySelector('.login-panel')
    const stableErrorRow = loginPanel?.querySelector('.login-error-message')

    expect(stableErrorRow).toBeInTheDocument()
    expect(stableErrorRow).toHaveClass('login-error-message--empty')

    await user.click(screen.getByRole('button', { name: /^登录$/i }))

    expect(stableErrorRow).toHaveTextContent('请输入用户名和密码')
    expect(stableErrorRow).not.toHaveClass('login-error-message--empty')
  })

  it('shows the software picker only after credentials are verified, and disables unavailable Apps', async () => {
    window.history.replaceState(null, '', '/trada/login?next=/trada/stoka/?view=inventory')
    let authenticated = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/trada/passauth/api/auth/me') {
        return jsonResponse({ account: authenticated ? operatorAccount : null })
      }

      if (String(input) === '/trada/passauth/api/auth/login' && init?.method === 'POST') {
        authenticated = true
        return jsonResponse({ account: operatorAccount })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: /软件选择/i })).not.toBeInTheDocument()
    await user.type(screen.getByLabelText(/^用户名$/i), 'operator')
    await user.type(screen.getByLabelText(/^密码$/i), 'operator-password')
    const trustDevice = screen.getByRole('checkbox', { name: '信任此设备' })
    expect(trustDevice).not.toBeChecked()
    await user.click(trustDevice)
    await user.click(screen.getByRole('button', { name: /^登录$/i }))

    expect(await screen.findByRole('heading', { name: /选择要打开的软件/i })).toBeInTheDocument()
    expect(screen.getByText('当前账号：运营账号（operator）')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/trada/passauth/api/auth/login', expect.objectContaining({
      body: JSON.stringify({ username: 'operator', password: 'operator-password', trustDevice: true }),
    }))
    const destinationGroup = softwarePicker()
    const stokaOption = within(destinationGroup).getByRole('radio', { name: /Stoka.*未开通/i })

    expect(stokaOption).toBeDisabled()
    expect(stokaOption).toHaveAttribute('data-radio-value', '/trada/stoka/?view=inventory')
    expect(within(destinationGroup).getAllByRole('radio')).toHaveLength(TRADA_APP_SWITCH_OPTIONS.length)
    expect(within(destinationGroup).getByRole('radio', { name: /制单.*FormDesk/i })).toBeChecked()
    expect(within(destinationGroup).getByRole('radio', { name: /Seal.*未开通/i })).toBeDisabled()
    expect(within(destinationGroup).getByRole('radio', { name: /费用报销.*Expenses/i })).toBeEnabled()
    expect(within(destinationGroup).getByRole('radio', { name: /Richer.*未开通/i })).toBeDisabled()
    expect(within(destinationGroup).getByRole('radio', { name: /Calculator.*未开通/i })).toBeDisabled()
    expect(within(destinationGroup).getByRole('radio', { name: /Folio.*未开通/i })).toBeDisabled()
    expect(within(destinationGroup).getByRole('radio', { name: /Buttercheck.*未开通/i })).toBeDisabled()
    expect(within(destinationGroup).getByRole('radio', { name: /Label.*未开通/i })).toBeDisabled()
    expect(within(destinationGroup).getByRole('radio', { name: /Pacta.*未开通/i })).toBeDisabled()
    expect(within(destinationGroup).getByRole('radio', { name: /账号中心.*PassAuth/i })).toBeEnabled()

    const categorySections = within(destinationGroup).getAllByRole('group')
    expect(categorySections.map((section) => section.getAttribute('aria-labelledby'))).toHaveLength(4)
    expect(categorySections.map((section) => section.textContent)).toEqual([
      expect.stringMatching(/^效率工具/),
      expect.stringMatching(/^流程办理/),
      expect.stringMatching(/^业务管理/),
      expect.stringMatching(/^基础服务/),
    ])
    expect(within(categorySections[0]).getAllByRole('radio').map((radio) => radio.getAttribute('data-radio-value'))).toEqual([
      '/trada/formdesk/',
      '/trada/calculator/',
      '/trada/buttercheck/',
      '/trada/label/',
    ])

    const formDeskRadio = within(destinationGroup).getByRole('radio', { name: /制单.*FormDesk/i })
    const expensesRadio = within(destinationGroup).getByRole('radio', { name: /费用报销.*Expenses/i })
    formDeskRadio.focus()
    await user.keyboard('{ArrowDown}')

    expect(expensesRadio).toHaveFocus()
    expect(expensesRadio).toBeChecked()
    expect(within(destinationGroup).getAllByRole('radio').filter((radio) => radio.tabIndex === 0)).toEqual([expensesRadio])
  })

  it('groups an authorized App subset in presentation order and omits empty categories', () => {
    const authorizedSubset = TRADA_APP_SWITCH_OPTIONS.filter(({ key }) => (
      key === 'formdesk' || key === 'expenses' || key === 'passauth'
    ))
    const groups = groupAppSwitchOptions(authorizedSubset)

    expect(groups.map((group) => group.key)).toEqual(['tools', 'workflows', 'foundation'])
    expect(groups.flatMap((group) => group.options.map((option) => option.key))).toEqual([
      'formdesk',
      'expenses',
      'passauth',
    ])
  })

  it('lets platform administrators choose every App regardless of individual grant rows', async () => {
    window.history.replaceState(null, '', TRADA_LOGIN_PATH)
    let authenticated = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/trada/passauth/api/auth/me') {
        return jsonResponse({ account: authenticated ? adminAccount : null })
      }

      if (String(input) === '/trada/passauth/api/auth/login' && init?.method === 'POST') {
        authenticated = true
        return jsonResponse({ account: adminAccount })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: /^登录$/i })
    await user.type(screen.getByLabelText(/^用户名$/i), 'admin')
    await user.type(screen.getByLabelText(/^密码$/i), 'admin-password')
    await user.click(screen.getByRole('button', { name: /^登录$/i }))

    const destinationGroup = await screen.findByRole('radiogroup', { name: /软件选择/i })

    expect(within(destinationGroup).getByRole('radio', { name: /制单.*FormDesk/i })).toBeChecked()
    expect(within(destinationGroup).getAllByRole('radio')).toHaveLength(TRADA_APP_SWITCH_OPTIONS.length)
    expect(within(destinationGroup).getAllByRole('radio').filter((radio) => radio.hasAttribute('disabled'))).toHaveLength(0)
  })

  it('opens a reloadable software picker after credential verification from a non-login route', async () => {
    window.history.replaceState(null, '', '/trada/passauth/?view=account#security')
    let authenticated = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/trada/passauth/api/auth/me') return jsonResponse({ account: authenticated ? operatorAccount : null })
      if (url === '/trada/passauth/api/auth/login' && init?.method === 'POST') {
        authenticated = true
        return jsonResponse({ account: operatorAccount })
      }

      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    const mounted = render(<App />)
    await screen.findByRole('heading', { name: /^登录$/i })
    await user.type(screen.getByLabelText(/^用户名$/i), 'operator')
    await user.type(screen.getByLabelText(/^密码$/i), 'operator-password')
    await user.click(screen.getByRole('button', { name: /^登录$/i }))

    const destinationGroup = await screen.findByRole('radiogroup', { name: /软件选择/i })
    expect(screen.queryByRole('heading', { name: /我的账号/i })).not.toBeInTheDocument()
    expect(window.location.pathname).toBe(TRADA_LOGIN_PATH)
    expect(window.location.hash).toBe('#security')
    expect(new URLSearchParams(window.location.search).get('view')).toBe('account')
    expect(safeNextPath(new URLSearchParams(window.location.search).get('next'))).toBe('/trada/passauth/?view=account#security')
    expect(within(destinationGroup).getByRole('radio', { name: /账号中心.*PassAuth/i })).toBeChecked()

    mounted.unmount()
    render(<App />)

    const restoredDestinationGroup = await screen.findByRole('radiogroup', { name: /软件选择/i })
    expect(within(restoredDestinationGroup).getByRole('radio', { name: /账号中心.*PassAuth/i })).toBeChecked()
  })

  it('keeps PassAuth available to a zero-grant account and lets it switch accounts safely', async () => {
    window.history.replaceState(null, '', TRADA_LOGIN_PATH)
    const zeroGrantAccount = {
      ...operatorAccount,
      grants: operatorAccount.grants.map((grant) => ({ ...grant, enabled: false })),
    }
    let authenticated = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url === '/trada/passauth/api/auth/me') return jsonResponse({ account: authenticated ? zeroGrantAccount : null })
      if (url === '/trada/passauth/api/auth/login' && init?.method === 'POST') {
        authenticated = true
        return jsonResponse({ account: zeroGrantAccount })
      }
      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        authenticated = false
        return jsonResponse({ ok: true })
      }

      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: /^登录$/i })
    await user.type(screen.getByLabelText(/^用户名$/i), 'operator')
    await user.type(screen.getByLabelText(/^密码$/i), 'operator-password')
    await user.click(screen.getByRole('button', { name: /^登录$/i }))

    const destinationGroup = await screen.findByRole('radiogroup', { name: /软件选择/i })
    expect(within(destinationGroup).getAllByRole('radio').filter((radio) => radio.hasAttribute('disabled'))).toHaveLength(TRADA_APP_SWITCH_OPTIONS.length - 1)
    expect(within(destinationGroup).getByRole('radio', { name: /账号中心.*PassAuth/i })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: /切换账号/i }))

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/trada/passauth/api/auth/logout', expect.objectContaining({ method: 'POST' }))
  })

  it('rechecks the session and grant before opening a selected App', async () => {
    window.history.replaceState(null, '', TRADA_LOGIN_PATH)
    let authenticated = false
    let formDeskEnabled = true
    let deferLaunchVerification = false
    let resolveLaunchVerification: (response: Response) => void = () => {
      throw new Error('软件启动校验尚未开始')
    }
    const launchVerification = new Promise<Response>((resolve) => {
      resolveLaunchVerification = resolve
    })
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const account = {
        ...operatorAccount,
        grants: operatorAccount.grants.map((grant) => (
          grant.moduleKey === 'formdesk' ? { ...grant, enabled: formDeskEnabled } : grant
        )),
      }

      if (url === '/trada/passauth/api/auth/me') {
        if (authenticated && deferLaunchVerification) {
          return launchVerification
        }
        return jsonResponse({ account: authenticated ? account : null })
      }
      if (url === '/trada/passauth/api/auth/login' && init?.method === 'POST') {
        authenticated = true
        return jsonResponse({ account })
      }

      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: /^登录$/i })
    await user.type(screen.getByLabelText(/^用户名$/i), 'operator')
    await user.type(screen.getByLabelText(/^密码$/i), 'operator-password')
    await user.click(screen.getByRole('button', { name: /^登录$/i }))
    const destinationGroup = await screen.findByRole('radiogroup', { name: /软件选择/i })
    const formDeskRadio = within(destinationGroup).getByRole('radio', { name: /制单.*FormDesk/i })
    formDeskRadio.focus()
    expect(formDeskRadio).toHaveFocus()

    formDeskEnabled = false
    deferLaunchVerification = true
    await user.click(screen.getByRole('button', { name: /打开软件/i }))
    expect(screen.getByRole('button', { name: /^正在确认$/i })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: /^正在确认$/i })).toHaveAttribute('aria-busy', 'true')
    expect(formDeskRadio).toBeDisabled()
    expect(formDeskRadio).toHaveAttribute('aria-disabled', 'true')
    expect(formDeskRadio).toHaveAttribute('tabindex', '-1')
    expect(formDeskRadio).not.toHaveFocus()

    deferLaunchVerification = false
    resolveLaunchVerification(jsonResponse({ account: {
      ...operatorAccount,
      grants: operatorAccount.grants.map((grant) => (
        grant.moduleKey === 'formdesk' ? { ...grant, enabled: false } : grant
      )),
    } }))

    expect(await screen.findByText('该软件尚未开通，请选择已开通的软件')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /FormDesk.*未开通/i })).toBeDisabled()
  })

  it('requires a fresh choice when the verified session changes to another account', async () => {
    window.history.replaceState(null, '', TRADA_LOGIN_PATH)
    let authenticated = false
    let currentAccount = operatorAccount
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/trada/passauth/api/auth/me') return jsonResponse({ account: authenticated ? currentAccount : null })
      if (url === '/trada/passauth/api/auth/login' && init?.method === 'POST') {
        authenticated = true
        return jsonResponse({ account: operatorAccount })
      }

      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: /^登录$/i })
    await user.type(screen.getByLabelText(/^用户名$/i), 'operator')
    await user.type(screen.getByLabelText(/^密码$/i), 'operator-password')
    await user.click(screen.getByRole('button', { name: /^登录$/i }))
    await screen.findByRole('radiogroup', { name: /软件选择/i })

    currentAccount = adminAccount
    await user.click(screen.getByRole('button', { name: /打开软件/i }))

    expect(await screen.findByText('登录身份已变更，请重新选择软件')).toBeInTheDocument()
    expect(screen.getByText('当前账号：管理员（admin）')).toBeInTheDocument()
  })

  it('shows the Trada platform version with the credential form', async () => {
    window.history.replaceState(null, '', TRADA_LOGIN_PATH)
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/trada/passauth/api/auth/me') {
        return jsonResponse({ account: null })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    }))

    render(<App />)

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    const version = screen.getByLabelText(`Trada 版本 ${formatAppReleaseVersionLabel(TRADA_RELEASE_VERSION)}`)

    expect(version).toHaveTextContent(formatTradaReleaseVersionLabel())
    expect(screen.queryByRole('radiogroup', { name: /软件选择/i })).not.toBeInTheDocument()
    expect(screen.queryByLabelText(`版本 ${formatAppReleaseVersionLabel(getAppReleaseVersion('passauth'))}`)).not.toBeInTheDocument()
    expect(loginSource).toContain('TRADA_RELEASE_VERSION')
    expect(loginSource).toContain('formatTradaReleaseVersionLabel')
    expect(loginSource).not.toContain('getAppReleaseVersion')
  })
})
