import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import { API, createRicherFixtures, setViewport, json, openContractEntry } from './appTestFixtures'

type RicherFixtures = ReturnType<typeof createRicherFixtures>
let responses: RicherFixtures['responses']
let mockApi: RicherFixtures['mockApi']

beforeEach(() => {
  const fixtures = createRicherFixtures()
  responses = fixtures.responses
  mockApi = fixtures.mockApi
})

afterEach(() => {
  cleanup()
  setViewport(1024)
  window.history.replaceState({}, '', '/trada/richer/')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('preserves search and the mounted master-data page after automatic directory refresh', async () => {
  window.history.replaceState(null, '', '/trada/richer/?source=qa#records')
  mockApi()
  render(<App />)
  await screen.findByText('合同资金与利润摘要')
  fireEvent.click(screen.getByRole('button', { name: '基础档案' }))
  fireEvent.click(screen.getByRole('tab', { name: /我方主体/ }))
  const search = screen.getByRole('searchbox', { name: '搜索我方主体' })
  fireEvent.change(search, { target: { value: '上海' } })
  responses[`${API}/own-entities`] = { ownEntities: [{ id: 'oe-qa', name: '上海 QA 主体', shortName: null, taxId: null, status: 'active', createdAt: '', updatedAt: '' }] }
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(await screen.findByText('上海 QA 主体')).toBeInTheDocument()
  expect(screen.getByRole('searchbox', { name: '搜索我方主体' })).toBe(search)
  expect(search).toHaveValue('上海')
  expect(new URLSearchParams(window.location.search).get('source')).toBe('qa')
  expect(window.location.hash).toBe('#records')
  expect(screen.queryByRole('button', { name: '从 Folio 选用' })).not.toBeInTheDocument()
})

it('restores master-data searches independently for each section and browser history', async () => {
  window.history.replaceState(null, '', '/trada/richer/?view=masterData&masterData=entities&masterSearch.entities=上海&source=qa#records')
  mockApi(); render(<App />)
  fireEvent.click(await screen.findByRole('tab', { name: /我方主体/ }))
  expect(screen.getByRole('searchbox', { name: '搜索我方主体' })).toHaveValue('上海')
  fireEvent.click(screen.getByRole('tab', { name: /往来主体/ }))
  const parties = screen.getByRole('searchbox', { name: '搜索往来主体' })
  expect(parties).toHaveValue('')
  fireEvent.change(parties, { target: { value: '广州' } })
  fireEvent.click(screen.getByRole('tab', { name: /我方主体/ }))
  expect(screen.getByRole('searchbox', { name: '搜索我方主体' })).toHaveValue('上海')
  const url = new URL(window.location.href); url.searchParams.set('masterSearch.entities', '其他')
  window.history.replaceState(null, '', url)
  act(() => window.dispatchEvent(new PopStateEvent('popstate')))
  expect(screen.getByRole('searchbox', { name: '搜索我方主体' })).toHaveValue('其他')
})

it('keeps master-data context and the dialog visible when refresh after saving fails', async () => {
  window.history.replaceState(null, '', '/trada/richer/?view=masterData&subview=entities&masterSearch.entities=上海')
  let bootstrapCalls = 0
  const ownEntity = (responses[`${API}/own-entities`] as { ownEntities: unknown[] }).ownEntities[0]
  mockApi({
    [`${API}/bootstrap`]: () => ++bootstrapCalls === 1 ? json(responses[`${API}/bootstrap`]) : json({ message: 'QA 刷新暂不可用' }, 503),
    [`PATCH ${API}/own-entities/oe-1/business-settings`]: { ownEntity },
  })
  render(<App />)
  fireEvent.click(await screen.findByRole('tab', { name: /我方主体/ }))
  const search = screen.getByRole('searchbox', { name: '搜索我方主体' })
  fireEvent.click(screen.getByRole('button', { name: '编辑业务资料' }))
  const dialog = await screen.findByRole('dialog', { name: '编辑 Richer 我方主体业务资料' })
  fireEvent.click(within(dialog).getByRole('button', { name: '保存业务资料' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('QA 刷新暂不可用')
  expect(screen.getByRole('searchbox', { name: '搜索我方主体' })).toBe(search)
  expect(search).toHaveValue('上海')
  expect(dialog).toBeInTheDocument()
})

it('keeps an unsaved contract field while refreshed directories add another product', async () => {
  mockApi(); render(<App />)
  await screen.findByText('合同资金与利润摘要')
  openContractEntry()
  const number = await screen.findByLabelText('合同编号')
  fireEvent.change(number, { target: { value: 'QA-UNSAVED-123' } })
  const current = responses[`${API}/products`] as { products: Array<Record<string, unknown>> }
  responses[`${API}/products`] = { products: [...current.products, { ...current.products[0], id: 'auto-new-product', code: 'QA-NEW', name: '自动新增产品' }] }
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(screen.getByLabelText('合同编号')).toBe(number)
  expect(number).toHaveValue('QA-UNSAVED-123')
})
