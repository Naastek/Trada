// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { StrictMode } from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CapabilityPermissionEditor } from './CapabilityPermissionEditor'
import { getCapabilities, setCapabilities, type AccountWithGrants, type CapabilityResponse } from '../api'
vi.mock('../api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../api')>(),
  getCapabilities: vi.fn(),
  setCapabilities: vi.fn(),
}))
const account = { id: 'member', username: 'member', status: 'active', isPlatformAdmin: false, mustChangePassword: false, grants: [{ moduleKey: 'folio', enabled: true }] } as AccountWithGrants
const initial: CapabilityResponse = { accessStatus: { moduleKey: 'folio', grantEnabled: true, profileLinked: true, localStatus: 'active', canOpen: true, blockingReason: null }, permissions: { catalog: [{ key: 'view', label: '查看资料', group: '资料' }, { key: 'create', label: '新增资料', group: '资料', requires: ['view'] }], defaultPermissionKeys: ['view', 'create'], effectivePermissionKeys: ['view', 'create'], deniedKeys: [], version: 0, locked: false } }
const change = vi.fn()
beforeEach(() => { vi.resetAllMocks(); vi.mocked(getCapabilities).mockResolvedValue(initial) })
afterEach(cleanup)
it('loads under StrictMode and preserves a draft while switching Apps', async () => {
  const user = userEvent.setup()
  const view = render(<StrictMode><CapabilityPermissionEditor account={account} app="folio" label="Folio" active onChange={change} /></StrictMode>)
  await user.click(await screen.findByRole('checkbox', { name: '新增资料' }))
  view.rerender(<StrictMode><CapabilityPermissionEditor account={account} app="folio" label="Folio" active={false} onChange={change} /></StrictMode>)
  view.rerender(<StrictMode><CapabilityPermissionEditor account={account} app="folio" label="Folio" active onChange={change} /></StrictMode>)
  expect(screen.getByRole('checkbox', { name: '新增资料' })).not.toBeChecked()
  expect(screen.getByRole('button', { name: '重新读取实际权限' })).toBeEnabled()
})
it('verifies saved settings and fences an ambiguous write until readback', async () => {
  const user = userEvent.setup()
  render(<CapabilityPermissionEditor account={account} app="folio" label="Folio" active onChange={change} />)
  await user.click(await screen.findByRole('checkbox', { name: '新增资料' }))
  await user.type(screen.getByRole('textbox'), 'member')
  vi.mocked(setCapabilities).mockRejectedValue(new TypeError('Failed to fetch'))
  await user.click(screen.getByRole('button', { name: '保存Folio权限' }))
  await screen.findByText(/保存失败/)
  expect(screen.getByRole('button', { name: '保存Folio权限' })).toBeDisabled()
  const saved = { ...initial, permissions: { ...initial.permissions, version: 1, deniedKeys: ['create'], effectivePermissionKeys: ['view'] } }
  vi.mocked(getCapabilities).mockResolvedValue(saved)
  await user.click(screen.getByRole('button', { name: '重新读取实际权限' }))
  await waitFor(() => expect(screen.queryByText(/保存失败/)).not.toBeInTheDocument())
  expect(setCapabilities).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('checkbox', { name: '新增资料' })).not.toBeChecked()
  await user.click(screen.getByRole('checkbox', { name: '新增资料' }))
  await user.type(screen.getByRole('textbox'), 'member')
  const restored = { ...initial, permissions: { ...initial.permissions, version: 2 } }
  vi.mocked(setCapabilities).mockResolvedValue(restored); vi.mocked(getCapabilities).mockResolvedValue(restored)
  await user.click(screen.getByRole('button', { name: '保存Folio权限' }))
  await screen.findByText('权限已保存并核对')
})
