import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { clearAllPactaCaches } from './dataCache'
import { clearShellSessionSnapshot } from '../../../integrations/passAuthSession'
import type { PactaBootstrapResponse } from './types'

const nonAdminBootstrap: PactaBootstrapResponse = {
  actor: {
    authUserId: 'dispatcher-manual-1',
    username: 'dispatcher1',
    displayName: '普通业务员',
    isPlatformAdmin: false,
    role: 'dispatcher',
    customerGroupIds: ['grp-zx'],
    phone: '13800002222',
    permissionKeys: [
      'pacta.contracts.read',
      'pacta.fulfillment.read',
      'pacta.fulfillment.write',
    ],
  },
  catalog: {
    groups: [{ id: 'grp-zx', code: 'FG-000001', name: '正新集团' }],
    entities: [],
    serviceCompanies: [],
    customers: [],
    upstreamCompanies: [],
    products: [],
    locations: [],
    shipFromWarehouses: [],
    receivingWarehouses: [],
  },
  preferences: {
    authUserId: 'dispatcher-manual-1',
    username: 'dispatcher1',
    displayName: '普通业务员',
    role: 'dispatcher',
    phone: '13800002222',
    customerGroupIds: ['grp-zx'],
    defaultCustomerGroupId: 'grp-zx',
    customerHeaderDefaults: {},
    favoriteWarehouseIds: [],
    updatedAt: '2026-06-01T00:00:00Z',
  },
  personalSignatures: [],
  signingPresets: [],
  pendingAttributionCount: 0,
}

function mockJson(payload: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  )
}

function installFetchMock() {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input)
    if (url.includes('/api/bootstrap')) return mockJson(nonAdminBootstrap)
    if (url.includes('/api/contracts')) return mockJson({ contracts: [] })
    if (url.includes('/api/deals')) return mockJson({ deals: [] })
    if (url.includes('/api/dispatch-batches')) return mockJson({ batches: [] })
    if (url.includes('/api/invoice-submissions')) return mockJson({ submissions: [] })
    if (url.includes('/api/business-expenses')) return mockJson({ expenses: [], summary: {} })
    if (url.includes('/api/variances')) return mockJson({ variances: [], candidates: [] })
    if (url.includes('/api/allocation-matrix')) return mockJson({ rows: [], summary: {} })
    return mockJson({})
  })
}

describe('Pacta 操作指南', () => {
  beforeEach(() => {
    clearAllPactaCaches()
    clearShellSessionSnapshot()
    window.localStorage?.clear?.()
    window.history.replaceState({}, '', '/trada/pacta/?view=manual')
    installFetchMock()
  })

  afterEach(() => {
    cleanup()
    clearAllPactaCaches()
    clearShellSessionSnapshot()
    window.localStorage?.clear?.()
    window.history.replaceState({}, '', '/trada/pacta/')
    vi.restoreAllMocks()
  })

  it('shows 操作指南 at the bottom of desktop nav for non-admin users, merges 3 tabs into stage focus accordion, and navigates via flow nodes', async () => {
    render(<App />)

    await waitFor(() => {
      expect(document.querySelector('[data-manual-layout="focus-accordion"]')).toBeInTheDocument()
    })
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(window.location.search).toContain('view=manual')

    // 操作指南是左侧托盘最底部独立单行按钮，不在「设置与管理」分组中
    const desktopNav = screen.getByRole('navigation', { name: 'Pacta 主导航' })
    const lastChild = desktopNav.lastElementChild
    expect(lastChild?.tagName).toBe('BUTTON')
    expect(lastChild?.textContent).toContain('操作指南')
    expect(lastChild).toHaveAttribute('aria-current', 'page')
    expect(lastChild).toHaveAttribute('title', '操作指南')

    // 右上角提供全景工作流 (Flow) ↗ 链接
    const flowLink = screen.getByRole('link', { name: '全景工作流 (Flow) ↗' })
    expect(flowLink).toHaveAttribute('href', '/trada/?view=workflow&from=pacta')

    // 默认阶段 01 展开：只读上游底座节点不可点击跳转，完整摊开节点档案与红线，且不串台显示制单台图解
    const folioNode = document.querySelector('[data-flow-node-id="folio-base"]')
    expect(folioNode).toHaveAttribute('data-flow-node-kind', 'readonly')
    expect(folioNode).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByText('核对签约主体、产品规格与物理库存仓 / 客户地点。')).toBeInTheDocument()
    expect(screen.getByText('共同主数据')).toBeInTheDocument()
    expect(screen.getByText('合同档案')).toBeInTheDocument()
    expect(document.querySelector('[data-anatomy-preset]')).toBeNull()
    expect(screen.getByRole('button', { name: '查看全部界面图解 (2)' })).toBeInTheDocument()
    expect(screen.getByText('三层财务可见性隔离')).toBeInTheDocument()
    expect(document.querySelectorAll('.trada-manual-rail__ok, .trada-manual-rail__err, .trada-manual-rail__mantra')).toHaveLength(0)

    // 点击收起阶段 02（归组配货）自动呈现「合同管理多标签工作台」
    const stage2Rail = document.querySelector('[data-manual-stage="1"] .trada-manual-rail') as HTMLElement
    expect(stage2Rail).toBeTruthy()
    fireEvent.click(stage2Rail)
    expect(document.querySelector('[data-manual-stage="1"]')).toHaveAttribute('data-active', 'true')
    expect(screen.getByText('合同管理多标签工作台')).toBeInTheDocument()
    expect(document.querySelector('[data-anatomy-preset="tabs-queue-workbench"]')).toBeInTheDocument()

    // 点击收起阶段 03（排车出单）自动联动切换至「制单台纸面工作台」并测试点位 ② 双向高亮
    const stage3Rail = document.querySelector('[data-manual-stage="2"] .trada-manual-rail') as HTMLElement
    expect(stage3Rail).toBeTruthy()
    fireEvent.click(stage3Rail)
    expect(document.querySelector('[data-manual-stage="2"]')).toHaveAttribute('data-active', 'true')
    expect(screen.getByText('制单台纸面工作台')).toBeInTheDocument()
    expect(document.querySelector('[data-anatomy-preset="split-canvas"]')).toBeInTheDocument()
    fireEvent.click(document.querySelector('[data-anatomy-pin="1"]') as HTMLButtonElement)
    expect(document.querySelector('[data-anatomy-legend="1"]')).toHaveAttribute('data-anatomy-active', 'true')

    // 按数字键 4 切换到阶段 04（签收跟踪），点击有权限的「订单管理」节点真实切页并清理 manualTab
    fireEvent.keyDown(window, { key: '4' })
    expect(document.querySelector('[data-manual-stage="3"]')).toHaveAttribute('data-active', 'true')

    const ordersNode = document.querySelector('button[data-flow-node-id="orders"]') as HTMLButtonElement
    expect(ordersNode).toBeTruthy()
    fireEvent.click(ordersNode)

    await waitFor(() => {
      expect(window.location.search).toContain('view=orders')
      expect(window.location.search).not.toContain('manualTab=')
    })
    expect(within(desktopNav).getByRole('button', { name: '订单管理' })).toHaveAttribute('aria-current', 'page')
  })
})
