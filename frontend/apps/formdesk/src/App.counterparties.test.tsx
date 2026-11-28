import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import { render, createBootstrap, installAppTestMocks } from '../tests/fixtures/appTestFixtures'

let bootstrap: ReturnType<typeof createBootstrap>
beforeEach(() => { bootstrap = createBootstrap(); installAppTestMocks(bootstrap) })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('unifies navigation to a single 往来主体 Folio catalog entry and redirects legacy #upstreamCompanies URL', async () => {
  window.history.replaceState(null, '', '/#customers')
  render(<App />)
  expect(await screen.findByRole('heading', { name: '往来主体' })).toBeInTheDocument()
  const nav = within(screen.getByRole('navigation', { name: '主导航' }))
  expect(nav.getAllByRole('button', { name: '往来主体' })).toHaveLength(1)
  expect(nav.queryByRole('button', { name: '上游主体' })).not.toBeInTheDocument()
  expect(nav.getByRole('button', { name: '往来主体' })).toHaveAttribute('aria-current', 'page')
})

it('redirects the legacy #upstreamCompanies hash to #customers', async () => {
  window.history.replaceState(null, '', '/#upstreamCompanies')
  render(<App />)
  expect(await screen.findByRole('heading', { name: '往来主体' })).toBeInTheDocument()
  await waitFor(() => expect(window.location.hash).toBe('#customers'))
})

it('keeps the unified 往来主体 entry visible without legacy role tabs for draft-only users', async () => {
  bootstrap.currentUser.role = 'user'
  bootstrap.currentUser.modulePermissions = {
    mode: 'role-defaults-plus-overrides', role: 'user', locked: false,
    defaultPermissionKeys: [], overrides: { allow: [], deny: [] },
    effectivePermissionKeys: ['formdesk.page.draft'],
  }
  render(<App />)
  await screen.findByRole('heading', { name: '制单台' })
  const nav = within(screen.getByRole('navigation', { name: '主导航' }))
  expect(nav.getByRole('button', { name: '往来主体' })).toBeInTheDocument()
  expect(screen.queryByRole('tab', { name: /客户|上游主体|服务商/ })).not.toBeInTheDocument()
})
