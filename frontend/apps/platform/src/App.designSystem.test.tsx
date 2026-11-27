// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getAppReleaseVersion, formatAppReleaseVersionLabel, formatTradaReleaseVersionLabel } from '@trada/shared/releaseVersions'
import { App } from './App'
import { ChangeOwnPasswordPanel } from './components/ChangeOwnPasswordPanel'
import { render, openPermissionManagement, openAccountDetail } from './App.testHelpers'
import { appStyles, sharedShellStyles, sharedComponentStyles, sharedFloatingStyles, appSource, loginSource, changeOwnPasswordPanelSource, idManagerSource, businessPermissionSource, accountTableSource, permissionDebugSource, cssBlock, cssDeclaration, relativeLuminance, contrastRatio } from '../tests/fixtures/App.testSources'
import { createPassAuthFixture } from './App.testFixture'

const { mockFetchForAdmin } = createPassAuthFixture()
const accountDetailSource = readFileSync(resolve(__dirname, 'routes/AccountDetail.tsx'), 'utf8')
const sharedTokensStyles = readFileSync(resolve(__dirname, '../../../../trada/design-system/src/styles/tokens.css'), 'utf8')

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

  it('self-admin destructive controls are not offered in the UI', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'admin')

    expect(within(dialog).getByText(/当前登录管理员不能在这里修改自己的账号状态/i)).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /^重置密码$/i })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /^停用账号$/i })).not.toBeInTheDocument()
  })

  it('PassAuth business permission UI does not expose FormDesk profile fields or raw Stoka permission JSON', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'business')
    await user.click(within(dialog).getByRole('button', { name: /展开 FormDesk 详细权限/i }))
    await within(dialog).findByText(/授权客户范围/i)

    expect(screen.queryByLabelText(/phone/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/signature/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/raw permissions/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/role-only/i)).not.toBeInTheDocument()
  })

  it('uses the unified sidebar width tokens for PassAuth via shared AppShell', async () => {
    expect(sharedTokensStyles).toContain('--sidebar-width: 184px;')
    expect(sharedTokensStyles).toContain('--sidebar-collapsed-width: 72px;')
    expect(sharedShellStyles).toContain('grid-template-columns: var(--sidebar-width) minmax(0, 1fr);')
    expect(appStyles).not.toContain('.passauth-layout')
  })

  it('imports shared Trada UI stylesheet layers before PassAuth overrides', () => {
    expect(appStyles).toContain("@import '@trada/ui/styles.css';")
  })

  it('uses shared checkbox and semantic brand tokens for module status', () => {
    expect(appSource).toContain("from '@trada/ui/checkbox'")
    expect(appSource).toContain('<Checkbox')
    expect(appSource).not.toMatch(/[✓✔✗]/)
    expect(appStyles).not.toContain('--accent')
    expect(appStyles).not.toContain('.module-check')
  })

  it('uses manifest brand names in business-permission product positions', () => {
    expect(businessPermissionSource).toContain("getTradaApp('folio').label")
    expect(businessPermissionSource).toContain("getTradaApp('richer').label")
    expect(businessPermissionSource).toContain("getTradaApp('buttercheck').label")
    expect(businessPermissionSource).not.toContain('moduleLabel="资料中心"')
    expect(businessPermissionSource).not.toContain('moduleLabel="为了黄油！"')
  })

  it('supports the unified desktop sidebar collapse control for PassAuth', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '我的账号' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '收起导航' })).toBeInTheDocument()
    expect(container.querySelector('.app-shell--sidebar-collapsed')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '收起导航' }))

    expect(container.querySelector('.app-shell--sidebar-collapsed')).toBeInTheDocument()
    const overviewTrigger = screen.getByRole('button', { name: '所有应用' })
    expect(overviewTrigger).toHaveAttribute('title', '所有应用')
    expect(screen.getByRole('button', { name: '展开导航' })).toBeInTheDocument()
    await user.hover(overviewTrigger)
    expect(await screen.findByRole('menuitem', { name: /Stoka/ })).toBeInTheDocument()
  })

  it('uses the fixed turquoise-green theme without account theme controls', async () => {
    mockFetchForAdmin()

    render(<App />)

    expect(await screen.findByRole('heading', { name: '我的账号' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '主题' })).not.toBeInTheDocument()
    expect(screen.queryByText('主题会按当前账号保存。')).not.toBeInTheDocument()
    expect(appSource).not.toContain('ThemeChoiceGroup')
    expect(appStyles).not.toContain('data-theme')
  })

  it('renders PassAuth desktop shell chrome through shared AppShell', () => {
    expect(appSource).toContain('AppShell')
    expect(appSource).toContain("from '@trada/ui/shell'")
    expect(appSource).not.toContain('PanelLeftClose')
    expect(appSource).not.toContain('PanelLeftOpen')
    expect(appSource).not.toContain('<details aria-hidden={collapsed ?')
  })

  it('does not offer unsupported Seal roles in account business permissions', () => {
    expect(idManagerSource).not.toContain("value: 'archivist'")
    expect(idManagerSource).not.toContain('归档员')
    expect(idManagerSource).not.toContain("value: 'viewer'")
    expect(idManagerSource).not.toContain('查阅员')
  })

  it('renders PassAuth top-level action controls through shared control components', () => {
    const checkedSources = [appSource, loginSource, changeOwnPasswordPanelSource]

    expect(appSource).toContain("from '@trada/ui/controls'")
    expect(loginSource).toContain("from '@trada/ui/controls'")
    expect(changeOwnPasswordPanelSource).toContain("from '@trada/ui/controls'")

    for (const source of checkedSources) {
      expect(source).not.toMatch(/className="(?:primary|secondary|icon)-button/)
    }
  })

  it('includes username context in PassAuth password-change forms for browser password managers', () => {
    expect(appSource.match(/username=\{account\.username\}/g)).toHaveLength(2)

    const { container } = render(<ChangeOwnPasswordPanel username="juny" />)
    expect(container.querySelector('input[autocomplete="username"][name="username"][readonly]')).toHaveValue('juny')
    expect(screen.getByLabelText('当前密码')).toHaveAttribute('id', 'own-current-password')
    expect(screen.getByLabelText('当前密码')).toHaveAttribute('name', 'currentPassword')
    expect(screen.getByLabelText('新密码')).toHaveAttribute('id', 'own-new-password')
    expect(screen.getByLabelText('新密码')).toHaveAttribute('name', 'newPassword')
    expect(screen.getByRole('button', { name: '修改密码' })).toHaveClass('secondary-button')
  })

  it('does not hand-code shared button classes in Platform page components', () => {
    const platformControlSources = [
      ['App.tsx', appSource],
      ['routes/Login.tsx', loginSource],
      ['components/ChangeOwnPasswordPanel.tsx', changeOwnPasswordPanelSource],
      ['routes/IdManager.tsx', idManagerSource],
      ['routes/BusinessPermissionPanel.tsx', businessPermissionSource],
      ['components/AccountTable.tsx', accountTableSource],
      ['routes/PermissionDebug.tsx', permissionDebugSource],
    ]
    const violations = platformControlSources.flatMap(([file, source]) =>
      Array.from(source.matchAll(/className=["'](?:primary|secondary|danger|icon)-button/g)).map(
        (match) => `${file}: ${match[0]}`,
      ),
    )

    expect(violations).toEqual([])
  })

  it('renders real Platform loading, error, and empty states through shared state components', () => {
    const platformStateSources = [
      ['App.tsx', appSource],
      ['routes/IdManager.tsx', idManagerSource],
      ['routes/BusinessPermissionPanel.tsx', businessPermissionSource],
      ['routes/PermissionDebug.tsx', permissionDebugSource],
    ] as const

    for (const [file, source] of platformStateSources) {
      expect(source, file).toMatch(/from ['"]@trada\/ui\/states['"]/)
      expect(source, file).not.toMatch(/<p className="(?:loading-state|error-message|empty-state)"/)
    }

    expect(appSource).toContain('<LoadingState message="正在加载 PassAuth…" />')
    expect(appSource).toContain('<ErrorState title="PassAuth 暂不可用" message={error} />')
    expect(appSource).toContain('<FullscreenState loading>')
    expect(accountTableSource).toMatch(/from '@trada\/ui\/table'/)
    expect(accountTableSource).toContain('<TableEmptyState')
    expect(accountTableSource).toContain('colSpan={ACCOUNT_TABLE_COLUMNS.length}')
    expect(accountTableSource).not.toContain('<EmptyState')

    const roleLabelMatrixSource = idManagerSource.slice(idManagerSource.indexOf('function ModuleRoleLabelMatrix'))
    expect(roleLabelMatrixSource).toContain('<TableEmptyState')
    expect(roleLabelMatrixSource).toContain('colSpan={1 + ROLE_LABEL_PROJECTS.length}')
    expect(roleLabelMatrixSource).not.toContain('<EmptyState title={null} message="暂无账号可编辑。" />')
  })

  it('uses theme surface tokens for the desktop software switch menu', async () => {
    expect(sharedShellStyles).toContain('.sidebar-app-switch__menu')
    expect(sharedShellStyles).toContain('background: var(--color-surface);')
    expect(sharedShellStyles).toContain('color: var(--color-text);')
    expect(sharedShellStyles).toContain('border: 1px solid var(--color-border-medium);')
    expect(sharedShellStyles).toContain('background: color-mix(in srgb, var(--color-brand) 12%, var(--color-surface));')
    expect(appStyles).not.toContain('.sidebar-app-switch__menu {')
    expect(appStyles).not.toContain('background: #0d2821;')
  })

  it('uses the shared nav item active indicator for PassAuth sidebar items', () => {
    expect(appSource).toContain('className={`nav-item passauth-nav-item ${view ===')
    expect(sharedShellStyles).toContain('.nav-item--active::before,')
    expect(sharedShellStyles).toContain('background: var(--color-sidebar-active-bar);')
    expect(appStyles).not.toContain('.passauth-nav-item.is-active')
  })

  it('keeps the PassAuth software switch from stretching inside the shared sidebar', () => {
    expect(sharedShellStyles).toContain('display: flex;\n  flex-direction: column;')
    expect(appStyles).not.toContain('grid-template-rows: auto auto minmax(0, 1fr) auto auto;')
    expect(appStyles).not.toContain('.sidebar-app-switch__menu {')
    expect(appStyles).not.toContain('.passauth-sidebar-footer')
  })

  it('shows the PassAuth sub-version above the software switch', async () => {
    mockFetchForAdmin()
    render(<App />)

    const sidebar = await screen.findByRole('complementary', { name: /^PassAuth 侧边栏$/i })
    const version = within(sidebar).getByLabelText(`版本 ${formatAppReleaseVersionLabel(getAppReleaseVersion('passauth'))}`)
    const switchLabel = within(sidebar).getByText('所有应用')

    expect(version).toHaveTextContent(formatAppReleaseVersionLabel(getAppReleaseVersion('passauth')))
    expect(version.compareDocumentPosition(switchLabel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0)
    expect(within(sidebar).queryByText(formatTradaReleaseVersionLabel())).not.toBeInTheDocument()
    expect(sidebar.querySelector('.sidebar-switch-cluster')).toBeInTheDocument()
  })

  it('uses shared motion for account modals and floating menus', () => {
    expect(sharedShellStyles).toContain('.mobile-menu,\n  .permission-debug-floating {\n    animation: trada-motion-popover-enter var(--trada-motion-duration-fast) var(--trada-motion-ease-enter);')
    expect(appStyles).not.toContain('.sidebar-app-switch[open] .sidebar-app-switch__menu')
    expect(sharedFloatingStyles).toContain(".trada-floating-layer[data-state='open'] > .trada-floating-surface")
    expect(sharedFloatingStyles).toContain('animation: trada-floating-enter var(--trada-motion-duration-fast) var(--trada-motion-ease-enter) both;')
    expect(sharedComponentStyles).toContain('.modal-backdrop')
    expect(sharedComponentStyles).toContain('.modal-panel')
    expect(accountDetailSource).toContain('className="account-detail-dialog"')
    expect(accountDetailSource).toContain('<Modal')
    expect(appStyles).not.toContain('.account-dialog-layer {')
    expect(appStyles).not.toContain('trada-motion-surface--drawer')
  })

  it('keeps PassAuth page layout rules compact and even', () => {
    expect(appStyles).not.toContain('.passauth-main')
    expect(appStyles).not.toContain('.section-title-row')
    expect(appStyles).not.toMatch(
      /\.passauth-main \.workspace-header,\s*\.admin-shell > \.workspace \.workspace-header\s*\{[^}]*padding-bottom:\s*16px/s,
    )
    expect(appStyles).toMatch(
      /\.account-summary-grid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*380px\),\s*1fr\)\)/s,
    )
    expect(appStyles).not.toMatch(/\.password-panel\s*\{[^}]*width:\s*min\(720px,\s*100%\)/s)
    expect(appStyles).toMatch(/\.password-panel\s*\{[^}]*container-type:\s*inline-size/s)
    expect(appStyles).toMatch(
      /@container\s*\(max-width:\s*480px\)\s*\{[^}]*\.inline-form-grid\s*\{[^}]*grid-template-columns:\s*1fr/s,
    )
    expect(appStyles).toMatch(/\.inline-form-grid \.secondary-button\s*\{[^}]*justify-self:\s*stretch/s)
    expect(appStyles).toMatch(/\.permission-debug-boundary\s*\{[^}]*width:\s*100%/s)
    expect(appStyles).toMatch(/\.permission-debug-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/s)
  })

  it('uses the shared RadioGroup for role cards and retains compact permission rows', () => {
    expect(businessPermissionSource).toContain('from "@trada/ui/radio"')
    expect(loginSource).not.toContain('from \'@trada/ui/radio\'')
    expect(appStyles).not.toContain('.role-checklist-option')
    expect(appStyles).toMatch(/\.page-permission-row\s*\{[^}]*min-height:\s*44px/s)

    const narrowMedia = appStyles.slice(appStyles.indexOf('@media (max-width: 640px)'))
    expect(narrowMedia).not.toContain('.role-checklist-options')
    expect(narrowMedia).toMatch(/\.page-permission-row\s*\{[^}]*grid-template-columns:\s*18px minmax\(0,\s*1fr\)/s)
  })

  it('uses the unified mobile top menu for PassAuth instead of a full-width mobile sidebar', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    expect(await screen.findByRole('heading', { name: '我的账号' })).toBeInTheDocument()
    expect(sharedShellStyles).toContain('@media (max-width: 1023px)')
    expect(sharedShellStyles).toContain('.mobile-header')
    expect(sharedShellStyles).toContain('.sidebar {\n    display: none;')

    const mobileToggle = screen.getByRole('button', { name: '打开导航菜单' })
    expect(mobileToggle).not.toHaveClass('icon-button--light')
    await user.click(mobileToggle)

    const mobileNavigation = screen.getByRole('navigation', { name: '手机导航' })
    expect(within(mobileNavigation).getByRole('button', { name: '我的账号' })).toBeInTheDocument()
    expect(within(mobileNavigation).getByRole('button', { name: '成员目录' })).toBeInTheDocument()
    expect(within(mobileNavigation).getByRole('button', { name: '人员角色' })).toBeInTheDocument()
    expect(within(mobileNavigation).getByRole('button', { name: '软件授权' })).toBeInTheDocument()
    expect(within(mobileNavigation).getByRole('button', { name: '组织汇报' })).toBeInTheDocument()
    expect(within(mobileNavigation).getByRole('button', { name: '登录与诊断' })).toBeInTheDocument()
    expect(within(mobileNavigation).getByRole('button', { name: '退出登录' })).toBeInTheDocument()
  })

  it('uses shared theme tokens for a contrast-safe mobile toggle across preset themes', async () => {
    mockFetchForAdmin()
    render(<App />)

    await screen.findByRole('heading', { name: '我的账号' })
    const mobileToggle = screen.getByRole('button', { name: '打开导航菜单' })
    expect(mobileToggle).toHaveClass('mobile-menu-toggle')

    const mobileMedia = sharedShellStyles.slice(sharedShellStyles.indexOf('@media (max-width: 1023px)'))
    const toggleRule = cssBlock(mobileMedia, '.mobile-menu-toggle')
    expect(cssDeclaration(toggleRule, 'background')).toBe('var(--color-brand-strong)')
    const defaults = cssBlock(sharedTokensStyles, ':root')
    const resolveColor = (role: string, theme: string) => {
      const override = theme === 'turquoise' ? '' : cssBlock(sharedTokensStyles, `:root[data-theme="${theme}"]`)
      const reference = cssDeclaration(override.includes(`${role}:`) ? override : defaults, role).match(/^var\((--[^)]+)\)$/)?.[1]
      if (!reference) throw new Error(`Missing palette reference for ${theme} ${role}`)
      return cssDeclaration(defaults, reference)
    }
    for (const theme of ['turquoise', 'indigo', 'terracotta', 'graphite']) {
      const background = resolveColor('--color-brand-strong', theme)
      const foreground = resolveColor('--color-brand-contrast', theme)
      expect(relativeLuminance(background)).toBeLessThan(0.1)
      expect(relativeLuminance(foreground)).toBeGreaterThan(0.85)
      expect(contrastRatio(background, foreground)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('uses the shared mobile theme selector and keeps a failed save visible after the menu closes', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => String(input) === '/api/auth/preferences/theme' && init?.method === 'PUT'
      ? new Response(JSON.stringify({ message: 'theme unavailable' }), { status: 503, headers: { 'content-type': 'application/json' } })
      : baseImplementation(input, init))
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '我的账号' })
    await user.click(screen.getByRole('button', { name: '打开导航菜单' }))
    const menu = screen.getByRole('navigation', { name: '手机导航' })
    await user.click(within(menu).getByRole('menuitemradio', { name: '靛蓝' }))
    expect(screen.queryByRole('navigation', { name: '手机导航' })).not.toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/preferences/theme', expect.objectContaining({ method: 'PUT' }))
    expect(await screen.findByText('保存结果暂时无法确认，请重新读取。')).toBeInTheDocument()
  })
})
