// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getAppReleaseVersion, formatAppReleaseVersionLabel } from '@trada/shared/releaseVersions'
import { App } from './App'
import { selectChoice } from './testChoice'
import { render, openPermissionManagement, getAccountRow, getAccountSettingsButton, openAccountDetail } from './App.testHelpers'
import { appStyles, cssBlock, cssDeclaration } from '../tests/fixtures/App.testSources'
import { createPassAuthFixture } from './App.testFixture'

const { adminListAccount, operatorAccount, disabledAccount, jsonResponse, mockedPassAuthApiPath, mockFetchForAdmin } = createPassAuthFixture()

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

  it('stages App access in account details before submitting it', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'modules')
    const stokaCheckbox = within(dialog).getByRole('checkbox', { name: 'Stoka' })

    expect(stokaCheckbox).not.toBeChecked()
    await user.click(stokaCheckbox)
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).endsWith('/module-grants/stoka') && init?.method === 'PUT')).toBe(false)
    expect(stokaCheckbox).toBeChecked()
    await user.click(within(dialog).getByRole('button', { name: '保存开通' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-grants/stoka',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ enabled: true }),
      }),
    ))
    expect((await within(dialog).findAllByText(/结果待核对/)).length).toBeGreaterThan(0)
  })

  it('preserves the staged checkbox and reports a known App access error', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === '/api/passauth/accounts/auth-user-operator/module-grants/stoka') {
        return jsonResponse({ message: 'Stoka 平台权限保存失败', committed: false, retryable: true }, { status: 500 })
      }
      return baseImplementation(input, init)
    })
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'modules')
    const stokaCheckbox = within(dialog).getByRole('checkbox', { name: 'Stoka' })
    await user.click(stokaCheckbox)
    await user.click(within(dialog).getByRole('button', { name: '保存开通' }))

    expect(await screen.findByText('Stoka 平台权限保存失败')).toBeInTheDocument()
    expect(stokaCheckbox).toBeChecked()
  })

  it('stages multiple App grants and stops after the first unverified result', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'modules')
    const stokaCheckbox = within(dialog).getByRole('checkbox', { name: 'Stoka' })
    const sealCheckbox = within(dialog).getByRole('checkbox', { name: 'Seal' })
    await user.click(stokaCheckbox)
    await user.click(sealCheckbox)
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).includes('/module-grants/') && init?.method === 'PUT')).toBe(false)
    await user.click(within(dialog).getByRole('button', { name: '保存开通' }))
    await within(dialog).findAllByText(/结果待核对/)
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).endsWith('/module-grants/stoka') && init?.method === 'PUT')).toBe(true)
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).endsWith('/module-grants/seal') && init?.method === 'PUT')).toBe(false)
  })

  it('requires username confirmation when saving an App revocation', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'modules')
    await user.click(within(dialog).getByRole('checkbox', { name: 'Expenses' }))
    await user.click(within(dialog).getByRole('button', { name: '保存开通' }))

    const confirmDialog = await screen.findByRole('dialog', { name: /收回 Expenses 开通/i })
    await user.type(within(confirmDialog).getByRole('textbox'), 'operator')
    await user.click(within(confirmDialog).getByRole('button', { name: /确认收回/i }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-grants/expenses',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ enabled: false, confirmation: 'operator' }),
      }),
    ))
  })

  it('shows App access controls only in the detail App tab', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')

    expect(within(dialog).queryByRole('checkbox', { name: 'Stoka' })).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('tab', { name: 'App 开通' }))
    expect(within(dialog).getByRole('checkbox', { name: 'Stoka' })).toBeInTheDocument()
  })

  it('shows platform-admin App access as always enabled and read-only', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'admin', 'modules')
    expect(within(dialog).getByText('平台管理员始终开通全部 App。')).toBeInTheDocument()
    expect(within(dialog).queryByRole('checkbox', { name: 'Stoka' })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: '保存开通' })).not.toBeInTheDocument()
  })

  it('orders account detail tabs and keeps profile actions in the profile tab', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    const summaryRegion = within(dialog).getByRole('region', { name: /^账号摘要$/i })
    const dangerRegion = within(dialog).getByRole('region', { name: /^危险操作$/i })
    const saveActions = dialog.querySelector('.account-detail-dialog-actions')
    const tabs = within(dialog).getAllByRole('tab')

    expect(summaryRegion).toHaveTextContent('账号类型')
    expect(summaryRegion).toHaveTextContent('状态')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['基本信息', 'App 开通', '业务权限'])
    expect(summaryRegion.compareDocumentPosition(dangerRegion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await user.click(tabs[2])
    expect(await within(dialog).findByRole('region', { name: /^业务权限$/i })).toBeInTheDocument()
    expect(within(dialog).queryByRole('region', { name: /^危险操作$/i })).not.toBeInTheDocument()
    expect(saveActions).toHaveClass('modal-actions')
    expect(saveActions).toHaveTextContent('确认保存')
  })

  it('opens account settings through unique row actions and restores the action focus', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const operatorRow = getAccountRow('operator')
    const operatorSettings = getAccountSettingsButton('operator')
    expect(operatorRow).not.toHaveAttribute('tabindex')
    expect(operatorRow).not.toHaveAttribute('aria-selected')
    operatorSettings.focus()
    await user.keyboard('{Enter}')
    let dialog = await screen.findByRole('dialog', { name: /账号设置.*operator/i })

    expect(dialog).toHaveAttribute('aria-modal', 'true')
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /账号设置/i })).not.toBeInTheDocument())
    expect(operatorSettings).toHaveFocus()

    const disabledRow = getAccountRow('disabled-user')
    const disabledSettings = getAccountSettingsButton('disabled-user')
    expect(disabledSettings).not.toHaveAccessibleName(operatorSettings.getAttribute('aria-label') ?? '')
    await user.click(disabledSettings)
    dialog = await screen.findByRole('dialog', { name: /账号设置.*disabled-user/i })
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))

    await user.keyboard('{Escape}')

    await waitFor(() => expect(screen.queryByRole('dialog', { name: /账号设置/i })).not.toBeInTheDocument())
    expect(disabledRow).not.toHaveFocus()
    expect(disabledSettings).toHaveFocus()
  })

  it('admin opens a dialog to bulk edit PassAuth and module sidebar role labels', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    expect(screen.queryByRole('region', { name: /^显示备注$/i })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^编辑显示备注$/i }))

    const roleLabelDialog = await screen.findByRole('dialog', { name: /^批量编辑显示备注$/i })
    expect(roleLabelDialog).toHaveClass('modal-panel')
    expect(roleLabelDialog.closest('.modal-backdrop')).not.toBeNull()
    const roleLabelRegion = within(roleLabelDialog).getByRole('region', { name: /^显示备注$/i })
    const adminPassAuthInput = within(roleLabelRegion).getByLabelText('admin 的 PassAuth 显示备注')
    const operatorFormDeskInput = within(roleLabelRegion).getByLabelText('operator 的 FormDesk 显示备注')
    const disabledStokaInput = within(roleLabelRegion).getByLabelText('disabled-user 的 Stoka 显示备注')

    expect(within(roleLabelRegion).getByRole('columnheader', { name: 'PassAuth' })).toBeInTheDocument()
    expect(within(roleLabelRegion).getAllByText('实际角色：平台管理员')[0]).toBeInTheDocument()
    expect(await within(roleLabelRegion).findByText('实际角色：计划员')).toBeInTheDocument()
    expect(within(roleLabelRegion).getByText('实际角色：库存更新员')).toBeInTheDocument()
    expect(within(roleLabelRegion).getAllByText('实际角色：普通用户').length).toBeGreaterThanOrEqual(1)
    expect(within(roleLabelRegion).queryByText(/模块默认文字/i)).not.toBeInTheDocument()
    expect(within(roleLabelRegion).queryByText(/按 Stoka 角色显示/i)).not.toBeInTheDocument()
    expect(adminPassAuthInput).toHaveValue('')
    expect(operatorFormDeskInput).toHaveValue('制单员')
    expect(disabledStokaInput).toHaveValue('')

    await user.type(adminPassAuthInput, 'PassAuth 管理员')
    await user.clear(operatorFormDeskInput)
    await user.type(operatorFormDeskInput, '制单主管')
    await user.type(disabledStokaInput, '库存看板')
    await user.click(within(roleLabelDialog).getByRole('button', { name: /^保存显示备注$/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-admin/platform-role-label',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ roleLabel: 'PassAuth 管理员' }),
      }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-grants/formdesk/role-label',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ roleLabel: '制单主管' }),
      }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-disabled/module-grants/stoka/role-label',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ roleLabel: '库存看板' }),
      }),
    )
    expect(await within(roleLabelRegion).findByText('已保存 3 项显示备注')).toBeInTheDocument()
    expect(within(screen.getByRole('complementary', { name: /^PassAuth 侧边栏$/i })).getByText('PassAuth')).toBeInTheDocument()
    expect(within(screen.getByRole('complementary', { name: /^PassAuth 侧边栏$/i })).getByLabelText(`版本 ${formatAppReleaseVersionLabel(getAppReleaseVersion('passauth'))}`)).toBeInTheDocument()

    expect(operatorFormDeskInput).toHaveValue('制单主管')
  })

  it('shows sanitized system connection diagnostics to platform admins', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    await user.click(screen.getByRole('button', { name: /打开诊断/i }))

    const connections = await screen.findByRole('region', { name: /系统连接/i })
    expect(within(connections).getByText('FormDesk')).toBeInTheDocument()
    expect(within(connections).getAllByText('连接正常')).toHaveLength(2)
    expect(within(connections).getByText('Stoka')).toBeInTheDocument()
    expect(within(connections).getByText('Seal')).toBeInTheDocument()
    expect(within(connections).getByText('TRADA_INTERNAL_TOKEN 未配置')).toBeInTheDocument()
    expect(within(connections).getByText(/http:\/\/127\.0\.0\.1:8791/)).toBeInTheDocument()
    expect(within(connections).queryByText(/internal-secret/i)).not.toBeInTheDocument()
  })

  it('shows all users login records to platform admins', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    await user.click(screen.getByRole('button', { name: /打开诊断/i }))

    const records = await screen.findByRole('region', { name: /登录记录/i })
    expect(within(records).getByRole('columnheader', { name: '登录时间' })).toBeInTheDocument()
    expect(within(records).getByRole('columnheader', { name: '账号' })).toBeInTheDocument()
    expect(within(records).getByText('运营账号')).toBeInTheDocument()
    expect(within(records).getByText('operator')).toBeInTheDocument()
    expect(within(records).getByText('Operator Browser')).toBeInTheDocument()
    expect(within(records).getAllByText(/2026/).length).toBeGreaterThan(0)
  })

  it('keeps diagnostics and account creation behind explicit admin actions', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)

    expect(screen.queryByRole('region', { name: /系统连接/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: /登录记录/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /^新增账号$/i })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /打开诊断/i }))

    expect(await screen.findByRole('region', { name: /系统连接/i })).toBeInTheDocument()
    expect(await screen.findByRole('region', { name: /登录记录/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^新增账号$/i }))

    const dialog = await screen.findByRole('dialog', { name: /^新增账号$/i })
    expect(dialog).toHaveClass('modal-panel')
    expect(dialog.closest('.modal-backdrop')).not.toBeNull()
    expect(within(dialog).getByLabelText(/^用户名$/i)).toBeInTheDocument()
    expect(within(dialog).queryByLabelText(/初始密码/i)).not.toBeInTheDocument()
    expect(within(dialog).getByText('创建时随机生成初始密码，首次登录须修改。')).toBeInTheDocument()
  })

  it('admin can create an account and copy its credentials and login URL', async () => {
    const fetchMock = mockFetchForAdmin()
    const writeText = vi.fn().mockResolvedValue(undefined)
    const user = userEvent.setup()
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    render(<App />)

    await openPermissionManagement(user)
    await user.click(screen.getByRole('button', { name: /^新增账号$/i }))
    const createDialog = await screen.findByRole('dialog', { name: /^新增账号$/i })
    expect(screen.queryByRole('checkbox', { name: /平台管理员/i })).not.toBeInTheDocument()
    await user.type(within(createDialog).getByLabelText(/^用户名$/i), 'new-operator')
    await user.type(within(createDialog).getByLabelText(/^显示名$/i), '新运营')
    selectChoice(within(createDialog).getByLabelText('账号类型'), 'platform_admin')
    await user.click(within(createDialog).getByRole('button', { name: /创建账号/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          username: 'new-operator',
          displayName: '新运营',
          accountType: 'platform_admin',
        }),
      }),
    )
    expect(await within(createDialog).findByText(/账号已创建/i)).toBeInTheDocument()
    expect(within(createDialog).getByText(/username: new-operator/)).toBeInTheDocument()
    expect(within(createDialog).getByText(/password: Generated-Password_123456/)).toBeInTheDocument()

    const loginUrl = `${window.location.origin}/trada/login`
    expect(within(createDialog).getByText(`登录网址：${loginUrl}`, { exact: false })).toBeInTheDocument()
    await user.click(within(createDialog).getByRole('button', { name: /一键复制/i }))

    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith(
      `username: new-operator\npassword: Generated-Password_123456\n登录网址：${loginUrl}`,
    )
    expect(within(createDialog).getByText(/已复制/i)).toBeInTheDocument()

    writeText.mockRejectedValueOnce(new Error('clipboard denied'))
    await user.click(within(createDialog).getByRole('button', { name: /一键复制/i }))

    expect(await within(createDialog).findByRole('alert')).toHaveTextContent('无法复制登录信息，请手动复制')
  })

  it('admin can edit an existing account display name and account type', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    await user.clear(within(dialog).getByLabelText(/^显示名$/i))
    await user.type(within(dialog).getByLabelText(/^显示名$/i), '运营负责人')
    selectChoice(within(dialog).getByLabelText('账号类型'), 'platform_admin')
    await user.type(within(dialog).getByLabelText(/输入 operator 确认账号设置变更/i), 'operator')
    await user.click(within(dialog).getByRole('button', { name: /^确认保存$/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/profile',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          displayName: '运营负责人',
          accountType: 'platform_admin',
          confirmation: 'operator',
        }),
      }),
    )
    expect(await screen.findByText(/账号设置已保存/i)).toBeInTheDocument()
  })

  it('preserves an unsaved display name when a password reset refreshes the same account', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    const displayName = within(dialog).getByLabelText(/^显示名$/i)
    await user.clear(displayName)
    await user.type(displayName, '待保存的新显示名')
    await user.click(within(dialog).getByRole('button', { name: '重置密码' }))
    await user.type(within(dialog).getByLabelText(/新密码/i), 'NewPassword123')
    await user.type(within(dialog).getByLabelText(/^输入 operator 确认$/i), 'operator')
    await user.click(within(dialog).getByRole('button', { name: '确认重置' }))
    await waitFor(() => expect(dialog).toHaveTextContent('需用户修改密码'))
    expect(displayName).toHaveValue('待保存的新显示名')
    expect(within(dialog).getByRole('button', { name: '放弃基本信息修改' })).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '放弃基本信息修改' }))
    expect(displayName).toHaveValue('运营账号')
  })

  it('disables account detail closing controls while a shared save is in progress', async () => {
    const baseFetch = mockFetchForAdmin()
    let resolveProfileSave: (response: Response) => void = () => {
      throw new Error('账号保存尚未开始')
    }
    const profileSave = new Promise<Response>((resolve) => {
      resolveProfileSave = resolve
    })
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = mockedPassAuthApiPath(input)
      if (url === '/api/passauth/accounts/auth-user-operator/profile' && init?.method === 'PATCH') {
        return profileSave
      }
      return baseFetch(url, init)
    })
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    await user.clear(within(dialog).getByLabelText(/^显示名$/i))
    await user.type(within(dialog).getByLabelText(/^显示名$/i), '保存中的运营账号')
    await user.click(within(dialog).getByRole('button', { name: /^确认保存$/i }))

    expect(within(dialog).queryByRole('button', { name: '关闭弹窗' })).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '关闭' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: /^确认保存$/i })).toHaveAttribute('aria-disabled', 'true')
    expect(within(dialog).getByRole('button', { name: /^确认保存$/i })).toHaveAttribute('aria-busy', 'true')

    resolveProfileSave(jsonResponse({
      account: { ...operatorAccount, displayName: '保存中的运营账号' },
    }))

    expect(await screen.findByText(/账号设置已保存/i)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '关闭' })).toBeEnabled()
    expect(within(dialog).getByRole('button', { name: '关闭弹窗' })).toBeInTheDocument()
  })

  it('shows the real backend error when shared account save fails', async () => {
    const baseFetch = mockFetchForAdmin()
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = mockedPassAuthApiPath(input)
      const method = init?.method ?? 'GET'

      if (url === '/api/passauth/accounts/auth-user-operator/profile' && method === 'PATCH') {
        return jsonResponse({ message: '显示名保存失败：后端拒绝' }, { status: 500 })
      }

      return baseFetch(url, init)
    })
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    await user.clear(within(dialog).getByLabelText(/^显示名$/i))
    await user.type(within(dialog).getByLabelText(/^显示名$/i), '错误显示名')
    await user.click(within(dialog).getByRole('button', { name: /^确认保存$/i }))

    expect(await screen.findByText('显示名保存失败：后端拒绝')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: /账号设置.*operator/i })).toBeInTheDocument()
    expect(within(dialog).getByLabelText(/^显示名$/i)).toHaveValue('错误显示名')
    expect(screen.queryByText(/账号设置已保存|模块访问开关已保存/i)).not.toBeInTheDocument()
  })

  it('shows the committed outcome when account synchronization fails after saving', async () => {
    const baseFetch = mockFetchForAdmin()
    let writes = 0
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = mockedPassAuthApiPath(input)
      if (url === '/api/passauth/accounts/auth-user-operator/profile' && init?.method === 'PATCH') {
        writes += 1
        return jsonResponse({
          message: '账号资料同步需要人工核对，请稍后重试',
          committed: true,
          retryable: false,
        }, { status: 503 })
      }
      return baseFetch(url, init)
    })
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    await user.clear(within(dialog).getByLabelText(/^显示名$/i))
    await user.type(within(dialog).getByLabelText(/^显示名$/i), '已提交显示名')
    await user.click(within(dialog).getByRole('button', { name: /^确认保存$/i }))

    expect(await screen.findByText(/账号操作已提交.*请勿重复保存/)).toBeInTheDocument()
    expect(within(dialog).getByLabelText(/^显示名$/i)).toHaveValue('已提交显示名')
    expect(screen.queryByText(/账号设置已保存/)).not.toBeInTheDocument()
    expect(writes).toBe(1)
  })

  it('prompts before switching accounts with unsaved shared changes', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    await user.clear(within(dialog).getByLabelText(/^显示名$/i))
    await user.type(within(dialog).getByLabelText(/^显示名$/i), '新的运营账号')
    await user.click(getAccountSettingsButton('disabled-user'))

    const confirmDialog = await screen.findByRole('dialog', { name: '保存修改后继续？' })
    expect(confirmSpy).not.toHaveBeenCalled()
    await user.click(within(confirmDialog).getByRole('button', { name: '取消' }))
    expect(screen.getByRole('dialog', { name: /账号设置.*operator/i })).toBeInTheDocument()
  })

  it('prompts before switching accounts with unsaved business permission changes', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'business')

    await screen.findByRole('heading', { name: /FormDesk 客户权限/i })
    await user.click(within(dialog).getByRole('checkbox', { name: /Customer B/i }))
    await user.click(getAccountSettingsButton('disabled-user'))

    const confirmDialog = await screen.findByRole('dialog', { name: '保存修改后继续？' })
    expect(confirmSpy).not.toHaveBeenCalled()
    await user.click(within(confirmDialog).getByRole('button', { name: '取消' }))
    expect(screen.getByRole('dialog', { name: /账号设置.*operator/i })).toBeInTheDocument()
  })

  it('admin can disable accounts from PassAuth after username confirmation', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    selectChoice(within(dialog).getByLabelText('账号状态'), 'disabled')
    await user.type(within(dialog).getByLabelText(/输入 operator 确认账号设置变更/i), 'operator')
    await user.click(within(dialog).getByRole('button', { name: /^确认保存$/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/status',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ status: 'disabled', confirmation: 'operator' }),
      }),
    )
    expect(await screen.findByText(/账号设置已保存/i)).toBeInTheDocument()
  })

  it('password reset requires confirmation', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    await user.click(within(dialog).getByRole('button', { name: /重置密码/i }))
    await user.type(within(dialog).getByLabelText(/新密码/i), 'NewPassword123')

    expect(within(dialog).getByRole('button', { name: /确认重置/i })).toBeDisabled()
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/password-reset',
      expect.anything(),
    )

    await user.type(within(dialog).getByLabelText(/^输入 operator 确认$/i), 'operator')
    await user.click(within(dialog).getByRole('button', { name: /确认重置/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/password-reset',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          newPassword: 'NewPassword123',
          confirmation: 'operator',
          mustChangePassword: true,
        }),
      }),
    )
  })

  it('admin can generate and copy a table row temporary password', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const fetchMock = mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const operatorRow = getAccountRow('operator')
    await user.click(within(operatorRow).getByRole('button', { name: /重置 operator 密码/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/temporary-password',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(
      await within(operatorRow).findByText((text) =>
        text.includes('username: operator') && text.includes('password: TempPass-123456'),
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('table', { name: /^账号$/i })).toHaveStyle({ '--trada-data-table-auto-min-width': '60rem' })
    expect(cssDeclaration(cssBlock(appStyles, '.temporary-password-result pre'), 'white-space')).toBe('pre')
    expect(cssDeclaration(cssBlock(appStyles, '.temporary-password-result pre'), 'word-break')).toBe('normal')
    expect(cssDeclaration(cssBlock(appStyles, '.temporary-password-result pre'), 'overflow-wrap')).toBe('normal')
    expect(cssDeclaration(cssBlock(appStyles, '.temporary-password-result pre'), 'overflow-x')).toBe('auto')
    expect(within(operatorRow).queryByRole('checkbox')).not.toBeInTheDocument()

    const moduleAccessFilter = screen.getByRole('combobox', { name: '模块访问' })
    await user.click(moduleAccessFilter)
    await user.click(within(screen.getByRole('dialog', { name: '模块访问选择器' })).getByRole('option', { name: '已开通 Expenses' }))
    expect(getAccountRow('operator')).toBeInTheDocument()
    await user.click(moduleAccessFilter)
    await user.click(within(screen.getByRole('dialog', { name: '模块访问选择器' })).getByRole('option', { name: '全部模块' }))

    await user.click(getAccountSettingsButton('operator'))
    const dialog = await screen.findByRole('dialog', { name: /账号设置.*operator/i })
    expect(within(dialog).queryByRole('region', { name: /^模块访问$/i })).not.toBeInTheDocument()
    expect(dialog).toHaveTextContent('需用户修改密码')
    await user.click(within(dialog).getByRole('button', { name: '关闭弹窗' }))

    await user.click(within(getAccountRow('operator')).getByRole('button', { name: /复制 operator 临时密码/i }))

    expect(writeText).toHaveBeenCalledWith('username: operator\npassword: TempPass-123456')
    expect((await within(getAccountRow('operator')).findAllByText(/已复制/i)).length).toBeGreaterThan(0)
  })

  it('admin can set a permanent reset password so a standard account can use Expenses immediately', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url === '/api/passauth/accounts' && method === 'GET') {
        return jsonResponse({
          accounts: [
            { ...operatorAccount, mustChangePassword: true },
            disabledAccount,
            adminListAccount,
          ],
        })
      }
      return baseImplementation(input, init)
    })

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    expect(within(getAccountRow('operator')).queryByRole('checkbox')).not.toBeInTheDocument()
    expect(dialog).toHaveTextContent('需用户修改密码')
    await user.click(within(dialog).getByRole('button', { name: /重置密码/i }))
    await user.type(within(dialog).getByLabelText(/新密码/i), 'NewPermanent123')
    const requirePasswordChange = within(dialog).getByRole('checkbox', { name: /要求用户下次登录修改密码/i })
    expect(requirePasswordChange).toBeChecked()
    await user.click(requirePasswordChange)
    await user.type(within(dialog).getByLabelText(/^输入 operator 确认$/i), 'operator')
    await user.click(within(dialog).getByRole('button', { name: /确认重置/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/password-reset',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          newPassword: 'NewPermanent123',
          confirmation: 'operator',
          mustChangePassword: false,
        }),
      }),
    )
    await waitFor(() => expect(dialog).toHaveTextContent('可直接登录'))
    expect(within(getAccountRow('operator')).queryByRole('checkbox')).not.toBeInTheDocument()
  })

  it('does not select an account row when Enter activates its nested password action', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const operatorRow = getAccountRow('operator')
    const resetButton = within(operatorRow).getByRole('button', { name: /重置 operator 密码/i })
    resetButton.focus()

    await user.keyboard('{Enter}')

    expect(fetchMock.mock.calls.filter(([input]) => input === '/api/passauth/accounts/auth-user-operator/temporary-password')).toHaveLength(1)
    expect(screen.queryByRole('dialog', { name: /账号设置.*operator/i })).not.toBeInTheDocument()
  })
})
