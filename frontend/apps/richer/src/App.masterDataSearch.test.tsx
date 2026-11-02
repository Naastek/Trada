import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import { API, createRicherFixtures, setViewport, json } from './appTestFixtures'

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

it('preserves master-data search and the mounted page after binding and local refresh', async () => {
  window.history.replaceState(null, '', '/trada/richer/?source=qa#records')
  const folioEntity = { id: 'folio-own-qa', kind: 'entities', availability: 'available', fields: { 全名: '上海 QA 主体', 主体用途: ['我方主体'] }, version: 1 }
  const fetch = mockApi({
    [`${API}/folio-catalog?sourceTable=own_entities`]: { records: [folioEntity], mappings: [] },
    [`POST ${API}/folio-bindings`]: { sourceTable: 'own_entities', sourceId: 'oe-qa', status: 'active' },
  })
  render(<App />)
  await screen.findByText('预估经营毛利')
  fireEvent.click(screen.getByRole('button', { name: '资料中心' }))
  fireEvent.click(screen.getByRole('tab', { name: /我方主体/ }))
  const search = screen.getByRole('searchbox', { name: '搜索我方主体' })
  fireEvent.change(search, { target: { value: '上海' } })
  fireEvent.click(screen.getByRole('button', { name: '从 Folio 选用' }))
  fireEvent.click(await screen.findByRole('combobox', { name: /Folio 资料/ }))
  fireEvent.click(await screen.findByRole('option', { name: /上海 QA 主体/ }))
  fireEvent.click(screen.getByRole('button', { name: '选用并继续' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '从 Folio 选用我方主体' })).not.toBeInTheDocument())
  await waitFor(() => expect(fetch.mock.calls.filter(([url]) => url === `${API}/bootstrap`)).toHaveLength(2))
  expect(screen.getByRole('searchbox', { name: '搜索我方主体' })).toBe(search)
  expect(search).toHaveValue('上海')
  expect(new URLSearchParams(window.location.search).get('masterSearch.entities')).toBe('上海')
  expect(new URLSearchParams(window.location.search).get('source')).toBe('qa')
  expect(window.location.hash).toBe('#records')
  fireEvent.click(screen.getByRole('button', { name: '业务地图' }))
  fireEvent.click(screen.getByRole('button', { name: '资料中心' }))
  expect(screen.getByRole('searchbox', { name: '搜索我方主体' })).toHaveValue('上海')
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
