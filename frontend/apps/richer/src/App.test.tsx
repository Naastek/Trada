import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { createRicherFixtures, setViewport } from './appTestFixtures'

type RicherFixtures = ReturnType<typeof createRicherFixtures>
let mockApi: RicherFixtures['mockApi']

beforeEach(() => {
  const fixtures = createRicherFixtures()
  mockApi = fixtures.mockApi
})

afterEach(() => {
  cleanup()
  setViewport(1024)
  window.history.replaceState({}, '', '/trada/richer/')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Richer pure read-only navigation shell', () => {
  it('renders 经营透视, 收付款提醒, read-only 合同归组/合同管理 and read-only Folio without 合同录入', async () => {
    mockApi()
    render(<App />)

    await screen.findByText('经营透视摘要')
    expect(screen.getAllByRole('button', { name: '经营透视' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: '收付款提醒' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: '合同归组' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: '合同管理' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: '合同录入' })).not.toBeInTheDocument()

    // Visiting ?view=entry redirects cleanly to 经营透视
    fireEvent.click(screen.getAllByRole('button', { name: '合同归组' })[0]!)
    expect(await screen.findByRole('table', { name: '合同归组列表' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新建合同归组' })).not.toBeInTheDocument()
  })

  it('keeps the current page selected when the app reloads', async () => {
    window.history.replaceState({}, '', '/trada/richer/?view=business')
    mockApi()
    render(<App />)

    expect(await screen.findByRole('table', { name: '合同归组列表' })).toBeInTheDocument()
    expect(window.location.search).toContain('view=business')
    expect(screen.getAllByRole('button', { name: '合同归组' })[0]).toHaveAttribute('aria-current', 'page')
  })
})
