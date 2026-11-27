import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import { API, createRicherFixtures, setViewport, openContractEntry } from './appTestFixtures'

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

it('redirects legacy masterData bookmarks to fused Folio counterparties view', async () => {
  window.history.replaceState(null, '', '/trada/richer/?view=masterData&subview=entities&source=qa#records')
  mockApi()
  render(<App />)
  expect(await screen.findByRole('button', { name: '往来主体' })).toHaveAttribute('aria-current', 'page')
  expect(new URLSearchParams(window.location.search).get('view')).toBe('folioCounterparties')
  expect(new URLSearchParams(window.location.search).get('source')).toBe('qa')
  expect(window.location.hash).toBe('#records')
  expect(screen.queryByRole('button', { name: '基础档案' })).not.toBeInTheDocument()
})

it('keeps product category maintenance in 系统设置 without legacy master-data or reporting rebuild panels', async () => {
  window.history.replaceState(null, '', '/trada/richer/?view=settings')
  mockApi()
  render(<App />)
  expect(await screen.findByRole('heading', { name: '产品品类' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: '历史资料维护' })).not.toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: '经营分析数据维护' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '重新生成经营分析数据' })).not.toBeInTheDocument()
})

it('keeps an unsaved contract field while refreshed directories add another product', async () => {
  mockApi(); render(<App />)
  await screen.findByText('经营透视摘要')
  fireEvent.click(screen.getByRole('button', { name: '合同归组' }))
  await screen.findByRole('button', { name: /华南现货|TD-001|新增合同|登记采购合同|\+合同/ })
  openContractEntry()
  const titleInput = await screen.findByLabelText('合同名称')
  fireEvent.change(titleInput, { target: { value: 'QA-UNSAVED-123' } })
  const current = responses[`${API}/products`] as { products: Array<Record<string, unknown>> }
  responses[`${API}/products`] = { products: [...current.products, { ...current.products[0], id: 'auto-new-product', code: 'QA-NEW', name: '自动新增产品' }] }
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(screen.getByLabelText('合同名称')).toBe(titleInput)
  expect(titleInput).toHaveValue('QA-UNSAVED-123')
})
