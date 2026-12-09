// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { render, openPermissionManagement, getAccountRow, openAccountDetail } from './App.testHelpers'
import { createPassAuthFixture } from './App.testFixture'

const { mockFetchForAdmin } = createPassAuthFixture()

describe('PassAuth Member Directory & Account Lifecycle', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState(null, '', '/')
  })

  it('displays member directory with 8 streamlined columns and filters by search keyword', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)
    await openPermissionManagement(user)

    const table = screen.getByRole('table', { name: '成员目录' })
    expect(within(table).getByRole('columnheader', { name: /成员/ })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: /状态/ })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: /身份与角色/ })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: /汇报上级/ })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: /开通软件/ })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: /飞书/ })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: /最后活跃/ })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: /操作/ })).toBeInTheDocument()

    const searchInput = screen.getByRole('searchbox', { name: '搜索表格' })
    await user.type(searchInput, 'operator')
    expect(getAccountRow('operator')).toBeInTheDocument()
    expect(screen.queryByText('@disabled-user')).not.toBeInTheDocument()
  })

  it('allows admin to create a new account and displays generated temporary password credential', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetchForAdmin()

    render(<App />)
    await openPermissionManagement(user)

    await user.click(screen.getByRole('button', { name: /新增账号/i }))
    const dialog = await screen.findByRole('dialog', { name: '新增账号' })
    await user.type(within(dialog).getByLabelText(/用户名/i), 'alice')
    await user.type(within(dialog).getByLabelText(/显示姓名/i), '陈爱丽')
    await user.click(within(dialog).getByRole('button', { name: /创建并生成临时密码/i }))

    const credDialog = await screen.findByRole('dialog', { name: '新账号已创建' })
    expect(within(credDialog).getByText('alice')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('requires target username confirmation before disabling an account', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetchForAdmin()

    render(<App />)
    await openPermissionManagement(user)
    const drawer = await openAccountDetail(user, 'operator', 'profile')

    await user.click(within(drawer).getByRole('button', { name: '停用账号' }))
    const confirmDialog = await screen.findByRole('dialog', { name: '停用账号' })
    const confirmBtn = within(confirmDialog).getByRole('button', { name: '确认停用' })
    expect(confirmBtn).toBeDisabled()

    await user.type(within(confirmDialog).getByRole('textbox'), 'operator')
    expect(confirmBtn).toBeEnabled()
    await user.click(confirmBtn)

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/status',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ status: 'disabled', confirmation: 'operator' }),
      }),
    )
  })

  it('supports generating a one-time temporary password from the profile tab', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetchForAdmin()

    render(<App />)
    await openPermissionManagement(user)
    const drawer = await openAccountDetail(user, 'operator', 'profile')

    await user.click(within(drawer).getByRole('button', { name: '生成一次性临时密码' }))
    const credDialog = await screen.findByRole('dialog', { name: '一次性临时密码已生成' })
    expect(within(credDialog).getByRole('button', { name: '复制' })).toHaveClass('trada-copy-button')
    expect(within(credDialog).getByText('operator')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/temporary-password',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('maps legacy view=permission-debug URL cleanly to the Login & Diagnostics view', async () => {
    window.history.replaceState(null, '', '/trada/passauth/?view=permission-debug')
    mockFetchForAdmin()

    render(<App />)
    expect(await screen.findByRole('heading', { name: '登录与诊断' })).toBeInTheDocument()
    expect(window.location.search).toBe('?view=audit')
  })

  it('provides revealable password toggle and hold-confirm reset in member permission drawer', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)
    await openPermissionManagement(user)
    const drawer = await openAccountDetail(user, 'operator', 'profile')

    await user.click(within(drawer).getByRole('button', { name: '重置密码' }))
    const resetDialog = await screen.findByRole('dialog', { name: /重置.*密码/ })
    const passwordInput = within(resetDialog).getByLabelText(/新密码/) as HTMLInputElement
    expect(passwordInput.type).toBe('password')

    await user.click(within(resetDialog).getByRole('button', { name: '显示密码' }))
    expect(passwordInput.type).toBe('text')
    expect(within(resetDialog).getByRole('button', { name: '确认重置' })).toHaveClass('trada-hold-button')
  })

  it('portals temporary password modal above member drawer, clears prior reset modal, and keeps drawer open on dismiss', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)
    await openPermissionManagement(user)
    const drawer = await openAccountDetail(user, 'operator', 'profile')
    const drawerBackdrop = drawer.closest('.drawer-backdrop')
    expect(drawerBackdrop?.parentElement).toBe(document.body)

    // Open manual reset modal first, then trigger generating a one-time password
    await user.click(within(drawer).getByRole('button', { name: '重置密码' }))
    const resetDialog = await screen.findByRole('dialog', { name: /重置.*密码/ })
    const resetBackdrop = resetDialog.closest('.modal-backdrop')
    expect(resetBackdrop?.parentElement).toBe(document.body)
    expect(
      Boolean(drawerBackdrop && resetBackdrop && (drawerBackdrop.compareDocumentPosition(resetBackdrop) & Node.DOCUMENT_POSITION_FOLLOWING)),
    ).toBe(true)

    // Triggering temporary password closes the previous reset modal instead of stacking two dialogs
    fireEvent.click(within(drawer).getByRole('button', { name: '生成一次性临时密码' }))
    const credDialog = await screen.findByRole('dialog', { name: '一次性临时密码已生成' })
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /重置.*密码/ })).not.toBeInTheDocument()
    })

    const credBackdrop = credDialog.closest('.modal-backdrop')
    expect(credBackdrop?.parentElement).toBe(document.body)
    expect(
      Boolean(drawerBackdrop && credBackdrop && (drawerBackdrop.compareDocumentPosition(credBackdrop) & Node.DOCUMENT_POSITION_FOLLOWING)),
    ).toBe(true)

    // Dragging text selection from the password code element onto the backdrop must not close the dialog
    const passwordCode = credDialog.querySelector('code')
    expect(passwordCode).not.toBeNull()
    fireEvent.pointerDown(passwordCode!)
    fireEvent.click(credBackdrop!)
    expect(screen.getByRole('dialog', { name: '一次性临时密码已生成' })).toBeInTheDocument()

    // Dismissing the credential modal via Escape leaves the member drawer open
    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '一次性临时密码已生成' })).not.toBeInTheDocument()
    })
    expect(screen.getByRole('dialog', { name: /运营账号/ })).toBeInTheDocument()
  })
})
