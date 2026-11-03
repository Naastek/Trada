import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import App from './App'
import { createBootstrap, installAppTestMocks, render } from '../tests/fixtures/appTestFixtures'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
it.each(['user', 'admin'] as const)('excludes the selected default group for a %s while retaining its old display and relations', async role => {
  const bootstrap = createBootstrap()
  bootstrap.currentUser.role = role
  bootstrap.currentUser.username = 'lizizhao'
  bootstrap.masterData.customers[0].name = '正新验收集团'
  bootstrap.masterData.customers[0].shortName = '正新'
  const original = structuredClone(bootstrap.masterData)
  installAppTestMocks(bootstrap)
  const fetcher = vi.mocked(fetch)
  const base = fetcher.getMockImplementation()!
  fetcher.mockImplementation((input, init) => String(input).endsWith('/api/draft-customer-catalog') ? Promise.resolve(Response.json({
    records: [{ id: 'group', kind: 'groups', version: 1, availability: 'available', fields: {} }],
    bindings: [{ sourceRecordId: bootstrap.masterData.customers[0].id, folioRecordId: 'group' }], boundRecordIds: ['group'],
  })) : base(input, init))
  render(<App />)
  await screen.findByText('原关联：正新验收集团（集团）。新制单请另选具体公司；原有业务关系保留。')
  const choice = screen.getByRole('combobox', { name: '客户' })
  await waitFor(() => expect(choice).toBeEnabled())
  await userEvent.click(choice)
  const options = screen.getByRole('listbox')
  expect(within(options).queryByText(/正新/)).not.toBeInTheDocument()
  expect(within(options).getByRole('option', { name: /鲜生活/ })).toBeInTheDocument()
  expect(bootstrap.masterData).toEqual(original)
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
})
