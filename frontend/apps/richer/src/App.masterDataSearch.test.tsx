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

it('redirects legacy masterData bookmarks to settings and keeps legacy maintenance collapsed by default', async () => {
  window.history.replaceState(null, '', '/trada/richer/?view=masterData&subview=entities&source=qa#records')
  mockApi()
  render(<App />)
  expect(await screen.findByRole('heading', { name: '产品品类维护' })).toBeInTheDocument()
  expect(new URLSearchParams(window.location.search).get('view')).toBe('settings')
  expect(new URLSearchParams(window.location.search).get('source')).toBe('qa')
  expect(window.location.hash).toBe('#records')
  expect(screen.queryByText('待配置的共同资料')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '基础档案' })).not.toBeInTheDocument()
})

it('keeps the settings dialog visible when refresh after saving legacy business settings fails', async () => {
  window.history.replaceState(null, '', '/trada/richer/?view=settings')
  let bootstrapCalls = 0
  const ownEntity = (responses[`${API}/own-entities`] as { ownEntities: unknown[] }).ownEntities[0]
  mockApi({
    [`${API}/bootstrap`]: () => ++bootstrapCalls === 1 ? json(responses[`${API}/bootstrap`]) : json({ message: 'QA 刷新暂不可用' }, 503),
    [`PATCH ${API}/own-entities/oe-1/business-settings`]: { ownEntity },
  })
  render(<App />)
  fireEvent.click(await screen.findByText('展开历史旧资料关联与本地业务配置'))
  fireEvent.click(screen.getByRole('tab', { name: /我方主体/ }))
  fireEvent.click(screen.getByRole('button', { name: '编辑业务资料' }))
  const dialog = await screen.findByRole('dialog', { name: '编辑 Richer 我方主体业务资料' })
  fireEvent.click(within(dialog).getByRole('button', { name: '保存业务资料' }))
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('QA 刷新暂不可用')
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
