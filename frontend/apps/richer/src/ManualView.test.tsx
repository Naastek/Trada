import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { API, createRicherFixtures, setViewport } from './appTestFixtures'

describe('Richer 操作指南', () => {
  beforeEach(() => {
    window.localStorage?.clear?.()
    window.history.replaceState({}, '', '/trada/richer/?view=manual')
  })

  afterEach(() => {
    cleanup()
    setViewport(1024)
    window.localStorage?.clear?.()
    window.history.replaceState({}, '', '/trada/richer/')
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('shows 操作指南 unconditionally for non-admin users, merges 3 tabs into stage focus accordion, and navigates via flow nodes', async () => {
    const fixtures = createRicherFixtures()
    const baseBootstrap = fixtures.responses[`${API}/bootstrap`] as Record<string, unknown>
    fixtures.mockApi({
      [`${API}/bootstrap`]: {
        ...baseBootstrap,
        actor: {
          authUserId: 'u-sales-manual',
          username: 'sales1',
          displayName: '普通业务员',
          role: 'sales',
          isPlatformAdmin: false,
        },
        capabilities: {
          ...(baseBootstrap.capabilities as Record<string, boolean>),
          viewAudit: false,
          manageApiSettings: false,
          manageMasterData: false,
        },
      },
    })

    render(<App />)

    await waitFor(() => {
      expect(document.querySelector('[data-manual-layout="focus-accordion"]')).toBeInTheDocument()
    })
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(window.location.search).toContain('view=manual')

    // 左侧托盘无设置与管理分组时，操作指南依然位于 <nav> 最底部独立单行可见
    const desktopNav = screen.getByRole('navigation', { name: 'Richer 主导航' })
    const lastChild = desktopNav.lastElementChild
    expect(lastChild?.tagName).toBe('BUTTON')
    expect(lastChild?.textContent).toContain('操作指南')
    expect(lastChild).toHaveAttribute('aria-current', 'page')
    expect(lastChild).toHaveAttribute('title', '操作指南')
    expect(within(desktopNav).queryByText('设置与管理')).not.toBeInTheDocument()

    // 右上角提供全景工作流 (Flow) ↗ 链接
    const flowLink = screen.getByRole('link', { name: '全景工作流 (Flow) ↗' })
    expect(flowLink).toHaveAttribute('href', '/trada/?view=workflow&from=richer')

    // 阶段 01 展开：上游同步节点只读不可跳，同屏显示毛利算式与 5 道锁账防线，且不串台显示应收应付图解
    const pactaNode = document.querySelector('[data-flow-node-id="pacta-sync"]')
    expect(pactaNode).toHaveAttribute('data-flow-node-kind', 'readonly')
    expect(pactaNode).toHaveAttribute('aria-disabled', 'true')
    expect(document.querySelector('[data-anatomy-preset]')).toBeNull()
    expect(screen.getByText('经营毛利核心算式')).toBeInTheDocument()
    expect(screen.getByText(/5 道财务锁账防线/)).toBeInTheDocument()

    // 点击阶段 04（对账核销）自动呈现「应收应付五页签与全链路查账工作台」，点击有权限的「应收应付」节点切页并清理 manualTab
    const stage4Rail = document.querySelector('[data-manual-stage="3"] .trada-manual-rail') as HTMLElement
    expect(stage4Rail).toBeTruthy()
    fireEvent.click(stage4Rail)
    expect(document.querySelector('[data-manual-stage="3"]')).toHaveAttribute('data-active', 'true')
    expect(screen.getByText('应收应付五页签与全链路查账工作台')).toBeInTheDocument()

    const financeNode = document.querySelector('button[data-flow-node-id="finance"]') as HTMLButtonElement
    expect(financeNode).toBeTruthy()
    fireEvent.click(financeNode)

    await waitFor(() => {
      expect(window.location.search).toContain('view=finance')
      expect(window.location.search).not.toContain('manualTab=')
    })
    expect(within(desktopNav).getByRole('button', { name: '应收应付' })).toHaveAttribute('aria-current', 'page')
  })
})
