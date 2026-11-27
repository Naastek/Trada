// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Modal } from '@trada/ui/surfaces'
import { App } from './App'
import { render, ConfirmDialogOverlapHarness, NestedModalHarness, SharedMobileNavigationHarness, openPermissionManagement } from './App.testHelpers'
import { createPassAuthFixture } from './App.testFixture'

const { adminAccount, jsonResponse, mockFetchForAdmin } = createPassAuthFixture()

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

  it('treats shared mobile navigation as a disclosure with focus, Escape, and outside-click behavior', async () => {
    const user = userEvent.setup()
    render(<SharedMobileNavigationHarness />)

    const toggle = screen.getByRole('button', { name: '打开导航菜单' })
    await user.click(toggle)

    const navigation = screen.getByRole('navigation', { name: '手机导航' })
    expect(within(navigation).getByRole('button', { name: '第一个入口' })).toHaveFocus()
    expect(within(navigation).queryByRole('menuitem')).not.toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('navigation', { name: '手机导航' })).not.toBeInTheDocument()
    expect(toggle).toHaveFocus()

    await user.click(toggle)
    expect(screen.getByRole('navigation', { name: '手机导航' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '页面操作' }))
    expect(screen.queryByRole('navigation', { name: '手机导航' })).not.toBeInTheDocument()
  })

  it('gives the Platform mobile disclosure the same focus and dismissal behavior', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()
    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    const toggle = screen.getByRole('button', { name: '打开导航菜单' })
    await user.click(toggle)

    const navigation = screen.getByRole('navigation', { name: '手机导航' })
    expect(within(navigation).getByRole('button', { name: '我的账号' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('navigation', { name: '手机导航' })).not.toBeInTheDocument()
    expect(toggle).toHaveFocus()
  })

  it('closes a shared Modal on Escape and restores focus to its opener', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const createButton = screen.getByRole('button', { name: /新增账号/i })
    await user.click(createButton)
    expect(await screen.findByRole('dialog', { name: '新增账号' })).toBeInTheDocument()

    await user.keyboard('{Escape}')

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '新增账号' })).not.toBeInTheDocument()
    })
    expect(createButton).toHaveFocus()
  })

  it('closes a shared Modal from its backdrop without treating panel clicks as outside clicks', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Modal open title="遮罩关闭测试" onClose={onClose}><button type="button">弹窗操作</button></Modal>)

    const dialog = screen.getByRole('dialog', { name: '遮罩关闭测试' })
    await user.click(within(dialog).getByRole('button', { name: '弹窗操作' }))
    expect(onClose).not.toHaveBeenCalled()

    await user.click(dialog.parentElement!)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not close a non-dismissible shared Modal from its backdrop', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Modal hideCloseButton open title="不可关闭测试" onClose={onClose}><button type="button">继续处理</button></Modal>)

    const dialog = screen.getByRole('dialog', { name: '不可关闭测试' })
    await user.click(dialog.parentElement!)

    expect(onClose).not.toHaveBeenCalled()
  })

  it('gives overlapping confirmation requests fresh text state, identity, focus, and settlement', async () => {
    const user = userEvent.setup()
    const onSettled = vi.fn()
    const { unmount } = render(<ConfirmDialogOverlapHarness onSettled={onSettled} />)

    await user.click(screen.getByRole('button', { name: '打开第一个确认' }))
    const firstDialog = await screen.findByRole('dialog', { name: '第一个确认' })
    const firstInput = within(firstDialog).getByRole('textbox')
    await user.type(firstInput, 'FIRST')
    expect(within(firstDialog).getByRole('button', { name: '执行' })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: '打开第二个确认' }))

    await waitFor(() => expect(onSettled).toHaveBeenCalledWith('first', false))
    const secondDialog = await screen.findByRole('dialog', { name: '第二个确认' })
    const secondInput = within(secondDialog).getByRole('textbox')
    expect(secondInput).not.toBe(firstInput)
    expect(secondInput).toHaveValue('')
    expect(within(secondDialog).getByRole('button', { name: '执行' })).toBeDisabled()
    expect(secondInput).toHaveFocus()

    unmount()
    await waitFor(() => expect(onSettled).toHaveBeenCalledWith('second', false))
  })

  it('contains Escape at a non-dismissible nested Modal boundary', () => {
    const onInnerClose = vi.fn()
    const onOuterClose = vi.fn()
    render(<NestedModalHarness onInnerClose={onInnerClose} onOuterClose={onOuterClose} />)

    const innerControl = within(
      screen.getByRole('dialog', { name: '不可关闭的内层弹窗' }),
    ).getByRole('button', { name: '内层操作' })
    innerControl.focus()
    const escapeEvent = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'Escape',
    })

    act(() => {
      innerControl.dispatchEvent(escapeEvent)
    })

    expect(escapeEvent.defaultPrevented).toBe(true)
    expect(onInnerClose).not.toHaveBeenCalled()
    expect(onOuterClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: '外层弹窗' })).toBeInTheDocument()
  })

  it('contains Tab at a nested Modal boundary so the outer dialog cannot handle it', async () => {
    const user = userEvent.setup()
    const onInnerTabBubble = vi.fn()
    render(
      <NestedModalHarness
        onInnerClose={() => undefined}
        onInnerTabBubble={onInnerTabBubble}
        onOuterClose={() => undefined}
      />,
    )

    const innerDialog = screen.getByRole('dialog', { name: '不可关闭的内层弹窗' })
    within(innerDialog).getByRole('button', { name: '内层末项' }).focus()
    await user.tab()

    expect(within(innerDialog).getByRole('button', { name: '内层操作' })).toHaveFocus()
    expect(onInnerTabBubble).not.toHaveBeenCalled()
  })

  it('suppresses a logout failure banner when the session-expired hard gate opens', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    const user = userEvent.setup()
    fetchMock.mockImplementation(async (input, init) => {
      if (input === '/api/auth/logout' && init?.method === 'POST') {
        return jsonResponse({ message: 'logout unavailable' }, { status: 503 })
      }
      return baseImplementation(input, init)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '用户菜单' }))
    await user.click(screen.getByRole('menuitem', { name: /退出登录/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/退出失败|请重试/)

    act(() => window.dispatchEvent(new Event('passauth:session-expired')))

    expect(await screen.findByRole('dialog', { name: '登录已过期' })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })

  it('forces an existing temporary-password session into password change before following next', async () => {
    window.history.replaceState(null, '', '/trada/login?next=/trada/expenses/')
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      if (input === '/api/auth/me' && (!init?.method || init.method === 'GET')) {
        return jsonResponse({ account: { ...adminAccount, mustChangePassword: true } })
      }
      return baseImplementation(input, init)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: /请先修改临时密码/i })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /我的账号/i })).not.toBeInTheDocument()
  })

  it('users can change their own password in PassAuth', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    await user.type(screen.getByLabelText(/当前密码/i), 'old-password')
    await user.type(screen.getByLabelText(/^新密码$/i), 'NewPassword123')
    await user.click(screen.getByRole('button', { name: /修改密码/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/password',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ currentPassword: 'old-password', newPassword: 'NewPassword123' }),
      }),
    )
    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
  })

  it('sidebar logout exits PassAuth back to login', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    await user.click(screen.getByRole('button', { name: '用户菜单' }))
    await user.click(screen.getByRole('menuitem', { name: /退出登录/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/logout',
      expect.objectContaining({
        method: 'POST',
      }),
    )
    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
  })

  it('blocks duplicate desktop and mobile logout attempts while logout is in flight', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    let logoutAttempts = 0
    let finishLogout!: () => void
    const pendingLogout = new Promise<Response>((resolve) => {
      finishLogout = () => resolve(jsonResponse({ ok: true }))
    })
    fetchMock.mockImplementation(async (input, init) => {
      if (input === '/api/auth/logout' && init?.method === 'POST') {
        logoutAttempts += 1
        return pendingLogout
      }
      return baseImplementation(input, init)
    })

    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    await userEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    act(() => { screen.getByRole('button', { name: '用户菜单' }).click() })
    const desktopLogout = screen.getByRole('menuitem', { name: '退出登录' })
    const mobileLogout = within(screen.getByRole('navigation', { name: '手机导航' }))
      .getByRole('button', { name: '退出登录' })

    act(() => {
      mobileLogout.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      desktopLogout.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(logoutAttempts).toBe(1)
    if (screen.getByRole('button', { name: '用户菜单' }).getAttribute('aria-expanded') === 'false') fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    expect(screen.getByRole('menuitem', { name: '退出登录' })).toBeDisabled()
    expect(mobileLogout).toBeDisabled()

    finishLogout()
    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
  })

  it('keeps the current account visible and offers retry when logout fails', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    const user = userEvent.setup()
    let logoutAttempts = 0
    fetchMock.mockImplementation(async (input, init) => {
      if (input === '/api/auth/logout' && init?.method === 'POST') {
        logoutAttempts += 1
        if (logoutAttempts === 1) {
          return jsonResponse({ message: 'logout unavailable' }, { status: 503 })
        }
      }
      return baseImplementation(input, init)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '用户菜单' }))
    await user.click(screen.getByRole('menuitem', { name: /退出登录/i }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/退出失败|请重试/)
    expect(screen.getByRole('heading', { name: /我的账号/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /重试退出/i }))
    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
  })
})
