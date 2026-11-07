import { fireEvent, render as renderComponent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import App from './App'
import { createBootstrap, installAppTestMocks, render } from '../tests/fixtures/appTestFixtures'
import { PersonalPreferences } from './components/PersonalPreferences'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
it('refreshes automatically received customers on focus while preserving an unfinished draft', async () => {
  const bootstrap = createBootstrap()
  installAppTestMocks(bootstrap)
  const fetcher = vi.mocked(fetch), initial = fetcher.getMockImplementation()!
  let received = false
  fetcher.mockImplementation((input, init) => received && String(input).endsWith('/api/bootstrap')
    ? Promise.resolve(Response.json({ ...bootstrap, masterData: { ...bootstrap.masterData, customers: [...bootstrap.masterData.customers, { id: 'auto-customer', name: '自动接入客户', shortName: '' }] } }))
    : initial(input, init))
  render(<App />)
  await screen.findByRole('heading', { name: '制单台' })
  const note = screen.getByRole('textbox', { name: '收货人' })
  fireEvent.change(note, { target: { value: '尚未保存的制单内容' } })
  received = true
  fireEvent.focus(window)
  const customer = screen.getByRole('combobox', { name: '客户' })
  await waitFor(() => expect(customer).toBeEnabled())
  await userEvent.click(customer)
  expect(await within(screen.getByRole('listbox')).findByRole('option', { name: '自动接入客户' })).toBeInTheDocument()
  expect(note).toHaveValue('尚未保存的制单内容')
})

it('keeps an open business-settings editor when refreshed master data arrives', async () => {
  const bootstrap = createBootstrap()
  installAppTestMocks(bootstrap)
  const onSaved = vi.fn()
  const view = renderComponent(<PersonalPreferences bootstrap={bootstrap} onBootstrapChange={onSaved} />)
  await userEvent.click(screen.getByRole('button', { name: '个人偏好' }))
  await userEvent.click(screen.getByRole('combobox', { name: '配置客户' }))
  await userEvent.click(screen.getByRole('option', { name: bootstrap.masterData.customers[0].shortName }))
  const dialog = screen.getByRole('dialog', { name: '个人偏好 · 仅影响我' })
  expect(dialog).toBeInTheDocument()
  const company = bootstrap.masterData.serviceCompanies[0]
  await userEvent.click(within(dialog).getByRole('combobox', { name: '默认提货抬头' }))
  await userEvent.click(screen.getByRole('option', { name: company.shortName || company.name }))
  view.rerender(<PersonalPreferences bootstrap={{ ...bootstrap, currentUser: { ...bootstrap.currentUser }, masterData: { ...bootstrap.masterData, customers: [...bootstrap.masterData.customers, { id: 'new', name: '后台新增', shortName: '' }] } }} onBootstrapChange={onSaved} />)
  await waitFor(() => expect(screen.getByRole('dialog', { name: '个人偏好 · 仅影响我' })).toBeInTheDocument())
  expect(screen.getByRole('combobox', { name: '默认提货抬头' })).toHaveTextContent(company.shortName || company.name)
})
