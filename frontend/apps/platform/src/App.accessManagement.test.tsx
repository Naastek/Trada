// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MODULE_KEYS } from '@trada/shared/moduleAccess'
import { App } from './App'
import { render, openPermissionManagement, openAccountDetail } from './App.testHelpers'
import { createPassAuthFixture } from './App.testFixture'

const { mockFetchForAdmin } = createPassAuthFixture()

describe('PassAuth Member Permission Drawer', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState(null, '', '/')
  })

  it('renders all 10 business apps as a flat hairline switch list and enables a module immediately', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetchForAdmin()

    render(<App />)
    await openPermissionManagement(user)
    const drawer = await openAccountDetail(user, 'operator', 'modules')

    expect(within(drawer).getAllByRole('switch')).toHaveLength(MODULE_KEYS.length)
    const folioSwitch = within(drawer).getByRole('switch', { name: /开通 Folio/i })
    expect(folioSwitch).toHaveAttribute('aria-checked', 'false')

    await user.click(folioSwitch)

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-grants/folio',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ enabled: true }),
      }),
    )
  })

  it('requires target username confirmation when revoking an enabled module grant', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetchForAdmin()

    render(<App />)
    await openPermissionManagement(user)
    const drawer = await openAccountDetail(user, 'operator', 'modules')

    const expensesSwitch = within(drawer).getByRole('switch', { name: /关闭 Expenses/i })
    expect(expensesSwitch).toHaveAttribute('aria-checked', 'true')
    await user.click(expensesSwitch)

    const confirmDialog = await screen.findByRole('dialog', { name: /撤销 Expenses 权限/i })
    const confirmBtn = within(confirmDialog).getByRole('button', { name: '确认撤销' })
    expect(confirmBtn).toBeDisabled()

    await user.type(within(confirmDialog).getByRole('textbox'), 'operator')
    await user.click(confirmBtn)

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-grants/expenses',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ enabled: false, confirmation: 'operator' }),
      }),
    )
  })

  it('keeps platform admin switches enabled and read-only', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)
    await openPermissionManagement(user)
    const drawer = await openAccountDetail(user, 'admin', 'modules')

    const switches = within(drawer).getAllByRole('switch')
    expect(switches).toHaveLength(MODULE_KEYS.length)
    for (const sw of switches) {
      expect(sw).toHaveAttribute('aria-checked', 'true')
      expect(sw).toBeDisabled()
    }
  })

  it('restores selected member drawer from legacy ?view=permissions&account=... URL', async () => {
    window.history.replaceState(null, '', '/trada/passauth/?view=permissions&account=auth-user-operator&section=profile')
    mockFetchForAdmin()

    render(<App />)
    const drawer = await screen.findByRole('dialog', { name: /运营账号/ })
    expect(within(drawer).getByRole('tab', { name: '账号与归属' })).toHaveAttribute('aria-selected', 'true')
  })
})
