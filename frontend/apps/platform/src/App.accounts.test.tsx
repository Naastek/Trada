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

  it('requires target username confirmation inline before disabling an account', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetchForAdmin()

    render(<App />)
    await openPermissionManagement(user)
    const memberModal = await openAccountDetail(user, 'operator', 'profile')

    await user.click(within(memberModal).getByRole('button', { name: '停用账号' }))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    const confirmRegion = await within(memberModal).findByRole('region', { name: '停用账号' })
    const confirmBtn = within(confirmRegion).getByRole('button', { name: '确认停用' })
    expect(confirmBtn).toBeDisabled()

    await user.type(within(confirmRegion).getByRole('textbox'), 'operator')
    expect(confirmBtn).toBeEnabled()
    await user.click(confirmBtn)

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/status',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ status: 'disabled', confirmation: 'operator' }),
      }),
    )
    await waitFor(() => {
      expect(within(memberModal).queryByRole('region', { name: '停用账号' })).not.toBeInTheDocument()
    })
  })

  it('generates a one-time temporary password inline inside the centered member modal without nested dialogs', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetchForAdmin()

    render(<App />)
    await openPermissionManagement(user)
    const memberModal = await openAccountDetail(user, 'operator', 'profile')
    expect(memberModal).toHaveClass('pa-member-modal')
    expect(memberModal.closest('.modal-backdrop')?.parentElement).toBe(document.body)

    await user.click(within(memberModal).getByRole('button', { name: '生成一次性临时密码' }))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    const credRegion = await within(memberModal).findByRole('region', { name: '一次性临时密码已生成' })
    expect(within(credRegion).getByRole('button', { name: '复制' })).toHaveClass('trada-copy-button')
    expect(within(credRegion).getByText('operator')).toBeInTheDocument()
    expect(credRegion.querySelector('code')).not.toBeNull()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/temporary-password',
      expect.objectContaining({ method: 'POST' }),
    )

    // Dragging text selection from code onto backdrop must not close the centered member modal
    const modalBackdrop = memberModal.closest('.modal-backdrop')!
    fireEvent.pointerDown(credRegion.querySelector('code')!)
    fireEvent.click(modalBackdrop)
    expect(screen.getByRole('dialog', { name: /运营账号/ })).toBeInTheDocument()

    // Clicking "我已保存" collapses only the inline credential card while keeping the member modal open
    await user.click(within(credRegion).getByRole('button', { name: '我已保存' }))
    expect(within(memberModal).queryByRole('region', { name: '一次性临时密码已生成' })).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: /运营账号/ })).toBeInTheDocument()
  })

  it('maps legacy view=permission-debug URL cleanly to the Login & Diagnostics view', async () => {
    window.history.replaceState(null, '', '/trada/passauth/?view=permission-debug')
    mockFetchForAdmin()

    render(<App />)
    expect(await screen.findByRole('heading', { name: '登录与诊断' })).toBeInTheDocument()
    expect(window.location.search).toBe('?view=audit')
  })

  it('expands reset-password inline inside the member modal and transitions into the inline credential card on reset', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)
    await openPermissionManagement(user)
    const memberModal = await openAccountDetail(user, 'operator', 'profile')

    await user.click(within(memberModal).getByRole('button', { name: '重置密码' }))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    const resetRegion = await within(memberModal).findByRole('region', { name: /重置.*密码/ })
    const passwordInput = within(resetRegion).getByLabelText(/新密码/) as HTMLInputElement
    expect(passwordInput.type).toBe('password')

    await user.click(within(resetRegion).getByRole('button', { name: '显示密码' }))
    expect(passwordInput.type).toBe('text')
    const holdBtn = within(resetRegion).getByRole('button', { name: '确认重置' })
    expect(holdBtn).toHaveClass('trada-hold-button')
    expect(holdBtn).toBeDisabled()

    await user.type(passwordInput, 'ResetPass2026!')
    await user.type(within(resetRegion).getByLabelText(/请输入目标用户名/), 'operator')
    expect(holdBtn).toBeEnabled()

    // Triggering temporary password replaces the inline reset form cleanly without stacking two cards
    await user.click(within(memberModal).getByRole('button', { name: '生成一次性临时密码' }))
    const credRegion = await within(memberModal).findByRole('region', { name: '一次性临时密码已生成' })
    expect(within(memberModal).queryByRole('region', { name: /重置.*密码/ })).not.toBeInTheDocument()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)

    // Switching tabs clears sensitive inline credential state
    await user.click(within(memberModal).getByRole('tab', { name: /软件权限/ }))
    await user.click(within(memberModal).getByRole('tab', { name: '账号与归属' }))
    expect(within(memberModal).queryByRole('region', { name: '一次性临时密码已生成' })).not.toBeInTheDocument()
    expect(credRegion).not.toBeInTheDocument()
  })
})
