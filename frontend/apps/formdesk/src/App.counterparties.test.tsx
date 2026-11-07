import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import { render, createBootstrap, installAppTestMocks } from '../tests/fixtures/appTestFixtures'

let bootstrap: ReturnType<typeof createBootstrap>
beforeEach(() => { bootstrap = createBootstrap(); installAppTestMocks(bootstrap) })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('unifies navigation while preserving role tabs, settings, URL and history', async () => {
  window.history.replaceState(null, '', '/#customers')
  render(<App />)
  await screen.findByRole('tab', { name: '客户' })
  const nav = within(screen.getByRole('navigation', { name: '主导航' }))
  expect(nav.getAllByRole('button', { name: '往来主体' })).toHaveLength(1)
  expect(nav.queryByRole('button', { name: '上游主体' })).not.toBeInTheDocument()
  expect(screen.queryByRole('columnheader', { name: /默认提货抬头/ })).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('tab', { name: '上游（供应商）' }))
  expect(window.location.hash).toBe('#upstreamCompanies')
  await userEvent.click(nav.getByRole('button', { name: '往来主体' }))
  expect(window.location.hash).toBe('#upstreamCompanies')
  expect(nav.getByRole('button', { name: '往来主体' })).toHaveAttribute('aria-current', 'page')
  expect(screen.queryByRole('columnheader', { name: /默认提货抬头/ })).not.toBeInTheDocument()
  expect(screen.getByRole('columnheader', { name: /往来角色/ })).toBeInTheDocument()
  window.history.replaceState(null, '', '/#customers')
  fireEvent(window, new HashChangeEvent('hashchange'))
  await waitFor(() => expect(screen.getByRole('tab', { name: '客户' })).toHaveAttribute('aria-selected', 'true'))
})

it('restores the upstream tab from an existing URL', async () => {
  window.history.replaceState(null, '', '/#upstreamCompanies')
  render(<App />)
  expect(await screen.findByRole('tab', { name: '上游（供应商）' })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('heading', { name: '往来主体' })).toBeInTheDocument()
})

it.each(['customers', 'upstreamCompanies'] as const)('retains only the allowed %s tab and rejects the other URL', async allowed => {
  bootstrap.currentUser.role = 'user'
  bootstrap.currentUser.modulePermissions = {
    mode: 'role-defaults-plus-overrides', role: 'user', locked: false,
    defaultPermissionKeys: [], overrides: { allow: [], deny: [] },
    effectivePermissionKeys: [`formdesk.page.${allowed}`],
  }
  const denied = allowed === 'customers' ? 'upstreamCompanies' : 'customers'
  window.history.replaceState(null, '', `/#${denied}`)
  render(<App />)
  await screen.findByRole('heading', { name: '往来主体' })
  expect(screen.getAllByRole('tab')).toHaveLength(2)
  expect(screen.getByRole('tab', { name: '客户' })).toBeInTheDocument()
  expect(screen.getByRole('tab', { name: '上游（供应商）' })).toBeInTheDocument()
  await waitFor(() => expect(window.location.hash).toBe(`#${denied}`))
  expect(screen.queryByRole('button', { name: /编辑设置/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /添加往来主体|添加上游主体/ })).not.toBeInTheDocument()
})

it('hides the combined entry when neither role page is allowed', async () => {
  bootstrap.currentUser.modulePermissions = {
    mode: 'role-defaults-plus-overrides', role: 'user', locked: false,
    defaultPermissionKeys: [], overrides: { allow: [], deny: [] },
    effectivePermissionKeys: ['formdesk.page.draft'],
  }
  render(<App />)
  await screen.findByRole('heading', { name: '制单台' })
  expect(screen.getByRole('button', { name: '往来主体' })).toBeInTheDocument()
  expect(screen.queryByRole('tab')).not.toBeInTheDocument()
})
